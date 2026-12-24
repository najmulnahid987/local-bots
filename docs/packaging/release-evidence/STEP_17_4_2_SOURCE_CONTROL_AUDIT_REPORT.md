# Orbit — Step 17.4.2: Final Source-Control Review & Commit Preparation Report

**Date:** 2026-12-24  
**Step:** Phase 17.4.2 (Source-Control Audit & Commit Plan Preparation)  
**Branch / `HEAD`:** `main` at `03232230e007b34f645ddd16d73da094c18b3213` (`0323223`)  
**Application Version:** `1.0.0` (`package.json` & `package-lock.json` clean relative to `HEAD`)  
**Action Taken:** Audit & planning only — **zero files staged, zero commits created, zero pushes or tags executed, and zero `dist/` artifacts rebuilt or signed.**

---

## 1. Git & Release Artifact Preflight

- **Staged Changes (`git diff --cached --name-only`):** None (`0` staged files).
- **Working-Tree Summary:** `13` modified tracked files + `19` untracked documentation/evidence files (`18` prior `docs/packaging/*` files + this report).
- **Code Currency vs. Step 17.3.7 RC:** Since Step 17.3.7 built `dist/`, zero production application files (`src/main` runtime, `src/preload`, `src/renderer`, `electron-builder.yml`, `package.json`) changed; the only non-doc change since Step 17.3.7 is the `15_000 -> 30_000` test-timeout adjustment in `src/main/packaging-config.test.ts` (Step 17.4.1).
- **Official `dist/` Release Candidate Hashes (Verified Unchanged & Matching `SHA256SUMS.txt`):**

| Official Artifact | Size (Bytes) | Verified SHA-256 | Matches `SHA256SUMS.txt`? | Authenticode |
|---|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | Yes | `NotSigned` |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | Yes | `NotSigned` |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | Yes | N/A |

---

## 2. File-by-File Change Audit

### A. Modified Source, UI, Config & Test Files (`10` Files)

| File | Diff Summary & Purpose | Architecture / Security Check | Verification | Commit Safety |
|---|---|---|---|---|
| `src/main/services/startup-reconciliation-service.ts` | Uses `this.stagingTtlMs <= 0 \|\| now - Math.floor(stat.mtimeMs) >= this.stagingTtlMs` (`line 330`) to prevent Windows NTFS fractional sub-ms `mtimeMs` false negatives on immediate TTL cleanup. | Preserves traversal guards and `import_recovery_journal` protection; no renderer exposure. | `startup-reconciliation-service.test.ts` + full suite (2x `277/277`) | **Safe** |
| `src/main/providers/ollama/ollama-adapter.ts` | Changes `let images: string[] = []` to `const images` (`line 270`, ESLint `prefer-const`). | Zero runtime behavior change. | `ollama-adapter.test.ts` + `npm run lint` (`0` errors) | **Safe** |
| `src/renderer/src/components/bots/BranchBotModal.tsx` | Unexports `BRANCH_COLOR_PALETTE`, resets `fetchedConnectionsRef` inside `useEffect`, defers async model polling via `Promise.resolve().then(...)`, replaces effect-driven `setModelId` with `useMemo` `effectiveModelId`. | Pure React state/hook hygiene; preserves Electron renderer isolation & provider boundaries. | `App.test.tsx` + renderer tests + `npm run lint` (`0` errors) | **Safe** |
| `src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx` | Derives `botColors` via `useMemo` instead of `useState` + `useEffect`. | Pure React hook cleanup; preserves workspace layout behavior. | Renderer tests + `npm run lint` (`0` errors) | **Safe** |
| `src/main/agents/agent-tool-execution-regression.test.ts` | Uses single `const now = Date.now()` for `created_at` and `indexed_at` in Tests 11 & 12 (`CHECK indexed_at >= created_at` race fix). | Test fixture determinism only. | Full suite (`3,826/3,826`) | **Safe** |
| `src/main/agents/ai-sdk-tool-mapper.test.ts` | Asserts `mapped.inputSchema` instead of deprecated `mapped.parameters` (`line 47`) matching `ai@7.0.164`. | Preserves `expect(mapped.execute).toBeUndefined()` security check. | Full suite (`3,826/3,826`) | **Safe** |
| `src/main/ipc/provider-bridge.test.ts` | Replaces 6 fixed `setTimeout(..., 30/60)` delays with deterministic `await vi.waitFor(...)` assertions. | Zero weakened assertions; `[REDACTED_KEY]` & cross-window cancellation checks intact. | Full suite (`3,826/3,826`) | **Safe** |
| `src/renderer/src/App.test.tsx` | Aligns expected Settings subtitle regex with `SettingsPage.tsx:45` (`/manage local ai, providers, diagnostics, and privacy\./i`). | Test copy alignment only. | Full suite (`3,826/3,826`) | **Safe** |
| `vitest.config.ts` | Sets `maxWorkers: 2` while retaining `forks` isolation (`isolate: true` needed for `runtime-paths.test.ts` `process.chdir`). | Test runner config only. | 2 consecutive `277/277` runs (Step 17.4.1) | **Safe** |
| `src/main/packaging-config.test.ts` | Increases Test 2 per-test timeout (`30_000 ms`) to cover Windows `require('app-builder-lib')` + schema load spikes (`16,775 ms` measured worst case). | Preserves all `appId`, allowlist, OCR & dep checks. | `2,811 ms` & `2,845 ms` in full runs 1 & 2 | **Safe** |

### B. Modified Docs & Checksums (`3` Tracked Files)

| File | Audit Findings | Status / Notes | Commit Safety |
|---|---|---|---|
| `README.md` | Updates link description for `WINDOWS_RELEASE_CHECKLIST.md` and adds `RELEASE_READINESS_AND_MVP_HANDOFF.md` *(notes "Step 17.3.3 release-readiness gate" — minor historical label; handoff doc itself carries "Final Step 17.3.17 Audit")*. | Accurate links, zero invented URLs/claims. | **Safe** |
| `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md` | Reconciles `1.1`–`5.6` with verified Steps `17.3.4`–`17.4.1` evidence (`1.3` updated to Step 17.4.1; `2B.2`/`3.5` `Blocked` `G-06`; `4.3` `Blocked` legend with `Partial` note matching `G-05`; `5.5`/`5.6` `Not started`). | No contradictory pass claims. | **Safe** |
| `docs/packaging/release-evidence/SHA256SUMS.txt` | Replaces pre-rebuild Step 17.2.5 checksums (`76128F48...`) with current Step 17.3.7 `dist/` `1.0.0` hashes (`AAC7D231...`, `F72916BA...`, `57794A99...`). | Justified for current RC. **Must be updated again if `dist/` is later signed (`G-11`).** | **Safe (re-hash on signing)** |

### C. Untracked Documentation & Release Evidence (`19` Files Under `docs/packaging/`)

| File(s) | Audit Findings | Commit Safety |
|---|---|---|
| `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md` | Authoritative consolidated handoff & gate matrix (`G-01`–`G-13`, `Internal: GO`, `Controlled Beta: CONDITIONAL GO`, `Public Prod: NO-GO`), clean paths, zero secrets or local-user paths. | **Safe** |
| `STEP_17_3_2`, `17_3_4`, `17_3_6`, `17_3_12`, `17_3_13`, `17_3_14`, `17_3_15`, `17_3_16`, `17_3_17`, `17_4_1`, `17_4_2` | Clean relative paths/report evidence; zero `Users\<LOCAL_USER>` or hostname leaks. | **Safe** |
| `STEP_17_3_1`, `17_3_5`, `17_3_6`–`17_3_11`, `17_3_13`–`17_3_17` | Previously contained local Windows user paths / hostnames / repo root paths (sanitized to `<LOCAL_USER>`, `<LOCAL_HOST>`, `<REPO_ROOT>`, and relative links in [`STEP_17_4_3_REPOSITORY_SANITIZATION_REPORT.md`](./STEP_17_4_3_REPOSITORY_SANITIZATION_REPORT.md)); `build-unpack.log` and `build-win.log` are excluded by `.gitignore` (`*.log`). Pre-rebuild reports (`17_3_1`, `17_3_5`) retain historical `17.2.5` hashes superseded in `17_3_7`/`17_3_11`. Zero secrets or real `%APPDATA%` DB data. | **Safe (Sanitized in Step 17.4.3)** |

---

## 3. Security, Credentials & `.gitignore` Audit

- **Secret Scan (`37` files across `docs/packaging/` + modified `src/`, `vitest.config.ts`, `README.md`):** **`0` real API keys, private keys, certificates, PFX/P12 files, or DPAPI ciphertext blobs** (`SecretHits=0`).
- **Sensitive Repository Paths & `.gitignore` Verification:**
  - Verified `.gitignore` ignores: `dist/`, `out/`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.cert`, `*.crt`, `*.pfx`, `*.p12`, `*.db*`, `*.sqlite*`, `userData/`, `appData/`, `cache/`, `.vitest/`, `.eslintcache`.
  - Checked workspace folders: `dist/` & `out/` (`ignoredByGit=True`); `credentials/` (`0` files on disk, `0` tracked); `test-data/` (`0` files on disk, `0` tracked); `documents/` (`14` disk entries including `12` pre-existing tracked Phase 16 fixture `.txt` files, `0` untracked user files).
  - **Hardening Observation (Non-Blocking):** `.gitignore` does not explicitly list `credentials/` or `*.enc` at repo root (`credentials/` is currently empty, and runtime `CredentialVault` stores `.enc` files in `%APPDATA%\local-first-ai-workspace`). Worth adding in a future housekeeping commit if local root test scripts ever write `.enc` fixtures.
- **Local Machine Paths (Sanitized in Step 17.4.3):** Earlier occurrences of developer Windows username/hostname and local repository root paths across `STEP_17_3_*` markdown reports were replaced with `<LOCAL_USER>`, `<LOCAL_HOST>`, `<REPO_ROOT>`, and relative markdown links in Step 17.4.3 (`0` remaining hits across commit candidates; `build-unpack.log` & `build-win.log` remain `.gitignore`-excluded).

---

## 4. Authoritative Test & Build Evidence (Verified Post-Final-Code-Edit)

All evidence below comes from **Step 17.4.1**, executed *after* the final `src/` edit (`packaging-config.test.ts` `30_000 ms`):

| Validation Check | Command | Exit Code | Result |
|---|---|---|---|
| **Full Test Suite (Run 1)** | `npm run test` (`maxWorkers: 2`) | `0` | **`277/277` files passed, `3,826/3,826` tests passed** (`438.65s`; Test 2: `2,811 ms`) |
| **Full Test Suite (Run 2 — Repeat)** | `npm run test` (`maxWorkers: 2`) | `0` | **`277/277` files passed, `3,826/3,826` tests passed** (`492.04s`; Test 2: `2,845 ms`) |
| **TypeScript Typecheck** | `npm run typecheck` | `0` | Passed (`tsconfig.node.json` & `tsconfig.web.json`) |
| **ESLint** | `npm run lint` (`eslint --cache .`) | `0` | `0` errors (`220` pre-existing Prettier warnings) |
| **Production Build (`out/`)** | `npm run build` | `0` | Passed (`out/main/`, `out/preload/`, `out/renderer/` match committed source; `dist/` untouched) |

---

## 5. Proposed Commit Plan & Exclusions (DO NOT EXECUTE YET)

> **Release Tag Gate:** Do **NOT** create any public release Git tag (`v1.0.0`) while **`G-01` (`Blocked`), clean-machine `G-02` (`Not started`), `G-06` (`Blocked`), and `G-11` (`Blocked`)** remain unresolved.

### Commit A — Application Fixes, ESLint Stabilization & Test Reliability
- **Purpose:** Land minimal production fixes (`StartupReconciliationService` NTFS floor/TTL guard, `OllamaAdapter` `prefer-const`, React hook cleanups) and deterministic Vitest test/config fixes validated by `2/2` full-suite runs (`3,826/3,826` tests) and `npm run lint` (`0` errors).
- **Exact File List (`10` files):**
  - `src/main/services/startup-reconciliation-service.ts`
  - `src/main/providers/ollama/ollama-adapter.ts`
  - `src/renderer/src/components/bots/BranchBotModal.tsx`
  - `src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx`
  - `src/main/agents/agent-tool-execution-regression.test.ts`
  - `src/main/agents/ai-sdk-tool-mapper.test.ts`
  - `src/main/ipc/provider-bridge.test.ts`
  - `src/renderer/src/App.test.tsx`
  - `src/main/packaging-config.test.ts`
  - `vitest.config.ts`
- **Recommended Conventional Commit Message:**
  `fix(release): stabilize startup staging cleanup, React hooks, and Vitest reliability`
- **Status:** **Safe to commit immediately upon explicit approval.** Zero unresolved concerns.

### Commit B — Packaging Checksums, Release Documentation & Audit Evidence
- **Purpose:** Record Orbit `1.0.0` Windows x64 verification evidence, checklist updates, updated RC `SHA256SUMS.txt`, and external blocker / GO-NO-GO assessment.
- **Exact File List (`22` files if committing all evidence, or subset if excluding/sanitizing host paths):**
  - Tracked modified (`3`): `README.md`, `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `docs/packaging/release-evidence/SHA256SUMS.txt`
  - Untracked (`19`): `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md` and `docs/packaging/release-evidence/STEP_17_3_{1,2,4..17}_*.md` + `STEP_17_4_{1,2}_*.md`
- **Recommended Conventional Commit Message:**
  `docs(packaging): add Orbit 1.0.0 Windows x64 verification evidence and handoff audit`
- **Pre-Commit Considerations:**
  1. Developer machine paths/hostnames were sanitized in Step 17.4.3 ([`STEP_17_4_3_REPOSITORY_SANITIZATION_REPORT.md`](./STEP_17_4_3_REPOSITORY_SANITIZATION_REPORT.md)); verify `README.md` link updates and exclude `.gitignore` logs.
  2. Note `SHA256SUMS.txt` reflects the **unsigned** Step 17.3.7 RC (`AAC7D231...`) and will require another follow-up update after Authenticode signing (`G-11`).
  3. Optional minor cleanup: align `README.md:65` wording (`Step 17.3.3` -> `Step 17.3.17`) if desired.

### Files Excluded From Commits (Keep Untracked / Uncommitted)
- `dist/` (`Orbit-1.0.0-win-x64-setup.exe`, `win-unpacked/`, `*.blockmap`, `latest.yml`, `builder-debug.yml`) — build artifacts ignored by `.gitignore`.
- `out/` & `.eslintcache` — compiled/cache outputs ignored by `.gitignore`.
- `%APPDATA%\local-first-ai-workspace` & `%TEMP%\orbit-*` — external userData/temp test data.
- **Release Tag (`v1.0.0` / `phase-17-complete`):** Hold until external gates (`G-01`, `G-02`, `G-06`, `G-11`) pass and user approves release tagging.

---

## 6. Exact Git Status & Remaining Release Blockers

- **Remaining Blockers (`1.0.0` Public Prod `NO-GO`):** `G-01` (`Blocked`), clean-machine `G-02` (`Not started`), `G-05` (`Partial` — future `>v20` migration), `G-06` (`Blocked` — live cloud API key), `G-11` (`Blocked` — Authenticode cert), `G-13` (`Not started` — staged/committed only on approval).

```text
 M README.md
 M docs/packaging/WINDOWS_RELEASE_CHECKLIST.md
 M docs/packaging/release-evidence/SHA256SUMS.txt
 M src/main/agents/agent-tool-execution-regression.test.ts
 M src/main/agents/ai-sdk-tool-mapper.test.ts
 M src/main/ipc/provider-bridge.test.ts
 M src/main/packaging-config.test.ts
 M src/main/providers/ollama/ollama-adapter.ts
 M src/main/services/startup-reconciliation-service.ts
 M src/renderer/src/App.test.tsx
 M src/renderer/src/components/bots/BranchBotModal.tsx
 M src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx
 M vitest.config.ts
?? docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md
?? docs/packaging/release-evidence/STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_12_RELEASE_METADATA_RECONCILIATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_16_EXTERNAL_RELEASE_PREREQUISITES_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_8_UPGRADE_COMPATIBILITY_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md
?? docs/packaging/release-evidence/STEP_17_4_2_SOURCE_CONTROL_AUDIT_REPORT.md
```
