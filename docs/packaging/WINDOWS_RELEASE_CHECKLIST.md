# Orbit — Windows x64 Release Verification Checklist

**Target Artifact:** `dist/Orbit-1.0.0-win-x64-setup.exe`  
**Unpacked Target:** `dist/win-unpacked/Orbit.exe`  
**Evidence Directory:** [`docs/packaging/release-evidence/`](./release-evidence/)

## Status Legend

Use one of the following statuses for every check during release verification:

- **`Not started`** — Check has not yet been executed against the release candidate (includes blocked checks awaiting external prerequisites).
- **`Passed`** — Check executed directly on the release candidate/environment and succeeded.
- **`Failed`** — Check executed and failed (record details and block release).
- **`Not applicable`** — Explicitly excluded for this release (provide justification).

> Do **not** mark build, installer, or clean-machine runtime checks as `Passed` based solely on unit tests or documentation.

---

## 1. Before Packaging

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 1.1 | Confirm clean Git working tree (or document all intentional release changes) | `Not started` | Working tree contains Phase 17.2 changes and pre-existing unstaged modifications pending commit/approval. |
| 1.2 | Verify `package.json` and `package-lock.json` consistency (`npm ci --dry-run --ignore-scripts`) | `Passed` | Exited `0` (cleanly validates removal of `mammoth` tree). |
| 1.3 | Run full automated test suite (`npm run test`) | `Failed` | Parallel run: `273/277` files passed (`3821/3826` tests). `packaging-config.test.ts` timed out at `5000ms` under contention and passed sequentially (`2274ms`). Pre-existing failures in `agent-tool-execution-regression.test.ts` (`2`), `ai-sdk-tool-mapper.test.ts` (`1`), and `App.test.tsx` (`1`). |
| 1.4 | Run ESLint (`npm run lint`) | `Failed` | `236` problems (`7` errors, `229` warnings) in pre-existing files outside Phase 17.2; Phase 17.2 files passed scoped ESLint (`0` errors, `0` warnings). |
| 1.5 | Run TypeScript typecheck (`npm run typecheck`) | `Passed` | `tsconfig.node.json` and `tsconfig.web.json` exited `0`. |
| 1.6 | Verify production Vite bundle build (`npm run build`) | `Passed` | Compiled `out/main/`, `out/preload/`, `out/renderer/` (`exit 0`). |
| 1.7 | Confirm Windows x64 target & NSIS configuration in [`electron-builder.yml`](../../electron-builder.yml) | `Passed` | `win.target: nsis` (`x64`), `oneClick: false`, `perMachine: false`, `allowElevation: false`, `deleteAppDataOnUninstall: false`. |
| 1.8 | Confirm Orbit application identity | `Passed` | `appId: com.orbit.app`, `productName: Orbit`, `executableName: Orbit`, internal `package.json` `name: local-first-ai-workspace`. |
| 1.9 | Confirm native module packaging configuration | `Passed` | `asarUnpack` includes `better-sqlite3` and `@napi-rs/canvas*`; `npmRebuild: false` verified against Electron `44.10.2` N-API `10`. |
| 1.10 | Review OCR resource & license inclusion | `Passed` | `extraResources` maps `resources/bin` -> `bin`, `resources/tessdata` -> `tessdata`, `resources/licenses` -> `licenses`; `resources/icon.png` in `files`. |

---

## 2. Build

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 2.1 | Build unpacked Windows application (`npm run build:unpack`) | `Passed` | Built `dist/win-unpacked/Orbit.exe` (`exit 0`, log in [`build-unpack.log`](./release-evidence/build-unpack.log)). |
| 2.2 | Build NSIS Windows x64 installer (`npm run build:win`) | `Passed` | Built installer (`exit 0`, log in [`build-win.log`](./release-evidence/build-win.log)). |
| 2.3 | Verify installer artifact name | `Passed` | `dist/Orbit-1.0.0-win-x64-setup.exe` (`170,597,826` bytes). |
| 2.4 | Inspect `resources/app.asar` contents | `Passed` | `5,470` entries: `out/**/*`, `resources/icon.png`, `package.json`, prod `node_modules` only; zero `src/`, `docs/`, `documents/`, `credentials/`, `test-data/`, `*.tsbuildinfo`, `resources/bin/`, `mammoth`, or renderer-only deps. |
| 2.5 | Inspect `resources/app.asar.unpacked` contents | `Passed` | `70` files including `better-sqlite3/prebuilds/win32-x64.node` (`1,989,632` B) and `@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node` (`27,868,160` B); non-Win-x64 prebuilds and `resources/` absent. |
| 2.6 | Verify OCR resources exist **exactly once** under `resources/` | `Passed` | `bin/` (`57` files, `97,633,806` B), `tessdata/` (`29` files, `4,972,502` B), `licenses/` (`3` files, `2,215` B); zero duplication in `app.asar` or `app.asar.unpacked`. |
| 2.7 | Verify executable metadata and icons | `Passed` | `Orbit.exe` VersionInfo (`ProductName: Orbit`, `InternalName: Orbit`, `ProductVersion: 1.0.0.0`); unsigned (SmartScreen warning expected). |

---

## 3. Installation Testing (Clean Windows x64 Account / VM)

*(Note: Unpacked `Orbit.exe` was verified on the developer host against an isolated `--user-data-dir`—see [`PACKAGED_VERIFICATION_REPORT.md`](./release-evidence/PACKAGED_VERIFICATION_REPORT.md)—but clean-machine NSIS installation testing remains `Not started` because no clean VM/Windows Sandbox is available in this environment.)*

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 3.1 | Install on clean Windows 10/11 x64 account or VM without Node.js, npm, or VS Code | `Not started` | Blocked: no clean Windows VM or Windows Sandbox available on host. |
| 3.2 | Verify first-run launch and single-instance protection | `Not started` | Pending clean-machine installation. *(Unpacked dev-host `Orbit.exe` single-instance verified `0` exit code on 2nd launch.)* |
| 3.3 | Verify renderer security baseline in packaged runtime | `Not started` | Pending clean-machine installation. *(Unpacked `Orbit.exe` verified `window.process === undefined`, `title === 'Orbit'`.)* |
| 3.4 | Test database initialization and migrations | `Not started` | Pending clean-machine installation. *(Unpacked `Orbit.exe` verified WAL + migrations `1`–`20`.)* |
| 3.5 | Test provider configuration & DPAPI credential storage | `Not started` | Blocked for cloud API key (no valid cloud test key supplied) and pending clean-machine install. *(Unpacked `Orbit.exe` verified DPAPI `safeStorage` `encryptionAvailable: true` and live Ollama `qwen3.5:4b`.)* |
| 3.6 | Test Knowledge Base and Bot creation | `Not started` | Pending clean-machine installation. *(Verified in unpacked `Orbit.exe`.)* |
| 3.7 | Test file import, worker extraction, OCR, and FTS5 indexing | `Not started` | Pending clean-machine installation. *(Verified `.txt`, `.md`, digital `.pdf`, OCR `.pdf`, `.docx`, `.xlsx`, `.pptx` in unpacked `Orbit.exe`.)* |
| 3.8 | Test RAG chat and citations | `Not started` | Pending clean-machine installation. *(Verified live Ollama RAG in unpacked `Orbit.exe`.)* |
| 3.9 | Test Agent tools and path/approval boundaries | `Not started` | Pending clean-machine installation. *(Verified `search_knowledge_base` tool execution in unpacked `Orbit.exe`.)* |
| 3.10 | Test cross-KB isolation | `Not started` | Pending clean-machine installation. *(Verified in unpacked `Orbit.exe`.)* |

---

## 4. Data Safety

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 4.1 | Restart application and verify persistence | `Not started` | Pending clean-machine installation. *(Verified Boot 2 persistence in unpacked `Orbit.exe`.)* |
| 4.2 | Test Knowledge Base backup export and restore | `Not started` | Pending interactive desktop/clean-machine testing (native OS save/open file pickers). |
| 4.3 | Test Orbit-to-Orbit application upgrade | `Not started` | Blocked: no earlier `com.orbit.app` Orbit installer exists. |
| 4.4 | Test uninstall and reinstall | `Not started` | Pending clean-machine installation. |
| 4.5 | Inspect logs and exports for errors or credential leakage | `Passed` | Build logs and `app.asar` bundle scan found `0` secrets, `0` `.env*`/`.enc`/`.sqlite` entries; unpacked runtime stderr clean. |

---

## 5. Release Handoff

| # | Check | Status | Notes / Verification Target |
|---|---|---|---|
| 5.1 | Record release application version (`package.json`) | `Passed` | `1.0.0` (recorded in [`BUILD_ENVIRONMENT_AND_CONTENTS_REPORT.md`](./release-evidence/BUILD_ENVIRONMENT_AND_CONTENTS_REPORT.md)). |
| 5.2 | Record build environment & toolchain versions | `Passed` | Electron `44.10.2`, bundled Node `v24.22.2`, `electron-builder` `26.18.0`, `better-sqlite3` `13.0.3`. |
| 5.3 | Archive build and verification logs | `Passed` | Stored in [`docs/packaging/release-evidence/`](./release-evidence/). |
| 5.4 | Generate SHA-256 checksums for release artifacts | `Passed` | Stored in [`SHA256SUMS.txt`](./release-evidence/SHA256SUMS.txt). |
| 5.5 | Prepare release notes and document known issues | `Not started` | Known issues documented in [`PACKAGED_VERIFICATION_REPORT.md`](./release-evidence/PACKAGED_VERIFICATION_REPORT.md); final release notes await clean-machine gate. |
| 5.6 | Create release Git tag (only after final approval) | `Not started` | Release not approved/tagged yet (clean-machine install, cloud key, upgrade/uninstall, and pre-existing lint/test items remain open). |
