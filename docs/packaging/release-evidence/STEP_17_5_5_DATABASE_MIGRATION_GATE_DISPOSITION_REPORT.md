# Orbit — Step 17.5.5: Database Migration Gate Disposition Report

**Date:** 2026-12-24  
**Step:** Phase 17.5.5 (`G-05` Database Migration Gate Disposition)  
**Repository Baseline:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`package.json` & `package-lock.json` `1.0.0`)  
**Latest Verified Application Schema Version:** **`20`** (`020_priority1_document_formats.sql`, `priority1_document_formats`)  
**G-05 Final Classification:** **`Partial`** *(Satisfied & **Non-Blocking** for Windows `1.0.0` — `001`–`020` migration engine, fresh DB initialization, restart idempotency, rollback/tamper guards, and integrity checks passed; live cross-release forward migration beyond `v20` remains untestable in `1.0.0` until a future release introduces `021+`.)*

---

## 1. Baseline & Git State

- **Branch / `HEAD`:** `main` at `7624054662815cd592f48aa041f1e4be1c0115d6` (`0` staged files, `0` source modifications, `0` rebuilds).
- **Package Versions:** `package.json` = `1.0.0`, `package-lock.json` = `1.0.0`.
- **Existing Untracked Reports Preserved:** `STEP_17_4_5`, `STEP_17_5_1`, `STEP_17_5_2`, `STEP_17_5_3`, `STEP_17_5_4` (plus this `STEP_17_5_5` report).
- **Official `dist/` Hashes Verified Unchanged:**
  - `dist\Orbit-1.0.0-win-x64-setup.exe` (`170,633,956` B): `AAC7D231543398ABF5AD40F1677D96E4E1569190C0F100AD2F5F480A03409B82`
  - `dist\win-unpacked\Orbit.exe` (`246,372,352` B): `F72916BA92939B8D586D9C5F6D5D11049823978873BCBDEF92FAF7A6AEE11AFD`
  - `dist\win-unpacked\resources\app.asar` (`63,440,258` B): `57794A991FFD52B6C81E183F48A3C499B5775629B14D90230E17770EADAC087E`
- **Production User Data:** `%APPDATA%\local-first-ai-workspace` untouched (`4,618` files, `app.sqlite` `351,080,448` B, `DBMTimeUtc: 2026-12-23T15:06:28.1186470Z`).

---

## 2. Migration Architecture & Discovered Migration Inventory

Independently inspected source modules:
- `src/main/database/migrations/index.ts` (static migration registry importing raw `.sql` definitions)
- `src/main/database/migrations/runner.ts` (`computeChecksum`, `ensureTrackingTable`, `validateMigrationDefinitions`, `assertForeignKeysEnabled`, `readAppliedMigrations`, `verifyMigrationHistory`, `getMigrationStatus`, `runMigrations`)
- `src/main/database/connection.ts` (`DatabaseManager.initialize` enforcing `<userData>/database/app.sqlite`, `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL`, `PRAGMA busy_timeout = 5000`, `PRAGMA wal_autocheckpoint = 1000`)
- `src/main/index.ts` (`408`–`441`, runs `databaseManager.initialize(userDataPath)` and `runMigrations(db, migrations)` synchronously before IPC/window creation, quitting cleanly via `app.quit()` on failure)
- `src/main/services/database-integrity-service.ts` (read-only `PRAGMA integrity_check` and `PRAGMA foreign_key_check`)

### Discovered Real Migrations (`001` – `020`, Latest Verified Version = `20`)

| Version | File Name | Registered Migration Name | Table-Rebuild `disableForeignKeys` |
|---|---|---|---|
| `1` | `001_initial_schema.sql` | `initial_schema` | `false` |
| `2` | `002_provider_credential_refs.sql` | `provider_credential_refs` | `false` |
| `3` | `003_knowledge_sources_lifecycle_and_fts5.sql` | `knowledge_sources_lifecycle_and_fts5` | `true` |
| `4` | `004_import_recovery_journal.sql` | `import_recovery_journal` | `false` |
| `5` | `005_deletion_recovery_journal.sql` | `deletion_recovery_journal` | `false` |
| `6` | `006_docx_persistence_support.sql` | `docx_persistence_support` | `true` |
| `7` | `007_xlsx_persistence_support.sql` | `xlsx_persistence_support` | `true` |
| `8` | `008_pptx_persistence_support.sql` | `pptx_persistence_support` | `true` |
| `9` | `009_extracted_document_persistence.sql` | `extracted_document_persistence` | `false` |
| `10` | `010_csv_persistence_support.sql` | `csv_persistence_support` | `true` |
| `11` | `011_create_document_validation.sql` | `create_document_validation` | `false` |
| `12` | `012_single_conversation_per_bot.sql` | `single_conversation_per_bot` | `true` |
| `13` | `013_bot_response_policies.sql` | `bot_response_policies` | `false` |
| `14` | `014_add_groq_provider.sql` | `add_groq_provider` | `true` |
| `15` | `015_add_perplexity_provider.sql` | `add_perplexity_provider` | `true` |
| `16` | `016_add_ollama_local_provider.sql` | `add_ollama_local_provider` | `true` |
| `17` | `017_bot_lineage.sql` | `bot_lineage` | `true` |
| `18` | `018_bot_file_connections.sql` | `bot_file_connections` | `false` |
| `19` | `019_conversation_branches.sql` | `conversation_branches` | `true` |
| `20` | `020_priority1_document_formats.sql` | `priority1_document_formats` | `true` |

No `021+` migration file exists, and `git diff --stat cc7b92f..HEAD -- src/main/database/migrations/` + `src/main/database/connection.ts` confirms **zero** schema or connection changes were introduced after commit `cc7b92f` (`020_priority1_document_formats.sql`).

### Transactional Execution & Guard Guarantees (`runner.ts`)
- Pre-flight asserts `PRAGMA foreign_keys === 1`, validates strictly monotonic positive unique versions/names and non-empty SQL, and checks `schema_migrations` (`verifyMigrationHistory`) against SHA-256 `computeChecksum(sql)` — throwing on missing registry versions (`Unsupported database schema`), name mismatches, or modified SQL (`Migration checksum mismatch`).
- Each pending migration runs inside `db.transaction(...).immediate()` (`BEGIN IMMEDIATE`); table-rebuild migrations re-verify `PRAGMA foreign_key_check` inside the transaction prior to recording `schema_migrations`, restoring and re-asserting `foreign_keys = 1` in `finally`.

---

## 3. Release-Boundary Distinctions

1. **Simulated / In-Suite Upgrade Tests:** `migrations.test.ts` (`25` tests), `schema.test.ts` (`15` tests), `003`–`020` per-version tests, and Step `17.3.14` disposable disk runs verify schema evolution from empty / historical versions (`v1 -> v3 -> ... -> v20`) inside controlled Vitest/Node harnesses.
2. **Real Shipped Migration Files:** `001`–`020` only (`src/main/database/migrations/`).
3. **Actual Released Application Versions:** Orbit `1.0.0` is the initial production release. Prior Step `17.3.10` executed a **temporary simulated `1.0.1` installer** built from the identical `v20` source (NOT an officially released `1.0.1` product with new schema migrations).
4. **Hypothetical Future Migration Requirements:** Migration `021+` is not required for `1.0.0` and does not exist yet; live cross-release DDL migration (`v20 -> v21+`) can only be executed when a future release introduces a real schema change.

---

## 4. Executed Commands, Automated Tests & Isolated Disk DB Results

| Check | Exact Command / Execution Scope | Outcome | Details |
|---|---|---|---|
| **Schema Diff Since `cc7b92f`** | `git diff --stat cc7b92f..HEAD -- src/main/database/migrations/` and `-- src/main/database/connection.ts` | **Passed** (`0` changes) | Zero schema or connection changes since migration `020`. |
| **Migration & Core DB Suites (`22` files)** | `npx vitest run src/main/database/migrations.test.ts src/main/database/schema.test.ts src/main/database/connection.test.ts src/main/services/database-integrity-service.test.ts src/main/database/migrations/` | **Passed** (`22/22` files, `169/169` tests, `0` failed, `0` skipped, `13.45s`) | Covers empty DB bootstrap -> `v20`, checksum verification, idempotency, SQL rollback, tamper/future-version errors, FK/WAL connection checks, read-only `DatabaseIntegrityService`, and all `003`–`020` migration tests. *(Additional repository/backup suites were not re-run here as outside minimal migration scope; see `STEP_17_3_14` / `STEP_17_4_1`.)* |
| **Packaged App Isolated Boot 1 + Boot 2 Disk DB Test** | Launched `dist\win-unpacked\Orbit.exe --user-data-dir="%TEMP%\orbit-17-5-5-mig-verify"` (`ELECTRON_RUN_AS_NODE` unset, `cwd = %TEMP%`), closed cleanly (`HasExited: True`), relaunched Boot 2 on same profile, closed cleanly, and inspected `database\app.sqlite` via packaged Electron Node mode before deleting temp dir | **Passed** (`Inspect ExitCode: 0`) | `foreignKeys: 1`, `journalMode: "wal"`, `integrityCheck: "ok"`, `foreignKeyViolationsCount: 0`, `migrationsCount: 20`, `minVersion: 1`, `maxVersion: 20`, `latestName: "priority1_document_formats"`. Temp directory removed (`False`); `%APPDATA%\local-first-ai-workspace` untouched. |

---

## 5. Known Limitations & Untested Scenarios

- **Live Cross-Release Forward DDL Migration (`v20 -> v21+`):** Untestable in `1.0.0` because no `021+` migration file or released `>1.0.0` application binary with schema changes exists yet (per §5 rules, none was fabricated).
- **Historical Legacy `<v20` Production Releases:** Because `1.0.0` is the first packaged release (`com.orbit.app`), there is no prior published Orbit installer running `<v20` in the wild; legacy `v1 -> v20` upgrades are validated via automated suites and Step `17.3.14` rather than separate pre-`1.0.0` installers.

---

## 6. `G-05` Gate Classification & Windows `1.0.0` Release Guidance

- **`G-05` Final Classification:** **`Partial`** *(Already recorded as `Partial` and non-blocking for `1.0.0` in `RELEASE_READINESS_AND_MVP_HANDOFF.md`; no handoff edit required.)*
- **Justification:** All `001`–`020` migration architecture, transactional rollback, checksum tamper guards, fresh DB initialization, restart idempotency, WAL/FK pragmas, and integrity checks passed (`22/22` Vitest files, `169/169` tests + isolated packaged Boot 1/Boot 2 verification), and zero pending code changes require a new schema migration. Thus **`G-05` is satisfied and non-blocking for the Windows `1.0.0` release** (`Limited MVP` and `Public 1.0.0` alike). It remains `Partial` strictly because live cross-release forward DDL execution (`v20 -> v21+`) cannot be exercised until a future release adds migration `021+`.
- **Pre-`1.0.0` Action Required:** **None.**
- **Future Release Requirement:** Any future release altering SQLite tables, columns, constraints, indexes, or FTS triggers **must** add a strictly sequential numbered migration (`021_*.sql`+), update `migrations/index.ts`, add migration regression tests, and pass live installed upgrade verification from `1.0.0` (`v20`) before release.

---

## 7. Final Release-Gate Summary Matrix

| Gate | Status | Release Impact (`1.0.0`) | Latest Evidence |
|---|---|---|---|
| **G-01** | `Blocked` | **Blocks Public / Clean Beta** | `STEP_17_5_4_CLEAN_MACHINE_INSTALL_AND_RUNTIME_REPORT.md` |
| **G-02** | `Not started` *(Clean)* / `Passed` *(Dev-host)* | **Blocks Public / Clean Beta** | `STEP_17_5_4`, `STEP_17_3_7` |
| **G-03** | `Passed` *(Dev-host)* | Non-blocking *(confirm in G-01)* | `STEP_17_3_7` |
| **G-04** | `Passed` *(Dev-host)* | Non-blocking *(confirm in G-01)* | `STEP_17_3_7` |
| **G-05** | **`Partial`** *(Satisfied & Non-Blocking for `1.0.0`)* | **Non-blocking for `1.0.0`** | `STEP_17_5_5_DATABASE_MIGRATION_GATE_DISPOSITION_REPORT.md` |
| **G-06** | `Blocked` | **Blocks Public / Cloud Beta** | `STEP_17_5_2_CLOUD_BYOK_VERIFICATION_REPORT.md` |
| **G-07** | `Passed` *(Synthetic DPAPI)* | Non-blocking | `STEP_17_3_9` |
| **G-08** | `Passed` *(Unpacked UI)* | Non-blocking | `STEP_17_3_4` |
| **G-09** | `Passed` | Non-blocking | `STEP_17_4_1` |
| **G-10** | `Passed` | Non-blocking | `STEP_17_3_6` |
| **G-11** | `Blocked` | **Blocks Public Release** | `STEP_17_5_3_AUTHENTICODE_SIGNING_REPORT.md` |
| **G-12** | `Passed` *(Guard intact)* | Non-blocking | `STEP_17_3_2` |
| **G-13** | `Partial` *(Local commits `Passed`; push/tag `Not performed`)* | **Blocks Public Release** | `STEP_17_4_4`, `STEP_17_4_5` |
