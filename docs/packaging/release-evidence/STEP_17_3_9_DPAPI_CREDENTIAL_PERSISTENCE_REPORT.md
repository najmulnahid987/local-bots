# Orbit — Step 17.3.9: DPAPI Credential Persistence & Upgrade Continuity Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.9 (`G-07` DPAPI Encryption, Restart & Same-Version Upgrade Continuity)  
**Installations Tested:** Step 17.2.5 (`%TEMP%\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe`) -> Step 17.3.7 (`dist\Orbit-1.0.0-win-x64-setup.exe`) in `%LOCALAPPDATA%\Programs\Orbit-17.3.9-Credential-Test`  
**Isolated Profile:** `%TEMP%\orbit-17-3-9-credential-profile` (`%APPDATA%\local-first-ai-workspace` untouched)  
**Authoritative Outcome:** **PASS** *(Developer Windows 11 Pro x64 host, same Windows user account; `safeStorage` DPAPI encryption, zero plaintext leakage, pre-upgrade restart, same-version `1.0.0 -> 1.0.0` in-place upgrade continuity, post-upgrade restart, negative failure modes, and post-uninstall preservation all passed. External clean-machine `G-01`/`G-02`, live cloud inference `G-06`, version-increment `>1.0.0` upgrade `G-05`, and code signing `G-11` remain open.)*

---

## 1. Repository & Artifact Preflight

- **Repository Root:** `<REPO_ROOT>` (`main` at `03232230e007b34f645ddd16d73da094c18b3213`)
- **Prior Modified & Untracked Files:** All Phase 17 changes and evidence reports (`STEP_17_3_1` through `STEP_17_3_8`) preserved untouched.
- **Verified Installer Artifacts:**
  - Step 17.2.5: `%TEMP%\orbit-prev-release-17.2.5\Orbit-1.0.0-win-x64-setup.exe` (`170,597,826` B, SHA-256 `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC`)
  - Step 17.3.7: `dist\Orbit-1.0.0-win-x64-setup.exe` (`170,633,956` B, SHA-256 `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`)
- **Developer `userData` Baseline:** `%APPDATA%\local-first-ai-workspace` (`4,546` files, `876,630,238` B, `database\app.sqlite` `351,039,488` B at `2026-12-20T09:42:40.9551615Z`).

---

## 2. Credential Implementation Inspected

Reviewed production Main-process modules before running tests:

- [`src/main/security/credential-vault/credential-vault.ts`](../../../src/main/security/credential-vault/credential-vault.ts) & [`adapter.ts`](../../../src/main/security/credential-vault/adapter.ts):
  - `CredentialVault` uses `DefaultSafeStorageAdapter` delegating to Electron `safeStorage.isAsyncEncryptionAvailable()`, `encryptStringAsync()`, and `decryptStringAsync()` (Windows DPAPI).
  - Encrypts credentials in memory and persists ciphertext via atomic `.tmp_` write + `fsync` + `rename` to `<userData>\credentials\cred_<uuidv4>.enc`.
  - Validates `cred_<uuidv4>` strictly (`isValidCredentialRef`) and blocks path traversal and weak Linux `basic_text` backends.
- [`src/main/providers/provider-manager/provider-manager-service.ts`](../../../src/main/providers/provider-manager/provider-manager-service.ts):
  - Normal `createConnection()` tests non-Ollama API keys against remote endpoints (`adapter.testConnection`) before calling `vault.store()` + `connectionRepo.create()`.
  - SQLite `provider_connections` stores only opaque `credential_ref` (`CHECK` constraint enforces non-null `credential_ref` for non-Ollama rows).
  - `initialize()` reconciles `<userData>\credentials\*.enc` against SQLite on every startup: removes orphaned `.enc` files and marks connections missing their `.enc` file as `status: 'error'`.
  - `testConnection()` retrieves decrypted credentials just-in-time in Main (`vault.retrieve`) and throws sanitized `CONNECTION_STATUS_ERROR` (`"Failed to retrieve credential: file missing or corrupted."`) if retrieval/decryption fails.
  - [`src/main/ipc/provider-handlers.ts`](../../../src/main/ipc/provider-handlers.ts) and [`ProviderConnectionSummary`](../../../src/shared/providers.ts) expose metadata (`id`, `providerId`, `label`, `status`, `authMode`, `hasCredential`, `availableModels`, timestamps) with zero credential retrieval IPC and zero `credential_ref` exposure to the Renderer.

---

## 3. Encryption Availability

Verified across both the production `CredentialVault` Main-process Electron (`44.10.2`) harness and packaged `Orbit.exe`:

- `vault.checkAvailability()`: `{ available: true, platform: "win32" }`
- `DefaultSafeStorageAdapter.isEncryptionAvailable()`: `true`
- `window.api.privacy.getStorageInfo()`: `{ platform: "win32", encryptionAvailable: true }`

---

## 4. Synthetic Credential Creation Method

Because `ProviderManagerService.createConnection()` executes a live remote `adapter.testConnection()` call before saving cloud keys (and Step 17.3.9 prohibits calling real provider APIs or using real keys), an ephemeral invalid synthetic test credential was generated strictly in parent memory at runtime (containing an invalid synthetic marker + random suffix, never written to logs, CLI arguments, database dumps, or reports) and persisted directly through Orbit's production `CredentialVault.store()` + `ProviderConnectionRepository.create()` + SQLite migration stack (`migrations 001–020`) against the isolated profile under the installed Step 17.2.5 environment.

---

## 5. Encryption & Storage Evidence (Pre-Upgrade)

- **Connection Record Created:** `id: 717a0814-88ff-4ceb-baf7-11a0b23eba79`, `provider_id: "openai"`, `label: "DPAPI Test Connection 1739"`, `auth_mode: "api_key"`, `status: "active"`.
- **SQLite Opaque Reference Only:** `rawDbRow.credential_ref = "cred_3cef18a6-c7cd-4e23-9708-974bd3a5b0ff"`.
- **Encrypted Disk Artifact:** `%TEMP%\orbit-17-3-9-credential-profile\credentials\cred_3cef18a6-c7cd-4e23-9708-974bd3a5b0ff.enc` (`91` bytes, `v10` DPAPI/OSCrypt encrypted payload prefix).
- **In-Memory Decryption Verification:** `vault.retrieve(credentialRef)` compared decrypted plaintext against expected SHA-256 + length (`booleanMatch: true`).
- **Plaintext Scan:** Full binary/UTF-8 scan across `%TEMP%\orbit-17-3-9-credential-profile` (including `app.sqlite`, `.enc`, logs, and Chromium storage) found **`0` plaintext matches** (`plaintextHitsCount: 0`).
- **Step 17.2.5 `Orbit.exe` `Boot 1` (`pid=10252`):**
  - `listConnections()` returned `1` `active` connection (`hasCredential: true`), exposing only safe DTO keys (`authMode`, `availableModels`, `createdAt`, `hasCredential`, `id`, `label`, `providerId`, `status`, `updatedAt`).
  - `secretInLogs: false`, `secretInRendererResult: false`, `integrity: healthy` (`violationsCount: 0`).

---

## 6. Restart Persistence Before Upgrade (`Boot 2`)

Restarted installed Step 17.2.5 `Orbit.exe` (`pid=2016`) on the same `--user-data-dir`, followed by Main-process `CredentialVault.retrieve()` verification:

- `[MIGRATIONS_COMPLETED]` (`appliedCount: 0`, `currentVersion: 20`), `[PROVIDER_SUBSYSTEM_INITIALIZED]` (`orphanCredentialsRemoved: 0`, `missingCredentialConnectionsMarkedError: 0`).
- `listConnections()` preserved `id: 717a0814-88ff-4ceb-baf7-11a0b23eba79`, `status: "active"`, `hasCredential: true`.
- `CredentialVault.verify`: `connectionCount: 1`, `credentialRef: "cred_3cef18a6-c7cd-4e23-9708-974bd3a5b0ff"`, `encExists: true`, `encSizeBytes: 91`, **`booleanMatch: true`**, `sqliteIntegrity: "ok"`, `foreignKeys: 1`, `plaintextHitsCount: 0`.

---

## 7. Same-Version In-Place Replacement Results

Executed `dist\Orbit-1.0.0-win-x64-setup.exe` (`pid=19304`) interactively without uninstalling Step 17.2.5:

- NSIS auto-detected and pre-populated `C:\Users\<LOCAL_USER>\AppData\Local\Programs\Orbit-17.3.9-Credential-Test`; replaced installation cleanly without UAC (`exitCode: 0`, `&Run Orbit` unchecked).
- Both builds report version `1.0.0` (same-version replacement, not a version-increment test).
- Post-upgrade binaries matched Step 17.3.7 RC checksums: `Orbit.exe` (`F72916BA...`), `resources\app.asar` (`57794A99...`), `Uninstall Orbit.exe` (`A73515B1...`).

---

## 8. Credential Retrieval After Upgrade (`Boot 3`)

Launched upgraded Step 17.3.7 `Orbit.exe` (`pid=22268`) against the same isolated profile:

- `encryptionAvailable: true`, `integrity: healthy` (`violationsCount: 0`), `[PROVIDER_SUBSYSTEM_INITIALIZED]` clean (`0` orphans, `0` error conversions).
- `listConnections()` preserved exact single record (`717a0814-88ff-4ceb-baf7-11a0b23eba79`, `status: "active"`, `hasCredential: true`, `secretInLogs: false`, `secretInRendererResult: false`).
- `CredentialVault.verify`: `credentialRef` unchanged (`cred_3cef18a6-c7cd-4e23-9708-974bd3a5b0ff`), `encSizeBytes: 91`, **`booleanMatch: true`**, `plaintextHitsCount: 0`.

---

## 9. Second Restart Persistence Results (`Boot 4`)

Restarted upgraded Step 17.3.7 `Orbit.exe` (`pid=20680`) again on the same isolated profile:

- `listConnections()` remained `active` (`hasCredential: true`), `integrity: healthy`, `secretInLogs: false`, `secretInRendererResult: false`.
- `CredentialVault.verify`: `connectionCount: 1`, `credentialRef` unchanged, `encExists: true`, `encSizeBytes: 91`, **`booleanMatch: true`**, `sqliteIntegrity: "ok"`, `foreignKeys: 1`, `plaintextHitsCount: 0`.

---

## 10. Negative & Failure-Handling Test Results (Disposable Profile Copies)

Executed exclusively on disposable copies under `%TEMP%\orbit-17-3-9-neg-*` (never mutating the main successful profile):

| Negative Scenario | Layer Tested | Observed Result |
|---|---|---|
| Invalid `credentialRef` (`../evil`, `not-a-valid-ref`, `cred_invalid`) | `CredentialVault` | Rejected with `InvalidCredentialRefError` (`INVALID_CREDENTIAL_REF`) before disk access |
| Missing `.enc` file | `CredentialVault` + Upgraded `Orbit.exe` (`pid=19752`) | `CredentialVault`: `CREDENTIAL_NOT_FOUND`; `Orbit.exe` startup reconciliation marked `status: "error"`, `hasCredential: false`; `testConnection` threw sanitized `CONNECTION_STATUS_ERROR` (`"Failed to retrieve credential: file missing or corrupted."`); app remained responsive (`ping: ok`, exit `0`) |
| Empty (`0`-byte) `.enc` file | `CredentialVault` | Rejected with `CorruptedCredentialFileError` (`CORRUPTED_CREDENTIAL_FILE`) |
| Corrupted `.enc` ciphertext bytes | `CredentialVault` + Upgraded `Orbit.exe` (`pid=13532`) | `CredentialVault`: `DECRYPTION_FAILURE`; `Orbit.exe` caught failure cleanly, updated connection `status: "error"`, returned sanitized `CONNECTION_STATUS_ERROR`, and stayed healthy (`ping: ok`, exit `0`) |
| SQLite `credential_ref = NULL` on non-Ollama row | SQLite schema | Hard-blocked at DB layer by `CHECK` constraint (`SQLITE_CONSTRAINT_CHECK`) |
| SQLite pointing to missing `cred_00000000-...-0999` | Upgraded `Orbit.exe` (`pid=22432`) | Startup reconciliation cleaned orphaned real `.enc` (`orphanCredentialsRemoved: 1`), marked row `status: "error"` (`missingCredentialConnectionsMarkedError: 1`), `testConnection` threw sanitized `CONNECTION_STATUS_ERROR`, `ping: ok`, exit `0` |
| DPAPI unavailable / decryption error | `CredentialVault` (`ISafeStorageAdapter` returning `false`/throwing) | `store()` threw `ENCRYPTION_UNAVAILABLE`; `retrieve()` threw `DECRYPTION_FAILURE` with zero plaintext/ciphertext exposure |

All negative tests verified `secretInLogs: false` and `secretInRendererResult: false`.

---

## 11. Uninstall & `userData` Preservation

Executed `Uninstall Orbit.exe /currentuser` (`launcherPid=12472`):

- `installDirExists: false`, `desktopLnkExists: false`, `startMenuLnkExists: false`, `0` Orbit processes.
- Main isolated test profile preserved (`61` files, `7,799,624` bytes; `database\app.sqlite` & `credentials\cred_3cef18a6-c7cd-4e23-9708-974bd3a5b0ff.enc` both intact).
- Developer `%APPDATA%\local-first-ai-workspace` remained untouched before vs. after (`4,546` files, `876,630,238` bytes, `app.sqlite` `351,039,488` bytes at `2026-12-20T09:42:40.9551615Z`).

---

## 12. Exact Git Status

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
?? docs/packaging/release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md
```

---

## 13. Remaining Limitations

1. **Live Cloud Provider API Inference (`G-06`) Remains Blocked:** No real cloud API key was entered or sent to external provider HTTPS endpoints.
2. **Version-Increment Upgrade (`G-05`) Remains Partial:** Both installers are `1.0.0`, so survival of credentials across a `>1.0.0` version-incremented upgrade with new migrations remains untested.
3. **Clean-Machine Environment (`G-01` / `G-02`) & Authenticode Signing (`G-11`) Remain Open:** Tested on the Windows 11 Pro x64 developer host under the same user account (Windows DPAPI user-bound protection).
