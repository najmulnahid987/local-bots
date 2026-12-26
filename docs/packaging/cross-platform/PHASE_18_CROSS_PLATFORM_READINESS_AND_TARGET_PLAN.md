# Orbit — Phase 18: Cross-Platform Readiness & Target Plan (macOS Apple Silicon & Linux)

**Status:** Planning Complete — Step 18.1 (Audit & Planning Only; Implementation Not Started)  
**Baseline Commit:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`main`, `origin/main`, Orbit `1.0.0`)  
**Scope:** Bring Orbit's existing Electron desktop application to **macOS Apple Silicon (`darwin-arm64`)** and **Linux (`linux-x64`)** while preserving the Windows `1.0.0` baseline and all local-first, zero-cloud-dependency, and Knowledge Base isolation invariants.  
**Date Checked (External Documentation):** `2026-12-24`

---

## 1. Strategic Decisions & Target Scope

> [!IMPORTANT]
> **Facts vs. Recommendations:** Repository baseline, installed package versions, and current code paths documented here are **confirmed facts** inspected directly from the repository. Target selections, security policy choices, and Phase 18 step estimates are **engineering recommendations** awaiting human review before Step 18.2 begins.

### 1.1 Approved Platform Targets

| Platform | Target Architecture | Initial Distribution Format(s) | Deferred / Excluded |
|---|---|---|---|
| **macOS** | **`arm64` (Apple Silicon only)** | Signed & notarized **`.dmg`** containing `Orbit.app` | Intel `x64` (`darwin-x64`), Universal (`universal`) binary, Mac App Store (`.pkg`/MAS) |
| **Linux** | **`x64` (`x86_64`, `glibc`)** | **Primary:** **`.deb`** (`x64`) <br> **Secondary (Optional in Phase 18):** **`AppImage`** (`x64`, contingent on Ubuntu 24.04+ sandbox UX) | `linux-arm64`, `musl` (Alpine), `.rpm`, `Flatpak`, `Snap` |
| **Windows** *(Preserved)* | `x64` (`win32-x64`) | NSIS (`Orbit-1.0.0-win-x64-setup.exe`) — **untouched by Phase 18** | N/A |

### 1.2 Inviolable Architectural & Privacy Preservation Rules

Phase 18 must preserve all existing Orbit guarantees:
- Electron desktop architecture (`Main` / `Preload` / `Renderer` separation, `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP, typed IPC).
- Local SQLite database (`<userData>/database/app.sqlite`, WAL mode, `PRAGMA foreign_keys = ON`, schema `v20+`).
- Local document storage (`<userData>/documents/<kb_id>/originals/`) and strict Knowledge Base query firewall.
- Local Ollama integration with **no forced cloud fallback** and **no automatic model downloads**.
- Direct BYOK cloud provider connections with OS-backed credential encryption (`safeStorage` async APIs).
- Full parity across all 23 canonical document formats (27 extensions), including English (`eng`) and Bengali (`ben`) PDF OCR, and Knowledge Base ZIP backup/restore.

---

## 2. Platform Target Deep Dive

### 2.1 macOS — Apple Silicon (`darwin-arm64`)

1. **Packaging & Bundle Structure:**
   - Produce `Orbit-${version}-mac-arm64.dmg` containing `Orbit.app` (`Contents/MacOS/Orbit`, `Contents/Frameworks/`, `Contents/Resources/app.asar`, `Contents/Resources/app.asar.unpacked/`, `Contents/Resources/bin/`, `Contents/Resources/tessdata/`, `Contents/Resources/licenses/`).
   - Explicitly set `mac.target: [{ target: 'dmg', arch: ['arm64'] }]` in `electron-builder.yml` so Intel and Universal builds are never generated.
   - `userData` continues to resolve via [`src/main/user-data-path.ts`](../../../src/main/user-data-path.ts) to `~/Library/Application Support/local-first-ai-workspace` (preserving existing user data across upgrades).
2. **Code Signing, Entitlements & Notarization:**
   - **Hardened Runtime (`hardenedRuntime: true`):** Required for Apple notarization and Apple Silicon execution.
   - **Entitlements ([`build/entitlements.mac.plist`](../../../build/entitlements.mac.plist)):** Keep `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory` (required by Electron V8/Wasm). **Remove** `com.apple.security.cs.allow-dyld-environment-variables` (unnecessary attack surface).
   - **`Info.plist` (`mac.extendInfo`):** **Remove** `NSCameraUsageDescription` and `NSMicrophoneUsageDescription` template entries because [`src/main/index.ts`](../../../src/main/index.ts) explicitly denies all browser permission requests; keep only relevant folder descriptions if needed.
   - **Inside-Out Signing:** All unpacked `.node` binaries (`better-sqlite3`, `@napi-rs/canvas`), the bundled `arm64` `tesseract` CLI executable, and any bundled `.dylib` dependencies must have relocated `@executable_path` / `@loader_path` / `@rpath` install names (`install_name_tool`, zero `/opt/homebrew/...` references) and be signed with `--options runtime --timestamp` using a **Developer ID Application** certificate before sealing `Orbit.app`.
   - **Notarization:** Submit via Apple `xcrun notarytool` (`notarize: true` in `electron-builder` or explicit CI step using App Store Connect API key / `APPLE_ID` + app-specific password) and staple (`xcrun stapler staple`) to both `Orbit.app` and the `.dmg`.
3. **Keychain Continuity Across Updates:**
   - macOS Keychain binds `safeStorage` item ACLs to the app's **Code Signing Team ID + Bundle ID (`com.orbit.app`)**.
   - **Ad-hoc (`-`) or unsigned builds** fall back to the binary `cdhash`, causing macOS to prompt or deny Keychain decryption on every build/update. Therefore, **Developer ID signing is mandatory for production macOS releases** to keep BYOK credentials readable across manual DMG drag-and-drop updates.
4. **Native Module Compatibility:**
   - `better-sqlite3@13.0.3` already ships `prebuilds/darwin-arm64.node` (N-API).
   - `@napi-rs/canvas@1.1.1` publishes `@napi-rs/canvas-darwin-arm64` (`skia.darwin-arm64.node`, static Skia with no Homebrew Cairo/Pango needed).
   - Current `electron-builder.yml` **blocks** `darwin-*` prebuilds in `files` — this must be refactored to per-platform filtering.

### 2.2 Linux — Architecture & Distribution Format Evaluation

#### A. Architecture Candidates

| Criterion | `x64` (`x86_64`, glibc) | `arm64` (`aarch64`, glibc) |
|---|---|---|
| **Desktop Linux User Coverage** | Dominant (~95%+ of desktop Linux PCs & laptops) | Niche (Asahi Linux, ARM SBCs, ARM laptops) |
| **Local Ollama & GPU Ecosystem** | Full support (CPU, NVIDIA CUDA, AMD ROCm, Vulkan) | Limited desktop GPU drivers; mostly CPU-only |
| **Native Dependency Prebuilds** | `better-sqlite3` (`linux-x64.node`), `@napi-rs/canvas-linux-x64-gnu` | `better-sqlite3` (`linux-arm64.node`), `@napi-rs/canvas-linux-arm64-gnu` |
| **GitHub Actions Runner** | Standard `ubuntu-24.04` (4 vCPU, 16 GB RAM) | Standard `ubuntu-24.04-arm` (4 vCPU, 16 GB RAM) |
| **Clean-Machine QA Burden** | Low (standard x64 VMs / physical PCs) | High (requires dedicated ARM64 Linux desktop testbed) |
| **Verdict** | **SELECTED FOR PHASE 18** | **DEFERRED** (evaluate post-18.x) |

#### B. Distribution Format Candidates

| Criterion | `.deb` (`x64`) | `AppImage` (`x64`) | `.rpm` (`x64`) | `Flatpak` | `Snap` |
|---|---|---|---|---|---|
| **Distribution Coverage** | Debian, Ubuntu, Mint, Pop!_OS, Zorin | Most glibc distros (requires `libfuse2` on Ubuntu 22.04+) | Fedora, RHEL, openSUSE | Distro-agnostic via Flathub/Flatpak | Ubuntu-first; requires `snapd` |
| **Install & Desktop Integration** | Native (`apt`/`dpkg`), `.desktop` menu & icon | Portable executable; manual integration unless AppImageLauncher | Native (`dnf`/`rpm`), `.desktop` menu & icon | Flatpak CLI / GNOME Software | Snap Store / CLI |
| **Chromium Sandbox (`Ubuntu 24.04+` userns)** | **Clean:** Sets root `4755` on `chrome-sandbox` & installs **AppArmor profile** (`deb.appArmorProfile`) | **Friction:** FUSE mounts ignore SUID `chrome-sandbox`; **crashes on Ubuntu 24.04** unless user adds AppArmor rule or passes `--no-sandbox` | Clean (Fedora allows unprivileged userns; SUID works) | Needs `zypak` / Flatpak sandbox adaptation | Strict AppArmor confinement; custom plugs |
| **Native Dependencies & Tesseract** | Can bundle portable Tesseract or declare distro `tesseract-ocr` + `tesseract-ocr-ben` | Must bundle self-contained `tesseract` + shared `.so` libs | Can bundle or declare distro RPM deps | Requires building Tesseract inside Flatpak runtime | Must stage Tesseract inside Snap craft |
| **Keyring / `safeStorage` Compatibility** | **Direct host D-Bus** (`gnome_libsecret` / `kwallet*`) | **Direct host D-Bus** (`gnome_libsecret` / `kwallet*`) | Direct host D-Bus | Requires `org.freedesktop.portal.Secret` / keyring D-Bus socket | Requires `password-manager-service` plug (manual connect on some setups) |
| **Workspace File Access & Ollama** | Full user-selected directory access & loopback Ollama detection | Full user-selected directory access & loopback Ollama detection | Full access | **Degraded:** Bubblewrap sandbox hides host paths/binaries (`ollama` CLI, `/usr/bin`) unless portals/overrides added | **Degraded:** Strict confinement complicates arbitrary host paths & `systemctl` / `ollama` binary probing |
| **Update Mechanism** | Manual `.deb` reinstall (`userData` preserved in `~/.config`) | Manual file swap (`userData` preserved) | Manual `.rpm` reinstall | OSTree / Flathub | Snap Store daemon |
| **Maintenance & QA Complexity** | **Low** | **Medium** (Ubuntu 24.04 AppArmor + libfuse2 + bundling `.so`s) | Low-Medium | **High** (Flatpak manifest + Zypak + portal testing) | **High** (Snapcraft + plugs + Store review) |

#### C. Recommended Initial Linux Scope

1. **Mandatory Primary Format: `.deb` (`x64`)** — Smallest, highest-reliability Linux target. Solves Ubuntu 24.04+ unprivileged userns restrictions natively via `electron-builder` AppArmor profile + `chrome-sandbox`, integrates cleanly into Debian/Ubuntu desktops, preserves full `safeStorage` D-Bus access (`gnome_libsecret` / `kwallet*`), and keeps host Ollama + user-approved workspace folder access intact.
2. **Optional Secondary Format (Same Phase 18 or Immediate Follow-up): `AppImage` (`x64`)** — Include only if non-Debian distro users need a portable binary in 18.x, and **do not** silently pass `--no-sandbox` as a global default. Document the Ubuntu 24.04 AppArmor profile / `--no-sandbox` trade-off explicitly if `AppImage` is shipped.
3. **Explicitly Deferred:** `.rpm`, `Flatpak`, `Snap`, and `linux-arm64`.
4. **Update `electron-builder.yml`:** Replace the template `linux.target: [AppImage, snap, deb]` and placeholder `maintainer: electronjs.org` with the scoped target(s) and valid Orbit maintainer metadata.

---

## 3. Critical Engineering & Security Findings Summary

*(Full per-file evidence is recorded in [`STEP_18_1_CROSS_PLATFORM_READINESS_AUDIT_REPORT.md`](../release-evidence/STEP_18_1_CROSS_PLATFORM_READINESS_AUDIT_REPORT.md).)*

### 3.1 Security & `safeStorage` Policy

1. **Async API Readiness (Confirmed):** [`CredentialVault`](../../../src/main/security/credential-vault/credential-vault.ts) and [`DefaultSafeStorageAdapter`](../../../src/main/security/credential-vault/adapter.ts) **already** use `isAsyncEncryptionAvailable()`, `encryptStringAsync()`, and `decryptStringAsync()` (including `shouldReEncrypt` key rotation). However, `DefaultSafeStorageAdapter` still exposes an unused synchronous `isEncryptionAvailable()` method; since Electron's synchronous `safeStorage` methods are deprecated and scheduled for removal in **Electron 46**, remove the unused sync method in Phase 18.
2. **Linux `basic_text` Policy — Strict Fail-Closed (Recommended):**
   - `CredentialVault.checkAvailability()` already rejects `backend === 'basic_text'` (`LinuxWeakBackendRejectedError`).
   - **Policy Recommendation:** **Maintain strict fail-closed enforcement** (do **not** call `safeStorage.setUsePlainTextEncryption(true)` or allow weak-storage bypasses for BYOK keys).
   - **Required UX Improvement:** Surface a clear, non-generic diagnostic message in Settings (`ProviderConnectionsSection` / `AddProviderConnectionDialog`) and `PrivacyService` when Linux lacks a Secret Service (`gnome-keyring` / `kwallet`), guiding users to install/unlock their desktop keyring while reminding them that **local Ollama AI works without any API key or keyring**.
3. **macOS Keychain & Startup Verification:**
   - Ensure `PrivacyService.getStorageInfo()` queries live `CredentialVault` status rather than falling back to hardcoded platform assumptions, and add clear recovery UX if macOS Keychain denies access or returns `DecryptionFailureError`.

### 3.2 Portability Gaps Identified in Current Source Code

| Area | Current State / Gap | Required Phase 18 Change |
|---|---|---|
| **macOS Window Lifecycle** | [`src/main/index.ts`](../../../src/main/index.ts) handles `window-all-closed` (`darwin` stays open), but **lacks an `app.on('activate', ...)` handler** to recreate `mainWindow` when Dock icon is clicked. | Add `app.on('activate', ...)` creating `mainWindow` if `BrowserWindow.getAllWindows().length === 0`. |
| **`electron-builder.yml` Prebuilds** | Global `!**/node_modules/better-sqlite3/prebuilds/darwin-*` and `!**/linux*` strip macOS/Linux binaries! | Scope exclusions per target OS/arch (or use `beforePack` / target-specific `files`) so each platform keeps only its own `.node` prebuild. |
| **Bundled Tesseract (`resources/bin/`)** | Contains **only** `win32-x64` `tesseract.exe` + 56 `.dll`s (~93.1 MB). Unconditional `extraResources` would copy Windows `.exe`/`.dll` into macOS & Linux builds! | Split `resources/bin/` by platform/arch (`win32-x64`, `darwin-arm64`, `linux-x64`), update `NativeTesseractEngine` fallback & `X_OK` executable check, and configure platform-specific `extraResources`. |
| **POSIX OCR Process Termination** | `process-tree-terminator.ts` calls `process.kill(-pid, 'SIGKILL')`, which requires child to be process-group leader (`detached: true` on POSIX). | Set `detached: process.platform !== 'win32'` when spawning Tesseract on POSIX (and keep timeout/abort cleanup). |
| **Ollama Runtime Probe** | `DefaultOllamaPlatformProbe` marks macOS/Linux `launchable: false`, `isProcessRunning` returns `false`, GPU probing is Windows-only, and download URL hardcodes `/download/windows`. | Implement `darwin-arm64` (`/Applications/Ollama.app` + Metal unified memory) and `linux-x64` (`ollama` CLI / `systemd` + `nvidia-smi` / CPU-RAM) probes, plus platform download URLs and neutral UI strings. |
| **Renderer URL & Path Checks** | `security.ts` lowercases `file://` URL pathnames on all OSes; `privacy-service.ts` uses `startsWith` without `+ path.sep`; `WorkspacePathGuard` checks case-insensitivity only on `win32`. | Harden path prefix checks with `path.sep` boundary and platform-appropriate case sensitivity (note APFS case-insensitivity on macOS vs case-sensitive Linux). |

---

## 4. OCR & Local AI Portability Strategy

### 4.1 OCR (`tesseract` + `eng` + `ben`)

- **Language Models (`resources/tessdata/`):** `eng.traineddata` (4.1 MB) and `ben.traineddata` (0.86 MB) from `tessdata_fast` (`Apache-2.0`) are **100% architecture-independent** and can be shared unchanged across Windows, macOS, and Linux.
- **PDF Rasterization:** `unpdf` + `@napi-rs/canvas` use bundled Skia (`skia.<target>.node`) with no external Cairo/Pango runtime dependencies.
- **macOS `arm64` Tesseract Delivery:** Bundle a relocatable `arm64` `tesseract` binary + its transitive `.dylib`s (`libtesseract`, `libleptonica`, image codecs, `icu`, etc.) in `Contents/Resources/bin/tesseract/` (or `Contents/Frameworks/`), rewrite all `/opt/homebrew/...` paths with `install_name_tool` to `@loader_path` / `@executable_path`, verify zero host paths with `otool -L`, and codesign every `.dylib` + binary with Hardened Runtime before bundling.
- **Linux `x64` Tesseract Delivery:** Two viable options for `.deb`:
  1. **Option A (Recommended for `.deb` reliability & zero `.so` ABI drift):** Declare `Depends: tesseract-ocr, tesseract-ocr-eng, tesseract-ocr-ben` (or `tesseract-ocr` + Orbit's pinned `resources/tessdata/` for `eng`/`ben` integrity) AND/OR bundle a self-contained portable `tesseract` binary with RPATH `$ORIGIN` for `AppImage`/offline parity.
  2. **Recommended Hybrid:** Keep Orbit's pinned `resources/tessdata/` (`eng.traineddata`, `ben.traineddata`) on all platforms so Bengali/English OCR quality and checksums stay deterministic, and for Linux `.deb` support **bundled relocatable `tesseract` (primary, verified against target glibc) with clean fallback to verified `/usr/bin/tesseract`**.

### 4.2 Local Ollama

- **No Automatic Downloads / No Cloud Fallback:** Preserved strictly across all platforms.
- **macOS (`darwin-arm64`):** Detect `/Applications/Ollama.app` (launch via `open -a` or bundle executable with `spawn(..., { detached: true })` / `pgrep -x Ollama`) and `ollama` CLI in `/usr/local/bin` or `/opt/homebrew/bin`. Hardware detection reports Apple Silicon Unified Memory (Metal) accurately as shared memory rather than "no discrete GPU warning". Download link -> `https://ollama.com/download/mac`.
- **Linux (`linux-x64`):** Detect `http://127.0.0.1:11434` first (covers `systemd` service out of the box), detect `/usr/local/bin/ollama` / `/usr/bin/ollama` and `systemctl is-active ollama` (never invoke `sudo` to start root services; if user-owned CLI is stopped, offer `ollama serve` or guide `systemctl start ollama`), probe `/usr/bin/nvidia-smi` for NVIDIA GPUs + `OLLAMA_MODELS` env/systemd overrides, and open `https://ollama.com/download/linux`.

---

## 5. Build & Distribution Infrastructure Plan

Windows (`win32-x64`) **cannot** natively build, link, sign, notarize, or verify macOS `arm64` `.dmg` packages, nor can it run GUI/Keyring/AppArmor runtime verification for Linux.

| Capability | Windows Dev Host | Docker (Linux x64 on Windows) | GitHub Actions (`ubuntu-24.04`) | GitHub Actions (`macos-15` M1) | Real Apple Silicon Mac | Linux x64 Desktop VM / PC |
|---|---|---|---|---|---|---|
| Typecheck / Lint / Unit Tests | Yes | Yes | Yes | Yes | Yes | Yes |
| Native `npm ci` (`darwin-arm64`) | No | No | No | **Yes** | **Yes** | No |
| Native `npm ci` (`linux-x64`) | No | **Yes** | **Yes** | No | No | **Yes** |
| Build `.deb` / `AppImage` | No | Smoke only | **Yes (Authoritative)** | No | No | Yes |
| Build macOS `arm64` `.dmg` | No | No | No | **Yes (Authoritative)** | **Yes** | No |
| Sign & Notarize macOS `.dmg` | No | No | No | **Yes** *(needs Apple creds)* | **Yes** *(needs Apple creds)* | No |
| Clean-Machine GUI / Keyring / OCR / Ollama QA | No | No (headless) | No (headless) | No (headless) | **Required** | **Required** |

- **External Accounts / Hardware / Costs:**
  - **Apple Developer Program:** **$99 USD/year** (required for Developer ID Application certificate, notarization, and Keychain ACL persistence across updates).
  - **Apple Silicon Mac:** Physical M1/M2/M3/M4 Mac (or remote macOS desktop access) required for Gatekeeper/Keychain/Metal clean-machine verification.
  - **GitHub Actions:** Standard `ubuntu-24.04` and `macos-15` runners (free for public repos; private repos consume minutes at 1x Linux / 10x macOS multiplier).
  - **Linux Test Environment:** Ubuntu 24.04 LTS (`GNOME Keyring` + AppArmor) and KDE Plasma (`KWallet6`) VMs or physical machine (**$0** software cost).

---

## 6. Proposed Phase 18 Implementation Roadmap

*(Steps ordered by technical dependency. **STOP** after Step 18.1 — do not execute Step 18.2+ without explicit approval.)*

### Step 18.2 — OS Abstraction, Lifecycle & Packaging Config Foundation *(MVP Required)*
- **Objective:** Eliminate Windows-only lifecycle, path-check, and `electron-builder.yml` prebuild-exclusion blockers so the codebase compiles and packages cleanly on POSIX.
- **Files / Modules Likely to Change:**
  - [`src/main/index.ts`](../../../src/main/index.ts) (add macOS `activate` handler; guard Windows-only `setAppUserModelId`)
  - [`src/main/security.ts`](../../../src/main/security.ts) (platform-aware `isTrustedRendererUrl` pathname casing)
  - [`src/main/services/privacy-service.ts`](../../../src/main/services/privacy-service.ts) (strict `path.sep` containment boundary)
  - [`src/main/security/workspace-path-guard.ts`](../../../src/main/security/workspace-path-guard.ts) (macOS APFS case-insensitivity check)
  - [`electron-builder.yml`](../../../electron-builder.yml) & [`package.json`](../../../package.json) (platform-specific prebuild exclusions & build scripts)
- **Dependencies:** Step 18.1 approved.
- **Tests & Acceptance Criteria:** Unit tests for `activate`, `isTrustedRendererUrl` on Linux/macOS/Windows paths, `WorkspacePathGuard` case variants, and `PrivacyService`; `npm run typecheck`, `npm run lint`, and `npm run test` pass 100%.
- **Infrastructure / External Costs:** Windows dev host + GitHub Actions CI (`ubuntu-24.04`, `macos-15`); **$0**.
- **Complexity:** **4 / 10**.

### Step 18.3 — Cross-Platform Credential Security & Keyring Hardening *(MVP Required)*
- **Objective:** Future-proof `safeStorage` ahead of Electron 46, harden Linux `basic_text` fail-closed UX, and handle macOS Keychain / Linux locked-keyring decryption errors cleanly.
- **Files / Modules Likely to Change:**
  - [`src/main/security/credential-vault/adapter.ts`](../../../src/main/security/credential-vault/adapter.ts) & [`types.ts`](../../../src/main/security/credential-vault/types.ts) (remove deprecated unused sync `isEncryptionAvailable()`)
  - [`src/main/providers/provider-manager/provider-manager-service.ts`](../../../src/main/providers/provider-manager/provider-manager-service.ts) (surface structured `LINUX_WEAK_BACKEND_REJECTED` / keyring-locked codes without masking root cause)
  - [`src/main/services/privacy-service.ts`](../../../src/main/services/privacy-service.ts) & [`src/renderer/src/components/settings/PrivacyTransparencySection.tsx`](../../../src/renderer/src/components/settings/PrivacyTransparencySection.tsx) / `ProviderConnectionsSection.tsx` (actionable Linux keyring setup guidance + local Ollama alternative note)
- **Dependencies:** Step 18.2.
- **Tests & Acceptance Criteria:** Automated unit tests covering `basic_text`, `gnome_libsecret`, `kwallet6`, `unknown`, and Keychain decryption failure; zero plaintext fallback (`setUsePlainTextEncryption` never enabled).
- **Infrastructure / External Costs:** Dev host + Linux VM (GNOME Keyring & KWallet) + macOS for runtime checks; **$0**.
- **Complexity:** **5 / 10**.

### Step 18.4 — OCR & Document Extraction Portability *(MVP Required)*
- **Objective:** Supply verified `tesseract` `5.5.x` executables + dependencies for `darwin-arm64` and `linux-x64`, verify `eng`/`ben` `tessdata_fast` loading, and harden POSIX `utilityProcess` / process-group termination.
- **Files / Modules Likely to Change:**
  - `resources/bin/win32-x64/`, `resources/bin/darwin-arm64/`, `resources/bin/linux-x64/` (platform-partitioned Tesseract binaries, manifests, and third-party licenses)
  - [`src/main/documents/extraction/ocr/tesseract-engine.ts`](../../../src/main/documents/extraction/ocr/tesseract-engine.ts) (`X_OK` permission verification, platform-specific binary resolution, POSIX `detached: true` for process-group kill)
  - [`src/main/documents/extraction/ocr/temp-storage-manager.ts`](../../../src/main/documents/extraction/ocr/temp-storage-manager.ts) (`0o700` temp dir permissions on POSIX)
  - [`electron-builder.yml`](../../../electron-builder.yml) (platform-conditional `extraResources` so Windows DLLs never enter macOS/Linux bundles)
- **Dependencies:** Step 18.2.
- **Tests & Acceptance Criteria:** English, Bengali (`ben`), and mixed (`eng+ben`) scanned PDF OCR succeeds inside packaged `darwin-arm64` and `linux-x64` builds; `otool -L` on macOS shows zero `/opt/homebrew` paths; `ldd` on Linux resolves all libs cleanly; timeout cancellation leaves zero orphan `tesseract` processes.
- **Infrastructure / External Costs:** `macos-15` runner / Apple Silicon Mac for dylib relocation (`install_name_tool`) & `ubuntu-24.04` for Linux binary verification; **$0**.
- **Complexity:** **7 / 10**.

### Step 18.5 — Local Ollama Runtime & Hardware Probe Parity *(MVP Required)*
- **Objective:** Extend Ollama detection, safe launch, hardware/RAM/GPU inspection, download guidance, and UI copy for macOS Apple Silicon and Linux x64 while preserving zero auto-downloads and zero forced cloud fallback.
- **Files / Modules Likely to Change:**
  - [`src/main/providers/ollama/platform-runtime.ts`](../../../src/main/providers/ollama/platform-runtime.ts) (`darwin-arm64` `/Applications/Ollama.app` + `ollama` CLI probe/launch; `linux-x64` CLI/`systemd` probe + `/usr/bin/nvidia-smi` + `OLLAMA_MODELS` inspection)
  - [`src/main/providers/ollama/hardware-detection-service.ts`](../../../src/main/providers/ollama/hardware-detection-service.ts) & [`model-recommendation-service.ts`](../../../src/main/providers/ollama/model-recommendation-service.ts) (Apple Silicon Unified Memory / Metal handling; Linux CPU/NVIDIA scoring)
  - [`src/main/providers/ollama/ollama-runtime-service.ts`](../../../src/main/providers/ollama/ollama-runtime-service.ts) & [`src/shared/ollama-runtime.ts`](../../../src/shared/ollama-runtime.ts) (platform-aware download URLs & install kinds)
  - [`src/renderer/src/components/settings/OllamaSettingsSection.tsx`](../../../src/renderer/src/components/settings/OllamaSettingsSection.tsx) (remove Windows-hardcoded UI strings)
- **Dependencies:** Step 18.2.
- **Tests & Acceptance Criteria:** Unit tests for mocked `darwin-arm64` and `linux-x64` probes + hardware profiles; live runtime verification against Ollama on Apple Silicon macOS (Metal) and Ubuntu Linux (`systemd`).
- **Infrastructure / External Costs:** Apple Silicon Mac + Linux x64 machine with Ollama installed; **$0**.
- **Complexity:** **6 / 10**.

### Step 18.6 — CI Build Pipeline & Unsigned Target Packaging *(MVP Required)*
- **Objective:** Build reproducible unsigned `Orbit-${version}-mac-arm64.dmg` on `macos-15` and `Orbit-${version}-linux-x64.deb` (plus optional `AppImage` if scoped) on `ubuntu-24.04` with SHA-256 manifests.
- **Files / Modules Likely to Change:**
  - [`.github/workflows/`](../../../.github/) (new cross-platform build/test workflows with Electron & `node_modules` caching)
  - [`electron-builder.yml`](../../../electron-builder.yml) (clean `mac.dmg` `arm64` config, pruned `extendInfo`, `linux.deb` with `appArmorProfile`, valid maintainer metadata)
  - `build/apparmor-profile` (new AppArmor profile for Ubuntu 24.04+ `.deb` Chromium userns sandbox)
  - [`build/entitlements.mac.plist`](../../../build/entitlements.mac.plist) (remove `allow-dyld-environment-variables`)
- **Dependencies:** Steps 18.2, 18.3, 18.4, 18.5.
- **Tests & Acceptance Criteria:** Clean CI build on `macos-15` produces `.dmg` (`arm64` only) with `better-sqlite3`, `@napi-rs/canvas`, and `tesseract` working; clean CI build on `ubuntu-24.04` produces `.deb` (`x64`) + `SHA256SUMS`; `electron-builder` `npmRebuild: false` validated against target prebuilds.
- **Infrastructure / External Costs:** GitHub Actions (`ubuntu-24.04`, `macos-15`); **$0** for public repo (minute limits apply if private).
- **Complexity:** **7 / 10**.

### Step 18.7 — macOS Code Signing, Notarization & Keychain Continuity *(MVP Required for Public macOS Release)*
- **Objective:** Sign all nested binaries inside-out with Developer ID Application, notarize via `xcrun notarytool`, staple ticket, and prove Keychain BYOK continuity across version increments.
- **Files / Modules Likely to Change:**
  - `scripts/mac-after-sign.ts` / `afterPack` hook (if needed for custom Tesseract `.dylib` inside-out signing)
  - CI secrets configuration (`CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY` / `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`)
  - [`electron-builder.yml`](../../../electron-builder.yml) (`notarize: true`, `hardenedRuntime: true`)
- **Dependencies:** Step 18.6 + external Apple Developer Program enrollment.
- **Tests & Acceptance Criteria:** `codesign --verify --deep --strict` passes; `spctl -a -vvv -t install Orbit.app` passes; `xcrun stapler validate` passes; upgrading `1.0.x` -> `1.0.y` preserves Keychain BYOK decryption without user prompts.
- **Infrastructure / External Costs:** **Apple Developer Program ($99 USD/year)** + `macos-15` runner + Apple Silicon Mac.
- **Complexity:** **8 / 10** *(externally gated on Apple Developer account)*.

### Step 18.8 — Clean-Machine Installation, Upgrade & Runtime QA *(MVP Required)*
- **Objective:** Validate end-to-end user workflows on clean Apple Silicon macOS and clean Ubuntu 24.04 LTS x64 (plus KDE KWallet check) machines.
- **Files / Modules Likely to Change:** Release-evidence verification scripts / checklists only (no feature code unless bugs surface).
- **Dependencies:** Steps 18.6 and 18.7.
- **Tests & Acceptance Criteria:**
  - Clean macOS `arm64`: Gatekeeper launch without bypass, DB init + migrations, KB creation, 23-format import + `eng`/`ben` scanned PDF OCR, Ollama Metal chat + BYOK Keychain persistence across upgrade, KB ZIP export/restore, Knowledge-Base-only refusal guard.
  - Clean Linux `x64` (Ubuntu 24.04 `.deb`): `apt install`, Chromium sandbox launch without `--no-sandbox`, GNOME Keyring BYOK test, headless/no-keyring `basic_text` fail-closed rejection test, `eng`/`ben` scanned PDF OCR, Ollama + BYOK chat, ZIP export/restore, upgrade & uninstall data preservation (`~/.config/local-first-ai-workspace`).
- **Infrastructure / External Costs:** Physical Apple Silicon Mac + Linux VMs (Ubuntu 24.04 GNOME + Kubuntu/Fedora KDE).
- **Complexity:** **6 / 10**.

### Step 18.9 — Cross-Platform Release Documentation & Gate Sign-Off *(MVP Required)*
- **Objective:** Publish macOS & Linux packaging, installation, security disclosure, and release-evidence indexes without altering existing Windows `1.0.0` release evidence.
- **Files / Modules Likely to Change:** `docs/packaging/MACOS_ARM64_PACKAGING.md`, `docs/packaging/LINUX_X64_PACKAGING.md`, `docs/packaging/cross-platform/` release checklists & evidence reports.
- **Dependencies:** Step 18.8.
- **Tests & Acceptance Criteria:** Privacy/secret scan passes on all docs; checksums reconciled; Windows `1.0.0` evidence untouched; cross-platform Go/No-Go gate table finalized.
- **Infrastructure / External Costs:** None (**$0**).
- **Complexity:** **4 / 10**.

### Optional Post-MVP Enhancements (Explicitly Deferred Beyond Initial Phase 18)
- Linux `AppImage` (`x64`) universal package (if deferred from Step 18.6 due to Ubuntu 24.04 userns AppArmor friction).
- Linux `.rpm` (`x64`), `Flatpak`, `Snap`, and `linux-arm64` targets.
- Signed auto-update (`electron-updater`) infrastructure with static release feed hosting.

---

## 7. Overall Complexity & Resource Summary

- **Estimated Overall Phase 18 Engineering Complexity:** **6.5 / 10** *(Core TypeScript/Electron architecture is already well-structured and uses async `safeStorage` + N-API native modules; primary complexity sits in macOS Tesseract dylib relocation + Hardened Runtime notarization, Ubuntu 24.04 Chromium sandbox/AppArmor packaging, and multi-OS clean-machine verification).*
- **External Blockers / Required Expenses:**
  1. **Apple Developer Program Membership ($99 USD/year)** — mandatory for macOS notarization and Keychain continuity across updates.
  2. **Apple Silicon Mac hardware** — mandatory for real-hardware Gatekeeper, Keychain, Metal/Ollama, and UI runtime testing.
  3. **GitHub Actions CI minutes** — free for public repositories; macOS minutes billed at 10x multiplier on private repositories.
  4. **Linux x64 Desktop VM(s)** — **$0** (Ubuntu 24.04 LTS + KDE Plasma test VM).

---

## 8. Official Reference URLs (Checked `2026-12-24`)

1. Electron `safeStorage` API: https://www.electronjs.org/docs/latest/api/safe-storage
2. Electron Security Guidelines: https://www.electronjs.org/docs/latest/tutorial/security
3. Electron Using Native Node Modules: https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules
4. Electron Code Signing & Notarization: https://www.electronjs.org/docs/latest/tutorial/code-signing
5. `electron-builder` macOS & Code Signing: https://www.electron.build/mac.html and https://www.electron.build/code-signing-mac.html
6. `electron-builder` Linux Targets & AppImage: https://www.electron.build/linux.html and https://www.electron.build/appimage.html
7. Apple Developer Program & Notarization: https://developer.apple.com/programs/ and https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
8. `better-sqlite3` Repository: https://github.com/WiseLibs/better-sqlite3
9. `@napi-rs/canvas` Docs & Repository: https://canvas.napi.rs/ and https://github.com/Brooooooklyn/canvas
10. Tesseract OCR & `tessdata_fast`: https://github.com/tesseract-ocr/tesseract and https://github.com/tesseract-ocr/tessdata_fast
11. Ollama Downloads & Linux Docs: https://ollama.com/download and https://github.com/ollama/ollama/blob/main/docs/linux.md
12. GitHub-Hosted Runners Reference: https://docs.github.com/en/actions/using-github-hosted-runners/using-github-hosted-runners/about-github-hosted-runners
