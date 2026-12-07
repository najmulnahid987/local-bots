# Orbit — Phase 14, Step 14.6 Implementation Report
## Bot-Level Local AI Provider and Model Integration

**Phase:** 14 — Local AI (Ollama) Integration  
**Step:** 14.6 — Bot-Level Local AI Provider and Model Integration  
**Branch:** `main` (`HEAD` commit `f4e0a4fa0dbbc554eefc2981964c1c0c7850b98a`)  
**Status:** Complete & Verified (Stopped at Step 14.6 Gate)

---

## 1. Executive Summary

Phase 14 Step 14.6 integrates **Ollama (Local AI)** into Orbit's existing Bot-level configuration and execution pipelines so Bots can run completely offline using locally installed Ollama models without API keys, fake credentials, or unintended cloud fallbacks.

Specifically, Step 14.6 connects:
- **Bot configuration & discovery UI** (`BotConfigurationForm`, `CreateBotModal`, `EditBotModal`, `BotCard`, `BotList`, `WorkspaceBotsPage`) to Main-process Ollama runtime detection (`ollamaRuntime.detectRuntime` / `startRuntime`) and live installed-model discovery (`ollamaModels.listInstalledModels` / `refreshInstalledModels`).
- **Onboarding preference preselection** for brand-new Bots after live verification against actually installed chat-capable models (never re-selecting deleted models and never altering existing Bots).
- **Main-process Bot, Conversation, RAG, and Agent execution** with credential-free `authMode: 'none'` connections, live Main-process model registry sync, non-chat (embedding) model exclusion, explicit tool capability checks, strict KB isolation across all three response policies (`strict_kb_only`, `balanced_kb_first`, `general_ai_chat`), and zero cloud fallback on local errors.
- **KB backup export/import invariants** ensuring Ollama Bots survive archive round-trips cleanly without leaking secrets or leaving broken connection links.

---

## 2. Git Preflight, Final Working Tree, and Preserved Changes

- **Base HEAD:** `f4e0a4fa0dbbc554eefc2981964c1c0c7850b98a` (`f4e0a4f new phase step 3 complete`), branch `main...origin/main`.
- **Staged changes:** None (`git diff --cached --name-only` is empty; no commits, stage operations, or pushes performed).
- **Preserved files:** All pre-existing user changes and Step 14.4–14.5 files remain intact (`src/renderer/src/App.tsx`, `WorkspaceOverviewTab.tsx`, `docs/phase-14-local-ai/step-14.4-model-download-management-report.md`, `docs/phase-14-local-ai/step-14.5-first-run-local-ai-onboarding-report.md`, and Steps 14.1–14.5 services/UI).

---

## 3. Files Created and Modified in Step 14.6

### Created Files
1. `src/renderer/src/components/bots/ollama-bot-helpers.ts` — Helper constants and pure mapping utilities (`LOCAL_OLLAMA_DRAFT_CONNECTION_ID = '__local_ollama__'`, `isOllamaChatCapableModel`, `installedEntryToModelDescriptor`, `formatOllamaSize`, `getOllamaCapabilityLabels`).
2. `src/renderer/src/components/bots/BotConfigurationForm.ollama.test.tsx` — React Testing Library / Vitest component tests (4 tests) verifying credential-free connection provisioning, non-chat model exclusion, onboarding preference live validation, stopped runtime recovery, missing saved-model warning isolation, cloud Bot isolation, and workspace chat local recovery UI.
3. `src/main/providers/ollama/ollama-bot-integration.test.ts` — Main-process integration tests (3 tests) using real SQLite migrations (`in-memory`), `ProviderManagerService`, `ProviderRegistry`, `BotManagerService`, `ConversationService`, `ConversationExecutionService`, `AgentTaskService`, `BackupExportManager`, `BackupImportManager`, and mock loopback HTTP Ollama server.
4. `docs/phase-14-local-ai/step-14.6-bot-level-local-ai-integration-report.md` — This Step 14.6 verification report.

### Modified Files
1. `src/main/providers/capability-validator.ts` — Rejects non-chat Ollama models (`providerId === 'ollama' && model.capabilities.streaming === false`) during `validateBotModelCompatibility`.
2. `src/main/providers/provider-manager/provider-manager-service.ts` — Added `refreshOllamaModelsIfConnected(connectionId)` to refresh live installed Ollama models into `providerRegistry` when a connection uses `authMode === 'none'` or `providerId === 'ollama'`.
3. `src/main/services/agent-task-service.ts` — Fixed credential-free `AgentTaskService.dispatchTask` execution: avoids `credentialVault.retrieve(...)` (`CREDENTIALS_NOT_FOUND`) when `connection.authMode === 'none' || connection.providerId === 'ollama'`, supports injected `registry?: ProviderRegistry` (`deps.registry ?? providerRegistry`), and surfaces clear `MODEL_NOT_SUPPORTED` guidance when a local model lacks native tool support (`tools: false`).
4. `src/main/ipc/bot-handlers.ts` — Accepts optional `providerManager`, calling `refreshOllamaModelsIfConnected` before `botManager.createBot` / `botManager.updateBot` so newly pulled or existing Ollama models validate cleanly on save.
5. `src/main/ipc/conversation-handlers.ts` — Accepts optional `botRepository`, `conversationRepository`, and `providerManager`, running `refreshBotOllamaModelsIfNeeded` before `sendMessage` and `retryLastUserMessage`.
6. `src/main/ipc/agent-handlers.ts` — Passes `bot.providerConnectionId` to `providerRegistry.getModel(providerId, targetModelId, bot.providerConnectionId)`, refreshes live Ollama models via optional `providerManager` prior to capability validation, and clarifies native tool capability error copy.
7. `src/main/index.ts` — Wires `providerManager`, `botRepo`, and `conversationRepo` into `registerBotIpcHandlers`, `registerConversationIpcHandlers`, and `registerAgentIpcHandlers`.
8. `src/renderer/src/components/bots/BotConfigurationForm.tsx` — Native Ollama Local AI integration (draft connection provisioning on submit, Main-process live runtime/model discovery, chat-capable filtering, capability pills, stopped/not-installed/unavailable recovery actions, compact Step 14.4 `OllamaModelManagerPanel` drawer, scoped missing saved-model warning, per-connection draft model preservation, and onboarding suggestion revalidation).
9. `src/renderer/src/components/bots/BotCard.tsx`, `src/renderer/src/components/bots/BotList.tsx`, `src/renderer/src/pages/workspace/WorkspaceBotsPage.tsx` — Optional `providerId` / `providerByConnectionId` display so Bot cards label Ollama Bots cleanly as `"Local AI (Ollama)"`.
10. `src/renderer/src/pages/workspace/BotConversationsWorkspacePage.tsx` — Renders `"Local AI · Ollama"` workspace badge (`bot-local-ai-badge`) and inline lazy recovery buttons (`Start Ollama`, `Download Ollama`, `Bot Settings`, `Retry`) on local execution errors without triggering background polling when healthy.

---

## 4. Bot Configuration & Model Discovery Behavior

- **Credential-Free Connection Selection:** Both persisted `ollama` (`authMode: 'none'`) connections and a synthetic `LOCAL_OLLAMA_DRAFT_CONNECTION_ID` option (`"Ollama — Local AI (No API Key)"`) appear in `BotConfigurationForm`. Selecting the draft option and submitting automatically provisions a credential-free `provider_connections` row via `window.api.providers.createConnection({ providerId: 'ollama', label: 'Local AI (Ollama)' })` before Bot creation/update.
- **Installed Chat-Model Filtering:** `BotConfigurationForm` queries Main-process `ollamaRuntime.detectRuntime()` and `ollamaModels.listInstalledModels()` / `refreshInstalledModels()` (falling back cleanly to `providers.getAvailableModels`). `isOllamaChatCapableModel` excludes embedding-only models (`streaming === false` or `'embedding'` / `'-embed'` / `'nomic-embed'` without completion capability) and notes how many non-chat models were excluded.
- **Rich Model Metadata Display:** Displays formatted size (`formatOllamaSize`), context window, quantization level, and capability badges (`Tools`, `Vision`, `Thinking`) plus a `"No API Key Required"` badge and inline Step 14.4 `"Install or Manage Local Models"` drawer (`<OllamaModelManagerPanel compact={true} />`).
- **Missing Saved Model & Runtime Failure States:**
  - Stopped runtime shows `bot-ollama-stopped` with `"Start Ollama"` and `"Try again"` buttons.
  - Missing installation shows `bot-ollama-not-installed` with `"Download Ollama"` (`ollamaRuntime.openDownloadPage()`).
  - Editing a Bot whose saved `modelId` was deleted externally displays `ollama-missing-model-alert` (strictly scoped to `providerConnectionId === initialProviderConnectionId` so switching providers clears the alert properly), lets users pick another installed model or switch to a Cloud provider, and preserves per-connection draft choices in `draftModelByConnectionRef`.
- **Onboarding Preference Revalidation:** On brand-new Bot creation (`!initialProviderConnectionId && !initialModelId`), once `isLoadingMetadata === false`, `BotConfigurationForm` checks `ollamaOnboarding.getState()`. Only if `onboardingStatus === 'completed' && selectedAIPath === 'local'` AND live Ollama discovery confirms `selectedLocalModelId` is still installed and chat-capable does it preselect Ollama and that model (`skipAutoOllamaRefreshConnRef` prevents duplicate discovery calls during initialization). If the saved onboarding model was deleted externally, Orbit surfaces `ollama-onboarding-missing-note` with an empty model selection (`''`). Existing Bots and Cloud Bots are never altered.

---

## 5. Execution Pipeline, Agent, RAG & No-Cloud-Fallback Guarantees

1. **Per-Bot Model Isolation & No Global State:** `BotManagerService`, `ConversationExecutionService`, `ConversationService`, and `AgentTaskService` resolve each Bot's saved `providerConnectionId` and `modelId` independently from SQLite `bots` and `provider_connections`. Two Ollama Bots in the same Knowledge Base run distinct configured models without cross-contamination.
2. **RAG & All Three Response Policies:** Local Ollama Bots inherit Orbit's authoritative KB firewall (`c.knowledge_base_id = :authoritative_kb_id`) and support all three `responsePolicy` modes: `strict_kb_only`, `balanced_kb_first`, and `general_ai_chat`.
3. **Credential-Free Agent Execution & Capability Guards:**
   - `AgentTaskService.dispatchTask` explicitly skips `credentialVault.retrieve` when `connection.authMode === 'none' || connection.providerId === 'ollama'`, invoking `providerRegistry.getModel(connection.providerId, bot.modelId, connection.id)`.
   - Both `registerAgentIpcHandlers` and `AgentTaskService` enforce `model.capabilities.tools === true` for native tool calls and surface explicit `MODEL_NOT_SUPPORTED` errors for models without tool support (`"Model <id> does not support native Agent tool execution. Enable a tool-capable local model or Cloud AI connection in Bot Settings..."`), never silently dropping tools or falling back to a cloud model.
   - `capabilities.imageInput` remains false for text-only Ollama models so unsupported vision requests are blocked cleanly.
4. **Streaming & Zero Cloud Fallback:** `ConversationTurnService` / `ConversationService` stream Ollama tokens, propagate `AbortSignal` cancellations cleanly, and convert unreachable/timeout/missing-model errors into structured user errors without retrying against any configured OpenAI/Anthropic/Google/other cloud connection.

---

## 6. Backup Export / Import Compatibility

Verified in `src/main/providers/ollama/ollama-bot-integration.test.ts` (Test 3):
- Exporting a Knowledge Base containing an Ollama Local AI Bot strips `providerConnectionId` in the archive (`exportBotDtoSchema` `.strict()`), preserves `modelId`, `responsePolicy`, and `enabledTools`, and emits zero API keys or secret references (`secret_scan`).
- Importing the archive into SQLite restores the Bot with `provider_connection_id: null` until the user attaches an active local/cloud connection in Bot Settings; after reconnecting, both `ConversationService` and `AgentTaskService` resume cleanly.

---

## 7. Verification Results

All build, lint, targeted, and full-repository Vitest suites below ran cleanly **after the final source code edit** (`BotConfigurationForm.tsx`):

| Check | Scope / Command | Outcome | Notes |
| --- | --- | --- | --- |
| ESLint | `npm run lint -- --quiet` | **Passed** (`LINT_EXIT=0`, 0 errors) | Clean across entire repo |
| Typecheck & Production Build | `npm run build` (`typecheck:node`, `typecheck:web`, `electron-vite build`) | **Passed** (`BUILD_EXIT=0`) | `out/main/index.js` (`1,816.43 kB`), `out/preload/index.js` (`285.32 kB`), `out/renderer/assets/index--M_KV9uu.js` (`2,595.98 kB`) |
| Targeted Step 14.6 & Regression Suites | `npx vitest run src/main/providers/ollama/ollama-bot-integration.test.ts src/renderer/src/components/bots/BotConfigurationForm.ollama.test.tsx src/main/providers/capability-validator.test.ts src/main/services/agent-task-service.test.ts src/main/services/conversation-manager.test.ts src/main/services/backup-import-manager.test.ts src/main/services/bot-rag-service.test.ts src/main/services/knowledge-base-only-policy.test.ts` | **8 test files passed (8), 162 tests passed (162)** (`TARGET_SUITE_EXIT=0`, 6.75s) | Includes 3 tests in `ollama-bot-integration.test.ts` and 4 tests in `BotConfigurationForm.ollama.test.tsx` |
| Full Repository Test Suite | `npm test` (`vitest run`) | **248 test files passed (248), 3571 passed (3571)** (`FULL_TEST_EXIT=0`, 63.95s) | Zero failures, zero skipped suites |
| Real Electron UI Captures | `capture-step146.cjs` against `electron-vite` bundle | **Passed** (`CAPTURE_EXIT=0`, 0 console errors) | 5 PNGs inspected visually |

### Live Workstation Ollama Verification (`qwen3.5:4b`)

Executed against the live workstation Ollama server (`v0.40.21` at `http://127.0.0.1:11434`) using an in-memory SQLite database (`0` vault files written, `0` `%APPDATA%` mutations, and `0` models pulled or deleted):
- **Provider connection:** Created credential-free `ollama` connection (`authMode: "none"`, `hasCredential: false`, `vaultFilesCount: 0`).
- **Bot & KB RAG Chat Execution:** Created a `strict_kb_only` Local Bot assigned to existing model `qwen3.5:4b` (`tools: true, vision: true, reasoning: true`), ingested KB test chunk containing `"ORBIT-LOCAL-146"`, and streamed an end-to-end grounded response (`streamChunkCount: 18`, `finishReason: "stop"`, `durationMs: 102530`, `usage: { promptTokens: 454, completionTokens: 456, totalTokens: 910 }`, response: `"The Orbit Workstation Code Name is ORBIT-LOCAL-146 [1]."`). *(Ran against the final Main-process codebase; only `BotConfigurationForm.tsx` in Renderer changed subsequently to fix initialization double-refresh.)*

### Real Electron Visual Captures Inspected (`scratch/screenshots/`)
1. `step146-01-create-bot-ollama.png` — Create Bot modal with `Ollama — Local AI` preselected, `qwen3.5:4b · 3.1 GB · Q4_K_M`, metadata (`262K ctx · Tools · Vision · Thinking · 3.1 GB · No API key`), `"No API Key Required"`, onboarding suggestion banner, `"Install or Manage Local Models"`, and Chat Response Style options. *(Freshly re-captured and visually inspected after the final `BotConfigurationForm.tsx` edit.)*
2. `step146-02-bot-ollama-stopped.png` — Stopped runtime state displaying `"Ollama is installed, but not running"` with `"Start Ollama"` and `"Try again"` recovery buttons.
3. `step146-03-edit-bot-missing-model.png` — Edit Bot modal alerting that saved model `deleted-model:7b` is no longer installed without crashing or silently substituting another model.
4. `step146-04-overview-local-bots.png` — Knowledge Base Overview workspace listing active Bots and entry point to Create AI Bot.
5. `step146-05-workspace-chat-local.png` — Bot Conversations Workspace displaying `Local Policy Analyst`, `qwen3.5:4b`, `"Local AI · Ollama"` green badge, canonical empty conversation state, and `Chat` / `Agent Task` mode toggle + composer.

---

## 8. Explicitly Deferred Items (Step 14.7+)

In accordance with Step 14.6 scope boundaries:
- Global **Settings → Ollama** dedicated management console, runtime endpoint configuration panel, and global model cleanup views remain deferred to **Step 14.7**.
- Step 14.6 stops cleanly at the phase gate awaiting review before starting Step 14.7.
