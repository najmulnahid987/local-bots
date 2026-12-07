# Phase 14, Step 14.3 — Hardware Detection and Intelligent Local AI Model Recommendations Report

**Project:** Orbit (Local-First Multi-Model AI Agent Workspace)  
**Phase:** Phase 14 — Local AI Integration (Post-MVP Expansion)  
**Step:** 14.3 — Hardware Detection and Intelligent Local AI Model Recommendations  
**Status:** Complete (Automated Tests, Lint, Typecheck/Build, and Read-Only Live Workstation Hardware & Recommendation Validation Verified)  
**Date:** 2026-12-07  

---

## 1. Initial Git Branch and HEAD

- **Branch:** `main...origin/main`
- **HEAD:** `db064bba8708d4991bdb5e3aacb655721e85b3d6` (`update some ui and make it much more cleaner`)

## 2. Initial Working-Tree State

- **Staged Files:** `0`
- **Unstaged / Untracked Baseline:** Pre-existing user UI/Canvas/sidebar/RAG workspace changes (`M` and `??` files) plus completed Phase 14 Step 14.1 and Step 14.2 files.

## 3. Existing Changes Identified and Preserved

- All pre-existing user changes (sidebar, Canvas workspace, `BotSessionContext`, RAG services, document pipeline) and all Step 14.1 / Step 14.2 work remained **100% preserved untouched**, with zero destructive Git commands (`reset`, `clean`, `restore`, `stash`), zero staging, zero commits, and zero pushes.

## 4. Step 14.1 and 14.2 Components Inspected and Reused

- `OllamaAdapter` (`src/main/providers/ollama/ollama-adapter.ts`): extended with `listRunningModels()` (`GET /api/ps`) over the existing validated loopback security helper (`executeLoopbackFetch` / `fetchJson` / `endpoint-security.ts`).
- `DefaultOllamaPlatformProbe` (`src/main/providers/ollama/platform-runtime.ts`): extended rather than duplicated, reusing `runExecFile` (`shell: false`, strict timeouts, bounded output) and `statFile` to add `probeHardware()`.
- `OllamaRuntimeService` (`src/main/providers/ollama/ollama-runtime-service.ts`): reused cleanly by `ModelRecommendationService` for `detectRuntime()` and `connectAndDiscoverModels()`.
- `registerOllamaRuntimeIpcHandlers` (`src/main/ipc/ollama-runtime-handlers.ts`) and `window.api.ollamaRuntime` (`src/preload/index.ts`): extended cleanly with sender-validated hardware and recommendation IPC methods.
- `OllamaSetupGuide.tsx` (`src/renderer/src/components/ollama/OllamaSetupGuide.tsx`): extended to host the reusable `<OllamaRecommendationsPanel />`.

---

## 5. Hardware Detection Design

Implemented `HardwareDetectionService` (`src/main/providers/ollama/hardware-detection-service.ts`) in the Electron Main process backed by `DefaultOllamaPlatformProbe.probeHardware()`. Subsystem probes execute concurrently via `Promise.allSettled` inside a bounded timeout (`5,000 ms` default), isolate per-component failures into `detectionWarnings`, sanitize all numeric metrics (rejecting `NaN`, negatives, or `availableBytes > totalBytes`), cache profiles for `60,000 ms`, coalesce concurrent reads, and support explicit `forceRefresh`.

## 6. CPU Detection Results (Design & Sanitization)

- Uses Node.js `os.cpus()` for logical processor count (`logicalCores`) and CPU model, plus read-only Windows registry lookup (`reg.exe query HKLM\HARDWARE\DESCRIPTION\System\CentralProcessor\0`, `shell: false`) for clean processor brand/model (`ProcessorNameString`) and manufacturer (`VendorIdentifier` -> `AMD`, `Intel`, `Apple`).
- Intentionally avoids collecting hardware serial numbers and avoids making unverified inference-speed guarantees from core count alone.

## 7. RAM Detection Results (Design & Separation)

- Collects `os.totalmem()` (`totalBytes`) and `os.freemem()` (`availableBytes`) separately.
- Never treats total system RAM as fully available to Ollama; reserves OS & foreground desktop headroom and explicitly detects low currently free RAM even when total RAM is high.

## 8. GPU Detection Design and Limitations

- **Multi-signal Windows GPU inspection (no PowerShell, no arbitrary shell commands):**
  1. Queries `HKLM\HARDWARE\DEVICEMAP\VIDEO` via `reg.exe` (`shell: false`) and reads active `Control\Video\{GUID}\0000` adapter properties (`DriverDesc`, `ProviderName`, `DriverVersion`, `MatchingDeviceId`, `HardwareInformation.qwMemorySize` 64-bit QWORD, `HardwareInformation.MemorySize` DWORD). Deduplicates by video `{GUID}` and `MatchingDeviceId` to avoid duplicate display outputs or stale registry slots, and filters virtual `BasicDisplay` / `TSDDD` entries unless no physical adapter exists (with fallback to `Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}`).
  2. Checks standard verified `nvidia-smi.exe` paths (`%SystemRoot%\System32\nvidia-smi.exe` and `%ProgramFiles%\NVIDIA Corporation\NVSMI\nvidia-smi.exe`) using `statFile` and fixed query arguments to obtain exact NVIDIA consumer driver version and MiB VRAM.
- **Vendor & Type Classification:** Separates `nvidia`, `amd`, `intel`, `apple`, `virtual`, `unknown`, and differentiates `discrete` vs `integrated` (e.g., AMD Radeon APU with 512 MiB UMA carve-out or Intel UHD/Iris vs Radeon RX / GeForce RTX / Intel Arc).
- **Multiple GPUs:** Listed individually; VRAM is **never combined** across adapters.
- **Limitations:** Dedicated VRAM values on integrated GPUs represent fixed firmware carve-outs (e.g., 512 MiB) rather than true unified GPU memory bandwidth, and non-Windows GPU probing focuses on safe CPU/RAM/storage inspection cleanly.

## 9. Driver and Acceleration Compatibility Assessment

Verified against current official Ollama documentation (`https://docs.ollama.com/windows`, `https://docs.ollama.com/gpu`, `https://docs.ollama.com/context-length`):
- **Distinguishes 4 confidence levels:** `detected` < `driver_detected` < `supported_by_ollama_docs` < `verified_by_runtime` (only assigned when live `GET /api/ps` observes `size_vram > 0`).
- **NVIDIA Windows rule:** Parses direct `nvidia-smi` version or WDDM version (`31.0.15.5161` -> `551.61`) and checks Ollama's documented Windows minimum driver `551.61` (`compute >= 5.0` required; compute `5.0–6.2` requires newer `570+` drivers).
- **AMD / Intel Windows rules:** Recognizes AMD ROCm/HIP or Vulkan support and Intel Vulkan/shared-RAM behavior while explaining integrated RAM-sharing caveats cleanly.

## 10. Disk-Space Detection Behavior

- Inspects `process.env.OLLAMA_MODELS`, then Windows user/system `OLLAMA_MODELS` registry environment keys (`reg.exe`), falling back to `<user-home>/.ollama/models`. Walks up only to the nearest existing ancestor directory and measures free volume space using Node's `fs.promises.statfs()` without scanning model blobs.
- Privacy sanitization: strips all OS usernames and full user folder paths from `HardwareStorageDto`, exposing only drive labels and location status (`configured_env`, `default_location`, `fallback_root`, or `unknown`).

---

## 11. Model Catalog Sources and Verification Dates

- Verified on **2026-12-07** (`LOCAL_MODEL_CATALOG_VERIFIED_AT = '2026-12-07'`) against `https://ollama.com/library` pages (`qwen3.5`, `qwen3`, `llama3.2`, `gemma3`, `phi4-mini`).
- Strictly separates **official metadata** (model ID, parameter size, default quantization family notes, download size estimate, max context window, documented capabilities, license) from **Orbit's estimates** (runtime RAM/VRAM budget, KV cache per 4k tokens, recommended usable context window, minimum storage headroom).

## 12. Catalog Entries and Exact Model Identifiers

Curated in `LocalModelCatalog` (`src/main/providers/ollama/local-model-catalog.ts`, 11 entries across 3 categories):

| Category | Exact Model ID | Display Name | Official Param / Quant / Est. Size | Max Context | License & Source |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Lightweight | `qwen3.5:0.8b` | Qwen 3.5 (0.8B) | 0.8B / Q4_K_M–Q8_0 / ~1.0 GB | 262,144 | Apache 2.0 (`ollama.com/library/qwen3.5`) |
| Lightweight | `gemma3:1b` | Gemma 3 (1B) | 1B / Q4_K_M / ~815 MB (text-only) | 32,768 | Gemma Terms (`ollama.com/library/gemma3`) |
| Lightweight | `llama3.2:1b` | Llama 3.2 (1B) | 1B / Q4_K_M / ~1.3 GB | 131,072 | Llama 3.2 License (`ollama.com/library/llama3.2`) |
| Balanced | `llama3.2:3b` | Llama 3.2 (3B) | 3B / Q4_K_M / ~2.0 GB | 131,072 | Llama 3.2 License (`ollama.com/library/llama3.2`) |
| Balanced | `phi4-mini:3.8b` | Phi-4 Mini (3.8B) | 3.8B / Q4_K_M / ~2.5 GB | 131,072 | MIT (`ollama.com/library/phi4-mini`) |
| Balanced | `qwen3.5:4b` | Qwen 3.5 (4B) | 4B (4.2B observed) / Q4_K_M / ~3.1 GiB (3.32 GB) | 262,144 | Apache 2.0 (`ollama.com/library/qwen3.5`) |
| Balanced | `gemma3:4b` | Gemma 3 (4B) | 4B / Q4_K_M / ~3.4 GB | 131,072 | Gemma Terms (`ollama.com/library/gemma3`) |
| Advanced | `qwen3:8b` | Qwen 3 (8B) | 8B / Q4_K_M / ~5.2 GB | 32,768 | Apache 2.0 (`ollama.com/library/qwen3`) |
| Advanced | `qwen3.5:9b` | Qwen 3.5 (9B) | 9B / Q4_K_M / ~6.6 GB | 262,144 | Apache 2.0 (`ollama.com/library/qwen3.5`) |
| Advanced | `gemma3:12b` | Gemma 3 (12B) | 12B / Q4_K_M / ~8.2 GB | 131,072 | Gemma Terms (`ollama.com/library/gemma3`) |
| Advanced | `qwen3:14b` | Qwen 3 (14B) | 14B / Q4_K_M / ~9.3 GB | 32,768 | Apache 2.0 (`ollama.com/library/qwen3`) |

---

## 13. Recommendation Algorithm and Scoring Rules

Implemented in `ModelRecommendationService` (`src/main/providers/ollama/model-recommendation-service.ts`):
- Evaluates against: OS headroom (`max(3.5 GiB, totalRam * 0.22)` reserved), active free-RAM headroom (`availableBytes + 0.75 GiB` allowance), single best non-unsupported discrete GPU (`dedicatedMemoryBytes * 0.85 - 350 MiB` display buffer; never combined across GPUs), quantization/parameter size runtime footprint + KV cache, and free disk space (only applied when `!isAlreadyInstalled`).
- Produces transparent suitabilities (`recommended`, `suitable_slower`, `possible_with_limitations`, `not_recommended`, `insufficient_information`), execution mode estimates (`gpu_accelerated`, `hybrid_offload`, `cpu_fallback`, `unknown`), human-readable reasons, and reduced `confidence` when hardware detection is partial or missing.

## 14. Context-Length and Memory Considerations

- Never defaults to catalog maximums (e.g., 128K / 256K). Selects conservative `suggestedContextTokens` (`4,096` / `8,192` / `16,384` / `32,768`) following Ollama's documented VRAM/RAM guidance and adds KV cache estimates to `estimatedRuntimeMemoryBytes`.
- Explicitly includes `knowledgeBaseContextNote` explaining that Knowledge Base retrieval and long chats consume additional memory.

## 15. Existing-Model Prioritization Behavior

- Always discovers existing local models via Step 14.1/14.2 (`connectAndDiscoverModels` + `/api/ps`) before presenting downloadable catalog recommendations.
- Displays existing installed models prominently under **"Already available on your computer — You don't need to download these models again."**, treats un-loaded `/api/ps` models as installed-on-disk (not missing), marks matching catalog items `isAlreadyInstalled: true`, never forces re-download, and surfaces verification failures or resource warnings honestly.

## 16. UI Implementation

- Created `src/renderer/src/components/ollama/OllamaRecommendationsPanel.tsx` implementing:
  - Hardware summary (**Your computer**) + Refresh hardware + collapsible **Technical details**.
  - Prioritized **Already available on your computer** cards.
  - **Recommended AI models for your computer** organized into Lightweight / Balanced / Advanced with `Best match` badge, suitability pills, estimated RAM & context guidance, warnings, and accessible keyboard selection (`aria-pressed`).
  - Zero fake "Download model" buttons and zero active Bot mutations.
- Integrated toggleable recommendations inspection into `src/renderer/src/components/ollama/OllamaSetupGuide.tsx`.

## 17. IPC Contracts

- `OLLAMA_RECOMMENDATIONS_IPC_CHANNELS`:
  - `ollama:hardware:get-profile` (`hardwareProfileRequestSchema`: `{ forceRefresh?: boolean }` optional)
  - `ollama:recommendations:get` (`modelRecommendationsRequestSchema`: `{ forceRefreshHardware?: boolean }` optional)
- Registered in `src/main/ipc/ollama-runtime-handlers.ts` with `validateIpcSender` enforcement and fail-closed fallback, exposed via `createOllamaRuntimeApi` in `src/preload/index.ts`.

## 18. Security and Privacy Considerations

- Hardware detection runs strictly in Electron Main; Renderer has zero filesystem/OS/registry/spawn privileges.
- Collects no machine serial numbers, hostnames, MAC addresses, or Windows usernames; redacts home directories into volume labels (`Drive C:`).
- Uses `shell: false`, fixed arguments, timeouts, and bounded output for `reg.exe` / `nvidia-smi.exe` (no PowerShell or shell scripts).

## 19. Dependencies Added

- **None (`0` dependencies added).** Existing Node.js (`os`, `fs.promises.statfs`, `child_process`), TypeScript, Zod, Electron, and Lucide APIs covered all requirements cleanly.

---

## 20. Files Created

- `src/shared/ollama-recommendations.ts`
- `src/main/providers/ollama/hardware-detection-service.ts`
- `src/main/providers/ollama/local-model-catalog.ts`
- `src/main/providers/ollama/model-recommendation-service.ts`
- `src/main/providers/ollama/hardware-detection-service.test.ts`
- `src/main/providers/ollama/model-recommendation-service.test.ts`
- `src/renderer/src/components/ollama/OllamaRecommendationsPanel.tsx`
- `src/renderer/src/components/ollama/OllamaRecommendationsPanel.test.tsx`
- `docs/phase-14-local-ai/step-14.3-hardware-detection-model-recommendations-report.md`

## 21. Files Modified

- `src/shared/ollama-runtime.ts`
- `src/shared/ipc.ts`
- `src/main/providers/ollama/types.ts`
- `src/main/providers/ollama/ollama-adapter.ts`
- `src/main/providers/ollama/platform-runtime.ts`
- `src/main/providers/ollama/index.ts`
- `src/main/ipc/ollama-runtime-handlers.ts`
- `src/main/index.ts`
- `src/preload/index.ts`
- `src/renderer/src/components/ollama/OllamaSetupGuide.tsx`
- `src/renderer/src/components/ollama/OllamaSetupGuide.test.tsx`

---

## 22. Targeted Test Results

`npx vitest run src/main/providers/ollama/ src/renderer/src/components/ollama/ src/renderer/src/components/settings/ProviderConnections.test.tsx src/main/providers/provider-manager/provider-manager-service.test.ts src/main/ipc/provider-bridge.test.ts`
- **Result:** `12` test files passed (`12`), `165` tests passed (`165`), duration `9.94s` (`exit code 0`).
  - Covers `hardware-detection-service.test.ts` (15), `model-recommendation-service.test.ts` (12), `OllamaRecommendationsPanel.test.tsx` (3), plus all Step 14.1/14.2 and cloud provider regression suites.

## 23. Full Test Results

`npm test` (`vitest run`)
- **Result:** `241` test files passed (`241`), `3,544` tests passed (`3,544`), duration `105.38s` (`FULL_TEST_EXIT=0`).

## 24. Lint / Typecheck / Build Results

- `npm run lint -- --quiet` — Passed (`LINT_EXIT=0`, zero errors).
- `npm run build` (`npm run typecheck && electron-vite build`) — Passed (`BUILD_EXIT=0`):
  - `out/main/index.js`: `1,741.21 kB`
  - `out/preload/index.js`: `275.56 kB`
  - `out/renderer/assets/index-BVEnypon.js`: `2,437.44 kB`

---

## 25. Live Workstation Hardware Validation (Read-Only)

Executed `HardwareDetectionService`, `OllamaRuntimeService`, `OllamaAdapter`, and `ModelRecommendationService` directly on this workstation (read-only, omitting `providerManager`, zero downloads/changes):

- **Directly Detected Hardware:**
  - OS & Arch: `Windows 11 Pro` (`win32`, `x64`, 64-bit)
  - CPU: `AMD Ryzen 5 5625U with Radeon Graphics` (`AMD`, `12` logical processors)
  - Memory: `16,471,101,440` bytes (`~15.3 GiB`) total; `5,983,637,504` bytes (`~5.6 GiB`) currently free
  - GPU: `AMD Radeon (TM) Graphics` (`vendor: amd`, `deviceType: integrated`, `dedicatedMemoryBytes: 536870912` [512 MiB UMA carve-out], `sharedMemoryBytes: 8235550720` [~7.7 GiB shared pool], `driverVersion: "31.0.21924.12002"`, `matchingDeviceId: PCI\VEN_1002&DEV_15E7&SUBSYS_A6001558&REV_C2`, `accelerationStatus: supported_by_ollama_docs`, `detectionConfidence: high`)
  - Model Storage: `Default Ollama model storage (Drive C:)`, `freeBytes: 49,504,350,208` (~46.1 GiB free) of `160,544,321,536` (~149.5 GiB) (`detectionConfidence: high`)
  - Detection Warnings: `[]`
- **Live Ollama Runtime & Existing Models:**
  - Server: `running` on `http://127.0.0.1:11434` (`v0.40.21`), `/api/ps` empty (`[]` — idle on disk)
  - Existing Model Detected: `qwen3.5:4b` (`3,324,173,934` bytes, `4.2B`, `Q4_K_M`), prioritized cleanly with `summaryHeadline: "You already have 1 local AI model ready on your computer — no download required."` and evaluated as `suitable_slower` at `4,096` recommended context (`cpu_fallback` warning due to integrated graphics).
- **Generated Recommendation Ranking Summary (`overallConfidence: high`):**
  - Lightweight `recommended`: `qwen3.5:0.8b` (`score: 78`, `topRecommendationId: 'qwen3.5:0.8b'`), `gemma3:1b` (`78`), `llama3.2:1b` (`78`) — fit comfortably inside currently free RAM (~5.6 GiB).
  - Balanced `recommended`: `llama3.2:3b` (`71`), `phi4-mini:3.8b` (`70`).
  - Balanced `suitable_slower`: `qwen3.5:4b` (`68`, flagged `isAlreadyInstalled: true`, ~5.0 GiB est. RAM on CPU fallback), `gemma3:4b` (`48`).
  - Advanced `possible_with_limitations`: `qwen3:8b` (`45`), `qwen3.5:9b` (`45`), `gemma3:12b` (`36`) — downgraded because currently available RAM (~5.6 GiB) is tight relative to their 7.4–11.2 GiB runtime requirements while other applications remain open.
  - Advanced `not_recommended`: `qwen3:14b` (`12`) — ~12.6 GiB requirement exceeds safe total system memory after reserving memory for Windows.

## 26. Remaining Limitations

- Model download workflows (`POST /api/pull`), download progress tracking, and model deletion are intentionally unimplemented (deferred to Step 14.4).
- Curated catalog entries rely on locally verified `ollama.com/library` metadata snapshots (`2026-12-07`) rather than dynamic scraping, so future model releases require catalog updates.
- Dedicated live discrete-GPU (`nvidia-smi` / multi-GPU) verification was covered via deterministic Main-process unit tests rather than physical hardware on this integrated-GPU laptop.

## 27. Confirmation Regarding Models

Confirmed: **no model was downloaded (`ollama pull`), deleted, or modified** during implementation or workstation validation.

## 28. Confirmation Regarding Subsequent Steps

Confirmed: **Step 14.4 and subsequent steps were not started.** Stopping here for user review and explicit authorization.
