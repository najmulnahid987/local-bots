# Orbit — Step 17.5.3: Authenticode Signing Readiness & Execution Report

**Date:** 2026-12-24  
**Step:** Phase 17.5.3 (`G-11` Authenticode Signing Readiness & Conditional Execution)  
**Repository Baseline:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`package.json` & `package-lock.json` `1.0.0`)  
**Signing Execution Performed:** **No** *(Prerequisites and explicit signing authorization not satisfied)*  
**G-11 Status:** **`Blocked`**

---

## 1. Step 17.5.2 Closeout & Release Baseline Confirmation

- **Step 17.5.2 (`G-06`) Closeout:** Created [`STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md`](./STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md) (`G-06 = Blocked`), confirmed `0` active `Orbit` processes, removed `%TEMP%\orbit-g06-verify` (`Test-Path -> False`), and confirmed developer `%APPDATA%\local-first-ai-workspace` remains untouched (`4,618` files, `app.sqlite` `351,080,448` B, `DBMTimeUtc: 2026-12-23T15:06:28.1186470Z`).
- **Git & Artifact Baseline (`0` Staged / `0` Rebuilds):**
  - Branch `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`3af1593` -> `5511dab` -> `7624054` intact); `package.json` & `package-lock.json` remain `1.0.0`.
  - Official `dist/` artifacts remain unchanged and match [`SHA256SUMS.txt`](./SHA256SUMS.txt):
    - `dist\Orbit-1.0.0-win-x64-setup.exe` (`170,633,956` B): `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` (`NotSigned`)
    - `dist\win-unpacked\Orbit.exe` (`246,372,352` B): `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` (`NotSigned`)
    - `dist\win-unpacked\resources\app.asar` (`63,440,258` B): `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`

---

## 2. Authenticode Certificate Store & Environment Inspection

Inspected Windows certificate stores using metadata queries only (no private-key export, certificate generation, or secret inspection):

| Source Inspected | Observed Count | EKU `1.3.6.1.5.5.7.3.3` | Suitability & Trust Findings |
|---|---|---|---|
| `Cert:\CurrentUser\My` | `0` | `0` | Empty; no code-signing certificate or private key present. |
| `Cert:\LocalMachine\My` | `0` | `0` | Empty; no machine code-signing certificate or private key present. |
| Signing Env Vars (`CSC_LINK`, `CSC_KEY_PASSWORD`, `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `CSC_NAME`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`) | `0` set | N/A | All `8` variables confirmed `Absent` via boolean presence check. |
| Official `Orbit.exe` & Setup Installer | `2` files | N/A | Both report `Get-AuthenticodeSignature Status: NotSigned`. |

**Conclusion:** No publicly trusted certificate, private key, or approved timestamp configuration exists in the current environment. Self-signed certificates are unacceptable for public Windows distribution and were not created.

---

## 3. Signing Tooling & `electron-builder.yml` Review

- **`electron-builder.yml` (`win:` section):** Currently defines `executableName: Orbit` and NSIS x64 packaging options only (`oneClick: false`, `perMachine: false`, `allowElevation: false`), with **no** `signtoolOptions`, `azureSignOptions`, `sign`, or `rfc3161TimeStampServer` configured.
- **Signing Tooling on Host:**
  - `signtool.exe` in system `PATH`: `False`.
  - Vendored SignTool (`node_modules\@electron\windows-sign\vendor\signtool.exe`): `True` (`459,216` B, `ProductVersion: 10.0.22000.194`, `SigStatus: Valid`), plus `node_modules\electron-winstaller\vendor\signtool.exe`: `True`.
  - PowerShell `Get-AuthenticodeSignature` cmdlet: `True`.
  - `electron-builder` `26.18.0` supports both `win.signtoolOptions` (Windows CSP/token signing or custom `sign` script with SHA-256 + `rfc3161TimeStampServer`) and `win.azureSignOptions`.

---

## 4. Certificate Procurement Feasibility (Including Bangladesh Eligibility)

No certificates were purchased, no accounts created, and no KYC documents submitted. Vendor policies checked against current documentation:

| Procurement Path | Individual / Small-Co & **Bangladesh Eligibility** | Identity Verification & Hardware / Custody | Estimated Cost & Renewal *(Verify Directly at Checkout)* | Timestamping & `electron-builder` Compatibility |
|---|---|---|---|---|
| **1. Microsoft Azure Artifact Signing** *(Trusted Signing)* | **Not Eligible from Bangladesh for Public Trust.** Microsoft Learn restricts Public Trust **Individual Developer** identity validation strictly to **US and Canada**, and **Organization** validation to `US, Canada, EU, UK, Australia, New Zealand, Japan, South Korea, Singapore, Switzerland, Norway, Israel`. *(Private Trust lacks geographic limits but fails public SmartScreen/Windows trust.)* | Linked paid Azure billing account + strict country-scoped ID/registry check; keys held in Azure cloud service. | Public pricing lists **Basic `$9.99/mo`** (`5,000` sigs/mo) or **Premium `$99.99/mo`** + overage `$0.005/sig`. | Built-in RFC 3161 timestamping (`timestamp.acs.microsoft.com`) and native `win.azureSignOptions` in `electron-builder`, but blocked by geographic eligibility unless backed by an eligible entity. |
| **2. Cloud-HSM Commercial Code Signing** *(e.g., Certum SimplySign Cloud, SSL.com eSigner IV)* | **Eligible for Individual Developers Internationally (`180+` countries, subject to standard CA compliance/KYC checks).** No US/EU legal entity or physical hardware delivery required. | Passport / government photo ID + online biometric/video liveness verification; private key stays in CA Cloud HSM protected by TOTP 2FA / API credentials (CA/B Forum compliant). | **Certum Standard Cloud:** ~`\$99`–`\$136+/yr` (*Open Source tier lower if project qualifies*). **SSL.com IV:** ~`\$129/yr` cert + `eSigner` cloud tier after 30-day trial (starting ~`\$15`–`\$20/mo` depending on plan). Annual/multi-year renewal required (max cert validity capped at `460` days). | Supports SHA-256 RFC 3161 timestamping (`time.certum.pl` / `ts.ssl.com` / `timestamp.digicert.com`). Integrates with `electron-builder` `26.18.0` via Windows CSP/KSP (`SimplySign Desktop`) or custom `win.signtoolOptions.sign` calling CA CLI (`CodeSignTool`). |
| **3. Physical FIPS Hardware Token Commercial Signing** *(e.g., Certum USB, SSL.com YubiKey, DigiCert)* | **Eligible Internationally (`IV`/`OV`/`EV`), subject to international courier delivery to Bangladesh.** | Government ID / video KYC (plus business registration for OV/EV); physical FIPS 140-2 Level 2 USB token shipped to developer; local token PIN + Windows minidriver required during local builds. | Annual CA cert fee (`~ \$100–\$600+/yr` depending on vendor tier) **plus** physical USB token hardware & international shipping/customs (e.g., SSL.com FIPS YubiKey hardware ~`\$249`). Annual cert renewal required. | Standard SHA-256 + RFC 3161 timestamping (`win.signtoolOptions` with `certificateSha1`/`certificateSubjectName`). Requires local USB attachment on build PC (unsuitable for unattended cloud CI without cloud HSM). |

---

## 5. Conditional Signing Execution Check

| Required Condition (§5) | Met? | Evidence |
|---|---|---|
| 1. Suitable trusted certificate already available | **No** | `0` certificates in `CurrentUser\My` and `LocalMachine\My`. |
| 2. Private key accessible via approved secure mechanism | **No** | Zero tokens, cloud-HSM credentials, or cert stores present. |
| 3. Certificate & timestamping config satisfy policy | **No** | `electron-builder.yml` has no signing or RFC 3161 config. |
| 4. Signing & rebuilding explicitly authorized | **No** | Not authorized; procurement not yet selected or purchased. |

**Result:** Per Section 5 rules, **actual signing and installer rebuilding were not executed**, `SHA256SUMS.txt` remains untouched (`AAC7D231...`), and **`G-11` remains `Blocked`**.

---

## 6. Status Summary & User Decisions Required

- **`G-11` Status:** **`Blocked`** *(no trusted certificate, private key, or timestamped signing setup exists; binaries remain `NotSigned`).*
- **`G-06` Status:** **`Blocked`** *(closed in `STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md`).*
- **User Decisions / Actions Required to Unblock `G-11`:**
  1. Choose between **(A)** Cloud-HSM commercial IV signing (recommended for Bangladesh individual developer speed/zero physical token shipping, e.g., **Certum SimplySign Cloud** or **SSL.com IV + eSigner** — verify checkout eligibility/payment directly), **(B)** shipped FIPS USB token, or **(C)** entity-backed Azure Artifact Signing if an eligible organization exists.
  2. Complete CA KYC identity verification and provision the hardware/cloud-HSM credential outside Git.
  3. Explicitly authorize updating `electron-builder.yml`, rebuilding & signing `Orbit.exe` + `Orbit-1.0.0-win-x64-setup.exe`, verifying with `signtool verify /pa /all` & `Get-AuthenticodeSignature`, updating `SHA256SUMS.txt`, and re-running clean-machine installation verification (`G-01`/`G-02`).

---

## 7. Exact Git Status (`0` Staged / `0` Rebuilds)

- **Branch / `HEAD`:** `main` (`7624054662815cd592f48aa041f1e4be1c0115d6`)
- **Staged Files:** `0`
- **Untracked Evidence Reports:** `STEP_17_4_5_FINAL_REPOSITORY_CLOSURE_REPORT.md`, `STEP_17_5_1_EXTERNAL_RELEASE_BLOCKER_EXECUTION_PLAN.md`, `STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md`, and this `STEP_17_5_3_AUTHENTICODE_SIGNING_REPORT.md` (`0` edits to `package.json`, `package-lock.json`, `electron-builder.yml`, `SHA256SUMS.txt`, `src/`, or `dist/`).
