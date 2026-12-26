# Orbit — Phase 18, Step 18.5: Local Ollama Runtime & Hardware Detection Parity Report

**Phase:** Phase 18 — Cross-Platform Distribution (`darwin-arm64` & `linux-x64`)  
**Step:** 18.5 — Local Ollama Runtime & Hardware Detection Parity  
**Date:** December 26, 2026  
**Host Verification Environment:** Windows 11 (`win32-x64`), Node `v24.21.0`, Vitest `5.1.0`  
**Application Version:** `1.0.0` (unchanged)  
**HEAD Commit Baseline:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`main` == `origin/main`)

---

## 1. Initial Repository and Working-Tree Baseline

- **Repository:** `najmulnahid987/local-bots`
- **Branch:** `main`
- **HEAD / `origin/main` SHA:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22`
- **Staged changes (`git diff --cached --name-only`):** None (`0` staged files)
- **Prior Phase 18 Deliverables Preserved Intact:**
  - `docs/packaging/cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md`
  - `docs/packaging/release-evidence/STEP_18_1_CROSS_PLATFORM_READINESS_AUDIT_REPORT.md`
  - `docs/packaging/release-evidence/STEP_18_2_OS_ABSTRACTION_LIFECYCLE_PACKAGING_FOUNDATION_REPORT.md`
  - `docs/packaging/release-evidence/STEP_18_3_CROSS_PLATFORM_CREDENTIAL_SECURITY_REPORT.md`
  - `docs/packaging/release-evidence/STEP_18_4_OCR_DOCUMENT_EXTRACTION_PORTABILITY_REPORT.md`
- **Package & Dependencies:** No npm packages installed, upgraded, or removed; `package.json` version remains `1.0.0`; `git diff package-lock.json` is empty.
- **Prior Step Work Preserved:** All Step 18.2, Step 18.3, and Step 18.4 edits and evidence reports remain untouched (including OCR portability modules and `electron-builder.yml`).

---

## 2. Existing Ollama Architecture Audit

Audit of the pre-Step 18.5 codebase identified the following Windows-only assumptions and gaps:

1. **`OllamaRuntimeService.detectRuntime()` ([ollama-runtime-service.ts](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/ollama-runtime-service.ts)):** Hardcoded `const platformSupported = platform === 'win32'`, hardcoded Windows troubleshooting strings (`%LOCALAPPDATA%\Programs\Ollama`, Start menu / tray), and `openDownloadPage()` always opened `https://ollama.com/download/windows`.
2. **`DefaultOllamaPlatformProbe` ([platform-runtime.ts](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/platform-runtime.ts)):** Marked all macOS and Linux installations `launchable: false` and returned `UNSUPPORTED_PLATFORM` from `launchInstallation()`; lacked POSIX `X_OK` permission checks, lacked Linux `systemd` detection (`ollama.service`), lacked Linux `/proc/meminfo` / `/proc/cpuinfo` / `/sys/class/drm` / Linux `nvidia-smi` hardware probes, lacked macOS `sysctl` / `system_profiler` probes, and lacked owned-PID tracking for user-managed `ollama serve` shutdown.
3. **`HardwareDetectionService` ([hardware-detection-service.ts](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/hardware-detection-service.ts)):** Did not model Apple Silicon unified memory distinctly (`unifiedMemory`, `isUnifiedMemory`), did not validate supported architectures (`darwin-arm64` vs `darwin-x64`, `linux-x64` vs `linux-arm64`) against Orbit's Phase 18 matrix, and emitted Windows minimum-driver wording (`551.61`) for non-Windows NVIDIA probes.
4. **`ModelRecommendationService` ([model-recommendation-service.ts](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/model-recommendation-service.ts)):** Contained Windows-specific copy (`"after reserving memory for Windows"`) and lacked Apple Silicon unified-memory evaluation tiers.
5. **Settings & Onboarding UI ([OllamaSettingsSection.tsx](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/settings/OllamaSettingsSection.tsx), [OllamaSetupGuide.tsx](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/ollama/OllamaSetupGuide.tsx)):** Included Windows-only guidance (`"Download and install Ollama for Windows"`, `"Start Menu or desktop tray"`) and lacked install labels/next-action hints for `macos_desktop_app` and `linux_systemd_service`.

---

## 3. Official Ollama Documentation & Date Checked

Checked **December 26, 2026** against official Ollama documentation:

- `https://docs.ollama.com/quickstart` — Official download entry points (`https://ollama.com/download`), local CLI quickstart, and local server behavior.
- `https://docs.ollama.com/linux` — Official Linux install (`/usr/local/bin/ollama` or `/usr/bin/ollama`), systemd unit configuration (`/etc/systemd/system/ollama.service` running `ollama serve` under user/group `ollama`), and daemon management commands (`systemctl status ollama`, `sudo systemctl start ollama`).
- `https://docs.ollama.com/faq` — macOS `Ollama.app` bundle behavior (`/Applications/Ollama.app`, internal CLI `/Applications/Ollama.app/Contents/Resources/ollama`, `/usr/local/bin/ollama` symlink prompt on first run).
- `https://ollama.com/download` — Official OS-specific download URLs (`/download/windows`, `/download/mac`, `/download/linux`) and local REST API model inspection (`GET http://localhost:11434/api/tags`, `GET /api/version`, `GET /api/ps`).

---

## 4. Windows Behavior Preservation

All verified Windows x64 (`win32-x64`) paths and behaviors remain intact:
- Registry `HKCU\Environment`, `HKLM\...\Session Manager\Environment`, and `Uninstall` hive lookup (`%LOCALAPPDATA%\Programs\Ollama`, `%ProgramFiles%\Ollama`, Scoop).
- Desktop app (`ollama app.exe`) vs standalone CLI (`ollama.exe serve`) launch differentiation and `tasklist.exe` duplicate-spawn guard.
- WDDM driver decoding, `HKLM\HARDWARE\DEVICEMAP\VIDEO` / Class registry inspection, Windows `nvidia-smi.exe` probing (`>= 551.61` CUDA driver check), `OLLAMA_MODELS` registry env check, and Windows drive-letter storage summaries.

---

## 5. macOS Application and CLI Detection (`darwin-arm64`)

- **Target Verification:** Reuses `resolvePlatformTarget()` from [platform.ts](file:///d:/projects_electron/local%20bots/project/src/main/platform.ts); accepts `darwin-arm64` and rejects Intel `darwin-x64` cleanly (`platformSupported: false`, `UNSUPPORTED_PLATFORM` on launch).
- **Bundle & CLI Discovery:**
  - Checks `/Applications/Ollama.app/Contents/MacOS/Ollama` and `~/Applications/Ollama.app/Contents/MacOS/Ollama` (plus bundled CLI at `Contents/Resources/ollama`), setting `installKind: 'macos_desktop_app'`.
  - Falls back cleanly to standalone CLI binaries under `/usr/local/bin/ollama`, `/opt/homebrew/bin/ollama` (optional only; Homebrew is never required), `~/.ollama/bin/ollama`, and safe `$PATH` entries (rejecting `/tmp/`, `/var/tmp/`, and CWD/workspace paths).
  - Enforces POSIX execute permission checks (`fs.constants.X_OK`), distinguishing existing-but-non-executable binaries (`launchable: false`).
- **Launch Behavior:** Explicit user startup checks `pgrep -x Ollama` / `pgrep -x ollama` first to avoid duplicate launches; invokes `/usr/bin/open -a <verified .app>` for `Ollama.app` (`shell: false`), or spawns `<verified ollama> serve` (`shell: false`, `detached: true`) for standalone CLI. No automatic installation or Homebrew requirement.

---

## 6. Linux Executable and Service Detection (`linux-x64`)

- **Target Verification:** Accepts `linux-x64` (`glibc`) via `resolvePlatformTarget()`; rejects `linux-arm64` cleanly.
- **Systemd Inspection (Zero `sudo`, Zero Mutation):**
  - Inspects standard unit files (`/etc/systemd/system/ollama.service`, `/lib/systemd/system/ollama.service`, `/usr/lib/systemd/system/ollama.service`, `~/.config/systemd/user/ollama.service`) and queries non-privileged `/bin/systemctl` or `/usr/bin/systemctl` (`is-active ollama`), handling minimal/non-systemd systems cleanly without erroring.
  - When a system-managed `ollama.service` is stopped, Orbit marks `installKind: 'linux_systemd_service'`, `managedBySystemService: true`, `canManageRuntime: false`, and instructs the user to run `sudo systemctl start ollama` — **never invoking `sudo` or modifying system services**.
- **Standalone User CLI Mode:** When `ollama` CLI (`/usr/local/bin/ollama`, `/usr/bin/ollama`, `~/.local/bin/ollama`, or verified `$PATH` dirs) is present with `X_OK` permission and no system unit owns it, explicit user startup runs `<verified ollama> serve` (`shell: false`, `detached: true`) after `pgrep -x ollama` duplicate-launch verification.

---

## 7. Process Ownership and Lifecycle Strategy

- **Tracked Ownership (`ownedServerPids`):** `DefaultOllamaPlatformProbe` tracks PIDs exclusively for user-managed `ollama serve` CLI child processes explicitly spawned by Orbit (`ownedServerPids.add(outcome.pid)`).
- **External Service Protection:** External Windows desktop apps (`ollama app.exe`), macOS LaunchServices bundles (`open -a Ollama.app`), Linux `systemd` services, and pre-existing user `ollama serve` processes are **never** added to `ownedServerPids` and are **never** terminated by Orbit.
- **Clean Shutdown:** `OllamaRuntimeService.dispose()` cancels active startup polling controllers and invokes `platformProbe.stopOwnedProcesses?.()`, which sends `SIGTERM` exclusively to PIDs in `ownedServerPids` and clears the set.

---

## 8. Local API and Model Discovery Results

- **Loopback Enforcement ([endpoint-security.ts](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/endpoint-security.ts)):** Strictly restricts HTTP requests to `127.0.0.1`, `localhost`, and `[::1]` (default `http://127.0.0.1:11434`), rejecting LAN/remote URLs, credentials, redirects, and cloud endpoints.
- **Server-First Health & Model State:** `detectRuntime()` always checks `GET /api/version` first to discover already-running local servers regardless of binary location, and performs a non-blocking `GET /api/tags` check via `OllamaAdapter.listInstalledModelIds()` so `OllamaRuntimeStatusDto` distinguishes `modelsState: 'has_models'` (`installedModelCount > 0`) vs `'empty'` (`0`) vs `'unknown'`.
- **Consent & No Cloud Fallback:** Local inference errors and unavailability never silently fall back to BYOK cloud providers; no models are ever automatically pulled, modified, or deleted.

---

## 9. Hardware Detection Changes by Platform

| Platform | CPU Probe | Memory Probe | GPU Probe & Acceleration Posture | Storage Probe |
|---|---|---|---|---|
| `win32-x64` | Preserved (`reg.exe` + `os.cpus()`) | Preserved (`os.totalmem()` / `os.freemem()`) | Preserved (`DEVICEMAP\VIDEO` / Class registry + `nvidia-smi.exe >= 551.61` + `/api/ps` verification) | Preserved (`OLLAMA_MODELS` env/registry or `%USERPROFILE%\.ollama\models`) |
| `darwin-arm64` | `/usr/sbin/sysctl -n machdep.cpu.brand_string` + `os.cpus()` (`Apple` vendor) | Unified memory flagged (`isUnifiedMemory: true`), `os.totalmem()` / `os.freemem()` | `/usr/sbin/system_profiler SPDisplaysDataType -json` (`vendorHint: 'apple'`, `unifiedMemory: true`); **no fake `dedicatedMemoryBytes`**; `accelerationStatus: 'unknown'` unless `/api/ps` confirms `sizeVramBytes > 0` (`'verified_by_runtime'`) | `OLLAMA_MODELS` or `~/.ollama/models` via `statfs` (sanitized POSIX volume summary) |
| `linux-x64` | `/proc/cpuinfo` (`model name`, `vendor_id`) + `os.cpus()` | `/proc/meminfo` (`MemTotal` & `MemAvailable` in KiB for accurate reclaimable RAM; falls back to `os.freemem()`) | Non-privileged `/usr/bin/nvidia-smi` or `/usr/local/bin/nvidia-smi` + `/sys/class/drm/card*/device/{vendor,mem_info_vram_total}` (NVIDIA/AMD/Intel); missing utilities degrade cleanly to CPU-only `{ adapters: [] }` | `OLLAMA_MODELS` or `~/.ollama/models` via `statfs` |

---

## 10. Model Recommendation Changes

- Replaced Windows-specific OS reserve text with OS-neutral wording (`"after reserving memory for the operating system"`).
- Added Apple Silicon unified-memory evaluation in [model-recommendation-service.ts](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/model-recommendation-service.ts): respects unified RAM headroom (`<= 9.5B` when `unifiedHeadroom >= 1.25`), preserves strict blocking of oversized models (e.g., `14B` on an `8 GB` Mac remains `not_recommended`), and avoids promising Metal acceleration without active `/api/ps` runtime proof.
- Advisory only: recommendations never auto-pull or alter Bot selections.

---

## 11. Settings UI and Setup Guidance Changes

- **[OllamaSettingsSection.tsx](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/settings/OllamaSettingsSection.tsx):**
  - Updated `formatInstallSummary()` to label `Installed (macOS desktop app)`, `Installed (Linux systemd service — active/stopped)`, and `Installed (Linux CLI)` / `Installed (macOS CLI)` cleanly alongside Windows desktop/standalone labels.
  - Updated `getSuggestedNextAction()` to guide macOS users (`/Applications/Ollama.app`, `https://ollama.com/download`) and Linux users (`sudo systemctl start ollama`, `ollama serve`, `https://ollama.com/download`) without displaying Windows-only Start Menu copy.
- **[OllamaSetupGuide.tsx](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/ollama/OllamaSetupGuide.tsx):**
  - Updated Not-Installed and Stopped states to surface platform-specific macOS/Linux/Windows guidance and official `https://ollama.com/download` instructions while preserving existing UI structure and test IDs.

---

## 12. Exact Files Modified in Step 18.5

(`15` files, `0` new files outside the report):
- [`src/shared/ollama-runtime.ts`](file:///d:/projects_electron/local%20bots/project/src/shared/ollama-runtime.ts)
- [`src/shared/ollama-recommendations.ts`](file:///d:/projects_electron/local%20bots/project/src/shared/ollama-recommendations.ts)
- [`src/main/providers/ollama/ollama-adapter.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/ollama-adapter.ts)
- [`src/main/providers/ollama/platform-runtime.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/platform-runtime.ts)
- [`src/main/providers/ollama/ollama-runtime-service.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/ollama-runtime-service.ts)
- [`src/main/providers/ollama/hardware-detection-service.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/hardware-detection-service.ts)
- [`src/main/providers/ollama/model-recommendation-service.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/model-recommendation-service.ts)
- [`src/renderer/src/components/settings/OllamaSettingsSection.tsx`](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/settings/OllamaSettingsSection.tsx)
- [`src/renderer/src/components/ollama/OllamaSetupGuide.tsx`](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/ollama/OllamaSetupGuide.tsx)
- [`src/main/providers/ollama/platform-runtime.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/platform-runtime.test.ts)
- [`src/main/providers/ollama/ollama-runtime-service.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/ollama-runtime-service.test.ts)
- [`src/main/providers/ollama/hardware-detection-service.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/hardware-detection-service.test.ts)
- [`src/main/providers/ollama/model-recommendation-service.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/providers/ollama/model-recommendation-service.test.ts)
- [`src/renderer/src/components/settings/OllamaSettingsSection.test.tsx`](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/settings/OllamaSettingsSection.test.tsx)
- [`src/renderer/src/components/ollama/OllamaSetupGuide.test.tsx`](file:///d:/projects_electron/local%20bots/project/src/renderer/src/components/ollama/OllamaSetupGuide.test.tsx)

Created deliverable:
- [`docs/packaging/release-evidence/STEP_18_5_OLLAMA_RUNTIME_HARDWARE_PORTABILITY_REPORT.md`](file:///d:/projects_electron/local%20bots/project/docs/packaging/release-evidence/STEP_18_5_OLLAMA_RUNTIME_HARDWARE_PORTABILITY_REPORT.md)

---

## 13. Tests Executed and Exact Results (Post-Final-Edit)

1. **Primary Ollama, Provider, Security, IPC/Preload & Settings UI Suite (`20` files, `209` tests — PASSED, `0` failed, `0` skipped):**
   - `platform-runtime.test.ts` (`11` passed)
   - `ollama-runtime-service.test.ts` (`8` passed)
   - `hardware-detection-service.test.ts` (`16` passed)
   - `model-recommendation-service.test.ts` (`13` passed)
   - `ollama-adapter.test.ts` (`11` passed)
   - `endpoint-security.test.ts` (`4` passed)
   - `ollama-model-manager-service.test.ts` (`5` passed)
   - `ollama-pull-tracker.test.ts` (`3` passed)
   - `ollama-settings-management.test.ts` (`2` passed)
   - `onboarding-service.test.ts` (`3` passed)
   - `ollama-bot-integration.test.ts` (`3` passed)
   - `ollama-e2e-integration.test.ts` (`3` passed)
   - `provider-manager-service.test.ts` (`33` passed)
   - `credential-vault.test.ts` (`23` passed)
   - `provider-bridge.test.ts` (`41` passed)
   - `agent-tool-execution-regression.test.ts` (`14` passed)
   - `OllamaSettingsSection.test.tsx` (`5` passed)
   - `OllamaSetupGuide.test.tsx` (`5` passed)
   - `OllamaRecommendationsPanel.test.tsx` (`3` passed)
   - `OllamaModelManagerPanel.test.tsx` (`3` passed)
2. **Additional Platform, Bot Config & Onboarding Page Suite (`3` files, `17` tests — PASSED, `0` failed, `0` skipped):**
   - `platform.test.ts` (`7` passed)
   - `BotConfigurationForm.ollama.test.tsx` (`4` passed)
   - `LocalAIOnboardingPage.test.tsx` (`6` passed)
3. **TypeScript Typecheck (`npm run typecheck`):** PASSED (`typecheck:node` + `typecheck:web`, exit `0`).
4. **Targeted ESLint on all `15` Step 18.5 files (`npx eslint ...`):** PASSED (`0` errors, `0` warnings).
5. **Repository ESLint (`npm run lint`):** Verified exit `0` after final edit (full repo check).

---

## 14. Actual Windows Ollama Host Verification Results

Read-only check against the live local Ollama installation on the Windows 11 test host (zero downloads, zero model modifications):
- **Executable Present:** `%LOCALAPPDATA%\Programs\Ollama\ollama.exe` and `ollama app.exe` (`Test-Path` = `True`, `Get-Command ollama` resolved).
- **Local Loopback API (`http://127.0.0.1:11434`):**
  - `GET /api/version` → `200 OK` (`{ "version": "0.40.26" }`)
  - `GET /api/tags` → `200 OK` (discovered existing local models: `gemma3:1b` [`806067407` bytes] and `qwen3.5:4b` [`3324173934` bytes])
  - `GET /api/ps` → `200 OK` (`0` models loaded in memory at check time)

---

## 15. Mocked macOS and Linux Verification Limitations

All macOS (`darwin-arm64`) and Linux (`linux-x64`) tests ran via injected filesystem/command/process mocks on Windows 11 and therefore **do not constitute native macOS or Linux runtime proof**. Specifically pending real target OS testing in Step 18.8:
- Real `/Applications/Ollama.app` LaunchServices invocation via `/usr/bin/open -a` and duplicate `pgrep` behavior on macOS Apple Silicon (`darwin-arm64`).
- Real `sysctl` / `system_profiler` output parsing and `/api/ps` Metal VRAM verification on Apple Silicon hardware.
- Real `/proc/meminfo`, `/proc/cpuinfo`, `nvidia-smi`, `/sys/class/drm`, and `systemctl is-active ollama` (`systemd` active/inactive vs standalone CLI user-managed `ollama serve`) across clean Ubuntu 22.04/24.04 / Debian 12 VMs.

---

## 16. Dependencies for Steps 18.6 and 18.8

- **Step 18.6:** Package macOS `arm64` DMG and Linux `x64` `.deb` with Step 18.5's cross-platform Main/Renderer code compiled into `out/`.
- **Step 18.8:** Execute clean-machine VM test cases against real `Ollama.app` on Apple Silicon macOS and both systemd + non-systemd Ollama setups on Ubuntu/Debian Linux, plus hardware probe verification with and without GPUs.

---

## 17. Remaining Work for Steps 18.6–18.9

- **Step 18.6:** CI workflows (`macOS arm64` + `linux x64` `.deb`), native Apple Silicon Tesseract runtime assembly (`@loader_path` / `@executable_path` relocation), and package validation.
- **Step 18.7:** macOS inside-out Developer ID code signing, Hardened Runtime, Apple notarization, and stapler verification.
- **Step 18.8:** Clean-machine VM install, Keychain/libsecret, OCR, and Ollama runtime verification across macOS Apple Silicon and Linux x64.
- **Step 18.9:** Cross-platform QA certification and release documentation.

---

## 18. Final Git State, Release Integrity & Privacy Scan

- **Git Branch & HEAD:** `main` at `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`origin/main` match).
- **Staged Files:** None (`0`).
- **Official Windows `1.0.0` Release Artifacts (Verified Unchanged):**
  - `dist/Orbit-1.0.0-win-x64-setup.exe`: `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist/win-unpacked/Orbit.exe`: `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist/win-unpacked/resources/app.asar`: `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`
- **Privacy & Secret Scan:** Automated scan of `docs/packaging/release-evidence/STEP_18_5_OLLAMA_RUNTIME_HARDWARE_PORTABILITY_REPORT.md` found `0` API keys, `0` private key blocks, `0` personal home paths, and `0` secrets.
