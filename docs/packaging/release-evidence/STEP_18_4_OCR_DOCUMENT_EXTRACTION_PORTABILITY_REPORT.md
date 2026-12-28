# Orbit — Phase 18, Step 18.4: OCR & Document Extraction Portability Report

**Phase:** Phase 18 — Cross-Platform Distribution (`darwin-arm64` & `linux-x64`)  
**Step:** 18.4 — OCR & Document Extraction Portability  
**Date:** December 25, 2026  
**Host Verification Environment:** Windows 11 (`win32-x64`), Node `v24.21.0`, Vitest `5.1.0`, `electron-builder` `26.18.0`  
**Application Version:** `1.0.0` (unchanged)  
**HEAD Commit Baseline:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (`main` == `origin/main`)

---

## 1. Initial Repository and Working-Tree Baseline

- **Repository:** `najmulnahid987/local-bots`
- **Branch:** `main`
- **HEAD / `origin/main` SHA:** `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22`
- **Staged changes (`git diff --cached --name-only`):** None (`0` staged files)
- **Prior Phase 18 Deliverables Preserved Intact:**
  - `docs/packaging/cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md`
  - `docs/packaging/release-evidence/STEP_18_1_CROSS_PLATFORM_READINESS_AUDIT_REPORT.md`
  - `docs/packaging/release-evidence/STEP_18_2_OS_ABSTRACTION_LIFECYCLE_PACKAGING_FOUNDATION_REPORT.md`
  - `docs/packaging/release-evidence/STEP_18_3_CROSS_PLATFORM_CREDENTIAL_SECURITY_REPORT.md`
- **Package & Dependencies:** No packages installed, upgraded, or modified; `package.json` version remains `1.0.0`; `git diff package-lock.json` is empty.
- **Prior Uncommitted Work Preserved:** All Step 18.2 (`platform.ts`, `app-lifecycle.ts`, `electron-builder.yml`, etc.) and Step 18.3 (`credential-vault`, provider dialogs, privacy service, etc.) modifications remain preserved without reset, revert, or stash.

---

## 2. Existing OCR Architecture Audit

Audit of the live extraction pipeline prior to Step 18.4 edits established:

1. **Executable Discovery (`NativeTesseractEngine`):** Previously hardcoded `tesseract.exe` / bare `tesseract` lookups under `<resources>/bin/tesseract/` with no platform/architecture target discrimination (`win32-x64` vs `darwin-arm64` vs `linux-x64`), no trusted Linux system path lookup, and no POSIX `X_OK` permission validation.
2. **Process Execution:** `childProcess.spawn(exePath, args, { shell: false, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })` with `TESSDATA_PREFIX` passed directly in `env`. On POSIX (`darwin`/`linux`), `detached: true` was missing, preventing `process.kill(-pid, 'SIGKILL')` in `terminateProcessTree` from signaling a dedicated child process group reliably. Raw `stderrOutput.slice(0, 500)` was also appended without path sanitization on non-zero exit.
3. **Command Arguments:** `[imagePath, outputBasePath, '-l', language, '--psm', String(psm), 'tsv']` passed cleanly as an argument array with `shell: false`.
4. **Temporary Image & TSV File Management (`OcrTempStorageManager`):** Used `os.tmpdir()/local-first-ai-workspace-ocr/<uuid>`. On macOS (`/tmp` → `/private/tmp`, `/var` → `/private/var`), calling `dirPath = path.resolve(this.baseTempDir, jobId)` before `canonicalBase = fs.realpathSync(this.baseTempDir)` risked prefix-comparison failures against symlinked temp roots. Page index validation and restrictive POSIX directory permissions (`0o700`) were also not enforced.
5. **Language Data (`tessdata`):** Resolved `<resources>/tessdata` cleanly in dev/packaged modes, but lacked per-language component validation (`eng`, `ben`, `eng+ben`) before spawning and lacked Debian/Ubuntu system `tessdata` fallback paths.
6. **Worker Isolation & Pipeline (`PdfOcrPipeline`, `UtilityProcessExecutionBoundary`):** `UtilityProcessExecutionBoundary` propagates `ORBIT_RESOURCES_PATH: process.resourcesPath` into `docx-parser-worker.ts`, which invokes `PdfOcrPipeline` and `unpdf` + `@napi-rs/canvas` (`PdfPageRenderer`).
7. **Limits & Protections (Preserved Unchanged):**
   - `BASELINE_DPI: 150`, `RETRY_DPI: 300`
   - `MAX_PAGE_DIMENSION: 4096`, `MAX_PAGE_PIXELS: 16_777_216`
   - `PER_PAGE_TIMEOUT_MS: 30_000`, `TOTAL_DOCUMENT_TIMEOUT_MS: 300_000`
   - `MIN_CONFIDENCE_THRESHOLD: 50.0`
   - Selective OCR triggers only on `OCR_REQUIRED` pages; born-digital text pages bypass OCR.

---

## 3. Windows Runtime Preservation

The bundled Windows x64 Tesseract distribution was verified intact and unmodified:

- **Directory:** `resources/bin/tesseract/` (`57` files total: `tesseract.exe`, `55` DLL dependencies, and `manifest.json`; `93.11 MB` reported runtime footprint in `manifest.json`).
- **Executable:** `resources/bin/tesseract/tesseract.exe` (`5.5.3.20260724`, `1,867,784` bytes, SHA-256 `C66F0F12ED76F6AA455DAC97684BBC86756D6A732380BEE09122454CFDA3F420`).
- **Packaging Filter Isolation:** `win.extraResources` copies `resources/bin` → `bin` with explicit filter `['**/*', '!**/darwin-arm64/**', '!**/linux-x64/**']` so Windows installers never accidentally ship future macOS/Linux staging directories while preserving every Windows DLL and `tesseract.exe` intact.
- **Official Windows `1.0.0` Release Artifacts:** Verified untouched (hashes listed in Section 17).

---

## 4. Cross-Platform Resolver Design (`ocr-runtime-resolver.ts`)

Implemented [`ocr-runtime-resolver.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/ocr-runtime-resolver.ts) backed by Step 18.2's centralized [`platform.ts`](file:///d:/projects_electron/local%20bots/project/src/main/platform.ts) (`getPlatformCapabilities`, `resolveResourcesBasePath`, `formatExecutableName`, `isPathContainedInDirectory`) with zero duplicated OS detection logic:

| Target | Expected Executable Lookup | Tessdata Lookup Strategy | Rejection Behavior |
|---|---|---|---|
| `win32-x64` | Bundled `<resources>/bin/tesseract/tesseract.exe` | Bundled `<resources>/tessdata` | Clear missing resource / language pack errors |
| `darwin-arm64` | Bundled `<resources>/bin/tesseract/darwin-arm64/tesseract` (fallback `<resources>/bin/tesseract/tesseract`, never `.exe`) | Bundled `<resources>/tessdata` | Rejects non-executable binary (`not_executable`) or missing `eng`/`ben` |
| `linux-x64` | Trusted read-only system paths (`TRUSTED_LINUX_TESSERACT_PATHS`: `/usr/bin/tesseract`, `/usr/local/bin/tesseract`) + optional `<resources>/bin/tesseract/linux-x64/tesseract` | Bundled `<resources>/tessdata` first, fallback to Debian/Ubuntu paths (`TRUSTED_LINUX_TESSDATA_PATHS`: `/usr/share/tesseract-ocr/5/tessdata`, `/usr/share/tesseract-ocr/4.00/tessdata`, `/usr/share/tesseract-ocr/tessdata`, `/usr/share/tessdata`) | Actionable `apt-get` remediation identifying missing engine or missing language pack |
| Other (`darwin-x64`, `linux-arm64`, `win32-arm64`, `freebsd-x64`) | Not supported | N/A | Rejects cleanly with `status: 'unsupported_target'` (`EXTRACTION_OCR_ENGINE_UNAVAILABLE`) |

Additional resolver guarantees:
- **Bundled Symlink Containment:** Bundled executables resolve `realpathSync` and are checked with `isPathContainedInDirectory` so symlink escapes out of `<resources>` are blocked.
- **Permission vs Missing Differentiation:** Uses `fs.statSync().isFile()` and POSIX `fs.accessSync(target, fs.constants.X_OK)` to distinguish `'not_executable'` from `'missing_executable'`.
- **Language Component Validation:** `parseOcrLanguageComponents()` validates individual language codes in `'eng'`, `'ben'`, and `'eng+ben'`, confirms each `<lang>.traineddata` file exists with `size > 0`, and rejects malformed/injection strings (e.g. `'eng; rm -rf /'`).
- **Unicode & Space Support:** Safe `path.resolve` / `path.join` handling validated with spaces and Bengali Unicode directory/file names.
- **Typed Error Mapping:** `toOcrRuntimeError()` maps `'missing_tessdata'` and `'missing_language_pack'` to `DocumentErrors.extractionOcrLanguageUnavailable(...)` and engine unavailability/permission failures to `DocumentErrors.extractionOcrEngineUnavailable(...)`.

---

## 5. macOS ARM64 Runtime Strategy

- **Target Staging Directory:** `resources/bin/tesseract/darwin-arm64/` documented by contract in [`README.md`](file:///d:/projects_electron/local%20bots/project/resources/bin/tesseract/darwin-arm64/README.md) (no unverified or third-party binaries committed or downloaded on Windows).
- **Packaging Mapping:** `mac.extraResources` in [`electron-builder.yml`](file:///d:/projects_electron/local%20bots/project/electron-builder.yml) maps `resources/bin/tesseract/darwin-arm64` → `bin/tesseract/darwin-arm64` in `Orbit.app/Contents/Resources/bin/tesseract/darwin-arm64/`. Windows `.exe`/`.dll` assets are completely excluded from `mac`.
- **Relocatable Dynamic Libraries:** Step 18.6 native Apple Silicon CI assembly must bundle `tesseract` (`arm64` Mach-O) plus all non-system `.dylib` dependencies (Leptonica and image codecs) and rewrite all `/opt/homebrew/...` or `/usr/local/...` install names to `@executable_path/` / `@loader_path/` via `install_name_tool` + `otool -L` verification—without `DYLD_LIBRARY_PATH` or `com.apple.security.cs.allow-dyld-environment-variables`.
- **Inside-Out Signing Inventory (Step 18.7):** Sign all bundled `.dylib`s first, then the `tesseract` executable, then `Orbit.app` under Hardened Runtime.

---

## 6. Linux x64 `.deb` Dependency Strategy

- **Package Manager Integration:** Checked installed `app-builder-lib` (`26.18.0`) `FpmTarget.js` (`getDefaultDepends("deb")`) directly: specifying `deb.depends` replaces Electron's default list. Therefore, [`electron-builder.yml`](file:///d:/projects_electron/local%20bots/project/electron-builder.yml) preserves all `9` default Electron `.deb` dependencies AND declares the Debian/Ubuntu Tesseract packages:
  - Electron defaults preserved: `libgtk-3-0`, `libnotify4`, `libnss3`, `libxss1`, `libxtst6`, `xdg-utils`, `libatspi2.0-0`, `libuuid1`, `libsecret-1-0` (also needed for Step 18.3 Secret Service integration)
  - Added OCR dependencies: `tesseract-ocr`, `tesseract-ocr-eng`, `tesseract-ocr-ben`
- **Trusted Executable Lookup:** Linux resolver intentionally never scans mutable `$PATH` directories, user home directories, or workspaces; it checks read-only system locations (`/usr/bin/tesseract`, `/usr/local/bin/tesseract`) plus optional bundled override location.
- **Scope Preserved:** `.deb` (`x64`) only—no `.rpm`, Flatpak, Snap, or Linux `arm64` implemented; AppImage OCR bundling remains out of scope for Step 18.4.

---

## 7. English and Bengali `tessdata` Handling

- **Shared `resources/tessdata/` Preserved Unchanged:**
  - `eng.traineddata`: `4,113,088` bytes, SHA-256 `7D4322BD2A7749724879683FC3912CB542F19906C83BCC1A52132556427170B2` (`tesseract-ocr/tessdata_fast` commit `87416418657359cb625c412a48b6e1d6d41c29bd`, Apache-2.0)
  - `ben.traineddata`: `855,841` bytes, SHA-256 `31163084C279AAEBD376216F0C3D5C17AD4B5FEE8DB49DAE79C20000B5DE5964` (`tesseract-ocr/tessdata_fast` commit `87416418657359cb625c412a48b6e1d6d41c29bd`, Apache-2.0)
  - `configs/` and `manifest.json` preserved intact.
- **Packaged Availability:** Top-level `extraResources` continues copying `resources/tessdata` → `tessdata` and `resources/licenses` → `licenses` across Windows, macOS, and Linux, giving consistent integer LSTM quality for `eng`, `ben`, and `eng+ben` while Debian/Ubuntu `/usr/share/tesseract-ocr/*/tessdata` remains a verified system fallback on Linux.
- **Licenses Preserved:** `TESSERACT-LICENSE.txt` (Apache-2.0), `LEPTONICA-LICENSE.txt`, and `TESSDATA-FAST-LICENSE.txt` (Apache-2.0) remain shipped in `resources/licenses/`.

---

## 8. Process Execution and Security Hardening

- **`NativeTesseractEngine` ([`tesseract-engine.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/tesseract-engine.ts)):**
  - Strictly preserves `shell: false`, `windowsHide: true`, and argument array passing (no string interpolation or shell evaluation).
  - Sets `detached: capabilities.usesPosixPermissions` when spawning child processes so `terminateProcessTree(pid)` (`process.kill(-pid, 'SIGKILL')`) terminates child process groups cleanly on macOS and Linux.
  - Pre-validates executable permissions, tessdata directory, and requested `eng`/`ben`/`eng+ben` traineddata files via `resolveOcrRuntime(...)` before spawning.
  - Maps `ENOENT` and `EACCES` spawn/error events distinctly to `EXTRACTION_OCR_ENGINE_UNAVAILABLE`.
  - Redacts filesystem paths (`[path]`) and credential patterns via `DiagnosticSanitizer.sanitize(...)` in child `stderr` before surfacing errors (`<= 300` chars).
  - Deletes partial `.tsv` outputs (`removePartialOutputQuietly`) on timeout, abort, error, or non-zero exit.
- **`OcrTempStorageManager` ([`temp-storage-manager.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/temp-storage-manager.ts)):**
  - Fixes macOS `/tmp` → `/private/tmp` and `/var` → `/private/var` canonicalization mismatch by creating/ensuring the temp base via `ensureSecureDirectorySync` (`0o700` on POSIX), resolving `canonicalBase = fs.realpathSync(this.baseTempDir)` first, deriving `dirPath = path.resolve(canonicalBase, jobId)`, and verifying containment with `isPathContainedInDirectory(canonicalBase, dirPath)`.
  - Enforces positive integer validation (`assertValidPageNumber`) on generated page image/TSV temp paths.
- **`PdfOcrPipeline` ([`pdf-ocr-pipeline.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/pdf-ocr-pipeline.ts)):**
  - Preserves graceful mixed-PDF warnings and honest `EXTRACTION_OCR_ENGINE_UNAVAILABLE` rejection while attaching platform remediation guidance from `NativeTesseractEngine.resolveRuntime(...)` when available.

---

## 9. Document Extraction Regression Results

All non-OCR and OCR document extraction pathways were re-verified after final edits:
- Born-digital PDF text extraction, multi-column layout reconstruction, blank/boundary page preservation, password-protected/corrupt/empty PDF rejection (`pdf-extractor.test.ts`, `pdf-fidelity.test.ts`).
- Scanned PDF selective OCR with real Windows Tesseract `5.5.3` on both English and Bengali (`real-engine-ocr.test.ts`) plus `TesseractTestDouble` unit isolation (`pdf-ocr-pipeline.test.ts`, `page-renderer.test.ts`, `page-classifier.test.ts`, `tsv-parser.test.ts`).
- DOCX fidelity, TXT/Markdown fidelity, extractor registry (23 canonical formats), `DocumentExtractionService`, `UtilityProcessExecutionBoundary` worker isolation, and `WorkspacePathGuard` containment.

---

## 10. Packaging Configuration Changes

Updated [`electron-builder.yml`](file:///d:/projects_electron/local%20bots/project/electron-builder.yml):
1. `win.extraResources`: Added `filter: ["**/*", "!**/darwin-arm64/**", "!**/linux-x64/**"]` under `resources/bin -> bin` so Windows builds exclude cross-platform staging subdirectories while preserving `resources/bin/tesseract/*`.
2. `mac.extraResources`: Added `from: resources/bin/tesseract/darwin-arm64`, `to: bin/tesseract/darwin-arm64` (keeps Windows `.exe`/DLLs excluded).
3. `deb.depends`: Declared Electron default dependencies plus `tesseract-ocr`, `tesseract-ocr-eng`, `tesseract-ocr-ben`.
4. Added packaging assertions in [`packaging-config.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/packaging-config.test.ts) using `app-builder-lib`'s `getFileMatchers` and `computeFileSets` across `WinPackager`, `MacPackager`, and `LinuxPackager`.

---

## 11. Native Binary Provenance and Availability

| Target | Asset | Source & Version | Arch | License | Available in Repo? | SHA-256 (Verified) |
|---|---|---|---|---|---|---|
| `win32-x64` | `resources/bin/tesseract/tesseract.exe` + `55` DLLs | `tesseract-ocr` upstream `5.5.3.20260724` | `x64` | Apache-2.0 (`tesseract`), LGPL/BSD/MIT deps | **Yes** | `C66F0F12ED76F6AA455DAC97684BBC86756D6A732380BEE09122454CFDA3F420` |
| Shared (`win32`/`darwin`/`linux`) | `resources/tessdata/eng.traineddata` | `tesseract-ocr/tessdata_fast` (`87416418...`) | Architecture-independent | Apache-2.0 | **Yes** | `7D4322BD2A7749724879683FC3912CB542F19906C83BCC1A52132556427170B2` |
| Shared (`win32`/`darwin`/`linux`) | `resources/tessdata/ben.traineddata` | `tesseract-ocr/tessdata_fast` (`87416418...`) | Architecture-independent | Apache-2.0 | **Yes** | `31163084C279AAEBD376216F0C3D5C17AD4B5FEE8DB49DAE79C20000B5DE5964` |
| `darwin-arm64` | `resources/bin/tesseract/darwin-arm64/tesseract` + `.dylib`s | Native Apple Silicon macOS assembly (Step 18.6) | `arm64` | Apache-2.0 + dep notices | **No** (contract `README.md` only; intentionally NOT fabricated on Windows) | Pending Step 18.6 macOS build |
| `linux-x64` | System `tesseract` + `tesseract-ocr-eng` + `tesseract-ocr-ben` | Ubuntu/Debian apt packages via `.deb` `Depends` | `x64` | Apache-2.0 | Installed on target Debian/Ubuntu system at package install | Managed by apt/dpkg on target OS |

---

## 12. Exact Files Modified and Created in Step 18.4

**Modified:**
- [`electron-builder.yml`](file:///d:/projects_electron/local%20bots/project/electron-builder.yml)
- [`src/main/documents/extraction/ocr/index.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/index.ts)
- [`src/main/documents/extraction/ocr/tesseract-engine.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/tesseract-engine.ts)
- [`src/main/documents/extraction/ocr/temp-storage-manager.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/temp-storage-manager.ts)
- [`src/main/documents/extraction/ocr/pdf-ocr-pipeline.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/pdf-ocr-pipeline.ts)
- [`src/main/packaging-config.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/packaging-config.test.ts)

**Created:**
- [`src/main/documents/extraction/ocr/ocr-runtime-resolver.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/ocr-runtime-resolver.ts)
- [`src/main/documents/extraction/ocr/ocr-runtime-resolver.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/ocr-runtime-resolver.test.ts)
- [`src/main/documents/extraction/ocr/tesseract-engine.test.ts`](file:///d:/projects_electron/local%20bots/project/src/main/documents/extraction/ocr/tesseract-engine.test.ts)
- [`resources/bin/tesseract/darwin-arm64/README.md`](file:///d:/projects_electron/local%20bots/project/resources/bin/tesseract/darwin-arm64/README.md)
- [`docs/packaging/release-evidence/STEP_18_4_OCR_DOCUMENT_EXTRACTION_PORTABILITY_REPORT.md`](file:///d:/projects_electron/local%20bots/project/docs/packaging/release-evidence/STEP_18_4_OCR_DOCUMENT_EXTRACTION_PORTABILITY_REPORT.md)

*(All Step 18.1–18.3 edits and reports remain untouched.)*

---

## 13. Tests Executed and Exact Results (Post-Final-Edit)

All checks below ran after the final edit on December 25, 2026:

1. **Targeted Vitest Suites (`19` files, `226` tests — PASSED, `0` failed, `0` skipped):**
   - `ocr-runtime-resolver.test.ts`: `13` passed *(win32 real-file resolution; mocked darwin-arm64 & linux-x64 resolution; unsupported OS/arch; Linux apt remediation; missing tessdata; missing `ben`; `not_executable` POSIX permissions; dev/packaged & Unicode/space paths; symlink escape block; language injection rejection)*
   - `tesseract-engine.test.ts`: `7` passed *(mocked `child_process.spawn`: `shell: false`, `eng`/`ben`/`eng+ben` arg arrays, pre-spawn missing `ben` rejection, timeout + process-tree termination + TSV cleanup, missing exe, sync/async `EACCES`, non-zero stderr redaction + cleanup, Unicode/space temp dir lifecycle)*
   - `real-engine-ocr.test.ts`: `9` passed *(REAL Windows `tesseract.exe` 5.5.3 on English & Bengali images, scanned PDFs, mixed PDF, SQLite + FTS5)*
   - `pdf-ocr-pipeline.test.ts`: `6` passed
   - `page-renderer.test.ts`: `5` passed
   - `page-classifier.test.ts`: `9` passed
   - `tsv-parser.test.ts`: `7` passed
   - `process-tree-terminator.test.ts`: `2` passed
   - `runtime-paths.test.ts`: `4` passed
   - `packaging-config.test.ts`: `6` passed *(including Step 18.4 target exclusion/inclusion and `.deb` depends assertions)*
   - `platform.test.ts`: `7` passed
   - `pdf-extractor.test.ts`: `12` passed
   - `pdf-fidelity.test.ts`: `14` passed
   - `extractor-registry.test.ts`: `7` passed
   - `extraction-service.test.ts`: `11` passed
   - `execution-boundary.test.ts`: `5` passed
   - `docx-fidelity.test.ts`: `36` passed
   - `txt-markdown-fidelity.test.ts`: `41` passed
   - `workspace-path-guard.test.ts`: `25` passed
2. **TypeScript Typecheck (`npm run typecheck`):** PASSED (`typecheck:node` + `typecheck:web`, exit `0`).
3. **Targeted ESLint on all `8` Step 18.4 TS files (`npx eslint ...`):** PASSED (`0` errors, `0` warnings).
4. **Repository ESLint (`npm run lint`):** PASSED (`exit 0`, `0` errors; `222` pre-existing formatting warnings in unrelated files).

---

## 14. Native Platform Testing Still Pending

Mocked cross-platform unit tests on Windows verify TypeScript resolver logic, POSIX error mapping, containment checks, and packaging rules, **not** native OS runtime execution. The following remain **pending real hardware/OS execution**:

- **macOS Apple Silicon (`darwin-arm64`):** Real Mach-O `arm64` Tesseract execution inside `Orbit.app`, `@loader_path` / `@executable_path` dylib resolution (`otool -L`), POSIX `0o700` temp directory creation under `/private/var/folders`, `detached: true` process-group termination via `SIGKILL`, Hardened Runtime execution with Developer ID signing, English & Bengali scanned PDF OCR inside packaged `utilityProcess`.
- **Linux x64 (`linux-x64`):** Real `.deb` installation (`dpkg -i` / `apt-get install -f`) resolving `tesseract-ocr`, `tesseract-ocr-eng`, `tesseract-ocr-ben`, and all 9 Electron system library depends cleanly on clean Ubuntu 22.04/24.04 / Debian 12 VMs, real `/usr/bin/tesseract` invocation on English & Bengali PDFs, missing-dependency UX behavior before `tesseract-ocr-ben` is installed, and `SIGKILL` process-group cleanup.

---

## 15. Step 18.6 Build Dependencies

Before building the macOS `arm64` DMG and Linux `x64` `.deb` in Step 18.6:
1. Run native Apple Silicon (`macos-14` / `macos-15`) assembly script to populate `resources/bin/tesseract/darwin-arm64/` with `tesseract` (`arm64`), relocated `.dylib`s (`otool -L` clean of `/opt/homebrew`), codec license notices, and an `arm64` `manifest.json` with verified SHA-256 hashes.
2. Run Linux `.deb` build on `ubuntu-22.04` / `ubuntu-24.04` (`x64`) and confirm `dpkg-deb -I Orbit-1.0.0-linux-x64.deb` lists all `Depends` accurately without broken package resolution.

---

## 16. Remaining Work for Steps 18.5–18.9

- **Step 18.5:** Local Ollama runtime detection, process/endpoint handling, and cross-platform hardware detection parity.
- **Step 18.6:** GitHub Actions CI build workflows + native macOS `arm64` Tesseract dylib assembly + Linux `.deb` build verification.
- **Step 18.7:** macOS inside-out Developer ID code signing (including `.dylib`s and `tesseract`), Apple notarization, and stapler verification.
- **Step 18.8:** Clean-machine installation & runtime verification on real Apple Silicon macOS and Ubuntu/Debian Linux VMs.
- **Step 18.9:** Final cross-platform QA sign-off and release documentation.

---

## 17. Final Git State, Release Integrity, and Privacy Scan

- **Git Branch & HEAD:** `main` at `ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22` (matches `origin/main`).
- **Staged Files:** None (`0`).
- **Official Windows `1.0.0` Release Artifacts (Verified Unchanged):**
  - `dist/Orbit-1.0.0-win-x64-setup.exe`: `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist/win-unpacked/Orbit.exe`: `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist/win-unpacked/resources/app.asar`: `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`
- **Privacy & Secret Scan:** Executed automated scan against `docs/packaging/release-evidence/STEP_18_4_OCR_DOCUMENT_EXTRACTION_PORTABILITY_REPORT.md` checking for API key prefixes (`sk-`, `sk-ant-`, `sk-proj-`, `AIza`, `gsk_`, `pplx-`, `xai-`, `AKIA`), PEM private key headers, local user profile directory paths, and credentials — `0` findings.
