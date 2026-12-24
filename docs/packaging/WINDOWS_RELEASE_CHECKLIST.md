# Orbit — Windows x64 Release Verification Checklist

**Target Artifact:** `dist/Orbit-1.0.0-win-x64-setup.exe`  
**Unpacked Target:** `dist/win-unpacked/Orbit.exe`  
**Evidence Directory:** [`docs/packaging/release-evidence/`](./release-evidence/)  
**Release Readiness Gate (Step 17.3.17):** **Public Production: `NO-GO`** | **Controlled Beta: `CONDITIONAL GO`** | **Internal Dev: `GO`** (see [`RELEASE_READINESS_AND_MVP_HANDOFF.md`](./RELEASE_READINESS_AND_MVP_HANDOFF.md) & [`STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md`](./release-evidence/STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md))

## Status Legend

Use one of the following statuses for every check during release verification:

- **`Not started`** — Check has not yet been executed against the release candidate.
- **`Blocked`** — Check cannot execute in the current environment due to missing external prerequisites (e.g., clean VM/Sandbox, cloud API key, or prior release installer).
- **`Passed`** — Check executed directly on the release candidate/environment and succeeded.
- **`Failed`** — Check executed and failed (record details and block release).
- **`Not applicable`** — Explicitly excluded for this release (provide justification).

> Do **not** mark build, installer, or clean-machine runtime checks as `Passed` based solely on unit tests or documentation.

---

## 1. Before Packaging

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 1.1 | Confirm clean Git working tree (or document all intentional release changes) | `Not started` | `package.json` & `package-lock.json` reconciled back to `1.0.0` in Step 17.3.12 ([`STEP_17_3_12_RELEASE_METADATA_RECONCILIATION_REPORT.md`](./release-evidence/STEP_17_3_12_RELEASE_METADATA_RECONCILIATION_REPORT.md)); Phase 17 release changes & evidence docs remain uncommitted pending final approval. |
| 1.2 | Verify `package.json` and `package-lock.json` consistency (`npm ci --dry-run --ignore-scripts`) | `Passed` | Exited `0` after Step 17.3.12 reconciliation to `1.0.0`. |
| 1.3 | Run full automated test suite (`npm run test`) | `Passed` | Revalidated cleanly in [`STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md`](./release-evidence/STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md): two consecutive full-suite runs passed `277/277` files (`3,826/3,826` tests; `438.65s` and `492.04s`, `maxWorkers: 2`, `packaging-config.test.ts` Test 2 `30_000ms` budget ran in `2,811ms` and `2,845ms`). |
| 1.4 | Run ESLint (`npm run lint`) | `Passed` | Exited `0`: `220` problems (`0` errors, `220` pre-existing Prettier warnings; see [`STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md`](./release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md)). |
| 1.5 | Run TypeScript typecheck (`npm run typecheck`) | `Passed` | `tsconfig.node.json` and `tsconfig.web.json` exited `0` (re-verified in Step 17.3.6). |
| 1.6 | Verify production Vite bundle build (`npm run build`) | `Passed` | Compiled `out/main/`, `out/preload/`, `out/renderer/` (`exit 0`, re-verified in Step 17.3.7; fresh `dist/` installer candidate built via `npm run build:win`). |
| 1.7 | Confirm Windows x64 target & NSIS configuration in [`electron-builder.yml`](../../electron-builder.yml) | `Passed` | `win.target: nsis` (`x64`), `oneClick: false`, `perMachine: false`, `allowElevation: false`, `deleteAppDataOnUninstall: false`. |
| 1.8 | Confirm Orbit application identity | `Passed` | `appId: com.orbit.app`, `productName: Orbit`, `executableName: Orbit`, internal `package.json` `name: local-first-ai-workspace`. |
| 1.9 | Confirm native module packaging configuration | `Passed` | `asarUnpack` includes `better-sqlite3` and `@napi-rs/canvas*`; `npmRebuild: false` verified against Electron `44.10.2` N-API `10`. |
| 1.10 | Review OCR resource & license inclusion | `Passed` | `extraResources` maps `resources/bin` -> `bin`, `resources/tessdata` -> `tessdata`, `resources/licenses` -> `licenses`; `resources/icon.png` in `files`. |

---

## 2. Build

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 2.1 | Build unpacked Windows application (`npm run build:unpack`) | `Passed` | Built `dist/win-unpacked/Orbit.exe` (via Step 17.3.7 `npm run build:win`, `exit 0`; Step 17.2.5 log in [`build-unpack.log`](./release-evidence/build-unpack.log)). |
| 2.2 | Build NSIS Windows x64 installer (`npm run build:win`) | `Passed` | Rebuilt Step 17.3.7 release candidate (`exit 0`, [`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md); prior log in [`build-win.log`](./release-evidence/build-win.log)). |
| 2.3 | Verify installer artifact name | `Passed` | `dist/Orbit-1.0.0-win-x64-setup.exe` (`170,633,956` bytes, SHA-256 `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`). |
| 2.4 | Inspect `resources/app.asar` contents | `Passed` | `5,470` entries (`63,440,258` B, SHA-256 `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`): `out/**/*`, `resources/icon.png`, `package.json`, prod `node_modules` only; includes Step 17.3.6 fix (`stagingTtlMs <= 0`); zero `src/`, `docs/`, `documents/`, `credentials/`, `test-data/`, `*.tsbuildinfo`, `resources/bin/`, `mammoth`, or renderer-only deps. |
| 2.5 | Inspect `resources/app.asar.unpacked` contents | `Passed` | `better-sqlite3/prebuilds/win32-x64.node` (`1,989,632` B, `0x8664`) and `@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node` (`27,868,160` B, `0x8664`); non-Win-x64 prebuilds and `resources/` absent. |
| 2.6 | Verify OCR resources exist **exactly once** under `resources/` | `Passed` | `bin/` (`tesseract.exe` `1,867,784` B + `55` DLLs), `tessdata/` (`eng.traineddata` `4,113,088` B, `ben.traineddata` `855,841` B), `licenses/` (`3` files, `2,215` B); zero duplication in `app.asar` or `app.asar.unpacked`. |
| 2.7 | Verify executable metadata and icons | `Passed` | `Orbit.exe` (`246,372,352` B, `0x8664`, SHA-256 `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`, `ProductName: Orbit`, `InternalName: Orbit`, `ProductVersion: 1.0.0.0`); unsigned (`NotSigned`, `G-11` `Blocked` in [`STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md`](./release-evidence/STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md) — no trusted signing cert or timestamp config available, SmartScreen warning expected). |

---

## 2B. Unpacked Packaged-Runtime Verification (`dist/win-unpacked/Orbit.exe`, Isolated `--user-data-dir`)

*(Executed on developer host Windows 11 x64 against an isolated temporary `--user-data-dir` with `cwd = os.tmpdir()`, leaving `%APPDATA%\local-first-ai-workspace` untouched. See [`STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md`](./release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md) for full run evidence. These checks do **not** substitute for NSIS clean-machine installation testing in Section 3.)*

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 2B.1 | Unpacked `Orbit.exe` runtime, `app.sqlite` migrations (`1`–`20`), WAL, sandbox & DPAPI `safeStorage` | `Passed` | `Orbit.exe` (`x64`), `database/app.sqlite` WAL + `foreignKeys: 1`, `window.process === undefined`, `encryptionAvailable: true`, `runIntegrityCheck(): healthy`. |
| 2B.2 | Cloud provider connection & live chat via API key | `Blocked` | **Inference Blocked (`G-06`); DPAPI Encryption/Persistence Passed (`G-07`):** Live remote cloud inference remains `Blocked` (re-checked in [`STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md): zero cloud API keys present, stopped without fabricating credentials); DPAPI `safeStorage` encryption, zero plaintext leakage, pre/post-upgrade restart persistence, and negative failure handling passed with a synthetic credential in [`STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`](./release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md). |
| 2B.3 | Local provider connection & chat (Ollama `qwen3.5:4b`) | `Passed` | `http://127.0.0.1:11434` (`0.40.25`), `testLocalModel` passed, connection metadata persisted across restart. |
| 2B.4 | Knowledge Bases, Bots & 7-format import/indexing (`.txt`, `.md`, digital `.pdf`, OCR `.pdf`, `.docx` worker, `.xlsx`, `.pptx`) + corrupt archive error | `Passed` | All `7` Alpha formats + `2` Beta formats `completed` with provenance & `7/7` SHA-256 original file preservation; `corrupt-bad.docx` failed cleanly with `EXTRACTION_INVALID_ARCHIVE`. |
| 2B.5 | RAG workflow, inline citations & citation resolution | `Passed` | `Bot Alpha` (`balanced_kb_first`) cited `alpha-notes.txt [1]` (`resolveCitation` -> `Lines 1–4`); `Bot Beta` (`strict_kb_only`) cited `beta-notes.txt [1]`. |
| 2B.6 | Cross-KB isolation (FTS5 search, RAG chat & Agent tools) | `Passed` | `0` cross-KB search hits (`KB Alpha` <-> `KB Beta`); both Bots refused cross-KB markers. |
| 2B.7 | Agent tool execution (`search_knowledge_base`) & tool-failure handling (`read_knowledge_source`) | `Passed` | `search_knowledge_base` executed & returned excerpts; nonexistent `sourceId` reported `status: failed` cleanly; grounded cited final output observed with `qwen3.5:4b` (subject to 4.2B local-model citation-emission variability triggering `[KB_ONLY_REFUSAL]` when `[1]` is omitted). |
| 2B.8 | Restart persistence (`Boot 2` against same isolated `--user-data-dir`) | `Passed` | KBs, Bots, `7+2` docs, Ollama metadata, `6+6` messages, and post-restart FTS5 search persisted (`appliedCount: 0`, `currentVersion: 20`). |
| 2B.9 | Interactive KB backup export & restore via Orbit UI and native Windows Save/Open dialogs | `Passed` | Verified `Backup Alpha` `.voyaro-kb.zip` UI export (`64CF49BA...`), `16` archive entries, Beta/secret exclusion, destination UI restore (`2/2` SHA-256 & FTS5), `5/5` malicious/corrupt archive rejections, and post-restart DB integrity (`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`). |

---

## 2C. Developer-Host NSIS Installed-Runtime Verification (`%LOCALAPPDATA%\Programs\Orbit-17.3.5-Test`)

*(Executed on developer Windows 11 Pro x64 host with real assisted NSIS installer and real uninstaller against an isolated `--user-data-dir`, keeping `%APPDATA%\local-first-ai-workspace` untouched. See [`STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md`](./release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md). **Not a clean-machine test** — Section `3` remains pending clean-environment execution.)*

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 2C.1 | Assisted per-user NSIS installation & custom directory selection (`Orbit-17.3.5-Test` / `Orbit-17.3.7-Test`) | `Passed` | Installed without UAC elevation (`exitCode: 0`, `234` files, `603,168,864` B on fresh 17.3.7 RC); `&Run Orbit` verified default-checked then unchecked to protect developer `userData` ([`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md`](./release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md)). |
| 2C.2 | Desktop & Start Menu shortcuts and HKCU Uninstall registration | `Passed` | Desktop & Start Menu `Orbit.lnk` verified targeting installed `Orbit.exe` with icon/workDir; HKCU `Orbit` `1.0.0` uninstall entry registered. |
| 2C.3 | Installed `Orbit.exe` startup, sandbox, WAL, DPAPI & isolated `--user-data-dir` | `Passed` | Verified isolated temp `userData`, migrations `1`–`20`, `encryptionAvailable: true`, `window.process === undefined`, `runIntegrityCheck(): healthy` on fresh 17.3.7 RC (`Boot 1 pid=2304`). |
| 2C.4 | Installed runtime workflow, DOCX worker, Tesseract OCR probe & Boot 2 restart | `Passed` | Re-verified on fresh 17.3.7 RC (`ORBIT_RC_1737_TXT_INSTALLED`, `ORBIT_RC_1737_DOCX_INSTALLED`) + FTS5 + Boot 2 persistence (`pid=16888`) + `tesseract v5.5.3.20260724`. |
| 2C.5 | Installed `Orbit.exe` single-instance enforcement | `Passed` | Second launch on fresh 17.3.7 RC (`pid=11684`) exited `0` in `966ms`; primary (`pid=16888`) stayed operational. |
| 2C.6 | Uninstallation (`Uninstall Orbit.exe /currentuser`) & `%APPDATA%\local-first-ai-workspace` preservation | `Passed` | Re-verified on 17.3.7 RC: install dir, Desktop/Start Menu shortcuts, and HKCU registry removed; `%APPDATA%\local-first-ai-workspace` (`4,547` files, `app.sqlite` `351,039,488` B, unchanged mtime) remained intact. |

---

## 3. Installation Testing (Clean Windows x64 Account / VM — NSIS Installed Runtime)

*(Note: Unpacked `Orbit.exe` workflow verification passed on the developer host in Section 2B, but live **NSIS-installed** clean-machine testing remains **`Blocked` / `Not started`** because no clean Windows 10/11 x64 VM, Windows Sandbox, or second clean standard Windows user account is available on the host—see [`STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md).)*

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 3.1 | Install on clean Windows 10/11 x64 account or VM without Node.js, npm, or VS Code | `Blocked` | Blocked: no clean Windows VM, Windows Sandbox, Hyper-V/VirtualBox/VMware/QEMU, or second clean standard Windows user account available on host (re-verified in [`STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md`](./release-evidence/STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md)). |
| 3.2 | Verify first-run launch and single-instance protection (installed `Orbit.exe`) | `Not started` | Pending clean-machine NSIS installation. |
| 3.3 | Verify renderer security baseline in installed packaged runtime | `Not started` | Pending clean-machine NSIS installation. |
| 3.4 | Test database initialization and migrations in installed runtime | `Not started` | Pending clean-machine NSIS installation. |
| 3.5 | Test cloud provider configuration & DPAPI credential storage | `Blocked` | Blocked: no temporary valid cloud API key available ([`STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md)), and clean-machine NSIS install is pending. |
| 3.6 | Test Knowledge Base and Bot creation in installed runtime | `Not started` | Pending clean-machine NSIS installation. |
| 3.7 | Test file import, worker extraction, OCR, and FTS5 indexing in installed runtime | `Not started` | Pending clean-machine NSIS installation. |
| 3.8 | Test RAG chat and citations in installed runtime | `Not started` | Pending clean-machine NSIS installation. |
| 3.9 | Test Agent tools and path/approval boundaries in installed runtime | `Not started` | Pending clean-machine NSIS installation. |
| 3.10 | Test cross-KB isolation in installed runtime | `Not started` | Pending clean-machine NSIS installation. |

---

## 4. Data Safety

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 4.1 | Restart application and verify persistence | `Not started` | Pending clean-machine installation. *(Verified Boot 2 persistence in unpacked `Orbit.exe`.)* |
| 4.2 | Test Knowledge Base backup export and restore | `Passed` | Passed in unpacked `Orbit.exe` UI with real native Windows `#32770` Save As / Open dialogs, `5/5` invalid/traversal archive rejections, and restart integrity check (see [`STEP_17_3_4_BACKUP_RESTORE_REPORT.md`](./release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md)). Clean-machine NSIS-installed verification remains covered under Section `3`. |
| 4.3 | Test Orbit-to-Orbit application upgrade | `Blocked` | **Partial (`001`–`020` Migration Chain & `1.0.0 -> 1.0.1` App/Data/DPAPI Passed; new `>v20` forward schema migration untestable in `1.0.0`):** [`STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md`](./release-evidence/STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md) & [`STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md`](./release-evidence/STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md) verified `29/29` DB/migration test files (`222/222` tests), `3/3` backup/restore suites (`38/38` tests), disposable disk DB `0 -> 20` & `v1 -> v3 -> v12 -> v18 -> v19 -> v20` upgrades, rollback/tamper guards, and `1.0.0 -> 1.0.1` NSIS in-place continuity (`currentVersion: 20`); no genuine `>v20` migration exists yet in `1.0.0` to test live forward schema migration. |
| 4.4 | Test uninstall and reinstall | `Not started` | Developer-host uninstall + `userData` retention verified (`2C.6`, [`STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md`](./release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md)); clean-machine uninstall and reinstall cycle remains pending under Section `3`. |
| 4.5 | Inspect logs and exports for errors or credential leakage | `Passed` | Build logs and `app.asar` bundle scan found `0` secrets, `0` `.env*`/`.enc`/`.sqlite` entries; unpacked runtime stderr clean. |

---

## 5. Release Handoff

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 5.1 | Record release application version (`package.json`) | `Passed` | `1.0.0` (recorded in [`BUILD_ENVIRONMENT_AND_CONTENTS_REPORT.md`](./release-evidence/BUILD_ENVIRONMENT_AND_CONTENTS_REPORT.md)). |
| 5.2 | Record build environment & toolchain versions | `Passed` | Electron `44.10.2`, bundled Node `v24.22.2`, `electron-builder` `26.18.0`, `better-sqlite3` `13.0.3`. |
| 5.3 | Archive build and verification logs | `Passed` | Stored in [`docs/packaging/release-evidence/`](./release-evidence/). |
| 5.4 | Generate SHA-256 checksums for release artifacts | `Passed` | Updated in [`SHA256SUMS.txt`](./release-evidence/SHA256SUMS.txt) for Step 17.3.7 RC artifacts. |
| 5.5 | Prepare release notes, handoff assessment, and document known issues | `Not started` | Final Step 17.3.17 release audit, gate reconciliation, GO/NO-GO decisions, and external prerequisite / signing / commit runbooks documented in [`RELEASE_READINESS_AND_MVP_HANDOFF.md`](./RELEASE_READINESS_AND_MVP_HANDOFF.md), [`STEP_17_3_16_EXTERNAL_RELEASE_PREREQUISITES_REPORT.md`](./release-evidence/STEP_17_3_16_EXTERNAL_RELEASE_PREREQUISITES_REPORT.md), and [`STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md`](./release-evidence/STEP_17_3_17_FINAL_RELEASE_AUDIT_REPORT.md); final public release notes await clean-machine, cloud-provider & signing gates. |
| 5.6 | Create release Git tag (only after final approval) | `Not started` | Release not approved/tagged yet (clean-machine install, cloud key, signing, upgrade/uninstall, and final commit/tagging remain open). |
