# Step 17.3.5 — NSIS Installation, Installed Runtime & Uninstall Verification Report

**Date:** 2026-12-21  
**Windows Host:** Microsoft Windows 11 Pro (`10.0.26300`, Build `26300`, 64-bit, `<LOCAL_HOST>\<LOCAL_USER>`, standard non-admin user)  
**Test Scope:** **Developer-Host Installed-Runtime Verification** (**NOT a clean-machine test** — host contains Node.js, npm, VS Code, Git, and the project repository).  
**Installer Artifact:** `dist/Orbit-1.0.0-win-x64-setup.exe` (`170,597,826` bytes, `NotSigned`, SHA-256 `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC`)  
**Installed Directory:** `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test`  
**Isolated Test Profile (`--user-data-dir`):** `%TEMP%\orbit-17-3-5-profile-2026-12-21T12-30-13-438Z`

---

## 1. Preflight & Existing `userData` Baseline

- Confirmed zero pre-existing Orbit installations at `%LOCALAPPDATA%\Programs\Orbit`, `%LOCALAPPDATA%\Programs\Orbit-17.3.5-Test`, Desktop `Orbit.lnk`, Start Menu `Orbit.lnk`, or `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\*`.
- Noted pre-existing developer `electron.exe` session (`PID 14784`, `npm run dev` on `%APPDATA%\local-first-ai-workspace`); left untouched throughout testing.
- Recorded `%APPDATA%\local-first-ai-workspace` pre-install baseline:
  - `FileCount`: `4,631`
  - `TotalBytes`: `871,170,091`
  - `database\app.sqlite`: `351,039,488` bytes, `LastWriteTimeUtc: 2026-12-20T09:42:40.9551615Z` *(locked by running dev `electron.exe`)*

---

## 2. Assisted NSIS Installation Results

Executed `dist/Orbit-1.0.0-win-x64-setup.exe` (`pid=8236`, standard user without UAC elevation):

1. **Screen 1 (`Orbit Setup`):** Assisted per-user options page (`Choose Installation Options`), advanced via `&Next >`.
2. **Screen 2 (`Choose Install Location`):** Default path `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit` (`Space required: 574.9 MB`), changed interactively to `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test`, clicked `&Install`.
3. **Screen 3 (`Installing`):** Extracted payload without errors or elevation prompts.
4. **Screen 4 (`Completing Orbit Setup`):** Verified `&Run Orbit` checkbox was checked by default (`defaultChecked=True`); unchecked `&Run Orbit` (`runCheckedAfterUncheck=0`) prior to clicking `&Finish` specifically to prevent launching against developer `%APPDATA%\local-first-ai-workspace`.
5. **Result:** Exited cleanly (`exitCode: 0`, `finished: True`).
6. **SmartScreen Note:** Launched from local trusted project directory without SmartScreen blocking; `Get-AuthenticodeSignature` confirmed `NotSigned` (SmartScreen / *"Unknown publisher"* warning remains expected for unsigned downloaded installers).

---

## 3. Shortcuts, Registry & Installed File Verification

- **Desktop Shortcut (`C:\Users\<LOCAL_USER>\Desktop\Orbit.lnk`):** `Exists=True`, `Target=C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\Orbit.exe` (`TargetExists=True`), `WorkDir=C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test`, `Icon=...\Orbit.exe,0`.
- **Start Menu Shortcut (`C:\Users\<LOCAL_USER>\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Orbit.lnk`):** `Exists=True`, `Target=C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\Orbit.exe` (`TargetExists=True`), `WorkDir=C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test`, `Icon=...\Orbit.exe,0`.
- **HKCU Uninstall Registry (`HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\d430bd1e-579f-57eb-ad5a-d701aa36d75a`):** `DisplayName: Orbit`, `DisplayVersion: 1.0.0`, `UninstallString: "C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\Uninstall Orbit.exe" /currentuser`, `NoModify: 1`, `NoRepair: 1`.
- **Installed Directory Contents (`234` files, `603,168,665` bytes):**
  - `Orbit.exe`: `246,372,352` bytes, PE Machine `0x8664` (`x64`), `ProductName: Orbit`, `ProductVersion: 1.0.0.0`, `InternalName: Orbit`, SHA-256 `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43`
  - `resources\app.asar`: `63,440,078` bytes, SHA-256 `0089E052AB9E4D143BA85FEC628B2AE5FAFA99EA723B8B201F7229BE61971CCA` (verified `out/main/index.js`, `out/main/docx-parser-worker.js`, `out/preload/index.js`, `out/renderer/index.html` inside ASAR)
  - `Uninstall Orbit.exe`: `272,714` bytes, SHA-256 `34B20112B8F40DE5D4B20642E7BB56F965FC1EEAC8C67957134606336B2C57DF`
  - `resources\app.asar.unpacked\node_modules\better-sqlite3\prebuilds\win32-x64.node` (`1,989,632` bytes)
  - `resources\app.asar.unpacked\node_modules\@napi-rs\canvas-win32-x64-msvc\skia.win32-x64-msvc.node` (`27,868,160` bytes)
  - `resources\bin\tesseract\tesseract.exe` (`1,867,784` bytes) + `55` DLLs; `resources\tessdata\eng.traineddata` (`4,113,088` B), `ben.traineddata` (`855,841` B); `resources\licenses\TESSERACT-LICENSE.txt` (`690` B).

---

## 4. Installed Runtime, Isolated `userData` & Focused Workflow Results

Launched `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\Orbit.exe --user-data-dir=<isolatedProfile>` (`Boot 1` `pid=3112`, `cwd = os.tmpdir()`, `ELECTRON_RUN_AS_NODE` unset):

- **Isolated `userData` Verification:** `privacy.getStorageInfo()` returned exact match for `%TEMP%\orbit-17-3-5-profile-2026-12-21T12-30-13-438Z` and `database\app.sqlite` (`encryptionAvailable: true`, `platform: "win32"`).
- **Security & SQLite Health:** `document.title === "Orbit"`, `#root` mounted (`1` child), `window.process === undefined`, `window.require === undefined`, `ping` succeeded, `[DATABASE_INITIALIZED]` (`foreignKeys: 1`, `journalMode: "wal"`, `synchronous: 2`), `[MIGRATIONS_COMPLETED]` (`appliedCount: 20`, `currentVersion: 20`), `diagnostics.runIntegrityCheck()` -> `status: "healthy"`, `violationsCount: 0`.
- **Focused Workflow:** Created KB `"Installed Runtime Test"`, navigated UI (`workspaceTitle: "Installed Runtime Test"`), created `"Installed Test Bot"`, imported `installed-runtime-test.txt` (`ORBIT_INSTALLED_1735`, `Lines 1–3`) and `installed-worker-check.docx` (`ORBIT_INSTALLED_WORKER_1735`, exercising installed `docx-parser-worker.js`), and verified FTS5 searches (`1` hit each). Exited cleanly (`exitCode: 0`).
- **Restart Persistence (`Boot 2`, `pid=15768`):** Relaunched installed `Orbit.exe` on same profile; `[MIGRATIONS_COMPLETED]` (`appliedCount: 0`, `currentVersion: 20`), KB, Bot, both documents, and `postRestartSearchHits: 1` persisted with `health: healthy`.
- **Installed Tesseract Probe:** Direct execution of installed `resources\bin\tesseract\tesseract.exe --version` with `TESSDATA_PREFIX` set to installed `resources\tessdata` returned `exitCode: 0` (`tesseract v5.5.3.20260724`, `leptonica-1.87.0`).

---

## 5. Single-Instance Verification

While installed `Orbit.exe` (`Boot 2`, `pid=15768`) was running against the isolated profile, launched a second instance of `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\Orbit.exe --user-data-dir=<same-profile>`:
- **Second Instance (`pid=20096`):** Exited cleanly with **`exitCode: 0`** in **`1439 ms`** without opening a duplicate window or SQLite connection.
- **Primary Instance (`pid=15768`):** Remained healthy and visible (`pingOk: true`, `title: "Orbit"`, `visibilityState: "visible"`), then exited cleanly (`exitCode: 0`).

---

## 6. Uninstallation & `userData` Preservation Results

Executed `"C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\Uninstall Orbit.exe" /currentuser` (`pid=21716`):
- **Wizard Progression & `PrintWindow` Screenshots:** `Welcome to Orbit Uninstall` (`&Next >`, `uninstall-screen-1.png`) -> `Uninstalling` (`Remove folder: C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test\`, `uninstall-screen-4.png`) -> `Completing Orbit Uninstall` (`&Finish`, `uninstall-screen-5.png`).
- **Post-Uninstall Verification:**
  - `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.5-Test` exists: `False`
  - Desktop `Orbit.lnk` exists: `False`
  - Start Menu `Orbit.lnk` exists: `False`
  - HKCU Uninstall registry entry `d430bd1e-579f-57eb-ad5a-d701aa36d75a`: removed
  - Running `Orbit.exe` processes: `0`
- **`%APPDATA%\local-first-ai-workspace` Before vs. After Comparison:**
  - Before: `FileCount=4,631`, `TotalBytes=871,170,091`, `database\app.sqlite` `Size=351,039,488`, `LastWriteTimeUtc=2026-12-20T09:42:40.9551615Z`
  - After: `FileCount=4,631`, `TotalBytes=871,170,091`, `database\app.sqlite` `Size=351,039,488`, `LastWriteTimeUtc=2026-12-20T09:42:40.9551615Z`, `CredentialsDirUtc=2026-12-20T04:57:37.0839834Z`, `DocumentsDirUtc=2026-12-19T06:19:40.1352212Z` — **100% preserved and unmodified**.
  - Isolated temporary profile `%TEMP%\orbit-17-3-5-profile-2026-12-21T12-30-13-438Z`: remained intact (`IsolatedTempProfileExists=True`) and distinct.

---

## 7. Remaining Untested / Blocked Scope

- **Clean Windows 10/11 x64 Environment (`G-01`, `G-02` clean-machine scope):** Not verified (host has Node.js, npm, VS Code, Git, and repo checkout).
- **Cloud API Key Inference & Restart DPAPI Decryption (`G-06`, `G-07`):** Blocked (no cloud API key).
- **Orbit-to-Orbit Upgrade (`G-05`) & Reinstall-Over-Existing-Test-Profile:** Not tested in Step 17.3.5.
