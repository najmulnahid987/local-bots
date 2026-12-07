# Phase 14, Step 14.2 — Ollama Installation Detection and Runtime Management Report

**Project:** Orbit (Local-First Multi-Model AI Agent Workspace)  
**Phase:** Phase 14 — Local AI Integration (Post-MVP Expansion)  
**Step:** 14.2 — Ollama Installation Detection and Runtime Management  
**Status:** Complete (Automated Tests, Lint, Typecheck/Build, and Read-Only Live Workstation Ollama Runtime Verified)  
**Date:** 2026-12-07  

---

## 1. Initial Git Branch, HEAD, and Baseline Status

- **Branch:** `main...origin/main`
- **HEAD:** `db064bba8708d4991bdb5e3aacb655721e85b3d6`
- **Staged Files:** `0`
- **Baseline Preservation:** Pre-existing user modifications (`44` modified files and `3` untracked UI/Canvas/sidebar/RAG files) plus completed Step 14.1 foundation files were preserved untouched without destructive Git operations (`reset`, `clean`, `restore`, `stash`), staging, committing, or pushing.

---

## 2. Step 14.1 Foundation Reused

Step 14.2 builds directly on the verified Step 14.1 provider foundation rather than duplicating provider HTTP or credential logic:

- `OllamaAdapter` (`src/main/providers/ollama/ollama-adapter.ts`): extended with `checkServerHealth(endpointUrl?, signal?): Promise<OllamaServerHealthDto>` targeting `GET /api/version` and reused by `testEndpointConnection`.
- Loopback security enforcement (`src/main/providers/ollama/endpoint-security.ts`): all server health and discovery checks remain constrained to loopback URLs (`http://127.0.0.1:11434` default) with strict redirect rejection.
- Model discovery & metadata enrichment (`OllamaAdapter` `/api/tags` + `/api/show`, `ProviderManagerService`, `ProviderRegistry`): reused directly during `OllamaRuntimeService.connectAndDiscoverModels()`.

---

## 3. Architecture & Implemented Files

### Files Created
- `src/shared/ollama-runtime.ts` — Shared runtime classification states (`running`, `installed_stopped`, `not_installed`, `installed_but_unmanageable`, `detection_error`), DTOs, hardcoded `OLLAMA_WINDOWS_DOWNLOAD_URL` (`https://ollama.com/download/windows`), `OLLAMA_RUNTIME_IPC_CHANNELS`, strict `ollamaRuntimeEmptyRequestSchema`, `OllamaRuntimeApi`, and `OllamaRuntimeBridgeError`.
- `src/main/providers/ollama/platform-runtime.ts` — `DefaultOllamaPlatformProbe` with injected FS/PATH/registry/process/spawn dependencies for testable Windows installation discovery (`%LOCALAPPDATA%\Programs\Ollama`, `PATH`, Windows Uninstall registry), executable safety validation (blocking installers and shells), no-shell detached runtime launch (`shell: false`, `detached: true`, `unref()`), duplicate process checks, and explicit unsupported reporting on `darwin`/`linux`.
- `src/main/providers/ollama/ollama-runtime-service.ts` — `OllamaRuntimeService` exposing `checkHealth`, `getStatus`, `detectRuntime`, single-flight coalesced `startRuntime` with bounded health backoff polling, `openDownloadPage`, `connectAndDiscoverModels`, and `dispose` (clearing active timers without killing detached user Ollama processes).
- `src/main/ipc/ollama-runtime-handlers.ts` — `registerOllamaRuntimeIpcHandlers` and `registerFailingOllamaRuntimeIpcHandlers` with sender frame validation and empty-payload Zod validation.
- `src/renderer/src/components/ollama/OllamaSetupGuide.tsx` — Reusable guided Local AI setup component covering running/connected, installed-but-stopped (`Start Ollama`), not-installed (`Download Ollama` + `Check Again`), installed-but-unmanageable troubleshooting, and model-discovery reuse states (ready / empty / failed) without triggering downloads.
- `src/main/providers/ollama/platform-runtime.test.ts` — 7 unit tests.
- `src/main/providers/ollama/ollama-runtime-service.test.ts` — 7 unit/integration tests.
- `src/renderer/src/components/ollama/OllamaSetupGuide.test.tsx` — 4 renderer tests.
- `docs/phase-14-local-ai/step-14.2-ollama-runtime-management-report.md` — This report.

### Files Modified
- `src/shared/ipc.ts` — Re-exported `ollama-runtime` contracts and included `OllamaRuntimeIpcChannel`.
- `src/main/providers/ollama/ollama-adapter.ts` — Added `checkServerHealth` and reused it in `testEndpointConnection`.
- `src/main/providers/ollama/index.ts` — Exported Step 14.2 platform probe and runtime service modules.
- `src/main/ipc/index.ts` — Exported `registerOllamaRuntimeIpcHandlers` and `registerFailingOllamaRuntimeIpcHandlers`.
- `src/main/index.ts` — Instantiated `OllamaRuntimeService`, registered `ollama-runtime-handlers`, and called `ollamaRuntimeService?.dispose()` in `will-quit`.
- `src/preload/index.ts` — Added `createOllamaRuntimeApi`, `normalizeOllamaRuntimeBridgeError`, and exposed `api.ollamaRuntime` via `contextBridge`.
- `src/preload/index.d.ts` — Added optional `ollamaRuntime` typing on `AppApi`.
- `src/renderer/src/components/settings/AddProviderConnectionDialog.tsx` — Integrated toggleable inline `OllamaSetupGuide` for Ollama setup.
- `SECURITY.md` — Added item 6 documenting Step 14.2 local runtime discovery, verified `shell: false` spawning, and restricted external download URL handling.

---

## 4. Security Boundaries & Non-Goals Verified

- **No arbitrary shell or path execution:** `DefaultOllamaPlatformProbe` validates candidate paths against verified `ollama app.exe` / `ollama.exe` names, blocks installer binaries and shell interpreters, never executes renderer-supplied file paths or URLs, and invokes `spawn` with `shell: false`, `detached: true`, and `unref()`.
- **Window open policy compliance:** Because `mainWindow.webContents.setWindowOpenHandler` denies all `target="_blank"` popups, `Download Ollama` invokes Main-process `shell.openExternal` via `ollama:runtime:open-download-page` with `ollamaRuntimeEmptyRequestSchema` opening only `https://ollama.com/download/windows`.
- **Safe process ownership:** `OllamaRuntimeService.dispose()` cancels only active Orbit timers/abort listeners on shutdown and never kills the user's running Ollama runtime.
- **Scope discipline (Deferred to Steps 14.3–14.8):** Did not implement first-run welcome wizard, hardware/GPU/VRAM detection, model recommendations, model downloading (`POST /api/pull`), model deletion UI, or full Settings/Bot redesign.

---

## 5. Verification Results

### 5.1 Targeted Step 14.2 & Ollama Regression Suite
Command:
`npx vitest run src/main/providers/ollama/ src/renderer/src/components/ollama/ src/renderer/src/components/settings/ProviderConnections.test.tsx src/main/providers/provider-manager/provider-manager-service.test.ts src/main/ipc/provider-bridge.test.ts`
- **Result:** `9` test files passed (`9`), `135` tests passed (`135`), duration `8.85s` (exit code `0`).
- Covers `platform-runtime.test.ts` (7), `ollama-runtime-service.test.ts` (7), `OllamaSetupGuide.test.tsx` (4), existing Ollama adapter/endpoint/migration/E2E tests, Settings provider UI tests, `ProviderManagerService` tests, and IPC provider bridge tests.

### 5.2 Full Vitest Test Suite
Command:
`npm test` (`vitest run`)
- **Result:** `238` test files passed (`238`), `3514` tests passed (`3514`), duration `111.60s` (exit code `0`).

### 5.3 Linting, Typechecking, and Production Build
- `npm run lint -- --quiet` — Passed (`0` errors, exit code `0`).
- Targeted `npx eslint` on all Step 14.2 files — Passed (`0` errors, `0` warnings).
- `npm run build` (`npm run typecheck && electron-vite build`) — Passed (exit code `0`):
  - `out/main/index.js`: `1,668.48 kB`
  - `out/preload/index.js`: `274.77 kB`
  - `out/renderer/assets/index-Buje27sU.js`: `2,404.95 kB`

### 5.4 Read-Only Live Workstation Ollama Verification
Executed `OllamaRuntimeService` directly against the workstation's live local Ollama installation (`providerManager` omitted so zero database mutations or model downloads occurred):
- `detectRuntime()`:
  - `classification`: `"running"`
  - `phase`: `"connected"`
  - `installation.installKind`: `"windows_desktop_app"`
  - `installation.discoverySource`: `"standard_dir"`
  - `installation.executablePath`: `"C:\\Users\\Acer\\AppData\\Local\\Programs\\Ollama\\ollama app.exe"`
  - `installation.cliPath`: `"C:\\Users\\Acer\\AppData\\Local\\Programs\\Ollama\\ollama.exe"`
  - `serverHealth`: `reachable: true`, `state: "healthy"`, `endpointUrl: "http://127.0.0.1:11434"`, `version: "0.40.21"`, `latencyMs: 73`
- `startRuntime()`:
  - `success: true`, `alreadyRunning: true`, `attempts: 1`, `elapsedMs: 6`, `serverHealth.version: "0.40.21"`
- `connectAndDiscoverModels()`:
  - `status: "ready"`, `endpointUrl: "http://127.0.0.1:11434"`, `serverVersion: "0.40.21"`
  - Detected `1` local model without pulling or filesystem blob scanning: `qwen3.5:4b` (`family: "qwen35"`, `parameterSize: "4.2B"`, `quantizationLevel: "Q4_K_M"`, `sizeBytes: 3324173934`, `contextWindow.inputTokens: 262144`, `capabilitiesList: ["completion", "vision", "tools", "thinking"]`).

---

## 6. Known Boundaries & Limitations

- Live automated launching of a cold/stopped Ollama installation (`installed_stopped` -> `running`) and UI interaction inside a running Electron window were verified through injected probe/spawn unit tests (`platform-runtime.test.ts` and `ollama-runtime-service.test.ts`) rather than stopping the user's running workstation Ollama service.
- Non-Windows host runtime management (`darwin`, `linux`) explicitly reports `platformSupported: false` / `canManageRuntime: false` and focuses on endpoint health checks when Ollama is already running.
