import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { runMigrations } from '../migrations/runner'
import { migrations } from '../migrations'
import { KnowledgeBaseRepository } from './knowledge-base-repository'
import { BotRepository } from './bot-repository'
import { ConversationRepository } from './conversation-repository'
import { MessageRepository } from './message-repository'
import { AgentRunRepository } from './agent-run-repository'
import { ToolEventRepository } from './tool-event-repository'
import { ConversationBranchRepository } from './conversation-branch-repository'
import { ValidationError, RepositoryError } from './types'

describe('ConversationBranchRepository (Phase 15.4)', () => {
  let db: Database.Database
  let kbRepo: KnowledgeBaseRepository
  let botRepo: BotRepository
  let convRepo: ConversationRepository
  let msgRepo: MessageRepository
  let agentRunRepo: AgentRunRepository
  let toolEventRepo: ToolEventRepository
  let branchRepo: ConversationBranchRepository

  let kbAId: string
  let kbBId: string
  let botAId: string
  let botA2Id: string
  let botBId: string
  let convAId: string
  let convBId: string
  let msgM1Id: string
  let msgM1CreatedAt: number
  let msgM2Id: string
  let msgM2CreatedAt: number

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    runMigrations(db, migrations)

    kbRepo = new KnowledgeBaseRepository(db)
    botRepo = new BotRepository(db)
    convRepo = new ConversationRepository(db)
    msgRepo = new MessageRepository(db)
    agentRunRepo = new AgentRunRepository(db)
    toolEventRepo = new ToolEventRepository(db)
    branchRepo = new ConversationBranchRepository(db)

    const kbA = kbRepo.create({ name: 'Workspace A' })
    const kbB = kbRepo.create({ name: 'Workspace B' })
    kbAId = kbA.id
    kbBId = kbB.id

    const botA = botRepo.create({ knowledgeBaseId: kbAId, name: 'Bot Alpha', modelId: 'gpt-4o' })
    const botA2 = botRepo.create({ knowledgeBaseId: kbAId, name: 'Bot Alpha 2', modelId: 'gpt-4o' })
    const botB = botRepo.create({ knowledgeBaseId: kbBId, name: 'Bot Beta', modelId: 'gpt-4o' })
    botAId = botA.id
    botA2Id = botA2.id
    botBId = botB.id

    const convA = convRepo.getOrCreate({
      botId: botAId,
      knowledgeBaseId: kbAId,
      title: 'Bot Alpha Conversation'
    })
    const convB = convRepo.getOrCreate({
      botId: botBId,
      knowledgeBaseId: kbBId,
      title: 'Bot Beta Conversation'
    })
    convAId = convA.id
    convBId = convB.id

    const m1 = msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Initial question'
    })
    const m2 = msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'Initial answer'
    })
    msgM1Id = m1.id
    msgM1CreatedAt = m1.createdAt
    msgM2Id = m2.id
    msgM2CreatedAt = m2.createdAt
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  it('1. creates root and nested branches without duplicating messages or conversations', () => {
    const branchA = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: msgM2Id,
      forkMessageCreatedAt: msgM2CreatedAt,
      title: 'Local Architecture'
    })

    expect(branchA.parentBranchId).toBeNull()
    expect(branchA.forkMessageId).toBe(msgM2Id)
    expect(branchA.title).toBe('Local Architecture')
    expect(branchA.messageCount).toBe(0)

    const branchMsg1 = msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      branchId: branchA.id,
      role: 'user',
      content: 'Try SQLite inside branch A'
    })

    const nestedA1 = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: branchA.id,
      forkMessageId: branchMsg1.id,
      forkMessageCreatedAt: branchMsg1.createdAt,
      title: 'FTS5 Sub-branch'
    })

    expect(nestedA1.parentBranchId).toBe(branchA.id)

    const branches = branchRepo.listByConversation(convAId, botAId, kbAId)
    expect(branches).toHaveLength(2)
    expect(branches.find((b) => b.id === branchA.id)?.messageCount).toBe(1)
    expect(branches.find((b) => b.id === nestedA1.id)?.messageCount).toBe(0)

    // Still exactly 1 canonical conversation for Bot Alpha
    const convCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM conversations WHERE bot_id = ?').get(botAId) as {
        cnt: number
      }
    ).cnt
    expect(convCount).toBe(1)
  })

  it('2. renames a branch without altering its lineage, fork target, or messages', () => {
    const branch = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: msgM1Id,
      forkMessageCreatedAt: msgM1CreatedAt,
      title: 'Original Branch'
    })
    msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      branchId: branch.id,
      role: 'user',
      content: 'Branch prompt'
    })

    const renamed = branchRepo.rename(branch.id, convAId, '  Renamed Exploration  ')
    expect(renamed).not.toBeNull()
    expect(renamed!.id).toBe(branch.id)
    expect(renamed!.title).toBe('Renamed Exploration')
    expect(renamed!.forkMessageId).toBe(msgM1Id)
    expect(renamed!.parentBranchId).toBeNull()
    expect(renamed!.messageCount).toBe(1)

    expect(() => branchRepo.rename(branch.id, convAId, '   ')).toThrowError(ValidationError)
    expect(branchRepo.rename(randomUUID(), convAId, 'Valid')).toBeNull()
  })

  it('3. enforces same-conversation and same-KB containment on creation', () => {
    const msgOtherConv = msgRepo.create({
      conversationId: convBId,
      botId: botBId,
      knowledgeBaseId: kbBId,
      role: 'user',
      content: 'KB B message'
    })

    // Wrong Bot for conversation A
    expect(() =>
      branchRepo.create({
        conversationId: convAId,
        botId: botA2Id,
        knowledgeBaseId: kbAId,
        parentBranchId: null,
        forkMessageId: msgM1Id,
        forkMessageCreatedAt: msgM1CreatedAt,
        title: 'Mismatch Bot'
      })
    ).toThrowError(ValidationError)

    // Cross-KB / cross-conversation fork message rejected
    expect(() =>
      branchRepo.create({
        conversationId: convAId,
        botId: botAId,
        knowledgeBaseId: kbAId,
        parentBranchId: null,
        forkMessageId: msgOtherConv.id,
        forkMessageCreatedAt: msgOtherConv.createdAt,
        title: 'Cross Conv Fork'
      })
    ).toThrowError(ValidationError)

    // Parent branch from different conversation rejected
    const foreignBranch = branchRepo.create({
      conversationId: convBId,
      botId: botBId,
      knowledgeBaseId: kbBId,
      parentBranchId: null,
      forkMessageId: msgOtherConv.id,
      forkMessageCreatedAt: msgOtherConv.createdAt,
      title: 'KB B Branch'
    })
    expect(() =>
      branchRepo.create({
        conversationId: convAId,
        botId: botAId,
        knowledgeBaseId: kbAId,
        parentBranchId: foreignBranch.id,
        forkMessageId: msgM1Id,
        forkMessageCreatedAt: msgM1CreatedAt,
        title: 'Cross Conv Parent'
      })
    ).toThrowError(ValidationError)
  })

  it('4. preview and deleteSubtree cascade to descendants while detaching Agent Runs cleanly and preserving Main & siblings', () => {
    const branchA = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: msgM2Id,
      forkMessageCreatedAt: msgM2CreatedAt,
      title: 'Branch A'
    })
    const siblingB = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: msgM2Id,
      forkMessageCreatedAt: msgM2CreatedAt,
      title: 'Sibling Branch B'
    })

    const msgA1 = msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      branchId: branchA.id,
      role: 'user',
      content: 'Branch A prompt'
    })
    const childA1 = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: branchA.id,
      forkMessageId: msgA1.id,
      forkMessageCreatedAt: msgA1.createdAt,
      title: 'Nested A1'
    })
    const msgA1Child = msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      branchId: childA1.id,
      role: 'assistant',
      content: 'Nested A1 answer'
    })
    const siblingMsg = msgRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      branchId: siblingB.id,
      role: 'user',
      content: 'Sibling prompt stays intact'
    })

    // Historical Agent Run + Tool Event on childA1 and Main Trunk
    const branchRun = agentRunRepo.create({
      botId: botAId,
      conversationId: convAId,
      branchId: childA1.id,
      selectedModel: 'gpt-4o'
    })
    agentRunRepo.updateStatus(branchRun.id, 'running')
    toolEventRepo.create({
      agentRunId: branchRun.id,
      sequenceNumber: 1,
      toolName: 'search_knowledge_base',
      argumentsSummary: '{"query":"sqlite"}'
    })
    agentRunRepo.updateStatus(branchRun.id, 'completed')
    const mainRun = agentRunRepo.create({
      botId: botAId,
      conversationId: convAId,
      branchId: null,
      selectedModel: 'gpt-4o'
    })
    agentRunRepo.updateStatus(mainRun.id, 'running')
    agentRunRepo.updateStatus(mainRun.id, 'completed')

    const preview = branchRepo.getDeletionPreviewStats(branchA.id, convAId)
    expect(preview).not.toBeNull()
    expect(preview!.totalBranchCount).toBe(2)
    expect(preview!.descendantBranchCount).toBe(1)
    expect(preview!.branchMessageCount).toBe(2)
    expect(preview!.agentRunCount).toBe(1)
    expect(preview!.toolEventCount).toBe(1)
    expect(preview!.activeAgentRunCount).toBe(0)

    const deleted = branchRepo.deleteSubtree(branchA.id, convAId)
    expect(deleted).not.toBeNull()
    expect(deleted!.deletedBranchIds).toEqual(expect.arrayContaining([branchA.id, childA1.id]))
    expect(deleted!.deletedMessagesCount).toBe(2)
    expect(deleted!.detachedAgentRunsCount).toBe(1)

    // Main Trunk messages, sibling branch + message, and mainRun remain intact
    const remainingMain = msgRepo.listByConversation(convAId, botAId, kbAId, { branchId: null })
    expect(remainingMain.map((m) => m.id)).toEqual([msgM1Id, msgM2Id])
    expect(branchRepo.getById(siblingB.id, convAId)).not.toBeNull()
    expect(msgRepo.getById(siblingMsg.id, convAId, botAId, kbAId)?.id).toBe(siblingMsg.id)
    expect(msgRepo.getById(msgA1.id, convAId, botAId, kbAId)).toBeNull()
    expect(msgRepo.getById(msgA1Child.id, convAId, botAId, kbAId)).toBeNull()

    // Detached branch run has BOTH conversation_id = NULL and branch_id = NULL (never promoted to Main Trunk)
    const detachedRow = db
      .prepare('SELECT conversation_id, branch_id FROM agent_runs WHERE id = ?')
      .get(branchRun.id) as { conversation_id: string | null; branch_id: string | null }
    expect(detachedRow.conversation_id).toBeNull()
    expect(detachedRow.branch_id).toBeNull()

    // Tool event remains preserved for audit log
    expect(toolEventRepo.listByAgentRun(branchRun.id)).toHaveLength(1)

    // Main run remains attached to canonical conversation
    expect(agentRunRepo.listByConversation(convAId, { branchId: null }).map((r) => r.id)).toEqual([
      mainRun.id
    ])
  })

  it('5. blocks subtree deletion if an active Agent Run exists inside the subtree', () => {
    const branch = branchRepo.create({
      conversationId: convAId,
      botId: botAId,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: msgM2Id,
      forkMessageCreatedAt: msgM2CreatedAt,
      title: 'Busy Branch'
    })
    const activeRun = agentRunRepo.create({
      botId: botAId,
      conversationId: convAId,
      branchId: branch.id,
      selectedModel: 'gpt-4o'
    })
    agentRunRepo.updateStatus(activeRun.id, 'running')

    const preview = branchRepo.getDeletionPreviewStats(branch.id, convAId)
    expect(preview!.activeAgentRunCount).toBe(1)
    expect(() => branchRepo.deleteSubtree(branch.id, convAId)).toThrowError(RepositoryError)
  })
})
