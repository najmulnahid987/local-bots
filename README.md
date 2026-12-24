# Orbit

**Orbit** is a local-first, offline-capable multi-model AI agent workspace built with Electron, React, TypeScript, Vite, and SQLite (`better-sqlite3`). Users organize local documents into isolated **Knowledge Bases**, configure BYOK cloud AI providers (`openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`) or optional local **Ollama** inference, and deploy specialized **Bots** with scoped FTS5 retrieval and bounded read-only tools.

> **Initial Release Platform:** Windows x64 (`win32-x64` NSIS installer).  
> macOS and Linux packaging entries remain in `electron-builder.yml` as unverified non-MVP targets.

---

## Development Prerequisites

- **Operating System:** Windows 10 or Windows 11 (x64) for Windows packaging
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
| **Unpacked Windows Directory** | `npm run build:unpack` | `dist/win-unpacked/Orbit.exe` | Runs `npm run build && electron-builder --dir`. Produces a standalone unpacked Windows directory without an installer wrapper. |
| **Production Windows x64 Installer** | `npm run build:win` | `dist/Orbit-<version>-win-x64-setup.exe` | Runs `npm run build && electron-builder --win`. Produces the standalone assisted per-user NSIS installer for end-user Windows x64 machines with no Node.js, npm, VS Code, or developer tools required. |

*(macOS and Linux build scripts `npm run build:mac` and `npm run build:linux` exist in [`package.json`](./package.json), but Windows x64 is the supported initial release platform.)*

---

## Packaging & Release Documentation

- [`docs/packaging/WINDOWS_X64_PACKAGING.md`](./docs/packaging/WINDOWS_X64_PACKAGING.md) — `electron-builder.yml` architecture, `app.asar` allowlist, `extraResources` OCR layout, native module handling, and `userData` separation.
- [`docs/packaging/WINDOWS_INSTALLATION_AND_UPGRADE.md`](./docs/packaging/WINDOWS_INSTALLATION_AND_UPGRADE.md) — Assisted NSIS installation, application identity, persistent `userData` & DPAPI credentials, manual upgrade/recovery workflow, uninstall retention policy, and Windows SmartScreen / code signing status.
- [`docs/packaging/WINDOWS_RELEASE_CHECKLIST.md`](./docs/packaging/WINDOWS_RELEASE_CHECKLIST.md) — Pre-packaging, build inspection, unpacked runtime, clean-machine installation, data safety, and release handoff checklist.
- [`docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md`](./docs/packaging/RELEASE_READINESS_AND_MVP_HANDOFF.md) — Consolidated release-readiness assessment, gate matrix, external prerequisites, and GO/NO-GO MVP handoff decisions.
