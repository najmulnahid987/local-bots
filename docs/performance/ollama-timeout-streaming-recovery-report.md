# Orbit — Ollama Timeout Classification & Streaming Recovery Fix Report

**Project:** Orbit — Local-First Multi-Model AI Workspace  
**Date:** December 2026  
**Scope:** Targeted reliability fixes from [ollama-timeout-investigation-report.md](./ollama-timeout-investigation-report.md)  

---

## 1. Summary of Confirmed Root Causes Addressed

1. **Collapsed Timeout Classification (`src/main/providers/ollama/errors.ts`):** `sanitizeOllamaError()` previously mapped every `TimeoutError`, `ETIMEDOUT`, and `UND_ERR_CONNECT_TIMEOUT` to `"Local Ollama request timed out. Ensure the Ollama server is responsive."`, hiding whether Ollama failed to connect, was still evaluating a large prompt before headers arrived, stalled mid-stream, or exceeded its total generation deadline.
2. **Pre-Header vs. Mid-Stream Timeout Lifecycle (`src/main/providers/ollama/ollama-adapter.ts`):** `composeTimeoutAbortSignal()` did not track whether HTTP response headers/stream data had begun arriving, so an initial-response timeout before headers was indistinguishable from an ordinary mid-stream idle stall.
3. **Stuck Streaming Bubble & Blinking Cursor (`BotSessionContext.tsx`, `ConversationMessageList.tsx`):** Terminal `error` events and `sendMessage()`/`retryLastUserMessage()` `catch` blocks left `streamingText` populated after `isGenerating` became `false`, and `ConversationMessageList.tsx` rendered `<StreamingAssistantBubble>` whenever `streamingText` was truthy.
4. **Preload MessagePort Transfer Race & Error Handling (`src/preload/index.ts`):** The 10,000 ms `STREAM_PORT` timeout previously started *before* `ipc.invoke()` completed pre-turn model discovery, and transferred `MessagePort` instances lacked `onmessageerror` / unexpected `close` cleanup.

---

## 2. Files Modified & Why

| File | Change |
|---|---|
| `src/main/providers/ollama/errors.ts` | Added `OllamaTimeoutCategory` (`connection`, `endpoint`, `initial_response`, `stream_idle`, `total_deadline`) + `createOllamaTimeoutError()` and updated `sanitizeOllamaError()` to map each category to an accurate, safe user-facing explanation. |
| `src/main/providers/ollama/ollama-adapter.ts` | Updated `composeTimeoutAbortSignal()`, `resolveExecutionError()`, `executeLoopbackFetch()`, and `streamText()` to distinguish `connection`/`endpoint` vs. `initial_response` (before headers) vs. `stream_idle` (after `markStreamStarted()`) vs. `total_deadline` (600,000 ms) vs. caller `AbortSignal`. |
| `src/renderer/src/contexts/BotSessionContext.tsx` | Cleared `streamingText: ''` in `createStreamEventHandler` (`event.type === 'error'`), `sendMessage()` `catch`, and `retryLastUserMessage()` `catch`. |
| `src/renderer/src/components/chat/ConversationMessageList.tsx` | Guarded `<StreamingAssistantBubble>` on `isGenerating && streamingText` so a stale blinking cursor cannot remain rendered once generation ends or fails. |
| `src/preload/index.ts` | Extracted shared `executeConversationStreamTurn()` helper: starts the 10,000 ms port-transfer timer *only after* `ipc.invoke()` resolves, cleans up listeners on early rejection, handles `onmessageerror` and unexpected `close` once, and guarantees single settlement. |
| `src/main/providers/ollama/ollama-adapter.test.ts` | Added Test 11 verifying distinct classification for `/api/version` connection timeout, initial-response timeout, mid-stream idle timeout, total deadline, and caller cancellation; adjusted Test 8 mock timing margins (`120 ms` idle / `60 ms` chunks) to avoid parallel-worker scheduling jitter. |
| `src/renderer/src/hooks/useConversationTurn.test.tsx` | Added Test 12 verifying `streamingText` reset, `isGenerating === false`, `stage === 'failed'`, error visibility, stale-callback isolation, and clean retry recovery. |
| `src/preload/conversation-stream-bridge.test.ts` | Added 4 unit tests covering normal finish + duplicate terminal suppression, slow pre-turn `ipc.invoke` (> port timeout), pre-transfer Main rejection, `onmessageerror`, unexpected `close`, and missing port timeout. |

---

## 3. Timeout Classification: Before vs. After

| Condition | Before (`errors.ts`) | After (`errors.ts`) |
|---|---|---|
| Connection / `/api/version` / `/api/ps` timeout (`ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`, `connection`) | `"Local Ollama request timed out. Ensure the Ollama server is responsive."` | `"Could not connect to the local Ollama server. Check that Ollama is running."` |
| `/api/tags` or `/api/show` discovery timeout (`endpoint`) | `"Local Ollama request timed out. Ensure the Ollama server is responsive."` | `"Local Ollama server did not respond in time while inspecting models. Check that Ollama is responsive."` |
| `/api/chat` before HTTP headers arrive (`initial_response`) | `"Local Ollama request timed out. Ensure the Ollama server is responsive."` | `"The local model has not started responding yet. It may still be loading or processing a large prompt."` |
| `/api/chat` stall after stream starts (`stream_idle`) | `"Local Ollama request timed out. Ensure the Ollama server is responsive."` | `"The local model stopped sending response data. The generation was interrupted."` |
| `/api/chat` total deadline exceeded (`total_deadline`, 600 s) | `"Local Ollama request timed out. Ensure the Ollama server is responsive."` | `"The local model exceeded its maximum generation time. Try a shorter prompt or a smaller context."` |
| User cancellation (`AbortSignal`) | `OPERATION_ABORTED` | Unchanged (`OPERATION_ABORTED`, takes precedence over timeouts) |

---

## 4. Initial-Response vs. Streaming-Idle Timeout Behavior

- `generationTimeoutMs` remains `180,000 ms` and `generationTotalTimeoutMs` remains `600,000 ms`.
- Before `fetchFn('/api/chat')` returns HTTP headers, `composeTimeoutAbortSignal()` tracks the active phase as `'initial_response'`.
- Once HTTP headers arrive (`response.body`), `composed.markStreamStarted()` transitions the active phase to `'stream_idle'` and schedules a fresh `180,000 ms` inactivity window, which `composed.touch()` resets on each chunk read from `reader.read()`.
- The independent `totalTimer` (`600,000 ms`, `'total_deadline'`) is never reset by chunks.
- `composed.cleanup()` clears both timers and removes caller abort listeners in `finally`, alongside `reader.cancel()` and `reader.releaseLock()`.

---

## 5. Preload MessagePort Lifecycle Changes

`executeConversationStreamTurn()` in `src/preload/index.ts` handles both `sendMessage` and `retryLastUserMessage`:
1. Registers `STREAM_PORT` listener *before* `ipc.invoke()` so immediate port transfers are never missed.
2. Starts the `10,000 ms` `STREAM_TIMEOUT` timer *after* `ipc.invoke()` resolves `{ started: true }`, preventing slow pre-turn model discovery from falsely failing valid requests.
3. Attaches `onmessageerror` (`STREAM_ERROR`) and `close` (`STREAM_CLOSED`) handlers with a single-settlement guard (`isDone`), detaching handlers and closing the port on every terminal outcome.

---

## 6. Renderer Buffering & Cursor Recovery Changes

- `BotSessionContext.tsx` now clears `streamingText: ''` in `createStreamEventHandler` (`event.type === 'error'`), `sendMessage()` `catch`, and `retryLastUserMessage()` `catch`.
- `ConversationMessageList.tsx` checks `{isGenerating && streamingText ? <StreamingAssistantBubble ... /> : ...}` so `<StreamingAssistantBubble>` and `.chat-cursor-blink` disappear immediately upon terminal failure/cancellation.

---

## 7. Partial-Response & Persistence Behavior

- `ConversationTurnService` continues persisting non-empty partial assistant output via `persistPartialAssistantMessage()` with `status: 'failed' | 'cancelled'` and returns `partialMessage` on the terminal `error` event.
- Because `BotSessionContext.tsx` clears `streamingText` and increments `completionVersion`, the persisted partial message is displayed through `<ConversationMessage>` without duplicating `<StreamingAssistantBubble>` or keeping a blinking cursor.

---

## 8. New Regression Tests

- **`src/main/providers/ollama/ollama-adapter.test.ts` (Tests 10–11):** Total deadline message verification + distinct classification for `/api/version` connection timeout, pre-header initial-response timeout, mid-stream idle stall timeout, and caller cancellation precedence.
- **`src/renderer/src/hooks/useConversationTurn.test.tsx` (Test 12):** Partial `text_delta` + terminal `TIMEOUT` error -> clears `streamingText`, resets `isGenerating: false`, sets `stage: 'failed'`, ignores stale callbacks, and recovers on `retryLastUserMessage`.
- **`src/preload/conversation-stream-bridge.test.ts` (Tests 1–4):** Normal `finish` + duplicate terminal suppression, slow pre-turn `ipc.invoke` exceeding `portTransferTimeoutMs`, pre-transfer rejection cleanup, `onmessageerror`, unexpected `close`, and `STREAM_TIMEOUT`.

---

## 9. Focused & Full Test Results (Run After Final Edit)

- **Focused tests:**
  - `src/main/providers/ollama/ollama-adapter.test.ts`: **11 passed (11)**
  - `src/renderer/src/hooks/useConversationTurn.test.tsx`: **14 passed (14)**
  - `src/renderer/src/components/chat/Step135StreamingUi.test.tsx`: **3 passed (3)**
  - `src/main/ipc/conversation-bridge.test.ts`: **37 passed (37)**
  - `src/preload/conversation-stream-bridge.test.ts`: **4 passed (4)**
- **Full verification (`task-2350`, run after final edit):**
  - `npx vitest run --maxWorkers=4`: **251 test files passed (251), 3,586 tests passed (3,586)**
  - `npm run lint`: **0 errors** (213 formatting/prettier warnings)
  - `npm run typecheck:node`: **0 errors**
  - `npm run typecheck:web`: **0 errors**
  - `npm run build`: **passed** (`electron-vite build`)

---

## 10. Actual Live Ollama Verification

Verified directly against live `Ollama 0.40.21` (`http://127.0.0.1:11434`, `qwen3.5:4b`, `size_vram: 0`) after the `OllamaAdapter` & `errors.ts` changes:
- `checkServerHealth`: `reachable: true`, `version: "0.40.21"`, `latencyMs: 24 ms`
- Warm short prompt (`streamText`): `ttftMs: 8,732.5 ms`, `totalMs: 13,896.2 ms`, `finishReason: "stop"`, `usage: { promptTokens: 23, completionTokens: 24, totalTokens: 47 }`, `135` chars
- Warm longer RAG-like prompt (`streamText`): `ttftMs: 15,267.3 ms`, `totalMs: 17,484.5 ms`, `finishReason: "stop"`, `usage: { promptTokens: 376, completionTokens: 12, totalTokens: 388 }`, `26` chars

---

## 11. Cloud-Provider & Security Non-Regression Results

- All 7 cloud provider adapters/tests, `ProviderManagerService`, `capability-validator`, `BotRagService`, `AgentTaskService`, and `chat-agent-mode-separation` tests passed within the full 251-file Vitest run.
- Loopback-only enforcement (`validateOllamaBaseUrl`), zero cloud fallback for local Bots, KB isolation, and secret redaction remain unchanged and verified.

---

## 12. Remaining Issues & Limitations

- The `180,000 ms` initial-response and `600,000 ms` total-deadline boundaries were verified with deterministic mocked tests rather than forcing a 3–10 minute wait on live hardware.
- Interactive Electron GUI click-through was not launched; Renderer state recovery and Preload `MessagePort` lifecycle were verified via Vitest + `@testing-library/react` + mocked Electron IPC/MessagePort tests.

---

## 13. Final Git State

- **Branch & HEAD:** `main` @ `2f7cfbbef95c10a281e04b587c7cbf94c3091bc3`
- **Staged changes:** None (`0` staged files)
- **Modified / untracked files:** Only the prior optimization changes plus the targeted files listed in Section 2 and `docs/performance/` reports.
