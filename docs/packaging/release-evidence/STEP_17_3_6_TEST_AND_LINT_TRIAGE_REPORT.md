# Orbit — Step 17.3.6: Test & Lint Triage Report

**Date:** 2026-12-21  
**Step:** Phase 17.3.6 (`G-09` & `G-10` Triage and Resolution)  
**Target Artifact Reference:** `dist/Orbit-1.0.0-win-x64-setup.exe` (unchanged from Step 17.2.5)  
**Authoritative Result:** **PASS** (All `277/277` test files / `3,826/3,826` tests pass; `npm run lint` exits `0` with `0` errors; `npm run typecheck` and `npm run build` exit `0`)

---

## 1. Initial Repository Status & Safety Checks

- **Repository Root:** `<REPO_ROOT>`
- **Branch / Base Commit:** `main` at `0323223`
- **Safety Verification:**
  - Confirmed pre-existing Phase 17 working-tree files (`README.md`, `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`, and `docs/packaging/release-evidence/STEP_17_3_{1,2,4,5}_*.md`) were intact and preserved.
  - Confirmed existing `dist/` release artifacts (`dist/Orbit-1.0.0-win-x64-setup.exe`, `dist/win-unpacked/Orbit.exe`) were not rebuilt or modified.
  - Confirmed developer `%APPDATA%\local-first-ai-workspace` user data and running background `electron.exe` (`PID 14784`) were untouched.
  - Confirmed no `git reset`, `git clean`, commits, or tags were executed.

---

## 2. Test Baseline & Observed Failures

A fresh baseline run of `npm run test` (`vitest run` with default unrestricted 12-core worker parallelism) produced:

- **Exit Code:** `1`
- **Files:** `10 failed | 267 passed (277)`
- **Tests:** `10 failed | 3816 passed (3826)`
- **Duration:** `202.90s`

### Baseline Breakdown

| # | Test File | Baseline Failure Mode | Sequential / Root-Cause Classification |
|---|---|---|---|
| 1 | `src/main/agents/ai-sdk-tool-mapper.test.ts` | Assertion failure at `:47` (`expect(mapped.parameters).toBeDefined()`) | Stale test expectation against AI SDK v7 `tool({ description, inputSchema })` |
| 2 | `src/renderer/src/App.test.tsx` | Assertion failure at `:46` (`manage your application preferences.`) | Stale UI subtitle text vs [`SettingsPage.tsx`](../../../src/renderer/src/pages/SettingsPage.tsx#L45) |
| 3 | `src/main/ipc/provider-bridge.test.ts` | Test 32 timeout/flake (`finishEvent`) | Non-deterministic `setTimeout(..., 60/30)` waits instead of `vi.waitFor(...)` |
| 4 | `src/main/documents/benchmarks/benchmark.test.ts` | Test 6 `5000ms` timeout | CPU/disk starvation under parallel worker thrashing (passed cleanly with `--maxWorkers=1`) |
| 5 | `src/main/documents/benchmarks/step-16-7-golden-corpus.test.ts` | Test 3 `60000ms` timeout | CPU/disk starvation under parallel worker thrashing (passed cleanly with `--maxWorkers=1`) |
| 6 | `src/main/documents/extraction/step-16-4-extractors.test.ts` | `page.html` `5000ms` timeout | CPU/disk starvation under parallel worker thrashing (passed cleanly with `--maxWorkers=1`) |
| 7 | `src/main/documents/lifecycle/document-lifecycle-service.test.ts` | Test 4b `5000ms` timeout | CPU/disk starvation under parallel worker thrashing (passed cleanly with `--maxWorkers=1`) |
| 8 | `src/main/documents/extraction/workers/worker-boundary.test.ts` | Test 12 OCR worker `5000ms` timeout | CPU/disk starvation under parallel worker thrashing (passed cleanly with `--maxWorkers=1`) |
| 9 | `src/main/packaging-config.test.ts` | Test 2 `5000ms` timeout (`app-builder-lib` + `computeFileSets()`) | CPU/disk starvation + ~2.3–2.9s cold `app-builder-lib` / filesystem scan exceeding default `5000ms` |
| 10 | `src/main/providers/step-13.5-cross-provider-audit.test.ts` | Test 6 `5000ms` timeout | CPU/disk starvation under parallel worker thrashing (passed cleanly with `--maxWorkers=1`) |

*(Note: `agent-tool-execution-regression.test.ts` passed in the initial baseline, but during subsequent intermediate runs under `maxWorkers: 4`, two additional sub-millisecond timing races surfaced and were diagnosed: Test 12 of `agent-tool-execution-regression.test.ts` and Test 3 of `startup-reconciliation-service.test.ts`.)*

---

## 3. Root-Cause Analysis for Each Failure

1. **AI SDK Tool Schema Field Mismatch (`ai-sdk-tool-mapper.test.ts:47`):**
   - `ai@7.0.164` (`src/main/agents/ai-sdk-tool-mapper.ts`) returns `{ description, inputSchema, execute }` from `tool(...)`, whereas test line `47` still checked deprecated `mapped.parameters`.
2. **Stale Settings Subtitle Assertion (`App.test.tsx:46`):**
   - `SettingsPage.tsx:45` renders `"Manage local AI, providers, diagnostics, and privacy."`, while `App.test.tsx` still matched legacy `"manage your application preferences."`.
3. **Timer-Based Async Stream Synchronization (`provider-bridge.test.ts`):**
   - Tests 31–36 waited a fixed `60ms` or `30ms` via `setTimeout` for mock stream completion and cleanup callbacks; under worker load, callbacks fired after `60ms`.
4. **Millisecond Clock Boundary in Test Fixture (`agent-tool-execution-regression.test.ts:766,836`):**
   - Tests 11 and 12 passed `indexed_at: Date.now()` without `created_at` to `KnowledgeSourceRepository.create()`. When Windows `Date.now()` ticked `+1ms` between object-literal construction and `create()` computing `const now = Date.now()`, `indexed_at < created_at` violated SQLite `CHECK constraint failed: indexed_at IS NULL OR indexed_at >= created_at` (while Tests 1–10 and 13–15 had avoided this via `Date.now() + 1000`).
5. **Sub-Millisecond NTFS `mtimeMs` Comparison (`startup-reconciliation-service.ts:330`):**
   - With `stagingTtlMs: 0` ("immediate expiration"), `StartupReconciliationService.cleanupAbandonedStagingDirectories()` checked `now - stat.mtimeMs >= this.stagingTtlMs`. On Windows NTFS, `fs.statSync().mtimeMs` carries fractional sub-millisecond precision that can exceed integer `Date.now()`, making `now - stat.mtimeMs` slightly negative (e.g. `-0.5`) so `< 0` failed to clean abandoned staging directories created in the same millisecond.
6. **Unbounded Parallel Worker Thrashing & `app-builder-lib` Scan Time (`vitest.config.ts`, `packaging-config.test.ts`):**
   - Default Vitest parallelization spawned simultaneous worker pools running child-process document extraction/OCR/golden-corpus suites and CJS `app-builder-lib` file-set scanning concurrently, starving tests with 5000ms budgets. Lowering Vitest `maxWorkers` to `2` eliminated child-process thrashing across all extraction/corpus tests (verified with `document-ingestion-service.test.ts` Test 24 dropping from `5257ms` to `867ms`), while `packaging-config.test.ts` Test 2 was given an explicit `15_000ms` budget matching its `app-builder-lib` + `computeFileSets()` workload (`1530ms`–`2890ms`).

---

## 4. Files Changed (Code, Tests & Vitest Config)

| File | Change Summary | Reason |
|---|---|---|
| [`src/main/agents/ai-sdk-tool-mapper.test.ts`](../../../src/main/agents/ai-sdk-tool-mapper.test.ts) | Assert `mapped.inputSchema` instead of `mapped.parameters` at line `47` | Match `ai@7.0.164` `tool()` contract used by `ai-sdk-tool-mapper.ts` |
| [`src/renderer/src/App.test.tsx`](../../../src/renderer/src/App.test.tsx) | Update expected Settings page description regex to `/manage local ai, providers, diagnostics, and privacy\./i` | Align test with actual `SettingsPage.tsx` copy |
| [`src/main/ipc/provider-bridge.test.ts`](../../../src/main/ipc/provider-bridge.test.ts) | Replace 6 `setTimeout` waits with deterministic `await vi.waitFor(...)` assertions | Eliminate timing flakes without weakening assertions |
| [`src/main/agents/agent-tool-execution-regression.test.ts`](../../../src/main/agents/agent-tool-execution-regression.test.ts) | Pass shared `created_at: now, indexed_at: now` in Tests 11 and 12 | Eliminate 1ms clock-tick race against `indexed_at >= created_at` constraint |
| [`src/main/services/startup-reconciliation-service.ts`](../../../src/main/services/startup-reconciliation-service.ts) | Use `this.stagingTtlMs <= 0 \|\| now - Math.floor(stat.mtimeMs) >= this.stagingTtlMs` | Prevent Windows NTFS fractional `mtimeMs > Date.now()` false negatives |
| [`src/main/packaging-config.test.ts`](../../../src/main/packaging-config.test.ts) | Set explicit `15_000ms` per-test timeout on Test 2 | Accommodate `app-builder-lib` CJS transform + `computeFileSets()` scan reliably |
| [`vitest.config.ts`](../../../vitest.config.ts) | Set `maxWorkers: 2` inside `test` config (retaining full file isolation) | Eliminate 12-way CPU/process contention across heavy document/OCR integration tests |
| [`src/main/providers/ollama/ollama-adapter.ts`](../../../src/main/providers/ollama/ollama-adapter.ts) | Change `let images` to `const images` (line `270`) | Resolve ESLint `prefer-const` error |
| [`src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx`](../../../src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx) | Replace `useState` + `useEffect` (`setBotColors`) with `useMemo` | Resolve ESLint `react-hooks/set-state-in-effect` error |
| [`src/renderer/src/components/bots/BranchBotModal.tsx`](../../../src/renderer/src/components/bots/BranchBotModal.tsx) | Remove unused `export` on `BRANCH_COLOR_PALETTE`; clear ref inside `useEffect`; defer async model discovery setup off synchronous effect body via `Promise.resolve().then(...)`; derive `effectiveModelId` via `useMemo` instead of cascading `setState` effect | Resolve all 5 ESLint `react-refresh` / React Compiler hook errors cleanly without changing behavior or adding disables |

---

## 5. ESLint Baseline & Corrections

- **Baseline (`npm run lint`):** `236 problems (7 errors, 229 warnings)`, exit code `1`.
- **Exact Baseline Errors:**
  1. `src/main/providers/ollama/ollama-adapter.ts:270:9` — `prefer-const` (`images` never reassigned).
  2. `src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx:197:7` — `react-hooks/set-state-in-effect` (`setBotColors` called synchronously in effect).
  3–7. `src/renderer/src/components/bots/BranchBotModal.tsx` — `react-refresh/only-export-components` (`:25:14`, verified zero external importers of `BRANCH_COLOR_PALETTE`), `react-hooks/refs` (`:102:5` clearing `fetchedConnectionsRef.current` during render), and `react-hooks/set-state-in-effect` (lines `168` / `180` / `298` across `refreshOllamaModels`, `setIsDetectingModels(true)`, and model-selection sync effect).
- **Pre-existing Warnings Policy:** The remaining `220` Prettier formatting warnings across unrelated repository files were intentionally left untouched in accordance with Step 17.3.6 scope boundaries (no broad formatting churn, no ESLint config weakening, no `eslint-disable` bypasses).

---

## 6. Final Full-Suite Test Results

Executed `npm run test` cleanly after the final code/test edit:

- **Command:** `npm run test` (`vitest run`, `maxWorkers: 2`, full per-file worker isolation)
- **Exit Code:** `0`
- **Test Files:** `277 passed (277)`
- **Tests:** `3826 passed (3826)` (`0` failed, `0` skipped)
- **Duration:** `266.12s`

---

## 7. Final ESLint Results

Executed `npm run lint` (`eslint --cache .`) after the final code/test edit:

- **Exit Code:** `0`
- **Summary:** `220 problems (0 errors, 220 warnings)`

---

## 8. Typecheck & Production Build Results

Executed `npm run build` (`npm run typecheck && electron-vite build`) after the final code/test edit:

- **`npm run typecheck:node`** (`tsc --noEmit -p tsconfig.node.json --composite false`): **Exit `0`**
- **`npm run typecheck:web`** (`tsc --noEmit -p tsconfig.web.json --composite false`): **Exit `0`**
- **`electron-vite build`** (SSR main + worker, preload, and renderer production client bundle): **Exit `0`** (`out/main/index.js`, `out/main/docx-parser-worker.js`, `out/preload/index.js`, `out/renderer/index.html`)

---

## 9. Security & Regression Validation

Reviewed final `git diff` across all modified files:

- Electron security posture (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, narrow preload bridge) untouched.
- Database schemas, migrations `001`–`020`, Knowledge Base isolation queries, `BotFileAccessService`, `strict_kb_only` policies, `safeStorage` credential protection, and backup/archive security rules untouched and verified by the full `277`-file test suite.
- `StartupReconciliationService` edit only changes staging-directory TTL age rounding (`stagingTtlMs <= 0` and `Math.floor(stat.mtimeMs)`), leaving path-traversal guards and `import_recovery_journal` protection rules intact.

---

## 10. Remaining Issues & Release Impact

- **G-09 (`Passed`) & G-10 (`Passed`):** Both quality gates now pass cleanly against current repository source (`npm run test`: `277/277` files / `3,826/3,826` tests; `npm run lint`: `0` errors).
- **Artifact Currency Note:** Existing `dist/` installer artifacts built in Step 17.2.5 (`Orbit-1.0.0-win-x64-setup.exe` / `win-unpacked/Orbit.exe`) were intentionally preserved without rebuilding during Step 17.3.6. Before cutting a public/signed release build, a clean rebuild (`npm run build:unpack && npm run build:win`) from committed source will incorporate the Step 17.3.6 runtime/UI fixes (`startup-reconciliation-service.ts`, `ollama-adapter.ts`, `BranchBotModal.tsx`, `KnowledgeBaseWorkspaceLayout.tsx`).
- **External Release Blockers Unchanged:** Clean-machine Windows 10/11 x64 VM/Sandbox install (`G-01`, clean-machine `G-02`), cloud provider API + DPAPI round-trip (`G-06`, `G-07`), Orbit-to-Orbit upgrade (`G-05`), and Authenticode code signing (`G-11`) remain blocked on external prerequisites.

---

## 11. Final Git Status

Recorded at Step 17.3.6 completion (`git status --short`):

- Modified: `README.md`, `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `src/main/agents/agent-tool-execution-regression.test.ts`, `src/main/agents/ai-sdk-tool-mapper.test.ts`, `src/main/ipc/provider-bridge.test.ts`, `src/main/packaging-config.test.ts`, `src/main/providers/ollama/ollama-adapter.ts`, `src/main/services/startup-reconciliation-service.ts`, `src/renderer/src/App.test.tsx`, `src/renderer/src/components/bots/BranchBotModal.tsx`, `src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx`, `vitest.config.ts`
- Untracked: `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`, `docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`, `docs/packaging/release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md`, `docs/packaging/release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md`, `docs/packaging/release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md`, `docs/packaging/release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md`
