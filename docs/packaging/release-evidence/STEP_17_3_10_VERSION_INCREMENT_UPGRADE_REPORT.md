# Orbit — Step 17.3.10: Version-Incremented Upgrade & Migration Compatibility Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.10 (`G-05` Version-Incremented `1.0.0 -> 1.0.1` Upgrade & Migration Compatibility)  
**Previous Release (`1.0.0`):** `%TEMP%\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe`  
**Temporary Candidate (`1.0.1`):** `%TEMP%\orbit-17-3-10-release-candidate\Orbit-1.0.1-win-x64-setup.exe`  
**Official Repository Version Restored:** `1.0.0` (`package.json` & `package-lock.json` restored byte-for-byte; `dist/` `1.0.0` RC untouched)  
**Authoritative Outcome:** **PARTIAL** — Version-incremented `1.0.0 -> 1.0.1` NSIS in-place upgrade, runtime `1.0.1` identity, KB/Bot/conversation/TXT/DOCX/FTS5 preservation, DPAPI credential continuity across upgrade & restart, migration runner health (`currentVersion: 20`), migration tests (`30/30`), and post-upgrade uninstall retention all **passed**; **no new forward SQLite schema migration beyond version `20` existed in `1.0.1`**, so forward schema-migration execution across releases remains unexercised.

---

## 1. Initial Repository Status

- **Repository Root:** `<REPO_ROOT>`
- **Branch / Base Commit:** `main` at `03232230e007b34f645ddd16d73da094c18b3213`
- **Safety Check:** Preserved all prior Phase 17 working-tree edits, untracked evidence reports (`STEP_17_3_1` through `STEP_17_3_9`), `dist/` `1.0.0` artifacts, and `%APPDATA%\local-first-ai-workspace`.

---

## 2. Original & Temporary Version Metadata

- **Original Official Version (`package.json` & `package-lock.json`):** `1.0.0` (`name: "local-first-ai-workspace"`).
- **Temporary Candidate Version:** `1.0.1` (`package.json` `"version"` and `package-lock.json` root `"version"` / `packages[""].version` only; dependencies untouched).
- **Preserved Packaging Identity (`electron-builder.yml`):** `appId: com.orbit.app`, `productName: Orbit`, `win.executableName: Orbit`, `deleteAppDataOnUninstall: false`, per-user NSIS target `x64`, pinned legacy `userData` path `%APPDATA%\local-first-ai-workspace`.

---

## 3. Original File Hashes & Byte-for-Byte Restoration Verification

Original `package.json` and `package-lock.json` were backed up outside the repository at `%TEMP%\orbit-17-3-10-pkg-backup\` prior to bumping to `1.0.1`, and restored byte-for-byte after testing completed:

| File | Size (Bytes) | Original SHA-256 | Restored SHA-256 | Match? |
|---|---|---|---|---|
| `package.json` | `2,794` | `A2D8E79DD794E905233352EEA4EAECC9D87396226D29BEA1C676CEEAF817AC2F` | `A2D8E79DD794E905233352EEA4EAECC9D87396226D29BEA1C676CEEAF817AC2F` | **100% Exact** |
| `package-lock.json` | `412,080` | `B6F0B12F6C925E0051685CC266C8C10E17DA75E768229D66D40B3503C2FDDDE9` | `B6F0B12F6C925E0051685CC266C8C10E17DA75E768229D66D40B3503C2FDDDE9` | **100% Exact** |
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | **Unchanged** |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | **Unchanged** |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | **Unchanged** |

After restoring `package.json` and `package-lock.json`, `npm run build` exited `0` (`RESTORED_BUILD_EXIT=0`) so `out/` aligns with `1.0.0`.

---

## 4. Previous `1.0.0` Installer Hashes

- **Installer:** `C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe`
  - Size: `170,597,826` bytes
  - SHA-256: `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC` (`NotSigned`)
- **Installed `1.0.0` `Orbit.exe`:** `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43` (`FileVersion: 1.0.0`)
- **Installed `1.0.0` `resources\app.asar`:** `0089E052AB9E4D143BA85FEC628B2AE5FAFA99EA723B8B201F7229BE61971CCA`

---

## 5. Temporary `1.0.1` Candidate Artifacts & Hashes (Preserved Outside Repo)

Stored at `C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-10-release-candidate\`:

| Artifact (`1.0.1`) | Size (Bytes) | Version / Product | SHA-256 | Authenticode |
|---|---|---|---|---|
| `Orbit-1.0.1-win-x64-setup.exe` | `170,634,053` | `Orbit` `1.0.1` (`fileVer=1.0.1`) | `777278196B2AF95FE4612D1593DFAE9C612D42D04574A61D0A2EE9BFD8E5564A` | `NotSigned` |
| `win-unpacked\Orbit.exe` | `246,372,352` | `Orbit` `1.0.1.0` (`fileVer=1.0.1`) | `E30556568EA700A0A90F54B2E65A0B38AFCD402160A9EF1CFB09A31E86090F8B` | `NotSigned` |
| `win-unpacked\resources\app.asar` | `63,440,258` | `local-first-ai-workspace` `1.0.1` | `507870C2FED4FDB22CED3B7E010171BECC1ACB55993ECBA5C184177933DBF367` | — |

---

## 6. Build Command & Environment (`1.0.1`)

- **Command:** `npm run build` followed by `npx electron-builder --win --config.directories.output="C:\Users\<LOCAL_USER>\AppData\Local\Temp\orbit-17-3-10-release-candidate"`
- **Build Window (UTC):** `2026-12-22T12:03:54.7863220Z` -> `2026-12-22T12:06:00.4670252Z` (`2m6s`, **Exit `0`**)
- **Toolchain:** Windows `10.0.26300` (x64), Node `v24.21.0`, Electron `44.10.2`, `electron-builder` `26.18.0`, `npmRebuild: false`.

---

## 7. Initial `1.0.0` Installation Results

Installed Step 17.2.5 `1.0.0` (`pid=11060`) interactively into `%LOCALAPPDATA%\Programs\Orbit-17.3.10-Upgrade-Test` without UAC (`&Run Orbit` unchecked, `exitCode: 0`):

- Installed `Orbit.exe` (`F97FB19B...`, `1.0.0.0`) and `app.asar` (`0089E052...`).
- Desktop `Orbit.lnk` and Start Menu `Orbit.lnk` pointing to `%LOCALAPPDATA%\Programs\Orbit-17.3.10-Upgrade-Test\Orbit.exe`.
- HKCU Uninstall `d430bd1e-579f-57eb-ad5a-d701aa36d75a`: `DisplayName: Orbit`, `DisplayVersion: 1.0.0`.

---

## 8. Test Data Created Before Upgrade (`1.0.0`)

Using isolated profile `%TEMP%\orbit-17-3-10-upgrade-profile` (`Boot 1 pid=16576` -> `Boot 2 pid=7312`, `userAgent: local-first-ai-workspace/1.0.0`):

- **Synthetic Credential:** Ephemeral invalid credential stored via production `CredentialVault` + `ProviderConnectionRepository` (`id: 10a9c392-0df7-4397-a7b3-6413e2e0e484`, `provider_id: "openai"`, opaque `credential_ref: "cred_fb5767bd-bc0c-4705-b921-01ce1149a8d5"`, `.enc` `70` bytes `v10`, `booleanMatch: true`, `plaintextHitsCount: 0`).
- **Knowledge Base & Bot:** `Upgrade 17310 KB` (`ae6c1f10-3286-4534-a1a0-162d50441f2c`), `Upgrade 17310 Bot` (`3d3f9527-8778-4a1f-8476-3d1b6891f0a2`).
- **Conversation:** `Upgrade Check Thread 17310` (`383419ef-9573-43cb-b555-9bc4d97a4927`).
- **Documents & FTS5:** `upgrade-17310.txt` (`edbd5187-2c0b-4eac-97be-63e8c3c7971e`, marker `ORBIT_VERSION_UPGRADE_17310`, `status: "completed"`) and `upgrade-worker-17310.docx` (`aa1753b9-738d-4273-b2c3-e6d822a1d96d`, marker `ORBIT_VERSION_UPGRADE_WORKER_17310`, `status: "completed"`).
- **Pre-Upgrade Restart (`Boot 2`):** `kbCount: 1`, `botCount: 1`, `docCount: 2`, FTS5 `1` hit each, `connections: 1 active`, `integrity: healthy`, `currentVersion: 20`, DPAPI `booleanMatch: true`, profile `64` files / `8,903,098` bytes.

---

## 9. Actual `1.0.0 -> 1.0.1` In-Place NSIS Upgrade Results

Launched `Orbit-1.0.1-win-x64-setup.exe` (`pid=23708`) directly without uninstalling `1.0.0`:

- Wizard Screen 1 displayed `"Orbit 1.0.1"`; Screen 2 (`Choose Install Location`) automatically pre-populated `prePopulatedDir: "C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.10-Upgrade-Test"`.
- Completed replacement in place without UAC elevation (`&Run Orbit` unchecked, `exitCode: 0`).
- Zero duplicate installations or manual-uninstall prompts.

---

## 10. Post-Upgrade Artifact Identity & Hashes (`1.0.1`)

- `Orbit.exe` SHA-256: `E30556568EA700A0A90F54B2E65A0B38AFCD402160A9EF1CFB09A31E86090F8B` (`FileVersion: 1.0.1`, `ProductVersion: 1.0.1.0`, `ProductName: Orbit` — exact match to `1.0.1` candidate).
- `resources\app.asar` SHA-256: `507870C2FED4FDB22CED3B7E010171BECC1ACB55993ECBA5C184177933DBF367` (exact match to `1.0.1` candidate).
- HKCU Uninstall Registry: **Count = `1`** (`d430bd1e-579f-57eb-ad5a-d701aa36d75a`, `DisplayName: Orbit`, **`DisplayVersion: 1.0.1`**).
- Desktop & Start Menu `Orbit.lnk` remained valid (`targetExists: true`).

---

## 11. Database, Continuity & Migration Results (`1.0.1` `Boot 3`, `pid=16676`)

- **Runtime Version & Security:** `navigator.userAgent` and CDP `/json/version` reported **`local-first-ai-workspace/1.0.1`**, `title: "Orbit"`, `#root` mounted (`1` child), `hasProcess: false`, `hasRequire: false`, `encryptionAvailable: true` (`win32`).
- **Database & Migrations:** `[DATABASE_INITIALIZED]` (`foreignKeys: 1`, `journalMode: "wal"`, `synchronous: 2`), `[MIGRATIONS_COMPLETED]` (`appliedCount: 0`, `currentVersion: 20` — no migrations downgraded, repeated, or skipped), `diagnostics.runIntegrityCheck()` -> `status: "healthy"` (`violationsCount: 0`).
  - *Forward Migration Scope Note:* Because temporary build `1.0.1` intentionally added **no new SQLite schema migration beyond version `20`**, this step verifies `1.0.0 -> 1.0.1` application upgrade compatibility across matching schema `v20` and does **not** exercise a live forward `v20 -> v21` schema migration.
- **Migration Test Suite (`npm`/`vitest`):** Executed `src/main/database/migrations.test.ts` (`25/25`) and `src/main/services/database-integrity-service.test.ts` (`5/5`) -> **`2/2` files, `30/30` tests passed** (`MIG_TEST_EXIT=0`).
- **Data Continuity (Zero Duplicates):** `kbCount: 1` (`ae6c1f10-...`, `Upgrade 17310 KB`), `botCount: 1` (`3d3f9527-...`, `Upgrade 17310 Bot`), `conversationCountForBot: 1` (`383419ef-...`, `Upgrade Check Thread 17310`), `docCount: 2` (`edbd5187-...`, `aa1753b9-...`, both `completed`), `txtHits: 1`, `docxHits: 1`.

---

## 12. Credential Persistence Results (`1.0.1` `Boot 3`)

- `listConnections()` preserved `1` active connection (`10a9c392-0df7-4397-a7b3-6413e2e0e484`, `hasCredential: true`, `secretInLogs: false`, `secretInResult: false`).
- `CredentialVault.verify`: `credentialRef` unchanged (`cred_fb5767bd-bc0c-4705-b921-01ce1149a8d5`), `encExists: true`, `encSizeBytes: 70`, **`booleanMatch: true`**, `plaintextHitsCount: 0`.

---

## 13. Post-Upgrade Restart Verification (`1.0.1` `Boot 4`, `pid=13164`)

- `userAgent`: `local-first-ai-workspace/1.0.1`, `integrity: healthy`, `currentVersion: 20`.
- `kbCount: 1`, `botCount: 1`, `conversationId: 383419ef-...` (`Upgrade Check Thread 17310`), `docCount: 2`, `txtHits: 1`, `docxHits: 1`, `connections: 1 active` (`hasCredential: true`).
- `CredentialVault.verify`: **`booleanMatch: true`**, `sqliteIntegrity: "ok"`, `foreignKeys: 1`, `plaintextHitsCount: 0`.

---

## 14. Uninstall & `userData` Preservation

Executed `Uninstall Orbit.exe /currentuser` (`launcherPid=11060`):

- `installDirExists: false`, `desktopLnkExists: false`, `startMenuLnkExists: false`, HKCU Orbit registry removed, `0` Orbit processes running.
- Isolated profile `%TEMP%\orbit-17-3-10-upgrade-profile` intact (`64` files, `8,903,315` bytes; `database\app.sqlite` and `credentials\cred_fb5767bd-bc0c-4705-b921-01ce1149a8d5.enc` both retained).
- Developer `%APPDATA%\local-first-ai-workspace` remained untouched (`4,546` files, `876,630,238` bytes, `app.sqlite` `351,039,488` bytes at `2026-12-20T09:42:40.9551615Z`).

---

## 15. Remaining Limitations

1. **Forward Schema Migration During Live Upgrade (`v20 -> v21+`) Untested:** Because `1.0.1` contains no new schema change beyond `v20`, live forward migration execution on an upgraded Orbit release will need verification when an actual post-`1.0.0` release introduces migration `021+`.
2. **External Gates Unchanged:** Clean-machine `G-01` / `G-02`, live cloud inference `G-06`, Authenticode code signing `G-11`, and final commit/tag `G-13` remain open. Public Production remains **NO-GO**.

---

## 16. Exact Final Git Status

`git status --short` on `main` (`0323223`), uncommitted pending user approval (`package.json` & `package-lock.json` clean at `1.0.0`):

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
?? docs/packaging/release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md
```
