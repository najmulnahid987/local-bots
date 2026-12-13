import { createHash, randomUUID } from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import { BotMemoryRepository } from '../database/repositories/bot-memory-repository'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { ConversationBranchRepository } from '../database/repositories/conversation-branch-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import { MessageRepository } from '../database/repositories/message-repository'
import { ProviderConnectionRepository } from '../database/repositories/provider-connection-repository'
import type { CredentialRef } from '../database/repositories/types'
import { ActiveWorkspaceContext } from './active-workspace-context'
import { BotFileAccessService } from './bot-file-access-service'
import { BotManagerService } from './bot-manager'
import { BotMemoryService } from './bot-memory-service'
import { BotRagService } from './bot-rag-service'
import { ConversationService } from './conversation-service'
import {
  BotExecutionContextError,
  BotExecutionContextResolver
} from './bot-execution-context-resolver'

describe('BotExecutionContextResolver (Phase 15.5)', () => {
  let ctx: MigratedTestDatabaseContext
  let convRepo: ConversationRepository
  let branchRepo: ConversationBranchRepository
  let msgRepo: MessageRepository
  let memoryRepo: BotMemoryRepository
  let sourceRepo: KnowledgeSourceRepository
  let fileConnRepo: BotFileConnectionRepository
  let providerConnRepo: ProviderConnectionRepository
  let activeContext: ActiveWorkspaceContext
  let botManager: BotManagerService
  let memoryService: BotMemoryService
  let fileAccessService: BotFileAccessService
  let resolver: BotExecutionContextResolver

  const sessionA = 'session-resolver-a'
  let kbAId: string
  let kbBId: string
  let providerConnId: string

  const seedReadySource = (kbId: string, fileName: string): string => {
    const id = randomUUID()
    sourceRepo.create({
      id,
      knowledge_base_id: kbId,
      file_name: `${id}.md`,
      original_file_name: fileName,
      relative_file_path: `originals/${id}.md`,
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 256,
      content_hash: createHash('sha256').update(fileName).digest('hex'),
      indexing_status: 'completed'
    })
    return id
  }

  beforeEach(() => {
    ctx = createMigratedTestDatabase()
    convRepo = new ConversationRepository(ctx.db)
    branchRepo = new ConversationBranchRepository(ctx.db)
    msgRepo = new MessageRepository(ctx.db)
    memoryRepo = new BotMemoryRepository(ctx.db)
    sourceRepo = new KnowledgeSourceRepository(ctx.db)
    fileConnRepo = new BotFileConnectionRepository(ctx.db)
    providerConnRepo = new ProviderConnectionRepository(ctx.db)
    activeContext = new ActiveWorkspaceContext({ kbRepo: ctx.kbRepo })

    botManager = new BotManagerService({
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      connectionRepo: providerConnRepo,
      botFileConnectionRepo: fileConnRepo,
      conversationRepo: convRepo,
      db: ctx.db,
      activeContext
    })

    memoryService = new BotMemoryService({
      db: ctx.db,
      botRepo: ctx.botRepo,
      botMemoryRepo: memoryRepo
    })

    fileAccessService = new BotFileAccessService({
      db: ctx.db,
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      sourceRepo,
      connectionRepo: fileConnRepo,
      activeContext
    })

    resolver = new BotExecutionContextResolver({
      db: ctx.db,
      activeWorkspaceContext: activeContext,
      kbRepo: ctx.kbRepo,
      botRepo: ctx.botRepo,
      conversationRepo: convRepo,
      branchRepo,
      messageRepo: msgRepo,
      botMemoryService: memoryService,
      fileAccessService
    })

    kbAId = ctx.kbRepo.create({ name: 'Resolver KB A' }).id
    kbBId = ctx.kbRepo.create({ name: 'Resolver KB B' }).id
    activeContext.activateWorkspace(sessionA, kbAId)

    providerConnId = providerConnRepo.create({
      providerId: 'openai',
      authMode: 'api_key',
      label: 'OpenAI Key',
      credentialRef: `cred_${randomUUID()}` as CredentialRef
    }).id
  })

  afterEach(() => {
    ctx.cleanup()
  })

  it('Layer 1: rejects missing active workspace, cross-KB Bot, cross-Bot conversation, and unknown branch', () => {
    const botA = ctx.botRepo.create({
      knowledgeBaseId: kbAId,
      name: 'Bot A',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId
    })
    const convA = convRepo.getOrCreate({ botId: botA.id, knowledgeBaseId: kbAId })

    const botB = ctx.botRepo.create({
      knowledgeBaseId: kbBId,
      name: 'Bot B',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId
    })
    const convB = convRepo.getOrCreate({ botId: botB.id, knowledgeBaseId: kbBId })

    expect(() =>
      resolver.resolve({
        sessionId: 'unknown-session',
        requireActiveWorkspace: true,
        botId: botA.id,
        conversationId: convA.id
      })
    ).toThrowError(BotExecutionContextError)

    try {
      resolver.resolve({
        sessionId: sessionA,
        requireActiveWorkspace: true,
        botId: botB.id,
        conversationId: convB.id
      })
    } catch (err) {
      expect(err).toBeInstanceOf(BotExecutionContextError)
      expect((err as BotExecutionContextError).code).toBe('BOT_KB_MISMATCH')
    }

    const otherBotA = ctx.botRepo.create({
      knowledgeBaseId: kbAId,
      name: 'Other Bot A',
      modelId: 'gpt-4o'
    })
    try {
      resolver.resolve({
        sessionId: sessionA,
        requireActiveWorkspace: true,
        botId: otherBotA.id,
        conversationId: convA.id
      })
    } catch (err) {
      expect((err as BotExecutionContextError).code).toBe('CONVERSATION_MISMATCH')
    }

    try {
      resolver.resolve({
        sessionId: sessionA,
        requireActiveWorkspace: true,
        botId: botA.id,
        conversationId: convA.id,
        branchId: randomUUID()
      })
    } catch (err) {
      expect((err as BotExecutionContextError).code).toBe('BRANCH_NOT_FOUND')
    }
  })

  it('Layers 2-7: resolves child snapshot config without live parent inheritance, isolated memories, selected/prioritized files, branch history, and tool permissions', () => {
    const doc1 = seedReadySource(kbAId, 'DocOne.md')
    const doc2 = seedReadySource(kbAId, 'DocTwo.md')

    const parent = botManager.createBot(sessionA, {
      name: 'Parent Architect',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      systemPrompt: 'Parent initial instructions',
      responsePolicy: 'strict_kb_only',
      fileAccessMode: 'selected_documents',
      enabledTools: ['search_knowledge_base']
    })

    fileAccessService.connectFile(sessionA, {
      botId: parent.id,
      sourceId: doc1,
      connectionRole: 'prioritized'
    })

    memoryRepo.create({
      botId: parent.id,
      knowledgeBaseId: kbAId,
      memoryType: 'pinned_instruction',
      content: 'Parent private secret instruction'
    })

    const childDto = botManager.branchBot(sessionA, {
      parentBotId: parent.id,
      name: 'Child Explorer'
    })
    const childConv = convRepo.getOrCreate({ botId: childDto.id, knowledgeBaseId: kbAId })

    // Mutate parent after branching + add doc2 to parent
    botManager.updateBot(sessionA, parent.id, {
      systemPrompt: 'MUTATED PARENT PROMPT',
      responsePolicy: 'general_ai_chat',
      enabledTools: ['search_knowledge_base', 'list_knowledge_sources']
    })
    fileAccessService.connectFile(sessionA, {
      botId: parent.id,
      sourceId: doc2,
      connectionRole: 'standard'
    })

    // Add child-specific memory & branched messages
    memoryRepo.create({
      botId: childDto.id,
      knowledgeBaseId: kbAId,
      memoryType: 'user_note',
      content: 'Child private note'
    })

    const m1 = msgRepo.create({
      conversationId: childConv.id,
      botId: childDto.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Main M1'
    })
    msgRepo.create({
      conversationId: childConv.id,
      botId: childDto.id,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'Main M2 (post-fork)'
    })
    const branch = branchRepo.create({
      conversationId: childConv.id,
      botId: childDto.id,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: m1.id,
      forkMessageCreatedAt: m1.createdAt,
      title: 'Alt Branch'
    })
    const b1 = msgRepo.create({
      conversationId: childConv.id,
      botId: childDto.id,
      knowledgeBaseId: kbAId,
      branchId: branch.id,
      role: 'assistant',
      content: 'Branch response B1'
    })

    const resolved = resolver.resolve({
      sessionId: sessionA,
      requireActiveWorkspace: true,
      botId: childDto.id,
      conversationId: childConv.id,
      branchId: branch.id
    })

    // Layer 2: snapshot kept initial values, NOT parent mutations
    expect(resolved.lineage.parentBotId).toBe(parent.id)
    expect(resolved.lineage.parentBotNameSnapshot).toBe('Parent Architect')
    expect(resolved.systemPrompt).toBe('Parent initial instructions')
    expect(resolved.responsePolicy).toBe('strict_kb_only')
    expect(resolved.fileAccessMode).toBe('selected_documents')
    expect(resolved.enabledCanonicalTools).toEqual(['search_knowledge_base'])
    // Credential safety: no raw secret exposed
    expect(JSON.stringify(resolved)).not.toContain('cred_')

    // Layer 3: isolated memory only (no parent memory leaked)
    expect(resolved.memoryContext?.items.map((m) => m.content)).toEqual(['Child private note'])

    // Layer 4: selected_documents with doc1 prioritized and doc2 excluded
    expect(resolved.fileAccess?.allowedSourceIds).toEqual([doc1])
    expect(Array.from(resolved.fileAccess?.prioritizedSourceIds ?? [])).toEqual([doc1])

    // Layer 5: branch history excludes Main M2 (post-fork)
    expect(resolved.history.map((m) => m.id)).toEqual([m1.id, b1.id])

    // Delete parent Bot -> child keeps working with parentBotId = null & preserved snapshot
    const deleted = botManager.deleteBot(sessionA, parent.id)
    expect(deleted.success).toBe(true)

    const afterParentDeleted = resolver.resolve({
      sessionId: sessionA,
      requireActiveWorkspace: true,
      botId: childDto.id,
      conversationId: childConv.id,
      branchId: branch.id
    })
    expect(afterParentDeleted.lineage.parentBotId).toBeNull()
    expect(afterParentDeleted.lineage.parentBotNameSnapshot).toBe('Parent Architect')
    expect(afterParentDeleted.lineage.branchedAt).toBe(childDto.branchedAt)
  })

  it('ConversationService.prepareTurn uses BotExecutionContextResolver consistently including branch history, memory, and excluded trailing retry message', () => {
    const bot = botManager.createBot(sessionA, {
      name: 'Turn Resolver Bot',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      systemPrompt: 'Custom prompt',
      responsePolicy: 'general_ai_chat',
      fileAccessMode: 'selected_documents'
    })
    const conv = convRepo.getOrCreate({ botId: bot.id, knowledgeBaseId: kbAId })

    memoryRepo.create({
      botId: bot.id,
      knowledgeBaseId: kbAId,
      memoryType: 'pinned_instruction',
      content: 'Always verify units'
    })

    const m1 = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Branch base prompt'
    })
    const branch = branchRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      parentBranchId: null,
      forkMessageId: m1.id,
      forkMessageCreatedAt: m1.createdAt,
      title: 'Branch One'
    })
    const retryUserMsg = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      branchId: branch.id,
      role: 'user',
      content: 'Retry me'
    })

    const ragService = new BotRagService({
      db: ctx.db,
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })
    const convService = new ConversationService({
      db: ctx.db,
      activeWorkspaceContext: activeContext,
      botRepo: ctx.botRepo,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      providerConnectionRepo: providerConnRepo,
      botRagService: ragService,
      botMemoryService: memoryService
    })

    const prepared = convService.prepareTurn(sessionA, {
      botId: bot.id,
      conversationId: conv.id,
      branchId: branch.id,
      question: 'Retry me',
      excludeTrailingMessageId: retryUserMsg.id
    })

    expect(prepared.branchId).toBe(branch.id)
    expect(prepared.memoryContext?.formattedText).toContain('Always verify units')
    expect(prepared.messages.map((m) => m.content).join('\n')).toContain('Always verify units')
    // retryUserMsg excluded, leaving M1 only in prior history
    expect(prepared.includedMessageCount).toBe(1)
  })
})
