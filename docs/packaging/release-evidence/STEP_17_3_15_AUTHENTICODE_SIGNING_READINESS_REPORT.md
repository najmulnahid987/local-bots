# Orbit — Step 17.3.15: Authenticode Signing Readiness Assessment Report

**Date:** 2026-12-23  
**Step:** Phase 17.3.15 (`G-11` Authenticode Signing Readiness Assessment)  
**Target Release Candidate:** `dist/Orbit-1.0.0-win-x64-setup.exe` / `dist/win-unpacked/Orbit.exe` (`1.0.0`)  
**G-11 Decision:** **`Blocked`** *(No valid trusted Authenticode code-signing certificate or usable private key is available in Windows certificate stores or CI/environment configuration; temporary signing test skipped.)*

---

## 1. Preflight & Official Release Candidate Integrity

- **Repository Root & Branch:** `<REPO_ROOT>` (`main`)
- **Version Consistency:** `package.json` = `1.0.0`, `package-lock.json` = `1.0.0` (unmodified)
- **Packaging Build / Signing Action:** None (`dist/` was **not** rebuilt, signed, or modified; all uncommitted Phase 17 changes, prior evidence reports, and `%APPDATA%\local-first-ai-workspace` remain intact)

| Official Release Artifact | Size (Bytes) | Verified SHA-256 (Matches Step 17.3.7) | Authenticode Status |
|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | N/A (packaged ASAR) |

---

## 2. Certificate Availability & Trust Assessment

Inspected Windows Personal certificate stores using metadata queries only (without exporting, accessing, or printing private keys, PFX files, or passwords):

| Certificate Store / Source | Certificate Count | Code Signing EKU (`1.3.6.1.5.5.7.3.3`) Candidates | Validity / Chain / Private Key Findings |
|---|---|---|---|
| `Cert:\CurrentUser\My` | `0` | `0` | Empty store; no user code-signing certificate installed. |
| `Cert:\LocalMachine\My` | `0` | `0` | Empty store; no machine code-signing certificate installed. |
| Signing Env Vars (`CSC_LINK`, `CSC_KEY_PASSWORD`, `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `CSC_NAME`, `AZURE_TENANT_ID`) | `0` set | `0` | Boolean presence check confirmed all `6` variables are unset (`False`). |

- **Result:** No public-trusted or enterprise code-signing certificate with EKU `1.3.6.1.5.5.7.3.3`, valid certificate chain, publisher identity, or usable private key is available on this host. (No self-signed certificate was generated or treated as acceptable for public release.)

---

## 3. Signing Tooling & Configuration Assessment

| Tooling / Config Component | Availability & Findings |
|---|---|
| **Windows SDK `signtool.exe` (System / `PATH`)** | Not installed (`signtool_in_PATH = False`; `C:\Program Files (x86)\Windows Kits` contains no `signtool.exe`). |
| **Vendored `signtool.exe` (`node_modules`)** | Present via dependencies: `node_modules\@electron\windows-sign\vendor\signtool.exe` (`459,216` B, `Version: 4.00 (WinBuild.160101.0800)`, `Sig: Valid`) and `node_modules\electron-winstaller\vendor\signtool.exe`. |
| **`electron-builder` Signing Infrastructure** | `app-builder-lib` (`26.18.0`) includes `windowsSignToolManager.js`; `%LOCALAPPDATA%\electron-builder\Cache` currently has no cached `winCodeSign` payload. |
| **PowerShell Authenticode Cmdlet** | `Set-AuthenticodeSignature` is available (`True`). |
| **[`electron-builder.yml`](../../../electron-builder.yml) Signing & Timestamp Config** | None configured under `win:` (no `signtoolOptions`, `rfc3161TimeStampServer`, `timeStampServer`, `sign`, or `azureSignOptions`). |
| **Signing Documentation** | [`WINDOWS_INSTALLATION_AND_UPGRADE.md`](../WINDOWS_INSTALLATION_AND_UPGRADE.md) §7 documents the unsigned status, expected Windows Defender SmartScreen prompts, and requirement to sign both `Orbit.exe` (and unpacked native binaries as applicable) and `Orbit-<version>-win-x64-setup.exe` without storing certificates or secrets in Git. |

---

## 4. Temporary Signing Test

- **Status:** **`Skipped`**
- **Reason:** Per Step 17.3.15 §4 rules, no valid trusted code-signing certificate with a usable private key exists in `CurrentUser\My`, `LocalMachine\My`, or signing environment variables. No temporary binary copies were signed and no self-signed test certificate was generated.

---

## 5. `G-11` Decision & Exact Remaining Requirements

- **`G-11` Decision:** **`Blocked`** *(Evidence-supported status per §5: no valid trusted certificate or usable private key is available.)*
- **Exact Remaining Requirements to Close `G-11` for Official Public Release:**
  1. Provision a publisher-owned, publicly trusted Windows Authenticode certificate (Standard/EV hardware-token/HSM certificate or cloud signing service such as Azure Trusted Signing) with Code Signing EKU `1.3.6.1.5.5.7.3.3` and valid chain to a Microsoft-trusted root CA.
  2. Configure an RFC 3161 trusted timestamp server and signing workflow (e.g., CI-injected `CSC_*` / `AZURE_*` credentials or Windows certificate store thumbprint + `signtoolOptions` / custom `sign` script, never committing `.pfx` files or passwords).
  3. Sign **both** the unpacked application binary (`Orbit.exe`, plus unpacked native binaries `better_sqlite3.node` / `skia.win32-x64-msvc.node` as required by publisher policy) and the final NSIS installer (`Orbit-1.0.0-win-x64-setup.exe`), then verify valid chains + timestamps with `signtool verify /pa /all` and `Get-AuthenticodeSignature`.
  4. Regenerate [`SHA256SUMS.txt`](./SHA256SUMS.txt) after official signing and re-run clean-machine SmartScreen/install verification (`G-01`, `G-02`).

*(Other release gates retain their honest existing statuses: `G-01` `Blocked`, `G-02` `Not started` clean-machine / `Passed` dev-host, `G-05` `Partial`, `G-06` `Blocked`, `G-13` `Not started`.)*

---

## 6. Exact Git Status

`git status --short` on `main` (`package.json`, `package-lock.json`, `electron-builder.yml`, and all `dist/` artifacts untouched):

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
?? docs/packaging/release-evidence/STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_2_PACKAGED_WORKFLOW_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_4_BACKUP_RESTORE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_5_NSIS_INSTALLED_RUNTIME_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_6_TEST_AND_LINT_TRIAGE_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_7_RELEASE_CANDIDATE_REBUILD_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_8_UPGRADE_COMPATIBILITY_REPORT.md
?? docs/packaging/release-evidence/STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md
```
