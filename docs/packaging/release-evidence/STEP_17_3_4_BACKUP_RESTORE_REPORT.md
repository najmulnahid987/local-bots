# Step 17.3.4 — Interactive Knowledge Base Backup & Restore Verification Report

**Date:** 2026-12-21  
**Tested Artifact:** `dist/win-unpacked/Orbit.exe` (`1.0.0`, Electron `44.10.2`, Windows x64)  
**Test Mode:** **Actual React UI + Real Native Windows `#32770` Save As / Open File Dialogs** (`SessionId=1`, `UserInteractive=True`) executed against isolated `--user-data-dir` profiles (`cwd = os.tmpdir()`, `ELECTRON_RUN_AS_NODE` unset).  
**Developer `userData` Isolation:** `%APPDATA%\local-first-ai-workspace` remained completely untouched before and after testing (`topEntries: 25`, `database\app.sqlite` `351,039,488` bytes, `dbMtimeMs: 1797759760955.1616` unchanged).  
**Scope Boundary:** This verification establishes interactive UI + native OS Save/Open dialog behavior on the **unpacked packaged runtime (`dist/win-unpacked/Orbit.exe`)**. Clean-machine NSIS-installed runtime verification remains **Blocked / Not started** (see [`STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md`](./STEP_17_3_1_CLEAN_ENV_PROCEDURE_AND_REPORT.md)).

---

## 1. Preflight Audit Summary

### Inspected Implementation Files
- **IPC & Validation:** [`src/main/ipc/knowledge-base-handlers.ts`](../../../src/main/ipc/knowledge-base-handlers.ts), [`src/main/ipc/knowledge-base-validation.ts`](../../../src/main/ipc/knowledge-base-validation.ts)
- **Preload Bridge:** [`src/preload/index.ts`](../../../src/preload/index.ts) (`window.api.knowledgeBases.export`, `importSelectAndPreview`, `importExecute`, `importCancel`)
- **Main Services & Archive Security:** [`src/main/services/backup-export-manager.ts`](../../../src/main/services/backup-export-manager.ts), [`src/main/services/backup-import-manager.ts`](../../../src/main/services/backup-import-manager.ts), [`src/main/services/archive-extractor.ts`](../../../src/main/services/archive-extractor.ts), [`src/main/services/zip-archive.ts`](../../../src/main/services/zip-archive.ts)
- **Shared Archive Contract:** [`src/shared/export-archive.ts`](../../../src/shared/export-archive.ts) (`format: "voyaro-knowledge-base-export"`, `schemaVersion: "1.3.0"`)
- **Renderer UI Components:** [`src/renderer/src/pages/workspace/WorkspaceSettingsTab.tsx`](../../../src/renderer/src/pages/workspace/WorkspaceSettingsTab.tsx), [`src/renderer/src/components/kb/ExportKnowledgeBaseModal.tsx`](../../../src/renderer/src/components/kb/ExportKnowledgeBaseModal.tsx), [`src/renderer/src/components/kb/ImportKnowledgeBaseModal.tsx`](../../../src/renderer/src/components/kb/ImportKnowledgeBaseModal.tsx), [`src/renderer/src/pages/KnowledgeBasesPage.tsx`](../../../src/renderer/src/pages/KnowledgeBasesPage.tsx)

### Pre-Test Automated Backup/Restore Suite
Executed all 9 existing backup/restore unit & integration test suites (`npx vitest run ...`):
- **Result:** `9/9` test files passed (`84/84` tests passed in `28.99s`).

### Expected Export Contents & Security Invariants (Verified from Source)
- **Included:** `manifest.json`, `knowledge-base.json`, `bots.json`, `bot-memories.json`, `sources.json`, `conversations.json`, `bot-file-connections.json`, `conversation-branches.json`, `agent-runs.json`, `tool-events.json`, `documents/<sourceId>.<ext>` (raw originals verified by SHA-256), plus optional `extracted-documents/<sourceId>.json` and `preservation-reports/<sourceId>.json`.
- **Excluded (`EXCLUDED_EXPORT_CATEGORIES`):** `provider_credentials`, `api_keys`, `database_files`, `machine_paths`, `fts5_indexes`. `SecretScanner` inspects serialized metadata before prompting for save location, and `BackupImportManager` always sets `provider_connection_id = NULL` on restored Bots and regenerates UUIDs on `'new'` strategy while re-indexing restored documents into FTS5.
- **UI Note:** In `App.tsx`, `/knowledge-bases` redirects via `DefaultWorkspaceRedirect` to a KB canvas when a KB exists; users access **Export Knowledge Base** and **Import / Restore Archive** from **Workspace Settings** (`#/knowledge-bases/:kbId/settings`).

---

## 2. Isolated Test Profiles & Synthetic Data

| Profile | Path | Purpose | Initial Integrity Check |
|---|---|---|---|
| **Source Profile** | `%TEMP%\orbit-17-3-4-source-2026-12-21T12-14-55-532Z` | Holds `Backup Alpha` + `Backup Beta` | `status: "healthy"`, `integrityStatus: "ok"`, `foreignKeyStatus: "ok"`, `violationsCount: 0` |
| **Destination Profile** | `%TEMP%\orbit-17-3-4-dest-2026-12-21T12-14-55-532Z` | Holds `Dest Existing KB` (`ORBIT_DEST_EXISTING_9901`) + receives restored archive | `status: "healthy"`, `integrityStatus: "ok"`, `foreignKeyStatus: "ok"`, `violationsCount: 0` |

Seeded synthetic data in **Source Profile**:
- **`Backup Alpha`** (`7971d73d-8fc9-4fd6-a827-90656144fdb8`):
  - `Bot Alpha Backup` (`strict_kb_only`, `search_knowledge_base`, `list_knowledge_sources`) + 1 pinned memory (`ORBIT_BACKUP_ALPHA_7312`)
  - `backup-alpha.txt` (`ORBIT_BACKUP_ALPHA_7312`, SHA-256 `9B20A5CF588DF7F060006F649B60261CA04A4D6A7F4341BE58B4C1973CE3D3B5`)
  - `backup-alpha-guide.md` (`ORBIT_ALPHA_PROVENANCE_4401`, SHA-256 `6D87742D1D3E9398B53A416440C9D83930F2465CD8C88153A4F04D255320F112`)
- **`Backup Beta`** (`e6af0ea5-c74d-457b-b9e3-1d9a6bc05d6e`):
  - `Bot Beta Backup` + `backup-beta.txt` (`ORBIT_BACKUP_BETA_8423`)

---

## 3. Real UI & Native Save As Dialog Export Results

1. Opened `#/knowledge-bases/7971d73d-8fc9-4fd6-a827-90656144fdb8/settings` (`Backup Alpha` Workspace Settings) in `Orbit.exe`.
2. Clicked `Export Knowledge Base` (`btn-open-export-kb`) -> clicked `Choose Location & Export` (`btn-confirm-export-kb`).
3. Completed native Windows `#32770` Save As dialog (`title="Export Knowledge Base — Backup Alpha"`, `pid=13436`, `editId=1001`, `btnText="&Save"`, `closed=True`).
4. Orbit UI displayed `export-kb-success`:
   - `Bots: 1`, `Memories: 1`, `Sources: 2`, `Conversations: 1`, `Messages: 0`, `Archive Size: 7.4 KB`.
5. **Output Artifact on Disk:**
   - Path: `%TEMP%\orbit-17-3-4-archives-2026-12-21T12-14-55-532Z\backup-alpha-export.voyaro-kb.zip`
   - Size: `7,548` bytes
   - SHA-256: `64CF49BA80346F8F73FDCA02DB0A2D8E1041574F1163973D3946EECBEB2453A4`

### Independent Archive Inspection
- **Entries (`16`):** `manifest.json`, `knowledge-base.json`, `bots.json`, `bot-memories.json`, `sources.json`, `conversations.json`, `bot-file-connections.json`, `conversation-branches.json`, `agent-runs.json`, `tool-events.json`, 2 `extracted-documents/*.json`, 2 `preservation-reports/*.json`, and 2 `documents/*`.
- **Integrity & Security Checks:**
  - `traversalHits`: `[]` (0 unsafe paths)
  - `botHasProviderConnField`: `false` (credentials & connection IDs omitted)
  - `containsBetaMarker` (`ORBIT_BACKUP_BETA_8423`): `false`
  - `containsBetaName` (`Backup Beta`): `false`
  - `containsSqliteOrEnv`: `false`
  - Both archived `documents/*` binaries matched source SHA-256 checksums (`matchesSourceFixture: true`).

---

## 4. Real UI & Native Open Dialog Restore Results (Destination Profile)

1. Launched fresh Destination `Orbit.exe` (`pid=6692`), created isolated `Dest Existing KB` (`ORBIT_DEST_EXISTING_9901`), navigated to Workspace Settings, clicked `Import / Restore Archive` (`btn-open-import-kb-workspace`) -> `Select Archive File...` (`btn-select-archive-file`).
2. Completed native Windows `#32770` Open dialog (`title="Select Knowledge Base Archive"`, `editId=1148`, `btnText="&Open"`, `closed=True`) selecting `backup-alpha-export.voyaro-kb.zip`.
3. UI displayed `import-kb-preview-step` showing `Backup Alpha` (`7.4 KB`, `Bots 1`, `Memories 1`, `Documents 2`, security notice resetting provider connections).
4. Executed restore with default `new` strategy (`btn-execute-import`). UI rendered `import-kb-success-step` (`FTS5 Re-indexing: 2 of 2 documents re-indexed successfully.`).
5. **Post-Restore Verification:**
   - Restored KB created with new UUID `c7a35e36-cfe0-42a8-aa1d-af00d9ee6dbf` (`idChangedFromSource: true`).
   - `Bot Alpha Backup` restored with `providerConnectionId: null`, `memoriesCount: 1`.
   - `2` restored documents (`backup-alpha.txt`, `backup-alpha-guide.md`) reached `indexingStatus: "completed"`, and original files in `documents\<restoredKbId>\originals\` matched source SHA-256 checksums (`alphaDoc1HashMatchedOnDisk: true`, `alphaDoc2HashMatchedOnDisk: true`).
   - FTS5 Search: `ORBIT_BACKUP_ALPHA_7312` -> `1` hit, `ORBIT_ALPHA_PROVENANCE_4401` -> `1` hit, `ORBIT_BACKUP_BETA_8423` -> `0` hits, `ORBIT_DEST_EXISTING_9901` in restored KB -> `0` hits; `ORBIT_BACKUP_ALPHA_7312` inside `Dest Existing KB` -> `0` hits.

---

## 5. Failure, Conflict & Malicious Archive Security Results (Via Real UI + Native Open Dialog)

All 5 synthetic invalid/malicious archives were selected via `ImportKnowledgeBaseModal` + native Windows `#32770` Open dialog (`pid=6692`):

| Test Case | Archive | UI Error Banner (`import-kb-error`) | Escaped Files / Side Effects |
|---|---|---|---|
| **Corrupted ZIP** | `01-corrupted.voyaro-kb.zip` | `Corrupt ZIP archive: End of Central Directory record not found.` | None (`escapedFound: false`, preview not opened) |
| **Invalid Non-ZIP** | `02-invalid-not-zip.voyaro-kb.zip` | `Corrupt ZIP archive: End of Central Directory record not found.` | None (`escapedFound: false`) |
| **Missing Manifest** | `03-missing-manifest.voyaro-kb.zip` | `Required archive file 'manifest.json' is missing from central directory.` | None (`escapedFound: false`) |
| **Path Traversal (`../`)** | `04-path-traversal.voyaro-kb.zip` | `Archive entry contains traversal segment '..': [REDACTED_PATH]` | None (`escapedFound: false`, `dest/temp/` clean) |
| **Invalid Metadata** | `05-invalid-metadata.voyaro-kb.zip` | `Archive manifest validation failed: format: Invalid input: expected "voyaro-knowledge-base-export"...` | None (`escapedFound: false`) |

- **Replace Confirmation Safeguard:** Selecting `replace` strategy in preview kept `btn-execute-import` disabled (`disabledBeforeName: true`) while confirmation text did not match target KB name.
- **Duplicate KB Name / Re-Import (`new` strategy):** Re-importing `backup-alpha-export.voyaro-kb.zip` via UI created a second distinct KB UUID (`b30f6b32-6e21-4c23-ad74-2b48831104dc`) without primary-key collision or corruption (`destTempRemaining: []`).

---

## 6. Restart & Data Integrity Results (`Boot 2`)

Closed Destination `Orbit.exe` cleanly (`exitCode: 0`) and relaunched against the same destination `--user-data-dir`:
- `[MIGRATIONS_COMPLETED]` logged `appliedCount: 0`, `currentVersion: 20`.
- `diagnostics.runIntegrityCheck()` returned `status: "healthy"`, `integrityStatus: "ok"`, `foreignKeyStatus: "ok"`, `violationsCount: 0`.
- All `3` KBs (`Backup Alpha` x2 + `Dest Existing KB`), `Bot Alpha Backup`, `2` Alpha sources, and FTS5 index persisted (`postRestartSearchAlphaHits: 1`, `postRestartDestCrossInRestored: 0`, `postRestartAlphaCrossInDest: 0`).
- Clean shutdown (`exitCode: 0`); `stderr` contained only DevTools listening URL.
