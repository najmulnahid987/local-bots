import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { runMigrations } from '../database/migrations/runner'
import { migrations } from '../database/migrations'
import { KnowledgeBaseRepository } from '../database/repositories/knowledge-base-repository'
import { BotRepository } from '../database/repositories/bot-repository'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { MessageRepository } from '../database/repositories/message-repository'
import { ConversationBranchRepository } from '../database/repositories/conversation-branch-repository'
import {
  ConversationTimelineResolver,
  ConversationTimelineError
} from './conversation-timeline-resolver'

describe('ConversationTimelineResolver (Phase 15.4)', () => {
  let db: Database.Database
  let kbRepo: KnowledgeBaseRepository
  let botRepo: BotRepository
  let convRepo: ConversationRepository
  let msgRepo: MessageRepository
  let branchRepo: ConversationBranchRepository
  let resolver: ConversationTimelineResolver

  let kbId: string
  let botId: string
  let bot2Id: string
  let convId: string
  let conv2Id: string

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    runMigrations(db, migrations)

    kbRepo = new KnowledgeBaseRepository(db)
    botRepo = new BotRepository(db)
    convRepo = new ConversationRepository(db)
    msgRepo = new MessageRepository(db)
    branchRepo = new ConversationBranchRepository(db)
    resolver = new ConversationTimelineResolver(db)

    const kb = kbRepo.create({ name: 'Timeline Test KB' })
    kbId = kb.id
    const bot = botRepo.create({ knowledgeBaseId: kbId, name: 'Timeline Bot', modelId: 'gpt-4o' })
    botId = bot.id
    const bot2 = botRepo.create({ knowledgeBaseId: kbId, name: 'Other Bot', modelId: 'gpt-4o' })
    bot2Id = bot2.id
    convId = convRepo.getOrCreate({
      botId,
      knowledgeBaseId: kbId,
      title: 'Main Conversation'
    }).id
    conv2Id = convRepo.getOrCreate({
      botId: bot2.id,
      knowledgeBaseId: kbId,
      title: 'Other Conversation'
    }).id
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  it('1. resolves Main Trunk respecting conversation_segments order before branch creation', () => {
    const seg0 = randomUUID()
    const seg1 = randomUUID()
    const now = Date.now()

    db.prepare(
      `INSERT INTO conversation_segments (id, conversation_id, original_conversation_id, title, segment_order, created_at, archived_at, message_count)
       VALUES (?, ?, ?, 'Older Segment', 0, ?, NULL, 1)`
    ).run(seg0, convId, convId, now - 10000)

    db.prepare(
      `INSERT INTO conversation_segments (id, conversation_id, original_conversation_id, title, segment_order, created_at, archived_at, message_count)
       VALUES (?, ?, ?, 'Newer Segment', 1, ?, NULL, 1)`
    ).run(seg1, convId, convId, now - 5000)

    // Intentionally give seg0 message a later created_at to prove segment_order wins
    const mSeg0 = randomUUID()
    const mSeg1 = randomUUID()
    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, branch_id, role, content, content_format, metadata_json, token_usage_json, created_at)
       VALUES (?, ?, ?, NULL, 'user', 'From segment 0', 'markdown', '{}', '{}', ?)`
    ).run(mSeg0, convId, seg0, now + 5000)
    db.prepare(
      `INSERT INTO messages (id, conversation_id, segment_id, branch_id, role, content, content_format, metadata_json, token_usage_json, created_at)
       VALUES (?, ?, ?, NULL, 'assistant', 'From segment 1', 'markdown', '{}', '{}', ?)`
    ).run(mSeg1, convId, seg1, now)

    const timeline = resolver.resolveEffectiveTimeline(convId, null)
    expect(timeline.map((m) => m.id)).toEqual([mSeg0, mSeg1])
  })

  it('2. resolves multi-level nested branch timelines without post-fork or sibling leakage', () => {
    // Main: M1 M2 M3 M4 M5
    const m1 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'user',
      content: 'M1'
    })
    const m2 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'assistant',
      content: 'M2'
    })
    const m3 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'assistant',
      content: 'M3'
    })

    // Branch A forked from M3
    const branchA = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: null,
      forkMessageId: m3.id,
      forkMessageCreatedAt: m3.createdAt,
      title: 'Branch A'
    })

    // Main continues with M4, M5 AFTER fork
    const m4 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'user',
      content: 'M4'
    })
    const m5 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'assistant',
      content: 'M5'
    })

    // Branch B sibling forked from M2
    const branchB = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: null,
      forkMessageId: m2.id,
      forkMessageCreatedAt: m2.createdAt,
      title: 'Branch B'
    })
    const b1 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchB.id,
      role: 'user',
      content: 'B1'
    })

    // Branch A adds A1, A2, A3
    const a1 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchA.id,
      role: 'user',
      content: 'A1'
    })
    const a2 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchA.id,
      role: 'assistant',
      content: 'A2'
    })

    // Nested Branch A1 forked at A2
    const branchA1 = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: branchA.id,
      forkMessageId: a2.id,
      forkMessageCreatedAt: a2.createdAt,
      title: 'Branch A1'
    })
    // Branch A continues with A3 AFTER A1 forked
    const a3 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchA.id,
      role: 'user',
      content: 'A3'
    })

    const bA1_1 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchA1.id,
      role: 'user',
      content: 'A1_msg1'
    })
    const bA1_2 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchA1.id,
      role: 'assistant',
      content: 'A1_msg2'
    })

    // Verify Main Trunk
    expect(resolver.resolveEffectiveTimeline(convId, null).map((m) => m.id)).toEqual([
      m1.id,
      m2.id,
      m3.id,
      m4.id,
      m5.id
    ])

    // Verify Branch A (excludes M4, M5, sibling B1, and nested A1_msg*)
    expect(resolver.resolveEffectiveTimeline(convId, branchA.id).map((m) => m.id)).toEqual([
      m1.id,
      m2.id,
      m3.id,
      a1.id,
      a2.id,
      a3.id
    ])

    // Verify Nested Branch A1: M1, M2, M3, A1, A2, A1_msg1, A1_msg2 (excludes M4, M5, A3, B1)
    expect(resolver.resolveEffectiveTimeline(convId, branchA1.id).map((m) => m.id)).toEqual([
      m1.id,
      m2.id,
      m3.id,
      a1.id,
      a2.id,
      bA1_1.id,
      bA1_2.id
    ])

    // Verify Branch B: M1, M2, B1
    expect(resolver.resolveEffectiveTimeline(convId, branchB.id).map((m) => m.id)).toEqual([
      m1.id,
      m2.id,
      b1.id
    ])
  })

  it('3. allows forking from an inherited ancestor message inside an active child branch and rejects sibling/post-fork targets', () => {
    const m1 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'user',
      content: 'M1'
    })
    const m2 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'assistant',
      content: 'M2'
    })

    const branchA = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: null,
      forkMessageId: m2.id,
      forkMessageCreatedAt: m2.createdAt,
      title: 'Branch A'
    })
    const m3PostFork = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'user',
      content: 'M3 post-fork'
    })

    const branchB = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: null,
      forkMessageId: m1.id,
      forkMessageCreatedAt: m1.createdAt,
      title: 'Branch B'
    })
    const siblingMsg = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      branchId: branchB.id,
      role: 'user',
      content: 'Sibling message'
    })

    // Ancestor M1 is visible inside Branch A -> allowed
    const validAncestorFork = resolver.assertValidBranchFork(convId, branchA.id, m1.id)
    expect(validAncestorFork.id).toBe(m1.id)

    // M3 was created on Main AFTER Branch A forked -> NOT in Branch A timeline -> rejected
    expect(() => resolver.assertValidBranchFork(convId, branchA.id, m3PostFork.id)).toThrowError(
      ConversationTimelineError
    )

    // Sibling branch message is NOT visible in Main Trunk or Branch A -> rejected
    expect(() => resolver.assertValidBranchFork(convId, null, siblingMsg.id)).toThrowError(
      ConversationTimelineError
    )
    expect(() => resolver.assertValidBranchFork(convId, branchA.id, siblingMsg.id)).toThrowError(
      ConversationTimelineError
    )

    // System message cannot be a fork point
    const sysMsg = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'system',
      content: 'System note'
    })
    expect(() => resolver.assertValidBranchFork(convId, null, sysMsg.id)).toThrowError(
      ConversationTimelineError
    )

    // Foreign conversation message rejected
    const foreignMsg = msgRepo.create({
      conversationId: conv2Id,
      botId: bot2Id,
      knowledgeBaseId: kbId,
      role: 'user',
      content: 'Foreign'
    })
    expect(() => resolver.assertValidBranchFork(convId, null, foreignMsg.id)).toThrowError(
      ConversationTimelineError
    )
  })

  it('4. throws typed errors for missing branch or corrupted lineage cycle', () => {
    expect(() => resolver.resolveEffectiveTimeline(convId, randomUUID())).toThrowError(
      ConversationTimelineError
    )

    const m1 = msgRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      role: 'user',
      content: 'M1'
    })
    const b1 = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: null,
      forkMessageId: m1.id,
      forkMessageCreatedAt: m1.createdAt,
      title: 'B1'
    })
    const b2 = branchRepo.create({
      conversationId: convId,
      botId,
      knowledgeBaseId: kbId,
      parentBranchId: b1.id,
      forkMessageId: m1.id,
      forkMessageCreatedAt: m1.createdAt,
      title: 'B2'
    })

    // Simulate corrupted cycle directly via SQLite
    db.pragma('foreign_keys = OFF')
    db.prepare('UPDATE conversation_branches SET parent_branch_id = ? WHERE id = ?').run(
      b2.id,
      b1.id
    )
    db.pragma('foreign_keys = ON')

    expect(() => resolver.resolveEffectiveTimeline(convId, b2.id)).toThrowError(
      ConversationTimelineError
    )
  })
})
