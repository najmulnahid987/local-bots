# Orbit — Step 18.2: OS Abstraction, Lifecycle & Packaging Configuration Foundation Report

**Date:** `2026-12-24`  
**Phase / Step:** Phase 18, Step 18.2 (Foundation Only — No native macOS/Linux builds, no signing, no Step 18.3+ implementation)  
**Host Verification Environment:** Windows `x64` (`win32-x64`, Node `v24.21.0`, npm `11.19.0`)

---

## 1. Baseline & Initial Git State

- **Repository:** `najmulnahid987/local-bots` (`origin`: `https://github.com/najmulnahid987/local-bots.git`)
- **Branch / `HEAD`:** `main` at `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (matched `origin/main` cleanly at start)
- **Package Version:** `1.0.0` (`package.json`, `package-lock.json` unmodified)
- **Initial Untracked Files (Step 18.1 Planning Artifacts Preserved):**
  - `docs/packaging/cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md`
  - `docs/packaging/release-evidence/STEP_18_1_CROSS_PLATFORM_READINESS_AUDIT_REPORT.md`

---

## 2. Platform Abstractions Added or Modified

Created [`src/main/platform.ts`](../../../src/main/platform.ts) as the centralized Main-process platform abstraction built directly on Node.js (`node:path`, `node:fs`) and Electron runtime values:

- **`resolvePlatformTarget(platform, arch)` & `getPlatformCapabilities(platform, arch)`:**
  - Maps supported targets (`win32-x64`, `darwin-arm64`, `linux-x64`, returning `'unsupported'` for excluded architectures).
  - Centralizes OS behavior flags: `isCaseInsensitiveFilesystem` (`win32` and `darwin`), `supportsAppUserModelId` (`win32` only), `quitOnWindowAllClosed` (`!darwin`), `recreateWindowOnActivate` (`darwin`), `usesPosixPermissions` (`!win32`), `executableSuffix` (`'.exe'` vs `''`), and `credentialBackendLabel`.
- **`formatExecutableName(baseName, platform)`:** Normalizes `.exe` vs bare POSIX binary names deterministically.
- **`resolveResourcesBasePath()` & `resolveResourcePath()`:** Centralizes `process.resourcesPath` / `ORBIT_RESOURCES_PATH` lookup without `process.cwd()` coupling.
- **`resolveAppStoragePaths(userDataPath, tempBaseDir)`:** Centralizes `<userData>/database/app.sqlite`, `-wal`, `documents`, `credentials`, `temp`, and `discovered-models-cache.json`.
- **`isPathContainedInDirectory(parentDir, targetPath, options)`:** Performs `path.relative`-based containment checks with OS-accurate case-sensitivity and sibling-prefix protection.
- **`ensureSecureDirectorySync(dirPath, platform)`:** Applies `0o700` directory permissions on POSIX systems.

---

## 3. Filesystem & Process Compatibility Changes

- **[`src/main/user-data-path.ts`](../../../src/main/user-data-path.ts):** Updated `configureLegacyCompatibleUserDataPath` to create `<appData>/local-first-ai-workspace` via `ensureSecureDirectorySync` (preserving owner-only POSIX `0o700` mode when creating the directory on macOS/Linux) and documented macOS/Linux `appData` roots.
- **[`src/main/security.ts`](../../../src/main/security.ts):** Updated `isTrustedRendererUrl` (`TrustedUrlOptions.platform`) so production `file://` pathname validation is case-insensitive on Windows/macOS and **case-sensitive on Linux**.
- **[`src/main/security/workspace-path-guard.ts`](../../../src/main/security/workspace-path-guard.ts):** Updated `WorkspacePathGuard.assertContainsPath` to apply case-insensitive containment checks via `getPlatformCapabilities().isCaseInsensitiveFilesystem` (covering both Windows NTFS and default macOS APFS).
- **[`src/main/services/privacy-service.ts`](../../../src/main/services/privacy-service.ts):** Replaced prefix-only `resolved.startsWith(resolvedRoot)` with `isPathContainedInDirectory(..., { allowEqual: true, platform })` to block sibling-prefix bypasses, and reused `resolveAppStoragePaths`.
- **[`src/main/database/connection.ts`](../../../src/main/database/connection.ts):** Updated `DatabaseManager.backup()` `isSameFile` comparison to use `getPlatformCapabilities().isCaseInsensitiveFilesystem` (covering macOS APFS alongside Windows).
- **Untouched Deeper Subsystems (Deferred as Scoped):** Document OCR/Tesseract (`src/main/documents/extraction/ocr/`) and Ollama platform probes (`src/main/providers/ollama/`) were intentionally left unchanged for Steps 18.4 and 18.5.

---

## 4. macOS Application Lifecycle Implementation

- Created [`src/main/app-lifecycle.ts`](../../../src/main/app-lifecycle.ts) and wired it into [`src/main/index.ts`](../../../src/main/index.ts):
  - **`handleWindowAllClosed(app)`:** Preserves Windows and Linux quit-on-last-window-close behavior while keeping the Orbit Main process alive on `darwin`.
  - **`handleAppActivate(...)`:** On macOS `activate` (Dock icon click), restores/shows/focuses an existing live `BrowserWindow` via `focusExistingWindow`, or recreates `mainWindow` via `createWindow()` only when `BrowserWindow.getAllWindows().length === 0`.
  - **Singleton `createWindow()` Guard:** Guards `createWindow()` against creating duplicate `BrowserWindow` instances if `mainWindow && !mainWindow.isDestroyed()`, preserving all existing `webPreferences` (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `nodeIntegrationInWorker: false`, `nodeIntegrationInSubFrames: false`), navigation/window-open restrictions, Preload, and CSP.
  - **`setAppUserModelId` Guard:** Invokes `electronApp.setAppUserModelId(ORBIT_APP_ID)` strictly when `platformCapabilities.supportsAppUserModelId` is true (`win32`).

---

## 5. Packaging Configuration Changes

- **[`electron-builder.yml`](../../../electron-builder.yml):**
  - **Platform-Scoped `files` Allowlists (`win.files`, `mac.files`, `linux.files`):** Removed top-level `files` + global `better-sqlite3` exclusions and moved the strict allowlist (`out/**/*`, `resources/icon.png`, `package.json`) + target-specific exclusions into `win.files`, `mac.files`, and `linux.files` so `app-builder-lib`'s `getMainFileMatchers` preserves the exact 1-matcher strict allowlist (verified by `app-builder-lib` `Packager.validateConfig()` and `getMainFileMatchers`).
  - **Shared vs. Windows-Only `extraResources`:** Kept `resources/tessdata` and `resources/licenses` at top-level `extraResources`, and moved `{ from: resources/bin, to: bin }` to `win.extraResources` so Windows `tesseract.exe` + 56 `.dll`s are **never** copied into macOS or Linux bundles while Windows output remains identical.
  - **macOS (`mac` & `dmg`):** Configured `arm64`-only `dmg` (`Orbit-${version}-mac-${arch}.${ext}`), `hardenedRuntime: true`, `gatekeeperAssess: false`, `icon: build/icon.icns`, `entitlements` / `entitlementsInherit: build/entitlements.mac.plist`, `notarize: false`, and removed unused `NSCameraUsageDescription` / `NSMicrophoneUsageDescription` entries from `extendInfo`.
  - **Linux (`linux`, `deb`, `appImage`):** Configured `x64` `.deb` (`packageName: orbit`, `Orbit-${version}-linux-${arch}.${ext}`), removed `snap` and placeholder `maintainer: electronjs.org` (now `Orbit Desktop <orbit@users.noreply.github.com>`), retained `appImage` artifact naming for optional future use, and kept `.rpm` and `Flatpak` excluded.
- **[`build/entitlements.mac.plist`](../../../build/entitlements.mac.plist):** Removed unnecessary `com.apple.security.cs.allow-dyld-environment-variables`, retaining `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory`.
- **[`package.json`](../../../package.json):** Updated only `build:mac` (`npm run build && electron-builder --mac --arm64`) and `build:linux` (`npm run build && electron-builder --linux deb --x64`). Version (`1.0.0`), dependencies, `postinstall`, and `build:win` remain untouched.

---

## 6. Native Dependency Inclusion / Exclusion Decisions

- **`better-sqlite3@13.0.3` (N-API, `npmRebuild: false` preserved):**
  - `win.files`: Keeps `prebuilds/win32-x64.node`; excludes `darwin-*`, `linux*`, `win32-arm64*`.
  - `mac.files`: Keeps `prebuilds/darwin-arm64.node`; excludes `win32-*`, `linux*`, `darwin-x64*`.
  - `linux.files`: Keeps `prebuilds/linux-x64.node`; excludes `win32-*`, `darwin-*`, `linux-arm64*`, `linuxmusl-*`.
- **`@napi-rs/canvas@1.1.1` (N-API Skia):**
  - `win.files`: Keeps `@napi-rs/canvas-win32-x64-msvc`; excludes `darwin-*`, `linux-*`, `win32-arm64*`, `android-*`.
  - `mac.files`: Keeps `@napi-rs/canvas-darwin-arm64`; excludes `win32-*`, `linux-*`, `darwin-x64*`, `android-*`.
  - `linux.files`: Keeps `@napi-rs/canvas-linux-x64-gnu`; excludes `win32-*`, `darwin-*`, `linux-arm*`, `linux-riscv64*`, `linux-x64-musl*`, `android-*`.
  - *Constraint:* Actual `mac` and `linux` builds must run `npm ci` on their respective target OS/architecture so npm installs the platform-specific `@napi-rs/canvas-*` optional package.

---

## 7. Windows Compatibility Verification

- Confirmed `WinPackager` (`app-builder-lib`) resolves the exact 1-matcher strict file allowlist (`package.json`, `resources/icon.png`, `out/**/*`), retains `win32-x64.node` while dropping non-`win32-x64` prebuilds, and retains `bin/`, `tessdata/`, and `licenses/` `extraResources`.
- Confirmed `nsis` options, `appId`, `productName`, `executableName`, `build:win`, and `userData` alignment (`%APPDATA%\local-first-ai-workspace`) are unchanged.
- Verified official Windows `1.0.0` artifacts in `dist/` remain completely untouched with identical SHA-256 checksums:
  - `dist/Orbit-1.0.0-win-x64-setup.exe`: `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist/win-unpacked/Orbit.exe`: `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist/win-unpacked/resources/app.asar`: `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`

---

## 8. Tests Executed & Verification Results

### 8.1 Windows-Host Executed Checks (After Final Edit)

| Check | Scope | Result |
|---|---|---|
| **Focused Vitest Suite** (`npx vitest run ...` across `12` files) | `platform.test.ts` (7), `app-lifecycle.test.ts` (5), `user-data-path.test.ts` (7), `single-instance.test.ts` (6), `security.test.ts` (20), `packaging-config.test.ts` (5), `privacy-service.test.ts` (5), `workspace-path-guard.test.ts` (25), `connection.test.ts` (10), `backup.test.ts` (10), `phase-7-e2e-rag-security.test.ts` (21), `phase-8-e2e-agent-security.test.ts` (43) | **PASS** — `12/12` files, `164/164` tests (`20.09s`) |
| **TypeScript Typecheck** (`npm run typecheck`) | `tsconfig.node.json` & `tsconfig.web.json` | **PASS** — `exit 0` |
| **Repo ESLint** (`npm run lint`) | Entire repository | **PASS** — `0` errors (`220` pre-existing warnings; `0` warnings across all 14 Step 18.2 source/test files via `npx eslint`) |

### 8.2 Platform Behavior Requiring Native macOS or Linux Testing (Not Verified on Windows Host)

- Real macOS `arm64` Dock `activate` window recreation, `window-all-closed` survival, APFS runtime `realpathSync` / Keychain ACL behavior, and actual `.dmg` packaging/launching.
- Real Linux `x64` `.deb` installation, Chromium sandbox / Ubuntu 24.04 AppArmor behavior, XDG Desktop / GTK file dialogs, and GNOME Keyring / KWallet runtime verification.

---

## 9. Deferred Work & Identified Blockers

- **Step 18.3:** `safeStorage` unused sync method cleanup, Linux `basic_text` UI/error guidance, Keychain/keyring locked-state handling.
- **Step 18.4:** Bundled macOS `arm64` (`install_name_tool` relocated) & Linux `x64` Tesseract binaries and POSIX `detached: true` OCR process-group cleanup.
- **Step 18.5:** Cross-platform Ollama detection/launch, Apple Silicon Metal / Linux NVIDIA hardware detection, and non-Windows UI strings.
- **Step 18.6:** GitHub Actions `macos-15` / `ubuntu-24.04` CI workflows, Ubuntu 24.04 `.deb` AppArmor profile (`build/apparmor-profile`), and unsigned target builds.
- **Step 18.7:** Apple Developer Program (`$99/yr`) signing, notarization, and Keychain continuity across updates.
- **Steps 18.8–18.9:** Clean-machine macOS & Linux QA and release documentation.

---

## 10. Final Git State & Step 18.1 Preservation

- **Branch / `HEAD`:** `main` at `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`0` commits created, `0` staged changes, `0` pushes/tags).
- **Modified Tracked Files (Limited to Step 18.2 Scope):**
  - `build/entitlements.mac.plist`
  - `electron-builder.yml`
  - `package.json`
  - `src/main/database/connection.ts`
  - `src/main/index.ts`
  - `src/main/packaging-config.test.ts`
  - `src/main/security.ts`
  - `src/main/security.test.ts`
  - `src/main/security/workspace-path-guard.ts`
  - `src/main/services/privacy-service.ts`
  - `src/main/services/privacy-service.test.ts`
  - `src/main/user-data-path.ts`
  - `src/main/user-data-path.test.ts`
- **New Untracked Step 18.2 Files:**
  - `src/main/platform.ts`, `src/main/platform.test.ts`
  - `src/main/app-lifecycle.ts`, `src/main/app-lifecycle.test.ts`
  - `docs/packaging/release-evidence/STEP_18_2_OS_ABSTRACTION_LIFECYCLE_PACKAGING_FOUNDATION_REPORT.md`
- **Step 18.1 Documents Intact:** Verified both `docs/packaging/cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md` and `docs/packaging/release-evidence/STEP_18_1_CROSS_PLATFORM_READINESS_AUDIT_REPORT.md` remain untracked and unmodified.

---

## 11. Privacy & Secret Scan Results

- Scanned this report and all modified Step 18.2 files for API keys, bearer tokens, private keys, host usernames, and local filesystem paths: **0 secrets or host identifiers detected**.
