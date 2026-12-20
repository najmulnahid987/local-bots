# Orbit — Windows x64 Build Environment & Packaged Contents Report

**Release Candidate Version:** `1.0.0`  
**Platform / Architecture:** Windows x64 (`win32-x64`)  
**Generated:** 2026-12-20

---

## 1. Build Environment & Toolchain Versions

| Component | Version / Value |
|---|---|
| **Host OS** | Windows 10/11 (`os=10.0.26300`, x64) |
| **Host Node.js** | `v24.21.0` (modules ABI `137`) |
| **npm** | `11.19.0` |
| **Electron** | `44.10.2` (bundled Node `v24.22.2`, modules ABI `149`, N-API `10`) |
| **electron-builder** | `26.18.0` |
| **electron-vite** | `6.0.0` |
| **better-sqlite3** | `13.0.3` (SQLite `3.53.4`) |
| **@napi-rs/canvas** | `1.1.1` |

---

## 2. Build Execution & Artifacts

| Command | Exit Code | Log File | Output | Size | SHA-256 |
|---|---|---|---|---|---|
| `npm run build:unpack` | `0` | [`build-unpack.log`](./build-unpack.log) | `dist/win-unpacked/Orbit.exe` | `246,372,352` bytes (`234.96 MiB`) | `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43` |
| `npm run build:win` | `0` | [`build-win.log`](./build-win.log) | `dist/Orbit-1.0.0-win-x64-setup.exe` | `170,597,826` bytes (`162.70 MiB`) | `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC` |
| *(Unpacked bundle)* | — | — | `dist/win-unpacked/` (total `233` files) | `602,895,951` bytes (`574.97 MiB`) | — |
| *(ASAR archive)* | — | — | `dist/win-unpacked/resources/app.asar` | `63,440,078` bytes (`60.50 MiB`) | `0089E052AB9E4D143BA85FEC628B2AE5FAFA99EA723B8B201F7229BE61971CCA` |

PE Version Metadata on `dist/win-unpacked/Orbit.exe`: `ProductName: Orbit`, `FileDescription: Orbit`, `ProductVersion: 1.0.0.0`, `FileVersion: 1.0.0`, `InternalName: Orbit`.  
Code signing: Unsigned (expected SmartScreen / *"Unknown publisher"* warning until Authenticode certificate is supplied).

---

## 3. `app.asar` & `app.asar.unpacked` Inspection

- **Total entries in `app.asar`:** `5,470`
- **Non-`node_modules` entries (`16` files + dirs):**
  - `out/main/index.js`, `out/main/docx-parser-worker.js`, `out/main/chunks/*` (`8` chunk files)
  - `out/preload/index.js`
  - `out/renderer/index.html`, `out/renderer/assets/index-BtMvs_RM.js`, `out/renderer/assets/index-CQYWza7V.css`
  - `package.json` (`name: "local-first-ai-workspace"`, `version: "1.0.0"`, `20` production `dependencies`)
  - `resources/icon.png`
- **Verified absent from `app.asar`:** `src/`, `test-data/`, `docs/`, `documents/`, `credentials/`, `*.tsbuildinfo`, `.env*`, `*.enc`, `*.sqlite`, `tesseract.exe`, `tessdata/`, non-`win32-x64` `better-sqlite3/prebuilds/*.node`, `mammoth`, `lucide-react`, `prismjs`, `react-markdown`, `react-router-dom`, `remark-gfm`.
- **`app.asar.unpacked` (`70` files):**
  - `node_modules/better-sqlite3/prebuilds/win32-x64.node` (`1,989,632` bytes)
  - `node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node` (`27,868,160` bytes)
  - `resources/` absent (`Unpacked contains resources/: false`).

---

## 4. External OCR Resources (`dist/win-unpacked/resources/`)

| Directory | File Count | Total Size | Contents Verified |
|---|---|---|---|
| `resources/bin/` | `57` | `97,633,806` bytes (`93.11 MiB`) | `tesseract/tesseract.exe` (`5.5.3`) + `55` DLLs + `manifest.json` |
| `resources/tessdata/` | `29` | `4,972,502` bytes (`4.74 MiB`) | `eng.traineddata`, `ben.traineddata`, `manifest.json`, `configs/*` |
| `resources/licenses/` | `3` | `2,215` bytes | `LEPTONICA-LICENSE.txt`, `TESSDATA-FAST-LICENSE.txt`, `TESSERACT-LICENSE.txt` |

OCR resources appear **once** under `process.resourcesPath` and are not duplicated in `app.asar` or `app.asar.unpacked`.

---

## 5. Secret-Leakage & Hygiene Inspection

- `app.asar` contains `0` `.env*`, `.enc`, or `.sqlite` entries.
- Regex scans across `build-unpack.log`, `build-win.log`, and compiled `out/` bundles found `0` real API keys or credential leaks (one false positive in `out/renderer/assets/index-BtMvs_RM.js` on the UI `data-testid` string `"task-summary-memory-title"` matching `sk-...`).
