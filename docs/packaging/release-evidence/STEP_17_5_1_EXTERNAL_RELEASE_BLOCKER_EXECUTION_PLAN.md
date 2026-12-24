# Orbit — Step 17.5.1: External Release Blocker Revalidation & Execution Plan

**Date:** 2026-12-24  
**Step:** Phase 17.5.1 (External Release Blocker Revalidation & Execution Plan — Planning & Verification Only)  
**Repository Version:** `1.0.0` (`package.json`, `package-lock.json`)  
**Current Branch / `HEAD`:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6`  
**Release Candidate Policy Verdict:** **Internal Dev: `GO`** | **Limited MVP / Controlled Beta: `CONDITIONAL GO`** *(blocked externally on `G-01`/`G-02`, and `G-06` unless scoped to local Ollama preview)* | **Public Prod `1.0.0`: `NO-GO`** *(blocked by `G-01`, `G-02`, `G-06`, `G-11`, `G-13`)*

---

## 1. Baseline Verification

### 1.1 Git State, Commit Chain & Working Tree
- **Branch & Remote:** `main`, tracking remote `origin` (`https://github.com/najmulnahid987/local-bots.git`) — zero pushes performed.
- **Verified Local Commit Chain (`0323223..HEAD`):**
  1. **Commit A (`3af159322a696ec6d65c239625ba3508f294b1de`):** `fix(release): stabilize startup, Ollama, UI, and test reliability` *(parent `03232230e007b34f645ddd16d73da094c18b3213`, `10` files)*
  2. **Commit B (`5511dab6cbb37a8797ea4c1763720d6aa288e125`):** `chore(release): finalize Orbit 1.0.0 Windows packaging evidence` *(parent `3af159322a696ec6d65c239625ba3508f294b1de`, `24` files)*
  3. **Commit C (`7624054662815cd592f48aa041f1e4be1c0115d6`):** `docs(release): record final Orbit 1.0.0 commit verification` *(parent `5511dab6cbb37a8797ea4c1763720d6aa288e125`, `2` files)*
- **Staged Files (`git diff --cached --name-only`):** `0` files.
- **Working Tree Before This Report:** Clean on tracked files; only `docs/packaging/release-evidence/STEP_17_4_5_FINAL_REPOSITORY_CLOSURE_REPORT.md` intentionally untracked (`??`), plus this new `STEP_17_5_1_EXTERNAL_RELEASE_BLOCKER_EXECUTION_PLAN.md` report. Zero unexpected modifications exist.
- **Existing Git Tags:** `phase-1-complete`, `pre-phase-1-scaffold` (`v1.0.0` does **not** exist).

### 1.2 Package Versions & Release Candidate Hashes (Unchanged — No Rebuild)
- `package.json`: `1.0.0` | `package-lock.json`: `1.0.0` (`packages[""].version`: `1.0.0`).
- **Official `dist/` Artifacts vs. `docs/packaging/release-evidence/SHA256SUMS.txt`:**

| Artifact | Size (Bytes) | Observed `dist/` SHA-256 | Matches `SHA256SUMS.txt`? | Authenticode |
|---|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | Yes | `NotSigned` |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | Yes | `NotSigned` |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | Yes | N/A |

### 1.3 Documentation Consistency Observations (Reported Without Editing Committed Handoff)
- All `23` prior evidence markdown files listed under `docs/packaging/release-evidence/` exist on disk and match their cited gate outcomes.
- **Minor Historical Header / Checklist Lag Noted (No Material Gate Conflict):**
  - `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md` (`1.1`, `5.5`, `5.6`) still reflects the pre-17.4.4 working-tree snapshot (`"remain uncommitted pending final approval"`), whereas the local commits (`3af1593`, `5511dab`, `7624054`) are now committed and documented in `STEP_17_4_4_LOCAL_COMMITS_REPORT.md` and `STEP_17_4_5_FINAL_REPOSITORY_CLOSURE_REPORT.md`.
  - `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md` top header (`line 5`) retains the `2026-12-23` / `Commit 0323223` audit timestamp/baseline label and its `G-13` row cites `3af1593` & `5511dab` (preceding Commit C `7624054`). Its `G-01`–`G-13` verdicts (`Partial` for `G-05`/`G-13`; `Blocked` for `G-01`/`G-06`/`G-11`) remain accurate and unchanged.

---

## 2. Revalidated Release Gate Table (`G-01` – `G-13`)

| Gate | Requirement | Current Status | Supporting Evidence on Disk | Justification / Verification Scope |
|---|---|---|---|---|
| **G-01** | Clean-machine Windows 10/11 x64 NSIS installation (no Node, npm, VS Code, or repo) | **`Blocked`** | `STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`, `STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md` | Developer host lacks Windows Sandbox, Hyper-V, VirtualBox, VMware, QEMU, secondary clean standard user account, or clean second PC. Cannot be certified on dev host. |
| **G-02** | Clean-machine installed-runtime verification (`Orbit.exe`, SQLite, DPAPI, OCR, worker, single-instance, uninstall) | **`Not started`** *(Clean)* / **`Passed`** *(Dev-host)* | `STEP_17_3_2`, `STEP_17_3_5`, `STEP_17_3_7`, `STEP_17_3_11` | Passed on developer host (unpacked and NSIS-installed under `--user-data-dir`), but **Not started** in a clean developer-tool-free OS environment pending `G-01`. |
| **G-03** | Custom install directory & Desktop / Start Menu shortcuts | **`Passed`** *(Dev-host)* | `STEP_17_3_5`, `STEP_17_3_7` | Verified per-user NSIS install into custom path, `Orbit.lnk` targets/icons, and HKCU Uninstall entry on fresh 17.3.7 RC; confirm cleanly inside `G-01` VM smoke check. |
| **G-04** | Uninstallation removes app binaries & preserves `%APPDATA%\local-first-ai-workspace` | **`Passed`** *(Dev-host)* | `STEP_17_3_5`, `STEP_17_3_7` | `Uninstall Orbit.exe /currentuser` removed install dir/shortcuts/registry cleanly while `%APPDATA%\local-first-ai-workspace` (`app.sqlite` size/mtime) stayed untouched; confirm uninstall+reinstall in `G-01`. |
| **G-05** | Orbit-to-Orbit (`com.orbit.app`) upgrade & forward SQLite migration beyond schema `v20` | **`Partial`** | `STEP_17_3_8`, `STEP_17_3_9`, `STEP_17_3_10`, `STEP_17_3_14` | `001`–`020` migration engine (`29/29` DB suites `222/222` tests, disk `v0->v20` & `v1->v20`, rollback/tamper guards) and real `1.0.0 -> 1.0.1` NSIS upgrade passed. Live `v20 -> v21+` DDL migration cannot execute in `1.0.0` because no `v21` migration exists yet. |
| **G-06** | Live cloud BYOK provider inference & error UX in packaged `Orbit.exe` | **`Blocked`** | `STEP_17_3_2` §2, `STEP_17_3_13_CLOUD_PROVIDER_VERIFICATION_REPORT.md` | Zero cloud API keys present in env/`.env`/operator input (`openssl`/`anthropic`/`google`/`groq`/`xai`/`openrouter`/`perplexity` remote HTTPS endpoints untested). |
| **G-07** | Windows DPAPI `safeStorage` credential persistence & upgrade continuity | **`Passed`** *(Synthetic DPAPI)* | `STEP_17_3_9_DPAPI_CREDENTIAL_PERSISTENCE_REPORT.md` | Verified DPAPI encryption, zero plaintext SQLite/disk storage, restart persistence, `1.0.0 -> 1.0.0` upgrade continuity, and negative tamper/missing `.enc` handling. |
| **G-08** | Interactive KB ZIP backup export & restore via native Windows dialogs | **`Passed`** *(Unpacked UI)* | `STEP_17_3_4_BACKUP_RESTORE_REPORT.md` | Real React UI + `#32770` Save/Open dialogs verified export, `2/2` SHA-256 original file restore, FTS5 retrieval, cross-KB isolation, `5/5` corrupt/traversal archive rejections, and restart integrity. |
| **G-09** | Full automated Vitest suite reliability | **`Passed`** | `STEP_17_3_6`, `STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md` | Repeat-verified `2/2` consecutive full-suite runs with `maxWorkers: 2`: `277/277` files, `3,826/3,826` tests passed (`438.65s` and `492.04s`). |
| **G-10** | ESLint (`0` errors) & TypeScript/build baseline | **`Passed`** | `STEP_17_3_6`, `STEP_17_3_7` | `npm run lint` (`0` errors, `220` Prettier warnings), `npm run typecheck`, `npm run build` all exited `0`. |
| **G-11** | Trusted Authenticode signing & timestamped binary verification | **`Blocked`** | `STEP_17_3_15_AUTHENTICODE_SIGNING_READINESS_REPORT.md`, `STEP_17_3_16` | `CurrentUser\My` & `LocalMachine\My` contain `0` certs; `electron-builder.yml` has no signing/timestamp config; `Orbit.exe` & installer are `NotSigned`. |
| **G-12** | Local 4.2B (`qwen3.5:4b`) inline `[n]` citation variability guard | **`Passed`** *(Guard intact)* | `STEP_17_3_2` §5, `RELEASE_READINESS_AND_MVP_HANDOFF.md` | `KnowledgeBaseOnlyPolicy` + `AgentTaskService` safely enforce `[KB_ONLY_REFUSAL]` when small local models omit `[n]` citations; post-MVP UX telemetry improvement only. |
| **G-13** | Git source-control commits, remote push, `v1.0.0` release tag & release approval | **`Partial`** | `STEP_17_4_4_LOCAL_COMMITS_REPORT.md`, `STEP_17_4_5_FINAL_REPOSITORY_CLOSURE_REPORT.md` | **Local commits (`3af1593`, `5511dab`, `7624054`): `Passed`**; **Remote push: `Not performed`**; **Official `v1.0.0` tag: `Not created`**; **Public release approval: `Pending`**. |

---

## 3. External Prerequisite Checklist & Execution Ownership

| Blocker / Gate | Prerequisite / Resource Required | Required Actor / Environment | Solvable From Current Dev Machine Alone? | Required For Distribution Tier |
|---|---|---|---|---|
| **G-01 & Clean G-02** | Clean Windows 10/11 x64 environment (Admin-enabled Windows Sandbox, Hyper-V/VirtualBox/VMware VM, or separate clean Windows 10/11 x64 PC) with **no** Node.js, npm, Git, VS Code, or repo files. | **User / Clean Machine** *(Administrator approval needed if enabling Sandbox/Hyper-V or installing VM software on current host; otherwise external PC)* | **No** (blocked without Admin virtualization or separate clean PC) | **Limited MVP** *(unless unpacked dev/technical preview)* & **Public 1.0.0** |
| **G-06** | One temporary, spending-capped BYOK cloud API key (`OpenAI`, `Anthropic`, or `Google Gemini`) entered manually by tester via Orbit UI and revoked immediately afterward. | **User / External Cloud Provider API** (can run on current host against unpacked/installed `Orbit.exe` with `--user-data-dir`, or inside clean VM) | **Partial** *(Runtime works here once User supplies key at UI; cannot fabricate/automate without external key)* | **Limited MVP** *(if cloud BYOK enabled)* & **Public 1.0.0** |
| **G-11** | Publicly trusted Windows Authenticode certificate (EKU `1.3.6.1.5.5.7.3.3` via CA FIPS USB token/cloud HSM, or regional-eligible Azure Artifact Signing) + RFC 3161 timestamp server + Windows signing config (`electron-builder.yml` + rebuilt `dist/`). | **User + External CA / Identity Validator + Repo Packaging Config Update** | **No** (requires commercial/identity provisioning externally before repo config + rebuild) | **Public 1.0.0** *(Optional for Limited Beta with explicit SmartScreen disclosure)* |
| **G-05 (`>v20`)** | Future Orbit release (`>1.0.0`) containing a genuine SQLite migration `021_*.sql` in `src/main/database/migrations/`. | **Future Engineering Release Cycle** (no code/SQL change in `1.0.0`) | **N/A for `1.0.0`** *(Verify on first post-`1.0.0` release introducing schema changes)* | **Post-`1.0.0` Upgrades** *(Non-blocking for initial `1.0.0`)* |
| **G-13 (Remote/Tag)** | Explicit user/lead approval after external blockers resolve; authenticated GitHub push (`origin`) and release tag creation (`v1.0.0`). Note: if `G-11` rebuilds/signs `dist/` or `electron-builder.yml` changes, record a follow-up commit + `SHA256SUMS.txt` update **before** tagging. | **User / Release Lead + GitHub Remote** *(Local commits already done)* | **Local already done**; remote push/tag awaits **User Authorization** | **Public 1.0.0** *(Not required for local Internal Testing)* |

---

## 4. Ordered External Execution Plan

Prioritization principle: **Execute zero-cost, non-purchase, non-signing blockers first; keep signing (`G-11`) before final re-verification/checksum locking; execute remote push & release tagging (`G-13`) strictly last.**

### Phase A — Pre-Signing, Zero-Certificate Functional Closures

#### Step 1: Resolve `G-06` (Live Cloud BYOK Inference Verification) — *No Certificate Required, Lowest Setup Overhead*
- **Dependencies:** None (can run immediately once the user supplies one temporary API key in the UI against the existing unsigned RC `dist\win-unpacked\Orbit.exe` or installed dev-host `Orbit.exe`).
- **Action & Verification Procedure:**
  1. User provisions a temporary, low-cap API key (e.g., OpenAI, Anthropic, or Google Gemini).
  2. Launch `dist\win-unpacked\Orbit.exe --user-data-dir="%TEMP%\orbit-g06-verify"` (`cwd = os.tmpdir()`, keeping `%APPDATA%\local-first-ai-workspace` untouched).
  3. Enter the key solely via **Settings -> Providers**, click **Test Connection** -> confirm `active`, select a model, send a real chat + KB RAG prompt (`Boot 1`), verify real remote response with Ollama offline/unused.
  4. Close Orbit completely, relaunch with the exact same `--user-data-dir` under the same Windows user account (`Boot 2`), send a second chat request without re-entering the key.
  5. Confirm `<isolated>\credentials\cred_*.enc` exists, `provider_connections` holds only opaque `credential_ref`, logs/diagnostics show zero key substrings, and revoking/invalidating the key returns a clean auth error with **no silent fallback to Ollama**.
  6. **Immediately revoke the temporary API key** in the provider console and delete `%TEMP%\orbit-g06-verify`.
- **Expected Evidence:** Redacted execution report (provider name, model, timestamps, connection status, `Boot 1`/`Boot 2` pass, sanitized failure UX, `0` secret hits).
- **Security Precautions:** Never place the key in CLI flags, `.env`, prompts, screenshots, logs, or Git; never reuse developer `%APPDATA%`.

#### Step 2: Resolve `G-01` & Clean-Machine `G-02` (Unsigned Clean Windows Test if Limited Beta Is Targeted Before Signing, or Re-run After Step 3 if Public-Only)
- **Dependencies:** Clean Windows 10/11 x64 environment (recommended order: Admin-enabled **Windows Sandbox** -> **Hyper-V / VM** -> **separate clean physical Windows PC**; a disposable local user account on this dev machine is **only** a secondary profile fallback if system-wide Node/Git/VS Code are absent).
- **Action & Verification Procedure (per `STEP_17_3_1` & `STEP_17_3_11`):**
  1. Verify target clean environment has no Node.js, npm, Git, VS Code, or repository clone.
  2. Copy `dist\Orbit-1.0.0-win-x64-setup.exe` (`AAC7D231...`) to the clean machine and re-verify its SHA-256 hash.
  3. Run the NSIS installer as a **standard non-admin user**; confirm assisted wizard, custom installation directory selection, no UAC elevation failure, and document exact Windows SmartScreen prompt.
  4. Verify `Orbit.exe`, `Desktop\Orbit.lnk`, `Start Menu\Orbit.lnk`, and HKCU Uninstall registration.
  5. Launch installed `Orbit.exe`, verify UI mount, SQLite `<userData>\database\app.sqlite` migrations (`1`–`20`) outside the install directory, DPAPI `safeStorage`, single-instance focus behavior, synthetic TXT/DOCX/OCR import, FTS5 search, interactive KB ZIP backup/restore smoke check, and restart persistence. *(Note: if testing in ephemeral Windows Sandbox, restart the app within the same session rather than rebooting the VM.)*
  6. Uninstall via Windows Apps / `Uninstall Orbit.exe /currentuser`, verify binary/shortcut cleanup and `%APPDATA%\local-first-ai-workspace` preservation, then reinstall and confirm existing KB data survives.
- **Expected Evidence:** Clean-environment preflight log (`node`/`npm`/`git` absent), SmartScreen/wizard screenshots or transcript, install/uninstall paths, and smoke-test checklist results.
- **Security Precautions:** Do not disable Windows Defender permanently or copy developer userData to the clean environment.

### Phase B — Public Authenticode Signing, Signed Re-Verification & Release Closure

#### Step 3: Resolve `G-11` (Authenticode Code Signing & Dual-Binary Verification) — *Required for Public `1.0.0`*
- **Dependencies:** User identity validation + external CA certificate / hardware USB token / cloud HSM (or Microsoft Azure Artifact Signing if region-eligible) per `STEP_17_3_15` and `STEP_17_3_16`.
- **Action & Verification Procedure:**
  1. Obtain publicly trusted Authenticode certificate (EKU `1.3.6.1.5.5.7.3.3`) backed by FIPS 140-2 Level 2 hardware token or certified cloud HSM (self-signed certificates are prohibited).
  2. Update `electron-builder.yml` (`win.azureSignOptions` or `electron-builder` `26.18.0` `win.signtoolOptions` with `signingHashAlgorithms: ["sha256"]` + RFC 3161 timestamp URL) without changing app logic; inject secrets solely via ephemeral shell/CI environment variables.
  3. Run `npm run build && npm run build:win` to generate signed `dist\win-unpacked\Orbit.exe` (plus any policy-covered unpacked `.node` binaries via `win.signExts`) and signed `dist\Orbit-1.0.0-win-x64-setup.exe`.
  4. Verify both binaries via `signtool verify /pa /all` and PowerShell `Get-AuthenticodeSignature` (`Status: Valid`, expected publisher `Subject`, populated `TimeStamperCertificate`).
  5. Update `docs/packaging/release-evidence/SHA256SUMS.txt` with the new signed artifact SHA-256 hashes.
- **Expected Evidence:** `signtool verify /pa /all` and `Get-AuthenticodeSignature` outputs + updated `SHA256SUMS.txt`.
- **Security Precautions:** Never store `.pfx`, `.p12`, token PINs, or `AZURE_CLIENT_SECRET` in Git, workspace files, or logs.

#### Step 4: Re-Verify Signed Installer on Clean Machine (`G-01` / `G-02` Signed Confirmation)
- **Dependencies:** Step 3 (`G-11` signed artifacts).
- **Action:** Repeat Step 2 against the newly signed `Orbit-1.0.0-win-x64-setup.exe` (`G-01` / `G-02`) to verify signed publisher display during install and runtime parity.
- **Why this comes after Step 3:** Signing changes file hashes (`Orbit.exe`, `Orbit-1.0.0-win-x64-setup.exe`) and SmartScreen behavior; public release certification requires testing the **actual shipped signed installer**.

### Phase C — Scope Boundary for `G-05` & Final Publication Separation (`G-13`)

#### Step 5: Document `G-05` Verification Boundary *(Zero Action Allowed in `1.0.0`)*
- **What Is Already Verified for `1.0.0`:**
  - All `20` genuine shipped SQL migrations (`001`–`020`), transaction rollback & checksum/downgrade guards, `29/29` DB/migration Vitest suites (`222/222` tests), disposable `v0->v20` and `v1->v20` disk upgrades, and actual `1.0.0 -> 1.0.1` NSIS in-place upgrade continuity (preserving KBs, Bots, conversations, documents, FTS5, and DPAPI `.enc` files).
- **Policy Constraint:** Do **not** fabricate a fake `v21` migration to force `G-05` from `Partial` to `Passed`.
- **Evidence Needed Later:** When a genuine post-`1.0.0` release introduces `021_*.sql`, install Orbit `1.0.0`, populate synthetic KB + Bot + document + DPAPI data, upgrade in place to that future release, and capture pre/post `schema_migrations`, `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, and data/DPAPI continuity evidence.

#### Step 6: Execute `G-13` Publication Phase *(Strictly Separated From Already-Completed Local Commits)*
- **Local Completion (Already `Passed`):** Commits `3af1593`, `5511dab`, and `7624054` are committed on local `main`. *(If Step 3 updates `electron-builder.yml` + `SHA256SUMS.txt` + signed evidence reports, commit those updates locally first and confirm clean `git status`.)*
- **Remote Push & Tagging (Currently `Not performed` — Execute Only After Explicit Approval & Gate Clearance):**
  1. Re-verify clean working tree (`git status --short`), exact artifact hashes in `SHA256SUMS.txt`, and final `RELEASE_READINESS_AND_MVP_HANDOFF.md` / `WINDOWS_RELEASE_CHECKLIST.md` reconciliation.
  2. Obtain explicit user/release-lead authorization.
  3. Push `main` to `origin` (`git push origin main`).
  4. Create annotated release tag (`v1.0.0`) on the approved final commit and push the tag only upon explicit instruction (`git push origin v1.0.0`).

---

## 5. Distribution Decision Matrix

| Evaluation Dimension | 1. Internal Development Distribution | 2. Limited MVP / Controlled Beta Distribution | 3. Public Orbit `1.0.0` Distribution |
|---|---|---|---|
| **Current Verdict** | **`GO` (Supported Now)** | **`CONDITIONAL GO` (Blocked Until Required Gates Clear)** | **`NO-GO` (Blocked)** |
| **Satisfied Gates** | `G-02` *(dev-host)*, `G-03` *(dev-host)*, `G-04` *(dev-host)*, `G-07` *(DPAPI)*, `G-08` *(unpacked backup/restore)*, `G-09` *(2x `277/277` tests)*, `G-10` *(lint/typecheck/build)*, `G-12` *(guard)*, `G-13` *(local commits)* | Same baseline as Internal Distribution (`G-03`, `G-04` dev-host, `G-07`, `G-08`, `G-09`, `G-10`, `G-12` guard, `G-13` local commits), plus `G-05` sufficient for initial `1.0.0` (`v20`) manual release | `G-07`, `G-08` *(unpacked)*, `G-09`, `G-10`, `G-12` *(guard)*; `G-05` sufficient for `1.0.0` (`v20`) initial release (future `>v20` deferred to `>1.0.0`) |
| **Outstanding Gates Blocking Tier** | **None** *(use isolated `--user-data-dir` on dev machines)* | **Mandatory before external users:** **`G-01` & clean `G-02`** (unless strictly limited to unpacked technical preview) + **`G-06`** (unless explicitly restricted to local Ollama-only preview). `G-11` optional **only** with SmartScreen disclosure. | **`G-01`**, **clean `G-02`**, **`G-06`**, **`G-11`** (Authenticode signing + post-sign retest), and **`G-13`** (remote push, `v1.0.0` tag, release approval) |
| **Key Risks & Limitations** | Cloud adapters untested live against real HTTPS endpoints (`G-06`); small local `4.2B` model may emit uncited answers triggering `[KB_ONLY_REFUSAL]`; binaries unsigned (`NotSigned`). | External recipients without developer tools have never been tested if `G-01`/`G-02` are skipped; SmartScreen will warn *"Unknown publisher"* (`G-11`); legacy `com.electron.app` installs remain separate; `mac`/`linux` unverified. | High user drop-off / security friction from SmartScreen block on unsigned binaries; unverified cloud BYOK reliability on clean OS; unverified clean-machine install/uninstall lifecycle; missing public release tag. |
| **Evidence Supports Proceeding?** | **Yes** — verified unpacked (`dist/win-unpacked/Orbit.exe`) & NSIS dev-host (`STEP_17_3_2`, `17_3_4`, `17_3_7`). | **Not yet** — requires clearing **`G-01` + clean `G-02`** (and **`G-06`** if BYOK cloud is included in beta scope). | **No** — blocked on `G-01`, `G-02`, `G-06`, `G-11`, and final `G-13` approval. |
| **Additional Approvals Needed** | None beyond keeping `--user-data-dir` isolated during dev tests. | Scope declaration (Ollama-only vs Cloud BYOK), disclosure of unsigned SmartScreen UX + manual backup/upgrade instructions, and clean-VM verification sign-off. | Release-lead sign-off after `G-06`, `G-11` signing, clean signed `G-01`/`G-02` verification, updated `SHA256SUMS.txt`, and explicit authorization for `git push` + `v1.0.0` tag (`G-13`). |

---

## 6. Explicit Items Requiring User Action, Final Recommendation & Uncertainties

### 6.1 Action Items Requiring the User
1. **Decide Distribution Target:** Confirm whether the immediate next goal is **(A)** Local-Ollama / Cloud-BYOK **Limited Beta** (`G-06` + `G-01`/`G-02` first without certificate spend), or **(B)** full **Public `1.0.0` Release** (`G-06` + `G-11` Authenticode cert + signed `G-01`/`G-02` + `G-13`).
2. **For `G-06`:** Provide a temporary low-cap cloud API key directly inside Orbit's UI at verification time (never share it in chat, CLI args, or files), and revoke it afterward.
3. **For `G-01` / `G-02`:** Either grant one-time Administrator approval to enable **Windows Sandbox** / **Hyper-V** (or install a VM) on this host, or provide access to a separate clean Windows 10/11 x64 PC.
4. **For `G-11` (Public Release):** Complete identity validation and procure an Authenticode hardware-token/cloud-HSM certificate or eligible Azure Artifact Signing profile.
5. **For `G-13` Publication:** Explicitly approve committing any closure doc/checksum updates (if desired), pushing `main` to `origin`, and creating the `v1.0.0` release tag only after target gates pass.

### 6.2 Final Recommendation & Unresolved Uncertainties
- **Recommended Immediate Next Action:** Start with **Step 1 (`G-06` with a temporary BYOK API key)** on the existing packaged `Orbit.exe` using an isolated `--user-data-dir`, then execute **Step 2 (`G-01`/`G-02` clean Windows Sandbox/VM/PC)**. Proceed to **Step 3–4 (`G-11` Authenticode signing + signed clean-machine retest)** before any public `1.0.0` release or `G-13` push/tag.
- **Unresolved Uncertainties Remaining Outside Repository Verification:**
  1. Regional availability and cost/lead-time of identity validation for Azure Artifact Signing vs. CA hardware/cloud HSM signing (`G-11`).
  2. Whether the host hardware BIOS/UEFI supports hardware virtualization if enabling Windows Sandbox / Hyper-V is chosen (`G-01`).
  3. Real-world HTTP/auth behavior of the `7` cloud provider SDK adapters inside the packaged Electron binary (`G-06`), including rate-limit/timeout UX and post-restart live requests.
  4. Behavior of Microsoft Defender SmartScreen on clean Windows 10/11 systems for an unsigned beta installer vs. a newly issued OV/IV/EV signed installer.
  5. Live SQLite schema evolution (`v20 -> v21+`) on future post-`1.0.0` upgrades (`G-05`), which cannot be exercised until a future release introduces schema migration `021`.
