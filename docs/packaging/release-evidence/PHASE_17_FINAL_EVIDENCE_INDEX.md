# Orbit — Phase 17 Final Evidence Index (`1.0.0`, Windows x64)

> **NOTICE — LOCAL EVIDENCE INVENTORY ONLY:** This document is a local repository evidence index and release-closure inventory for engineering and release-review use. It is **not** a public release announcement, security certification, or publication approval.

---

## 1. Orbit Windows `1.0.0` Release Baseline

| Property | Verified Value |
|---|---|
| **Product / App ID** | `Orbit` / `com.orbit.app` (`Orbit.exe`, internal package `local-first-ai-workspace`) |
| **Release Candidate Version** | `1.0.0` (`package.json`, `package-lock.json`) |
| **Persistent `userData` Path** | `%APPDATA%\local-first-ai-workspace` (`database\app.sqlite`, schema `v20`) |
| **Git Branch & `HEAD`** | `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`[ahead 3]` relative to `origin/main`) |
| **Local Commit Chain** | `0323223` -> `3af159322a696ec6d65c239625ba3508f294b1de` (Commit A) -> `5511dab6cbb37a8797ea4c1763720d6aa288e125` (Commit B) -> `7624054662815cd592f48aa041f1e4be1c0115d6` (Commit C) |
| **Release Tags** | None created (`git tag --list`: `phase-1-complete`, `pre-phase-1-scaffold` only) |

---

## 2. Official Release Candidate Artifacts (`SHA256SUMS.txt`)

| Artifact Path | Size (Bytes) | Verified SHA-256 | Authenticode Status |
|---|---|---|---|
| `dist/Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` |
| `dist/win-unpacked/Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| `dist/win-unpacked/resources/app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | N/A |

---

## 3. Core Release & Packaging Documentation Locations

- [`README.md`](../../../README.md) — Developer setup, Windows x64 initial release summary, production build/packaging commands, and doc links.
- [`docs/packaging/WINDOWS_X64_PACKAGING.md`](../WINDOWS_X64_PACKAGING.md) — `electron-builder.yml` architecture, ASAR allowlist, OCR deduplication, and native module packaging.
- [`docs/packaging/WINDOWS_INSTALLATION_AND_UPGRADE.md`](../WINDOWS_INSTALLATION_AND_UPGRADE.md) — Assisted per-user NSIS behavior, `userData` compatibility, DPAPI credentials, manual upgrades, uninstall retention, and SmartScreen warning disclosure.
- [`docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`](../WINDOWS_RELEASE_CHECKLIST.md) — Phase 17 release verification checklist (`1.1`–`5.6`).
- [`docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`](../RELEASE_READINESS_AND_MVP_HANDOFF.md) — Consolidated release-readiness specification, gate table, external testing runbooks, and release recommendations.
- [`docs/packaging/release-evidence/SHA256SUMS.txt`](./SHA256SUMS.txt) — Authoritative SHA-256 manifest for the Step 17.3.7 unsigned `1.0.0` RC artifacts.

---

## 4. Completed Step 17.4 & Step 17.5 Evidence Reports

*(Prior Step `17.2`–`17.3` baseline artifacts `BUILD_ENVIRONMENT_AND_CONTENTS_REPORT.md`, `PACKAGED_VERIFICATION_REPORT.md`, and `STEP_17_3_1` through `STEP_17_3_17` remain preserved in this directory.)*

### Step 17.4 Reports
| Filename | What This Report Proves |
|---|---|
| [`STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md`](./STEP_17_4_1_TEST_SUITE_RELIABILITY_REPORT.md) | Root-caused the `15s` Vitest timeout (`app-builder-lib` CJS/schema load spike), verified `maxWorkers: 2` + `30_000 ms` across `2/2` consecutive `277/277` (`3,826/3,826`) passing runs, plus `typecheck`, `lint`, and `build` (`G-09` closed). |
| [`STEP_17_4_2_SOURCE_CONTROL_AUDIT_REPORT.md`](./STEP_17_4_2_SOURCE_CONTROL_AUDIT_REPORT.md) | Audited every modified source, test, UI, and documentation diff, planned Commit A (`10` files) and Commit B, and flagged local host path sanitization before committing. |
| [`STEP_17_4_3_REPOSITORY_SANITIZATION_REPORT.md`](./STEP_17_4_3_REPOSITORY_SANITIZATION_REPORT.md) | Sanitized host usernames/paths across committed reports, added `/credentials/`, `/test-data/`, and `*.enc` to `.gitignore` with validation, aligned `README.md`, and cleared all commit candidates (`0` leaks). |
| [`STEP_17_4_4_LOCAL_COMMITS_REPORT.md`](./STEP_17_4_4_LOCAL_COMMITS_REPORT.md) | Executed and verified Commit A (`3af1593`, `10` files) and Commit B (`5511dab`, `24` files), confirmed `0` unintended edits and `dist/` checksum invariance, and updated `G-13` handoff status cleanly. |
| [`STEP_17_4_5_FINAL_REPOSITORY_CLOSURE_REPORT.md`](./STEP_17_4_5_FINAL_REPOSITORY_CLOSURE_REPORT.md) | Committed Commit C (`7624054`, `2` docs files), confirmed `36` committed entries (`35` unique paths), clean post-Commit-C working tree, and preserved `1.0.0` / zero push or tag discipline. |

### Step 17.5 Reports
| Filename | What This Report Proves |
|---|---|
| [`STEP_17_5_1_EXTERNAL_RELEASE_BLOCKER_EXECUTION_PLAN.md`](./STEP_17_5_1_EXTERNAL_RELEASE_BLOCKER_EXECUTION_PLAN.md) | Revalidated `7624054` baseline and `G-01`–`G-13`, defined the prioritized external blocker resolution sequence (`G-06` -> `G-01`/`G-02` -> `G-11` -> signed `G-01`/`G-02` -> `G-13`), and documented the 3-tier decision matrix. |
| [`STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md`](./STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md) | Verified isolated packaged `Orbit.exe` startup, `v20` SQLite init, and production `userData` isolation; closed with `G-06 = Blocked` because zero temporary cloud API keys were entered at the UI checkpoint, and cleaned `%TEMP%\orbit-g06-verify`. |
| [`STEP_17_5_3_AUTHENTICODE_SIGNING_REPORT.md`](./STEP_17_5_3_AUTHENTICODE_SIGNING_REPORT.md) | Confirmed `0` code-signing certs in `CurrentUser\My` / `LocalMachine\My`, verified `NotSigned` binaries & vendored `signtool.exe`, assessed Bangladesh eligibility (Azure Public Trust ineligible; Cloud-HSM commercial IV eligible), and kept `G-11 = Blocked`. |
| [`STEP_17_5_4_CLEAN_MACHINE_INSTALL_AND_RUNTIME_REPORT.md`](./STEP_17_5_4_CLEAN_MACHINE_INSTALL_AND_RUNTIME_REPORT.md) | Inspected Windows Sandbox, Hyper-V, VirtualBox, VMware, QEMU, and local accounts; confirmed no qualifying clean environment exists without Admin/external PC, verified pre-transfer SHA-256 `AAC7D231...`, and kept `G-01 = Blocked`, clean `G-02 = Not started`. |
| [`STEP_17_5_5_DATABASE_MIGRATION_GATE_DISPOSITION_REPORT.md`](./STEP_17_5_5_DATABASE_MIGRATION_GATE_DISPOSITION_REPORT.md) | Independently audited `001`–`020` SQL migrations, transactional runner, and `0` schema diffs since `cc7b92f`; passed `22/22` Vitest DB/mig suites (`169/169` tests) and packaged Boot 1/Boot 2 disk DB checks; kept `G-05 = Partial` *(satisfied & non-blocking for `1.0.0`)*. |
| [`STEP_17_5_6_FINAL_RELEASE_CANDIDATE_QA_AND_GATE_RECONCILIATION_REPORT.md`](./STEP_17_5_6_FINAL_RELEASE_CANDIDATE_QA_AND_GATE_RECONCILIATION_REPORT.md) | Executed live Step 17.5.6 QA (`npm run typecheck` `exit 0`, `npm run lint` `0` errors / `220` warnings, `npm run test` `277/277` files / `3,826/3,826` tests), reconciled `G-01`–`G-13`, and issued the three formal tier verdicts. |
| [`STEP_17_5_7_FINAL_EVIDENCE_AND_LOCAL_REPOSITORY_CLOSURE_REPORT.md`](./STEP_17_5_7_FINAL_EVIDENCE_AND_LOCAL_REPOSITORY_CLOSURE_REPORT.md) | Final local evidence consolidation, local vs. remote readiness separation, and handoff baseline verification (`HEAD` `7624054`, `0` staged, `dist/` untouched). |

---

## 5. Final Release-Gate Matrix (`G-01` – `G-13`) & Remaining Blockers

| Gate | Final Status | Scope / Notes | Blocks Which Tiers? |
|---|---|---|---|
| **G-01** | `Blocked` | Clean-machine Windows 10/11 x64 NSIS installation (no clean VM/Sandbox/PC available) | **Controlled Beta** *(unless unpacked tech preview)* & **Public Prod** |
| **G-02** | `Not started` *(Clean)* / `Passed` *(Dev-host)* | Clean-machine installed runtime pending `G-01`; dev-host NSIS & unpacked verified | **Controlled Beta** *(same as G-01)* & **Public Prod** |
| **G-03** | `Passed` *(Dev-host)* | Custom install directory & Desktop/Start Menu shortcuts (`STEP_17_3_7`) | **None** *(confirm in G-01)* |
| **G-04** | `Passed` *(Dev-host)* | Uninstall & `%APPDATA%\local-first-ai-workspace` preservation (`STEP_17_3_7`) | **None** *(confirm in G-01)* |
| **G-05** | `Partial` *(Non-blocking for `1.0.0`)* | Migrations `001`–`020` verified (`STEP_17_5_5`); live `>v20` upgrade DDL awaits future `021+` | **None for `1.0.0`** |
| **G-06** | `Blocked` | Live cloud BYOK inference & error UX (`STEP_17_5_2`) | **Controlled Beta** *(if cloud enabled)* & **Public Prod** |
| **G-07** | `Passed` *(Synthetic DPAPI)* | Local DPAPI `.enc`, restart & same-version continuity (`STEP_17_3_9`) | **None** *(live cloud in G-06)* |
| **G-08** | `Passed` *(Unpacked UI)* | Interactive UI ZIP export/restore & `#32770` OS dialogs (`STEP_17_3_4`) | **None** *(repeat in G-01)* |
| **G-09** | `Passed` | `277/277` files, `3,826/3,826` tests (`exit 0`, Step `17.5.6`) | **None** |
| **G-10** | `Passed` | `typecheck` `exit 0`, `lint` `0` errors (`220` warnings) + `17.3.7` build | **None** |
| **G-11** | `Blocked` | Trusted Authenticode signing (`NotSigned`, `0` certs available, `STEP_17_5_3`) | **Public Prod** *(optional for Beta with SmartScreen disclosure)* |
| **G-12** | `Passed` *(Guard intact)* | `[KB_ONLY_REFUSAL]` guard enforced on uncited 4.2B local output (`STEP_17_3_2`) | **None** |
| **G-13** | `Partial` | Local commits `Passed` (`3af1593`, `5511dab`, `7624054`); push, `v1.0.0` tag, approval `Pending` | **Public Prod** |

---

## 6. Three Release Verdicts

- **Internal Development Use:** **`GO`** — Supported now with isolated `--user-data-dir`.
- **Limited Controlled Beta:** **`CONDITIONAL GO`** — Hold external sharing until **`G-01` + clean `G-02`** pass and **`G-06`** clears (unless restricted to an Ollama-only local preview), with explicit SmartScreen and manual-upgrade disclosures.
- **Public Production Release (`Orbit 1.0.0`):** **`NO-GO`** — Blocked on **`G-01`**, **clean `G-02`**, **`G-06`**, **`G-11`**, and **`G-13`** (remote publication & release approval).
