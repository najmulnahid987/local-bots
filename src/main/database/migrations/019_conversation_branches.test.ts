import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { randomUUID, createHash } from 'node:crypto'
import { runMigrations, getMigrationStatus } from './runner'
import { migrations } from './index'

describe('Migration 019: Conversation Branches', () => {
  let db: Database.Database
  const v18Migrations = migrations.slice(0, 18)
  const v19Migrations = migrations.slice(0, 19)

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  function seedV18Fixtures(): {
    now: number
    kbId: string
    parentBotId: string
    childBotId: string
    sourceId: string
    convParentId: string
    convChildId: string
    segParentId: string
    segChildId: string
    msg1Id: string
    msgChildId: string
    run1Id: string
    toolEvent1Id: string
  } {
    const now = Date.now()
    const kbId = randomUUID()
    const connId = randomUUID()
    const parentBotId = randomUUID()
    const childBotId = randomUUID()
    const sourceId = randomUUID()
    const convParentId = randomUUID()
    const convChildId = randomUUID()
    const msg1Id = randomUUID()
    const msgChildId = randomUUID()
    const run1Id = randomUUID()
    const toolEvent1Id = randomUUID()

    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
       VALUES (?, 'KB Main', 'Desc', ?, ?, ?)`
    ).run(kbId, `documents/${kbId}`, now, now)

    db.prepare(
      `INSERT INTO provider_connections (id, provider_id, label, auth_mode, credential_ref, status, created_at, updated_at)
       VALUES (?, 'openai', 'Primary', 'api_key', 'cred_v18', 'active', ?, ?)`
    ).run(connId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
        name, description, system_prompt, model_id, status, response_policy, file_access_mode, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, NULL, NULL, 'Parent Bot', '', 'Help', 'gpt-4o', 'active', 'balanced_kb_first', 'selected_documents', '["search_knowledge_base"]', ?, ?)`
    ).run(parentBotId, kbId, connId, now, now)

    db.prepare(
      `INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, parent_bot_id, parent_bot_name_snapshot, branched_at,
        name, description, system_prompt, model_id, status, response_policy, file_access_mode, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'Parent Bot', ?, 'Child Bot', '', 'Help child', 'gpt-4o', 'active', 'balanced_kb_first', 'selected_documents', '[]', ?, ?)`
    ).run(childBotId, kbId, connId, parentBotId, now, now, now)

    db.prepare(
      `INSERT INTO knowledge_sources (
        id, knowledge_base_id, file_name, original_file_name, relative_file_path,
        file_type, mime_type, file_size, content_hash, indexing_status, created_at, updated_at
      ) VALUES (?, ?, 'spec.md', 'Spec.md', ?, 'md', 'text/markdown', 100, ?, 'completed', ?, ?)`
    ).run(
      sourceId,
      kbId,
      `originals/${sourceId}.md`,
      createHash('sha256').update('spec').digest('hex'),
      now,
      now
    )

    db.prepare(
      `INSERT INTO bot_file_connections (id, bot_id, knowledge_base_id, source_id, connection_role, created_at)
       VALUES (?, ?, ?, ?, 'prioritized', ?)`
    ).run(randomUUID(), parentBotId, kbId, sourceId, now)

    db.prepare(
      `INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at)
       VALUES (?, ?, ?, 'Parent Conv', ?, ?)`
    ).run(convParentId, parentBotId, kbId, now, now)

    db.prepare(
      `INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at)
       VALUES (?, ?, ?, 'Child Conv', ?, ?)`
    ).run(convChildId, childBotId, kbId, now, now)

    db.prepare(
      `INSERT INTO conversation_segments (id, conversation_id, original_conversation_id, title, segment_order, message_count, created_at)
       VALUES (?, ?, ?, 'Seg 0', 0, 1, ?)`
    ).run(convParentId, convParentId, convParentId, now)

    db.prepare(
      `INSERT INTO conversation_segments (id, conversation_id, original_conversation_id, title, segment_order, message_count, created_at)
       VALUES (?, ?, ?, 'Child Seg 0', 0, 1, ?)`
    ).run(convChildId, convChildId, convChildId, now)

    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, role, content, created_at)
       VALUES (?, ?, ?, 'user', 'Main trunk M1', ?)`
    ).run(msg1Id, convParentId, convParentId, now)

    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, role, content, created_at)
       VALUES (?, ?, ?, 'user', 'Child M1', ?)`
    ).run(msgChildId, convChildId, convChildId, now)

    db.prepare(
      `INSERT INTO agent_runs (id, bot_id, conversation_id, knowledge_base_id, status, selected_model, iteration_count, started_at)
       VALUES (?, ?, ?, ?, 'completed', 'gpt-4o', 1, ?)`
    ).run(run1Id, parentBotId, convParentId, kbId, now)

    db.prepare(
      `INSERT INTO tool_events (id, agent_run_id, sequence_number, tool_name, status, approval_status, started_at)
       VALUES (?, ?, 1, 'search_knowledge_base', 'completed', 'auto_approved', ?)`
    ).run(toolEvent1Id, run1Id, now)

    return {
      now,
      kbId,
      parentBotId,
      childBotId,
      sourceId,
      convParentId,
      convChildId,
      segParentId: convParentId,
      segChildId: convChildId,
      msg1Id,
      msgChildId,
      run1Id,
      toolEvent1Id
    }
  }

  it('1. upgrades cleanly from v18 preserving lineage, file connections, conversations, segments, messages (branch_id=NULL), runs (branch_id=NULL), and tool_events', () => {
    runMigrations(db, v18Migrations)
    const f = seedV18Fixtures()

    const result = runMigrations(db, v19Migrations)
    expect(result.appliedCount).toBe(1)
    expect(result.currentVersion).toBe(19)
    expect(getMigrationStatus(db, v19Migrations).currentVersion).toBe(19)

    const msgRow = db.prepare('SELECT id, branch_id FROM messages WHERE id = ?').get(f.msg1Id) as {
      id: string
      branch_id: string | null
    }
    expect(msgRow.branch_id).toBeNull()

    const runRow = db
      .prepare('SELECT id, branch_id FROM agent_runs WHERE id = ?')
      .get(f.run1Id) as { id: string; branch_id: string | null }
    expect(runRow.branch_id).toBeNull()

    const childBotRow = db
      .prepare('SELECT parent_bot_id, file_access_mode FROM bots WHERE id = ?')
      .get(f.childBotId) as { parent_bot_id: string | null; file_access_mode: string }
    expect(childBotRow.parent_bot_id).toBe(f.parentBotId)
    expect(childBotRow.file_access_mode).toBe('selected_documents')

    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM bot_file_connections WHERE bot_id = ?')
          .get(f.parentBotId) as { cnt: number }
      ).cnt
    ).toBe(1)

    expect(
      (
        db.prepare('SELECT count(*) AS cnt FROM tool_events WHERE id = ?').get(f.toolEvent1Id) as {
          cnt: number
        }
      ).cnt
    ).toBe(1)

    // UNIQUE(bot_id) on conversations remains enforced
    expect(() =>
      db
        .prepare(
          `INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at)
           VALUES (?, ?, ?, 'Duplicate Conv', ?, ?)`
        )
        .run(randomUUID(), f.parentBotId, f.kbId, f.now, f.now)
    ).toThrow(/UNIQUE constraint failed/i)

    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('2. enforces cross-conversation, self-parent, title, and agent_runs conversation/branch integrity constraints', () => {
    runMigrations(db, v19Migrations)
    const f = seedV18Fixtures()
    const now = Date.now()
    const rootBranchId = randomUUID()
    const nestedBranchId = randomUUID()

    // Valid root branch
    db.prepare(
      `INSERT INTO conversation_branches (
         id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
         fork_message_id, fork_message_created_at, title, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, ?, ?, 'Local Architecture', ?, ?)`
    ).run(rootBranchId, f.convParentId, f.parentBotId, f.kbId, f.msg1Id, f.now, now, now)

    // Cross-conversation fork_message rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO conversation_branches (
             id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
             fork_message_id, fork_message_created_at, title, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, ?, ?, 'Bad Cross-Conv Fork', ?, ?)`
        )
        .run(randomUUID(), f.convParentId, f.parentBotId, f.kbId, f.msgChildId, f.now, now, now)
    ).toThrow(/FOREIGN KEY constraint failed/i)

    // Cross-conversation parent_branch rejected
    const childConvBranchId = randomUUID()
    db.prepare(
      `INSERT INTO conversation_branches (
         id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
         fork_message_id, fork_message_created_at, title, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, ?, ?, 'ChildConv Branch', ?, ?)`
    ).run(childConvBranchId, f.convChildId, f.childBotId, f.kbId, f.msgChildId, f.now, now, now)

    expect(() =>
      db
        .prepare(
          `INSERT INTO conversation_branches (
             id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
             fork_message_id, fork_message_created_at, title, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Bad Cross-Conv Parent', ?, ?)`
        )
        .run(
          nestedBranchId,
          f.convParentId,
          f.parentBotId,
          f.kbId,
          childConvBranchId,
          f.msg1Id,
          f.now,
          now,
          now
        )
    ).toThrow(/FOREIGN KEY constraint failed/i)

    // Self-parent rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO conversation_branches (
             id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
             fork_message_id, fork_message_created_at, title, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Self Parent', ?, ?)`
        )
        .run(
          nestedBranchId,
          f.convParentId,
          f.parentBotId,
          f.kbId,
          nestedBranchId,
          f.msg1Id,
          f.now,
          now,
          now
        )
    ).toThrow(/CHECK constraint failed/i)

    // Blank title rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO conversation_branches (
             id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
             fork_message_id, fork_message_created_at, title, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, ?, ?, '   ', ?, ?)`
        )
        .run(randomUUID(), f.convParentId, f.parentBotId, f.kbId, f.msg1Id, f.now, now, now)
    ).toThrow(/CHECK constraint failed/i)

    // Message in one conversation cannot reference branch of another conversation
    expect(() =>
      db
        .prepare(
          `INSERT INTO messages (id, conversation_id, segment_id, branch_id, role, content, created_at)
           VALUES (?, ?, ?, ?, 'user', 'Cross-conv branch msg', ?)`
        )
        .run(randomUUID(), f.convChildId, f.segChildId, rootBranchId, now)
    ).toThrow(/FOREIGN KEY constraint failed/i)

    // Agent run cannot set branch_id when conversation_id IS NULL
    expect(() =>
      db
        .prepare(
          `INSERT INTO agent_runs (id, bot_id, conversation_id, branch_id, knowledge_base_id, status, selected_model, started_at)
           VALUES (?, ?, NULL, ?, ?, 'completed', 'gpt-4o', ?)`
        )
        .run(randomUUID(), f.parentBotId, rootBranchId, f.kbId, now)
    ).toThrow(/CHECK constraint failed/i)

    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('3. cascades branch deletion to descendants and branch messages while preserving fork message and cleanly handling agent_runs', () => {
    runMigrations(db, v19Migrations)
    const f = seedV18Fixtures()
    const now = Date.now()
    const rootBranchId = randomUUID()
    const childBranchId = randomUUID()
    const branchMsgId = randomUUID()
    const childMsgId = randomUUID()
    const branchRunId = randomUUID()
    const branchToolEventId = randomUUID()

    db.prepare(
      `INSERT INTO conversation_branches (
         id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
         fork_message_id, fork_message_created_at, title, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, ?, ?, 'Root Branch', ?, ?)`
    ).run(rootBranchId, f.convParentId, f.parentBotId, f.kbId, f.msg1Id, f.now, now, now)

    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, branch_id, role, content, created_at)
       VALUES (?, ?, ?, ?, 'user', 'Branch Msg 1', ?)`
    ).run(branchMsgId, f.convParentId, f.segParentId, rootBranchId, now + 10)

    db.prepare(
      `INSERT INTO conversation_branches (
         id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
         fork_message_id, fork_message_created_at, title, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Nested Branch', ?, ?)`
    ).run(
      childBranchId,
      f.convParentId,
      f.parentBotId,
      f.kbId,
      rootBranchId,
      branchMsgId,
      now + 10,
      now + 20,
      now + 20
    )

    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, branch_id, role, content, created_at)
       VALUES (?, ?, ?, ?, 'assistant', 'Child Msg 1', ?)`
    ).run(childMsgId, f.convParentId, f.segParentId, childBranchId, now + 30)

    db.prepare(
      `INSERT INTO agent_runs (id, bot_id, conversation_id, branch_id, knowledge_base_id, status, selected_model, started_at)
       VALUES (?, ?, ?, ?, ?, 'completed', 'gpt-4o', ?)`
    ).run(branchRunId, f.parentBotId, f.convParentId, rootBranchId, f.kbId, now + 40)

    db.prepare(
      `INSERT INTO tool_events (id, agent_run_id, sequence_number, tool_name, status, approval_status, started_at)
       VALUES (?, ?, 1, 'list_knowledge_sources', 'completed', 'auto_approved', ?)`
    ).run(branchToolEventId, branchRunId, now + 41)

    // Deleting root branch cascades nested branch & branch-owned messages,
    // detaches branch agent run (sets BOTH conversation_id & branch_id NULL), preserves fork message
    db.prepare('DELETE FROM conversation_branches WHERE id = ?').run(rootBranchId)

    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM conversation_branches WHERE id IN (?, ?)')
          .get(rootBranchId, childBranchId) as { cnt: number }
      ).cnt
    ).toBe(0)

    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM messages WHERE id IN (?, ?)')
          .get(branchMsgId, childMsgId) as { cnt: number }
      ).cnt
    ).toBe(0)

    // Main trunk fork message preserved!
    expect(
      (
        db.prepare('SELECT count(*) AS cnt FROM messages WHERE id = ?').get(f.msg1Id) as {
          cnt: number
        }
      ).cnt
    ).toBe(1)

    // Branch run detached safely with BOTH conversation_id = NULL and branch_id = NULL (never promoted to Main Trunk)
    const runAfter = db
      .prepare('SELECT conversation_id, branch_id FROM agent_runs WHERE id = ?')
      .get(branchRunId) as { conversation_id: string | null; branch_id: string | null }
    expect(runAfter.conversation_id).toBeNull()
    expect(runAfter.branch_id).toBeNull()

    // Tool event remains preserved on the detached run
    expect(
      (
        db
          .prepare('SELECT count(*) AS cnt FROM tool_events WHERE id = ?')
          .get(branchToolEventId) as { cnt: number }
      ).cnt
    ).toBe(1)

    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })
})
