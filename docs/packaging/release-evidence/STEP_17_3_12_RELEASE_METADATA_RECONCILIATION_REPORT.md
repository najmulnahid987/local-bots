# Orbit — Step 17.3.12: Release Metadata & Source Reconciliation Report

**Date:** 2026-12-22  
**Step:** Phase 17.3.12 (`package.json` / `package-lock.json` Version Reconciliation)  
**Authoritative Official Release Version:** `1.0.0` (`package.json` & `package-lock.json` reconciled to match `HEAD` `0323223` and `dist/` Step 17.3.7 candidate)  
**Authoritative Outcome:** **PASS**

---

## 1. Original Version Drift State Observed

At preflight on `main` (`03232230e007b34f645ddd16d73da094c18b3213`):

- Both `package.json` (`workingTreeSha256: C1582B5D169D5366BB6C1283F791EBB506DA14BDBA5D6F1378B1AE6E599375A3`, `indexSha256: 53D4DDF015AFD952741D469EBD4AB504B560115121CC86BDB6F5A274F848B811`) and `package-lock.json` (`workingTreeSha256: C767ED08B6B034EE36460F86F3082E484A57AC6A91B0B3F9944ACD161E9A5739`, `indexSha256: E55E3472FB023F78AD02796D424667A547A960ED2D72E2D5368BA45EEC181318`) showed `M ` (staged & working tree) at `"version": "1.0.1"`.
- Byte/normalized content comparison (`compare_pkg.cjs`) established:
  - `bakEqualsHeadNormalized: true` for both `package.json` and `package-lock.json` (`HEAD` carries `version: "1.0.0"` with LF line endings; `%TEMP%\orbit-17-3-10-pkg-backup\` carries `version: "1.0.0"` with CRLF line endings).
  - `wtDepsEqualBakDeps: true` — zero dependency, devDependency, script, or unrelated metadata changes existed in either file; `git diff --cached` contained **only** the `1.0.0 -> 1.0.1` version string lines from the temporary Step 17.3.10 experiment.
  - Repository search across `src/` and `electron-builder.yml` confirmed zero Orbit `1.0.1` references (`hardware-detection-service` matches were NVIDIA/Intel GPU driver version fixtures `31.0.15.*` / `31.0.101.*`).

---

## 2. Evidence Reviewed & Intended Release Version Conclusion

| Evidence Source | Observed Version | Conclusion |
|---|---|---|
| Git history (`git log -n 10`, `HEAD` `0323223`) | `1.0.0` | Repository baseline is `1.0.0`; no release bump commit exists. |
| Step 17.3.7 RC (`dist/Orbit-1.0.0-win-x64-setup.exe`, `SHA256SUMS.txt`) | `1.0.0` | Official Windows x64 candidate is `1.0.0`. |
| Step 17.3.10 Report | `1.0.1` temporary only | Explicitly scoped as an out-of-repo temporary test (`%TEMP%\orbit-17-3-10-release-candidate`), prohibited from permanently changing Orbit's version. |
| Release docs (`WINDOWS_RELEASE_CHECKLIST.md`, `RELEASE_READINESS_AND_MVP_HANDOFF.md`) | `1.0.0` | Official documentation targets `1.0.0`. |
| `%TEMP%\orbit-17-3-10-pkg-backup\` | `1.0.0` | Byte-for-byte pre-17.3.10 backups match `HEAD` (`0323223`). |

**Conclusion:** The intended official release version is conclusively **`1.0.0`**. The `1.0.1` state in `package.json` / `package-lock.json` was residual drift from the temporary Step 17.3.10 upgrade test.

---

## 3. Reconciliation Actions & Files Changed

- Restored `package.json` (`2,794` B, SHA-256 `A2D8E79DD794E905233352EEA4EAECC9D87396226D29BEA1C676CEEAF817AC2F`) and `package-lock.json` (`412,080` B, SHA-256 `B6F0B12F6C925E0051685CC266C8C10E17DA75E768229D66D40B3503C2FDDDE9`) from `%TEMP%\orbit-17-3-10-pkg-backup\`.
- Unstaged only those two entries in Git index (`git restore --staged -- package.json package-lock.json` + `git update-index --refresh package.json package-lock.json`) without running `git reset`, `git checkout`, or altering any unrelated modified or untracked files.
- Updated [`WINDOWS_RELEASE_CHECKLIST.md`](../WINDOWS_RELEASE_CHECKLIST.md) (`1.1`), [`RELEASE_READINESS_AND_MVP_HANDOFF.md`](../RELEASE_READINESS_AND_MVP_HANDOFF.md) (`G-13`), and created this report.
- Preserved `%TEMP%\orbit-17-3-10-pkg-backup\` and `%TEMP%\orbit-17-3-10-release-candidate\` untouched.

---

## 4. Source Consistency Validation Results

| Check | Command | Exit Code | Result |
|---|---|---|---|
| Staged diff | `git diff --cached` | `0` | Empty (`0` staged changes). |
| Package files diff vs `HEAD` | `git diff package.json package-lock.json` | `0` | Empty (`package.json` and `package-lock.json` absent from `git status --short`). |
| Lockfile consistency | `npm ci --dry-run --ignore-scripts` | `0` | Passed cleanly (`NPM_CI_DRY_EXIT=0`). |
| Production build & typecheck | `npm run build` (`typecheck && electron-vite build`) | `0` | `local-first-ai-workspace@1.0.0 build` succeeded (`BUILD_EXIT=0`). |

---

## 5. Official `dist/` Release Candidate Hashes (Before & After — Unchanged)

No release build (`build:win` / `build:unpack`) was run; all official `dist/` `1.0.0` artifacts remain byte-for-byte identical:

| Artifact | Size (Bytes) | Before Reconcile SHA-256 | After Reconcile SHA-256 |
|---|---|---|---|
| `dist\Orbit-1.0.0-win-x64-setup.exe` | `170,633,956` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` | `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82` |
| `dist\win-unpacked\Orbit.exe` | `246,372,352` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` | `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD` |
| `dist\win-unpacked\resources\app.asar` | `63,440,258` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` | `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E` |

---

## 6. Remaining Blockers & Gate Statuses

- **Resolved in Step 17.3.12:** Source/metadata version drift eliminated; `package.json`, `package-lock.json`, `out/`, and `dist/` are all consistently at `1.0.0`.
- **Unchanged Release Gates (Public Production remains NO-GO):**
  - **G-01 / G-02 (Clean-machine):** `Blocked` / `Not started` (Dev-host `G-02` `Passed`).
  - **G-05 (Upgrade):** `Partial` (forward `>v20` schema migration unexercised).
  - **G-06 (Live cloud inference):** `Blocked` (no real cloud API key).
  - **G-07 (Synthetic DPAPI), G-08 (Unpacked Backup/Restore), G-09 (Tests), G-10 (Lint):** `Passed`.
  - **G-11 (Authenticode signing):** `Blocked`.
  - **G-13 (Final commit & tag):** `Not started` (awaiting user approval after external gates).
