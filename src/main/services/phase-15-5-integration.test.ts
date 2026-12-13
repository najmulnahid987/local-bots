import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import unzipper from 'unzipper'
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
import { AgentRunRepository } from '../database/repositories/agent-run-repository'
import { ToolEventRepository } from '../database/repositories/tool-event-repository'
import type { CredentialRef } from '../database/repositories/types'
import type {
  AgentModelStepExecutor,
  AgentModelStepRequest,
  AgentModelStepResult
} from '../agents/agent-model-step-executor'
import type { CredentialVault } from '../security/credential-vault'
import { DocumentStorageManager } from '../documents/document-storage-manager'
import { ToolRegistry } from '../tools/tool-registry'
import { SearchKnowledgeBaseTool } from '../tools/knowledge-base/search-knowledge-base-tool'
import { ReadKnowledgeSourceTool } from '../tools/knowledge-base/read-knowledge-source-tool'
import { ListKnowledgeSourcesTool } from '../tools/knowledge-base/list-knowledge-sources-tool'
import { ActiveWorkspaceContext } from './active-workspace-context'
import { ApprovalController } from './approval-controller'
import { WorkspaceFolderService } from './workspace-folder-service'
import { BotFileAccessService } from './bot-file-access-service'
import { BotManagerService } from './bot-manager'
import { BotMemoryService } from './bot-memory-service'
import { BotRagService } from './bot-rag-service'
import { BoundedAgentRuntime } from './bounded-agent-runtime'
import { AgentTaskService } from './agent-task-service'
import { ConversationManagerService } from './conversation-manager'
import { ConversationService } from './conversation-service'
import { ConversationTimelineResolver } from './conversation-timeline-resolver'
import { BotExecutionContextResolver } from './bot-execution-context-resolver'
import { BackupExportManager } from './backup-export-manager'
import { BackupImportManager } from './backup-import-manager'

class InMemoryVault {
  private readonly map = new Map<string, string>()

  public put(ref: string, secret: string): void {
    this.map.set(ref, secret)
  }

  public async store(secret: string): Promise<CredentialRef> {
    const ref = `cred_${randomUUID()}` as CredentialRef
    this.map.set(ref, secret)
    return ref
  }

  public async retrieve(ref: string): Promise<string> {
    const secret = this.map.get(ref)
    if (!secret) throw new Error(`Missing credential ${ref}`)
    return secret
  }

  public async delete(ref: string): Promise<void> {
    this.map.delete(ref)
  }

  public async listStoredCredentialRefs(): Promise<CredentialRef[]> {
    return Array.from(this.map.keys()) as CredentialRef[]
  }

  public async cleanStaleTempFiles(): Promise<number> {
    return 0
  }
}

class QueuedAgentStepExecutor implements AgentModelStepExecutor {
  public readonly requests: AgentModelStepRequest[] = []
  private readonly steps: AgentModelStepResult[] = []

  public enqueue(step: AgentModelStepResult): void {
    this.steps.push(step)
  }

  public async executeStep(request: AgentModelStepRequest): Promise<AgentModelStepResult> {
    this.requests.push(request)
    return (
      this.steps.shift() ?? {
        type: 'final',
        content: 'Default final answer.'
      }
    )
  }
}

describe('Phase 15.5: Context Resolution, Backup 1.3.0 & Cross-Feature Integration', () => {
  let ctx: MigratedTestDatabaseContext
  let tmpDir: string
  let storageManager: DocumentStorageManager
  let convRepo: ConversationRepository
  let branchRepo: ConversationBranchRepository
  let msgRepo: MessageRepository
  let memoryRepo: BotMemoryRepository
  let sourceRepo: KnowledgeSourceRepository
  let fileConnRepo: BotFileConnectionRepository
  let providerConnRepo: ProviderConnectionRepository
  let agentRunRepo: AgentRunRepository
  let toolEventRepo: ToolEventRepository
  let vault: InMemoryVault
  let activeContext: ActiveWorkspaceContext
  let botManager: BotManagerService
  let memoryService: BotMemoryService
  let fileAccessService: BotFileAccessService
  let ragService: BotRagService
  let convManager: ConversationManagerService
  let convService: ConversationService
  let toolRegistry: ToolRegistry
  let stepExecutor: QueuedAgentStepExecutor
  let agentTaskService: AgentTaskService
  let contextResolver: BotExecutionContextResolver

  const sessionA = 'session-phase-15-5'
  let kbAId: string
  let providerConnId: string

  const ingestTextSource = (
    kbId: string,
    fileName: string,
    content: string,
    chunks: readonly string[]
  ): { readonly sourceId: string; readonly chunkIds: readonly string[] } => {
    const sourceId = randomUUID()
    const originalPath = storageManager.resolveOriginalPath(kbId, sourceId, 'txt')
    fs.mkdirSync(path.dirname(originalPath), { recursive: true })
    fs.writeFileSync(originalPath, content, 'utf8')

    sourceRepo.create({
      id: sourceId,
      knowledge_base_id: kbId,
      file_name: `${sourceId}.txt`,
      original_file_name: fileName,
      relative_file_path: `originals/${sourceId}.txt`,
      file_type: 'txt',
      mime_type: 'text/plain',
      file_size: Buffer.byteLength(content),
      content_hash: createHash('sha256').update(content).digest('hex'),
      indexing_status: 'completed'
    })

    const chunkIds: string[] = []
    sourceRepo.insertChunks(
      chunks.map((c, idx) => {
        const chunkId = randomUUID()
        chunkIds.push(chunkId)
        return {
          id: chunkId,
          knowledge_base_id: kbId,
          source_id: sourceId,
          chunk_index: idx,
          content: c,
          page_number: null,
          token_count: Math.ceil(c.length / 4),
          metadata_json: '{}'
        }
      })
    )

    return { sourceId, chunkIds }
  }

  beforeEach(async () => {
    ctx = createMigratedTestDatabase()
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'phase15-5-int-'))
    storageManager = new DocumentStorageManager({ userDataPath: tmpDir })

    convRepo = new ConversationRepository(ctx.db)
    branchRepo = new ConversationBranchRepository(ctx.db)
    msgRepo = new MessageRepository(ctx.db)
    memoryRepo = new BotMemoryRepository(ctx.db)
    sourceRepo = new KnowledgeSourceRepository(ctx.db)
    fileConnRepo = new BotFileConnectionRepository(ctx.db)
    providerConnRepo = new ProviderConnectionRepository(ctx.db)
    agentRunRepo = new AgentRunRepository(ctx.db)
    toolEventRepo = new ToolEventRepository(ctx.db)
    vault = new InMemoryVault()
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
    ragService = new BotRagService({
      db: ctx.db,
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })
    convManager = new ConversationManagerService({
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      botRepo: ctx.botRepo,
      sourceRepo,
      fileAccessService,
      activeContext,
      db: ctx.db
    })
    convService = new ConversationService({
      db: ctx.db,
      activeWorkspaceContext: activeContext,
      botRepo: ctx.botRepo,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      providerConnectionRepo: providerConnRepo,
      botRagService: ragService,
      botMemoryService: memoryService
    })

    toolRegistry = new ToolRegistry({
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo
    })
    toolRegistry.register(new SearchKnowledgeBaseTool(ragService))
    toolRegistry.register(new ReadKnowledgeSourceTool(sourceRepo, fileAccessService))
    toolRegistry.register(new ListKnowledgeSourcesTool(sourceRepo, fileAccessService))

    stepExecutor = new QueuedAgentStepExecutor()
    const approvalController = new ApprovalController()
    const workspaceFolderService = new WorkspaceFolderService()
    const runtime = new BoundedAgentRuntime({
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      agentRunRepository: agentRunRepo,
      toolEventRepository: toolEventRepo,
      toolRegistry,
      stepExecutor,
      approvalController,
      workspaceFolderService,
      conversationRepository: convRepo
    })

    agentTaskService = new AgentTaskService({
      botRepository: ctx.botRepo,
      conversationRepository: convRepo,
      conversationBranchRepository: branchRepo,
      messageRepository: msgRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      providerConnectionRepository: providerConnRepo,
      credentialVault: vault as unknown as CredentialVault,
      boundedAgentRuntime: runtime,
      toolRegistry,
      approvalController,
      workspaceFolderService,
      activeWorkspaceContext: activeContext,
      botMemoryService: memoryService,
      fileAccessService
    })

    contextResolver = new BotExecutionContextResolver({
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

    kbAId = ctx.kbRepo.create({ name: 'Integration KB Alpha' }).id
    activeContext.activateWorkspace(sessionA, kbAId)

    const credRef = `cred_${randomUUID()}` as CredentialRef
    vault.put(credRef, 'sk-test-fake-openai-key')
    providerConnId = providerConnRepo.create({
      providerId: 'openai',
      authMode: 'api_key',
      label: 'Test OpenAI',
      credentialRef: credRef
    }).id
  })

  afterEach(async () => {
    ctx.cleanup()
    await fs.promises.rm(tmpDir, { recursive: true, force: true })
  })

  it('Scenario A: parent-child configuration & memory independence, copyFileConnections behavior, and safe parent deletion', async () => {
    const doc = ingestTextSource(kbAId, 'alpha.txt', 'Alpha spec timeout is 45 seconds.', [
      'Alpha spec timeout is 45 seconds.'
    ])

    const parent = botManager.createBot(sessionA, {
      name: 'Parent Security Bot',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      systemPrompt: 'Parent baseline prompt.',
      responsePolicy: 'strict_kb_only',
      fileAccessMode: 'selected_documents',
      enabledTools: ['search_knowledge_base', 'read_knowledge_source']
    })
    fileAccessService.connectFile(sessionA, {
      botId: parent.id,
      sourceId: doc.sourceId,
      connectionRole: 'prioritized'
    })
    memoryRepo.create({
      botId: parent.id,
      knowledgeBaseId: kbAId,
      memoryType: 'pinned_instruction',
      content: 'Parent only pinned memory'
    })

    const childWithConns = botManager.branchBot(sessionA, {
      parentBotId: parent.id,
      name: 'Child With Connections',
      copyFileConnections: true
    })
    const childWithoutConns = botManager.branchBot(sessionA, {
      parentBotId: parent.id,
      name: 'Child Without Connections',
      copyFileConnections: false
    })

    // Parent mutations & file disconnect after branching must not mutate children
    botManager.updateBot(sessionA, parent.id, {
      systemPrompt: 'Parent mutated prompt',
      responsePolicy: 'general_ai_chat'
    })
    fileAccessService.disconnectFile(sessionA, {
      botId: parent.id,
      sourceId: doc.sourceId
    })

    const childConv1 = convRepo.getOrCreate({ botId: childWithConns.id, knowledgeBaseId: kbAId })
    const childTurn1 = convService.prepareTurn(sessionA, {
      botId: childWithConns.id,
      conversationId: childConv1.id,
      question: 'What is the alpha spec timeout?'
    })
    expect(childTurn1.systemInstruction).toContain('Parent baseline prompt.')
    expect(childTurn1.systemInstruction).not.toContain('Parent mutated prompt')
    expect(childTurn1.systemInstruction).not.toContain('Parent only pinned memory')
    expect((childTurn1.retrievedChunks ?? []).length).toBe(1)

    const childConv2 = convRepo.getOrCreate({
      botId: childWithoutConns.id,
      knowledgeBaseId: kbAId
    })
    const childTurn2 = convService.prepareTurn(sessionA, {
      botId: childWithoutConns.id,
      conversationId: childConv2.id,
      question: 'What is the alpha spec timeout?'
    })
    expect(childTurn2.retrievalStatus).toBe('NO_RESULTS')
    expect(childTurn2.retrievalAssessment?.outcome).toBe('no_usable_kb')
    expect(childTurn2.retrievedChunks).toHaveLength(0)

    // Delete parent -> child retains snapshot & executes normally
    botManager.deleteBot(sessionA, parent.id)
    const afterDeleteTurn = convService.prepareTurn(sessionA, {
      botId: childWithConns.id,
      conversationId: childConv1.id,
      question: 'What is the alpha spec timeout?'
    })
    expect((afterDeleteTurn.retrievedChunks ?? []).length).toBe(1)

    const childAgentExec = new QueuedAgentStepExecutor()
    childAgentExec.enqueue({
      type: 'tool_call',
      toolCallId: 'tc-a1',
      toolName: 'search_knowledge_base',
      rawArguments: { query: 'alpha spec timeout' }
    })
    childAgentExec.enqueue({
      type: 'final',
      content: 'Alpha spec timeout is 45 seconds [1].'
    })
    const childRuntime = new BoundedAgentRuntime({
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      agentRunRepository: agentRunRepo,
      toolEventRepository: toolEventRepo,
      toolRegistry,
      stepExecutor: childAgentExec,
      approvalController: new ApprovalController(),
      workspaceFolderService: new WorkspaceFolderService(),
      conversationRepository: convRepo
    })
    const localTaskSvc = new AgentTaskService({
      botRepository: ctx.botRepo,
      conversationRepository: convRepo,
      conversationBranchRepository: branchRepo,
      messageRepository: msgRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      providerConnectionRepository: providerConnRepo,
      credentialVault: vault as unknown as CredentialVault,
      boundedAgentRuntime: childRuntime,
      toolRegistry,
      approvalController: new ApprovalController(),
      workspaceFolderService: new WorkspaceFolderService(),
      activeWorkspaceContext: activeContext,
      botMemoryService: memoryService,
      fileAccessService
    })
    const agentOutcome = await localTaskSvc.dispatchTask(sessionA, {
      botId: childWithConns.id,
      conversationId: childConv1.id,
      taskContent: 'Check timeout'
    })
    expect(agentOutcome.success).toBe(true)
    expect(agentOutcome.citations).toHaveLength(1)
  })

  it('Scenario B: multi-bot document authorization, prioritization without chunk duplication, tool enforcement, and citation access guard', async () => {
    const docShared = ingestTextSource(
      kbAId,
      'shared-policy.txt',
      'Shared retention policy states backups last 90 days.',
      ['Shared retention policy states backups last 90 days.']
    )
    const docUnconnected = ingestTextSource(
      kbAId,
      'other-policy.txt',
      'Other retention policy mentions backups last 30 days.',
      ['Other retention policy mentions backups last 30 days.']
    )

    const botAllPrioritized = botManager.createBot(sessionA, {
      name: 'AllDocs Bot',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      fileAccessMode: 'all_kb_documents',
      enabledTools: ['search_knowledge_base', 'read_knowledge_source', 'list_knowledge_sources']
    })
    fileAccessService.connectFile(sessionA, {
      botId: botAllPrioritized.id,
      sourceId: docShared.sourceId,
      connectionRole: 'prioritized'
    })

    const botSelectedStandard = botManager.createBot(sessionA, {
      name: 'SelectedDocs Bot',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      fileAccessMode: 'selected_documents',
      enabledTools: ['search_knowledge_base', 'read_knowledge_source', 'list_knowledge_sources']
    })
    fileAccessService.connectFile(sessionA, {
      botId: botSelectedStandard.id,
      sourceId: docShared.sourceId,
      connectionRole: 'standard'
    })

    const botSelectedZero = botManager.createBot(sessionA, {
      name: 'ZeroDocs Bot',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      fileAccessMode: 'selected_documents',
      enabledTools: ['search_knowledge_base', 'read_knowledge_source', 'list_knowledge_sources']
    })

    // Underlying source & chunk counts remain 1 per ingested document (zero duplication)
    expect(sourceRepo.listByKnowledgeBase(kbAId)).toHaveLength(2)

    // Prioritized Bot ranks docShared ahead of docUnconnected while accessing both
    const allRag = ragService.retrieve({
      botId: botAllPrioritized.id,
      query: 'retention policy backups'
    })
    expect(allRag.chunks[0].sourceId).toBe(docShared.sourceId)
    expect(allRag.availableDocuments?.map((d) => d.fileName)).toContain('other-policy.txt')

    // Selected Bot sees ONLY docShared across RAG and all KB tools
    const selRag = ragService.retrieve({
      botId: botSelectedStandard.id,
      query: 'retention policy backups'
    })
    expect(selRag.chunks.every((c) => c.sourceId === docShared.sourceId)).toBe(true)
    expect(selRag.availableDocuments?.map((d) => d.fileName)).toEqual(['shared-policy.txt'])

    const listToolRes = await toolRegistry.execute({
      botId: botSelectedStandard.id,
      agentRunId: randomUUID(),
      toolName: 'list_knowledge_sources',
      rawArguments: {}
    })
    expect(listToolRes.toolName).toBe('list_knowledge_sources')
    expect(JSON.stringify(listToolRes.result)).toContain('shared-policy.txt')
    expect(JSON.stringify(listToolRes.result)).not.toContain('other-policy.txt')

    await expect(
      toolRegistry.execute({
        botId: botSelectedStandard.id,
        agentRunId: randomUUID(),
        toolName: 'read_knowledge_source',
        rawArguments: { sourceId: docUnconnected.sourceId }
      })
    ).rejects.toThrow()

    // Zero-connection Bot gets zero KB documents (no fallback)
    const zeroRag = ragService.retrieve({
      botId: botSelectedZero.id,
      query: 'retention policy'
    })
    expect(zeroRag.status).toBe('NO_RESULTS')
    expect(zeroRag.assessment?.outcome).toBe('no_usable_kb')
    expect(zeroRag.availableDocuments ?? []).toEqual([])
    expect(zeroRag.chunks).toEqual([])

    // Citation resolution must deny after source is disconnected under selected_documents
    const selConv = convRepo.getOrCreate({ botId: botSelectedStandard.id, knowledgeBaseId: kbAId })
    const citedMsg = msgRepo.create({
      conversationId: selConv.id,
      botId: botSelectedStandard.id,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'Backups last 90 days [1].',
      metadata: {
        citations: [
          {
            citationNumber: 1,
            sourceId: docShared.sourceId,
            chunkId: docShared.chunkIds[0],
            fileName: 'shared-policy.txt',
            fileType: 'txt',
            pageNumber: null,
            headingPath: null,
            chunkIndex: 0
          }
        ]
      }
    })
    const allowedCitation = convManager.resolveCitation(sessionA, {
      conversationId: selConv.id,
      messageId: citedMsg.id,
      citationNumber: 1
    })
    expect(allowedCitation.sourceId).toBe(docShared.sourceId)

    fileAccessService.disconnectFile(sessionA, {
      botId: botSelectedStandard.id,
      sourceId: docShared.sourceId
    })
    expect(() =>
      convManager.resolveCitation(sessionA, {
        conversationId: selConv.id,
        messageId: citedMsg.id,
        citationNumber: 1
      })
    ).toThrow()
  })

  it('Scenario C: Main Trunk, root branches, nested branches, branch response policies, Agent Mode attribution, and clearConversation safety', async () => {
    const bot = botManager.createBot(sessionA, {
      name: 'Branch Policy Bot',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      responsePolicy: 'strict_kb_only',
      enabledTools: ['search_knowledge_base']
    })
    const conv = convRepo.getOrCreate({ botId: bot.id, knowledgeBaseId: kbAId })

    const m1 = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Main M1'
    })
    const m2 = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'Main M2'
    })
    const m3PostFork = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Main M3 post-fork'
    })

    const branchA = convManager.createBranch(sessionA, {
      conversationId: conv.id,
      forkMessageId: m2.id,
      parentBranchId: null,
      title: 'Local Architecture'
    })
    const a1 = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      branchId: branchA.id,
      role: 'user',
      content: 'Branch A question 1'
    })
    const nestedA1 = convManager.createBranch(sessionA, {
      conversationId: conv.id,
      forkMessageId: a1.id,
      parentBranchId: branchA.id,
      title: 'SQLite Approach'
    })
    const bNested = msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      branchId: nestedA1.id,
      role: 'assistant',
      content: 'Nested SQLite reply'
    })
    expect(bNested.branchId).toBe(nestedA1.id)
    const siblingB = convManager.createBranch(sessionA, {
      conversationId: conv.id,
      forkMessageId: m1.id,
      parentBranchId: null,
      title: 'Sibling Cloud'
    })
    msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      branchId: siblingB.id,
      role: 'assistant',
      content: 'Sibling isolated reply'
    })

    // Turn on nestedA1 respects strict_kb_only & sees M1, M2, A1, bNested (no M3PostFork, no siblingB)
    const nestedTurn = convService.prepareTurn(sessionA, {
      botId: bot.id,
      conversationId: conv.id,
      branchId: nestedA1.id,
      question: 'What next?'
    })
    expect(nestedTurn.responsePolicy).toBe('strict_kb_only')
    const serializedHist = nestedTurn.conversationMessages.map((m) => m.content).join('\n')
    expect(serializedHist).toContain('Main M1')
    expect(serializedHist).toContain('Main M2')
    expect(serializedHist).toContain('Branch A question 1')
    expect(serializedHist).toContain('Nested SQLite reply')
    expect(serializedHist).not.toContain(m3PostFork.content)
    expect(serializedHist).not.toContain('Sibling isolated reply')

    // Run Agent Task in nested branch -> persists run.branchId = nestedA1.id
    ingestTextSource(kbAId, 'sqlite.txt', 'SQLite WAL supports concurrent readers cleanly.', [
      'SQLite WAL supports concurrent readers cleanly.'
    ])
    stepExecutor.enqueue({
      type: 'tool_call',
      toolCallId: 'tc-branch-1',
      toolName: 'search_knowledge_base',
      rawArguments: { query: 'SQLite WAL' }
    })
    stepExecutor.enqueue({
      type: 'final',
      content: 'SQLite WAL supports concurrent readers cleanly [1].'
    })
    const agentOut = await agentTaskService.dispatchTask(sessionA, {
      botId: bot.id,
      conversationId: conv.id,
      branchId: nestedA1.id,
      taskContent: 'Check WAL concurrency'
    })
    expect(agentOut.errorMessage).toBeUndefined()
    expect(agentOut.success).toBe(true)
    expect(agentOut.branchId).toBe(nestedA1.id)
    const runRecord = agentRunRepo.getById(agentOut.agentRunId)
    expect(runRecord?.branchId).toBe(nestedA1.id)

    // Clear conversation removes branches & messages while detaching agent run (conversation_id = NULL, branch_id = NULL)
    convManager.clearConversation(sessionA, conv.id)
    expect(convManager.listBranches(sessionA, conv.id)).toEqual([])
    const detachedRun = agentRunRepo.getById(agentOut.agentRunId)
    expect(detachedRun?.conversationId).toBeNull()
    expect(detachedRun?.branchId).toBeNull()
  })

  it('Scenario D: combined child Bot + selected prioritized file + pinned memory + nested branch shares identical context across Chat and Agent Mode', async () => {
    const doc = ingestTextSource(kbAId, 'architecture.txt', 'Orbit uses local SQLite with WAL.', [
      'Orbit uses local SQLite with WAL.'
    ])

    const parent = botManager.createBot(sessionA, {
      name: 'Combined Parent',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      systemPrompt: 'Parent instructions.',
      fileAccessMode: 'selected_documents',
      enabledTools: ['search_knowledge_base']
    })
    fileAccessService.connectFile(sessionA, {
      botId: parent.id,
      sourceId: doc.sourceId,
      connectionRole: 'prioritized'
    })
    memoryRepo.create({
      botId: parent.id,
      knowledgeBaseId: kbAId,
      memoryType: 'pinned_instruction',
      content: 'PARENT PRIVATE NOTE'
    })

    const child = botManager.branchBot(sessionA, {
      parentBotId: parent.id,
      name: 'Combined Child'
    })
    memoryRepo.create({
      botId: child.id,
      knowledgeBaseId: kbAId,
      memoryType: 'pinned_instruction',
      content: 'Child memory: keep answers concise.'
    })
    const conv = convRepo.getOrCreate({ botId: child.id, knowledgeBaseId: kbAId })

    const m1 = msgRepo.create({
      conversationId: conv.id,
      botId: child.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Start thread'
    })
    const branch = convManager.createBranch(sessionA, {
      conversationId: conv.id,
      forkMessageId: m1.id,
      parentBranchId: null,
      title: 'Deep Dive'
    })
    msgRepo.create({
      conversationId: conv.id,
      botId: child.id,
      knowledgeBaseId: kbAId,
      branchId: branch.id,
      role: 'assistant',
      content: 'Branch greeting'
    })

    const chatTurn = convService.prepareTurn(sessionA, {
      botId: child.id,
      conversationId: conv.id,
      branchId: branch.id,
      question: 'Does Orbit use WAL?'
    })
    const combinedPromptText = [
      chatTurn.systemInstruction,
      ...chatTurn.messages.map((m) => m.content)
    ].join('\n')
    expect(combinedPromptText).toContain('Child memory: keep answers concise.')
    expect(combinedPromptText).not.toContain('PARENT PRIVATE NOTE')
    expect((chatTurn.retrievedChunks ?? [])[0]?.sourceId).toBe(doc.sourceId)

    stepExecutor.enqueue({
      type: 'tool_call',
      toolCallId: 'tc-comb-1',
      toolName: 'search_knowledge_base',
      rawArguments: { query: 'SQLite WAL' }
    })
    stepExecutor.enqueue({
      type: 'final',
      content: 'Yes, Orbit uses local SQLite with WAL [1].'
    })
    const agentOut = await agentTaskService.dispatchTask(sessionA, {
      botId: child.id,
      conversationId: conv.id,
      branchId: branch.id,
      taskContent: 'Verify WAL via agent'
    })
    expect(agentOut.errorMessage).toBeUndefined()
    expect(agentOut.success).toBe(true)
    const agentSystemMsg = stepExecutor.requests[0].history.find(
      (m) => m.role === 'system'
    )?.content
    expect(agentSystemMsg).toContain('Child memory: keep answers concise.')
    expect(agentSystemMsg).not.toContain('PARENT PRIVATE NOTE')
  })

  it('Scenario E: Backup 1.3.0 roundtrip (new, merge, replace) preserves lineage, connections, nested branches, detached runs & post-restore execution', async () => {
    const doc = ingestTextSource(kbAId, 'manual.txt', 'Manual chapter one describes WAL backups.', [
      'Manual chapter one describes WAL backups.'
    ])

    const parent = botManager.createBot(sessionA, {
      name: 'Backup Parent',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId,
      responsePolicy: 'strict_kb_only',
      fileAccessMode: 'selected_documents',
      enabledTools: ['search_knowledge_base']
    })
    fileAccessService.connectFile(sessionA, {
      botId: parent.id,
      sourceId: doc.sourceId,
      connectionRole: 'prioritized'
    })
    const child = botManager.branchBot(sessionA, {
      parentBotId: parent.id,
      name: 'Backup Child'
    })
    expect(child.parentBotId).toBe(parent.id)
    // Also create a child whose parent was later deleted to verify detached snapshot roundtrip
    const tempParent = botManager.createBot(sessionA, {
      name: 'Temp Parent To Delete',
      modelId: 'gpt-6-luna',
      providerConnectionId: providerConnId
    })
    const detachedChild = botManager.branchBot(sessionA, {
      parentBotId: tempParent.id,
      name: 'Detached Historical Child'
    })
    botManager.deleteBot(sessionA, tempParent.id)

    const parentConv = convRepo.getOrCreate({ botId: parent.id, knowledgeBaseId: kbAId })
    const m1 = msgRepo.create({
      conversationId: parentConv.id,
      botId: parent.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'Backup M1'
    })
    msgRepo.create({
      conversationId: parentConv.id,
      botId: parent.id,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'Backup M2 post-fork'
    })
    const rootBranch = convManager.createBranch(sessionA, {
      conversationId: parentConv.id,
      forkMessageId: m1.id,
      parentBranchId: null,
      title: 'Restore Root'
    })
    const r1 = msgRepo.create({
      conversationId: parentConv.id,
      botId: parent.id,
      knowledgeBaseId: kbAId,
      branchId: rootBranch.id,
      role: 'assistant',
      content: 'Restore Root Answer'
    })
    const nestedBranch = convManager.createBranch(sessionA, {
      conversationId: parentConv.id,
      forkMessageId: r1.id,
      parentBranchId: rootBranch.id,
      title: 'Restore Nested'
    })
    msgRepo.create({
      conversationId: parentConv.id,
      botId: parent.id,
      knowledgeBaseId: kbAId,
      branchId: nestedBranch.id,
      role: 'user',
      content: 'Restore Nested Followup'
    })

    // Seed branch-scoped AgentRun + detached cleared AgentRun
    const now = Date.now()
    ctx.db
      .prepare(
        `INSERT INTO agent_runs (
          id, bot_id, conversation_id, branch_id, knowledge_base_id, status, selected_model,
          iteration_count, error_summary, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, 'completed', 'gpt-4o', 1, NULL, ?, ?)`
      )
      .run(randomUUID(), parent.id, parentConv.id, nestedBranch.id, kbAId, now, now + 50)
    ctx.db
      .prepare(
        `INSERT INTO agent_runs (
          id, bot_id, conversation_id, branch_id, knowledge_base_id, status, selected_model,
          iteration_count, error_summary, started_at, completed_at
        ) VALUES (?, ?, NULL, NULL, ?, 'completed', 'gpt-4o', 1, NULL, ?, ?)`
      )
      .run(randomUUID(), parent.id, kbAId, now + 100, now + 150)

    const exportManager = new BackupExportManager({
      db: ctx.db,
      kbRepository: ctx.kbRepo,
      botRepository: ctx.botRepo,
      botMemoryRepository: memoryRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager,
      appVersion: '2.0.0'
    })

    const archivePath = path.join(tmpDir, 'full-130-roundtrip.voyaro-kb.zip')
    const exportRes = await exportManager.exportKnowledgeBase(kbAId, archivePath)
    expect(exportRes.success).toBe(true)

    const zipArchive = await unzipper.Open.file(archivePath)
    const archivedDocEntries = zipArchive.files.filter((f) => f.path.startsWith('documents/'))
    expect(archivedDocEntries).toHaveLength(1)

    const importManager = new BackupImportManager({
      db: ctx.db,
      kbRepository: ctx.kbRepo,
      botRepository: ctx.botRepo,
      botMemoryRepository: memoryRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager,
      tempBaseDir: tmpDir
    })

    // 1. Strategy: new
    const previewNew = await importManager.selectAndPreviewArchive(archivePath)
    expect(previewNew.success).toBe(true)
    const importNew = await importManager.executeImport({
      sessionId: previewNew.preview!.sessionId,
      strategy: 'new'
    })
    expect(importNew.success).toBe(true)
    expect(importNew.counts?.botFileConnections).toBe(2)
    expect(importNew.counts?.conversationBranches).toBe(2)

    const restoredKbId = importNew.knowledgeBaseId!
    expect(restoredKbId).not.toBe(kbAId)

    const restoredBots = ctx.botRepo.listByKnowledgeBase(restoredKbId)
    expect(restoredBots).toHaveLength(3)
    const restoredParent = restoredBots.find((b) => b.name === 'Backup Parent')!
    const restoredChild = restoredBots.find((b) => b.name === 'Backup Child')!
    const restoredDetached = restoredBots.find((b) => b.name === 'Detached Historical Child')!

    expect(restoredParent.id).not.toBe(parent.id)
    expect(restoredChild.parentBotId).toBe(restoredParent.id)
    expect(restoredChild.parentBotNameSnapshot).toBe('Backup Parent')
    expect(restoredChild.fileAccessMode).toBe('selected_documents')
    expect(restoredDetached.parentBotId).toBeNull()
    expect(restoredDetached.parentBotNameSnapshot).toBe('Temp Parent To Delete')
    expect(restoredDetached.branchedAt).toBe(detachedChild.branchedAt)

    // Revalidate FileAccess + Timeline + ContextResolver on restored data
    const restoredConns = fileConnRepo.listByBot(restoredChild.id, restoredKbId)
    expect(restoredConns).toHaveLength(1)
    expect(restoredConns[0].connectionRole).toBe('prioritized')
    expect(restoredConns[0].sourceId).not.toBe(doc.sourceId)

    const restoredParentConv = convRepo.getByBotId(restoredParent.id, restoredKbId)!
    const restoredBranches = branchRepo.listByConversation(
      restoredParentConv.id,
      restoredParent.id,
      restoredKbId
    )
    expect(restoredBranches).toHaveLength(2)
    const restoredNested = restoredBranches.find((b) => b.title === 'Restore Nested')!

    const timelineResolver = new ConversationTimelineResolver(ctx.db)
    const restoredNestedMsgs = timelineResolver.resolveEffectiveTimeline(
      restoredParentConv.id,
      restoredNested.id
    )
    expect(restoredNestedMsgs.map((m) => m.content)).toEqual([
      'Backup M1',
      'Restore Root Answer',
      'Restore Nested Followup'
    ])

    const restoredRuns = agentRunRepo.listByBot(restoredParent.id)
    expect(restoredRuns).toHaveLength(2)
    expect(restoredRuns.find((r) => r.conversationId !== null)?.branchId).toBe(restoredNested.id)
    expect(restoredRuns.find((r) => r.conversationId === null)?.branchId).toBeNull()

    const sessionRestored = 'session-restored'
    activeContext.activateWorkspace(sessionRestored, restoredKbId)
    const restoredCtx = contextResolver.resolve({
      sessionId: sessionRestored,
      requireActiveWorkspace: true,
      botId: restoredParent.id,
      conversationId: restoredParentConv.id,
      branchId: restoredNested.id
    })
    expect(restoredCtx.fileAccess?.allowedSourceIds).toHaveLength(1)
    expect(restoredCtx.history).toHaveLength(3)

    // 2. Strategy: merge into target KB with pre-existing Bot
    const mergeTargetKb = ctx.kbRepo.create({ name: 'Merge Target KB' })
    const existingMergeBot = ctx.botRepo.create({
      knowledgeBaseId: mergeTargetKb.id,
      name: 'Preexisting Bot',
      modelId: 'gpt-4o'
    })
    const previewMerge = await importManager.selectAndPreviewArchive(archivePath)
    expect(previewMerge.success).toBe(true)
    const importMerge = await importManager.executeImport({
      sessionId: previewMerge.preview!.sessionId,
      strategy: 'merge',
      targetKnowledgeBaseId: mergeTargetKb.id
    })
    expect(importMerge.success).toBe(true)
    const mergedBots = ctx.botRepo.listByKnowledgeBase(mergeTargetKb.id)
    expect(mergedBots).toHaveLength(4)
    expect(mergedBots.some((b) => b.id === existingMergeBot.id)).toBe(true)

    // 3. Strategy: replace over mergeTargetKb (which now has parent->child lineage!)
    const previewReplace = await importManager.selectAndPreviewArchive(archivePath)
    expect(previewReplace.success).toBe(true)
    const importReplace = await importManager.executeImport({
      sessionId: previewReplace.preview!.sessionId,
      strategy: 'replace',
      targetKnowledgeBaseId: mergeTargetKb.id,
      confirmationName: 'Merge Target KB'
    })
    expect(importReplace.success).toBe(true)
    const replacedBots = ctx.botRepo.listByKnowledgeBase(mergeTargetKb.id)
    expect(replacedBots).toHaveLength(3)
    expect(replacedBots.some((b) => b.id === existingMergeBot.id)).toBe(false)
  })
})
