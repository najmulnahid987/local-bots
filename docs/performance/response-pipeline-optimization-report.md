# Orbit — Response Pipeline Performance & Reliability Optimization Report

**Project:** Orbit — Local-First Multi-Model AI Workspace  
**Date:** December 2026  
**Scope:** Renderer -> Preload -> Main IPC -> Conversation Services -> RAG -> Provider Resolution -> Ollama -> Streaming -> Persistence -> Agent  
**Verification Hardware / Environment:** Windows workstation, local Ollama `v0.40.21` (`http://127.0.0.1:11434`), `qwen3.5:4b` installed  

---

## 1. Executive Summary

End-to-end profiling of Orbit's Chat and Agent response pipeline revealed that while local model inference (`qwen3.5:4b` prompt evaluation at ~9–25 s TTFT and ~4.3–5.4 tok/s decode on this workstation) dominates live wall-clock time, Orbit itself introduced avoidable per-turn latency and UI rendering work:

1. **Unconditional Pre-Turn Ollama Model Discovery:** Every `sendMessage`, `retryLastUserMessage`, and `agent:dispatchTask` call ran `refreshOllamaModelsIfConnected()` without a TTL, triggering `GET /api/tags` + **sequential** `POST /api/show` for every installed model + synchronous JSON disk persistence (`savePersistedDiscoveredModels()`) on every turn (~78–83 ms on a 6-model mock server, ~36–128 ms on live `127.0.0.1:11434`).
2. **Duplicate Connection Lookup in Prompt Preparation:** `ConversationService.resolveProviderAndModel()` queried `ProviderConnectionRepository.getById()` and then invoked `validateBotModelCompatibility()`, which re-queried the same connection row.
3. **Single-Timer Ollama Stream Timeout:** `OllamaAdapter.streamText()` lacked an explicit separation between an idle chunk stall timeout (`generationTimeoutMs`, 180,000 ms, reset on incoming stream chunks) and a bounded total request deadline (`generationTotalTimeoutMs`, 600,000 ms).
4. **Renderer Per-Chunk Overhead:** `BotSessionContext` dispatched an extra `updateChatState()` callback for `stage: 'streaming'` before `scheduleDeltaFlush()` on every `text_delta` IPC event, and `MarkdownMessageContent` recreated its `components` map inline and re-parsed the full growing Markdown string on every 16 ms frame during long streaming replies.

With incremental optimizations across these layers, mocked 6-model pipeline benchmarks measured:
- **Pre-turn discovery latency (`medianRefreshMs`):** **82.71 ms -> 0.29 ms** (-99.6%, RAG) and **78.03 ms -> 0.31 ms** (-99.6%, no-RAG), eliminating **1 `/api/tags` + 6 `/api/show` HTTP calls** per warm turn.
- **Mocked Orbit TTFT (`medianTtftMs`):** **96.14 ms -> 22.65 ms** (-76.4%, RAG) and **92.21 ms -> 14.04 ms** (-84.8%, no-RAG).
- **Mocked E2E turn time (`medianTotalMs`):** **413.30 ms -> 318.69 ms** (-22.9%, RAG) and **410.49 ms -> 319.52 ms** (-22.2%, no-RAG).
- **Full verification:** All **250 test files / 3,580 tests**, ESLint (`0` errors), TypeScript (`typecheck:node`, `typecheck:web`), and production build (`electron-vite build`) pass.

---

## 2. Baseline Methodology & Environments

Two reproducible benchmark harnesses were run identically before and after optimization:

1. **Mocked Loopback Benchmark (`mock_chat_rag_6_models`, `mock_chat_no_rag_6_models`):**
   - Local HTTP loopback server simulating Ollama with 6 installed models (`qwen3.5:4b` + 5 siblings) and deterministic NDJSON streaming chunks, isolating Orbit's IPC/service/discovery/DB/streaming overhead without GPU/CPU inference variance.
   - 5 samples per configuration; medians reported.
2. **Live Workstation Benchmark (`live_chat_rag_warm`, `live_chat_no_rag_warm`, `liveAgent`):**
   - Real `OllamaAdapter` -> `http://127.0.0.1:11434` (`qwen3.5:4b`, warm model already loaded in memory).
   - 2 Chat RAG samples, 2 Chat no-RAG samples, 1 Agent sample.

*Note:* Live LLM TTFT and total generation times reflect real workstation CPU/GPU load and model output token length variance and are reported separately from deterministic mocked Orbit overhead.

---

## 3. Baseline Measurements (Before Optimization)

| Scenario | Samples | Median Refresh (ms) | Median TTFT (ms) | Median Total (ms) | `/api/tags` per Turn | `/api/show` per Turn | DB `prepare()` Calls | Heap (MB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `mock_chat_rag_6_models` | 5 | 82.71 | 96.14 | 413.30 | 1 | 6 | 33 | 78.7 |
| `mock_chat_no_rag_6_models` | 5 | 78.03 | 92.21 | 410.49 | 1 | 6 | 33 | 88.6 |

Live workstation baseline (`qwen3.5:4b`, warm):
- `live_chat_rag_warm`:
  - Sample 1: `refreshMs = 36.3 ms`, `ttftMs = 14,392.0 ms`, `totalMs = 30,412.5 ms`, `75` completion tokens (`4.68 tok/s`), `66` deltas, `34` DB queries.
  - Sample 2: `refreshMs = 94.6 ms`, `ttftMs = 20,483.1 ms`, `totalMs = 34,279.2 ms`, `59` completion tokens (`4.28 tok/s`), `58` deltas, `34` DB queries.
- `live_chat_no_rag_warm`:
  - Sample 1: `refreshMs = 127.9 ms`, `ttftMs = 12,795.0 ms`, `totalMs = 39,788.1 ms`, `130` completion tokens (`4.82 tok/s`), `127` deltas, `33` DB queries.
  - Sample 2: `refreshMs = 92.0 ms`, `ttftMs = 17,509.1 ms`, `totalMs = 30,761.1 ms`, `72` completion tokens (`5.43 tok/s`), `71` deltas, `33` DB queries.
- `liveAgent`: `refreshMs = 63.0 ms`, `totalMs = 26,176.5 ms`, `toolEventsCount = 1`, `runStatus = 'failed'`.

---

## 4. End-to-End Bottleneck Breakdown

1. **Pre-Turn Ollama Discovery (Highest Fixed Software Overhead — ~86% of mocked TTFT):**
   - `conversation-handlers.ts` (`refreshBotOllamaModelsIfNeeded`) and `agent-handlers.ts` called `providerManager.refreshOllamaModelsIfConnected()` on every prompt without a cache TTL.
   - `ProviderManagerService.getAvailableModels()` bypassed `DEFAULT_DISCOVERY_CACHE_TTL_MS` for `authMode === 'none' || providerId === 'ollama'`, triggering `discoverEndpointModelMetadata()` (`GET /api/tags` + sequential `POST /api/show` per model) and synchronous `savePersistedDiscoveredModels()` on every turn.
2. **Database Lookup Redundancy:**
   - `ConversationService.resolveProviderAndModel()` fetched `providerConnectionRepo.getById()` and then `validateBotModelCompatibility()` fetched it a second time.
   - `BotRagService.retrieve()` must continue enforcing `botRepo.getByIdOnly(botId)` -> `authoritativeKbId` and `sourceRepo.getSearchableStats()` (tested explicitly for `DATABASE_ERROR` fail-closed handling), so only the duplicate connection query was removed.
3. **Timeout & Stream Lifecycle Hardening:**
   - `OllamaAdapter.streamText()` reset its single timer on chunk activity (`touch()`), without an independent cap (`generationTotalTimeoutMs`) on slow trickling streams, and did not release the `ReadableStreamDefaultReader` lock explicitly in `finally`.
4. **Renderer Streaming Allocation & Markdown Re-Parse Cost:**
   - `BotSessionContext.createStreamEventHandler()` ran an extra `updateChatState` call on every `text_delta` chunk before `scheduleDeltaFlush()`.
   - `MarkdownMessageContent` recreated its custom `components` prop object on every render and re-parsed completed paragraphs on every 16 ms token flush.

---

## 5. Optimizations Implemented (By Layer)

### 5.1 Pre-Turn Discovery & Metadata Caching
- **`src/main/providers/ollama/ollama-adapter.ts`**:
  - Added digest- and `modified_at`-validated `modelShowCache` so unchanged models skip `POST /api/show` on `/api/tags` refreshes, evicted deleted models automatically, bounded cold `/api/show` fetches to concurrency 4, and added `invalidateModelDiscoveryCache()`.
- **`src/main/providers/provider-registry.ts`**:
  - Updated `setDiscoveredModels()` to skip synchronous disk writes (`savePersistedDiscoveredModels()`) when the descriptor map is unchanged while refreshing the in-memory `updatedAt` timestamp.
- **`src/main/providers/provider-manager/provider-manager-service.ts`**:
  - Added optional `{ maxAgeMs?: number }` to `getAvailableModels()` and `refreshOllamaModelsIfConnected()`. Explicit Settings/Bot refreshes continue defaulting to live `/api/tags` checks (`maxAgeMs: 0`) so external model deletions purge immediately; endpoint updates invalidate `OllamaAdapter`'s show cache.
- **`src/main/ipc/conversation-handlers.ts` & `src/main/ipc/agent-handlers.ts`**:
  - Passed `{ maxAgeMs: 30_000 }` for pre-turn Ollama discovery checks.

### 5.2 Request Preparation & Provider Validation
- **`src/main/providers/capability-validator.ts` & `src/main/services/conversation-service.ts`**:
  - Added optional `preloadedConnection` to `validateBotModelCompatibility()` and passed the already-resolved `ProviderConnection` from `ConversationService.resolveProviderAndModel()`, eliminating the redundant SQLite query per turn.

### 5.3 Ollama Transport & Timeout Separation
- **`src/main/providers/ollama/types.ts` & `src/main/providers/ollama/ollama-adapter.ts`**:
  - Added `DEFAULT_OLLAMA_TOTAL_GENERATION_TIMEOUT_MS = 600_000` (`generationTotalTimeoutMs` option) alongside `DEFAULT_OLLAMA_GENERATION_TIMEOUT_MS = 180_000` idle stall timeout.
  - Updated `composeTimeoutAbortSignal()` and `resolveExecutionError()` to distinguish idle chunk stalls (`idle`), total request deadline expirations (`total`), and caller cancellations (`AbortError`), and ensured `reader.cancel()` + `reader.releaseLock()` execute in `finally`.

### 5.4 Streaming Smoothness & Renderer Optimization
- **`src/renderer/src/contexts/BotSessionContext.tsx`**:
  - Consolidated `stage: 'streaming'` into `flushBufferedDelta()` alongside `streamingText` updates, removing the redundant per-chunk `updateChatState` call on `text_delta`.
- **`src/renderer/src/components/chat/MarkdownMessageContent.tsx`**:
  - Memoized `ReactMarkdown` custom `components` with `useMemo` and added `splitStreamingMarkdownPrefix()` (only outside open fenced code blocks when `isGenerating && content.length > 400`) with a `memo`-wrapped `MemoizedMarkdownSection` for completed leading paragraphs.

---

## 6. After-Optimization Measurements & Before/After Comparison

| Scenario | Baseline Refresh (ms) | After Refresh (ms) | Delta | Baseline TTFT (ms) | After TTFT (ms) | Delta | Baseline Total (ms) | After Total (ms) | Delta |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `mock_chat_rag_6_models` | 82.71 | 0.29 | **-99.6%** | 96.14 | 22.65 | **-76.4%** | 413.30 | 318.69 | **-22.9%** |
| `mock_chat_no_rag_6_models` | 78.03 | 0.31 | **-99.6%** | 92.21 | 14.04 | **-84.8%** | 410.49 | 319.52 | **-22.2%** |

Other mocked counters (5-sample medians):
- `/api/tags` calls per warm turn: **1 -> 0**
- `/api/show` calls per warm turn: **6 -> 0**
- `db.prepare()` calls per turn: **33 -> 32**
- Node heap used (`heapMB`): **78.7 -> 75.6 MB** (RAG), **88.6 -> 82.3 MB** (no-RAG)

Live workstation after-optimization (`qwen3.5:4b`, warm):
- `live_chat_rag_warm`:
  - Sample 1 (within 30 s TTL): `refreshMs = 0.2 ms`, `ttftMs = 24,988.5 ms`, `totalMs = 36,503.1 ms`, `55` completion tokens (`4.78 tok/s`), `53` deltas, `33` DB queries.
  - Sample 2 (>30 s after Sample 1 started, TTL expired -> `/api/tags` only, `/api/show` skipped via digest cache): `refreshMs = 42.1 ms` (down from 94.6 ms), `ttftMs = 17,348.4 ms`, `totalMs = 27,096.5 ms`, `46` completion tokens (`4.72 tok/s`), `45` deltas, `33` DB queries.
- `live_chat_no_rag_warm`:
  - Sample 1 (within 30 s TTL): `refreshMs = 0.3 ms`, `ttftMs = 9,040.9 ms`, `totalMs = 24,797.8 ms`, `73` completion tokens (`4.63 tok/s`), `71` deltas, `32` DB queries.
  - Sample 2 (>30 s elapsed -> `/api/tags` only, `/api/show` skipped): `refreshMs = 36.4 ms` (down from 92.0 ms), `ttftMs = 13,409.9 ms`, `totalMs = 19,619.6 ms`, `33` completion tokens (`5.31 tok/s`), `32` deltas, `32` DB queries.
- `liveAgent`: `refreshMs = 0.4 ms` (down from 63.0 ms), `totalMs = 42,015.1 ms`, `toolEventsCount = 1`, `runStatus = 'failed'`.

Focused `step-13.5-cross-provider-audit.test.ts` pipeline benchmark (standalone run, `n = 20`):
- `retrieval`: `p50 = 2.55 ms`, `p95 = 3.23 ms`
- `prepareTurn10`: `p50 = 19.75 ms`, `p95 = 28.57 ms`
- `localTtft`: `p50 = 26.13 ms`, `p95 = 38.24 ms`
- `finalization`: `p50 = 5.40 ms`, `p95 = 13.14 ms`
- `localE2e`: `p50 = 31.76 ms`, `p95 = 43.84 ms`

---

## 7. Security, Isolation & Correctness Preservation

- **KB Isolation Invariant Preserved:** `BotRagService.retrieve()` continues resolving `authoritativeKbId` exclusively from `bots WHERE id = :bot_id` and scoping every SQLite/FTS5 query strictly to `authoritativeKbId`.
- **Zero Cloud Fallback:** Local Ollama bots remain strictly bound to local loopback endpoints (`http://127.0.0.1:...` / `http://localhost:...`) with no fallback to cloud providers.
- **External Model Deletion Safety:** Explicit refreshes (`maxAgeMs: 0`) still query `/api/tags` and evict deleted models from both `OllamaAdapter.modelShowCache` and `ProviderRegistry`.
- **Fenced Code & Citation Integrity:** `splitStreamingMarkdownPrefix()` never splits inside open ``` fences, and final non-streaming messages always render through the single canonical `ReactMarkdown` pass with `remarkCitations`.

---

## 8. Verification Results

All checks executed **after the final code edit**:
- `npm test`: **250 test files passed (250), 3,580 tests passed (3,580)** (includes `ollama-adapter.test.ts` tests 1–10, `ollama-bot-integration.test.ts`, `ollama-settings-management.test.ts`, `bot-rag-service.test.ts`, `conversation-service.test.ts`, `conversation-turn-service.test.ts`, `agent-task-service.test.ts`, `MarkdownMessageContent.test.tsx`, `Step135StreamingUi.test.tsx`, and all cloud provider test suites).
- `npm run lint`: **0 errors** (208 warnings).
- `npm run typecheck:node`: **passed (0 errors)**.
- `npm run typecheck:web`: **passed (0 errors)**.
- `npm run build`: **passed** (`electron-vite build` main 813 ms, preload 84 ms, renderer 781 ms).

---

## 9. Remaining Bottlenecks & Practical Recommendations

1. **Model Inference Speed Remains Hardware-Bound:** On CPU/integrated-GPU workstations, `qwen3.5:4b` spends ~9–25 s evaluating prompts and ~4.3–5.4 tok/s decoding tokens. Using smaller quantized models (e.g., 1B–3B) or GPU VRAM offloading has a far larger impact on live TTFT than further Main/IPC micro-optimizations.
2. **Pre-Turn TTL Behavior on Slow Local Turns:** Because slow local generations can exceed 30 s, a second prompt sent >30 s after the first will perform one fast `GET /api/tags` (~36–42 ms) while skipping `POST /api/show` via digest caching.
3. **Optional Future Work:** Adding SQLite `Statement` caching in high-frequency repositories could trim prepared-statement overhead slightly (~1–2 ms total), though SQLite queries are already <3 ms (`retrieval p50 = 2.55 ms`).
