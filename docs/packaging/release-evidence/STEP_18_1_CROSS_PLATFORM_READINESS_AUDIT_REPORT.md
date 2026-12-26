# Orbit — Step 18.1: Cross-Platform Readiness Audit Report

**Audit Type:** Planning & Readiness Audit Only (Zero source, dependency, database, or build changes)  
**Date Checked:** `2026-12-24`  
**Authoritative Companion Plan:** [`PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md`](../cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md)

---

## 1. Repository Baseline Verification

All baseline checks were executed directly against the local workspace on `2026-12-24`:

| Check | Expected | Observed | Status |
|---|---|---|---|
| **Remote (`origin`)** | `najmulnahid987/local-bots` | `https://github.com/najmulnahid987/local-bots.git` | **PASS** |
| **Branch** | `main` | `main` (`[origin/main]`) | **PASS** |
| **Local `HEAD`** | `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` | `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` | **PASS** |
| **`origin/main` SHA** | `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` | `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` | **PASS** |
| **Git Working Tree** | Clean | `nothing to commit, working tree clean` | **PASS** |
| **Package Version** | `1.0.0` | `1.0.0` ([`package.json`](../../../package.json)) | **PASS** |

---

## 2. Actual Dependency & Toolchain Versions

Inspected directly from runtime (`node -v`, `npm -v`), [`package.json`](../../../package.json), and [`package-lock.json`](../../../package-lock.json):

| Component | `package.json` Spec | Actual Installed / Locked Version | Notes |
|---|---|---|---|
| **Node.js (Dev Host)** | — | `v24.21.0` | Windows `x64` host |
| **npm** | `npm@11.19.0` | `11.19.0` | Configured via `packageManager` |
| **Electron** | `^44.7.2` | `44.10.2` | Inspected `node_modules/electron/electron.d.ts` |
| **electron-builder** | `^26.15.3` | `26.18.0` | `npmRebuild: false` in `electron-builder.yml` |
| **electron-vite** | `^6.0.0` | `6.0.0` | Bundles `main`, `docx-parser-worker`, `preload`, `renderer` |
| **React / React DOM** | `^19.3.0` | `19.3.1` | — |
| **TypeScript** | `^5.9.3` | `5.9.3` | Strict mode |
| **better-sqlite3** | `^13.0.3` | `13.0.3` | Native N-API (`node-addon-api ^8.0.0`, `gypfile: false`) |
| **@napi-rs/canvas** | `^1.1.1` | `1.1.1` | Native Rust/Skia N-API addon (`skia`) |
| **Vite** | `^8.3.4` | `8.3.6` | — |
| **Vitest** | `^5.1.0` | `5.1.0` | — |
| **AI SDK (`ai`)** | `7.0.164` | `7.0.164` | Plus `@ai-sdk/*` & `@openrouter/ai-sdk-provider` |
| **Zod** | `^4.6.7` | `4.6.7` | IPC, tool, and DTO validation |
| **unpdf** | `2.1.0` | `2.1.0` | Bundled via `externalizeDeps.exclude: ['unpdf']` |
| **fsevents** *(optional)* | transitive | `2.3.3` | `os: ['darwin']` optional dev dependency |
| **electron-winstaller** *(dev)* | transitive | `5.4.0` | Windows-only transitive dep of `electron-builder` |

> [!NOTE]
> `PRODUCT_SPEC.md` and `AGENTS.md` describe historical baseline targets (Electron v33+, React 18), while the actual verified repository baseline is **Electron `44.10.2`** and **React `19.3.1`**. Phase 18 planning uses the verified current versions.

---

## 3. Architecture Audit

### 3.1 Electron Main, Preload, IPC & Renderer
- **Main Entry ([`src/main/index.ts`](../../../src/main/index.ts)):**
  - Enforces `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `nodeIntegrationInWorker: false`, and `nodeIntegrationInSubFrames: false`.
  - Denies all browser permission requests (`setPermissionRequestHandler` / `setPermissionCheckHandler` return `false`).
  - Pins `userData` to `<appData>/local-first-ai-workspace` via [`configureLegacyCompatibleUserDataPath`](../../../src/main/user-data-path.ts) before `app.whenReady()`.
  - **Gap (macOS):** `window-all-closed` keeps the app alive on `darwin` (`if (process.platform !== 'darwin') app.quit()`), **but there is no `app.on('activate', ...)` listener** to reopen `mainWindow` when the Dock icon is clicked after closing the window.
  - **Minor Note:** `electronApp.setAppUserModelId(ORBIT_APP_ID)` is Windows-specific; guarding with `process.platform === 'win32'` keeps startup intent explicit.
- **IPC & URL Validation ([`src/main/security.ts`](../../../src/main/security.ts)):**
  - `validateIpcSender` verifies `event.sender === mainWindow.webContents`, `event.senderFrame === mainWindow.webContents.mainFrame`, and `isTrustedRendererUrl`.
  - **Gap (Linux):** Line 55 compares `actualUrl.pathname.toLowerCase() === expectedUrl.pathname.toLowerCase()`. On case-sensitive Linux filesystems, exact case comparison should be preserved.
- **Preload ([`src/preload/index.ts`](../../../src/preload/index.ts)):**
  - Narrow `contextBridge.exposeInMainWorld` APIs + `webUtils.getPathForFile`. Error sanitizer already redacts both Windows (`C:\...`) and POSIX (`/path/...`) paths.
- **Renderer (`src/renderer/`):**
  - Clean React 19 UI; no Node/Electron primitives exposed.
  - **Gap (UI Copy):** [`OllamaSettingsSection.tsx`](../../../src/renderer/src/components/settings/OllamaSettingsSection.tsx) hardcodes `'Installed (Windows desktop app)'`, `'Download and install Ollama for Windows...'`, and `'Start Menu or desktop tray'`.

### 3.2 Filesystem, SQLite WAL, Backup/Restore & Path Guards
- **SQLite ([`src/main/database/connection.ts`](../../../src/main/database/connection.ts)):**
  - Single Main-process connection (`<userData>/database/app.sqlite`), `PRAGMA foreign_keys = ON`, `journal_mode = WAL`, `synchronous = FULL`, `busy_timeout = 5000`, `wal_autocheckpoint = 1000`, `20` versioned migrations (`001`–`020`).
  - WAL relies on local filesystem POSIX `fcntl` byte-range locks and `-shm` mmap (`APFS` on macOS, `ext4`/`xfs`/`btrfs` on Linux). Standard `userData` paths (`~/Library/Application Support/...` and `~/.config/...`) reside on local volumes; network mounts (`NFS`/`SMB`) remain unsupported for SQLite WAL.
  - Online `backup()` uses `linkSync` with `copyFileSync(..., COPYFILE_EXCL)` fallback, handling cross-filesystem targets safely.
- **Path Security:**
  - [`WorkspacePathGuard`](../../../src/main/security/workspace-path-guard.ts): Canonicalizes via `fs.realpathSync.native` and checks symlinks per segment. **Note:** `assertContainsPath` applies case-insensitive comparison only when `process.platform === 'win32'`; on macOS (APFS case-insensitive by default), pre-`realpathSync` containment could differ in casing before step 8 canonicalizes it.
  - [`PrivacyService`](../../../src/main/services/privacy-service.ts): `openStorageFolder()` checks `!resolved.startsWith(resolvedRoot)` without trailing `+ path.sep` (safe today for fixed `'userData' | 'documents' | 'database'` targets, should still be tightened). Uses `shell.openPath()` (`NSWorkspace` on macOS, `xdg-open` on Linux).
- **Backup ZIP Export/Import ([`zip-archive.ts`](../../../src/main/services/zip-archive.ts), [`archive-extractor.ts`](../../../src/main/services/archive-extractor.ts)):**
  - Pure Node `zlib` PKZIP 2.0 writer/reader with Zip Slip prevention, symlink rejection (`unixMode === 0o120000`), and cross-platform Windows reserved device name checks. Portable across all three OSes.
- **Native OS Dialogs:**
  - Document import, backup export/import, diagnostics export, workspace folder authorization, and report saving use Electron `dialog.showOpenDialog` / `dialog.showSaveDialog`, which map natively to macOS AppKit panels and Linux GTK/XDG Portal file dialogs.

---

## 4. Native Dependency Inventory

| Package | Version | Mechanism | macOS `arm64` Prebuild | Linux `x64` Prebuild | Linux `arm64` Prebuild | Electron ABI Rebuild Needed? | Packaging System Libs |
|---|---|---|---|---|---|---|---|
| **`better-sqlite3`** | `13.0.3` | `node-addon-api ^8.0.0` (N-API, `gypfile: false`) | **Yes** (`prebuilds/darwin-arm64.node`, `1,980,736` B verified on disk) | **Yes** (`prebuilds/linux-x64.node`, `2,226,168` B verified on disk) | **Yes** (`prebuilds/linux-arm64.node`, `2,066,328` B verified on disk) | **No** (N-API ABI-stable; valid with `npmRebuild: false`) | Standard `libc`/`libstdc++` (`glibc` on Linux; `libc++` on macOS) |
| **`@napi-rs/canvas`** | `1.1.1` | Rust + Skia N-API optional npm packages | **Yes** (`@napi-rs/canvas-darwin-arm64`) | **Yes** (`@napi-rs/canvas-linux-x64-gnu`) | **Yes** (`@napi-rs/canvas-linux-arm64-gnu`) | **No** (N-API binary) | **None** beyond standard `glibc` on Linux (Skia statically bundled; no Cairo/Pango needed) |
| **`fsevents`** *(dev/optional)* | `2.3.3` | macOS FSEvents native addon | Yes (`darwin` only, dev tooling) | N/A | N/A | Dev tooling only (not shipped in `app.asar`) | macOS CoreServices |

> [!CAUTION]
> **Critical Packaging Blocker in [`electron-builder.yml`](../../../electron-builder.yml):** Lines 9–14 currently apply global file exclusions `!**/node_modules/better-sqlite3/prebuilds/darwin-*` and `!**/node_modules/better-sqlite3/prebuilds/linux*`. Building macOS or Linux with the current `electron-builder.yml` will omit `better-sqlite3`'s `.node` binary and crash on launch. Furthermore, `@napi-rs/canvas-*` optional packages are resolved by `npm` per host OS/CPU, meaning Windows `node_modules` only contains `canvas-win32-x64-msvc` — macOS and Linux packages **must** run `npm ci` on their target OS/architecture.

---

## 5. macOS Apple Silicon (`darwin-arm64`) Compatibility Assessment

- **Target:** Strictly `darwin-arm64` (no `x64`, no `universal`).
- **Bundle & DMG:** `electron-builder` natively generates `Orbit.app` inside `.dmg` when configured with `mac.target: [{ target: 'dmg', arch: ['arm64'] }]`.
- **Entitlements & `Info.plist` Cleanup:**
  - [`build/entitlements.mac.plist`](../../../build/entitlements.mac.plist) currently enables `com.apple.security.cs.allow-dyld-environment-variables` (unnecessary risk; remove) alongside `allow-jit` and `allow-unsigned-executable-memory` (required).
  - [`electron-builder.yml`](../../../electron-builder.yml) `mac.extendInfo` includes unused `NSCameraUsageDescription` and `NSMicrophoneUsageDescription` (remove to match Orbit's `setPermissionRequestHandler(() => false)` policy).
- **Code Signing & Notarization:** Requires **Developer ID Application** certificate (`$99/yr` Apple Developer Program), `hardenedRuntime: true`, inside-out signing of unpacked `.node` files and bundled Tesseract/dylibs, `xcrun notarytool`, and `xcrun stapler staple`.
- **Keychain Continuity:** Without Developer ID signing (unsigned or ad-hoc `-`), macOS Keychain binds `safeStorage` entries to the binary `cdhash`, breaking decryption or prompting on every app update. Developer ID signing + consistent `appId: com.orbit.app` preserves seamless credential persistence across updates.
- **Hardware Testing:** Real Apple Silicon Mac required for Gatekeeper (`spctl`), Keychain persistence, Metal/Ollama runtime, and OCR verification.

---

## 6. Linux Architecture & Package Format Recommendations

### 6.1 Architecture Recommendation: **`linux-x64` (`x86_64`, `glibc`)**
- Covers the vast majority of Linux desktop/workstation users and GPU-accelerated local Ollama setups (NVIDIA CUDA, AMD ROCm).
- Fully supported by GitHub Actions `ubuntu-24.04`, `better-sqlite3`, `@napi-rs/canvas-linux-x64-gnu`, and Electron 44.
- **`linux-arm64` deferred** to reduce QA matrix and binary-packaging overhead until `linux-x64` is proven.

### 6.2 Package Format Recommendation: **`.deb` (`x64`) Primary** *(Optional Secondary: `AppImage` `x64`)*
- **Why `.deb` First:**
  1. Covers Debian, Ubuntu, Linux Mint, Pop!_OS, and derivatives.
  2. Solves **Ubuntu 24.04 LTS unprivileged user namespace restrictions** (`kernel.apparmor_restrict_unprivileged_userns = 1`): `.deb` installs root-owned `chrome-sandbox` (`4755`) and registers an AppArmor profile (`deb.appArmorProfile` in `electron-builder`), avoiding the Chromium sandbox crash that plagues `AppImage` on Ubuntu 24.04 without weakening security via `--no-sandbox`.
  3. Direct host D-Bus access to `gnome_libsecret` / `kwallet6` without sandbox portal friction.
  4. Direct host access to user-authorized workspace directories and local Ollama (`systemd` / `/usr/local/bin/ollama`).
- **Why `AppImage` Is Secondary / Optional:** Portable across non-Debian distros, but requires bundling self-contained Tesseract `.so` dependencies, `libfuse2` on modern Ubuntu, and hits the Ubuntu 24.04 AppArmor userns sandbox crash unless users add a manual `/etc/apparmor.d/` profile or pass `--no-sandbox`.
- **Why `.rpm`, `Flatpak`, and `Snap` Are Deferred:** `Flatpak` and `Snap` strict sandboxing disrupts host `ollama` probing, `systemd` status checks, and arbitrary user-picked workspace paths while adding portal/store maintenance overhead; `.rpm` is straightforward to add after `.deb` stabilizes.

---

## 7. Security & Credential-Storage Risk Audit

### 7.1 Electron `safeStorage` Sync vs. Async Roadmap
- **Confirmed Fact:** Electron's synchronous `safeStorage` methods (`isEncryptionAvailable`, `encryptString`, `decryptString`) are **deprecated and scheduled for removal in Electron 46** (following Chromium's removal of synchronous OSCrypt).
- **Orbit's Current State:** [`CredentialVault`](../../../src/main/security/credential-vault/credential-vault.ts) **already uses** `isAsyncEncryptionAvailable()`, `encryptStringAsync()`, and `decryptStringAsync()` (with `shouldReEncrypt` key rotation). Only an unused `isEncryptionAvailable()` wrapper remains in [`DefaultSafeStorageAdapter`](../../../src/main/security/credential-vault/adapter.ts) — remove in Step 18.3.

### 7.2 Linux Keyring & `basic_text` Fallback Policy
- **Confirmed Fact:** In Electron `44.10.2` (`node_modules/electron/electron.d.ts`), `safeStorage.getSelectedStorageBackend()` returns `'basic_text' | 'gnome_libsecret' | 'kwallet' | 'kwallet5' | 'kwallet6' | 'unknown'`. When no Secret Service / KWallet is detected (e.g., minimal tiling WMs, headless sessions, or missing `gnome-keyring`), `basic_text` uses a hardcoded plaintext password, offering **no meaningful confidentiality**.
- **Orbit's Current State:** `CredentialVault.checkAvailability()` already detects `backend === 'basic_text'` and **fails closed** (`LinuxWeakBackendRejectedError`).
- **Remaining Risks & Recommendations:**
  1. **Policy:** **Keep strict fail-closed enforcement** (never enable `setUsePlainTextEncryption(true)`).
  2. **UX Gap:** `ProviderManagerService.createConnection()` wraps `LinuxWeakBackendRejectedError` in a generic `CREDENTIAL_STORAGE_FAILURE` string. Expose a dedicated error code and clear UI guidance explaining how to start/install GNOME Keyring (`libsecret`) or KWallet, and informing the user that local Ollama requires no API key.
  3. **Locked Keyring / Startup:** Add non-destructive detection on `retrieve()` / startup so locked keyrings prompt a clear "Unlock OS Keyring & Retry" state rather than silently looking like corrupted credentials.
  4. **Fallback Gap:** `PrivacyService.getStorageInfo()` should never fall back to static platform guesses when `CredentialVault` is present, and `ProviderConnectionCard` / `PrivacyTransparencySection` should show the exact Linux backend (`gnome_libsecret`, `kwallet6`, or blocked `basic_text`).

---

## 8. OCR & Ollama Portability Audit

### 8.1 Document Extraction & OCR (`eng` + `ben`)
- **Pure-JS Parsers:** `unpdf`, `read-excel-file`, `parse5`, `@xmldom/xmldom`, `yaml`, `smol-toml`, `postal-mime` are portable across Windows, macOS, and Linux.
- **OCR Assets (`resources/tessdata/`):** `eng.traineddata` (`4,113,088` B) and `ben.traineddata` (`855,841` B) + `configs/` (`tessdata_fast`, Apache-2.0) are **platform-independent** and preserve exact English + Bengali accuracy.
- **Tesseract Binaries (`resources/bin/tesseract/`):** Currently Windows-only (`tesseract.exe` + 56 `.dll`s, `93.11` MB, version `5.5.3`).
  - **macOS `arm64` Plan:** Bundle relocatable `arm64` `tesseract` + `.dylib`s under `resources/bin/darwin-arm64/tesseract/`, strip `/opt/homebrew/` load paths via `install_name_tool` (`@loader_path` / `@executable_path`), verify with `otool -L`, and sign inside-out.
  - **Linux `x64` Plan:** Bundle portable `x64` `tesseract` (built against baseline glibc / RPATH `$ORIGIN`) under `resources/bin/linux-x64/tesseract/` with optional verified `/usr/bin/tesseract` fallback on `.deb` systems, plus `fs.accessSync(..., fs.constants.X_OK)` check in `NativeTesseractEngine`.
  - **POSIX Child Cleanup:** Set `detached: true` on POSIX `spawn()` in `NativeTesseractEngine` so `terminateProcessTree()` (`process.kill(-pid, 'SIGKILL')`) cleans the child process group deterministically.
  - **Temp Isolation:** Ensure `OcrTempStorageManager` creates temp directories with `0o700` permissions on shared POSIX `/tmp`.

### 8.2 Local Ollama Portability
- **Already Portable:** `OllamaAdapter` (loopback HTTP `127.0.0.1:11434`), `endpoint-security.ts` SSRF guards, `OllamaModelManagerService`, and shutdown non-interference (`will-quit` never kills external Ollama).
- **Windows-Coupled Gaps in `platform-runtime.ts`, `ollama-runtime-service.ts`, `hardware-detection-service.ts`, and `OllamaSettingsSection.tsx`:**
  - `detectRuntime()` hardcodes `platformSupported = platform === 'win32'`.
  - `launchInstallation()` rejects non-Windows; `isProcessRunning()` returns `false` on non-Windows.
  - `openDownloadPage()` hardcodes `https://ollama.com/download/windows` instead of `/download/mac` and `/download/linux`.
  - `readGpuInfoFn` probes Windows Registry + `nvidia-smi.exe` only; Apple Silicon Unified Memory (Metal) and Linux `/usr/bin/nvidia-smi` / `systemd` `OLLAMA_MODELS` are not yet probed.
  - Linux `systemd` service (`ollama.service`) runs under an `ollama` system user; Orbit should detect running/installed service cleanly without ever attempting privilege escalation (`sudo`).

---

## 9. Build & Distribution Infrastructure Requirements

- **Windows Dev Host Limitation:** Cannot natively build, sign, notarize, or runtime-test macOS `arm64` `.dmg`, and cannot run native Linux GUI/Keyring/AppArmor tests (WSL2/Docker can run Linux unit tests and early `.deb` build checks only).
- **Required CI Infrastructure:**
  - **GitHub Actions `macos-15` (Apple Silicon M1, arm64):** Native `npm ci`, `electron-vite build`, Tesseract dylib relocation & signing, `electron-builder --mac --arm64`, `notarytool` + `stapler`, SHA-256 generation.
  - **GitHub Actions `ubuntu-24.04` (x64):** Native `npm ci`, `electron-vite build`, `electron-builder --linux deb --x64` (plus optional `AppImage`), SHA-256 generation.
  - **Caching:** Cache `~/.npm`, `~/.cache/electron`, and `~/.cache/electron-builder` keyed on `package-lock.json` and Electron version.
- **Required Physical / VM Test Infrastructure:**
  - **Real Apple Silicon Mac:** Mandatory for Gatekeeper (`spctl`), Keychain update continuity, Metal/Ollama, and interactive DMG testing.
  - **Linux x64 Desktop VM(s):** Ubuntu 24.04 LTS (GNOME Keyring + AppArmor sandbox) and KDE Plasma (KWallet6) for clean-machine `.deb` and keyring fail-closed testing.

---

## 10. Proposed Phase 18 Roadmap, Complexity & External Blockers

| Step | Title | Scope | Complexity | Dependencies | External Blockers / Cost |
|---|---|---|---|---|---|
| **18.2** | OS Abstraction, Lifecycle & Packaging Config Foundation | MVP | **4 / 10** | 18.1 | None (`$0`) |
| **18.3** | Cross-Platform Credential Security & Keyring Hardening | MVP | **5 / 10** | 18.2 | Linux VM + macOS for runtime check (`$0`) |
| **18.4** | OCR & Document Extraction Portability (`darwin-arm64`, `linux-x64`) | MVP | **7 / 10** | 18.2 | `macos-15` + `ubuntu-24.04` runners (`$0`) |
| **18.5** | Local Ollama Runtime & Hardware Probe Parity | MVP | **6 / 10** | 18.2 | Apple Silicon Mac + Linux Ollama testbed (`$0`) |
| **18.6** | CI Build Pipeline & Unsigned Target Packaging (`.dmg`, `.deb`) | MVP | **7 / 10** | 18.2–18.5 | GitHub Actions (`$0` public / minute multiplier private) |
| **18.7** | macOS Signing, Notarization & Keychain Continuity | MVP *(Public macOS)* | **8 / 10** | 18.6 | **Apple Developer Program ($99/yr)** + Apple Silicon Mac |
| **18.8** | Clean-Machine Installation, Upgrade & Runtime QA | MVP | **6 / 10** | 18.6–18.7 | Physical Apple Silicon Mac + Ubuntu/KDE VMs |
| **18.9** | Cross-Platform QA, Docs & Release Readiness Gate | MVP | **4 / 10** | 18.8 | None (`$0`) |

- **Overall Phase 18 Complexity:** **6.5 / 10**
- **Primary External Blockers & Expenses:**
  1. **Apple Developer Program membership ($99 USD/year)** for Developer ID Application certificate & notarization (mandatory for public macOS Gatekeeper approval and Keychain update continuity).
  2. **Physical Apple Silicon Mac access** for clean-machine macOS QA.

---

## 11. Final Planning Recommendations

1. **Approve Target Matrix:** Lock Phase 18 to **`darwin-arm64` (`.dmg`)** and **`linux-x64` (`.deb` primary; `AppImage` optional/secondary only if Ubuntu 24.04 userns trade-off is accepted)**; explicitly defer `linux-arm64`, `.rpm`, `Flatpak`, and `Snap`.
2. **Enforce Fail-Closed Linux Credentials:** Keep `basic_text` strictly rejected, remove the unused sync `isEncryptionAvailable()` wrapper ahead of Electron 46, and add actionable Linux keyring + local-Ollama fallback guidance in the UI.
3. **Prioritize Tesseract & `electron-builder.yml` Prebuild Fixes Early:** Refactor `electron-builder.yml` prebuild exclusions and platform-partitioned `resources/bin/<platform>-<arch>/` before attempting CI packaging so macOS notarization and Linux `.deb` builds succeed cleanly on first assembly.
4. **Separate Windows `1.0.0` Evidence:** Keep all Phase 17 Windows `1.0.0` artifacts, checksums, and evidence untouched while organizing Phase 18 under [`docs/packaging/cross-platform/`](../cross-platform/).

---

## 12. Authoritative Sources Cited (Checked `2026-12-24`)

- Electron `safeStorage` API (`isAsyncEncryptionAvailable`, `getSelectedStorageBackend`, Electron 46 sync removal): https://www.electronjs.org/docs/latest/api/safe-storage
- Electron Code Signing & Notarization: https://www.electronjs.org/docs/latest/tutorial/code-signing
- Electron Security Guidelines: https://www.electronjs.org/docs/latest/tutorial/security
- Electron Native Node Modules: https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules
- `electron-builder` macOS & Code Signing: https://www.electron.build/mac.html and https://www.electron.build/code-signing-mac.html
- `electron-builder` Linux & AppImage (including `deb.appArmorProfile`): https://www.electron.build/linux.html and https://www.electron.build/appimage.html
- Apple Developer Program & Notarization (`notarytool`, `stapler`): https://developer.apple.com/programs/ and https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
- `better-sqlite3` (N-API & prebuilds): https://github.com/WiseLibs/better-sqlite3
- `@napi-rs/canvas` (prebuilt platform packages): https://canvas.napi.rs/ and https://github.com/Brooooooklyn/canvas
- Tesseract OCR & `tessdata_fast`: https://github.com/tesseract-ocr/tesseract and https://github.com/tesseract-ocr/tessdata_fast
- Ollama Downloads & Linux `systemd` Guide: https://ollama.com/download and https://github.com/ollama/ollama/blob/main/docs/linux.md
- GitHub-Hosted Standard Runners (`macos-15`, `ubuntu-24.04`, `ubuntu-24.04-arm`): https://docs.github.com/en/actions/using-github-hosted-runners/using-github-hosted-runners/about-github-hosted-runners
