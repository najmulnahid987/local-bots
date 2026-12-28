# Orbit

**Orbit** is a local-first, offline-capable multi-model AI agent workspace built with Electron, React, TypeScript, Vite, and SQLite (`better-sqlite3`). Users organize local documents into isolated **Knowledge Bases**, configure BYOK cloud AI providers (`openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`) or optional local **Ollama** inference, and deploy specialized **Bots** with scoped FTS5 retrieval and bounded read-only tools.

> **Target Platforms (`1.0.0`):**
> - **Windows x64 (`win32-x64` NSIS installer):** Primary release platform (unsigned installer; Windows SmartScreen warnings apply without Authenticode signing).
> - **Linux x64 (`linux-x64` `.deb`):** Supported release target (Ubuntu 24.04 LTS / glibc; requires GNOME Keyring / `libsecret` or KDE Wallet for cloud BYOK API keys, while local Ollama works without a keyring).
> - **macOS ARM64 (`darwin-arm64` `.dmg`):** Experimental unsigned and unnotarized preview (Apple Silicon only; Gatekeeper prompts/bypass apply).

---

## Development Prerequisites

- **Operating System:** Windows 10/11 (`x64`) for Windows builds; Linux (`x64`, glibc, e.g., Ubuntu 24.04 LTS) for `.deb` builds; macOS Apple Silicon (`arm64`) for `.dmg` builds
- **Node.js:** `24.21.0` (see [`.nvmrc`](./.nvmrc))
- **npm:** `11.19.0` (declared via `packageManager` in [`package.json`](./package.json))
- **Git**

---

## Development & Verification Commands

All commands below match the scripts defined in [`package.json`](./package.json):

```bash
# Install dependencies (triggers install-electron and electron-builder install-app-deps)
npm install

# Run Orbit in development mode with Vite HMR
npm run dev

# Preview compiled Main, Preload, and Renderer bundles locally
npm run start

# Run TypeScript typechecking (Node + Web)
npm run typecheck

# Run ESLint across the repository
npm run lint

# Format files with Prettier
npm run format

# Run automated Vitest test suite
npm run test
```

---

## Developer Builds vs. Production Installer Builds

| Build Type | Command | Output | Purpose & Runtime Requirements |
|---|---|---|---|
| **Compile-Only Build** | `npm run build` | `out/main/`, `out/preload/`, `out/renderer/` | Runs `npm run typecheck && electron-vite build`. Produces compiled JS/HTML/CSS bundles for local preview (`npm run start`) or packaging; requires the project workspace. |
| **Unpacked Directory** | `npm run build:unpack` | `dist/<platform>-unpacked/` | Runs `npm run build && electron-builder --dir`. Produces a standalone unpacked desktop application directory without an installer wrapper. |
| **Production Windows x64 Installer** | `npm run build:win` | `dist/Orbit-<version>-win-x64-setup.exe` | Runs `npm run build && electron-builder --win`. Produces the standalone assisted per-user NSIS installer for Windows x64 machines with no Node.js, npm, or developer tools required. |
| **Linux x64 Debian Package** | `npm run build:linux` | `dist/Orbit-<version>-linux-amd64.deb` | Runs `npm run build && electron-builder --linux deb --x64` on Linux x64. Declares system dependencies including `libsecret-1-0`, `tesseract-ocr`, `tesseract-ocr-eng`, and `tesseract-ocr-ben`. |
| **macOS ARM64 Preview DMG** | `npm run build:mac` | `dist/Orbit-<version>-mac-arm64.dmg` | Runs `npm run build && electron-builder --mac --arm64` on macOS Apple Silicon after staging `resources/bin/tesseract/darwin-arm64/` via `scripts/packaging/build-macos-tesseract-arm64.sh`. Produces an unsigned, unnotarized preview image. |

*(Unsigned `darwin-arm64` `.dmg` and `linux-x64` `.deb` CI candidates are also built and verified on native runners via [`.github/workflows/cross-platform-packaging.yml`](./.github/workflows/cross-platform-packaging.yml) and `scripts/packaging/package-unsigned-target.mjs`.)*

---

## Packaging & Release Documentation

- [`docs/packaging/WINDOWS_X64_PACKAGING.md`](./docs/packaging/WINDOWS_X64_PACKAGING.md) — `electron-builder.yml` architecture, `app.asar` allowlist, `extraResources` OCR layout, native module handling, and `userData` separation.
- [`docs/packaging/WINDOWS_INSTALLATION_AND_UPGRADE.md`](./docs/packaging/WINDOWS_INSTALLATION_AND_UPGRADE.md) — Assisted NSIS installation, application identity, persistent `userData` & DPAPI credentials, manual upgrade/recovery workflow, uninstall retention policy, and Windows SmartScreen / code signing status.
- [`docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`](./docs/packaging/WINDOWS_RELEASE_CHECKLIST.md) — Pre-packaging, build inspection, unpacked runtime, clean-machine installation, data safety, and release handoff checklist.
- [`docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`](./docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md) — Consolidated release-readiness assessment, gate matrix, external prerequisites, and GO/NO-GO MVP handoff decisions.
- [`docs/packaging/cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md`](./docs/packaging/cross-platform/PHASE_18_CROSS_PLATFORM_READINESS_AND_TARGET_PLAN.md) — Cross-platform engineering readiness plan for Windows x64, macOS ARM64, and Linux x64.
- [`docs/packaging/release-evidence/STEP_18_6_CI_BUILD_PIPELINE_UNSIGNED_PACKAGING_REPORT.md`](./docs/packaging/release-evidence/STEP_18_6_CI_BUILD_PIPELINE_UNSIGNED_PACKAGING_REPORT.md) — Native GitHub Actions unsigned CI packaging pipeline and verification design.
