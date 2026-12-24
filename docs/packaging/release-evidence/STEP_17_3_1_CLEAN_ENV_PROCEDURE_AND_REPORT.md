# Step 17.3.1 — Clean-Environment NSIS Installation Assessment & Test Procedure

**Date:** 2026-12-20  
**Installer Artifact:** `dist/Orbit-1.0.0-win-x64-setup.exe`  
**Unpacked Reference:** `dist/win-unpacked/Orbit.exe`  
**Status:** **Blocked (No clean Windows x64 VM, Windows Sandbox, or developer-tool-free standard Windows account available on host)**

---

## 1. Environment Availability Assessment

Inspected on host `<LOCAL_HOST>`:

| Check | Observed Value | Clean-Test Suitability |
|---|---|---|
| OS | Microsoft Windows 11 Pro (`10.0.26300`, Build `26300`, 64-bit) | Host OS matches target |
| Current User | `<LOCAL_HOST>\<LOCAL_USER>` (`IsAdmin: False`) | Developer account (contains `fnm`, Node `v24.21.0`, `npm`, VS Code, repo workspace, and existing `%APPDATA%\local-first-ai-workspace`) |
| Enabled Local Users (`Get-LocalUser`) | Only `<LOCAL_USER>` (`Enabled: True`); `Administrator`, `DefaultAccount`, `Guest`, `WDAGUtilityAccount` are all `False` | No secondary clean standard Windows account exists |
| Windows Sandbox (`C:\Windows\System32\WindowsSandbox.exe`) | `False` (missing / feature unavailable without elevated enablement) | Unavailable |
| VirtualBox (`C:\Program Files\Oracle\VirtualBox\VBoxManage.exe`) | `False` | Unavailable |
| Hyper-V (`C:\Windows\System32\vmconnect.exe`) | `False` | Unavailable |
| VMware Workstation (`vmrun.exe`) | `False` | Unavailable |
| QEMU (`qemu-system-x86_64.exe`) | `False` | Unavailable |
| WSL (`C:\Windows\system32\wsl.exe`) | Present | Linux subsystem only; not a Windows x64 NSIS GUI environment |
| System-wide `Program Files\nodejs` / `Program Files\Microsoft VS Code` | `False` (Node/npm/VS Code are under `C:\Users\<LOCAL_USER>\AppData\...`; Machine PATH includes `C:\Program Files\Git\cmd`) | Clean second standard account could exclude `<LOCAL_USER>` user-profile Node/npm/VS Code if created with Admin approval, though none currently exists |
| Existing Orbit Install (`%LOCALAPPDATA%\Programs\Orbit`) | `False` | No installed Orbit binary |
| Existing `userData` (`%APPDATA%\local-first-ai-workspace`) | `True` | Active developer data present; must not be overwritten or deleted |

### Blocker Summary
1. No Windows Sandbox, VirtualBox, Hyper-V, VMware, or QEMU environment exists on the host, and enabling virtualization features or creating Windows user accounts requires administrator privileges and explicit authorization.
2. Only one local user account (`<LOCAL_USER>`) is enabled, and it has Node.js (`v24.21.0` via `fnm`), `npm`, VS Code, and the Orbit repository present.
3. Per Step 17.3.1 rules, developer-host tests cannot be substituted for clean-machine verification. Consequently, Sections 3–8 execution remains **Not started / Blocked** until run on a clean Windows 10/11 x64 VM, Windows Sandbox, another clean Windows PC, or a newly provisioned clean standard Windows account.

---

## 2. Pre-Execution Installer Verification (Completed on Host)

Direct verification performed on `dist/Orbit-1.0.0-win-x64-setup.exe` and `dist/win-unpacked/Orbit.exe`:

| Property | Observed Result |
|---|---|
| Installer Path | `dist\Orbit-1.0.0-win-x64-setup.exe` |
| Installer Size | `170,597,826` bytes (~163 MiB) |
| Installer SHA-256 | `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC` (matches `docs/packaging/release-evidence/SHA256SUMS.txt`) |
| Authenticode Signature | `NotSigned` (unsigned NSIS installer; Windows SmartScreen / Unknown Publisher prompt expected) |
| Installer VersionInfo | `ProductName: Orbit`, `FileDescription: Local-First Multi-Model AI Agent Workspace`, `ProductVersion: 1.0.0`, `FileVersion: 1.0.0`, `LegalCopyright: Copyright © 2026 Orbit`, `CompanyName: ""` |
| NSIS Wrapper Stub PE Machine | `0x014C` (standard x86 NSIS installer stub produced by `electron-builder` v26.18.0; confirmed `archs=x64`, `oneClick=false`, `perMachine=false` in `build-win.log`) |
| Embedded App Executable (`Orbit.exe`) | `246,372,352` bytes, SHA-256 `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43`, PE Machine `0x8664` (Windows x64) |
| Verified Embedded Payload Highlights (`7za l`) | `Orbit.exe`, `resources\app.asar` (`63,440,078` bytes), `resources\app.asar.unpacked\node_modules\@napi-rs\canvas-win32-x64-msvc\skia.win32-x64-msvc.node` (`27,868,160` bytes), `resources\app.asar.unpacked\node_modules\better-sqlite3\prebuilds\win32-x64.node` (`1,989,632` bytes), `resources\bin\tesseract\tesseract.exe` (`1,867,784` bytes), `resources\tessdata\eng.traineddata` (`4,113,088` bytes), `resources\tessdata\ben.traineddata` (`855,841` bytes) |
| Main Bundle Identity (`out/main/index.js`) | Contains `com.orbit.app` and `local-first-ai-workspace` |

---

## 3. Manual Clean-Machine Test Procedure (Sections 3–8)

Execute this procedure on a **clean Windows 10/11 x64 VM**, **Windows Sandbox**, or **second clean Windows 10/11 x64 computer** containing only `Orbit-1.0.0-win-x64-setup.exe`.

### Step A — Verify Environment Cleanliness (Section 7)
1. Open PowerShell in the clean Windows environment and run:
   ```powershell
   Get-Command node, npm, code -ErrorAction SilentlyContinue
   Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, OSArchitecture
   ```
2. Confirm `node`, `npm`, and `code` are not found, no repository directory exists on the machine, and OSArchitecture is `64-bit`.

### Step B — Verify Installer Checksum (Section 2)
1. In the folder holding `Orbit-1.0.0-win-x64-setup.exe`, run:
   ```powershell
   (Get-FileHash .\Orbit-1.0.0-win-x64-setup.exe -Algorithm SHA256).Hash
   ```
2. Confirm the hash equals `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC`.

### Step C — Run Assisted Per-User Installation (Section 3)
1. Double-click `Orbit-1.0.0-win-x64-setup.exe` as a **standard (non-administrator) user**.
2. Record any **Windows Defender SmartScreen / Unknown Publisher** warning (click *More info -> Run anyway* rather than disabling Defender/SmartScreen).
3. Verify the NSIS assisted installation wizard appears (not silent one-click) and prompts for the **Current User** install location without requiring a UAC administrator prompt (`allowElevation: false`, `perMachine: false`).
4. Test changing the installation folder (e.g., `%LOCALAPPDATA%\Programs\Orbit-Test` or default `%LOCALAPPDATA%\Programs\Orbit`) and complete installation.
5. Verify in the chosen install folder:
   - `Orbit.exe` is present.
   - `resources\app.asar`, `resources\app.asar.unpacked\...`, `resources\bin\tesseract\tesseract.exe`, and `resources\tessdata\` are present.
6. Verify shortcuts and icons:
   - Desktop shortcut named **Orbit** exists with the Orbit icon.
   - Start Menu shortcut named **Orbit** exists with the Orbit icon.
7. Leave **Run Orbit** checked on finish (or launch from shortcut) and confirm first launch succeeds.

### Step D — Verify Installation & UserData Separation (Section 4)
1. While Orbit runs, confirm application binaries reside only inside the chosen installation directory and no database or user files are written inside the installation directory.
2. Check `%APPDATA%\local-first-ai-workspace` (for isolated test profile runs, alternatively launch `"<install-dir>\Orbit.exe" --user-data-dir="<temp-test-profile>"`):
   - Confirm `database/app.sqlite` (and `app.sqlite-wal` / `app.sqlite-shm` while active), `documents/`, `credentials/`, and Electron cache data exist under `userData`, outside the installation directory.

### Step E — Verify Installed Runtime & Resources (Section 5)
1. Launch Orbit via Start Menu shortcut, Desktop shortcut, and directly via `Orbit.exe`.
2. Verify:
   - Renderer loads cleanly and window title is `Orbit`.
   - First-run onboarding / provider setup screen opens without missing DLL, Electron, or Node errors.
   - Create a local Knowledge Base / Bot or inspect onboarding state to confirm SQLite (`better-sqlite3`) and migrations initialized cleanly.
   - Verify Electron `safeStorage` / CredentialVault initializes without a missing-encryption error on Windows DPAPI.
   - Verify `<install-dir>\resources\app.asar` contains `out/main/docx-parser-worker.js` and `<install-dir>\resources\bin\tesseract\tesseract.exe` + `resources\tessdata\*.traineddata` are present alongside required DLLs.
   - Check logs under `userData` for unexpected errors or leaked credentials.

### Step F — Single-Instance Verification (Section 6)
1. With Orbit already open (or minimized to taskbar), launch Orbit a second time via Desktop shortcut, Start Menu shortcut, or `Orbit.exe`.
2. Verify:
   - Only one primary Orbit window remains open (no duplicate window created).
   - If the first window was minimized, it restores and comes to the foreground/focus.
   - Second launcher process exits cleanly without initializing a second SQLite connection.

### Step G — Uninstall Smoke Test (Section 8)
1. Close Orbit completely.
2. Open **Windows Settings -> Apps -> Installed apps** (`Apps & Features`), locate **Orbit**, and click **Uninstall**.
3. Verify:
   - Installation directory (`Orbit.exe` and binaries) and Desktop / Start Menu shortcuts are removed.
   - `%APPDATA%\local-first-ai-workspace` remains intact (`deleteAppDataOnUninstall: false`), including `database/app.sqlite`, `documents/`, and `credentials/`.
   - Do **not** manually delete `userData` if continuing to Step 17.3.4 reinstall testing.

### Step H — Record Evidence
Capture screenshots (SmartScreen prompt, NSIS directory chooser, Desktop/Start Menu shortcuts, running Orbit window, Apps & Features uninstall entry, preserved `userData` folder) and update `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md` Section 3 statuses accordingly.
