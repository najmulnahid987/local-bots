# Orbit — Step 17.3.11: Clean-Machine Windows Installation & Runtime Verification Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.11 (`G-01` & `G-02` Clean-Machine Windows Installation & Packaged Runtime)  
**Target Installer:** `dist/Orbit-1.0.0-win-x64-setup.exe` (`AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`)  
**Authoritative Outcome:** **BLOCKED** — No genuinely clean Windows 10/11 x64 VM, Windows Sandbox, Hyper-V/VirtualBox/VMware/QEMU guest, separate clean Windows PC, or secondary clean Windows user account is available on the host. `G-01` remains **Blocked** and clean-machine `G-02` remains **Not started**.

---

## 1. Artifact Hashes, Metadata & Source-Drift Preflight

Confirmed against `docs/packaging/release-evidence/SHA256SUMS.txt` and `electron-builder.yml` without rebuilding or overwriting `dist/`:

| Artifact | Size (Bytes) | Version / Product | Arch / PE | SHA-256 | Authenticode |
|---|---|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `Orbit` `1.0.0` (`fileVer=1.0.0`, `appId: com.orbit.app`) | NSIS x86 stub (`0x014C`) delivering x64 | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `NotSigned` |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `Orbit` `1.0.0.0` (`fileVer=1.0.0`, `appId: com.orbit.app`) | Windows x64 (`0x8664`) | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `NotSigned` |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `local-first-ai-workspace` `1.0.0` | ASAR (`com.orbit.app` present) | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | — |

- **Observed Source/Artifact Metadata Drift:** At preflight (`2026-12-22T12:14Z`), `package.json` and `package-lock.json` on disk and in the Git staging index (`M `) carried temporary `"version": "1.0.1"` (`mtime: 2026-12-22T12:11:28Z`), whereas the verified Step 17.3.7 release candidate in `dist/` was built at `2026-12-22T09:12:43Z` with version `1.0.0`. Per Step 17.3.11 restrictions, the candidate was **not** silently rebuilt, and no `git reset` was executed; original `1.0.0` backups remain preserved at `%TEMP%\orbit-17-3-10-pkg-backup\`.

---

## 2. Testing Environment Details

| Property | Live Observed Value |
|---|---|
| Host OS | `Microsoft Windows 11 Pro`, Version `10.0.26300`, Build `26300`, `64-bit` |
| Current Account | `<LOCAL_HOST>\<LOCAL_USER>` (`isAdmin: false`, developer user account) |
| Developer Tooling Present | `node.exe` (`fnm`), `npm.ps1`, `git.exe`, `code.cmd`, Orbit repo & `%APPDATA%\local-first-ai-workspace` (`4,546` files) |

---

## 3. Clean-Machine Availability Assessment

All clean-environment probes ran live in Step 17.3.11:

| Candidate Clean Environment | Live Check Result | Reason Unavailable |
|---|---|---|
| Windows Sandbox | `windowsSandboxExe: false` | Executable missing; `Get-WindowsOptionalFeature` requires Administrator elevation (`"The requested operation requires elevation"`). |
| Hyper-V | `hyperVService: null`, `hyperVVmconnect: false` | Service/client not installed or enabled. |
| VirtualBox | `{}` (`VBoxManage.exe` absent) | Not installed on host. |
| VMware Workstation / Player | `{}` (`vmrun.exe` / `vmplayer.exe` absent) | Not installed on host. |
| QEMU | `[]` (`qemu-system-x86_64` absent) | Not installed on host. |
| WSL | `"The Windows Subsystem for Linux is not installed."` | Not installed, and Linux subsystem cannot execute Windows NSIS GUI flows. |
| Secondary Clean Windows Account (`Get-LocalUser`) | Only `<LOCAL_USER>` (`Enabled: true`); `Administrator`, `DefaultAccount`, `Guest`, `WDAGUtilityAccount` all `Enabled: false` | No secondary clean user exists; creating accounts requires Admin approval. |
| Separate Clean Windows 10/11 x64 PC | Unavailable | Not accessible in this environment. |

Because developer-host verification (`Steps 17.3.5, 17.3.7, 17.3.8, 17.3.9, 17.3.10`) ran on a host containing Node.js, npm, Git, VS Code, and repository tooling, it cannot be substituted for clean-machine certification.

---

## 4–9. Clean-Machine Execution Sections (Blocked / Not Executed)

| Section | Check Area | Status | Notes |
|---|---|---|---|
| **§4** | Clean-machine installer integrity, SmartScreen capture & per-user install (`G-01`) | `Blocked` | Pending clean Windows 10/11 x64 environment. *(Developer-host NSIS install/uninstall passed in Steps 17.3.5 & 17.3.7.)* |
| **§5** | Clean-machine first launch, renderer sandbox, SQLite WAL/migrations & diagnostics (`G-02`) | `Not started` | Pending §4 install on clean machine. *(Developer-host installed runtime passed in Steps 17.3.5 & 17.3.7.)* |
| **§6** | Clean-machine no-key Local AI (Ollama) setup, model pull, prompt & restart persistence | `Not started` | Pending clean machine. *(Developer-host Ollama `qwen3.5:4b` inference & restart persistence passed in Step 17.3.2 unpacked runtime.)* |
| **§7** | Clean-machine Knowledge Base workflow (KB, Bot, TXT, PDF/DOCX, search, grounded RAG citations, restart) | `Not started` | Pending clean machine. *(Verified on developer host in Steps 17.3.2, 17.3.7, 17.3.8, 17.3.10.)* |
| **§8** | Clean-machine security, `safeStorage` DPAPI & `userData` isolation checks | `Not started` | Pending clean machine. *(Verified on developer host including Step 17.3.9 DPAPI lifecycle.)* |
| **§9** | Clean-machine uninstall, `userData` retention & reinstall continuity | `Not started` | Pending clean machine. *(Developer-host uninstall + `userData` retention passed in Steps 17.3.5, 17.3.7, 17.3.8, 17.3.9, 17.3.10.)* |

### Actionable Clean-Machine Execution Procedure (Target: Step 17.3.7 Candidate `AAC7D231...`)

Execute [`STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md) using the updated Step 17.3.7 installer hash (`AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`) on a clean Windows 10/11 x64 VM, Windows Sandbox (enabled with Administrator approval), or separate clean Windows x64 PC:

1. **Clean Preflight:** Verify `Get-Command node, npm, git, code` returns nothing and `%LOCALAPPDATA%\Programs\Orbit` / `%APPDATA%\local-first-ai-workspace` are absent.
2. **Checksum & Non-Admin Install:** Copy `Orbit-1.0.0-win-x64-setup.exe` only, confirm `SHA256 = AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`, run as standard user, capture SmartScreen prompt (*More info -> Run anyway*), confirm no UAC elevation, verify Desktop/Start Menu `Orbit.lnk` and HKCU uninstall registration.
3. **First Launch & Security:** Confirm `Orbit` renders, `window.process`/`window.require` are `undefined`, `<userData>\database\app.sqlite` initializes outside the install dir (`WAL`, `foreignKeys: 1`, `v20`), `safeStorage` reports available, and second launch focuses existing window without duplicate DB handles.
4. **Local AI + KB Workflow:** Install or connect Ollama, pull a small supported model, run prompt + restart persistence, create KB & Bot, import synthetic TXT + PDF/DOCX, confirm indexing, search markers, ask grounded question expecting citations, and verify restart persistence.
5. **Uninstall & Reinstall:** Close Orbit, uninstall via **Windows Settings -> Apps -> Installed apps**, confirm install dir/shortcuts removed while `%APPDATA%\local-first-ai-workspace` survives, reinstall `Orbit-1.0.0-win-x64-setup.exe`, and confirm existing KB/Bot/documents reopen cleanly.

---

## 10. Exact Git Status

`git status --short` on `main` (`0323223`):

```text
 M README.md
 M docs/packaging/WINDOWS_RELEASE_CHECKLIST.md
 M docs/packaging/release-evidence/SHA256SUMS.txt
M  package-lock.json
M  package.json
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

## 11. Remaining Release Blockers

Public Production remains **NO-GO**:
- **G-01 / G-02 (Clean-machine):** Blocked on external clean Windows 10/11 x64 VM, Administrator-enabled Windows Sandbox, or separate clean PC (`STEP_17_3_11_CLEAN_MACHINE_INSTALLATION_REPORT.md`).
- **G-05:** `Partial` (forward `>v20` schema migration unexercised).
- **G-06:** `Blocked` (real cloud provider API key & remote inference test).
- **G-11:** `Blocked` (Authenticode code signing certificate).
- **G-13:** `Not started` (resolve `package.json`/`package-lock.json` `1.0.1` drift vs `1.0.0`, commit release docs/fixes cleanly, and tag only after external approval).
