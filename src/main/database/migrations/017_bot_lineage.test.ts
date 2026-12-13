import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { runMigrations, getMigrationStatus } from './runner'
import { migrations } from './index'

describe('Migration 017: Bot Branching & Lineage', () => {
  let db: Database.Database
  const v16Migrations = migrations.slice(0, 16)
  const v17Migrations = migrations.slice(0, 17)

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  it('1. migrates existing v16 database preserving Bots, conversations, memories, and runs with NULL lineage', () => {
    runMigrations(db, v16Migrations)

    const kbId = randomUUID()
    const connId = randomUUID()
    const bot1Id = randomUUID()
    const bot2Id = randomUUID()
    const conv1Id = randomUUID()
    const msg1Id = randomUUID()
    const mem1Id = randomUUID()
    const run1Id = randomUUID()
    const now = Date.now()

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'Engineering KB', 'Docs', '/tmp/eng-kb', ?, ?)`
    ).run(kbId, now, now)

    db.prepare(
      `INSERT INTO provider_connections (id, provider_id, label, auth_mode, credential_ref, status, created_at, updated_at)
       VALUES (?, 'openai', 'Primary Key', 'api_key', 'cred_test_v16', 'active', ?, ?)`
    ).run(connId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, name, description,
        system_prompt, model_id, status, response_policy, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'Alpha Bot', 'Alpha', 'Be clear.', 'gpt-6-luna', 'active', 'strict_kb_only', '["search_knowledge_base"]', ?, ?)`
    ).run(bot1Id, kbId, connId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, name, description,
        system_prompt, model_id, status, response_policy, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, NULL, 'Archived Bot', '', '', 'gpt-6-luna', 'archived', 'general_ai_chat', '[]', ?, ?)`
    ).run(bot2Id, kbId, now, now)

    db.prepare(
      `INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at)
       VALUES (?, ?, ?, 'Alpha Conversation', ?, ?)`
    ).run(conv1Id, bot1Id, kbId, now, now)

    db.prepare(
      `INSERT INTO conversation_segments (id, conversation_id, original_conversation_id, title, segment_order, message_count, created_at)
       VALUES (?, ?, ?, 'Alpha Conversation', 0, 1, ?)`
    ).run(conv1Id, conv1Id, conv1Id, now)

    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, role, content, created_at)
       VALUES (?, ?, ?, 'user', 'Hello Alpha', ?)`
    ).run(msg1Id, conv1Id, conv1Id, now)

    db.prepare(
      `INSERT INTO bot_memories (id, bot_id, knowledge_base_id, memory_type, content, created_at, updated_at)
       VALUES (?, ?, ?, 'pinned_instruction', 'Be concise.', ?, ?)`
    ).run(mem1Id, bot1Id, kbId, now, now)

    db.prepare(
      `INSERT INTO agent_runs (id, bot_id, conversation_id, knowledge_base_id, status, selected_model, iteration_count, started_at)
       VALUES (?, ?, ?, ?, 'completed', 'gpt-6-luna', 1, ?)`
    ).run(run1Id, bot1Id, conv1Id, kbId, now)

    const result = runMigrations(db, v17Migrations)
    expect(result.appliedCount).toBe(1)
    expect(result.currentVersion).toBe(17)
    expect(result.appliedVersions).toEqual([17])

    const bots = db
      .prepare(
        `SELECT id, name, response_policy, parent_bot_id, parent_bot_name_snapshot, branched_at
         FROM bots ORDER BY id`
      )
      .all() as Array<{
      id: string
      name: string
      response_policy: string
      parent_bot_id: string | null
      parent_bot_name_snapshot: string | null
      branched_at: number | null
    }>

    expect(bots).toHaveLength(2)
    for (const bot of bots) {
      expect(bot.parent_bot_id).toBeNull()
      expect(bot.parent_bot_name_snapshot).toBeNull()
      expect(bot.branched_at).toBeNull()
    }

    // Existing conversations, messages, memories, and runs remain intact
    expect(db.prepare('SELECT id FROM conversations WHERE id = ?').get(conv1Id)).toBeDefined()
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get(msg1Id)).toBeDefined()
    expect(db.prepare('SELECT id FROM bot_memories WHERE id = ?').get(mem1Id)).toBeDefined()
    expect(db.prepare('SELECT id FROM agent_runs WHERE id = ?').get(run1Id)).toBeDefined()

    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('2. accepts same-KB parent references and rejects cross-KB or self-parent references', () => {
    runMigrations(db, v17Migrations)

    const kb1 = randomUUID()
    const kb2 = randomUUID()
    const parentId = randomUUID()
    const childId = randomUUID()
    const crossKbChildId = randomUUID()
    const selfParentId = randomUUID()
    const now = Date.now()

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'KB 1', '', '/tmp/kb1', ?, ?)`
    ).run(kb1, now, now)
    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'KB 2', '', '/tmp/kb2', ?, ?)`
    ).run(kb2, now, now)

    db.prepare(
      `INSERT INTO bots (id, knowledge_base_id, name, model_id, created_at, updated_at)
       VALUES (?, ?, 'Parent Bot', 'gpt-6-luna', ?, ?)`
    ).run(parentId, kb1, now, now)

    // Same-KB parent reference succeeds
    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
        name, model_id, created_at, updated_at
      ) VALUES (?, ?, ?, 'Parent Bot', ?, 'Child Bot', 'gpt-6-luna', ?, ?)`
    ).run(childId, kb1, parentId, now, now, now)

    const childRow = db
      .prepare('SELECT parent_bot_id, parent_bot_name_snapshot, branched_at FROM bots WHERE id = ?')
      .get(childId) as {
      parent_bot_id: string | null
      parent_bot_name_snapshot: string | null
      branched_at: number | null
    }
    expect(childRow.parent_bot_id).toBe(parentId)
    expect(childRow.parent_bot_name_snapshot).toBe('Parent Bot')
    expect(childRow.branched_at).toBe(now)

    // Cross-KB parent reference fails FK constraint
    expect(() =>
      db
        .prepare(
          `INSERT INTO bots (
            id, knowledge_base_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
            name, model_id, created_at, updated_at
          ) VALUES (?, ?, ?, 'Parent Bot', ?, 'Cross-KB Child', 'gpt-6-luna', ?, ?)`
        )
        .run(crossKbChildId, kb2, parentId, now, now, now)
    ).toThrow(/FOREIGN KEY constraint failed/)

    // Self-parent reference fails CHECK constraint
    expect(() =>
      db
        .prepare(
          `INSERT INTO bots (
            id, knowledge_base_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
            name, model_id, created_at, updated_at
          ) VALUES (?, ?, ?, 'Self Bot', ?, 'Self Bot', 'gpt-6-luna', ?, ?)`
        )
        .run(selfParentId, kb1, selfParentId, now, now, now)
    ).toThrow(/CHECK constraint failed/)
  })

  it('3. enforces ON DELETE RESTRICT on direct parent deletion while allowing detached snapshot state', () => {
    runMigrations(db, v17Migrations)

    const kbId = randomUUID()
    const parentId = randomUUID()
    const childId = randomUUID()
    const now = Date.now()

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'KB Restrict', '', '/tmp/kb-restrict', ?, ?)`
    ).run(kbId, now, now)

    db.prepare(
      `INSERT INTO bots (id, knowledge_base_id, name, model_id, created_at, updated_at)
       VALUES (?, ?, 'Parent', 'gpt-6-luna', ?, ?)`
    ).run(parentId, kbId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
        name, model_id, created_at, updated_at
      ) VALUES (?, ?, ?, 'Parent', ?, 'Child', 'gpt-6-luna', ?, ?)`
    ).run(childId, kbId, parentId, now, now, now)

    // Raw parent deletion without detaching direct children must be blocked by ON DELETE RESTRICT
    expect(() => db.prepare('DELETE FROM bots WHERE id = ?').run(parentId)).toThrow(
      /FOREIGN KEY constraint failed/
    )

    // Detaching parent_bot_id preserves parent_bot_name_snapshot and branched_at and allows parent delete
    db.prepare('UPDATE bots SET parent_bot_id = NULL WHERE parent_bot_id = ?').run(parentId)
    db.prepare('DELETE FROM bots WHERE id = ?').run(parentId)

    const childAfter = db
      .prepare('SELECT parent_bot_id, parent_bot_name_snapshot, branched_at FROM bots WHERE id = ?')
      .get(childId) as {
      parent_bot_id: string | null
      parent_bot_name_snapshot: string | null
      branched_at: number | null
    }
    expect(childAfter.parent_bot_id).toBeNull()
    expect(childAfter.parent_bot_name_snapshot).toBe('Parent')
    expect(childAfter.branched_at).toBe(now)
  })

  it('4. is idempotent and rolls back cleanly on migration failure', () => {
    runMigrations(db, v16Migrations)
    const kbId = randomUUID()
    const botId = randomUUID()
    const now = Date.now()

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'Rollback KB', '', '/tmp/kb-rb', ?, ?)`
    ).run(kbId, now, now)

    db.prepare(
      `INSERT INTO bots (id, knowledge_base_id, name, model_id, created_at, updated_at)
       VALUES (?, ?, 'Existing Bot', 'gpt-6-luna', ?, ?)`
    ).run(botId, kbId, now, now)

    const broken17 = {
      ...v17Migrations[16],
      sql: `${v17Migrations[16].sql}\nINVALID_SQL_FOR_ROLLBACK_TEST;`
    }
    expect(() => runMigrations(db, [...v16Migrations, broken17])).toThrow()

    expect(getMigrationStatus(db, v16Migrations).currentVersion).toBe(16)
    expect(db.prepare('SELECT name FROM bots WHERE id = ?').get(botId)).toEqual({
      name: 'Existing Bot'
    })

    // Now apply real 017 twice
    const res1 = runMigrations(db, v17Migrations)
    expect(res1.appliedCount).toBe(1)
    const res2 = runMigrations(db, v17Migrations)
    expect(res2.appliedCount).toBe(0)
  })
})
