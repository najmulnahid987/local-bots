# Orbit — Windows x64 Packaging Configuration

**Scope:** Developer reference for `electron-builder` packaging, `app.asar` hygiene, external OCR assets, native modules, and `userData` isolation.

---

## 1. Windows x64 NSIS Target

Configured in [electron-builder.yml](../../electron-builder.yml):

- **Identity:** `appId: com.orbit.app`, `productName: Orbit`, `win.executableName: Orbit` (while preserving internal `package.json` `name: "local-first-ai-workspace"`).
- **Target & Architecture:** `win.target` explicitly builds `nsis` for `x64`, outputting `Orbit-${version}-win-x64-setup.exe`.
- **Assisted Per-User Installer (`nsis`):**
  - `oneClick: false`, `perMachine: false`, `allowElevation: false`, `allowToChangeInstallationDirectory: true` — presents an assisted wizard installing under the user's local profile (`%LOCALAPPDATA%\Programs\Orbit` by default) without requiring UAC administrator elevation.
  - `deleteAppDataOnUninstall: false` — uninstalling Orbit removes binaries, shortcuts, and the HKCU Uninstall entry (`Orbit`), while preserving `%APPDATA%\local-first-ai-workspace`.
  - `createDesktopShortcut: true`, `createStartMenuShortcut: true`, `shortcutName: Orbit`, `uninstallDisplayName: Orbit`, `runAfterFinish: true`.
  - Auto-update (`publish` / `electron-updater`) is intentionally disabled.

---

## 2. `app.asar` File Allowlist

`electron-builder.yml` uses a strict allowlist in `files`:

- **Included in `app.asar`:**
  - `out/**/*` — compiled Main (`out/main/index.js`, `out/main/docx-parser-worker.js`, `out/main/chunks/*`), Preload (`out/preload/index.js`), and Renderer (`out/renderer/*`).
  - `resources/icon.png` — retained inside `app.asar` because `out/main/index.js` resolves `../../resources/icon.png` relative to `out/main/`.
  - `package.json` — application manifest and production `dependencies` metadata.
  - Production `node_modules` collected from `package.json` `dependencies` (with `win.files`-equivalent exclusions in `files` filtering out non-`win32-x64` `better-sqlite3` prebuilds).
- **Excluded from `app.asar`:**
  - Repository source and development files (`src/`, `docs/`, `documents/`, `credentials/`, `test-data/`, `.vscode/`, `*.md`, `*.tsbuildinfo`, `vitest.config.ts`, `electron.vite.config.ts`).
  - OCR binaries and models (`resources/bin/`, `resources/tessdata/`, `resources/licenses/`), which are delivered exclusively through `extraResources`.
  - Renderer-only UI dependencies (`lucide-react`, `prismjs`, `react-markdown`, `react-router-dom`, `remark-gfm`), which are Vite-bundled into `out/renderer/` and placed in `devDependencies`.

---

## 3. External OCR Resources (`extraResources`)

To avoid duplicating ~98 MB of OCR binaries inside both `app.asar.unpacked` and `resources/`, `resources/**` is omitted from `asarUnpack` and OCR assets are copied once via `extraResources`:

| Source | Destination (`process.resourcesPath`) | Runtime Consumer |
|---|---|---|
| `resources/bin` | `bin` (`bin/tesseract/tesseract.exe` + 56 DLLs) | `NativeTesseractEngine.resolveBundledExecutable()` |
| `resources/tessdata` | `tessdata` (`eng.traineddata`, `ben.traineddata`, `configs/`) | `NativeTesseractEngine.resolveBundledTessdata()` |
| `resources/licenses` | `licenses` (Leptonica, Tesseract, Tessdata-Fast notices) | Bundled third-party attribution |

`NativeTesseractEngine` ([src/main/documents/extraction/ocr/tesseract-engine.ts](../../src/main/documents/extraction/ocr/tesseract-engine.ts)) resolves `path.resolve(process.resourcesPath, 'bin/tesseract/tesseract.exe')` and `path.resolve(process.resourcesPath, 'tessdata')` in packaged builds.

---

## 4. Native Modules (`better-sqlite3` & `@napi-rs/canvas`)

- **ASAR Unpacking:** `asarUnpack` extracts `'**/node_modules/better-sqlite3/**'` and `'**/node_modules/@napi-rs/canvas*/**'` to `resources/app.asar.unpacked/` so Windows `LoadLibraryW` can load `.node` binaries outside the ASAR archive.
- **Windows x64 Prebuilds Only:** `files` excludes `darwin-*`, `linux*`, and `win32-arm64*` prebuilds from `better-sqlite3/prebuilds/`, keeping `win32-x64.node`. `@napi-rs/canvas` ships `skia.win32-x64-msvc.node` via its `win32-x64-msvc` optional dependency.
- **`npmRebuild: false`:** Valid for Electron `44.10.2` (Node `v24.22.2`, modules ABI `149`, N-API `10`) because both `better-sqlite3` `13.0.3` (`node-addon-api` `^8.0.0`) and `@napi-rs/canvas` `1.1.1` use ABI-independent Node-API binaries. If a future native dependency relies on raw V8 ABI instead of N-API, `npmRebuild` must be re-enabled or prebuilds rebuilt specifically for Electron's ABI.

---

## 5. `userData` Separation & Data Preservation

Orbit stores all persistent user data outside the NSIS installation directory (`%LOCALAPPDATA%\Programs\Orbit`):

- **Pinned Legacy Path:** [src/main/user-data-path.ts](../../src/main/user-data-path.ts) pins `app.setPath('userData', <appData>/local-first-ai-workspace)` (`%APPDATA%\local-first-ai-workspace`) before `app.whenReady()` (unless `--user-data-dir` is passed).
- **Why Separation Is Mandatory:**
  1. **Install/Update Safety:** Windows application binaries under `%LOCALAPPDATA%\Programs\Orbit` are replaced on updates and deleted on uninstall; keeping `database/app.sqlite`, `documents/`, and `credentials/` in `%APPDATA%\local-first-ai-workspace` ensures zero data loss across upgrades or uninstalls (`deleteAppDataOnUninstall: false`).
  2. **Write Permissions:** Program installation directories may be read-only or AV-monitored, whereas `%APPDATA%` is guaranteed user-writable.
  3. **DPAPI Credential Continuity:** Encrypted `cred_<uuid>.enc` files remain bound to the Windows user profile and survive application upgrades and reinstallations.
