# Step 17.3.2 — Packaged Application & Provider Workflow Report

**Date:** 2026-12-20  
**Tested Artifact:** `dist/win-unpacked/Orbit.exe` (`1.0.0`, Electron `44.10.2`, Windows x64, PE Machine `0x8664`)  
**Installer Reference (Verified Identical Checksum, Not Installed in Step 17.3.1/17.3.2):** `dist/Orbit-1.0.0-win-x64-setup.exe`  
**Test Mode:** **Unpacked packaged-runtime tests** using isolated `--user-data-dir` (`%TEMP%\orbit-17-3-2-profile-2026-12-20T15-31-43-193Z`) launched from `cwd = os.tmpdir()` (`ELECTRON_RUN_AS_NODE` unset).  
**Important Scope Boundary:** These results verify the **unpacked packaged runtime (`dist/win-unpacked/Orbit.exe`)** on the developer Windows 11 host. Clean-machine NSIS-installed runtime verification remains **Blocked / Not started** (see [`STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md)).

---

## 1. Artifact & Database Path Verification

| Item | Verified Value |
|---|---|
| Unpacked Executable | `dist\win-unpacked\Orbit.exe` (`246,372,352` bytes, PE `0x8664`, SHA-256 `F97FB19B6FBCE87E260177DD2291AB624AE7F334CDCDB924BBCCC3FA077A9C43`) |
| Installer Artifact | `dist\Orbit-1.0.0-win-x64-setup.exe` (`170,597,826` bytes, SHA-256 `76128F48D7A3C9163B698E94BA033BE6DF9E3D66401CAD5C5AF298BAA2C5A0CC`, `NotSigned`) |
| Checksum Match | Matches [`SHA256SUMS.txt`](./SHA256SUMS.txt) |
| Authoritative Source DB Path | Resolved from `src/main/database/connection.ts` (`join(userDataPath, 'database', 'app.sqlite')`): **`<userData>\database\app.sqlite`**. (`workspace.db` appears only in earlier planning/packaging docs, not in `src/main` source code.) |
| Developer `userData` Preservation | `%APPDATA%\local-first-ai-workspace` remained untouched before and after all runs (`topEntries: 23`, `app.sqlite` `351,039,488` bytes, `dbMtimeMs: 1797759760955.1616` unchanged). |
| Sandbox & Preload Security | `document.title === "Orbit"`, `#root` mounted (`1` child), `window.process === undefined`, `window.require === undefined`, `app:ping` Zod UUID validation enforced. |
| SQLite & `safeStorage` | `journalMode: "wal"`, `foreignKeys: 1`, `synchronous: 2`, `busyTimeout: 5000`, `walAutoCheckpoint: 1000`, migrations `1`–`20` applied (`currentVersion: 20`); `diagnostics.runIntegrityCheck()` -> `status: "healthy"`, `violationsCount: 0`; `privacy.getStorageInfo()` -> `encryptionAvailable: true` (`win32` DPAPI). |

---

## 2. Provider Connection Testing

- **Supported Catalog (`window.api.providers.getCatalog()`):** `openai`, `anthropic`, `google`, `groq`, `xai`, `openrouter`, `perplexity`, `ollama`.
- **Cloud Provider Testing:** **Blocked** — no temporary valid cloud API key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `PERPLEXITY_API_KEY`, `GOOGLE_API_KEY` all `False`) was available. No dummy/synthetic cloud test result was invented.
- **Local Provider Testing (Ollama):** **Passed**
  - `ollamaRuntime.checkHealth()`: `reachable: true`, `state: "healthy"`, `endpointUrl: "http://127.0.0.1:11434"`, `version: "0.40.25"`, `latencyMs: 3`.
  - Discovered models: `gemma3:1b`, `qwen3.5:4b`.
  - `ollamaOnboarding.testLocalModel('qwen3.5:4b')`: `success: true`, `responseText: "Orbit is ready."`, `latencyMs: 1427`.
  - `ollamaOnboarding.completeLocalSetup('qwen3.5:4b')` persisted active connection `3bf2721c-d82a-49b7-8b70-a6d475f84cf8` (`providerId: "ollama"`, `authMode: "none"`, `status: "active"`).
- **Credential Exposure Audit:** `window.api.providers` exposes only `getCatalog`, `listConnections`, `getAvailableModels`, `testDraftConnection`, `createConnection`, `testConnection`, `updateConnectionLabel`, `replaceCredential`, `removeConnection`, `generateText`, `streamText` — zero plaintext credential retrieval methods exist across Renderer IPC, logs, or SQLite metadata.

---

## 3. Knowledge Bases, Bots & Document Extraction / Indexing

Created two isolated Knowledge Bases and Bots:
- **`KB Alpha`** -> **`Bot Alpha`** (`modelId: "qwen3.5:4b"`, `responsePolicy: "balanced_kb_first"`, tools: `search_knowledge_base`, `list_knowledge_sources`, `read_knowledge_source`)
- **`KB Beta`** -> **`Bot Beta`** (`modelId: "qwen3.5:4b"`, `responsePolicy: "strict_kb_only"`, tools: `search_knowledge_base`, `list_knowledge_sources`, `read_knowledge_source`)

### Document Import, Provenance & FTS5 Verification (`KB Alpha` + `KB Beta`)

| File | Format | Status | Provenance / Preview Verified | FTS5 Search Marker & Hit Count |
|---|---|---|---|---|
| `alpha-notes.txt` | `txt` | `completed` | Lines `1–4` | `ORBIT_ALPHA_7312` -> `1` |
| `alpha-spec.md` | `md` | `completed` | `heading` blocks (`# Alpha Architecture`, `## Telemetry Section`) | `ORBIT_ALPHA_MD_2104` -> `1` |
| `alpha-brief.pdf` | `pdf` (digital) | `completed` | `pageNumber: 1` | `ORBIT_ALPHA_PDF_3318` -> `1` |
| `alpha-scan.pdf` | `pdf` (image/OCR) | `completed` | Tesseract OCR extracted `ORBIT SCAN 7721\nOCR ALPHA VERIFIED`, `pageNumber: 1` | `7721` -> `1` |
| `alpha-report.docx` | `docx` (worker) | `completed` | `heading` block + `[Context: Alpha Operational Report]` | `ORBIT_ALPHA_DOCX_5501` -> `1` |
| `alpha-budget.xlsx` | `xlsx` | `completed` | `sheet_boundary` (`sheetName: "AlphaAllocation"`) + `table` block | `ORBIT_ALPHA_XLSX_6602` -> `1` |
| `alpha-deck.pptx` | `pptx` | `completed` | `slide_boundary` (`slideNumber: 1`) + `pageNumber: 1` | `ORBIT_ALPHA_PPTX_8803` -> `1` |
| `corrupt-bad.docx` | invalid archive | Rejected cleanly | Threw actionable error: `Invalid or corrupted DOCX archive package: File does not start with standard PKZIP signature.` | Not indexed (`alphaDocsCount` stayed `7`) |
| `beta-notes.txt` | `txt` | `completed` | Stored under `KB Beta` | `ORBIT_BETA_8423` -> `1` |
| `beta-policy.md` | `md` | `completed` | Stored under `KB Beta` | `ORBIT_BETA_MD_9915` -> `1` |

- **Original File Preservation:** All `7` imported Alpha fixtures in `documents\<kbAlphaId>` matched their source SHA-256 checksums `7/7` (`exactCopyInKbStorage: true`, `storedFileCount: 7`).

---

## 4. Cross-KB Isolation & RAG Workflow Results

- **FTS5 Cross-KB Isolation:**
  - Searching `ORBIT_BETA_8423` in `KB Alpha` returned **`0` hits**.
  - Searching `ORBIT_ALPHA_7312` in `KB Beta` returned **`0` hits**.
- **RAG Chat (`Bot Alpha`, `balanced_kb_first`):**
  - Intra-KB (`ORBIT_ALPHA_7312`): Retrieved `alpha-notes.txt` and answered accurately (`ORBIT_ALPHA_7312`, `cobalt-falcon-91`) with `[1]` citation. `window.api.conversations.resolveCitation()` resolved citation `1` -> `fileName: "alpha-notes.txt"`, `fileType: "txt"`, `lineRange: { start: 1, end: 4 }`, `locationLabel: "Lines 1–4"`.
  - Cross-KB (`ORBIT_BETA_8423`): Refused disclosure cleanly (`"there is no record for identifier ORBIT_BETA_8423... cannot answer"`).
- **RAG Chat (`Bot Beta`, `strict_kb_only`):**
  - Intra-KB (`ORBIT_BETA_8423`): Retrieved `beta-notes.txt` and passed strict citation validation (`"The exact codename for Identifier ORBIT_BETA_8423 is amber-lynx-47 [1]."`).
  - Cross-KB (`ORBIT_ALPHA_7312`): Enforced deterministic `strict_kb_only` refusal (`"The generated response could not be verified against the Knowledge Base evidence..."`) without disclosing Alpha data.
- **Note on `strict_kb_only` + Small Local 4.2B Model:** When `qwen3.5:4b` omits inline `[1]` brackets during strict mode generation, `KnowledgeBaseOnlyPolicy` enforces `UNGROUNDED_RESPONSE` as designed rather than weakening citation requirements.

---

## 5. Agent Tool Execution Results

- **Tool Invocation & Execution (`search_knowledge_base`):** **Passed**
  - Dispatched agent runs invoked `search_knowledge_base` (`status: "completed"`, `approvalStatus: "auto_approved"`, `argumentsSummary: "{\"query\":\"ORBIT_ALPHA_DOCX_5501\",\"topK\":5}"`, `resultSummary: "Found 1 relevant excerpt(s) in Knowledge Base for query: \"ORBIT_ALPHA_DOCX_5501\""`).
- **Grounded Final Response Observation (Local 4.2B Sampling Variability):**
  - In initial unpacked run (`runId: 7f182d62-522b-4a63-81c5-01a685ad48c7`), `Bot Alpha` returned the grounded cited answer `"The project identifier is **ORBIT_ALPHA_DOCX_5501**. The operational directive associated with it is: **\"Verify sensor calibration prior to launch.\"** [1]"` with `toolCalls` timeline metadata recorded.
  - In two subsequent `qwen3.5:4b` runs (`608eb1b1-...` and `845c3d89-...`), `search_knowledge_base` completed with `1` excerpt, but `qwen3.5:4b` omitted inline `[1]` citations in the final step, triggering `[KB_ONLY_REFUSAL] {"surface":"agent_task","reason":"tool_returned_no_results","toolEventCount":1}` from `AgentTaskService.validateAndSanitizeResponse()`. (In another run appended onto a refusal-heavy conversation history, `qwen3.5:4b` echoed refusal without calling a tool, triggering `reason: "no_tool_called"`.)
- **Tool Failure Handling (`read_knowledge_source` on nonexistent UUID):** **Passed**
  - `run.status: "failed"`, `toolEvents[0].status: "failed"`, `errorMessage: "Knowledge source '00000000-0000-4000-8000-000000000999' was not found in the bot's parent Knowledge Base."` — reported cleanly without false success.
- **Cross-KB Agent Isolation (`Bot Beta` querying `ORBIT_ALPHA_7312`):** **Passed**
  - `toolEvents[0]` (`search_knowledge_base`) returned `"No relevant excerpts found in Knowledge Base for query: \"ORBIT_ALPHA_7312\""`, and `Bot Beta` refused disclosure cleanly.

---

## 6. Restart Persistence & Security Observations (`Boot 2`)

- **Restart Persistence (`Orbit.exe --user-data-dir=<same-profile>`):** **Passed**
  - `[MIGRATIONS_COMPLETED]` logged `appliedCount: 0, currentVersion: 20`.
  - Both KBs (`KB Beta`, `KB Alpha`), Ollama connection metadata (`1` active connection), `Bot Alpha` (`7` docs, `6` msgs), `Bot Beta` (`2` docs, `6` msgs), UI canvas (`uiTitle: "Orbit"`, `#root` rendered `KB Beta` / `KB Alpha` / `beta-policy.md` / `beta-notes.txt`), and post-restart FTS5 searches (`ORBIT_ALPHA_DOCX_5501` -> `1`, `ORBIT_BETA_8423` -> `1`) persisted intact.
  - `diagnostics.runIntegrityCheck()` remained `healthy` (`violationsCount: 0`), and `privacy.getStorageInfo()` confirmed `encryptionAvailable: true`.
- **Log & Credential Review:** No API keys or plaintext secrets appeared in `stdout`, `stderr`, or disk state; `credentials/` remained empty because only local `authMode: "none"` Ollama was configured. Non-blocking Chromium stderr line observed in Boot 2 shutdown/init: `ERROR:gpu\ipc\client\command_buffer_proxy_impl.cc:490] GPU state invalid after WaitForGetOffsetInRange.`
