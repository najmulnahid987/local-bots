# Orbit Cross-Platform Release Workflow Guide

This guide describes the official GitHub Actions release pipeline defined in [`.github/workflows/release.yml`](../../.github/workflows/release.yml).

---

## 1. Workflow Triggers

The unified workflow supports three triggers:

1. **Pull Request Validation (`pull_request` to `main`):**
   - Triggers when changes touch application source (`src/**`), bundled resources (`resources/**`), build assets (`build/**`), packaging scripts (`scripts/packaging/**`), `electron-builder.yml`, `electron.vite.config.ts`, `package.json`, `package-lock.json`, `tsconfig*.json`, `vitest.config.ts`, `eslint.config.mjs`, `.nvmrc`, or `.github/workflows/release.yml`.
2. **Manual Validation (`workflow_dispatch`):**
   - Can be triggered manually from the GitHub Actions UI or via `gh workflow run release.yml --ref <branch>`.
3. **Official Tag Release (`push` tags `v[0-9]*.[0-9]*.[0-9]*`):**
   - Triggers when a semantic version tag (such as `v1.0.0`) is pushed to GitHub.

---

## 2. How PR & Manual Validation Work

On both `pull_request` and `workflow_dispatch`:

- **Platform Jobs (`windows-x64`, `linux-x64`, `macos-arm64`):**
  - Run with read-only permissions (`contents: read`).
  - Verify runner OS/architecture, Node.js `24.21.0`, lockfile dependency versions (`verify-runner-environment.mjs`), and `package.json` / `package-lock.json` version parity (`verify-release-tag.mjs`).
  - Run `npm ci`, `npm run build` (`typecheck` + `electron-vite build`), `npm run lint`, and Vitest suites (`npm test` on Windows and Linux; cross-platform and native OCR tests on macOS).
  - Package unsigned installers (`Orbit-<version>-win-x64-setup.exe`, `Orbit-<version>-linux-amd64.deb`, `Orbit-<version>-mac-arm64.dmg`), verify native Electron ABI 149 modules (`better-sqlite3` FTS5, `@napi-rs/canvas`) and OCR assets (`verify-electron-native-deps.mjs`), and generate build manifests (`generate-build-manifest.mjs`).
  - Upload per-platform workflow artifacts (`orbit-windows-x64-unsigned`, `orbit-linux-x64-deb-unsigned`, `orbit-macos-arm64-unsigned`).
- **Asset Contract Check (`verify-release-assets`):**
  - Runs with `contents: read` whenever mandatory Windows and Linux builds succeed on `pull_request` or `workflow_dispatch`.
  - Downloads the uploaded artifacts, runs `scripts/packaging/prepare-release-assets.mjs`, verifies `SHA256SUMS.txt` with `sha256sum -c`, and renders `RELEASE_NOTES.md` to the GitHub Actions job summary.
- **Safety Guarantee:** `prepare-draft-release` is skipped on `pull_request` and `workflow_dispatch`. No Git tags or GitHub Releases are created.

---

## 3. How Version Tags Trigger Official Draft Releases

When a version tag (e.g., `v1.0.0`) is pushed:

1. `scripts/packaging/verify-release-tag.mjs` validates that the tag matches semantic format `v<major>.<minor>.<patch>` and matches both `package.json` and `package-lock.json` (`1.0.0`). Mismatches fail immediately before building.
2. Windows x64 (`windows-2025`) and Linux x64 (`ubuntu-24.04`) are **mandatory**. macOS ARM64 (`macos-15`) is an **optional experimental preview**—a macOS failure fails the `macos-arm64` job visibly but does not block Windows/Linux draft release preparation, and macOS will be omitted from the release and marked unavailable in release notes.
3. Once `windows-x64` and `linux-x64` succeed, `prepare-draft-release` (the only job with `contents: write`) downloads the artifacts, validates manifests and checksums, generates `SHA256SUMS.txt` and `RELEASE_NOTES.md`, checks that no published release or existing draft already exists for that tag, and creates a **draft** GitHub Release via `gh release create --draft --verify-tag` using `GITHUB_TOKEN`.

---

## 4. Produced Release Artifacts

For version `<version>` (e.g., `1.0.0`):

| Platform / File | Filename | Role |
|---|---|---|
| **Windows x64** | `Orbit-<version>-win-x64-setup.exe` | Primary release installer (unsigned NSIS) |
| **Windows Manifest** | `build-manifest-win32-x64.json` | Provenance, SHA-256, runner, limitations |
| **Linux x64** | `Orbit-<version>-linux-amd64.deb` | Supported Debian/Ubuntu x64 installer (unsigned) |
| **Linux Manifest** | `build-manifest-linux-x64.json` | Provenance, SHA-256, runner, limitations |
| **macOS ARM64** *(if built)* | `Orbit-<version>-mac-arm64.dmg` | Experimental Apple Silicon preview (unsigned/unnotarized) |
| **macOS Manifest** *(if built)* | `build-manifest-darwin-arm64.json` | Provenance, SHA-256, runner, limitations |
| **Unified Checksums** | `SHA256SUMS.txt` | SHA-256 digests of all release installers & manifests |

---

## 5. How Checksums Are Generated & Verified

`scripts/packaging/prepare-release-assets.mjs` validates each downloaded installer against its platform `build-manifest-*.json`, computes fresh SHA-256 digests for the final release assets, writes `SHA256SUMS.txt` (excluding `SHA256SUMS.txt` itself), and immediately self-verifies every line. The workflow then verifies them again with `sha256sum -c SHA256SUMS.txt`.

End users can verify downloaded assets locally:

```bash
# Linux / macOS
sha256sum -c SHA256SUMS.txt
```

```powershell
# Windows PowerShell
Get-FileHash .\Orbit-1.0.0-win-x64-setup.exe -Algorithm SHA256
```

---

## 6. How to Manually Publish the Draft Release

1. Wait for the tag-triggered `Orbit Cross-Platform Release Pipeline` run to complete and inspect the `prepare-draft-release` job summary.
2. Open **GitHub → Releases** on `najmulnahid987/local-bots` and locate the **Draft** release for `v1.0.0`.
3. Verify all expected assets (`Orbit-1.0.0-win-x64-setup.exe`, `Orbit-1.0.0-linux-amd64.deb`, optional `Orbit-1.0.0-mac-arm64.dmg`, `build-manifest-*.json`, `SHA256SUMS.txt`) and review the disclosure notes (unsigned SmartScreen / Gatekeeper notices and Linux dependencies).
4. Complete any required clean-machine verification on the release assets, then click **Publish release** manually in the GitHub UI (or run `gh release edit v1.0.0 --draft=false`).
