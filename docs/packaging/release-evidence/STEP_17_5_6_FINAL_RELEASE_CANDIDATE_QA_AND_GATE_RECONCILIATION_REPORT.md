# Orbit — Step 17.5.6: Final Release Candidate QA & Gate Reconciliation Report

**Date:** 2026-12-24  
**Step:** Phase 17.5.6 (Final Release Candidate QA & Gate Reconciliation)  
**Repository Baseline:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`package.json` & `package-lock.json` `1.0.0`)  
**Release Verdicts:**
- **Internal Development Use:** **`GO`**
- **Limited Controlled Beta:** **`CONDITIONAL GO`** *(Not cleared for external handoff until `G-01`/`G-02` clean-machine verification and `G-06` [unless local-only preview] clear, with unsigned SmartScreen disclosure)*
- **Public Production Release (`1.0.0`):** **`NO-GO`** *(Blocked on `G-01`, clean-machine `G-02`, `G-06`, `G-11`, and `G-13` remote push/tag/approval)*

---

## 1. Baseline & Official Artifact Integrity

- **Branch / `HEAD`:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`3af1593` -> `5511dab` -> `7624054` intact).
- **Staged Files (`git diff --cached --name-only`):** `0` files (`0` unexpected tracked-file modifications).
- **Package Versions:** `package.json` = `1.0.0`, `package-lock.json` = `1.0.0`.
- **Official `dist/` Artifacts (Unchanged — No Rebuild Performed):**

| Artifact | Size (Bytes) | Verified SHA-256 (Matches `SHA256SUMS.txt` & Spec) | Authenticode |
|---|---|---|---|
| `dist/Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` |
| `dist/win-unpacked/Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| `dist/win-unpacked/resources/app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | N/A |

- **Production `%APPDATA%\local-first-ai-workspace` Isolation:** `app.sqlite` remained untouched at `351,080,448` bytes (`LastWriteTimeUtc: 2026-12-23T15:06:28.1186470Z`, `0` Orbit processes running during QA).

---

## 2. Evidence Reviewed & Documentation Consistency Check

Reviewed primary packaging specifications, release handoffs, and Phase `17.3`–`17.5` execution reports directly from disk:
- **Core Packaging & Handoff Docs:** `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`, `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`, `docs/packaging/WINDOWS_INSTALLATION_AND_UPGRADE.md`, `package.json`.
- **Phase `17.3`–`17.4` Reports:** `STEP_17_3_2`, `STEP_17_3_4`, `STEP_17_3_7`, `STEP_17_3_9`, `STEP_17_3_10`, `STEP_17_3_13`, `STEP_17_3_14`, `STEP_17_3_15`, `STEP_17_3_16`, `STEP_17_4_1`, `STEP_17_4_2`, `STEP_17_4_3`, `STEP_17_4_4`, `STEP_17_4_5`.
- **Phase `17.5` Reports:** `STEP_17_5_1`, `STEP_17_5_2`, `STEP_17_5_3`, `STEP_17_5_4`, `STEP_17_5_5`.

### Minor Historical Staleness Identified (Zero Material Gate Conflict)
1. `docs/packaging/WINDOWS_RELEASE_CHECKLIST.md` (`1.1`, `5.5`, `5.6`) still describes local release commits as uncommitted (`"remain uncommitted pending final approval"`), whereas local commits `3af1593`, `5511dab`, and `7624054` have been completed (with Step `17.4.5` and `17.5.1`–`17.5.6` reports remaining untracked).
2. `docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md` top metadata line (`line 5`) retains the `2026-12-23` / `Commit 0323223` audit stamp and its `G-13` row cites `3af1593` & `5511dab` (preceding Commit C `7624054`). Because every gate status (`Blocked`, `Partial`, `Passed`, `Not started`) in `RELEASE_READINESS_AND_MVP_HANDOFF.md` remains accurate and non-misleading, tracked files were left untouched to preserve clean commit baseline `7624054`.

---

## 3. Current Step 17.5.6 Automated QA Results

Executed directly against `main` (`7624054`) using `package.json` scripts (no build/packaging command run, `dist/` untouched):

| Check | Exact Command | Exit Code | Current Result (Step 17.5.6) | Comparison vs. Baseline (`STEP_17_4_1` / `17_3_7`) |
|---|---|---|---|---|
| **TypeScript Typecheck** | `npm run typecheck` (`typecheck:node && typecheck:web`) | **`0`** | Clean (`tsconfig.node.json` & `tsconfig.web.json`, `0` errors) | **Matches** (`0` regressions) |
| **ESLint** | `npm run lint` (`eslint --cache .`) | **`0`** | **`220` problems (`0` errors, `220` warnings)** | **Matches** (`0` errors, `220` pre-existing Prettier warnings) |
| **Full Vitest Suite** | `npm run test` (`vitest run`, `maxWorkers: 2`) | **`0`** | **`277` files passed (`277`), `3,826` tests passed (`3,826`), `0` failed, `0` skipped** (`372.54s`; `packaging-config.test.ts` completed in `17,582 ms` within its `30,000 ms` Test 2 budget) | **Matches** (`277/277` files, `3,826/3,826` tests — 3rd verified consecutive full-suite pass after Step 17.4.1) |
| **Production Build (`out/` & `dist/`)** | *Not re-run in Step 17.5.6 (restricted)* | *N/A* | Historical `npm run build` (`17.4.1`) & `npm run build:win` (`17.3.7`) passed `exit 0`; `0` source files changed since `17.3.7` rebuild (only `packaging-config.test.ts` + `vitest.config.ts` in Commit A and docs/`.gitignore` in Commit B/C). | Official `dist/` hashes unchanged |

---

## 4. Reconciled Release Gate Matrix (`G-01` – `G-13`)

| Gate | Final Status | Supporting Evidence | Scope & Limitations | Blocks Which Tiers? | Exact Action to Close |
|---|---|---|---|---|---|
| **G-01 — Clean-machine Windows installation** | **`Blocked`** | `STEP_17_3_1`, `17_3_11`, `17_5_4` | No clean Windows 10/11 x64 VM, Sandbox, or clean PC available (`IsAdmin: False`, machine-wide Git present). | **Controlled Beta** *(unless unpacked tech preview)* & **Public Prod** | Provision clean Win 10/11 x64 Sandbox/VM/PC without dev tools and complete non-admin NSIS install. |
| **G-02 — Clean-machine installed runtime** | **`Not started`** *(Clean)* / **`Passed`** *(Dev-host)* | `STEP_17_3_2`, `17_3_5`, `17_3_7`, `17_5_4` | Developer-host unpacked & NSIS-installed tests passed cleanly under `--user-data-dir`, but do **not** certify clean OS behavior. | **Controlled Beta** *(same as G-01)* & **Public Prod** | Execute runtime, SQLite, DPAPI, OCR, worker, single-instance, restart, and uninstall checks after `G-01` install. |
| **G-03 — Custom install path & shortcuts** | **`Passed`** *(Dev-host)* | `STEP_17_3_5`, `STEP_17_3_7` | Tested interactively on dev host (`Orbit-17.3.7-Test`, Desktop/Start Menu `Orbit.lnk`, HKCU Uninstall). | **None** *(confirm in G-01 VM smoke check)* | Confirm cleanly during `G-01` clean-machine test. |
| **G-04 — Uninstall & data preservation** | **`Passed`** *(Dev-host)* | `STEP_17_3_5`, `STEP_17_3_7` | `Uninstall Orbit.exe /currentuser` removed app/shortcuts/registry while preserving `userData` (`deleteAppDataOnUninstall: false`). | **None** *(confirm uninstall+reinstall in G-01)* | Confirm uninstall+reinstall continuity on clean machine during `G-01`. |
| **G-05 — Database migrations** | **`Partial`** *(Non-blocking for `1.0.0`)* | `STEP_17_3_14`, `17_5_5` | `001`–`020` validated (`22/22` Vitest DB/mig files `169/169` tests + isolated packaged Boot 1/Boot 2 `v20`); zero schema changes after `020`. Live `>v20` upgrade DDL untestable until future `021+`. | **None for `1.0.0`** | Re-verify live in-place upgrade only when a future release adds migration `021+`. |
| **G-06 — Real cloud BYOK inference** | **`Blocked`** | `STEP_17_3_2` §2, `17_3_13`, `17_5_2` | Packaged startup & SQLite isolation passed (`17.5.2`), but `0` API keys provided; live HTTPS chat, restart reuse, and revocation errors unexecuted. | **Controlled Beta** *(if cloud enabled)* & **Public Prod** | Provide temporary capped key via **Settings -> Providers**, test `Boot 1`/`Boot 2`/revocation, then revoke key. |
| **G-07 — DPAPI credential protection** | **`Passed`** *(Synthetic)* | `STEP_17_3_9` | Verified Windows DPAPI encryption (`cred_*.enc`), opaque DB refs, restart + `1.0.0 -> 1.0.0` continuity, and negative tamper modes with a synthetic credential — **not** real provider auth (`G-06`). | **None** *(live cloud tracked in G-06)* | Closed for local DPAPI storage; real provider key flow covered by `G-06`. |
| **G-08 — Backup & restore** | **`Passed`** *(Unpacked UI)* | `STEP_17_3_4` | Verified in unpacked `Orbit.exe` via real React UI + native `#32770` Save/Open dialogs, `2/2` SHA-256 restore, FTS5, `5/5` archive rejections, and restart integrity. | **None** *(smoke check on clean VM under G-01)* | Optionally repeat UI smoke check in installed clean-machine session (`G-01`/`G-02`). |
| **G-09 — Full automated tests** | **`Passed`** | `STEP_17_4_1`, **Step 17.5.6 live** | `277/277` files, `3,826/3,826` tests (`0` failed/skipped, `372.54s`), matching Step 17.4.1 (`2/2` repeat runs). | **None** | Closed. |
| **G-10 — Lint, typecheck, build quality** | **`Passed`** | `STEP_17_3_7`, **Step 17.5.6 live** | Step 17.5.6: `npm run typecheck` `exit 0`; `npm run lint` `0` errors (`220` Prettier warnings). Historical `npm run build` (`17.4.1`) & `npm run build:win` (`17.3.7`) `exit 0` with no app logic edits since. | **None** | Closed. |
| **G-11 — Authenticode signing** | **`Blocked`** | `STEP_17_3_15`, `17_3_16`, `17_5_3` | `CurrentUser\My` & `LocalMachine\My` empty (`0` certs); binaries `NotSigned`; Azure Public Trust ineligible from Bangladesh (`Certum`/`SSL.com` cloud HSM eligible externally). | **Public Prod** *(optional for Limited Beta with SmartScreen warning disclosure)* | Procure trusted cert (IV/OV/EV hardware token or cloud HSM), configure `electron-builder.yml`, sign & verify both binaries, update `SHA256SUMS.txt`. |
| **G-12 — Citation guard** | **`Passed`** *(Guard intact)* | `STEP_17_3_2` §4–§5 | `KnowledgeBaseOnlyPolicy` & `AgentTaskService` safely enforce `[KB_ONLY_REFUSAL]` when small 4.2B local model (`qwen3.5:4b`) omits `[n]` inline brackets. | **None** | Document recommendation for stronger models on strict Agent tasks; optional post-MVP UX polish. |
| **G-13 — Repository & publication** | **`Partial`** | `STEP_17_4_4`, `17_4_5` | Local commits `Passed` (`3af1593`, `5511dab`, `7624054`); remote `git push` `Not performed`; `v1.0.0` release tag `Not created`; `17.4.5` + `17.5.x` reports untracked; public approval `Pending`. | **Public Prod** | Commit/reconcile remaining closure evidence if desired, push `main`, and create `v1.0.0` tag **only** after target blockers close and user approves. |

---

## 5. Developer-Host vs. Clean-Machine Evidence Boundary

- **What Developer-Host Packaged Testing Established:** Unpacked `dist/win-unpacked/Orbit.exe` and dev-host NSIS installs proved internal app bundling, native `.node` module loading (`better-sqlite3`, `@napi-rs/canvas`), DOCX `utilityProcess` worker, bundled Tesseract OCR, SQLite WAL/`001`–`020` migrations, Windows DPAPI, single-instance locking, local Ollama RAG/Agent isolation, native backup dialogs, and uninstall `userData` retention — using `--user-data-dir` isolation on Windows 11 Pro x64.
- **What Developer-Host Testing Cannot Prove (`G-01` / Clean `G-02`):** Absence of subtle environmental assumptions from a developer machine (Visual C++ runtime state, system PATH / `Program Files\Git`, registry keys, antivirus/SmartScreen enforcement on an unseen host without dev certs, and clean first-run non-admin `%APPDATA%\local-first-ai-workspace` creation).

---

## 6. Release Risk Assessment

1. **A. Clean-Machine Verification (`G-01`, `G-02`):** Distributing the NSIS installer to users without clean-OS validation risks unseen OS dependency assumptions, first-run shortcut/SmartScreen failures, or install-directory permission issues outside the dev host.
2. **B. Cloud Provider Verification (`G-06`):** Although DPAPI encryption (`G-07`) and adapter unit tests passed, zero packaged real-HTTPS BYOK requests (`openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`) have executed — leaving TLS certificate handling, provider payload parsing, and real error responses in the packaged ASAR runtime unconfirmed live.
3. **C. Code Signing (`G-11`):** Application security (Electron sandbox, IPC validation, KB isolation, DPAPI encryption) is tested and strong, **but publisher identity verification is absent**. Shipping `NotSigned` binaries triggers Windows Defender SmartScreen (*"Windows protected your PC" / "Unknown publisher"*), blocking non-technical users and providing zero cryptographic assurance against installer tampering outside SHA-256 verification.
4. **D. Database Migration Boundary (`G-05`):** Safe and non-blocking for `1.0.0` (`v20` schema verified end-to-end across `22/22` Vitest files and packaged Boot 1/Boot 2), provided future releases introducing schema changes strictly ship numbered `021+` migrations and live upgrade verification from `1.0.0`.
5. **E. Repository Publication (`G-13`):** Local commits (`3af1593`, `5511dab`, `7624054`) secure source history locally only; until artifacts, checksums, and release docs are reconciled, pushed to `origin`, and tagged (`v1.0.0`) after gate closure, no verifiable remote release baseline exists.

---

## 7. Final Three-Tier Release Verdicts

### 1. Internal Development Use — **`GO`**
- **Decision:** **Approved (`GO`)** for internal developer testing and evaluation using `dist/win-unpacked/Orbit.exe` or `dist/Orbit-1.0.0-win-x64-setup.exe` with `--user-data-dir=<isolated-dir>`.
- **Basis & Limits:** `G-09` (`277/277` files, `3,826/3,826` tests), `G-10`, `G-05` (`001`–`020`), `G-07` (`DPAPI`), `G-08` (backup/restore), `G-12` (guard), and local `Ollama` packaged workflows are verified. Keep production `%APPDATA%` isolated and remember cloud BYOK (`G-06`) remains live-untested.

### 2. Limited Controlled Beta — **`CONDITIONAL GO`** *(Hold External Sharing Until Prerequisites Clear)*
- **Decision:** **`CONDITIONAL GO`** — Do **not** hand binaries to external beta testers until these minimum prerequisites and precautions are met:
  1. Clear **`G-01` + clean `G-02`** on at least one clean Windows 10/11 x64 VM/Sandbox/PC (or restrict explicitly to internal/technical evaluators using unpacked `Orbit.exe` with disclosed risk).
  2. Clear **`G-06`** live cloud BYOK smoke check (unless explicitly scoped as an **Ollama-only local AI preview**).
  3. Disclose explicitly in beta notes: (a) unsigned installer triggers Windows Defender SmartScreen (*"Unknown publisher"* — supply SHA-256 `AAC7D231...`), (b) no auto-updater (manual upgrade + KB export backup required), (c) legacy `com.electron.app` builds are separate installs, and (d) Windows x64 only (`mac`/`linux` unverified).
- A controlled beta is **not** equivalent to public production readiness.

### 3. Public Production Release (`Orbit 1.0.0`) — **`NO-GO`**
- **Decision:** **`NO-GO` (Blocked)**.
- **Release-Critical Blockers Preventing Public `1.0.0` Distribution:**
  1. **`G-01` (`Blocked`) & Clean `G-02` (`Not started`):** Zero clean-machine Windows 10/11 x64 installation/runtime verification completed.
  2. **`G-06` (`Blocked`):** Zero live cloud BYOK provider inference verified in the packaged application.
  3. **`G-11` (`Blocked`):** Unsigned executable and NSIS installer (`NotSigned` -> SmartScreen block for general public).
  4. **`G-13` (`Partial`):** Remote push, post-signing checksum/doc closure, `v1.0.0` release tag, and explicit release-lead approval pending.

---

## 8. Exact Actions Required Before Next Release Step

1. **Resolve `G-06`:** User supplies one temporary capped API key directly in Orbit UI (`Settings -> Providers`), runs Boot 1, Boot 2, and revocation/no-fallback checks, then revokes key (`STEP_17_5_2`).
2. **Resolve `G-01` / `G-02`:** User provides Admin-enabled Windows Sandbox, VM, or clean Windows 10/11 x64 PC to test the actual installer cleanly (`STEP_17_5_4`).
3. **Resolve `G-11` (for Public `1.0.0`):** User selects/completes CA KYC (e.g., Cloud-HSM commercial IV signing or hardware token), configures `electron-builder.yml` signing + RFC 3161 timestamping, rebuilds & signs `Orbit.exe` + installer, verifies signatures, updates `SHA256SUMS.txt`, and re-tests clean-machine install (`G-01`/`G-02`).
4. **Close `G-13` (Only After Approval):** Reconcile final checklist/handoff & Phase `17.4.5`–`17.5.x` reports into local Git cleanly, push `main`, and tag `v1.0.0`.

---

## 9. Final Git State & Privacy Scan

- **Branch / `HEAD`:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`0` staged files, `package.json` & `package-lock.json` = `1.0.0`, `dist/` SHA-256s unchanged).
- **Untracked Evidence Reports:** `STEP_17_4_5`, `STEP_17_5_1`, `STEP_17_5_2`, `STEP_17_5_3`, `STEP_17_5_4`, `STEP_17_5_5`, and this `STEP_17_5_6_FINAL_RELEASE_CANDIDATE_QA_AND_GATE_RECONCILIATION_REPORT.md` (`0` privacy/secret scan hits).
