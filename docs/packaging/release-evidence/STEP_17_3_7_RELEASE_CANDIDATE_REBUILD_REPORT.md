# Orbit — Step 17.3.7: Release Candidate Rebuild & Verification Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.7 (Windows x64 Release Candidate Rebuild & Verification)  
**Target Artifact:** `dist/Orbit-1.0.0-win-x64-setup.exe` (`1.0.0`, Windows x64, `NotSigned`)  
**Unpacked Artifact:** `dist/win-unpacked/Orbit.exe` (`1.0.0`, Windows x64, `NotSigned`)  
**Authoritative Result:** **PASS** *(on developer Windows 11 Pro x64 host; external clean-machine `G-01`/`G-02`, cloud BYOK `G-06`/`G-07`, upgrade `G-05`, signing `G-11`, and final commit/tag `G-13` remain open)*

---

## 1. Repository Status & Source Baseline

- **Repository Root:** `<REPO_ROOT>`
- **Branch / Base Commit:** `main` at `03232230e007b34f645ddd16d73da094c18b3213`
- **Source Baseline Confirmed:**
  - All Step 17.3.6 source, test, Vitest, and release-documentation edits were present and preserved (`M README.md`, `M docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `M vitest.config.ts`, `M src/main/services/startup-reconciliation-service.ts`, `M src/main/providers/ollama/ollama-adapter.ts`, `M src/renderer/src/components/bots/BranchBotModal.tsx`, `M src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx`, test fixes, plus `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md` and `STEP_17_3_{1,2,4,5,6}` evidence reports).
  - Pre-build developer `%APPDATA%\local-first-ai-workspace` baseline recorded: `4,547` files, `876,201,182` bytes, `database\app.sqlite` `351,039,488` bytes (`2026-12-20T09:42:40.9551615Z`), with background dev `electron.exe` processes (`PIDs 15780, 17952, 20452, 21936`) left running and untouched.

---

## 2. Preserved Previous Release Artifacts (Step 17.2.5)

Before rebuilding `dist/`, prior artifacts were verified against [`SHA256SUMS.txt`](./SHA256SUMS.txt) and copied outside the repository to `%TEMP%\orbit-prev-release-17.2.5`:

| Artifact (Step 17.2.5) | Size (Bytes) | SHA-256 | Signature |
|---|---|---|---|
| `Orbit-1.0.0-win-x64-setup.exe` | `170,597,826` | `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC` | `NotSigned` |
| `Orbit.exe` | `246,372,352` | `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43` | `NotSigned` |
| `app.asar` | `63,440,078` | `0089E052AB9E4D143BA85FEC628B2AE5FAFA99EA723B8B201F7229BE61971CCA` | — |

---

## 3. Pre-Build Validation Results

| Command | Exit Code | Outcome Summary |
|---|---|---|
| `npm run lint` (`eslint --cache .`) | `0` | `220 problems (0 errors, 220 warnings)` — zero errors, 220 pre-existing Prettier style warnings. |
| `npm run typecheck` (`typecheck:node && typecheck:web`) | `0` | Clean TypeScript check across Main, Preload, Worker, and Renderer. |
| `npm run build` (`typecheck && electron-vite build`) | `0` | Clean production build of `out/main/`, `out/preload/`, and `out/renderer/`. |
| `npm run test` (Initial run) | `1` | `276/277` files (`3,825/3,826` tests) passed; `src/main/packaging-config.test.ts` Test 2 timed out at `15,000ms` under cold OS cache / concurrent AV scan (`1,728ms` Test 2 / `1,808ms` file when run standalone). |
| `npm run test` (Clean pre-build re-run) | `0` | **`277 passed (277)`**, **`3,826 passed (3,826)`** (`0` failed, `0` skipped, duration `336.00s`). |

---

## 4. Packaging Command & Build Environment

- **Exact Command:** `npm run build:win` (`npm run build && electron-builder --win`, using [`package.json`](../../../package.json) and [`electron-builder.yml`](../../../electron-builder.yml))
- **Build Window (UTC):** `2026-12-22T09:08:38.4224231Z` -> `2026-12-22T09:12:43.9809873Z` (`4m7s`)
- **Build Exit Code:** `0`
- **Toolchain Versions:**
  - OS: Windows `10.0.26300` (x64)
  - Node.js: `v24.21.0`
  - Electron: `44.10.2`
  - `electron-builder`: `26.18.0` (`npmRebuild: false`)
  - `better-sqlite3`: `13.0.3`
  - `@napi-rs/canvas`: `1.1.1`
- **Identity & Packaging Config Preserved:** `appId: com.orbit.app`, `productName: Orbit`, `win.executableName: Orbit`, package `name: "local-first-ai-workspace"`, `version: "1.0.0"`, NSIS `x64` (`oneClick: false`, `perMachine: false`, `allowElevation: false`, `allowToChangeInstallationDirectory: true`, `deleteAppDataOnUninstall: false`, `artifactName: Orbit-${version}-win-x64-setup.${ext}`).

---

## 5. New Release Candidate Artifacts & Checksums

| Artifact | Size (Bytes) | Version / Product | Arch / PE Machine | SHA-256 | Authenticode Status |
|---|---|---|---|---|---|
| `dist/Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `Orbit` `1.0.0` | NSIS x86 stub (`0x014C`) delivering x64 app | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` *(SmartScreen warning expected)* |
| `dist/win-unpacked/Orbit.exe` | `246,372,352` | `Orbit` `1.0.0.0` (`InternalName: Orbit`) | Windows x64 (`0x8664`) | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| `dist/win-unpacked/resources/app.asar` | `63,440,258` | `local-first-ai-workspace` `1.0.0` | Archive (`5,470` entries) | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | N/A |

- **`dist/win-unpacked` Total Contents:** `233` files, `602,896,131` bytes.

---

## 6. ASAR, Native Dependency & OCR Resource Verification

- **`app.asar` Structure (`@electron/asar`):**
  - Top directories: `["node_modules", "out", "package.json", "resources"]` (`5,470` total entries).
  - Required entrypoints present: `package.json`, `resources/icon.png`, `out/main/index.js`, `out/main/docx-parser-worker.js`, `out/preload/index.js`, `out/renderer/index.html`.
  - Verified compiled `out/main/index.js` contains the Step 17.3.6 fix (`Math.floor(stat.mtimeMs)` and `stagingTtlMs <= 0`), confirming the release candidate includes the Step 17.3.6 codebase.
- **Native Modules (`resources/app.asar.unpacked`):**
  - Top directory inside `app.asar.unpacked`: `node_modules` only (zero duplicated `resources/`).
  - `node_modules\better-sqlite3\prebuilds\win32-x64.node`: `1,989,632` bytes, PE Machine `0x8664` (`x64`).
  - `node_modules\@napi-rs\canvas-win32-x64-msvc\skia.win32-x64-msvc.node`: `27,868,160` bytes, PE Machine `0x8664` (`x64`).
- **OCR Assets (`dist/win-unpacked/resources/`):**
  - `bin\tesseract\tesseract.exe` (`1,867,784` bytes) + `55` runtime `.dll` files.
  - `tessdata\eng.traineddata` (`4,113,088` bytes) and `tessdata\ben.traineddata` (`855,841` bytes).
  - `licenses\`: `LEPTONICA-LICENSE.txt` (`1,285` B), `TESSDATA-FAST-LICENSE.txt` (`240` B), `TESSERACT-LICENSE.txt` (`690` B).

---

## 7. Secret & Private-Data Inspection

- **Forbidden / Dev Path Check inside `app.asar`:** `0` matches for `src/`, `tests/`, `test-data/`, `documents/`, `credentials/`, `docs/`, `.git/`, `.github/`, `resources/bin/`, `resources/tessdata/`, `resources/licenses/`, `*.sqlite`, `*.db`, `*.enc`, `.env*`, or non-`win32-x64` `better-sqlite3` prebuilds (`darwin`/`linux`/`win32-arm64`).
- **Compiled Bundle Secret Scan:** Scanned all `14` compiled `.js`/`.html`/`.css` files under `out/` inside `app.asar`; anchored secret regexes (`sk-`, `AIza`, `xai-`, `gsk_`, `pplx-`) produced `0` hits (`anchoredSecretHits: []`).

---

## 8. Fresh Unpacked Packaged-Runtime Verification (`dist/win-unpacked/Orbit.exe`)

Executed from `cwd = C:\Users\<LOCAL_USER>\AppData\Local\Temp` with `ELECTRON_RUN_AS_NODE` unset and isolated `--user-data-dir=C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-7-unpacked-1797931011454`:

- **Tesseract CLI Probe (`os.tmpdir()`):** `exitCode: 0`, output `"tesseract v5.5.3.20260724"`.
- **Boot 1 (`pid=13208`):**
  - `document.title === "Orbit"`, `#root` mounted (`1` child), `window.process === undefined`, `window.require === undefined`, `app:ping` returned `{ ok: true, message: "pong" }`.
  - `privacy.getStorageInfo()` confirmed isolated `userDataPath`, `encryptionAvailable: true` (`win32` DPAPI).
  - Logs verified `[DATABASE_INITIALIZED]` (`foreignKeys: 1`, `journalMode: "wal"`, `synchronous: 2`) and `[MIGRATIONS_COMPLETED]` (`appliedCount: 20`, `currentVersion: 20`). `diagnostics.runIntegrityCheck()` -> `status: "healthy"`, `violationsCount: 0`.
  - Created KB `"RC Verification KB"` and Bot `"RC Worker Bot"` (`gpt-6-luna`), imported synthetic `rc-verification.txt` (`ORBIT_RC_1737_TXT_UNPACKED`) and `rc-worker-verification.docx` (`ORBIT_RC_1737_DOCX_UNPACKED`, exercising ASAR `docx-parser-worker.js`), both `status: "completed"`, FTS5 search returned `1` hit each. Exited `0`.
- **Boot 2 Restart (`pid=16740`) & Single-Instance Check (`pid=21544`):**
  - Restart logs confirmed `[MIGRATIONS_COMPLETED]` (`appliedCount: 0`, `currentVersion: 20`); KB, Bot, both documents, and both FTS5 queries persisted (`1` hit each, `integrity: healthy`).
  - Second `Orbit.exe --user-data-dir=<same-profile>` launch (`pid=21544`) exited `0` in `1,007 ms` while Boot 2 remained `visibilityState: "visible"` and responsive to `app:ping`; Boot 2 exited `0`.

---

## 9. Fresh NSIS Installation, Installed Runtime & Uninstall Verification (Developer Host)

> **Scope Note:** Executed on the Windows 11 Pro x64 developer machine (NOT a clean-machine VM/Sandbox; `G-01` and clean-machine `G-02` remain open).

- **Assisted Per-User NSIS Install (`dist/Orbit-1.0.0-win-x64-setup.exe`, `pid=8104`):**
  - Launched without UAC elevation; stepped interactively (`Screen 1` `"Next >"` -> `Screen 2` default `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit` changed to `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.7-Test` -> `"Install"` -> `Screen 4` confirmed `"Run Orbit"` checked by default (`On`), toggled `Off` to protect developer `userData`, clicked `"Finish"`). Exited `0`.
- **Installed Artifacts, Shortcuts & Registry:**
  - `234` files, `603,168,864` bytes installed.
  - Installed `Orbit.exe` SHA-256 (`F72916BA...`) and `resources\app.asar` SHA-256 (`57794A99...`) matched fresh release build `100%`. `Uninstall Orbit.exe` present (`A73515B136E7FE030A62870719F96424D4112955F634F186048C7116B8701CB8`).
  - Desktop `Orbit.lnk` and Start Menu `Orbit.lnk` verified (`targetExists: true`, `workDir: C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.7-Test`).
  - HKCU Uninstall registry (`d430bd1e-579f-57eb-ad5a-d701aa36d75a`): `DisplayName: Orbit`, `DisplayVersion: 1.0.0`, `"C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.7-Test\Uninstall Orbit.exe" /currentuser`.
- **Installed `Orbit.exe` Runtime (`cwd = Temp`, `--user-data-dir=C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-7-installed-1797931080749`):**
  - Installed Tesseract probe: `exitCode: 0`, `"tesseract v5.5.3.20260724"`.
  - `Boot 1` (`pid=2304`): `Orbit` mounted, `hasProcess: false`, `hasRequire: false`, `encryptionAvailable: true`, WAL + `foreignKeys: 1`, migrations `1..20`, `integrity: healthy`, TXT (`ORBIT_RC_1737_TXT_INSTALLED`) + DOCX worker (`ORBIT_RC_1737_DOCX_INSTALLED`) `completed`, FTS5 `1` hit each, exit `0`.
  - `Boot 2` (`pid=16888`) + Second Instance (`pid=11684`): persisted KB, Bot, both docs (`appliedCount: 0`, `currentVersion: 20`); second instance exited `0` in `966 ms`; primary remained `visible` & healthy; exit `0`.
- **Uninstallation (`Uninstall Orbit.exe /currentuser`):**
  - `Orbit-17.3.7-Test` directory removed (`installDirExists: false`), Desktop & Start Menu `Orbit.lnk` removed (`false`), HKCU uninstall registry key removed (`[]`), `0` `Orbit` processes running.

---

## 10. `userData` Isolation & Preservation Evidence

- Both isolated temporary `--user-data-dir` profiles (`orbit-17-3-7-unpacked-1797931011454` and `orbit-17-3-7-installed-1797931080749`) retained their `database\app.sqlite` files after uninstallation (`deleteAppDataOnUninstall: false`).
- Developer `%APPDATA%\local-first-ai-workspace` remained untouched throughout rebuild, unpacked runtime tests, NSIS install, installed runtime tests, and uninstall:
  - File count before vs. after: `4,547` -> `4,547` (`876,201,182` B -> `876,554,990` B due to background dev Electron logs; `database\app.sqlite` unchanged at `351,039,488` bytes, `LastWriteTimeUtc: 2026-12-20T09:42:40.9551615Z`).
  - Pre-existing dev `electron.exe` processes (`15780, 17952, 20452, 21936`) remained running untouched.

---

## 11. Remaining Release Blockers

Public production distribution remains **NO-GO**:
- **G-01 / G-02 (Clean-machine):** Clean Windows 10/11 x64 VM/Sandbox install & runtime verification (`Blocked` / `Not started`).
- **G-05:** Orbit-to-Orbit in-place upgrade test (`Blocked`).
- **G-06 / G-07:** Live cloud provider API connection & DPAPI restart credential decryption (`Blocked`).
- **G-11:** Authenticode code signing of `Orbit.exe` and `Orbit-1.0.0-win-x64-setup.exe` (`Blocked`).
- **G-13:** Final release commit, checksum/signed verification, and Git release tag (`Not started`).

---

## 12. Final Git Status

Exact `git status --short` output on `main` (`0323223`), uncommitted pending user approval:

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
?? docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md
```
