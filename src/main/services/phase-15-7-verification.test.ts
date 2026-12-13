import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import { migrations } from '../database/migrations'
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
import { DocumentStorageManager } from '../documents/document-storage-manager'
import { ToolRegistry } from '../tools/tool-registry'
import { SearchKnowledgeBaseTool } from '../tools/knowledge-base/search-knowledge-base-tool'
import { ReadKnowledgeSourceTool } from '../tools/knowledge-base/read-knowledge-source-tool'
import { ListKnowledgeSourcesTool } from '../tools/knowledge-base/list-knowledge-sources-tool'
import { ActiveWorkspaceContext } from './active-workspace-context'
import { BotFileAccessService } from './bot-file-access-service'
import { BotManagerService } from './bot-manager'
import { BotMemoryService } from './bot-memory-service'
import { BotRagService } from './bot-rag-service'
import { ConversationManagerService } from './conversation-manager'
import { ConversationTimelineResolver } from './conversation-timeline-resolver'
import { BotExecutionContextResolver } from './bot-execution-context-resolver'
import { BackupExportManager } from './backup-export-manager'
import { BackupImportManager } from './backup-import-manager'
import { ZipArchiveWriter } from './zip-archive'

describe('Phase 15.7 Adversarial Isolation, Integrity & Backup Verification', () => {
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
  let activeContext: ActiveWorkspaceContext
  let botManager: BotManagerService
  let memoryService: BotMemoryService
  let fileAccessService: BotFileAccessService
  let ragService: BotRagService
  let convManager: ConversationManagerService
  let timelineResolver: ConversationTimelineResolver
  let contextResolver: BotExecutionContextResolver

  const sessionA = 'session-verify-a'
  const sessionB = 'session-verify-b'
  let kbAId: string
  let kbBId: string
  let providerConnId: string

  const ingestTextSource = (kbId: string, fileName: string, content: string): string => {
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

    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kbId,
        source_id: sourceId,
        chunk_index: 0,
        content,
        page_number: null,
        token_count: Math.ceil(content.length / 4),
        metadata_json: '{}'
      }
    ])

    return sourceId
  }

  beforeEach(async () => {
    ctx = createMigratedTestDatabase()
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'phase15-7-verify-'))
    storageManager = new DocumentStorageManager({ userDataPath: tmpDir })

    convRepo = new ConversationRepository(ctx.db)
    branchRepo = new ConversationBranchRepository(ctx.db)
    msgRepo = new MessageRepository(ctx.db)
    memoryRepo = new BotMemoryRepository(ctx.db)
    sourceRepo = new KnowledgeSourceRepository(ctx.db)
    fileConnRepo = new BotFileConnectionRepository(ctx.db)
    providerConnRepo = new ProviderConnectionRepository(ctx.db)
    agentRunRepo = new AgentRunRepository(ctx.db)
    new ToolEventRepository(ctx.db)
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
    timelineResolver = new ConversationTimelineResolver(ctx.db)
    convManager = new ConversationManagerService({
      conversationRepo: convRepo,
      branchRepo,
      messageRepo: msgRepo,
      botRepo: ctx.botRepo,
      sourceRepo,
      fileAccessService,
      timelineResolver,
      activeContext,
      db: ctx.db
    })
    contextResolver = new BotExecutionContextResolver({
      db: ctx.db,
      activeWorkspaceContext: activeContext,
      kbRepo: ctx.kbRepo,
      botRepo: ctx.botRepo,
      conversationRepo: convRepo,
      branchRepo,
      messageRepo: msgRepo,
      timelineResolver,
      botMemoryService: memoryService,
      fileAccessService
    })

    const kbA = ctx.kbRepo.create({ name: 'KB Alpha', description: 'Primary KB' })
    const kbB = ctx.kbRepo.create({ name: 'KB Beta', description: 'Foreign KB' })
    kbAId = kbA.id
    kbBId = kbB.id

    activeContext.activateWorkspace(sessionA, kbAId)
    activeContext.activateWorkspace(sessionB, kbBId)

    providerConnId = providerConnRepo.create({
      providerId: 'openai',
      authMode: 'api_key',
      credentialRef: `cred_${randomUUID()}` as CredentialRef,
      label: 'Test OpenAI Verification Key'
    }).id
  })

  afterEach(async () => {
    ctx.cleanup()
    await fs.promises.rm(tmpDir, { recursive: true, force: true })
  })

  it('1. validates SQLite PRAGMA foreign_keys, integrity_check, foreign_key_check, and sequential migrations through 020', () => {
    expect(ctx.db.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(ctx.db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(ctx.db.pragma('foreign_key_check')).toEqual([])

    const rows = ctx.db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number; name: string }>

    expect(rows).toHaveLength(migrations.length)
    expect(rows[rows.length - 1]?.version).toBe(20)
    expect(rows.slice(-4).map((r) => r.version)).toEqual([17, 18, 19, 20])
  })

  it('2. blocks cross-KB & cross-Bot branching, self/cyclic Bot lineage, immutable lineage updates, and preserves children on parent deletion', async () => {
    const parentBot = botManager.createBot(sessionA, {
      name: 'Parent Bot',
      providerConnectionId: providerConnId,
      modelId: 'gpt-6-luna',
      systemPrompt: 'Parent instructions'
    })
    const foreignBot = botManager.createBot(sessionB, {
      name: 'Foreign Bot',
      providerConnectionId: providerConnId,
      modelId: 'gpt-6-luna',
      systemPrompt: 'Foreign instructions'
    })

    // Cross-KB parent branching must fail under sessionA
    expect(() =>
      botManager.branchBot(sessionA, {
        parentBotId: foreignBot.id,
        name: 'Illegal Cross-KB Child'
      })
    ).toThrow(/not found|active/i)

    const childBot = botManager.branchBot(sessionA, {
      parentBotId: parentBot.id,
      name: 'Child Bot'
    })
    expect(childBot.parentBotId).toBe(parentBot.id)
    expect(childBot.parentBotNameSnapshot).toBe('Parent Bot')
    expect(typeof childBot.branchedAt).toBe('number')

    // Attempt self-parent via direct update must fail (strict schema / immutable lineage)
    expect(() =>
      botManager.updateBot(sessionA, childBot.id, {
        name: 'Renamed Child',
        ...({ parentBotId: childBot.id } as Record<string, unknown>)
      })
    ).toThrow()

    // Direct SQLite CHECK prevents self-parent and cycle check catches cycles
    expect(() =>
      ctx.db.prepare('UPDATE bots SET parent_bot_id = ? WHERE id = ?').run(childBot.id, childBot.id)
    ).toThrow()

    // Parent Bot memory never leaks to child; parent deletion preserves child + snapshot
    memoryRepo.create({
      botId: parentBot.id,
      knowledgeBaseId: kbAId,
      memoryType: 'pinned_instruction',
      content: 'TOP_SECRET_PARENT_FACT'
    })
    expect(memoryService.getMemoryContext(childBot.id).items).toHaveLength(0)

    const childConv = convManager.openBotConversation(sessionA, childBot.id).conversation
    botManager.deleteBot(sessionA, parentBot.id)

    const survivingChild = ctx.botRepo.getById(childBot.id, kbAId)
    expect(survivingChild).not.toBeNull()
    expect(survivingChild!.parentBotId).toBeNull()
    expect(survivingChild!.parentBotNameSnapshot).toBe('Parent Bot')
    expect(survivingChild!.branchedAt).toBe(childBot.branchedAt)
    expect(convRepo.getById(childConv.id, childBot.id, kbAId)).not.toBeNull()
    expect(ctx.db.pragma('foreign_key_check')).toEqual([])
  })

  it('3. enforces selected_documents & cross-KB isolation across RAG, all Agent tools, Citations, and context resolution', async () => {
    const allowedSrcId = ingestTextSource(
      kbAId,
      'allowed-notes.txt',
      'ZEBRA_ALLOWED_SECRET telemetry token alpha.'
    )
    const unconnectedSrcId = ingestTextSource(
      kbAId,
      'unconnected-notes.txt',
      'ZEBRA_UNCONNECTED_LEAK secret payload beta.'
    )
    const foreignSrcId = ingestTextSource(
      kbBId,
      'foreign-kb-notes.txt',
      'ZEBRA_FOREIGN_KB_LEAK confidential gamma.'
    )

    const bot = botManager.createBot(sessionA, {
      name: 'Restricted Doc Bot',
      providerConnectionId: providerConnId,
      modelId: 'gpt-6-luna',
      enabledTools: ['search_knowledge_base', 'read_knowledge_source', 'list_knowledge_sources']
    })
    fileAccessService.setFileAccessMode(sessionA, {
      botId: bot.id,
      fileAccessMode: 'selected_documents'
    })

    // Zero connected documents => zero access & no KB fallback
    const zeroAccessRag = ragService.retrieve({ botId: bot.id, query: 'ZEBRA_UNCONNECTED_LEAK' })
    expect(zeroAccessRag.chunks).toHaveLength(0)
    expect(zeroAccessRag.status).toBe('NO_RESULTS')
    expect(zeroAccessRag.assessment?.outcome).toBe('no_usable_kb')
    expect(zeroAccessRag.availableDocuments ?? []).toHaveLength(0)

    // Cannot connect foreign KB file
    expect(() =>
      fileAccessService.connectFile(sessionA, {
        botId: bot.id,
        sourceId: foreignSrcId,
        connectionRole: 'prioritized'
      })
    ).toThrow()

    // Connect ONLY allowedSrcId (changing role standard <-> prioritized must not grant unconnected access)
    fileAccessService.connectFile(sessionA, {
      botId: bot.id,
      sourceId: allowedSrcId,
      connectionRole: 'standard'
    })
    fileAccessService.updateConnectionRole(sessionA, {
      botId: bot.id,
      sourceId: allowedSrcId,
      connectionRole: 'prioritized'
    })

    const toolRegistry = new ToolRegistry({
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo
    })
    toolRegistry.register(new SearchKnowledgeBaseTool(ragService))
    toolRegistry.register(new ReadKnowledgeSourceTool(sourceRepo, fileAccessService))
    toolRegistry.register(new ListKnowledgeSourcesTool(sourceRepo, fileAccessService))

    const run = agentRunRepo.create({
      botId: bot.id,
      selectedModel: 'gpt-5',
      initialStatus: 'running'
    })

    // ListKnowledgeSourcesTool exposes ONLY connected source
    const listRes = await toolRegistry.execute({
      toolName: 'list_knowledge_sources',
      botId: bot.id,
      rawArguments: {},
      agentRunId: run.id
    })
    const listStr = JSON.stringify(listRes.result ?? {})
    expect(listStr).toContain('allowed-notes.txt')
    expect(listStr).not.toContain('unconnected-notes.txt')
    expect(listStr).not.toContain('foreign-kb-notes.txt')

    // ReadKnowledgeSourceTool rejects unconnected & foreign sources
    await expect(
      toolRegistry.execute({
        toolName: 'read_knowledge_source',
        botId: bot.id,
        rawArguments: { sourceId: unconnectedSrcId },
        agentRunId: run.id
      })
    ).rejects.toThrow()

    await expect(
      toolRegistry.execute({
        toolName: 'read_knowledge_source',
        botId: bot.id,
        rawArguments: { sourceId: foreignSrcId },
        agentRunId: run.id
      })
    ).rejects.toThrow()

    // SearchKnowledgeBaseTool & RAG never return unconnected/foreign chunks
    const searchRes = await toolRegistry.execute({
      toolName: 'search_knowledge_base',
      botId: bot.id,
      rawArguments: { query: 'ZEBRA' },
      agentRunId: run.id
    })
    expect(JSON.stringify(searchRes.result ?? {})).toContain('ZEBRA_ALLOWED_SECRET')
    expect(JSON.stringify(searchRes.result ?? {})).not.toContain('ZEBRA_UNCONNECTED_LEAK')
    expect(JSON.stringify(searchRes.result ?? {})).not.toContain('ZEBRA_FOREIGN_KB_LEAK')

    // Citation resolution must reject unconnected and foreign sources on persisted message citations
    const botConv = convManager.openBotConversation(sessionA, bot.id).conversation
    const msgWithUnauthorizedCitations = msgRepo.create({
      conversationId: botConv.id,
      botId: bot.id,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'Ref [1] and [2]',
      metadata: {
        citations: [
          {
            citationNumber: 1,
            sourceId: unconnectedSrcId,
            chunkId: randomUUID(),
            fileName: 'unconnected-notes.txt',
            fileType: 'txt',
            pageNumber: null,
            headingPath: null,
            chunkIndex: 0
          },
          {
            citationNumber: 2,
            sourceId: foreignSrcId,
            chunkId: randomUUID(),
            fileName: 'foreign-kb-notes.txt',
            fileType: 'txt',
            pageNumber: null,
            headingPath: null,
            chunkIndex: 0
          }
        ]
      }
    })
    expect(() =>
      convManager.resolveCitation(sessionA, {
        conversationId: botConv.id,
        messageId: msgWithUnauthorizedCitations.id,
        citationNumber: 1
      })
    ).toThrow()
    expect(() =>
      convManager.resolveCitation(sessionA, {
        conversationId: botConv.id,
        messageId: msgWithUnauthorizedCitations.id,
        citationNumber: 2
      })
    ).toThrow()

    // Disconnecting restores zero document visibility without deleting source
    fileAccessService.disconnectFile(sessionA, { botId: bot.id, sourceId: allowedSrcId })
    expect(sourceRepo.getById(allowedSrcId, kbAId)).not.toBeNull()
    const resolvedAfterDisconnect = contextResolver.resolve({
      sessionId: sessionA,
      botId: bot.id,
      conversationId: botConv.id
    })
    expect(resolvedAfterDisconnect.fileAccess?.connectedSourceIds.size).toBe(0)
    expect(resolvedAfterDisconnect.fileAccess?.allowedSourceIds).toEqual([])
  })

  it('4. blocks adversarial conversation branch forks, cross-Bot/KB branch access, and parent branch deletion while child has active agent run', () => {
    const botA = botManager.createBot(sessionA, {
      name: 'Branch Guard Bot',
      providerConnectionId: providerConnId,
      modelId: 'gpt-6-luna'
    })
    const botSibling = botManager.createBot(sessionA, {
      name: 'Sibling Guard Bot',
      providerConnectionId: providerConnId,
      modelId: 'gpt-6-luna'
    })
    const botForeign = botManager.createBot(sessionB, {
      name: 'Foreign Guard Bot',
      providerConnectionId: providerConnId,
      modelId: 'gpt-6-luna'
    })

    const convA = convManager.openBotConversation(sessionA, botA.id).conversation
    const convForeign = convManager.openBotConversation(sessionB, botForeign.id).conversation

    const m1 = msgRepo.create({
      conversationId: convA.id,
      botId: botA.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'M1 user'
    })
    const m2 = msgRepo.create({
      conversationId: convA.id,
      botId: botA.id,
      knowledgeBaseId: kbAId,
      role: 'assistant',
      content: 'M2 assistant'
    })
    const m3PostFork = msgRepo.create({
      conversationId: convA.id,
      botId: botA.id,
      knowledgeBaseId: kbAId,
      role: 'user',
      content: 'M3 trunk post-fork'
    })
    const sysMsg = msgRepo.create({
      conversationId: convA.id,
      botId: botA.id,
      knowledgeBaseId: kbAId,
      role: 'system',
      content: 'System notice'
    })
    const updateCreatedAtStmt = ctx.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
    updateCreatedAtStmt.run(1000, m1.id)
    updateCreatedAtStmt.run(2000, m2.id)
    updateCreatedAtStmt.run(3000, m3PostFork.id)
    updateCreatedAtStmt.run(4000, sysMsg.id)

    // Cannot fork from system role message
    expect(() =>
      convManager.createBranch(sessionA, {
        conversationId: convA.id,
        parentBranchId: null,
        forkMessageId: sysMsg.id,
        title: 'Bad System Fork'
      })
    ).toThrow(/user or assistant|fork/i)

    const branchA = convManager.createBranch(sessionA, {
      conversationId: convA.id,
      parentBranchId: null,
      forkMessageId: m2.id,
      title: 'Branch A'
    })

    const mBranchA = msgRepo.create({
      conversationId: convA.id,
      botId: botA.id,
      knowledgeBaseId: kbAId,
      branchId: branchA.id,
      role: 'user',
      content: 'Branch A follow-up'
    })
    updateCreatedAtStmt.run(5000, mBranchA.id)

    // Cannot fork under Branch A from a Main Trunk message created AFTER Branch A's fork point
    expect(() =>
      convManager.createBranch(sessionA, {
        conversationId: convA.id,
        parentBranchId: branchA.id,
        forkMessageId: m3PostFork.id,
        title: 'Bad Post-Fork Trunk Fork'
      })
    ).toThrow()

    const branchB = convManager.createBranch(sessionA, {
      conversationId: convA.id,
      parentBranchId: null,
      forkMessageId: m1.id,
      title: 'Branch B'
    })

    // Cannot fork Branch A from sibling Branch B message
    expect(() =>
      convManager.createBranch(sessionA, {
        conversationId: convA.id,
        parentBranchId: branchB.id,
        forkMessageId: mBranchA.id,
        title: 'Bad Sibling Fork'
      })
    ).toThrow()

    // Cannot open Branch A under sibling Bot or foreign KB conversation
    expect(() =>
      contextResolver.resolve({
        sessionId: sessionA,
        botId: botSibling.id,
        conversationId: convA.id,
        branchId: branchA.id
      })
    ).toThrow()

    expect(() =>
      convManager.openBranch(sessionA, {
        conversationId: convForeign.id,
        branchId: branchA.id
      })
    ).toThrow()

    expect(() =>
      convManager.openBranch(sessionB, {
        conversationId: convA.id,
        branchId: branchA.id
      })
    ).toThrow()

    // Create child branch A1 with an active running agent_run -> deleting parent Branch A must fail atomically
    const branchA1 = convManager.createBranch(sessionA, {
      conversationId: convA.id,
      parentBranchId: branchA.id,
      forkMessageId: mBranchA.id,
      title: 'Branch A1'
    })
    agentRunRepo.create({
      botId: botA.id,
      conversationId: convA.id,
      branchId: branchA1.id,
      selectedModel: 'gpt-6-luna',
      initialStatus: 'running'
    })

    expect(() =>
      convManager.deleteBranch(sessionA, {
        conversationId: convA.id,
        branchId: branchA.id
      })
    ).toThrow(/active/i)

    // Both parent and child branches remain untouched after blocked deletion
    expect(branchRepo.getById(branchA.id, convA.id)).not.toBeNull()
    expect(branchRepo.getById(branchA1.id, convA.id)).not.toBeNull()
    expect(ctx.db.pragma('foreign_key_check')).toEqual([])
  })

  it('5. verifies Backup 1.3.0 secret exclusion, legacy 1.1.0 & 1.2.0 compatibility, and cyclic lineage archive rejection', async () => {
    const conn = providerConnRepo.create({
      providerId: 'openai',
      authMode: 'api_key',
      credentialRef: `cred_${randomUUID()}` as CredentialRef,
      label: 'OpenAI Key'
    })
    const parentBot = botManager.createBot(sessionA, {
      name: 'Export Parent',
      providerConnectionId: conn.id,
      modelId: 'gpt-6-luna'
    })
    const childBot = botManager.branchBot(sessionA, {
      parentBotId: parentBot.id,
      name: 'Export Child'
    })
    const srcId = ingestTextSource(kbAId, 'shared-doc.txt', 'Shared corpus knowledge.')
    fileAccessService.connectFile(sessionA, {
      botId: childBot.id,
      sourceId: srcId,
      connectionRole: 'prioritized'
    })

    const exportManager = new BackupExportManager({
      db: ctx.db,
      kbRepository: ctx.kbRepo,
      botRepository: ctx.botRepo,
      botMemoryRepository: memoryRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager,
      appVersion: '1.3.0'
    })
    const exportPath = path.join(tmpDir, 'export-1.3.0.orbit-kb.zip')
    const exportRes = await exportManager.exportKnowledgeBase(kbAId, exportPath)
    expect(exportRes.success).toBe(true)
    expect(fs.readFileSync(exportPath).includes(conn.credentialRef!)).toBe(false)

    const importManager = new BackupImportManager({
      db: ctx.db,
      kbRepository: ctx.kbRepo,
      botRepository: ctx.botRepo,
      botMemoryRepository: memoryRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager,
      tempBaseDir: path.join(tmpDir, 'staging')
    })

    // Helper to build synthetic legacy & adversarial archives
    const writeSyntheticArchive = async (
      zipPath: string,
      opts: {
        schemaVersion: '1.1.0' | '1.2.0' | '1.3.0'
        bots: Array<Record<string, unknown>>
      }
    ): Promise<void> => {
      const kbId = randomUUID()
      const writer = new ZipArchiveWriter()
      const filesMap: Array<{ path: string; data: Buffer }> = [
        {
          path: 'knowledge-base.json',
          data: Buffer.from(
            JSON.stringify({
              id: kbId,
              name: `Synthetic ${opts.schemaVersion}`,
              description: '',
              createdAt: 1000,
              updatedAt: 1000,
              archivedAt: null
            }),
            'utf8'
          )
        },
        { path: 'bots.json', data: Buffer.from(JSON.stringify(opts.bots), 'utf8') },
        { path: 'bot-memories.json', data: Buffer.from('[]', 'utf8') },
        { path: 'sources.json', data: Buffer.from('[]', 'utf8') },
        { path: 'conversations.json', data: Buffer.from('[]', 'utf8') }
      ]
      const manifestObj = {
        format: 'voyaro-knowledge-base-export',
        schemaVersion: opts.schemaVersion,
        exportedAt: Date.now(),
        appVersion: opts.schemaVersion,
        knowledgeBase: { id: kbId, name: `Synthetic ${opts.schemaVersion}` },
        counts: {
          bots: opts.bots.length,
          memories: 0,
          sources: 0,
          conversations: 0,
          messages: 0,
          totalSourceBytes: 0
        },
        files: filesMap.map((f) => ({
          path: f.path,
          sizeBytes: f.data.length,
          sha256: createHash('sha256').update(f.data).digest('hex')
        })),
        excludedCategories: []
      }
      writer.addEntry('manifest.json', Buffer.from(JSON.stringify(manifestObj, null, 2), 'utf8'))
      for (const f of filesMap) {
        writer.addEntry(f.path, f.data)
      }
      await writer.writeToFile(zipPath)
    }

    // Legacy 1.1.0 & 1.2.0 archives import cleanly with null lineage and all_kb_documents
    for (const ver of ['1.1.0', '1.2.0'] as const) {
      const legacyBotId = randomUUID()
      const legacyZip = path.join(tmpDir, `legacy-${ver}.zip`)
      await writeSyntheticArchive(legacyZip, {
        schemaVersion: ver,
        bots: [
          {
            id: legacyBotId,
            name: `Legacy ${ver} Bot`,
            description: 'Legacy bot',
            systemPrompt: 'Legacy prompt',
            modelId: 'gpt-6-luna',
            status: 'active',
            ...(ver === '1.2.0' ? { responsePolicy: 'strict_kb_only' } : {}),
            toolPermissions: [],
            createdAt: 1000,
            updatedAt: 1000
          }
        ]
      })
      const preview = await importManager.selectAndPreviewArchive(legacyZip)
      expect(preview.success).toBe(true)
      expect(preview.preview?.schemaVersion).toBe(ver)
      const imported = await importManager.executeImport({
        sessionId: preview.preview!.sessionId,
        strategy: 'new'
      })
      expect(imported.knowledgeBaseId).toBeDefined()
      const importedBots = ctx.botRepo.listByKnowledgeBase(imported.knowledgeBaseId!)
      expect(importedBots).toHaveLength(1)
      expect(importedBots[0].parentBotId).toBeNull()
      expect(importedBots[0].fileAccessMode).toBe('all_kb_documents')
    }

    // Adversarial cyclic Bot lineage archive must be rejected before committing
    const bot1 = randomUUID()
    const bot2 = randomUUID()
    const cyclicBotZip = path.join(tmpDir, 'cyclic-bots.zip')
    await writeSyntheticArchive(cyclicBotZip, {
      schemaVersion: '1.3.0',
      bots: [
        {
          id: bot1,
          parentBotId: bot2,
          name: 'Cycle Bot 1',
          description: 'Cycle 1',
          systemPrompt: 'Prompt 1',
          modelId: 'gpt-6-luna',
          responsePolicy: 'strict_kb_only',
          fileAccessMode: 'all_kb_documents',
          status: 'active',
          toolPermissions: [],
          createdAt: 1000,
          updatedAt: 1000
        },
        {
          id: bot2,
          parentBotId: bot1,
          name: 'Cycle Bot 2',
          description: 'Cycle 2',
          systemPrompt: 'Prompt 2',
          modelId: 'gpt-6-luna',
          responsePolicy: 'strict_kb_only',
          fileAccessMode: 'all_kb_documents',
          status: 'active',
          toolPermissions: [],
          createdAt: 1000,
          updatedAt: 1000
        }
      ]
    })
    const cyclicBotPreview = await importManager.selectAndPreviewArchive(cyclicBotZip)
    expect(cyclicBotPreview.success).toBe(true)
    await expect(
      importManager.executeImport({
        sessionId: cyclicBotPreview.preview!.sessionId,
        strategy: 'new'
      })
    ).rejects.toThrow(/cycle/i)

    expect(ctx.db.pragma('foreign_key_check')).toEqual([])
    expect(ctx.db.pragma('integrity_check', { simple: true })).toBe('ok')
  })
})
