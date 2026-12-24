# Orbit — Step 17.3.8: In-Place Upgrade & User Data Preservation Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.8 (`G-05` In-Place Upgrade Compatibility & User Data Preservation)  
**Previous Build:** Step 17.2.5 (`C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe`)  
**Updated Release Candidate:** Step 17.3.7 (`dist\Orbit-1.0.0-win-x64-setup.exe`)  
**Outcome:** **PARTIAL** — In-place NSIS replacement (`1.0.0` -> `1.0.0`), identity/registry/shortcut continuity, zero duplicate records, full SQLite/KB/Bot/conversation/document/FTS5 preservation, and post-upgrade uninstall retention all **passed**; **version-increment (`1.0.0` -> `>1.0.0`) schema-migration upgrade** and **DPAPI cloud-credential upgrade continuity** remain untested because both available builds are version `1.0.0` and no cloud API key was configured.

---

## 1. Previous vs. New Installer Identity Comparison

Verified against `electron-builder.yml`, `src/main/user-data-path.ts`, VersionInfo, and ASAR contents (`package.json` + `out\main\index.js`):

| Identity Property | Step 17.2.5 Build | Step 17.3.7 Candidate | Compatible? |
|---|---|---|---|
| `appId` | `com.orbit.app` | `com.orbit.app` | Yes |
| `productName` | `Orbit` | `Orbit` | Yes |
| Windows Executable | `Orbit.exe` | `Orbit.exe` | Yes |
| Package Internal `name` | `local-first-ai-workspace` | `local-first-ai-workspace` | Yes |
| Package `version` | `1.0.0` | `1.0.0` *(same version)* | Partial (`1.0.0 -> 1.0.0`) |
| NSIS Install Mode / GUID | Per-user (`d430bd1e-579f-57eb-ad5a-d701aa36d75a`) | Per-user (`d430bd1e-579f-57eb-ad5a-d701aa36d75a`) | Yes |
| `deleteAppDataOnUninstall` | `false` | `false` | Yes |
| Legacy `userData` Path | `%APPDATA%\local-first-ai-workspace` | `%APPDATA%\local-first-ai-workspace` | Yes |

*(Zero `git diff` between `0323223` and working tree on `electron-builder.yml` and `src/main/user-data-path.ts`.)*

---

## 2. Installer & Artifact Hashes

| Role | File | Size (Bytes) | SHA-256 | Authenticode |
|---|---|---|---|---|
| Old Installer (17.2.5) | `%TEMP%\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe` | `170,597,826` | `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC` | `NotSigned` |
| Old `Orbit.exe` (17.2.5) | `%TEMP%\orbit-prev-release-17.2.5\Orbit.exe` | `246,372,352` | `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43` | `NotSigned` |
| Old `app.asar` (17.2.5) | `%TEMP%\orbit-prev-release-17.2.5\app.asar` | `63,440,078` | `0089E052AB9E4D143BA85FEC628B2AE5FAFA99EA723B8B201F7229BE61971CCA` | — |
| New Installer (17.3.7) | `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` |
| New `Orbit.exe` (17.3.7) | `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| New `app.asar` (17.3.7) | `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | — |

Both installer hashes matched their respective baselines (`STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md` and `SHA256SUMS.txt`).

---

## 3. Old-Version Installation Results (Step 17.2.5)

Installed `%TEMP%\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe` (`pid=16272`) interactively into isolated directory `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test` without UAC elevation (`&Run Orbit` unchecked before Finish, exit `0`):

- Installed `Orbit.exe` SHA-256: `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43` (exact match).
- Installed `resources\app.asar` SHA-256: `0089E052AB9E4D143BA85FEC628B2AE5FAFA99EA723B8B201F7229BE61971CCA` (exact match).
- Desktop `Orbit.lnk` and Start Menu `Orbit.lnk` created pointing to `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test\Orbit.exe`.
- HKCU Uninstall registry (`d430bd1e-579f-57eb-ad5a-d701aa36d75a`): `DisplayName: Orbit`, `DisplayVersion: 1.0.0`, `"C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test\Uninstall Orbit.exe" /currentuser`.

---

## 4. Test Data Created & Verified in Old Release

Launched old `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test\Orbit.exe` with isolated `--user-data-dir=C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-8-upgrade-profile` (`Boot 1 pid=15476` -> `Boot 2 pid=21896`):

- **Diagnostics & Migration Baseline:** `privacy.getStorageInfo()` confirmed exact isolated `userDataPath`, `encryptionAvailable: true` (`win32`), `foreignKeys: 1`, `journalMode: "wal"`, `[MIGRATIONS_COMPLETED]` (`appliedCount: 20` on Boot 1, `0` on Boot 2, `currentVersion: 20`), `integrity: healthy` (`violationsCount: 0`).
- **Pre-Upgrade Records Created:**
  - Knowledge Base: `Upgrade Preservation KB` (`id: 51646bb4-6487-4464-a3c1-1352053e103a`)
  - Bot: `Upgrade Persistence Bot` (`id: 48b32c4e-b205-47c7-a84d-09a3113b70a7`)
  - Conversation: `Upgrade Check Thread 1738` (`id: 67b4444c-7381-4b7f-9c83-246ced287c52`)
  - Imported TXT: `upgrade-preservation.txt` (`id: 5f70e683-fa21-43aa-8a61-63f20ce017fe`, marker `ORBIT_UPGRADE_PRESERVATION_1738`, fixture SHA-256 `6010708F9CF97B9FC0310332CC39485853BCCC59D4D3CD36D36CEA7C88EDC94F`, `status: "completed"`)
  - Imported DOCX: `upgrade-worker.docx` (`id: c19a82f2-1815-43ec-95e6-42074e1a33aa`, marker `ORBIT_UPGRADE_WORKER_1738`, fixture SHA-256 `3CCEC96207D753B360AB0C7BF89A9778B5E81AD8D9C73CDBF7375A6437A0F6A2`, `status: "completed"`)
- **Pre-Upgrade Boot 2 Verification:** `kbCount: 1`, `botCount: 1`, `conversationId` & title retained, `docCount: 2`, FTS5 searches returned `1` hit each, `integrity: healthy`, `databaseSizeBytes: 442,368`, profile `userDataStats`: `63` files / `7,817,561` bytes. Closed cleanly (`exitCode: 0`).

---

## 5. Actual In-Place Upgrade Behavior

Executed `dist\Orbit-1.0.0-win-x64-setup.exe` (`pid=18096`) **without** manually uninstalling Step 17.2.5:

- **Existing Installation Detection & Directory Pre-Population:** NSIS Screen 2 (`Choose Install Location`) automatically pre-populated `prePopulatedInstallDir: "C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test"` (instead of default `%LOCALAPPDATA%\Programs\Orbit`), recognizing the active `d430bd1e-579f-57eb-ad5a-d701aa36d75a` installation.
- **No Manual Uninstall Required / No UAC Prompt:** Clicking `Install` replaced the existing installation in place silently without requesting UAC elevation or blocking on a manual-uninstall prompt (`&Run Orbit` unchecked before Finish, `exitCode: 0`).

---

## 6. Post-Upgrade Artifact & Registry Verification

| Item | Verified Result |
|---|---|
| `Orbit.exe` SHA-256 | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` *(exact match to Step 17.3.7 RC)* |
| `resources\app.asar` SHA-256 | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` *(exact match to Step 17.3.7 RC)* |
| `Uninstall Orbit.exe` SHA-256 | `A73515B136E7FE030A62870719F96424D4112955F634F186048C7116B8701CB8` *(exact match to Step 17.3.7 uninstaller)* |
| Installed Directory | `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test` (`234` files, `603,168,864` bytes) |
| Desktop & Start Menu Shortcuts | Both `Orbit.lnk` valid (`targetExists: true`, `workDir: ...\Orbit-17.3.8-Upgrade-Test`) |
| HKCU Uninstall Registry | **Count = `1`** (`d430bd1e-579f-57eb-ad5a-d701aa36d75a`, `DisplayName: Orbit`, `DisplayVersion: 1.0.0`; zero duplicates or stale entries) |

---

## 7. Post-Upgrade Database, Security & Document Continuity (`Boot 3`)

Launched upgraded `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.8-Upgrade-Test\Orbit.exe` against the exact same `--user-data-dir=C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-8-upgrade-profile` (`Boot 3 pid=10084`):

- **Renderer & Sandbox:** `document.title === "Orbit"`, `#root` mounted (`1` child), `window.process === undefined`, `window.require === undefined`, `app:ping` `ok: true`, `encryptionAvailable: true` (`win32`).
- **SQLite & Migrations:** `[DATABASE_INITIALIZED]` (`foreignKeys: 1`, `journalMode: "wal"`, `synchronous: 2`), `[MIGRATIONS_COMPLETED]` (`appliedCount: 0`, `currentVersion: 20`), `diagnostics.runIntegrityCheck()` -> `status: "healthy"`, `violationsCount: 0`.
- **Preserved Records (Zero Duplicates):**
  - `kbCount: 1` (`51646bb4-6487-4464-a3c1-1352053e103a`, `"Upgrade Preservation KB"`)
  - `botCount: 1` (`48b32c4e-b205-47c7-a84d-09a3113b70a7`, `"Upgrade Persistence Bot"`)
  - `conversationCountForBot: 1` (`67b4444c-7381-4b7f-9c83-246ced287c52`, `"Upgrade Check Thread 1738"`)
  - `docCount: 2` (`c19a82f2-1815-43ec-95e6-42074e1a33aa` `upgrade-worker.docx`, `5f70e683-fa21-43aa-8a61-63f20ce017fe` `upgrade-preservation.txt`, both `"completed"`)
  - FTS5 Search: `ORBIT_UPGRADE_PRESERVATION_1738` -> `1` hit; `ORBIT_UPGRADE_WORKER_1738` -> `1` hit.

---

## 8. Post-Upgrade Restart Persistence (`Boot 4`)

Restarted upgraded `Orbit.exe` (`Boot 4 pid=13284`) on the same isolated profile:

- `kbCount: 1`, `botCount: 1`, `conversationId: 67b4444c-7381-4b7f-9c83-246ced287c52` (`Upgrade Check Thread 1738`), `docCount: 2`, `txtHits: 1`, `docxHits: 1`, `integrity: healthy` (`violationsCount: 0`), `exitCode: 0`.

---

## 9. Uninstallation & `userData` Preservation Results

Executed `Uninstall Orbit.exe /currentuser` interactively (`launcherPid=2764`):

- **Removal Verified:** `installDirExists: false`, `desktopLnkExists: false`, `startMenuLnkExists: false`, HKCU Orbit registry keys `[]`, `0` running `Orbit.exe` processes.
- **Isolated Upgrade Profile Retained:** `C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-8-upgrade-profile` intact (`63` files, `7,817,776` bytes, `database\app.sqlite` preserved).
- **Developer `userData` Untouched:** `%APPDATA%\local-first-ai-workspace` remained unchanged (`4,547` files, `876,554,990` bytes, `database\app.sqlite` `351,039,488` bytes at `2026-12-20T09:42:40.9551615Z`), with background dev `electron.exe` processes (`15780, 17952, 20452, 21936`) uninterrupted.

---

## 10. Exact Git Status

`git status --short` on `main` (`0323223`), uncommitted pending user approval:

```text
 M README.md
 M docs/packaging/WINDOWS_RELEASE_CHECKLIST.md
 M docs/packaging/release-evidence/SHA256SUMS.txt
 M src/main/agents/agent-tool-execution-regression.test.ts
 M src/main/agents/ai-sdk-tool-mapper.test.ts
 M src/main/ipc/provider-bridge.test.ts
 M src/main/packaging-config.test.ts
 M src/main/providers/ollama/ollama-adapter.ts
 M src/main/services/startup-reconciliation-service.ts
 M src/renderer/src/App.test.tsx
 M src/renderer/src/components/bots/BranchBotModal.tsx
 M src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx
 M vitest.config.ts
?? docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md
?? docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_8_UPGRADE_COMPATIBILITY_REPORT.md
```

---

## 11. Remaining `G-05` Limitations

1. **Same-Version Replacement Only (`1.0.0` -> `1.0.0`):** Because both builds report version `1.0.0` and share schema version `20`, this step **does not** prove version-increment upgrade behavior (`1.0.0` -> `1.0.1` / `1.1.0`) or live forward database migration execution across versions during an upgrade.
2. **DPAPI Cloud-Credential Upgrade Continuity Untested:** Because no cloud API key was available, survival of encrypted `credentials\cred_*.enc` entries across an in-place Orbit upgrade remains blocked under `G-06`/`G-07`.
3. **Developer-Host Scope & Legacy `com.electron.app` Separation:** Executed on the Windows 11 Pro x64 developer machine; legacy template builds (`com.electron.app`) remain separate NSIS identities and are still not guaranteed to upgrade cleanly in place.
