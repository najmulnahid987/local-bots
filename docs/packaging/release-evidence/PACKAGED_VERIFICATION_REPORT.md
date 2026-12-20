# Orbit — Packaged Runtime, Workflow & Known-Issues Report

**Tested Build:** `dist/win-unpacked/Orbit.exe` (`1.0.0`, Electron `44.10.2`, Windows x64)  
**Test Mode:** Isolated temporary `--user-data-dir` outside `%APPDATA%\local-first-ai-workspace` and launched with `cwd = os.tmpdir()` (`ELECTRON_RUN_AS_NODE` unset for GUI/IPC runs).

---

## 1. Pre-Build Verification Summary (Dev Workspace)

| Check | Result | Notes |
|---|---|---|
| `npm ci --dry-run --ignore-scripts` | **Passed** | Lockfile synchronized; cleanly validates removal of `mammoth` (`14` tree entries). |
| `npm run typecheck` | **Passed** | `tsconfig.node.json` and `tsconfig.web.json` exit `0`. |
| `npm run build` | **Passed** | Main, Worker, Preload, and Renderer bundles compiled (`exit 0`). |
| `npm run test` (full parallel) | **4 files failed / 273 passed (`3821/3826` tests)** | `packaging-config.test.ts` Test 2 timed out at `5000ms` under 277-worker parallel contention; passed sequentially in `2274ms`. Pre-existing failures in `agent-tool-execution-regression.test.ts` (tests 11, 12), `ai-sdk-tool-mapper.test.ts` (1 test), and `App.test.tsx` (1 test). |
| `npm run lint` | **Failed (pre-existing)** | `7` errors and `229` warnings in unrelated pre-existing files; Phase 17.2 files passed scoped ESLint (`0` errors, `0` warnings). |

---

## 2. Unpacked `Orbit.exe` Runtime Verification (Isolated `--user-data-dir`)

### A. Native Runtime & OCR Probe (`cwd = os.tmpdir()`)
- `Orbit.exe` bundled runtime: Node `v24.22.2`, modules ABI `149`, N-API `10`, arch `x64`.
- `better-sqlite3` (`app.asar` + `app.asar.unpacked`): loaded cleanly, queried SQLite `3.53.4`.
- `@napi-rs/canvas`: loaded cleanly, rasterized `6,342`-byte PNG image.
- `resources/bin/tesseract/tesseract.exe` + `resources/tessdata`: executed OCR on rendered PNG and extracted `"ORBIT"` and `"OCR"`.
- `out/main/docx-parser-worker.js` verified inside `app.asar`.

### B. Live Application Startup, Single-Instance, & Persistence
- **Boot 1:** Database initialized at `<tmpUserData>\database\app.sqlite` (`journalMode: "wal"`, `foreignKeys: 1`, `synchronous: 2`, `busyTimeout: 5000`, `walAutoCheckpoint: 1000`); migrations `1`–`20` applied (`currentVersion: 20`); all Main subsystems initialized with empty `stderr`.
- **Single-Instance:** Launching a second `Orbit.exe --user-data-dir=<tmpUserData>` exited cleanly with exit code `0` without opening a second database handle.
- **Boot 2 (Restart):** Relaunched against same `<tmpUserData>`; logged `[MIGRATIONS_COMPLETED] {"appliedCount":0,"appliedVersions":[],"currentVersion":20}`, `2` KBs, `1` provider connection, `6` Alpha docs, `1` Bot, `4` persisted messages, and FTS5 search (`7721`) returned `1` hit.
- **Diagnostics Integrity Check:** `window.api.diagnostics.runIntegrityCheck()` returned `status: "healthy"`, `integrityStatus: "ok"`, `foreignKeyStatus: "ok"`, `violationsCount: 0`.
- **Renderer & `safeStorage`:** `document.title === "Orbit"`, `#root` mounted (`1` child), `window.process === "undefined"`, `window.require === "undefined"`, `window.api.ping` succeeded, and `window.api.privacy.getStorageInfo()` confirmed `encryptionAvailable: true` (Windows DPAPI `safeStorage` available) and `userData` matched `<tmpUserData>`.

---

## 3. Core Workflow Verification inside Packaged `Orbit.exe`

| Workflow | Status | Evidence |
|---|---|---|
| **Local Provider Connection (Ollama)** | **Passed** | Connected `http://127.0.0.1:11434`, verified `qwen3.5:4b` (`ok: true`, `state: "model_verified"`). |
| **Cloud Provider Connection (API Key)** | **Blocked / Not started** | No temporary external cloud API key available in test environment. |
| **Knowledge Bases & Bots** | **Passed** | Created `KB Alpha` + `KB Beta`, `Bot Alpha` + `Bot Beta`. |
| **Document Extraction & OCR** | **Passed** | Imported & indexed `.txt`, `.md`, digital `.pdf`, scanned OCR `.pdf`, `.docx`, `.xlsx`, `.pptx` (`status: "completed"`). FTS5 searches succeeded for `ORBIT_ALPHA_9482` (`2`), `7721` OCR (`1`), `ORBIT_DIGITAL_4410` (`1`), `ORBIT_DOCX_5501` (`2`), `ORBIT_XLSX_6602` (`1`), `ORBIT_PPTX_8803` (`1`). *(Note: `scannedText` preview helper returned `null` in CDP expression due to DTO field shape; OCR text indexing was verified via FTS5 `7721` hit.)* |
| **RAG & Cross-KB Isolation** | **Passed** | `Bot Alpha` (`balanced_kb_first`) answered `ORBIT_ALPHA_9482 [1]` from `alpha-notes.txt`. `Bot Beta` (`strict_kb_only`) refused Alpha queries (`ORBIT_ALPHA_9482`, `ORBIT_DOCX_5501`), and `KB Alpha` <-> `KB Beta` searches returned `0` cross-KB hits. |
| **Agent Tool Execution** | **Passed** | `Bot Alpha` agent run reached `status: "completed"` and executed `search_knowledge_base` (`status: "completed"`). |
| **Backup Export / Restore (UI Dialogs)** | **Not started** | `knowledgeBases.export` & `importSelectAndPreview` invoke native OS save/open file pickers requiring interactive desktop execution. |

---

## 4. Clean-Machine, Update, Uninstall & Reinstall Status (Blocked / Pending)

- **Clean-Machine Installation Testing (Part 5):** **Blocked / Not started.** `WindowsSandbox.exe`, `VBoxManage.exe`, and `vmconnect.exe` are unavailable on this host (`Get-WindowsOptionalFeature` requires elevation). Developer-machine execution is **not** substituted for clean-machine verification.
- **In-Place Application Update (Part 8A):** **Blocked / Not started.** No earlier `com.orbit.app` release installer exists to test a multi-version in-place upgrade without altering `package.json` version metadata.
- **Uninstall & Reinstall (Parts 8B, 8C):** **Not started.** Deferred to clean-machine / dedicated QA Windows test account.

---

## 5. Known Issues

1. **Unsigned Binaries:** `Orbit.exe` and `Orbit-1.0.0-win-x64-setup.exe` are unsigned; Windows Defender SmartScreen *"Unknown publisher"* warning is expected.
2. **Clean-Machine & Lifecycle Gates Pending:** Clean Windows 10/11 x64 VM/Sandbox install, cloud provider API key test, interactive backup export/restore, in-place upgrade, and uninstall/reinstall checks remain unverified in a clean environment.
3. **Pre-Existing Repo Lint/Test Failures:** `npm run lint` (`7` errors) and `3` pre-existing test files (`agent-tool-execution-regression.test.ts`, `ai-sdk-tool-mapper.test.ts`, `App.test.tsx`) fail outside Phase 17.2 scope; `packaging-config.test.ts` Test 2 exceeded `5000ms` under 277-worker parallel contention but passed sequentially in `2274ms`.
4. **Placeholder Linux Maintainer:** `linux.maintainer: electronjs.org` in `electron-builder.yml` remains flagged for future Linux packaging.
