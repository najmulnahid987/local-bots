# Orbit — Step 17.5.4: Clean-Machine Windows Installation & Runtime Verification Report

**Date:** 2026-12-24  
**Step:** Phase 17.5.4 (`G-01` & Clean-Environment `G-02` Verification)  
**Repository Baseline:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`package.json` & `package-lock.json` `1.0.0`)  
**Target Installer:** `dist\Orbit-1.0.0-win-x64-setup.exe` (`AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`)  
**G-01 Disposition:** **`Blocked`** *(No clean Windows 10/11 x64 VM, Sandbox, or separate clean physical PC available)*  
**Clean-Machine G-02 Disposition:** **`Not started`** *(Blocked on `G-01`; prior developer-host runtime checks remain separate and do not substitute for clean OS verification)*

---

## 1. Baseline & Evidence Confirmation

- **Git State (`0` Staged / `0` Rebuilds):** Branch `main` at `7624054662815cd592f48aa041f1e4be1c0115d6`; `package.json` & `package-lock.json` remain `1.0.0`.
- **Prior Phase 17.5 Evidence Present:**
  - `docs/packaging/release-evidence/STEP_17_5_1_EXTERNAL_RELEASE_BLOCKER_EXECUTION_PLAN.md` (`True`)
  - `docs/packaging/release-evidence/STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md` (`True`)
  - `docs/packaging/release-evidence/STEP_17_5_3_AUTHENTICODE_SIGNING_REPORT.md` (`True`)
- **Official Release Candidate Hashes Verified Unchanged:**
  - `dist\Orbit-1.0.0-win-x64-setup.exe`: `170,633,956` B | SHA-256 `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist\win-unpacked\Orbit.exe`: `246,372,352` B | SHA-256 `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist\win-unpacked\resources\app.asar`: `63,440,258` B | SHA-256 `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`

---

## 2. Clean-Machine Environment Availability Assessment

Inspected the live host environment (`Microsoft Windows 11 Pro`, `10.0.26300`, Build `26300`, `64-bit`, `Current Session IsAdmin: False`):

| Environment Candidate | Live Inspection Result | Availability / Limitation |
|---|---|---|
| **Windows Sandbox** | `WindowsSandbox.exe exists: False`; `Get-WindowsOptionalFeature Containers-DisposableClientVM` failed (`"The requested operation requires elevation"`) | **Unavailable** without Administrator elevation to inspect/enable Windows optional features. |
| **Hyper-V** | `vmms` service `NotInstalled`; `vmconnect.exe exists: False`; `Microsoft-Hyper-V-All` feature query failed (`"The requested operation requires elevation"`); `CPU VirtualizationFirmwareEnabled: True`, `SecondLevelAddressTranslationExtensions: False` | **Unavailable** (not installed; enabling features requires Administrator elevation and SLAT capability check). |
| **VirtualBox** | `VBoxManage.exe: False` (checked `PATH` and `Program Files` paths) | **Not installed**. |
| **VMware Workstation / Player** | `vmrun.exe` / `vmplayer.exe`: `False` | **Not installed**. |
| **QEMU** | `qemu-system-x86_64.exe: False` | **Not installed**. |
| **Separate Clean Windows 10/11 x64 Physical PC** | Not accessible from this host | **Unavailable**. |
| **Clean Standard Account Audit** | `Enabled LocalUser count: 1` (`Administrator`, `DefaultAccount`, `Guest`, `WDAGUtilityAccount` disabled); developer tools live on host: `node` (`C:\Users\<LOCAL_USER>\AppData\Local\fnm_multishells\...\node.exe`), `npm`, `code`, and machine-wide **`git` (`C:\Program Files\Git\cmd\git.exe`, `System ProgramFiles Git: True`)** | **Disqualified** — no secondary clean account exists (requires Admin to create), and machine-wide `Git` + host registry remain shared across accounts. |

Per Step 17.5.4 rules, **no virtualization features were enabled, no VM software was installed, and no Windows features or Defender settings were modified.** Execution halted cleanly before Sections 4–7.

---

## 3. Pre-Transfer Installer Verification

Verified `dist\Orbit-1.0.0-win-x64-setup.exe` directly on disk:

| Field | Observed Value |
|---|---|
| **Source Path** | `dist\Orbit-1.0.0-win-x64-setup.exe` |
| **File Size** | `170,633,956` bytes |
| **SHA-256** | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` |
| **Authenticode Status** | `NotSigned` *(expected to trigger Windows Defender SmartScreen "Unknown publisher" warning on clean Windows systems until `G-11` is resolved)* |
| **PE Metadata** | `ProductName: Orbit`, `FileVersion: 1.0.0`, `ProductVersion: 1.0.0` |
| **Transfer Method** | Not transferred (clean-machine environment unavailable) |

---

## 4. Clean-Machine Test Results Summary (Sections 4–7)

Because zero qualifying clean Windows 10/11 x64 environments are available, none of the clean-machine execution sections were started or falsely marked passed:

| Section | Check Area | Status | Notes |
|---|---|---|---|
| **§4** | Non-admin NSIS install, wizard, custom dir, Desktop/Start Menu shortcuts, Uninstall reg, SmartScreen capture | **`Not started`** (`Blocked` by `G-01`) | Deferred to clean Windows VM/Sandbox/PC. *(Dev-host NSIS check documented separately in `STEP_17_3_5` & `STEP_17_3_7`.)* |
| **§5** | First-launch renderer, SQLite external `userData`, migrations `1`–`20`, integrity, DPAPI `safeStorage`, single-instance, restart | **`Not started`** (`Blocked` by `G-01`) | Deferred to clean Windows VM/Sandbox/PC. |
| **§6A–D** | Clean-machine KB (TXT/DOCX/OCR/FTS5), Local AI, interactive UI Backup/Restore, cross-KB isolation, persistence | **`Not started`** (`Blocked` by `G-01`) | Deferred to clean Windows VM/Sandbox/PC. |
| **§7** | Windows uninstall, binary/shortcut/registry removal, `userData` retention, reinstall data continuity | **`Not started`** (`Blocked` by `G-01`) | Deferred to clean Windows VM/Sandbox/PC. |

---

## 5. Gate Dispositions, Limitations & Required User Actions

- **`G-01` (Clean-Machine Windows NSIS Installation):** **`Blocked`**
- **`G-02` (Clean-Machine Installed Runtime):** **`Not started`** *(Developer-host runtime remains `Passed`, explicitly separate from clean-machine certification)*
- **Security & Artifact Integrity:** Developer `%APPDATA%\local-first-ai-workspace`, Defender settings, `dist/` release artifacts, `package.json`/`package-lock.json` (`1.0.0`), and Git `HEAD` (`7624054662815cd592f48aa041f1e4be1c0115d6`, `0` staged) remain completely unchanged.
- **Prerequisite to Unblock `G-01` & `G-02`:** User must provide either:
  1. Administrator authorization to enable **Windows Sandbox** (if supported by host hardware/SLAT) or install a hypervisor + Windows 10/11 x64 VM image, **or**
  2. Access to a separate clean Windows 10/11 x64 PC without Node.js, npm, Git, VS Code, or repository tooling, then run the verified installer (`AAC7D231...`) following `STEP_17_3_11` / `STEP_17_5_4` §§4–8.
