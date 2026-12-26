# Orbit — Phase 18, Step 18.6: CI Build Pipeline & Unsigned Target Packaging Report

**Phase:** Phase 18 — Cross-Platform Distribution (`darwin-arm64` & `linux-x64`)  
**Step:** 18.6 — CI Build Pipeline & Unsigned Target Packaging  
**Date:** December 26, 2026  
**Local Host Verification Environment:** Windows 11 (`win32-x64`), Node `v24.21.0`, npm `11.19.0`, Vitest `5.1.0`  
**Application Version:** `1.0.0` (unchanged)  
**HEAD Commit Baseline:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`main` == `origin/main`)

> [!IMPORTANT]
> **Execution Status Disclosure:** Because Step 18.6 prohibits commits and remote pushes, `.github/workflows/cross-platform-packaging.yml` and `scripts/packaging/*` have **not** executed on GitHub Actions `macos-15` or `ubuntu-24.04` runners yet. Native macOS ARM64 `.dmg`, native Linux `x64` `.deb`, and native macOS Tesseract 5.5.5 binary generation are **implemented and statically validated, but pending execution on native CI runners** after separate authorization to commit and push.

---

## 1. Initial Repository Baseline

- **Repository:** `najmulnahid987/local-bots`
- **Branch:** `main`
- **HEAD SHA:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22`
- **Staged files (`git diff --cached --name-only`):** None (`0`)
- **Verified Dependency Versions (unaltered in `package.json` and `package-lock.json`):**
  - App version: `1.0.0`
  - Node.js: `24.21.0`
  - npm: `11.19.0`
  - Electron: `44.10.2`
  - `electron-builder`: `26.18.0`
  - `better-sqlite3`: `13.0.3`
  - `@napi-rs/canvas`: `1.1.1`
  - `unpdf`: `2.1.0`
- **Preserved Prior Phase 18 Work:** All Step 18.1–18.5 changes and reports remain intact without reset, revert, or overwrite.

---

## 2. Current Runner Architecture Verification

- **Official Runner Targets Checked (December 26, 2026 via GitHub Docs):**
  - **macOS:** `macos-15` — Apple Silicon (`arm64`), 4 cores, 14 GB RAM, 14 GB SSD (specifically avoids `macos-15-intel`).
  - **Linux:** `ubuntu-24.04` — x64 (`x86_64`), 4 vCPUs, 16 GB RAM, 14 GB SSD, glibc (`Ubuntu 24.04 LTS Noble Numbat`).
- **Runtime Assertion Enforcement:** Both jobs execute OS/arch shell assertions (`uname -s` / `uname -m` / `ldd --version`) plus [`verify-runner-environment.mjs`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/verify-runner-environment.mjs) confirming exact target matching (`darwin-arm64`, `linux-x64` with glibc runtime present) and exact lockfile dependency versions (`44.10.2`, `26.18.0`, `13.0.3`, `1.1.1`, `1.0.0`).
- **Local Check Result:** Executed `node scripts/packaging/verify-runner-environment.mjs --target=win32-x64` on Windows 11 host (`verified: true`); native `macos-15` and `ubuntu-24.04` checks are **pending remote CI execution**.

---

## 3. GitHub Actions Workflow Architecture

Created [cross-platform-packaging.yml](file:///d:/projects_electron/local%20bots/project/.github/workflows/cross-platform-packaging.yml) defining two separate native build jobs:

- **Triggers:** `pull_request` (`branches: [main]`), `push` (`branches: [main]`), `workflow_dispatch`. Does **not** use `pull_request_target`.
- **Job A — `macos-arm64-unsigned` (`runs-on: macos-15`, `timeout-minutes: 45`):**
  1. Checks out exact revision via SHA-pinned `actions/checkout`.
  2. Asserts `Darwin` + `arm64`.
  3. Sets up Node `24.21.0` with npm cache via SHA-pinned `actions/setup-node`.
  4. Runs `verify-runner-environment.mjs --target=darwin-arm64`.
  5. Installs dependencies via `npm ci`.
  6. Compiles & relocates native Tesseract `5.5.5` + Leptonica `1.87.0` (`bash scripts/packaging/build-macos-tesseract-arm64.sh`).
  7. Runs `npm run typecheck`, `npm run lint`, and targeted cross-platform + native macOS OCR Vitest suites (`real-engine-ocr.test.ts`, `ocr-runtime-resolver.test.ts`, `credential-vault.test.ts`, `platform-runtime.test.ts`, `packaging-config.test.ts`, `ci-packaging-workflow.test.ts`, etc.).
  8. Invokes `node scripts/packaging/package-unsigned-target.mjs --target=darwin-arm64` to build unsigned `.app`/`.dmg`, verify native Electron ABI loading, verify `.dmg` mount contents, and write `.sha256` + `build-manifest-darwin-arm64.json`.
  9. Uploads `orbit-macos-arm64-unsigned` artifact (`retention-days: 14`, `if-no-files-found: error`).
- **Job B — `linux-x64-deb-unsigned` (`runs-on: ubuntu-24.04`, `timeout-minutes: 45`):**
  1. Checks out exact revision, asserts `Linux` + `x86_64` + glibc, sets up Node `24.21.0`, verifies runner environment.
  2. Verifies Ubuntu 24.04 package metadata (`apt-cache policy tesseract-ocr tesseract-ocr-eng tesseract-ocr-ben libgtk-3-0t64 libsecret-1-0`) and installs build tools + `tesseract-ocr`, `tesseract-ocr-eng`, `tesseract-ocr-ben`, and `fonts-lohit-beng-bengali` on the runner.
  3. Runs `npm ci`, `npm run typecheck`, `npm run lint`, and the **full `npm test` suite** cleanly on Linux x64.
  4. Builds unsigned `.deb` via `package-unsigned-target.mjs --target=linux-x64`, validates `dpkg-deb --info` / `--contents`, tests Electron native module loading inside `/opt/Orbit/Orbit`, and performs an isolated `sudo apt-get install -y ./dist/Orbit-*.deb` + `/usr/bin/tesseract --list-langs` + purge check.
  5. Uploads `orbit-linux-x64-deb-unsigned` artifact (`retention-days: 14`, `if-no-files-found: error`).

---

## 4. Workflow Security Configuration

- **Minimum Permissions:** Workflow-level `permissions: {}` and job-level `permissions: { contents: read }`. Zero write permissions requested.
- **No Pull-Request Secret Exposure / Zero Signing Credentials:** No secrets referenced (`CSC_LINK`, `APPLE_ID`, `APPLE_API_KEY` absent), `CSC_IDENTITY_AUTO_DISCOVERY: 'false'` set explicitly on macOS, and no GitHub Release creation actions (`softprops/action-gh-release` or `gh release create` prohibited).
- **Concurrency:** `group: ${{ github.workflow }}-${{ github.ref }}` with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
- **Action Commit-SHA Pinning (Verified via GitHub REST API on Dec 26, 2026):**
  - `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`
  - `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0`
  - `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`

---

## 5. Native Dependency Handling (`better-sqlite3`, `@napi-rs/canvas`, Electron 44 ABI)

Direct empirical inspection of installed `node_modules` and local Electron `44.10.2` (`process.versions.modules = 149`, Node `24.22.2`) established:
- **`better-sqlite3@13.0.3`:** Uses Node-API (`NAPI` verified in `binding.gyp`) and ships prebuilds for `darwin-arm64.node`, `linux-x64.node`, `win32-x64.node`, etc. Verified loading directly in local `electron` (`44.10.2` ABI `149`) without recompilation, confirming why `electron-builder.yml` sets `npmRebuild: false`.
- **`@napi-rs/canvas@1.1.1`:** Uses N-API with target optional packages (`@napi-rs/canvas-darwin-arm64` on macOS, `@napi-rs/canvas-linux-x64-gnu` on Linux). Verified loading in local `electron` (`44.10.2`).
- **Target Isolation & Live In-App Probe:** [`verify-electron-native-deps.mjs`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/verify-electron-native-deps.mjs) enforces target-only `.node` prebuild filters, zero leaked `.exe`/`.dll` files, and executes `ELECTRON_RUN_AS_NODE=1` inside the packaged `Orbit` binary (`Orbit.app/Contents/MacOS/Orbit` or extracted `/opt/Orbit/Orbit`) to run a real SQLite FTS5 query + `@napi-rs/canvas` PNG render against the packaged Electron binary.
- *(Real macOS `.app` and Linux `.deb` native-module execution remains pending CI runner execution.)*

---

## 6. macOS Tesseract Source and Build Provenance (`build-macos-tesseract-arm64.sh`)

Implemented [`build-macos-tesseract-arm64.sh`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/build-macos-tesseract-arm64.sh) to compile directly on `macos-15` (`arm64`) without substituting precompiled third-party binaries or Homebrew's `tesseract`:
- **Tesseract `5.5.5` (Released Nov 26, 2026):** Cloned from official `https://github.com/tesseract-ocr/tesseract.git`, asserting exact tag commit SHA `4292f6890aa86ef64eba32090358f40f69dd6d28` (Apache-2.0). *(Windows `5.5.3.20260724` binary remains untouched.)*
- **Leptonica `1.87.0` (Released Dec 24, 2025):** Downloaded from official release URL `https://github.com/DanBloomberg/leptonica/releases/download/1.87.0/leptonica-1.87.0.tar.gz`, verified against official SHA-256 `c73363397f96eb1295602bf44d708a994ad42046c791bf03ea0505d829bdb6a7` (BSD-2-Clause).
- **Homebrew Image Codecs (Build-Time Only, Staged into App):** `libpng`, `jpeg-turbo`, `libtiff`, `webp`, `openjpeg`, `giflib`, `libarchive` versions recorded automatically into `resources/bin/tesseract/darwin-arm64/manifest.json`.
- **Relocation & Apple Silicon Execution:** Recursively collects all non-system `.dylib`s via `otool -L`, rewrites references via `install_name_tool` to `@executable_path/` (binary) and `@loader_path/` (libraries), refreshes linker-equivalent ad-hoc CDHash (`codesign --force --sign -`, zero Developer ID cert/entitlements) strictly so Apple Silicon XNU allows execution after Mach-O edits, and fails the build if `/opt/homebrew`, `/usr/local`, or build paths remain in `otool -L`. Copies licenses to `resources/bin/tesseract/darwin-arm64/licenses/`.

---

## 7. macOS ARM64 `.dmg` Result

- **Configuration:** Configured in `electron-builder.yml` (`mac.target: dmg/arm64`, no Intel/Universal, `mac.extraResources` staging `resources/bin/tesseract/darwin-arm64` → `bin/tesseract/darwin-arm64`) and invoked with `CSC_IDENTITY_AUTO_DISCOVERY=false`, `-c.mac.identity=null`, `-c.mac.notarize=false`.
- **Verification Implemented:** Checks `.app` signature contains no `Developer ID` authority, validates zero `.exe`/`.dll`, runs `verify-electron-native-deps.mjs`, attaches `.dmg` read-only via `hdiutil attach`, verifies internal `tesseract` + `ben.traineddata` presence, and generates `.sha256` + `build-manifest-darwin-arm64.json`.
- **Status:** **PENDING** — Workflow and script implemented, awaiting native `macos-15` GitHub Actions execution (not built on Windows).

---

## 8. Linux x64 `.deb` Dependency and Package Result

- **Ubuntu 24.04 (`noble`) Package Metadata Checked (Dec 26, 2026 via `packages.ubuntu.com/noble`):**
  - Confirmed `tesseract-ocr`, `tesseract-ocr-eng`, `tesseract-ocr-ben` in `universe`.
  - Confirmed `libgtk-3-0t64` provides `libgtk-3-0` and `libatspi2.0-0t64` provides `libatspi2.0-0`, matching `electron-builder.yml` `deb.depends` alongside `libnotify4`, `libnss3`, `libxss1`, `libxtst6`, `xdg-utils`, `libuuid1`, and `libsecret-1-0`.
- **Verification Implemented:** Runs `dpkg-deb --info` (`Architecture: amd64` + required `Depends`), `dpkg-deb --contents` (zero `.exe`/`.dll`/`darwin-arm64`, tessdata present), `verify-electron-native-deps.mjs` against extracted `/opt/Orbit/Orbit`, and clean isolated `sudo apt-get install -y` + purge test on the `ubuntu-24.04` runner.
- **Status:** **PENDING** — Implemented in workflow/scripts, awaiting native `ubuntu-24.04` GitHub Actions execution.

---

## 9. Native OCR Execution Results

- **macOS ARM64 (`macos-15`):** Script verifies `file` (`Mach-O 64-bit executable arm64`), `lipo -archs` (`arm64`), `otool -L`, `tesseract --version`, `--list-langs` (`eng`, `ben`) with isolated `env -i` + `TESSDATA_PREFIX`, and CI runs `real-engine-ocr.test.ts`. **Pending native CI run.**
- **Linux x64 (`ubuntu-24.04`):** CI verifies `/usr/bin/tesseract --version`, `--list-langs` (`eng`, `ben`), installs `fonts-lohit-beng-bengali` for canvas glyph rendering, and runs `npm test` (which includes `real-engine-ocr.test.ts` and `ocr-runtime-resolver.test.ts`). **Pending native CI run.**

---

## 10. Electron Native-Module Verification

Verified locally on Windows 11 with Electron `44.10.2` (`node 24.22.2`, `modules 149`) that both `better-sqlite3@13.0.3` (SQLite + FTS5) and `@napi-rs/canvas@1.1.1` (`createCanvas` PNG output) load cleanly under Electron ABI. Native macOS `darwin-arm64` and Linux `x64` Electron loading checks are automated in `verify-electron-native-deps.mjs` and **pending CI execution**.

---

## 11. Artifact Filenames, Sizes and SHA-256 Hashes

No CI run has executed yet because workflow commits/pushes are restricted in Step 18.6; therefore **no macOS or Linux installer binaries exist yet and zero hashes are fabricated**:
- Planned macOS CI artifact bundle: `orbit-macos-arm64-unsigned` → `dist/Orbit-1.0.0-mac-arm64.dmg`, `.sha256`, `dist/build-manifest-darwin-arm64.json` (**PENDING**)
- Planned Linux CI artifact bundle: `orbit-linux-x64-deb-unsigned` → `dist/Orbit-1.0.0-linux-amd64.deb` (or `linux-x64.deb`), `.sha256`, `dist/build-manifest-linux-x64.json` (**PENDING**)

---

## 12. Tests Executed and Exact Results (Local Windows Host, Post-Final-Edit)

1. **`npx vitest run` (`8` targeted workflow, packaging, OCR, vault, runtime, lifecycle & platform files):**
   - `ci-packaging-workflow.test.ts`: `4` passed *(workflow YAML syntax, minimal permissions, triggers, concurrency, verified 40-char SHAs, script SHA pinning, `verifyEnvironment()` arch/glibc enforcement, `buildManifestData()` & tamper check)*
   - `packaging-config.test.ts`: `6` passed
   - `platform.test.ts`: `7` passed
   - `app-lifecycle.test.ts`: `5` passed
   - `ocr-runtime-resolver.test.ts`: `13` passed
   - `tesseract-engine.test.ts`: `7` passed
   - `credential-vault.test.ts`: `23` passed
   - `platform-runtime.test.ts`: `11` passed
   - **Total:** **`8` files passed, `76` tests passed, `0` failed, `0` skipped** (`2.54s`).
2. **`node scripts/packaging/verify-runner-environment.mjs --target=win32-x64`:** Passed (`exit 0`, confirmed `1.0.0`, Node `24.21.0`, npm `11.19.0`, Electron `44.10.2`, `electron-builder` `26.18.0`, `better-sqlite3` `13.0.3`, `@napi-rs/canvas` `1.1.1`).
3. **`npm run typecheck` (`typecheck:node` + `typecheck:web`):** Passed (`exit 0`).
4. **Targeted `npx eslint` (`ci-packaging-workflow.test.ts` + all 4 `scripts/packaging/*.mjs`):** Passed (`0` errors, `0` warnings).
5. **`npm run lint` (full repository):** Passed (`exit 0`, `0` errors; `220` pre-existing Prettier formatting warnings in unrelated files).
6. **`actionlint` check:** Not installed locally on Windows host (`actionlint? false`); workflow YAML validated statically via `yaml` parser in `ci-packaging-workflow.test.ts`.

---

## 13. Workflow Execution Status

**Implemented but not executed remotely.**

Once authorized to commit and push in a separate step:
1. Commit approved Phase 18 changes (including `.github/workflows/cross-platform-packaging.yml` and `scripts/packaging/`) cleanly to a branch/PR or `main`.
2. Push to `origin` or trigger `gh workflow run "Cross-Platform Unsigned Packaging (macOS arm64 & Linux x64)"` via GitHub Actions UI/CLI.
3. Wait for `macos-arm64-unsigned` (`macos-15`) and `linux-x64-deb-unsigned` (`ubuntu-24.04`) to finish green, download artifacts (`orbit-macos-arm64-unsigned`, `orbit-linux-x64-deb-unsigned`), verify SHA-256 manifests with `generate-build-manifest.mjs --verify`, and attach build logs/hashes to close Step 18.6 execution evidence.

---

## 14. Unsigned Artifact Status

All artifacts configured in Step 18.6 are strictly internal unsigned CI candidates (`candidateStatus: "UNSIGNED_INTERNAL_CI_CANDIDATE"`, `signed: false`, `notarized: false`, `mac.identity: null`, `CSC_IDENTITY_AUTO_DISCOVERY: "false"`). macOS `.app` and `.dmg` must **never** be described as Developer ID signed or Gatekeeper-trusted; on macOS, users cannot open unsigned/quarantined apps normally until Step 18.7 signs and notarizes them.

---

## 15. Deferred AppImage Decision

Linux **AppImage remains intentionally deferred**. Only `.deb` (`x64`) is built in Step 18.6 because `.deb` resolves `tesseract-ocr`, `tesseract-ocr-eng`, `tesseract-ocr-ben`, and desktop library dependencies (`libsecret-1-0`, GTK/NSS) reliably through Ubuntu/Debian `apt`, whereas a self-contained AppImage would require bundling relocatable Linux `tesseract` + shared `.so` dependencies (`AppRun` / `LD_LIBRARY_PATH` / FUSE handling) without clear MVP ROI.

---

## 16. Exact Files Created or Modified in Step 18.6

**Created (`8` new files):**
- [`.github/workflows/cross-platform-packaging.yml`](file:///d:/projects_electron/local%20bots/project/.github/workflows/cross-platform-packaging.yml)
- [`scripts/packaging/verify-runner-environment.mjs`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/verify-runner-environment.mjs)
- [`scripts/packaging/build-macos-tesseract-arm64.sh`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/build-macos-tesseract-arm64.sh)
- [`scripts/packaging/verify-electron-native-deps.mjs`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/verify-electron-native-deps.mjs)
- [`scripts/packaging/generate-build-manifest.mjs`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/generate-build-manifest.mjs)
- [`scripts/packaging/package-unsigned-target.mjs`](file:///d:/projects_electron/local%20bots/project/scripts/packaging/package-unsigned-target.mjs)
- [`src/main/ci-packaging-workflow.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/ci-packaging-workflow.test.ts)
- [`docs/packaging/release-evidence/STEP_18_6_CI_BUILD_PIPELINE_UNSIGNED_PACKAGING_REPORT.md`](file:///d:/projects_electron/local%20bots/project/docs/packaging/release-evidence/STEP_18_6_CI_BUILD_PIPELINE_UNSIGNED_PACKAGING_REPORT.md)

**Modified:** `0` existing source/config files touched in Step 18.6 (`electron-builder.yml`, `package.json`, `package-lock.json`, and Windows artifacts untouched).

---

## 17. Remaining Step 18.7–18.9 Dependencies

- **Step 18.7:** Acquire/configure Apple Developer ID Application certificate & App Store Connect notarization credentials in CI secrets (protected branch/tag only, never PRs), perform inside-out signing of `resources/bin/tesseract/darwin-arm64/` + `Orbit.app` + `.dmg`, run `xcrun notarytool submit --wait`, staple ticket (`xcrun stapler staple`), and verify `spctl --assess -vvv`.
- **Step 18.8:** Download CI artifacts and execute clean-machine Apple Silicon macOS and Ubuntu 24.04 / Debian 12 VM installation, Keychain/libsecret, OCR, and Ollama runtime checks.
- **Step 18.9:** Final cross-platform QA sign-off and release documentation.

---

## 18. Final Git State and Privacy Scan Result

- **Git Branch & HEAD:** `main` at `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`0` staged files, `0` new commits, `0` remote pushes).
- **Official Windows `1.0.0` Release Artifacts (Verified Unchanged):**
  - `dist/Orbit-1.0.0-win-x64-setup.exe`: `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist/win-unpacked/Orbit.exe`: `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist/win-unpacked/resources/app.asar`: `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`
- **Privacy & Secret Scan:** Automated scan of `docs/packaging/release-evidence/STEP_18_6_CI_BUILD_PIPELINE_UNSIGNED_PACKAGING_REPORT.md` found `0` API keys, `0` private key headers, `0` user profile paths, and `0` secrets.
