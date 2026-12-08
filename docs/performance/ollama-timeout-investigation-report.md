# Orbit — Critical Ollama Request Timeout & Stuck Streaming Investigation Report

**Project:** Orbit — Local-First Multi-Model AI Workspace  
**Date:** December 2026  
**Mode:** Investigation-Only (No production code modified)  
**Git Branch & HEAD:** `main` @ `2f7cfbbef95c10a281e04b587c7cbf94c3091bc3`  

---

## 1. Executive Summary

This investigation traced the exact source of the user-visible error `"Local Ollama request timed out. Ensure the Ollama server is responsive."`, audited every timeout and streaming boundary from UI Send through Ollama HTTP transport and back, and measured live `qwen3.5:4b` inference on this workstation.

**Key findings:**
1. **Error Collapsing (`src/main/providers/ollama/errors.ts:145-156`):** `sanitizeOllamaError()` intercepts *every* `TimeoutError`, `ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`, or `'timed out'`/`'timeout'` error—including `/api/version` (5 s), `/api/tags` (10 s), `/api/show` (5 s), `/api/chat` pre-first-byte/idle stalls (180 s), and `/api/chat` total deadlines (600 s)—and overwrites the underlying reason with the single generic message `"Local Ollama request timed out. Ensure the Ollama server is responsive."`.
2. **Real-World Timeout Mechanism on CPU-Only Hardware (`qwen3.5:4b`, `size_vram: 0`):** Live `/api/chat` measurements against `Ollama 0.40.21` (`http://127.0.0.1:11434`) show Ollama holds **zero HTTP response headers** (`headersMs = 25,716.3 ms` for 766 prompt tokens) until both model loading (`9.81 s` cold) and full prompt evaluation (`~29.9 prompt tok/s` CPU-only) finish. Because `composed.touch()` in `OllamaAdapter.streamText()` can only reset `generationTimeoutMs` (`180,000 ms`) *after* `fetchFn()` resolves headers and `reader.read()` delivers chunks, any cold load + large RAG/history prompt or thinking-heavy turn exceeding `180,000 ms` before first byte triggers `TimeoutError`—even though Ollama is actively computing, not offline or hung.
3. **Stuck Buffering / Cursor State (`BotSessionContext.tsx` & `ConversationMessageList.tsx`):** When a stream fails or times out *after* emitting partial tokens, `BotSessionContext.tsx` (`createStreamEventHandler` lines 686–694, `sendMessage` catch lines 804–817, and `retryLastUserMessage` catch) sets `isGenerating: false` and `stage: 'failed'` **without clearing `streamingText`**. Because `ConversationMessageList.tsx:351` renders `<StreamingAssistantBubble>` (with `isGenerating={true}` and the blinking `.chat-cursor-blink` cursor) whenever `streamingText` is truthy, the live streaming bubble remains stuck on screen after failure. Additionally, `src/preload/index.ts:945-997` has a 10,000 ms `portPromise` timeout that runs *concurrently* with `refreshBotOllamaModelsIfNeeded()` and lacks a `MessagePort` `onmessageerror`/close safeguard if Main closes the port without a terminal event.

---

## 2. Exact Source of the User-Visible Error

- **Exact file and line:** `src/main/providers/ollama/errors.ts:153` inside `sanitizeOllamaError(err, context)` (lines 130–156).
- **Transformation behavior:** It is **not** an original Ollama error message. `sanitizeOllamaError` checks:
  ```ts
  meta.names.includes('TimeoutError') ||
  meta.errorCodes.some((c) => c === 'ETIMEDOUT' || c === 'UND_ERR_CONNECT_TIMEOUT') ||
  meta.combinedTextLower.includes('timed out') ||
  meta.combinedTextLower.includes('timeout')
  ```
  and returns `ProviderError` `{ code: 'TIMEOUT', message: 'Local Ollama request timed out. Ensure the Ollama server is responsive.', retryable: true }`.
- **What gets collapsed into this single string:**
  - `/api/version` health check timeout (`connectionTestTimeoutMs = 5,000 ms`)
  - `/api/tags` discovery timeout (`discoveryTimeoutMs = 10,000 ms`)
  - `/api/show` metadata timeout (`showTimeoutMs = 5,000 ms`)
  - `/api/chat` non-streaming timeout (`generationTimeoutMs = 180,000 ms`)
  - `/api/chat` streaming **idle stall** (`DOMException('Ollama stream stalled with no data for ...', 'TimeoutError')`)
  - `/api/chat` streaming **total deadline** (`DOMException('Ollama generation exceeded total request deadline of ...', 'TimeoutError')`)
  - Any Node/undici `ETIMEDOUT` or `UND_ERR_CONNECT_TIMEOUT`.
- **Where it renders in the UI:** `BotConversationsWorkspacePage.tsx:1096-1121` renders `turnError.message` inside `<div data-testid="turn-error-alert">` (`Generation Error: Local Ollama request timed out. Ensure the Ollama server is responsive. (Retryable)`).

---

## 3. Complete Failing Request Path

```
User clicks Send
  -> BotConversationsWorkspacePage / useConversationTurn.sendMessage()
  -> BotSessionStore.sendMessage() [BotSessionContext.tsx:699] (sets isGenerating=true, stage='preparing')
  -> preload.conversation.sendMessage() [src/preload/index.ts:902]
       ├─ starts 10,000 ms portPromise waiting for STREAM_PORT
       └─ ipc.invoke(SEND_MESSAGE) [conversation-handlers.ts:282]
            ├─ refreshBotOllamaModelsIfNeeded() (maxAgeMs: 30_000)
            └─ streamManager.startSendStream() [conversation-stream-manager.ts]
                 ├─ transfers MessagePortMain to renderer
                 └─ async consumeTurnStream()
                      └─ ConversationTurnService.sendMessage()
                           ├─ ConversationService.prepareTurn() (RAG + prompt + budget)
                           └─ ConversationExecutionService.streamPreparedTurn()
                                └─ ProviderManagerService.streamChat()
                                     └─ OllamaAdapter.streamText() [ollama-adapter.ts:1529]
                                          ├─ composeTimeoutAbortSignal(180_000, callerSignal, 600_000)
                                          └─ fetchFn('/api/chat', { signal: composed.signal })
                                               └─ waits for Ollama load + prompt_eval -> headersMs
                                          (if >180s before headers OR >180s between chunks OR >600s total)
                                          └─ sanitizeOllamaError() [errors.ts:153] -> TIMEOUT generic msg
  -> streamManager emits PublicErrorEvent across MessagePortMain & schedules port.close() (20 ms)
  -> preload rejects bridgeError -> BotSessionStore catch sets stage='failed', isGenerating=false
  -> BUG: streamingText is NOT cleared -> ConversationMessageList:351 keeps StreamingAssistantBubble + blinking cursor
```

---

## 4. Timeout Boundary Audit

| Boundary | Location | Timeout Value | Starts At | Reset Behavior | Failure Classification |
|---|---|---|---|---|---|
| Preload `STREAM_PORT` wait | `src/preload/index.ts:930` | `10,000 ms` | Before `ipc.invoke(SEND_MESSAGE)` | Never | `STREAM_TIMEOUT` (`'Timeout waiting for stream port transfer'`) |
| `/api/version` health | `ollama/types.ts:5` | `5,000 ms` | `executeLoopbackFetch` | Never | Collapsed to generic `TIMEOUT` by `errors.ts:153` |
| `/api/tags` discovery | `ollama/types.ts:6` | `10,000 ms` | `executeLoopbackFetch` | Never | Swallowed in `getAvailableModels` (falls back to cache) or `TIMEOUT` |
| `/api/show` metadata | `ollama/types.ts:7` | `5,000 ms` | `executeLoopbackFetch` | Never | Swallowed per-model in `discoverEndpointModelMetadata` |
| `/api/chat` pre-headers + idle chunk | `ollama/types.ts:8`, `ollama-adapter.ts:1558` | `180,000 ms` | Before `fetchFn('/api/chat')` | `composed.touch()` on `reader.read()` chunks | Collapsed to generic `TIMEOUT` by `errors.ts:153` |
| `/api/chat` total request deadline | `ollama/types.ts:9`, `ollama-adapter.ts:1561` | `600,000 ms` | Before `fetchFn('/api/chat')` | Never | Collapsed to generic `TIMEOUT` by `errors.ts:153` |
| Agent single step / total run (Ollama) | `agent-task-service.ts` | `180,000 ms` / `600,000 ms` | Step start / run start | Per-step | `MODEL_STEP_TIMEOUT` / `RUN_TIMEOUT` |

**Audit findings on `composeTimeoutAbortSignal()` and `resolveExecutionError()` (`ollama-adapter.ts:47-169`):**
- `composeTimeoutAbortSignal()` correctly clears both `timer` and `totalTimer` on caller abort, timeout, and `cleanup()`.
- `resolveExecutionError()` correctly distinguishes `'idle'`, `'total'`, and `caller_abort` when building the `DOMException`.
- **However**, `sanitizeOllamaError()` in `errors.ts:145-156` discards `DOMException.message`, erasing the distinction between `'idle'` stall, `'total'` deadline, and short HTTP/connect timeouts!
- **Crucial timing subtlety:** `generationTimeoutMs` (`180,000 ms`) starts *before* `fetchFn('/api/chat')` sends headers. Because Ollama emits no headers until `load_duration + prompt_eval_duration` finishes, prompt evaluation competes against the same `180,000 ms` idle budget intended for stalled streams.

---

## 5. Root Cause Summary

1. **Primary Failure & Misleading Error:** On CPU-only hardware (`size_vram: 0`), `qwen3.5:4b` loads in ~9.8 s and evaluates prompts at ~30 tok/s without sending any HTTP headers or stream bytes until prompt evaluation completes. Any request whose cold load + prompt evaluation exceeds `180,000 ms` (or whose stream pauses >180 s) triggers `TimeoutError`, and `src/main/providers/ollama/errors.ts:153` replaces the actual cause with `"Local Ollama request timed out. Ensure the Ollama server is responsive."`.
2. **Stuck Buffering / Cursor on Partial Stream Failure:** `BotSessionContext.tsx` (`createStreamEventHandler` lines 686–694 and `sendMessage` / `retryLastUserMessage` catch blocks) fails to clear `streamingText` on `'error'`, and `ConversationMessageList.tsx:351` renders `<StreamingAssistantBubble>` (complete with `isGenerating={true}` and blinking cursor) whenever `streamingText` is non-empty—regardless of `isGenerating` or `stage`.
3. **IPC Port Edge Cases (`src/preload/index.ts`):** `portPromise` (10 s) runs while `refreshBotOllamaModelsIfNeeded()` executes synchronously ahead of `streamManager.startSendStream()`, and the post-transfer `MessagePort` promise has no error/close listener if Main tears down the port unexpectedly.

---

## 6. Why the UI Stays Buffering

- **When partial tokens arrived before failure/timeout:** `streamingText` stays populated in `BotSessionContext` while `isGenerating` becomes `false` and `stage` becomes `'failed'`. `ConversationMessageList.tsx:351` checks `{streamingText ? <StreamingAssistantBubble ... /> : isGenerating ? ... : null}`, keeping the streaming bubble and `.chat-cursor-blink` cursor rendered on screen (alongside the persisted `partialMessage` if `completionVersion` reloads messages!).
- **When `portPromise` or `MessagePort` drops without a terminal event:** In `src/preload/index.ts:945-997`, the returned `Promise` resolves/rejects *only* inside `port!.onmessage` on `'finish'` or `'error'`. If the port closes or errors without delivering a terminal event, the `Promise` never settles and `meta.isGenerating` remains `true` until Orbit restarts.

---

## 7. Live Ollama Availability & Inference Measurements

Measured directly against `http://127.0.0.1:11434` (`Ollama 0.40.21`) on Windows 11 (`qwen3.5:4b`, 3,324.2 MB, `4.2B`, `Q4_K_M`, `size_vram: 0` CPU-only, `context_length: 4096`, `capabilities: ["completion", "vision", "tools", "thinking"]`):

- **Availability checks:**
  - `GET /api/version`: `200` in **39.3 ms** (`0.40.21`)
  - `GET /api/tags`: `200` in **26.8 ms** (`qwen3.5:4b`)
  - `GET /api/ps`: `200` in **4.4 ms** (`size_vram: 0`, `runner: llamacpp`)
  - `POST /api/show` (`qwen3.5:4b`): `200` in **24.6 ms** (`family: qwen35`)
- **Non-streaming `/api/chat` (`stream: false`, `think: false`, 19 prompt / 7 eval tokens):** **2,318 ms**, returned `"Hello to you here today!"`, `done: true`.

---

## 8. Cold vs. Warm Comparison (`qwen3.5:4b`, `think: false`)

| Metric | Cold Start (after `keep_alive: 0` unload, 17 prompt tok) | Warm Start (24 prompt tok) |
|---|---:|---:|
| `load_duration` | **9,809.1 ms** | **28.1 ms** |
| `prompt_eval_count` | 17 | 24 |
| `prompt_eval_duration` | **1,204.4 ms** | **1,355.3 ms** |
| HTTP `headersMs` | **11,032.7 ms** | **1,499.5 ms** |
| `firstChunkMs` / `firstContentMs` | **11,033.8 / 11,034.1 ms** | **1,499.8 / 1,499.9 ms** |
| `eval_count` / `eval_duration` | 2 tok / 272.8 ms | 49 tok / 10,851.3 ms |
| Decode speed (`tok/s`) | **7.33 tok/s** | **4.52 tok/s** |
| Total wall-clock (`totalMs`) | **11,309.2 ms** | **12,348.8 ms** |

---

## 9. RAG vs. No-RAG Comparison (`qwen3.5:4b` Warm, `think: false`)

| Metric | Warm Short No-RAG (24 prompt tok) | Warm Long RAG-like Prompt (766 prompt tok) |
|---|---:|---:|
| `load_duration` | 28.1 ms | 16.5 ms |
| `prompt_eval_duration` | **1,355.3 ms** | **25,640.1 ms** (~29.9 prompt tok/s) |
| HTTP `headersMs` | **1,499.5 ms** | **25,716.3 ms** |
| `firstContentMs` | **1,499.9 ms** | **25,716.9 ms** |
| `eval_count` / `eval_duration` | 49 tok / 10,851.3 ms | 13 tok / 2,320.1 ms |
| Decode speed (`tok/s`) | 4.52 tok/s | 5.60 tok/s |
| Total wall-clock (`totalMs`) | **12,348.8 ms** | **28,036.7 ms** |

Extrapolation from observed ~29.9 prompt tok/s: a 3,500-token RAG+history prompt on CPU-only `qwen3.5:4b` requires ~117 s for prompt evaluation alone (~127 s cold) before Ollama emits its first byte.

---

## 10. Reproduction Matrix

| Scenario | Environment | Observed Result | Status |
|---|---|---|---|
| Ollama running, model warm, short prompt | Live `127.0.0.1:11434` (`qwen3.5:4b`) | Normal response (`12.35 s`, 49 tok) | **PASS** |
| Ollama running, model cold (after `keep_alive: 0`) | Live `127.0.0.1:11434` (`qwen3.5:4b`) | `9.81 s` load + normal response (`11.31 s`) | **PASS** |
| Ollama running, long RAG-like prompt (766 tok) | Live `127.0.0.1:11434` (`qwen3.5:4b`) | `25.72 s` before first byte (`headersMs`), normal completion (`28.04 s`) | **PASS** |
| Ollama running, RAG enabled (`ConversationTurnService`) | Live (`response-pipeline-optimization` bench) | Normal retrieval + grounded response (`30.4–34.3 s`) | **PASS** |
| Ollama running, no RAG | Live (`response-pipeline-optimization` bench) | Normal local response (`19.6–39.8 s`) | **PASS** |
| Ollama stopped before request | Mocked closed TCP port (`OllamaAdapter`) | `NETWORK_ERROR`: `'Local Ollama server is not running or refused the connection.'` | **PASS** |
| Ollama stops during generation (premature EOF) | Mocked HTTP loopback + `ConversationTurnService` | `SERVER_ERROR`: `'Ollama stream terminated unexpectedly before completion.'`, `hasPartial: true` | **PASS** |
| Model missing (`404`) | Mocked HTTP loopback + `ConversationTurnService` | `MODEL_NOT_FOUND`: `"Ollama model 'qwen3.5:4b' is not installed or unavailable on the local server."` | **PASS** |
| Stream stalls after starting (`idleTimeoutMs`) | Mocked HTTP loopback + `ConversationTurnService` | `TIMEOUT` collapsed to generic `"Local Ollama request timed out. Ensure the Ollama server is responsive."`, `hasPartial: true`; UI `streamingText` not cleared on error | **REPRODUCED BUG** |
| Stream ends without `done: true` | Mocked HTTP loopback + `ConversationTurnService` | `SERVER_ERROR`: `'Ollama stream terminated unexpectedly before completion.'` | **PASS** |
| User cancels generation (`AbortController`) | Mocked HTTP loopback + `ConversationTurnService` | `OPERATION_ABORTED`: `'Operation was aborted by client.'` (not timeout) | **PASS** |
| Retry after failure | Mocked HTTP loopback + `ConversationTurnService` | Succeeds (`'Recovered ok!'`), 1 user message, 1 assistant message | **PASS** |

---

## 11. Security & Architecture Audit

All architectural and security invariants remain intact during investigation:
- Renderer never communicates directly with Ollama; all local HTTP calls stay in Main (`OllamaAdapter`).
- Loopback URL validation (`validateOllamaBaseUrl`) and redirect blocking (`assertNoOllamaRedirect`) remain enforced.
- Zero cloud fallback for local Bots, KB isolation (`authoritativeKbId` from `bots WHERE id = :bot_id`) preserved, and no credentials or sensitive prompts logged.

---

## 12. Smallest Recommended Correction

1. **Preserve Specific Timeout Messages in `sanitizeOllamaError()` (`src/main/providers/ollama/errors.ts`):**
   - When an incoming `TimeoutError` / `DOMException` already carries a specific diagnostic message (such as `"Ollama stream stalled with no data..."`, `"Ollama generation exceeded total request deadline..."`, or endpoint/phase context), preserve/map it to an accurate user-facing explanation (e.g., idle stall vs. total deadline vs. server startup/connection timeout) instead of overwriting every timeout with `"Ensure the Ollama server is responsive."`.
2. **Clear `streamingText` on Terminal Error/Cancellation in `BotSessionContext.tsx` & Guard `ConversationMessageList.tsx`:**
   - Reset `streamingText: ''` in `createStreamEventHandler` (`event.type === 'error'`), `sendMessage` `catch`, and `retryLastUserMessage` `catch` in `BotSessionContext.tsx`, and guard `<StreamingAssistantBubble>` on `isGenerating && streamingText` (or `!error`) in `ConversationMessageList.tsx` so a failed/timed-out turn never leaves a blinking streaming bubble on screen.
3. **Harden Preload `MessagePort` Lifecycle (`src/preload/index.ts`):**
   - Attach `port.onmessageerror` (and reject if `port` errors/closes unexpectedly before `finish`/`error`) so `sendMessage` / `retryLastUserMessage` can never hang indefinitely in `isGenerating: true`.
   - Start `portPromise`'s 10 s timeout *or* ensure `refreshBotOllamaModelsIfNeeded()` is bounded well below `portPromise` (already 0 ms on warm TTL hits; if cold, cap pre-turn discovery wait cleanly so it cannot race `portPromise`).

---

## 13. Files That Would Need Modification (Proposed Scope Only)

1. `src/main/providers/ollama/errors.ts` — preserve specific timeout messages (idle stall vs. total deadline vs. health/discovery timeout).
2. `src/renderer/src/contexts/BotSessionContext.tsx` — clear `streamingText: ''` on `error` events and `catch` blocks in `sendMessage` / `retryLastUserMessage`.
3. `src/renderer/src/components/chat/ConversationMessageList.tsx` — only render `StreamingAssistantBubble` when `isGenerating` is active (preventing stale blinking cursor after failure).
4. `src/preload/index.ts` — handle `onmessageerror` on transferred `MessagePort` in `sendMessage` / `retryLastUserMessage`.

---

## 14. Focused Regression Tests Required

1. `ollama-adapter.test.ts` / `errors.test.ts`: Verify `sanitizeOllamaError()` distinguishes idle stream stall timeout, total generation deadline timeout, and `/api/version` connect timeout (never collapsing all timeouts to `"Ensure the Ollama server is responsive."`).
2. `BotSessionContext` / `ConversationMessageList` test: Simulate a `text_delta` followed by an `error` (`TIMEOUT`) event and verify `isGenerating === false`, `streamingText === ''`, no blinking `StreamingAssistantBubble` remains, and `Retry` cleanly starts a new turn.
3. `preload` bridge test: Verify `onmessageerror` / unexpected port teardown rejects cleanly instead of leaving `isGenerating` stuck.

---

## 15. Limitations & Unreproduced Scenarios

- Live `180,000 ms` pre-first-byte timeout was **not** triggered against live `qwen3.5:4b` in this session (live 766-token RAG prompt took `28.04 s` total; triggering >180 s live would require sending ~5,400+ prompt tokens, exceeding `qwen3.5:4b`'s configured `4096` `context_length`). The exact `TIMEOUT` collapse (`errors.ts:153`) and un-cleared `streamingText` mechanism were reproduced deterministically via mocked loopback + `ConversationTurnService` and direct code inspection.
- No Electron GUI session was launched interactively; UI `StreamingAssistantBubble` / `BotSessionContext` behavior was verified by inspecting the exact React/state code paths.
