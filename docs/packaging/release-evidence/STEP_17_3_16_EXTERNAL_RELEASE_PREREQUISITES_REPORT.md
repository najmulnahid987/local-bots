# Orbit — Step 17.3.16: External Release Prerequisites & Signing Workflow Preparation

**Date:** 2026-12-23  
**Step:** Phase 17.3.16 (External Release Blockers & Signing Runbook Preparation)  
**Target Release Candidate:** `dist/Orbit-1.0.0-win-x64-setup.exe` / `dist/win-unpacked/Orbit.exe` (`1.0.0`)  
**Scope:** Planning and preparation only. No certificates were purchased, no artifacts were signed or rebuilt, no API keys were generated, and no blocked external gates were marked passed.

---

## 1. Preflight & Official Release Candidate Integrity

- **Repository Root & Branch:** `<REPO_ROOT>` (`main` at `0323223`)
- **Version Consistency:** `package.json` = `1.0.0`, `package-lock.json` = `1.0.0` (verified clean relative to `HEAD`)
- **Staged Changes:** None (`git diff --cached --name-only` empty)
- **Secret Scan Across Release Evidence (`docs/packaging/`):** `0` matches (`secretPatternHits=0`)
- **Official `dist/` Artifacts Unchanged (No Rebuild / No Signing Executed):**

| Official Release Artifact | Size (Bytes) | Verified SHA-256 (Matches `SHA256SUMS.txt` / Step 17.3.7) | Authenticode Status |
|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | N/A |

Reviewed prior release gates across Steps 17.3.11–17.3.15, [`WINDOWS_RELEASE_CHECKLIST.md`](../WINDOWS_RELEASE_CHECKLIST.md), and [`RELEASE_READINESS_AND_MVP_HANDOFF.md`](../RELEASE_READINESS_AND_MVP_HANDOFF.md).

---

## 2. `G-11` — Windows Authenticode Code-Signing Plan & Runbook

### 2.1 Verified Industry & Tooling Constraints
- **CA/B Forum Hardware Key Requirement (Effective June 1, 2023):** Publicly trusted code-signing private keys (both OV/IV and EV) must reside on FIPS 140-2 Level 2 (or Common Criteria EAL 4+) hardware tokens, HSMs, or certified cloud HSMs; exportable `.pfx`/`.p12` software certificates are no longer issued for public trust, and maximum certificate validity is capped (`460` days). Self-signed certificates are **not** acceptable for public Windows distribution.
- **Installed Packaging Schema (`electron-builder` `26.18.0` / `app-builder-lib/out/options/winOptions.d.ts`):** Supports `win.azureSignOptions` (`WindowsAzureSigningConfiguration`) **or** `win.signtoolOptions` (`WindowsSigntoolConfiguration` — supports `certificateSubjectName`, `certificateSha1`, `sign` custom handler, `signingHashAlgorithms: ['sha256']`, and `rfc3161TimeStampServer`), plus `win.signExts` for any extra extensions. (Note: `electron-builder` v27+ unified `win.sign` object syntax does **not** match installed v26.18.0.)

### 2.2 Practical Authenticode Options for Individual Developers or Small Publishers

| Option | Identity & Administrative Requirements | Hardware / Account Needs | Cost Structure | `electron-builder` (`26.18.0`) Integration |
|---|---|---|---|---|
| **A. Microsoft Azure Artifact Signing** *(formerly Trusted Signing)* | Verified Microsoft identity validation: Microsoft Learn restricts **Public Trust individual developer** validation to **US and Canada**, and **Public Trust organization** validation to specific supported countries. Publisher must confirm regional/entity eligibility directly before choosing. | Azure subscription, Entra ID service principal (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`), Trusted Signing Account + Certificate Profile. No physical USB token needed. | Recurring Azure service / signing usage subscription (distinct from per-year CA certificate retail). Verify current pricing & country eligibility on Microsoft Azure. | Native via `win.azureSignOptions` (`publisherName`, `endpoint`, `codeSigningAccountName`, `certificateProfileName`, default `timestampRfc3161: http://timestamp.acs.microsoft.com`). |
| **B. Traditional CA Individual / Standard OV with FIPS USB Token** *(e.g., Certum, SSL.com, Sectigo, DigiCert)* | **Individual Validation (IV / Personal OV):** Government ID & address verification; displays personal legal name on Windows. **Organization / EV:** Requires legal business registration. EV builds immediate SmartScreen reputation; IV/OV accumulates SmartScreen reputation over time. | Physical FIPS 140-2 Level 2 USB token shipped by CA (plus vendor driver/minidriver on a **Windows** build host), **or** self-supplied compliant hardware token where supported. Cannot sign from headless Linux runners without cloud HSM. | Annual/multi-year CA certificate fee + identity validation + physical USB token/shipping hardware fee (verify vendor availability/shipping directly). | `win.signtoolOptions` on Windows (`certificateSubjectName` / `certificateSha1`, `signingHashAlgorithms: ["sha256"]`, `rfc3161TimeStampServer: "http://timestamp.digicert.com"`), with Windows cert store prompt or token middleware. |
| **C. Traditional CA Cloud HSM / Remote Signing** *(e.g., SSL.com eSigner, Certum SimplySign, DigiCert Software Trust Manager, or CI gateway such as SignPath)* | Same CA identity validation (IV/OV or registered business EV) as Option B. | CA cloud-signing account / API credentials or TOTP secret, managed remotely without local USB hardware attached to CI runners. | CA certificate fee **plus** recurring cloud HSM / remote-signing service tier (verify vendor plans). | Custom Node signing script referenced via `win.signtoolOptions.sign` calling the CA's CLI (`CodeSignTool`, etc.) + SHA-256 + RFC 3161 timestamping; CI stores secrets outside Git. |

### 2.3 Secure Signing Runbook (To Execute Only When Publisher Certificate Is Provisioned)

1. **Provision Certificate & Publisher Identity:** Complete CA or Azure Artifact Signing identity verification; record exact certificate `Subject` / `CN` (`publisherName`) and Confirm EKU `1.3.6.1.5.5.7.3.3`.
2. **Private-Key Custody Rules:** Keep private keys strictly inside the FIPS hardware token, Windows certificate store backed by hardware KSP, or cloud HSM. **Never** commit `.pfx`, `.p12`, PINs, or `AZURE_CLIENT_SECRET` / `CSC_KEY_PASSWORD` to Git, logs, or `docs/`.
3. **Configure Signing Environment & `electron-builder.yml`:**
   - Install Windows SDK `signtool.exe` (or use `node_modules\@electron\windows-sign\vendor\signtool.exe` / CA CLI) if using Option B/C.
   - Configure either `win.azureSignOptions` (Option A) or `win.signtoolOptions` (`signingHashAlgorithms: ["sha256"]`, `rfc3161TimeStampServer`, `publisherName`, plus `certificateSubjectName` / `certificateSha1` or custom `sign` script) in `electron-builder.yml`.
   - Consider `win.signExts` if publisher policy requires signing unpacked native `.node` binaries (`better_sqlite3.node`, `skia.win32-x64-msvc.node`) in addition to `.exe`.
   - Supply token PIN or cloud signing credentials (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, etc.) solely via ephemeral shell/CI secret variables.
4. **Build & Dual-Target Sign:** Run `npm run build && npm run build:win` so `electron-builder` signs **both** `dist/win-unpacked/Orbit.exe` (before NSIS packing) and the final `dist/Orbit-1.0.0-win-x64-setup.exe` with SHA-256 + RFC 3161 timestamp (`http://timestamp.digicert.com` or `http://timestamp.acs.microsoft.com`).
5. **Verify Signatures & Timestamps:**
   - Run `signtool verify /pa /all "dist\win-unpacked\Orbit.exe"` and `signtool verify /pa /all "dist\Orbit-1.0.0-win-x64-setup.exe"`.
   - Run PowerShell `Get-AuthenticodeSignature` on both executables and confirm `Status: Valid`, expected `SignerCertificate.Subject`, and `TimeStamperCertificate` populated.
6. **Update Checksums & Re-Test Clean Machine:**
   - Regenerate `docs/packaging/release-evidence/SHA256SUMS.txt` (`Orbit-1.0.0-win-x64-setup.exe`, `Orbit.exe`, and `app.asar`).
   - Repeat clean-machine installation & launch (`G-01`/`G-02`) to verify signed publisher identity and SmartScreen behavior before public distribution.

---

## 3. `G-01` / `G-02` — Clean Windows 10/11 x64 Environment Plan

Developer-host tests (`Steps 17.3.5, 17.3.7, 17.3.8, 17.3.9, 17.3.10`) remain classified as **developer-host runtime verification** and do **not** satisfy `G-01` / clean-machine `G-02`. Retains [`STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md) & [`STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md`](./STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md).

| Option | Prerequisites & Admin Permissions | Strengths & Limitations | Execution Checklist |
|---|---|---|---|
| **1. Windows Sandbox** *(Preferred fast option if hardware supports virtualization)* | Windows 10/11 Pro/Enterprise; BIOS/UEFI virtualization enabled; **one-time Administrator approval** to enable `Containers-DisposableClientVM`. Runs non-interactively once enabled. | Clean Windows image with zero Node/npm/VS Code/Orbit state. **Limitation:** Ephemeral — rebooting inside Sandbox discards state, so restart-persistence checks must close/relaunch `Orbit.exe` within the same session (and uninstall/reinstall within the same session). | Enable feature -> launch Windows Sandbox -> copy only `Orbit-1.0.0-win-x64-setup.exe` + synthetic test docs -> verify SHA-256 -> run `STEP_17_3_1` / `STEP_17_3_11` steps `1`–`5`. |
| **2. Dedicated Windows 10/11 x64 VM** *(Hyper-V / VirtualBox / VMware)* | Hypervisor software/feature + **Administrator privileges** to install/enable + Windows 10/11 x64 ISO + sufficient RAM/disk (`4+ GB` RAM, `40+ GB` disk). | **Highest fidelity:** Supports real OS reboots, clean snapshots, and creating a non-admin standard user account. Slower setup/download footprint. | Create fresh Win 10/11 x64 VM with standard user -> verify no dev tools -> snapshot -> run `STEP_17_3_11` §3–§9 completely. |
| **3. Separate Clean Physical Windows 10/11 x64 PC** | Access to another Windows 10/11 x64 PC with a standard user account and no dev tools (`node`, `npm`, `git`, `code` absent). | Zero host virtualization changes needed; authentic end-user hardware/Defender environment. Harder to snapshot/reset cleanly after test. | Confirm clean preflight -> transfer `Orbit-1.0.0-win-x64-setup.exe` -> verify SHA-256 -> run `STEP_17_3_11` §3–§9 cleanly. |
| **4. Disposable Standard Windows User Account on Same Host** *(Limited Secondary Fallback Only)* | **Administrator approval** to create a fresh local standard user; **strict audit** confirming no machine-wide `Node.js`/`npm`/`Git`/`VS Code` in system `PATH` or `Program Files`. | **Major Limitation:** Shares OS, registry `HKLM`, and system `Program Files` with the dev host. On this host, any machine-wide tool availability disqualifies it as a clean-machine substitute. | Only use as a secondary per-user profile test if system-wide dev tools are proven inaccessible; never substitute for Option 1–3 for public release sign-off. |

---

## 4. `G-06` — Minimal Real Cloud Provider Verification Plan

Supported cloud adapters: `openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`. Execute strictly by human operator at verification time using a **temporary low-limit API key** (never share keys in prompts, CLI flags, `.env`, logs, screenshots, or Git):

1. **Key Provisioning:** Generate one temporary, usage-capped API key in the chosen provider's console (e.g., OpenAI or Google Gemini).
2. **Isolated Launch:** Stop any local Ollama test interference if testing fallback refusal, and launch `dist\win-unpacked\Orbit.exe --user-data-dir="%TEMP%\orbit-17-3-16-byok-verify"` (or installed `Orbit.exe` with the same `--user-data-dir`, preserving `%APPDATA%\local-first-ai-workspace`).
3. **UI Configuration & Connection Test:** Open **Settings -> Providers**, add the chosen provider, paste the temporary key into the masked UI field, click **Test Connection** -> verify `active` status and available models list.
4. **Live Chat & RAG Inference (`Boot 1`):** Select a supported cloud model, create a test KB + Bot, import a synthetic marker `.txt`, send a grounded remote chat prompt, and verify a real remote response is returned with zero Ollama dependency.
5. **Restart Persistence (`Boot 2`):** Close Orbit completely, relaunch against the exact same `--user-data-dir` under the same Windows user account, send a second chat message **without re-entering the key**, and confirm success. Verify `<isolated-profile>\credentials\cred_*.enc` exists, SQLite `provider_connections` holds only opaque `credential_ref`, and logs/diagnostics contain zero plaintext key substrings.
6. **Invalid-Key Failure Check:** Create a disposable invalid connection or revoke/corrupt the temporary test key in the provider dashboard and verify Orbit returns an actionable, sanitized authentication error with **no silent fallback to Ollama**.
7. **Post-Test Revocation & Cleanup:** Immediately **revoke/delete the temporary API key** in the provider console and delete `%TEMP%\orbit-17-3-16-byok-verify`.

---

## 5. `G-13` — Final Source-Control Preparation

### 5.1 Current Working-Tree Audit (Unstaged & Untracked Only — Zero Staged Files)
- **Modified Source, Tests & Build Config (`10` files):**
  - `src/main/agents/agent-tool-execution-regression.test.ts`
  - `src/main/agents/ai-sdk-tool-mapper.test.ts`
  - `src/main/ipc/provider-bridge.test.ts`
  - `src/main/packaging-config.test.ts`
  - `src/main/providers/ollama/ollama-adapter.ts`
  - `src/main/services/startup-reconciliation-service.ts`
  - `src/renderer/src/App.test.tsx`
  - `src/renderer/src/components/bots/BranchBotModal.tsx`
  - `src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx`
  - `vitest.config.ts`
- **Modified Docs & Manifest (`3` files):**
  - `README.md`, `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `docs/packaging/release-evidence/SHA256SUMS.txt`
- **Untracked Release Docs & Evidence (`16` files including this report):**
  - `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`
  - `docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md` through `STEP_17_3_16_EXTERNAL_RELEASE_PREREQUISITES_REPORT.md` (with `17.3.3` consolidated into `RELEASE_READINESS_AND_MVP_HANDOFF.md`)
- **Excluded Paths Verified Ignored / Never Committed:** `dist/`, `.env*`, `%TEMP%` staging artifacts, and `%APPDATA%\local-first-ai-workspace` (zero secrets in `docs/packaging/`).

### 5.2 Proposed Commit & Tag Sequence (Execute Only After Final Approval — Not Run Now)
1. **Commit 1 — Runtime & Test Gate Fixes (Conventional Commit `fix(release): ...`):**
   - Stage `src/main/...`, `src/renderer/...`, and `vitest.config.ts`; confirm `npm run test`, `npm run lint`, and `npm run typecheck` pass.
2. **Commit 2 — Packaging Documentation, Checksums & Verification Evidence (`docs(packaging): ...`):**
   - Update `WINDOWS_RELEASE_CHECKLIST.md`, `RELEASE_READINESS_AND_MVP_HANDOFF.md`, and `SHA256SUMS.txt` with final closed external gate results (`G-01`/`G-02`, `G-06`, signed `G-11`).
   - Stage `README.md`, `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`, `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `docs/packaging/release-evidence/SHA256SUMS.txt`, and `docs/packaging/release-evidence/STEP_17_3_*.md`.
3. **Final Verification & Release Tag (Only After Lead Sign-Off):**
   - Confirm clean `git status` and create release tag (e.g., `v1.0.0` / `phase-17-complete`) after external gates and signing are finalized.

---

## 6. Consolidated Release Blocker Matrix

| Gate | Current Status | Required External Input | Evidence Needed to Close |
|---|---|---|---|
| **G-01** | `Blocked` | Clean Windows 10/11 x64 environment (Sandbox, VM, or clean PC) | Actual clean NSIS install, SmartScreen capture, non-admin shortcuts & registry |
| **G-02** | `Not started` *(Clean-machine)* / `Passed` *(Dev-host)* | Clean Windows 10/11 x64 environment | Actual clean installed `Orbit.exe` runtime, SQLite, DPAPI, Local AI & uninstall/reinstall check |
| **G-05** | `Partial` | Future release introducing migration `021+` | Genuine forward schema migration (`v20 -> v21+`) executed on installed upgrade |
| **G-06** | `Blocked` | Valid temporary BYOK cloud API key | Real remote chat inference, restart persistence, and invalid-key error verification in packaged Orbit |
| **G-11** | `Blocked` | Trusted Authenticode code-signing certificate & timestamp config | Valid `signtool verify /pa /all` signatures + RFC 3161 timestamps on `Orbit.exe` and setup `.exe` + updated `SHA256SUMS.txt` |
| **G-13** | `Not started` | Final human lead approval | Finalized commits (`fix`/`docs(packaging)`) + release milestone Git tag on clean working tree |

---

## 7. Exact Git Status

`git status --short` on `main` (`package.json`, `package-lock.json`, `electron-builder.yml`, `src/**`, and `dist/` unchanged from Step 17.3.15):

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
?? docs/packaging/release-evidence/STEP_17_3_10_VERSION_INCREMENT_UPGRADE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_12_RELEASE_METADATA_RECONCILIATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_14_DATABASE_MIGRATION_VERIFICATION_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_16_EXTERNAL_RELEASE_PREREQUISITES_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_8_UPGRADE_COMPATIBILITY_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md
```
