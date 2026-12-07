# Phase 14, Step 14.4 — Local AI Model Download and Management Implementation Report

**Project:** Orbit (Local-First Multi-Model AI Agent Workspace)  
**Phase:** Phase 14 — Local AI Integration (Post-MVP Expansion)  
**Step:** 14.4 — Local AI Model Download and Management  
**Status:** Complete (Automated Controlled Loopback HTTP/UI Tests, Lint, Typecheck/Build, and Read-Only Live Ollama Verification Passed; Real Model Pull/Delete Not Executed Without Explicit Download Approval)  
**Date:** 2026-12-07  

---

## 1. Initial Git Branch and HEAD

- **Branch:** `main...origin/main`
- **Initial Preflight HEAD:** `db064bba8708d4991bdb5e3aacb655721e85b3d6` (`update some ui and make it much more cleaner`)
- **Final Observed HEAD:** `f4e0a4f` (`new phase step 3 complete`, committed externally while tests were executing; this agent performed zero `git add`, `git commit`, or `git push` operations).

## 2. Initial & Final Git Status

- **Staged Files:** `0`
- **Initial Working-Tree Baseline:** Pre-existing user UI/Canvas/sidebar/RAG modifications and completed Step 14.1–14.3 files (`M` and `??`).
- **Final Working-Tree State (`git status --short --branch`):** `0` staged files; `7` modified files (`src/main/ipc/ollama-model-management-handlers.ts`, `src/main/providers/ollama/ollama-model-manager-service.ts`, `src/main/providers/ollama/ollama-pull-tracker.ts`, `src/main/providers/ollama/types.ts`, `src/renderer/src/components/ollama/OllamaRecommendationsPanel.tsx`, `src/renderer/src/components/ollama/OllamaSetupGuide.tsx`, `src/shared/ollama-model-management.ts`) and `5` untracked files (`docs/phase-14-local-ai/step-14.4-model-download-management-report.md`, `src/main/providers/ollama/ollama-model-manager-service.test.ts`, `src/main/providers/ollama/ollama-pull-tracker.test.ts`, `src/renderer/src/components/ollama/OllamaModelManagerPanel.test.tsx`, `src/renderer/src/components/ollama/OllamaModelManagerPanel.tsx`).

## 3. Existing User Modifications Identified and Preserved

- All pre-existing user changes and all prior Step 14.1–14.3 components were preserved intact without destructive Git operations (`reset`, `clean`, `restore`, `stash`), staging, commits, or pushes.

## 4. Step 14.1–14.3 Components Inspected and Reused

- `OllamaAdapter` (`src/main/providers/ollama/ollama-adapter.ts`): extended with `pullModelStream()` (`POST /api/pull`) and `deleteModel()` (`DELETE /api/delete`) over the existing validated loopback HTTP boundary (`endpoint-security.ts`).
- `OllamaRuntimeService` (`src/main/providers/ollama/ollama-runtime-service.ts`): reused cleanly for runtime detection and `/api/tags` + `/api/show` model discovery (`connectAndDiscoverModels()`), automatically syncing `ProviderManagerService` and `ProviderRegistry`.
- `HardwareDetectionService` (`src/main/providers/ollama/hardware-detection-service.ts`) and `LocalModelCatalog` (`src/main/providers/ollama/local-model-catalog.ts`): reused cleanly for preflight storage checks, curated model allowlist enforcement, and friendly display names.
- `OllamaSetupGuide.tsx` and `OllamaRecommendationsPanel.tsx`: extended to host model confirmation, live progress, verification, and deletion management UI.

---

## 5. Model Pull API Integration

- Implemented `OllamaAdapter.pullModelStream(modelId, { endpointUrl, signal })` targeting `POST /api/pull` with `{ model, stream: true }` over `buildValidatedOllamaApiUrl(baseUrl, '/api/pull')` (`redirect: 'manual'`, zero `insecure: true`).
- `OllamaModelManagerService` enforces explicit user approval (`approved === true`) and restricts initiated pulls strictly to models curated in `LocalModelCatalog`, rejecting arbitrary renderer-supplied tags or filesystem paths.

## 6. Download Operation State Machine

Implemented in `OllamaPullProgressTracker` (`src/main/providers/ollama/ollama-pull-tracker.ts`) with states:
`idle`, `preparing`, `pulling_manifest`, `downloading`, `verifying`, `writing_manifest`, `cleaning`, `completed`, `failed`, `interrupted`, `verification_failed`.
- Terminal states (`completed`, `failed`, `interrupted`, `verification_failed`) are locked permanently against late or out-of-order stream events.
- Main-process operation history retains at most `10` completed snapshots (`MAX_RETAINED_OPERATION_HISTORY`) and no database migration was created for transient progress.

## 7. NDJSON Parsing

- `OllamaAdapter.pullModelStream` reads streamed bytes through `TextDecoder('utf-8', { fatal: false })`, splits across `\r?\n`, buffers partial trailing lines across network chunks, ignores blank lines, validates every parsed object against `ollamaPullStreamEventSchema`, catches HTTP 4xx/5xx error payloads, catches embedded `{ error }` events (distinguishing `model_not_found` from network errors), and emits structured errors if EOF occurs before `{ status: 'success' }`.

## 8. Multiple-Layer Progress Aggregation

- Unique layers are tracked per `digest` in `OllamaPullProgressTracker`.
- When all discovered layers report positive `total` bytes, aggregate `progressPercent` (`0..100`) sums completed and total bytes across every distinct digest, clamping per-layer `completedBytes <= totalBytes` and ignoring `0`/missing totals cleanly.
- Whenever any layer total is missing or unknown, `isIndeterminate` remains `true` and numeric percentages are withheld (`undefined`). Newly discovered layers dynamically update totals without producing `NaN`, negatives, or `>100%`.

## 9. Progress IPC Contracts

- Defined in `src/shared/ollama-model-management.ts` and exposed cleanly via `window.api.ollamaModels` (`src/preload/index.ts`, `src/preload/index.d.ts`):
  - `getPullPreflight`, `pullModel`, `retryPull`, `stopPullMonitoring`, `getPullStatus`, `onPullProgress`, `listInstalledModels`, `refreshInstalledModels`, `getModelDetails`, `getDeletePreflight`, `deleteModel`.
- `onPullProgress` emits snapshots scoped per `operationId` and `modelId` exclusively to the validated main window; `getPullStatus()` allows UI remounts after navigation to restore live operation state.

## 10. Concurrency and Duplicate-Operation Behavior

- Enforces a safe **one-active-download policy** matching Ollama's documented shared-progress behavior across `/api/pull` calls.
- Duplicate `startPull` requests for the *same* currently pulling `modelId` coalesce cleanly (`coalesced: true`) onto the active operation without issuing a second `POST /api/pull`.
- Requests for a *different* model while a pull is active are rejected cleanly until the active pull finishes or monitoring stops.

## 11. Cancellation Findings and Actual Guarantees

- **Unsupported Server-Side Cancellation:** Ollama's documented `POST /api/pull` API does not expose a dedicated cancellation endpoint or cancel flag; aborting a client HTTP request stops Orbit's reader, while Ollama's Go daemon may finish buffering or writing active `-partial` chunks in the background.
- **Honest Behavior:** Orbit does **not** advertise a fake "Cancel server download" claim and **never kills** the Ollama server or desktop app or deletes `-partial` blobs. Instead, Orbit provides `stopMonitoringPull()` (**Stop monitoring**), which aborts Orbit's local HTTP reader cleanly, sets `phase: 'interrupted'`, preserves the recoverable operation state, and clearly informs the user that Ollama may continue downloading in the background.

## 12. Retry / Resume Implementation

- Failed, interrupted, or verification-failed operations keep the selected `modelId` and offer **`Retry download`** (`retryPull(modelId, true)`), which re-checks `/api/tags` first and re-invokes `POST /api/pull` to use Ollama's documented `-partial` blob resume behavior when supported (noting honestly that Ollama's default pruning on server restart may clear unpruned partial blobs unless `OLLAMA_NOPRUNE` is active).

## 13. Model Installation Verification

- Receiving `{ status: 'success' }` from `POST /api/pull` advances to `verifying`, never directly to `completed`.
- Orbit executes `runtimeService.connectAndDiscoverModels()` (`/api/tags` + `/api/show` + `ProviderRegistry` refresh) and explicit `adapter.showModel(modelId)` check; only if the exact model ID appears and validates does Orbit transition to `completed` (**Your AI model is ready**). Otherwise it reports `verification_failed`.

## 14. Installed Model Management

- `listInstalledModels()` and `refreshInstalledModels()` retrieve live `/api/tags` + `/api/show` metadata, enrich with `/api/ps` loaded status, friendly catalog names where matched, verification badges, custom/external tags, and Bot references.
- Distinguishes `ready`, `empty`, `server_unavailable`, `discovery_failed`, and `malformed_response`, and supports manual Refresh, pull completion refresh, post-delete refresh, and panel remount refresh.

## 15. Model Deletion Safeguards

- Executed strictly via `DELETE /api/delete` (`OllamaAdapter.deleteModel`) using exact verified installed model IDs (never filesystem paths or CLI commands).
- `getDeletePreflight()` inspects live `/api/ps` loaded status and referencing Bots, warns that re-downloading will be required and that shared layers mean exact freed bytes cannot be guaranteed, and requires explicit **`Confirm Delete`** approval before deletion.
- Post-deletion runs `listInstalledModels()` again to verify removal via `/api/tags`.

## 16. Bot Assignment Handling

- `src/main/index.ts` supplies `listBotsReferencingModel` querying SQLite `bots` joined with `provider_connections` (`provider_id = 'ollama' OR auth_mode = 'none'`) and `knowledge_bases`.
- Affected Bots are surfaced in both the installed list and the Delete Confirmation Dialog; Bot instructions, Knowledge Base bindings, conversations, and provider fields remain preserved untouched without silent reassignment.

## 17. Storage Preflight

- `getPullPreflight()` reuses `HardwareDetectionService` disk detection (`minimumFreeStorageBytes` vs `estimatedDownloadBytes * 1.15`).
- Blocks downloads cleanly if reliable free storage is clearly insufficient, warns honestly when disk space is tight or unavailable/unknown, and never fabricates free bytes.

## 18. UI Implementation

- Created `src/renderer/src/components/ollama/OllamaModelManagerPanel.tsx` implementing:
  - Download Confirmation Dialog (size, free storage, technical model ID toggle, internet reminder, blockers/warnings).
  - Live **Downloading your AI model** progress panel (percentage or honest indeterminate bar, byte totals, status text, **Stop monitoring**, **Retry download**).
  - **Your AI model is ready** verified completion state.
  - **Installed models** list with **Refresh installed**, **View details**, custom/external badges, Bot assignment indicators, and Bot-aware Delete Confirmation Dialog.
- Integrated `Download` buttons (only for non-installed catalog entries) into `OllamaRecommendationsPanel.tsx` and toggleable `<OllamaModelManagerPanel />` into `OllamaSetupGuide.tsx`.

## 19. Security and Privacy Behavior

- All network requests execute solely in Main process over `validateOllamaBaseUrl` / `buildValidatedOllamaApiUrl` (`127.0.0.1` loopback, `redirect: 'manual'`).
- Renderer cannot pass endpoint URLs, arbitrary pull tags, or filesystem deletion paths; IPC sender validation + strict Zod schemas guard every handler.
- Zero credentials, zero telemetry, zero cloud fallbacks, zero manual file deletions, and zero Ollama CLI spawns.

## 20. Dependencies Added

- **None (`0` dependencies added).**

---

## 21. Files Created

- `src/shared/ollama-model-management.ts`
- `src/main/providers/ollama/ollama-pull-tracker.ts`
- `src/main/providers/ollama/ollama-model-manager-service.ts`
- `src/main/ipc/ollama-model-management-handlers.ts`
- `src/renderer/src/components/ollama/OllamaModelManagerPanel.tsx`
- `src/main/providers/ollama/ollama-pull-tracker.test.ts`
- `src/main/providers/ollama/ollama-model-manager-service.test.ts`
- `src/renderer/src/components/ollama/OllamaModelManagerPanel.test.tsx`
- `docs/phase-14-local-ai/step-14.4-model-download-management-report.md`

## 22. Files Modified

- `src/shared/ipc.ts`
- `src/main/providers/ollama/types.ts`
- `src/main/providers/ollama/errors.ts`
- `src/main/providers/ollama/ollama-adapter.ts`
- `src/main/providers/ollama/index.ts`
- `src/main/ipc/index.ts`
- `src/main/index.ts`
- `src/preload/index.ts`
- `src/preload/index.d.ts`
- `src/renderer/src/components/ollama/OllamaRecommendationsPanel.tsx`
- `src/renderer/src/components/ollama/OllamaSetupGuide.tsx`

---

## 23. Targeted Test Results

`npx vitest run src/main/providers/ollama/ src/renderer/src/components/ollama/ src/renderer/src/components/settings/ProviderConnections.test.tsx src/main/providers/provider-manager/provider-manager-service.test.ts src/main/ipc/provider-bridge.test.ts`
- **Result:** `15` test files passed (`15`), `176` tests passed (`176`), duration `9.16s` (`TARGETED_EXIT=0`).
  - Controlled local `http.createServer` loopback tests verified real NDJSON split chunks, multi-event chunks, embedded error payloads, malformed JSON, EOF interruption, HTTP 4xx/5xx, pull timeout, duplicate coalescing, `stopMonitoringPull` + retry, post-pull `/api/tags` + `/api/show` verification failure & success, external models, Bot-referenced deletion preflight, and post-delete verification.

## 24. Full Test Results

`npm test` (`vitest run`)
- **Result:** `244` test files passed (`244`), `3,555` tests passed (`3,555`), duration `97.24s` (`FULL_TEST_EXIT=0`).

## 25. Lint Results

- Targeted `npx eslint --fix` on Step 14.4 files: `OUR_ESLINT_EXIT=0`.
- Full repository `npm run lint -- --quiet`: `REPO_LINT_EXIT=0` / `LINT_EXIT=0`.

## 26. Typecheck and Production Build Results

- `npm run build` (`npm run typecheck && electron-vite build`): `BUILD_EXIT=0`:
  - `out/main/index.js`: `1,790.18 kB`
  - `out/preload/index.js`: `280.81 kB`
  - `out/renderer/assets/index-YNBxwqMp.js`: `2,479.06 kB`

## 27. Live Ollama Verification (Read-Only)

Executed `OllamaModelManagerService` read-only against the workstation's live Ollama server (`v0.40.21`):
- `listInstalledModels()`: `status: "ready"`, detected `qwen3.5:4b` (`Qwen 3.5 (4B)`, `3,324,173,934` bytes, `4.2B`, `Q4_K_M`, `isCurrentlyLoaded: false`, `verifiedMetadata: true`).
- `getModelDetails('qwen3.5:4b')`: `found: true` (`/api/show` succeeded).
- `getPullPreflight('qwen3.5:4b')`: `alreadyInstalled: true`, `requiresExplicitApproval: false` (blocks redundant pull cleanly).
- `getPullPreflight('qwen3.5:0.8b')`: `alreadyInstalled: false`, `estimatedDownloadBytes: 1,073,741,824`, `availableStorageBytes: 49,386,012,672`, `storageSufficient: true`, `requiresExplicitApproval: true`, `blockers: []`.
- `getDeletePreflight('qwen3.5:4b')`: `installed: true`, `isCurrentlyLoaded: false`, accurate deletion/shared-layer warnings displayed (no deletion executed).

## 28. Real Download Verification Status

- **Not executed (pending explicit user download approval):** Per prompt §18, no live internet download (`POST /api/pull`) or deletion (`DELETE /api/delete`) was run against the user's real Ollama storage. Streaming NDJSON parsing, multi-layer progress aggregation, verification, monitoring stop/retry, and deletion were tested deterministically against controlled loopback `node:http` test servers.

## 29. Remaining Limitations

- Client-side `stopMonitoringPull` cannot guarantee upstream Ollama server daemon cancellation because `POST /api/pull` lacks a server cancel endpoint.
- Resumability after server restarts depends on Ollama's `-partial` blob retention settings (such as `OLLAMA_NOPRUNE`).
- Real upstream Ollama registry network pull has not been executed live without explicit approval.

## 30. Confirmation Regarding Subsequent Steps

Confirmed: **Step 14.5 and subsequent steps (first-run welcome screen, full onboarding wizard, Bot default switching, etc.) were not started.** Stopping here for user review and explicit authorization.
