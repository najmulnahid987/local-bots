import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { runMigrations, getMigrationStatus } from './runner'
import { migrations } from './index'
import { SUPPORTED_DOCUMENT_FORMATS } from '../../../shared/knowledge-documents'

describe('Migration 020: Priority 1 Knowledge Base Document Formats', () => {
  let db: Database.Database
  const v19Migrations = migrations.slice(0, 19)
  const v20Migrations = migrations.slice(0, 20)

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  describe('1. Fresh Database Migration to v20', () => {
    it('applies migrations 001 through 020 sequentially on a fresh database', () => {
      const result = runMigrations(db, v20Migrations)

      expect(result.appliedCount).toBe(20)
      expect(result.currentVersion).toBe(20)
      expect(result.appliedVersions).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))

      const status = getMigrationStatus(db, v20Migrations)
      expect(status.currentVersion).toBe(20)
      expect(status.pendingCount).toBe(0)

      expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
    })

    it('permits all 23 canonical formats and rejects aliases and unsupported file types', () => {
      runMigrations(db, v20Migrations)

      const kbId = 'a1b2c3d4-0000-4000-8000-000000000001'
      const now = Date.now()
      db.prepare(
        `
        INSERT INTO knowledge_bases (id, name, storage_path, created_at, updated_at)
        VALUES (?, 'Priority 1 KB', 'kb-p1', ?, ?)
      `
      ).run(kbId, now, now)

      const insertStmt = db.prepare(`
        INSERT INTO knowledge_sources (
          id, knowledge_base_id, file_name, original_file_name, relative_file_path,
          file_type, mime_type, file_size, content_hash, indexing_status,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?
        )
      `)

      expect(SUPPORTED_DOCUMENT_FORMATS).toHaveLength(23)

      for (let i = 0; i < SUPPORTED_DOCUMENT_FORMATS.length; i++) {
        const fmt = SUPPORTED_DOCUMENT_FORMATS[i]
        const sourceId = `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
        expect(() => {
          insertStmt.run(
            sourceId,
            kbId,
            `sample.${fmt}`,
            `sample.${fmt}`,
            `originals/${sourceId}.${fmt}`,
            fmt,
            'application/octet-stream',
            128,
            'a'.repeat(64),
            now,
            now
          )
        }).not.toThrow()
      }

      const uncanonicalOrUnsupported = [
        'htm',
        'yml',
        'text',
        'markdown',
        'exe',
        'sh',
        'zip',
        'png',
        'doc',
        'ods'
      ]
      for (let i = 0; i < uncanonicalOrUnsupported.length; i++) {
        const badFmt = uncanonicalOrUnsupported[i]
        const badId = `bad00000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
        expect(() => {
          insertStmt.run(
            badId,
            kbId,
            `bad.${badFmt}`,
            `bad.${badFmt}`,
            `originals/${badId}.${badFmt}`,
            badFmt,
            'application/octet-stream',
            128,
            'b'.repeat(64),
            now,
            now
          )
        }).toThrow(/CHECK constraint failed/)
      }
    })
  })

  describe('2. Existing v19 -> v20 Upgrade & Preservation', () => {
    it('preserves existing sources, chunks, extracted docs, validation reports, FTS5, and bot_file_connections', () => {
      runMigrations(db, v19Migrations)
      const now = Date.now()
      const kbId = 'kb-019-preserve'
      const providerId = 'prov-019'
      const botId = 'bot-019'
      const sourceId = 'src-019-csv'
      const chunkId = 'chunk-019-1'

      db.prepare(
        `INSERT INTO knowledge_bases (id, name, storage_path, created_at, updated_at) VALUES (?, 'Existing KB', 'kb-019', ?, ?)`
      ).run(kbId, now, now)
      db.prepare(
        `INSERT INTO provider_connections (id, provider_id, label, credential_ref, status, created_at, updated_at) VALUES (?, 'openai', 'OpenAI', 'ref-1', 'active', ?, ?)`
      ).run(providerId, now, now)
      db.prepare(
        `INSERT INTO bots (id, knowledge_base_id, provider_connection_id, name, system_prompt, model_id, created_at, updated_at) VALUES (?, ?, ?, 'Analyst Bot', 'Analyze data', 'gpt-4o', ?, ?)`
      ).run(botId, kbId, providerId, now, now)
      db.prepare(
        `
        INSERT INTO knowledge_sources (
          id, knowledge_base_id, file_name, original_file_name, relative_file_path,
          file_type, mime_type, file_size, content_hash, indexing_status,
          created_at, updated_at, indexed_at
        ) VALUES (?, ?, 'metrics.csv', 'metrics.csv', 'originals/src-019-csv.csv', 'csv', 'text/csv', 512, ?, 'completed', ?, ?, ?)
      `
      ).run(sourceId, kbId, 'd'.repeat(64), now, now, now)
      db.prepare(
        `
        INSERT INTO knowledge_chunks (id, knowledge_base_id, source_id, chunk_index, content, page_number, token_count, metadata_json, created_at)
        VALUES (?, ?, ?, 0, 'Revenue grew strongly in Q4', NULL, 8, '{}', ?)
      `
      ).run(chunkId, kbId, sourceId, now)
      db.prepare(
        `
        INSERT INTO knowledge_extracted_documents (source_id, schema_version, document_json, document_hash, document_size_bytes, block_count, created_at, updated_at)
        VALUES (?, 1, '{"format":"csv","blocks":[]}', ?, 27, 0, ?, ?)
      `
      ).run(sourceId, 'e'.repeat(64), now, now)
      db.prepare(
        `
        INSERT INTO knowledge_document_validation (source_id, schema_version, status, extraction_status, chunk_coverage_status, report_json, report_hash, created_at, updated_at)
        VALUES (?, '1.0.0', 'complete', 'complete', 'complete', '{}', ?, ?, ?)
      `
      ).run(sourceId, 'f'.repeat(64), now, now)
      db.prepare(
        `
        INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
        VALUES ('conn-019', ?, ?, ?, 'prioritized', ?)
      `
      ).run(botId, kbId, sourceId, now)

      // Upgrade v19 -> v20
      const upgradeResult = runMigrations(db, v20Migrations)
      expect(upgradeResult.appliedCount).toBe(1)
      expect(upgradeResult.currentVersion).toBe(20)
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])

      // Verify existing row preserved verbatim
      const sourceRow = db
        .prepare(
          'SELECT id, file_type, original_file_name, file_size FROM knowledge_sources WHERE id = ?'
        )
        .get(sourceId) as {
        id: string
        file_type: string
        original_file_name: string
        file_size: number
      }
      expect(sourceRow).toEqual({
        id: sourceId,
        file_type: 'csv',
        original_file_name: 'metrics.csv',
        file_size: 512
      })

      // Verify indexes exist on rebuilt table
      const indexes = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'knowledge_sources' AND name NOT LIKE 'sqlite_%' ORDER BY name"
          )
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
      expect(indexes).toEqual([
        'idx_knowledge_sources_hash',
        'idx_knowledge_sources_kb',
        'idx_knowledge_sources_status'
      ])

      // Verify FTS5 triggers on knowledge_chunks still work after rebuild
      const ftsBefore = db
        .prepare("SELECT chunk_id FROM knowledge_fts WHERE knowledge_fts MATCH 'Revenue'")
        .all() as Array<{ chunk_id: string }>
      expect(ftsBefore).toHaveLength(1)

      // Insert new canonical format after upgrade
      const jsonSourceId = 'src-020-json'
      db.prepare(
        `
        INSERT INTO knowledge_sources (
          id, knowledge_base_id, file_name, original_file_name, relative_file_path,
          file_type, mime_type, file_size, content_hash, indexing_status,
          created_at, updated_at
        ) VALUES (?, ?, 'config.json', 'config.json', 'originals/src-020-json.json', 'json', 'application/json', 64, ?, 'completed', ?, ?)
      `
      ).run(jsonSourceId, kbId, '1'.repeat(64), now, now)

      // Verify CASCADE delete from knowledge_sources still cascades to dependent tables
      db.prepare('DELETE FROM knowledge_sources WHERE id = ?').run(sourceId)
      expect(
        db.prepare('SELECT id FROM knowledge_chunks WHERE source_id = ?').all(sourceId)
      ).toEqual([])
      expect(
        db
          .prepare('SELECT source_id FROM knowledge_extracted_documents WHERE source_id = ?')
          .all(sourceId)
      ).toEqual([])
      expect(
        db
          .prepare('SELECT source_id FROM knowledge_document_validation WHERE source_id = ?')
          .all(sourceId)
      ).toEqual([])
      expect(
        db.prepare('SELECT id FROM bot_file_connections WHERE source_id = ?').all(sourceId)
      ).toEqual([])
      expect(
        db.prepare("SELECT chunk_id FROM knowledge_fts WHERE knowledge_fts MATCH 'Revenue'").all()
      ).toEqual([])

      // Idempotent second run
      const rerun = runMigrations(db, v20Migrations)
      expect(rerun.appliedCount).toBe(0)
      expect(rerun.currentVersion).toBe(20)
    })
  })
})
