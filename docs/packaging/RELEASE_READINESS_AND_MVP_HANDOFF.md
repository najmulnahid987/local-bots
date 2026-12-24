# Orbit — Windows x64 Release Readiness Assessment & MVP Handoff

**Assessment Date:** 2026-12-23 *(Final Step 17.3.17 Audit)*  
**Release Candidate Version:** `1.0.0` (`package.json`)  
**Git Baseline:** Commit `0323223` (`main`) + approved Step 17.3.6 source/test/lint fixes rebuilt into the Step 17.3.7 release candidate (`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`)  
**Overall Release Gate:** **Public Production: `NO-GO`** | **Limited MVP / Controlled Beta: `CONDITIONAL GO`** *(blocked externally on G-01/G-02 & G-06/local-only scope)* | **Internal Developer Use: `GO`** (see [`STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md`](./release-evidence/STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md))

---

## A. Product and Release Summary

**Orbit** is a local-first, offline-capable multi-model AI agent workspace built with Electron (`44.10.2`), React, TypeScript, Vite (`electron-vite` `6.0.0`), and SQLite (`better-sqlite3` `13.0.3` with WAL mode and FTS5). Users maintain isolated **Knowledge Bases**, attach specialized **Bots** inside each Knowledge Base, connect local **Ollama** or BYOK cloud AI providers (`openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`), and run bounded FTS5-grounded RAG chat and read-only Knowledge Base / workspace tools.

### Release Candidate Identity & Artifacts

| Property | Verified Value |
|---|---|
| **Product Name** | `Orbit` |
| **Application ID** | `com.orbit.app` (`electron-builder.yml`, `ORBIT_APP_ID` in `src/main/user-data-path.ts`) |
| **Internal Package Name** | `local-first-ai-workspace` (preserved in `package.json`) |
| **Persistent `userData` Path** | `%APPDATA%\local-first-ai-workspace` (pinned before `app.whenReady()` via `configureLegacyCompatibleUserDataPath`) |
| **Authoritative Database Path** | `<userData>\database\app.sqlite` (`src/main/database/connection.ts`) |
| **Target Platform** | Windows 10 / Windows 11 (x64) |
| **NSIS Installer Artifact** | `dist/Orbit-1.0.0-win-x64-setup.exe` (`170,633,956` bytes, unsigned `NotSigned`, `oneClick: false`, `perMachine: false`, `allowElevation: false`, `deleteAppDataOnUninstall: false`) |
| **NSIS Installer SHA-256** | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` |
| **Unpacked Executable Artifact** | `dist/win-unpacked/Orbit.exe` (`246,372,352` bytes, PE Machine `0x8664` x64, unsigned `NotSigned`) |
| **Unpacked Executable SHA-256** | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` |
| **ASAR Bundle Artifact** | `dist/win-unpacked/resources/app.asar` (`63,440,258` bytes, `5,470` entries) |
| **ASAR Bundle SHA-256** | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` |

All three release candidate artifacts were rebuilt cleanly in Step 17.3.7 ([`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md)), match [`docs/packaging/release-evidence/SHA256SUMS.txt`](./release-evidence/SHA256SUMS.txt), include the Step 17.3.6 `StartupReconciliationService` fix inside `out/main/index.js`, and exclude source code, credentials, `.env*` files, private documents, non-Windows prebuilds, and duplicated OCR assets.

---

## B. Verified Capabilities

### 1. Verified in Unpacked Packaged Runtime (`dist/win-unpacked/Orbit.exe`, Isolated `--user-data-dir`)

Verified directly on Windows 11 Pro x64 (`cwd = os.tmpdir()`, `ELECTRON_RUN_AS_NODE` unset, `%APPDATA%\local-first-ai-workspace` untouched — see [`STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md`](./release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md) and [`PACKAGED_VERIFICATION_REPORT.md`](./release-evidence/PACKAGED_VERIFICATION_REPORT.md)):

- **Packaging & Native Module Execution:** `better-sqlite3` (`win32-x64.node`), `@napi-rs/canvas` (`skia.win32-x64-msvc.node`), `out/main/docx-parser-worker.js`, and bundled Tesseract OCR (`resources/bin/tesseract/tesseract.exe` + `eng.traineddata` / `ben.traineddata`) execute without `process.cwd()` dependence.
- **Renderer Sandbox & IPC Security:** `document.title === "Orbit"`, `#root` mounts cleanly, `window.process === undefined`, `window.require === undefined`, and `app:ping` enforces strict Zod UUID validation.
- **SQLite Initialization & Integrity:** `<userData>\database\app.sqlite` initializes with `journalMode: "wal"`, `foreignKeys: 1`, `synchronous: 2`, `busyTimeout: 5000`, `walAutoCheckpoint: 1000`, migrations `1`–`20`, and `diagnostics.runIntegrityCheck()` returning `status: "healthy"` (`violationsCount: 0`).
- **Windows DPAPI Availability:** `window.api.privacy.getStorageInfo()` reports `encryptionAvailable: true` (`win32` DPAPI `safeStorage`) and zero plaintext credential getter APIs exist on `window.api.providers`.
- **Single-Instance Guard (Unpacked):** Second `Orbit.exe --user-data-dir=<same>` launch exited cleanly (`0`) without opening a duplicate DB handle.
- **Local Provider Workflow (Ollama):** Health check (`http://127.0.0.1:11434`, `0.40.25`), model discovery (`gemma3:1b`, `qwen3.5:4b`), `testLocalModel('qwen3.5:4b')`, and connection persistence across restart verified.
- **Multi-Format Ingestion, OCR & Original Preservation:** `.txt`, `.md`, digital `.pdf`, scanned image `.pdf` (Tesseract OCR), `.docx` (utility worker), `.xlsx`, and `.pptx` all imported, extracted structural provenance, and indexed into FTS5 (`1` hit per marker). All `7/7` Alpha originals in `documents/<kbId>` matched source SHA-256 checksums. Corrupted DOCX (`corrupt-bad.docx`) failed cleanly with `EXTRACTION_INVALID_ARCHIVE`.
- **RAG & Citation Resolution:** `Bot Alpha` (`balanced_kb_first`) and `Bot Beta` (`strict_kb_only`) retrieved assigned KB documents, answered with `[1]` citations, and `conversations.resolveCitation()` mapped `[1]` to `alpha-notes.txt` (`Lines 1–4`).
- **Cross-KB Isolation:** FTS5 queries (`KB Alpha` <-> `KB Beta`), RAG chats (`Bot Alpha` <-> `Bot Beta`), `search_knowledge_base` agent tool execution, and Main `ActiveWorkspaceContext` guards all prevented cross-KB data access (`0` cross-KB hits).
- **Agent Tool Execution & Failure Reporting:** `search_knowledge_base` executed cleanly inside `BoundedAgentRuntime`; invalid `read_knowledge_source` (`00000000-0000-4000-8000-000000000999`) reported `status: "failed"` on both `agent_runs` and `tool_events` without false success.
- **Restart Persistence (`Boot 2`):** KBs, Bots, documents, provider metadata, conversation messages, and FTS5 search survived full shutdown and restart (`appliedCount: 0`, `currentVersion: 20`).
- **Interactive KB Backup Export & Restore (Native Windows Dialogs):** Verified via real `WorkspaceSettingsTab` UI + native Windows `#32770` Save As / Open dialogs in [`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`](./release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md): exported `Backup Alpha` (`backup-alpha-export.voyaro-kb.zip`, `7,548` bytes, SHA-256 `64CF49BA80346F8F73FDCA02DB0A2D8E1041574F1163973D3946EECBEB2453A4`), excluded `Backup Beta` and credentials, restored into isolated destination profile (`providerConnectionId: null`, `2/2` SHA-256 original file fidelity, FTS5 retrieval, cross-KB isolation), rejected `5/5` corrupt/traversal/invalid archives cleanly, and passed restart integrity check.

### 2. Verified in Installed Runtime on Developer Host (`%LOCALAPPDATA%\Programs\Orbit-17.3.5-Test`, NOT Clean-Machine)

Executed via the actual NSIS installer (`dist/Orbit-1.0.0-win-x64-setup.exe`) and uninstaller on Windows 11 Pro x64 with an isolated `--user-data-dir` ([`STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md`](./release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md)):

- **Assisted Per-User NSIS Install & Custom Directory:** Completed without UAC elevation into `%LOCALAPPDATA%\Programs\Orbit-17.3.5-Test` (`exitCode: 0`, `234` files, `603,168,665` bytes); `&Run Orbit` verified default-checked then unchecked to protect `%APPDATA%\local-first-ai-workspace`.
- **Shortcuts & Uninstall Registry:** Desktop `Orbit.lnk`, Start Menu `Orbit.lnk`, and HKCU Uninstall (`Orbit` `1.0.0`) verified pointing to installed `Orbit.exe`.
- **Installed Runtime, Focused Workflow & Restart:** Installed `Orbit.exe` passed diagnostics isolation, SQLite WAL + migrations `1`–`20`, `encryptionAvailable: true`, sandbox checks, `Installed Runtime Test` KB + TXT + DOCX worker (`ORBIT_INSTALLED_1735`, `ORBIT_INSTALLED_WORKER_1735`) + FTS5 + Boot 2 restart persistence + installed `tesseract.exe` (`v5.5.3.20260724`).
- **Installed Single-Instance & Uninstallation Preservation:** Second installed `Orbit.exe` launch exited `0` (`1439 ms`) while primary stayed healthy; `Uninstall Orbit.exe /currentuser` removed binaries, shortcuts, and registry entry while `%APPDATA%\local-first-ai-workspace` (`4,631` files, `871,170,091` bytes, `app.sqlite` timestamp) remained untouched.

### 3. Verified in Development Build & Config Checks

- `npm ci --dry-run --ignore-scripts` (`exit 0`), `npm run typecheck` (`exit 0`), `npm run build` (`exit 0`), `npm run build:unpack` (`exit 0`), `npm run build:win` (`exit 0`).

### 4. Not Yet Verified in Installed Clean-Machine Runtime

No checks have executed inside a clean Windows 10/11 x64 VM, Windows Sandbox, or developer-tool-free Windows account via `dist/Orbit-1.0.0-win-x64-setup.exe`. Developer-host unpacked and installed verification above **does not** certify clean-machine execution without Node.js, npm, VS Code, or repository tooling.

---

## C. Known Limitations

1. **No Clean-Machine NSIS Execution Yet:** Host lacks Windows Sandbox, VirtualBox, Hyper-V, VMware, QEMU, or a clean non-developer Windows account. Clean-machine install/uninstall and no-Node.js verification remain untested (`Blocked`).
2. **Live Cloud Provider Inference Unverified in Packaged Build (`G-06` Blocked; `G-07` DPAPI Continuity Closed):** Real remote HTTPS inference/auth for the `7` cloud adapters (`openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`) remains unverified without a real API key ([`STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md), `G-06` `Blocked`). However, Windows DPAPI (`safeStorage`) encryption, opaque SQLite references, pre-upgrade restart persistence, same-version `1.0.0 -> 1.0.0` in-place upgrade continuity, post-upgrade restart retrieval, and negative failure handling passed with an ephemeral synthetic credential ([`STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`](./release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md)).
3. **Unsigned Installer & Executable:** Both `Orbit-1.0.0-win-x64-setup.exe` and `Orbit.exe` are unsigned (`NotSigned`). Windows Defender SmartScreen *"Windows protected your PC"* / *"Unknown publisher"* warnings will appear.
4. **Version-Increment Application Upgrade Tested (`1.0.0 -> 1.0.1` Passed; Forward `>v20` Schema Migration Unexercised):** `electron-updater` is intentionally absent (manual upgrades only). Step 17.3.10 verified a real `1.0.0 -> 1.0.1` version-incremented NSIS in-place upgrade (`com.orbit.app`, HKCU `DisplayVersion: 1.0.1`, runtime `1.0.1`, KB/Bot/conversation/TXT/DOCX/FTS5 + DPAPI continuity, and `30/30` migration unit tests — [`STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md`](./release-evidence/STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md)), but because `1.0.1` introduced no new SQLite migration beyond version `20`, live forward schema migration (`v20 -> v21+`) remains unexercised until a future schema change ships. Legacy `com.electron.app` template installs remain separate NSIS identities.
5. **Interactive Desktop Backup Export/Restore Verified in Unpacked Runtime (`G-08` Closed for Unpacked):** Interactive KB ZIP export and restore via native Windows Save As / Open dialogs passed in `dist/win-unpacked/Orbit.exe` ([`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`](./release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md)); clean-machine installed re-verification remains part of `G-01`/`G-02`. *(Note: Users reach Export & Import in the UI via **Workspace Settings** `#/knowledge-bases/:kbId/settings`, as `/knowledge-bases` redirects to a KB canvas when a KB exists.)*
6. **Local 4.2B Model (`qwen3.5:4b`) Agent Citation Variability:**
   - **Verified behavior (`src/main/services/bounded-agent-runtime.ts`, `agent-task-service.ts`):** When `search_knowledge_base` retrieves excerpts (`citationMap.size > 0`), `BoundedAgentRuntime` validates the final model response via `KnowledgeBaseOnlyPolicy.validateGroundedResponse()` for both `strict_kb_only` and `balanced_kb_first` (only `general_ai_chat` bypasses it). When `qwen3.5:4b` emits `[1]` inline citations (e.g., run `7f182d62-...`), Orbit returns the grounded cited answer (`ORBIT_ALPHA_DOCX_5501 ... [1]`). When the small 4.2B model omits `[1]` (runs `608eb1b1-...`, `845c3d89-...`), `validatedCitations` becomes `[]`, and `AgentTaskService.validateAndSanitizeResponse()` enforces `[KB_ONLY_REFUSAL]` rather than passing uncited text.
   - **Diagnostic nuance:** Because `AgentTaskService` inspects `validatedCitations` rather than raw `toolEvents`, uncited-response refusals log `reason: "tool_returned_no_results"` even when `toolEvents` found `1` excerpt. This is **not** a security failure (grounding enforcement worked), and is primarily **small local model-output variability**, though improving telemetry reason precision and `balanced_kb_first` agent fallback UX are valid post-MVP follow-ups.
7. **Repo Lint, Test & Rebuild Gates Closed (`G-09` & `G-10` Resolved in Step 17.3.6; Candidate Rebuilt in Step 17.3.7):** All `7` pre-existing ESLint errors and remaining test failures/contention timeouts were resolved cleanly (`npm run test`: `277/277` files, `3,826/3,826` tests `Passed`; `npm run lint`: `0` errors, `220` pre-existing Prettier warnings, `exit 0`; `npm run typecheck` and `npm run build` `exit 0`), and the release candidate was freshly rebuilt via `npm run build:win` and verified unpacked and NSIS-installed on the developer host ([`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md)).
8. **Non-MVP Targets Unverified:** `mac` and `linux` entries in `electron-builder.yml` (including placeholder `linux.maintainer: electronjs.org`) are unverified post-MVP targets.

---

## D. Release-Gap Matrix

| ID | Gap Description | Evidence | Status | Severity | Blocks Limited MVP? | Blocks Public Prod? | Action Required to Close |
|---|---|---|---|---|---|---|---|
| **G-01** | Clean Windows 10/11 x64 NSIS installation test (no Node.js, npm, VS Code, or repo) | [`STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md); [`STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md`](./release-evidence/STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md) | `Blocked` | **Critical** | **Yes** (unless explicitly scoped to unpacked dev/technical preview) | **Yes** | Provision a clean Windows 10/11 x64 VM, Administrator-enabled Windows Sandbox, or separate clean PC and execute [`STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md`](./release-evidence/STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md) against installer `AAC7D231...`. |
| **G-02** | Installed-app (`Orbit.exe`) launch, runtime, DPAPI, OCR, worker & single-instance verification | [`WINDOWS_RELEASE_CHECKLIST.md`](./WINDOWS_RELEASE_CHECKLIST.md) §2C, §3.2–3.10; [`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md); [`STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md`](./release-evidence/STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md) | `Not started` *(Clean-machine)* / `Passed` *(Dev-host)* | **Critical** | **Yes** (same as G-01 for clean-machine scope) | **Yes** | Passed on developer host on fresh RC (`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`); execute installed-app runtime, Local AI, KB, and uninstall/reinstall smoke checks on clean Windows VM after G-01 install. |
| **G-03** | Install directory selection & Desktop / Start Menu shortcut verification | [`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md) | `Passed` *(Dev-host test scope)* | **High** | **No** | **No** *(dev-host verified; confirm in G-01 VM smoke check)* | Closed for developer host on fresh RC (`%LOCALAPPDATA%\Programs\Orbit-17.3.7-Test`, Desktop/Start Menu `Orbit.lnk`); confirm cleanly during G-01. |
| **G-04** | Uninstall & `%APPDATA%\local-first-ai-workspace` preservation test | [`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md) | `Passed` *(Dev-host test scope)* | **High** | **No** | **No** *(dev-host verified; clean-machine uninstall+reinstall noted in §4.4)* | Closed for developer host on fresh RC (`Uninstall Orbit.exe /currentuser` removed install cleanly and preserved `userData` + `app.sqlite`); confirm uninstall+reinstall during G-01. |
| **G-05** | Orbit-to-Orbit (`com.orbit.app`) in-place upgrade & migration gate | [`STEP_17_3_8_UPGRADE_COMPATIBILITY_REPORT.md`](./release-evidence/STEP_17_3_8_UPGRADE_COMPATIBILITY_REPORT.md); [`STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`](./release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md); [`STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md`](./release-evidence/STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md); [`STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md) | `Partial` *(001–020 Chain & 1.0.0 -> 1.0.1 Passed; live >v20 migration untestable in 1.0.0)* | **Medium** | **No** (first `1.0.0` release; manual backup documented) | **No** *(for `1.0.0` `v20`; verify live forward migration when `021+` ships)* | Step 17.3.14 verified `29/29` DB/migration test files (`222/222` tests), `3/3` backup suites (`38/38` tests), disposable disk DB `0 -> 20` & `v1 -> v20` rebuilds, rollback/tamper guards, and confirmed `v20` is latest genuine migration (alongside Step 17.3.10 `1.0.0 -> 1.0.1` upgrade continuity); verify live forward migration when a future release adds migration `021+`. |
| **G-06** | Cloud provider connection, model listing & live inference in packaged build | [`STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md`](./release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md) §2; [`STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md) | `Blocked` | **High** | **Yes** (if cloud BYOK is in pilot scope; **No** if Ollama-only technical preview) | **Yes** | Enter temporary valid API key for at least one cloud provider (e.g., OpenAI/Anthropic/Google) via UI, test connection, run chat + restart check, and verify (`STEP_17_3_13`). |
| **G-07** | DPAPI cloud-credential persistence & decryption across restart and same-version upgrade | [`STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`](./release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md) | `Passed` *(Synthetic DPAPI)* | **High** | **No** *(DPAPI verified; live cloud inference tracked in `G-06`)* | **No** *(live cloud test remains `G-06`)* | Closed in Step 17.3.9: synthetic credential encrypted via Windows DPAPI `safeStorage`, verified zero plaintext leakage, persisted across restart + `1.0.0 -> 1.0.0` upgrade + second restart, and passed negative tamper/missing/corrupt tests. |
| **G-08** | Interactive Knowledge Base ZIP backup export & restore via native OS dialogs | [`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`](./release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md) | `Passed` | **Medium** | **No** *(verified in unpacked `Orbit.exe` UI + native dialogs)* | **No** *(unpacked passed; clean-machine installed check tracked under G-01/G-02)* | Closed for unpacked packaged runtime; repeat smoke check after clean-machine NSIS install (G-01). |
| **G-09** | Pre-existing unit/integration test suite failures & parallel worker contention timeouts | [`STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md`](./release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md); [`STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md`](./release-evidence/STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md) | `Passed` | **Medium** | **No** | **No** | Closed and repeat-verified in Step 17.4.1 (`maxWorkers: 2`, `30_000ms` on `packaging-config.test.ts` Test 2): two consecutive full-suite runs passed `277/277` files (`3,826/3,826` tests each, `438.65s` & `492.04s`, Test 2 `2,811ms` & `2,845ms`). |
| **G-10** | Pre-existing ESLint errors (`7` errors, `229` warnings baseline) | [`STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md`](./release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md) | `Passed` | **Low** | **No** | **No** | Closed in Step 17.3.6: `0` errors (`220` pre-existing Prettier warnings remain untouched; `LINT_EXIT=0`). |
| **G-11** | Unsigned installer & executable (`NotSigned` -> SmartScreen warning) | [`WINDOWS_INSTALLATION_AND_UPGRADE.md`](./WINDOWS_INSTALLATION_AND_UPGRADE.md) §7; [`STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md`](./release-evidence/STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md) | `Blocked` | **Critical** (for Public) | **No** (with explicit *"Unknown publisher"* guidance) | **Yes** | Provision a publicly trusted Authenticode certificate (EKU `1.3.6.1.5.5.7.3.3`), configure RFC 3161 timestamping + `electron-builder` signing, sign `Orbit.exe` (plus unpacked native binaries if required) and `Orbit-1.0.0-win-x64-setup.exe`, verify, and update `SHA256SUMS.txt` (`CurrentUser\My` & `LocalMachine\My` stores currently have `0` certs). |
| **G-12** | Local-model (`qwen3.5:4b`) agent inline-citation variability & `[KB_ONLY_REFUSAL]` diagnostic reason nuance | [`STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md`](./release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md) §5; `agent-task-service.ts` | `Passed` (guard) / Open UX observation | **Low** | **No** (security intact; stronger models cite reliably) | **No** (recommend documenting; optional post-MVP UX polish) | Recommend larger/cloud models for strict Agent citation adherence; optionally distinguish `ungrounded_response` vs `tool_returned_no_results` in `AgentTaskService` post-MVP. |
| **G-13** | Git source-control commits, remote push, release tag & non-Windows targets | `git status`; `electron-builder.yml`; [`STEP_17_3_12_RELEASE_METADATA_RECONCILIATION_REPORT.md`](./release-evidence/STEP_17_3_12_RELEASE_METADATA_RECONCILIATION_REPORT.md); [`STEP_17_4_4_LOCAL_COMMITS_REPORT.md`](./release-evidence/STEP_17_4_4_LOCAL_COMMITS_REPORT.md) | `Partial` *(Local commits `3af1593` & `5511dab` Passed; Push & tag Not performed)* | **Low** | **No** | **Yes** | Local commits `3af1593` (`10` files) and `5511dab` (`24` files) verified; remote push `Not performed`, official release tag (`v1.0.0`) `Not created`, and public release approval still pending external gates. |

---

## E. Required External Testing

### 1. Clean Windows 10/11 x64 Machine / VM Tester
Execute [`docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md) on a genuinely clean Windows 10/11 x64 environment (no Node.js, npm, VS Code, or repo files):
1. Verify `Orbit-1.0.0-win-x64-setup.exe` SHA-256 matches [`SHA256SUMS.txt`](./release-evidence/SHA256SUMS.txt) (`AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`).
2. Run installer as a **non-admin standard user**; document SmartScreen prompt; confirm no UAC elevation prompt; test custom install folder selection; verify Desktop & Start Menu shortcuts named `Orbit`.
3. Launch `Orbit.exe` from shortcut and directly; confirm `<userData>\database\app.sqlite` initializes outside the install directory (`%APPDATA%\local-first-ai-workspace` for default user, or isolated `--user-data-dir`); verify single-instance focus restoration on second launch.
4. Close Orbit, uninstall via **Windows Settings -> Apps -> Installed apps**, verify binary & shortcut removal and `%APPDATA%\local-first-ai-workspace` retention, then reinstall and confirm data continuity.

### 2. Cloud Provider API Key Tester
Using a temporary test API key entered only through the Orbit UI (never in CLI args, git, or logs):
1. Connect at least one supported cloud provider (e.g., OpenAI, Anthropic, or Google Gemini) -> **Test Connection** -> confirm `active` status.
2. Select a model, create/update a Bot, send a chat & RAG prompt, and verify grounded reply.
3. Verify `%APPDATA%\local-first-ai-workspace\credentials\cred_*.enc` exists while `provider_connections` contains only the opaque `credential_ref`.
4. Restart Orbit under the same Windows user account, confirm cloud chat still succeeds without re-entering the key, and inspect logs/diagnostics export to verify zero secret exposure.

### 3. Interactive Desktop Backup & Restore Verification Status
*(Closed for unpacked `Orbit.exe` in Step 17.3.4 — see [`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`](./release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md). Re-verify briefly during Clean-Machine Section E.1 if desired.)*

### 4. Future Upgrade Tester (When `>1.0.0` Installer Exists)
1. Populate `Orbit 1.0.0` (`com.orbit.app`) with KBs, documents, Bots, conversations, and credentials.
2. Close Orbit, install the newer `Orbit-<next>-win-x64-setup.exe`, launch, and confirm automatic `schema_migrations` execution without data loss. *(Note: do not test against legacy `com.electron.app` expecting automatic in-place replacement.)*

---

## F. Release Recommendations

### 1. Internal Developer Testing — **APPROVED (GO)**
- **Decision:** **Go** for internal engineering evaluation using `dist/win-unpacked/Orbit.exe` or `dist/Orbit-1.0.0-win-x64-setup.exe` with `--user-data-dir=<isolated-path>`.
- **Basis:** Unpacked `Orbit.exe` verified SQLite WAL/migrations, DPAPI availability, Tesseract OCR, DOCX worker, 7-format indexing, FTS5/RAG/Agent isolation, local Ollama inference, and restart persistence cleanly without touching `%APPDATA%\local-first-ai-workspace`.

### 2. Limited MVP / Private Beta — **CONDITIONAL GO (Only After G-01/G-02 & G-06 Verification)**
- **Decision:** **Conditional — Do Not Distribute Externally Yet** until a clean-machine Windows 10/11 x64 install smoke test (**G-01, G-02**) and at least one live cloud provider inference test (**G-06**, unless explicitly scoped as local-Ollama-only preview; synthetic DPAPI persistence **G-07** passed) pass.
- **Conditions if cleared:** Distribute only to trusted technical early adopters with explicit release notes disclosing: (a) unsigned installer triggers Windows Defender SmartScreen *"Unknown publisher"*, (b) manual upgrades only (back up KBs before upgrading; legacy `com.electron.app` builds are separate), and (c) small local models (e.g., `4B`) may trigger KB-only safety refusals when omitting `[n]` inline citations.

### 3. Public Production Distribution — **NO-GO (BLOCKED)**
- **Decision:** **No-Go** for general public distribution.
- **Blocking Reasons:**
  1. Clean Windows 10/11 x64 NSIS installation, shortcuts, no-dev-tools startup, and uninstall/reinstall checks (**G-01–G-04**) have not been executed outside the dev host.
  2. Live cloud BYOK provider connection and remote inference (**G-06**) remain unverified in the packaged binary ([`STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md); `G-07` synthetic DPAPI persistence passed).
  3. Live forward schema migration (`v20 -> v21+`) during an Orbit-to-Orbit upgrade (**G-05**) cannot yet be exercised because no genuine `>v20` migration exists in `1.0.0` ([`STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md): `001`–`020` migration chain, rollback/tamper guards, and `1.0.0 -> 1.0.1` continuity passed).
  4. Installer and `Orbit.exe` are **unsigned** (**G-11** `Blocked`; verified in [`STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md`](./release-evidence/STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md) with `0` certs in `CurrentUser\My` / `LocalMachine\My`), causing SmartScreen warnings for end users.
  5. Final remote push, milestone release tagging (`G-13` `Partial` — local commits `3af1593` & `5511dab` completed, tag not created), and public release approval remain pending.

---

## G. Final Handoff Checklist

Before announcing an MVP or Public release:

- [ ] **Artifact Verification:** Re-confirm `dist/Orbit-1.0.0-win-x64-setup.exe` SHA-256 matches `SHA256SUMS.txt` (`AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`).
- [ ] **Clean-Machine Installation:** Complete Section E.1 on a clean Windows 10/11 x64 VM/PC (`G-01`, clean-machine `G-02` -> `Passed`).
- [x] **Developer-Host NSIS Install, Shortcuts, Installed Runtime & Uninstall Preservation:** Completed in [`STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md`](./release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md) and re-verified on fresh Step 17.3.7 RC in [`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md) (`G-03`, `G-04`, dev-host `G-02` -> `Passed`). *(Re-verify on clean VM under G-01.)*
- [ ] **Cloud Provider Inference Test (`G-06`):** Complete Section E.2 / [`STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md) §5 with a temporary real API key and confirm live connection test, chat, and restart reuse succeed (`G-06` -> `Passed`).
- [x] **DPAPI Credential Encryption, Restart & Same-Version Upgrade Continuity (`G-07`):** Completed with an ephemeral synthetic credential in [`STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`](./release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md) (`G-07` -> `Passed`).
- [x] **Backup & Restore Test (Unpacked UI + Native Dialogs):** Completed in [`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`](./release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md) (`G-08` -> `Passed`).
- [ ] **Code Signing (`G-11`, Public Release Required):** Provision publisher Authenticode certificate + RFC 3161 timestamp config, sign `Orbit.exe` and `Orbit-1.0.0-win-x64-setup.exe` ([`STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md`](./release-evidence/STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md)), verify signatures, and regenerate `SHA256SUMS.txt`.
- [x] **Quality Gate & RC Rebuild (Test, Lint, Typecheck, Build & `build:win`):** Repeat-verified `277/277` test files (`3,826/3,826` tests) across 2 consecutive runs, `typecheck`, `lint` (`0` errors), and `build` in [`STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md`](./release-evidence/STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md) (`G-09`, `G-10` -> `Passed`).
- [ ] **Git Commit, Push & Release Tag (`G-13` — `Partial`):** Local source-control commits `Passed` ([`STEP_17_4_4_LOCAL_COMMITS_REPORT.md`](./release-evidence/STEP_17_4_4_LOCAL_COMMITS_REPORT.md): `3af1593`, `5511dab`); remote push `Not performed`; official release tag `Not created`; public release approval still pending external gates.
- [ ] **Release Communication:** Publish checksums, SmartScreen guidance (if unsigned beta), manual upgrade/backup steps, and Windows x64 requirements without claiming unverified platforms or security certifications.
