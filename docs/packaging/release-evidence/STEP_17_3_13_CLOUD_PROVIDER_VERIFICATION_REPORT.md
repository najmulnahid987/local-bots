# Orbit — Step 17.3.13: Cloud Provider & BYOK Release Verification Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.13 (`G-06` Cloud Provider & BYOK Release Verification)  
**Target Release Candidate:** `dist/Orbit-1.0.0-win-x64-setup.exe` / `dist/win-unpacked/Orbit.exe` (`1.0.0`)  
**G-06 Status:** **`Blocked`** *(No valid cloud API key available in environment or supplied by operator; remote inference testing stopped in accordance with Step 17.3.13 §2 policy.)*

---

## 1. Preflight & Release Candidate Verification

- **Repository Root & Branch:** `<REPO_ROOT>` (`main`)
- **Official Release Version:** `1.0.0` (verified clean relative to `HEAD` after Step 17.3.12 reconciliation; `package.json` and `package-lock.json` unmodified)
- **Packaging Build Action:** None (`dist/` was **not** rebuilt or overwritten; all prior uncommitted Phase 17 files, release evidence reports, and `%APPDATA%\local-first-ai-workspace` were preserved untouched)

| Release Artifact | Size (Bytes) | Verified SHA-256 | Matches `SHA256SUMS.txt` / Step 17.3.7 & 17.3.12 |
|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | Yes |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | Yes |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | Yes |

---

## 2. Provider Selection & API Key Availability Check

Inspected Orbit's registered provider catalog and Main-process adapter implementations:

- **Shared Catalog (`src/shared/providers.ts`):** `SUPPORTED_PROVIDERS` / `ENABLED_PROVIDERS` define `7` cloud API-key adapters (`openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`) plus `1` local no-key adapter (`ollama`).
- **Main Adapter Directories (`src/main/providers/`):** `anthropic`, `google`, `groq`, `ollama`, `openai`, `openrouter`, `perplexity`, `provider-manager`, `xai`.
- **IPC Validation (`src/main/ipc/provider-validation.ts`):** `PROVIDER_ID_SCHEMA` strictly constrains provider IDs to `ENABLED_PROVIDERS` (`API_KEY_SCHEMA` enforces non-empty strings bounded to `500` characters).

Checked non-invasively (boolean presence only, never logging or reading secret values, and never accessing developer `%APPDATA%\local-first-ai-workspace`) whether any valid cloud API key was explicitly available:

| Key Source Checked | Result |
|---|---|
| `OPENAI_API_KEY` | Absent (`present=False`) |
| `ANTHROPIC_API_KEY` | Absent (`present=False`) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Absent (`present=False`) |
| `GOOGLE_API_KEY` | Absent (`present=False`) |
| `GEMINI_API_KEY` | Absent (`present=False`) |
| `GROQ_API_KEY` | Absent (`present=False`) |
| `XAI_API_KEY` | Absent (`present=False`) |
| `OPENROUTER_API_KEY` | Absent (`present=False`) |
| `PERPLEXITY_API_KEY` | Absent (`present=False`) |
| Repository `.env` file | Absent (`Test-Path .env -> False`) |
| Operator prompt input | None supplied |

**Decision per Step 17.3.13 §2:** Because zero valid cloud API keys are explicitly available, **no credential was generated, fabricated, or reused**, **remote provider inference testing was stopped**, and **release gate `G-06` remains `Blocked`**.

---

## 3. Credential Storage & Security Architecture Verification

Inspected the production BYOK execution path across [`src/main/providers/provider-manager/provider-manager-service.ts`](../../../src/main/providers/provider-manager/provider-manager-service.ts), [`src/main/ipc/provider-handlers.ts`](../../../src/main/ipc/provider-handlers.ts), and [`src/main/ipc/provider-validation.ts`](../../../src/main/ipc/provider-validation.ts):

1. **Key Validation Before Storage (`createConnection`):** Cloud provider connections run `adapter.testConnection(apiKey, targetModelId)` before calling `this.vault.store(apiKey)` and persisting metadata in SQLite `provider_connections`.
2. **DPAPI Encryption at Rest (`CredentialVault`):** API keys are encrypted in Main memory via Electron `safeStorage` (Windows DPAPI) to `<userData>\credentials\cred_<uuidv4>.enc`; SQLite stores only the opaque `credential_ref`.
3. **Renderer Secret Isolation:** `listConnections()` and `getConnection()` return safe `ProviderConnectionSummary` metadata (`hasCredential` boolean, zero `credential_ref` and zero plaintext key material). All provider IPC handlers verify caller frame (`validateIpcSender`) and sanitize errors via `formatIpcError` / `sanitizeErrorMessage`.
4. **No Silent Fallback to Local AI (`generateText` & `streamText`):** When a cloud connection has `status === 'revoked'`, missing `credentialRef`, or fails `this.vault.retrieve(connection.credentialRef)`, `ProviderManagerService` updates the connection status to `'error'` and immediately throws `CONNECTION_STATUS_ERROR` (`generateText`) or yields an `'error'` stream event with code `'AUTHENTICATION_FAILED'` (`streamText`). It never falls back to `ollama`.
5. **Packaged Runtime Evidence Separation:**
   - **Verified (`G-07`):** Packaged Windows DPAPI encryption, zero plaintext SQLite/disk storage, pre/post-upgrade restart retrieval, and corrupted/missing `.enc` negative handling passed in [`STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md`](./STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md) using an ephemeral synthetic credential.
   - **Verified (Local AI):** Local `ollama` (`qwen3.5:4b`) chat, RAG, citations, Agent tools, and restart persistence passed in [`STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md`](./STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md).
   - **Not Verified (`G-06`):** Live remote HTTPS authentication, model listing/chat, post-restart remote chat reuse, and remote auth-failure error UX against a real cloud endpoint remain unexecuted.

---

## 4. Remote Inference & Restart Persistence Results

| Verification Item | Status | Notes |
|---|---|---|
| Cloud provider & model tested | `Blocked` | None tested; no valid API key available. |
| Packaged runtime target | Inspected (`1.0.0`) | `dist\win-unpacked\Orbit.exe` (`F72916BA...`) / `dist\Orbit-1.0.0-win-x64-setup.exe` (`AAC7D231...`) unchanged. |
| Live remote inference (`Boot 1`) | `Blocked` | Stopped per §2; no mocked tests counted as remote verification. |
| Restart persistence live cloud request (`Boot 2`) | `Blocked` | Stopped per §2 (`G-07` DPAPI decryption across restart verified separately with synthetic credential). |
| Live remote invalid-key HTTP error UX | `Blocked` | Stopped per §2 (DPAPI local tamper/missing error paths verified in Step 17.3.9; no-Ollama fallback verified in `ProviderManagerService`). |
| Local AI (`Ollama`) regression | `Affected: None` | Zero code or binary changes made in Step 17.3.13. |

---

## 5. External Requirement & Unblock Procedure for `G-06`

To close release gate **`G-06`**:

1. Supply one temporary valid cloud API key (recommended: `OpenAI`, `Anthropic`, or `Google Gemini`) exclusively at runtime through the Orbit UI (`Settings -> Providers`). Never pass keys via CLI flags, commit them to source control, or record them in screenshots/logs.
2. Launch `dist\win-unpacked\Orbit.exe --user-data-dir="%TEMP%\orbit-17-3-13-byok-profile"` (leaving `%APPDATA%\local-first-ai-workspace` untouched).
3. Configure the provider connection via UI, execute **Test Connection**, select a supported model, create a Bot in an isolated test KB, send a live remote chat/RAG prompt, and confirm remote response success without Ollama running.
4. Close and restart `Orbit.exe` against the same `--user-data-dir`, send a second remote chat prompt without re-entering the key, and confirm success.
5. Verify `<isolated-profile>\credentials\cred_*.enc` exists, `provider_connections` contains only `credential_ref`, zero plaintext key hits exist across SQLite/logs/diagnostics, and invalid-credential testing returns a safe error without falling back to Ollama.
6. Revoke/delete the temporary API key with the cloud provider immediately after verification and remove the temporary profile directory.

---

## 6. Release Gate & Git Status Summary

- **Gate `G-06` Status:** **`Blocked`** (requires external valid BYOK cloud API key; blocks public production release and cloud-BYOK pilot scope, while DPAPI storage continuity `G-07` remains `Passed`).
- **Remaining Open Release Blockers:** Clean-machine Windows 10/11 x64 installation (`G-01`, clean-machine `G-02`), live cloud BYOK inference (`G-06`), publisher Authenticode code signing (`G-11`), live forward `021+` schema migration (`G-05` future release), and final release commit/tag (`G-13`).
- **`git status --short` (before/after Step 17.3.13 doc updates):** Only prior Phase 17 modified/untracked files plus `WINDOWS_RELEASE_CHECKLIST.md`, `RELEASE_READINESS_AND_MVP_HANDOFF.md`, and this report; `package.json`, `package-lock.json`, `src/**`, and `dist/**` are untouched.
