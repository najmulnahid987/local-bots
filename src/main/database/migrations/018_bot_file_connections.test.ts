import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { randomUUID, createHash } from 'node:crypto'
import { runMigrations, getMigrationStatus } from './runner'
import { migrations } from './index'

describe('Migration 018: Bot-File Connections', () => {
  let db: Database.Database
  const v17Migrations = migrations.slice(0, 17)
  const v18Migrations = migrations.slice(0, 18)

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  function seedBaseFixtures(): {
    now: number
    kb1Id: string
    kb2Id: string
    parentBotId: string
    childBotId: string
    otherKbBotId: string
    source1Id: string
    source2Id: string
    conv1Id: string
    msg1Id: string
    run1Id: string
  } {
    const now = Date.now()
    const kb1Id = randomUUID()
    const kb2Id = randomUUID()
    const connId = randomUUID()
    const parentBotId = randomUUID()
    const childBotId = randomUUID()
    const otherKbBotId = randomUUID()
    const source1Id = randomUUID()
    const source2Id = randomUUID()
    const conv1Id = randomUUID()
    const msg1Id = randomUUID()
    const run1Id = randomUUID()

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'KB One', 'First KB', ?, ?, ?)`
    ).run(kb1Id, `documents/${kb1Id}`, now, now)

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'KB Two', 'Second KB', ?, ?, ?)`
    ).run(kb2Id, `documents/${kb2Id}`, now, now)

    db.prepare(
      `INSERT INTO provider_connections (id, provider_id, label, auth_mode, credential_ref, status, created_at, updated_at)
       VALUES (?, 'openai', 'Primary Key', 'api_key', 'cred_test_v17', 'active', ?, ?)`
    ).run(connId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
        name, description, system_prompt, model_id, status, response_policy, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, NULL, NULL, 'Parent Bot', 'Alpha', 'Be clear.', 'gpt-6-luna', 'active', 'strict_kb_only', '["search_knowledge_base"]', ?, ?)`
    ).run(parentBotId, kb1Id, connId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
        name, description, system_prompt, model_id, status, response_policy, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'Parent Bot', ?, 'Child Bot', 'Child', 'Be concise.', 'gpt-6-luna', 'active', 'strict_kb_only', '[]', ?, ?)`
    ).run(childBotId, kb1Id, connId, parentBotId, now, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, name, description,
        system_prompt, model_id, status, response_policy, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'Foreign Bot', '', '', 'gpt-6-luna', 'active', 'general_ai_chat', '[]', ?, ?)`
    ).run(otherKbBotId, kb2Id, connId, now, now)

    db.prepare(
      `INSERT INTO knowledge_sources (
        id, knowledge_base_id, file_name, original_file_name, relative_file_path,
        file_type, mime_type, file_size, content_hash, indexing_status, created_at, updated_at
      ) VALUES (?, ?, 'spec.md', 'Architecture Spec.md', ?, 'md', 'text/markdown', 1024, ?, 'completed', ?, ?)`
    ).run(
      source1Id,
      kb1Id,
      `originals/${source1Id}.md`,
      createHash('sha256').update('spec').digest('hex'),
      now,
      now
    )

    db.prepare(
      `INSERT INTO knowledge_sources (
        id, knowledge_base_id, file_name, original_file_name, relative_file_path,
        file_type, mime_type, file_size, content_hash, indexing_status, created_at, updated_at
      ) VALUES (?, ?, 'other.md', 'Foreign Doc.md', ?, 'md', 'text/markdown', 512, ?, 'completed', ?, ?)`
    ).run(
      source2Id,
      kb2Id,
      `originals/${source2Id}.md`,
      createHash('sha256').update('other').digest('hex'),
      now,
      now
    )

    db.prepare(
      `INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at)
       VALUES (?, ?, ?, 'Parent Thread', ?, ?)`
    ).run(conv1Id, parentBotId, kb1Id, now, now)

    db.prepare(
      `INSERT INTO conversation_segments (id, conversation_id, original_conversation_id, title, segment_order, message_count, created_at)
       VALUES (?, ?, ?, 'Parent Thread', 0, 1, ?)`
    ).run(conv1Id, conv1Id, conv1Id, now)

    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, role, content, created_at)
       VALUES (?, ?, ?, 'user', 'Hello', ?)`
    ).run(msg1Id, conv1Id, conv1Id, now)

    db.prepare(
      `INSERT INTO agent_runs (id, bot_id, conversation_id, knowledge_base_id, status, selected_model, iteration_count, started_at)
       VALUES (?, ?, ?, ?, 'completed', 'gpt-6-luna', 1, ?)`
    ).run(run1Id, parentBotId, conv1Id, kb1Id, now)

    return {
      now,
      kb1Id,
      kb2Id,
      parentBotId,
      childBotId,
      otherKbBotId,
      source1Id,
      source2Id,
      conv1Id,
      msg1Id,
      run1Id
    }
  }

  it('1. upgrades cleanly from v17 preserving lineage, conversations, segments, messages, runs, and defaults file_access_mode', () => {
    runMigrations(db, v17Migrations)
    const fixtures = seedBaseFixtures()

    const result = runMigrations(db, v18Migrations)
    expect(result.appliedCount).toBe(1)
    expect(result.currentVersion).toBe(18)

    const parentRow = db
      .prepare('SELECT parent_bot_id, file_access_mode FROM bots WHERE id = ?')
      .get(fixtures.parentBotId) as { parent_bot_id: string | null; file_access_mode: string }
    const childRow = db
      .prepare(
        'SELECT parent_bot_id, parent_bot_name_snapshot, branched_at, file_access_mode FROM bots WHERE id = ?'
      )
      .get(fixtures.childBotId) as {
      parent_bot_id: string | null
      parent_bot_name_snapshot: string | null
      branched_at: number | null
      file_access_mode: string
    }

    expect(parentRow.parent_bot_id).toBeNull()
    expect(parentRow.file_access_mode).toBe('all_kb_documents')
    expect(childRow.parent_bot_id).toBe(fixtures.parentBotId)
    expect(childRow.parent_bot_name_snapshot).toBe('Parent Bot')
    expect(childRow.branched_at).toBe(fixtures.now)
    expect(childRow.file_access_mode).toBe('all_kb_documents')

    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM conversations WHERE id = ?')
          .get(fixtures.conv1Id) as { cnt: number }
      ).cnt
    ).toBe(1)
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM conversation_segments WHERE id = ?')
          .get(fixtures.conv1Id) as { cnt: number }
      ).cnt
    ).toBe(1)
    expect(
      (
        db.prepare('SELECT count(*) AS cnt FROM messages WHERE id = ?').get(fixtures.msg1Id) as {
          cnt: number
        }
      ).cnt
    ).toBe(1)
    expect(
      (
        db.prepare('SELECT count(*) AS cnt FROM agent_runs WHERE id = ?').get(fixtures.run1Id) as {
          cnt: number
        }
      ).cnt
    ).toBe(1)

    expect(getMigrationStatus(db, v18Migrations).currentVersion).toBe(18)
    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('2. enforces file_access_mode CHECK, connection_role CHECK, uniqueness, and composite same-KB foreign keys', () => {
    runMigrations(db, v18Migrations)
    const fixtures = seedBaseFixtures()
    const now = Date.now()

    // Invalid file_access_mode rejected
    expect(() =>
      db
        .prepare('UPDATE bots SET file_access_mode = ? WHERE id = ?')
        .run('custom_mode', fixtures.parentBotId)
    ).toThrow(/CHECK constraint failed/i)

    // Same-KB connection succeeds
    const connId = randomUUID()
    db.prepare(
      `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
       VALUES (?, ?, ?, ?, 'prioritized', ?)`
    ).run(connId, fixtures.parentBotId, fixtures.kb1Id, fixtures.source1Id, now)

    // Multiple bots can connect to same source
    db.prepare(
      `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
       VALUES (?, ?, ?, ?, 'standard', ?)`
    ).run(randomUUID(), fixtures.childBotId, fixtures.kb1Id, fixtures.source1Id, now)

    // Duplicate (bot_id, source_id) rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
           VALUES (?, ?, ?, ?, 'standard', ?)`
        )
        .run(randomUUID(), fixtures.parentBotId, fixtures.kb1Id, fixtures.source1Id, now)
    ).toThrow(/UNIQUE constraint failed/i)

    // Invalid connection_role rejected
    expect(() =>
      db
        .prepare('UPDATE bot_file_connections SET connection_role = ? WHERE id = ?')
        .run('pinned_only', connId)
    ).toThrow(/CHECK constraint failed/i)

    // Cross-KB connection fails composite FK
    expect(() =>
      db
        .prepare(
          `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
           VALUES (?, ?, ?, ?, 'standard', ?)`
        )
        .run(randomUUID(), fixtures.parentBotId, fixtures.kb1Id, fixtures.source2Id, now)
    ).toThrow(/FOREIGN KEY constraint failed/i)

    expect(() =>
      db
        .prepare(
          `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
           VALUES (?, ?, ?, ?, 'standard', ?)`
        )
        .run(randomUUID(), fixtures.otherKbBotId, fixtures.kb1Id, fixtures.source1Id, now)
    ).toThrow(/FOREIGN KEY constraint failed/i)

    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('3. cascade-deletes connections cleanly when source or bot is deleted, while disconnecting leaves document intact', () => {
    runMigrations(db, v18Migrations)
    const fixtures = seedBaseFixtures()
    const now = Date.now()
    const parentConnId = randomUUID()
    const childConnId = randomUUID()

    db.prepare(
      `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
       VALUES (?, ?, ?, ?, 'standard', ?)`
    ).run(parentConnId, fixtures.parentBotId, fixtures.kb1Id, fixtures.source1Id, now)

    db.prepare(
      `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
       VALUES (?, ?, ?, ?, 'prioritized', ?)`
    ).run(childConnId, fixtures.childBotId, fixtures.kb1Id, fixtures.source1Id, now)

    // Deleting child connection leaves document and parent connection intact
    db.prepare('DELETE FROM bot_file_connections WHERE id = ?').run(childConnId)
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM knowledge_sources WHERE id = ?')
          .get(fixtures.source1Id) as { cnt: number }
      ).cnt
    ).toBe(1)
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM bot_file_connections WHERE id = ?')
          .get(parentConnId) as { cnt: number }
      ).cnt
    ).toBe(1)

    // Deleting source removes remaining connection cleanly
    db.prepare('DELETE FROM knowledge_sources WHERE id = ?').run(fixtures.source1Id)
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM bot_file_connections WHERE source_id = ?')
          .get(fixtures.source1Id) as { cnt: number }
      ).cnt
    ).toBe(0)

    // Re-add another source and verify deleting child bot removes its connections
    const newSourceId = randomUUID()
    db.prepare(
      `INSERT INTO knowledge_sources (
        id, knowledge_base_id, file_name, original_file_name, relative_file_path,
        file_type, mime_type, file_size, content_hash, indexing_status, created_at, updated_at
      ) VALUES (?, ?, 'new.md', 'New Doc.md', ?, 'md', 'text/markdown', 256, ?, 'completed', ?, ?)`
    ).run(
      newSourceId,
      fixtures.kb1Id,
      `originals/${newSourceId}.md`,
      createHash('sha256').update('new').digest('hex'),
      now,
      now
    )
    db.prepare(
      `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
       VALUES (?, ?, ?, ?, 'standard', ?)`
    ).run(randomUUID(), fixtures.childBotId, fixtures.kb1Id, newSourceId, now)

    db.prepare('DELETE FROM bots WHERE id = ?').run(fixtures.childBotId)
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM bot_file_connections WHERE bot_id = ?')
          .get(fixtures.childBotId) as { cnt: number }
      ).cnt
    ).toBe(0)
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM knowledge_sources WHERE id = ?')
          .get(newSourceId) as { cnt: number }
      ).cnt
    ).toBe(1)

    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })
})
