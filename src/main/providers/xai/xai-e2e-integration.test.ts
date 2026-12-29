import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { z } from 'zod'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../../database/testing/test-database'
import { ProviderConnectionRepository } from '../../database/repositories/provider-connection-repository'
import { ConversationRepository } from '../../database/repositories/conversation-repository'
import { MessageRepository } from '../../database/repositories/message-repository'
import { KnowledgeSourceRepository } from '../../database/repositories/knowledge-source-repository'
import { BotMemoryRepository } from '../../database/repositories/bot-memory-repository'
import { AgentRunRepository } from '../../database/repositories/agent-run-repository'
import { ToolEventRepository } from '../../database/repositories/tool-event-repository'
import { DocumentStorageManager } from '../../documents/document-storage-manager'
import { CredentialVault } from '../../security/credential-vault/credential-vault'
import type {
  ISafeStorageAdapter,
  LinuxStorageBackend,
  SafeStorageDecryptionResult
} from '../../security/credential-vault/types'
import { ProviderRegistry } from '../provider-registry'
import { ProviderManagerService } from '../provider-manager/provider-manager-service'
import { XaiAdapter } from './xai-adapter'
import { BotManagerService } from '../../services/bot-manager'
import { ActiveWorkspaceContext } from '../../services/active-workspace-context'
import { ConversationService } from '../../services/conversation-service'
import { ConversationExecutionService } from '../../services/conversation-execution-service'
import { ConversationPersistenceService } from '../../services/conversation-persistence-service'
import { ConversationTurnService } from '../../services/conversation-turn-service'
import { AiSdkAgentModelStepExecutor } from '../../agents/ai-sdk-agent-model-step-executor'
import { BoundedAgentRuntime } from '../../services/bounded-agent-runtime'
import { ApprovalController } from '../../services/approval-controller'
import { WorkspaceFolderService } from '../../services/workspace-folder-service'
import { ToolRegistry } from '../../tools/tool-registry'
import type { AgentTool } from '../../tools/agent-tool'
import { BackupExportManager } from '../../services/backup-export-manager'
import { BackupImportManager } from '../../services/backup-import-manager'
import { defaultSecretScanner } from '../../services/secret-scanner'
import { sanitizeConversationErrorMessage } from '../../ipc/conversation-validation'
import { sanitizeAgentErrorMessage } from '../../ipc/agent-validation'

class DeterministicTestSafeStorage implements ISafeStorageAdapter {
  private readonly backend: LinuxStorageBackend
  private readonly available: boolean

  constructor(backend: LinuxStorageBackend = 'gnome_libsecret', available = true) {
    this.backend = backend
    this.available = available
  }

  isEncryptionAvailable(): boolean {
    return this.available
  }
  async isAsyncEncryptionAvailable(): Promise<boolean> {
    return this.available
  }
  encryptString(plaintext: string): Buffer {
    const cipher = crypto.createCipheriv(
      'aes-256-cbc',
      Buffer.alloc(32, 0x62),
      Buffer.alloc(16, 0x24)
    )
    return Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()])
  }
  async encryptStringAsync(plaintext: string): Promise<Buffer> {
    return this.encryptString(plaintext)
  }
  decryptString(ciphertext: Buffer): string {
    const decipher = crypto.createDecipheriv(
      'aes-256-cbc',
      Buffer.alloc(32, 0x62),
      Buffer.alloc(16, 0x24)
    )
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  }
  async decryptStringAsync(ciphertext: Buffer): Promise<SafeStorageDecryptionResult> {
    return { result: this.decryptString(ciphertext), shouldReEncrypt: false }
  }
  getSelectedStorageBackend(): LinuxStorageBackend {
    return this.backend
  }
}

function createXaiSseStreamResponse(text: string, costTicks = 80000): Response {
  const encoder = new TextEncoder()
  const events = [
    {
      event: 'response.created',
      data: {
        type: 'response.created',
        response: {
          id: 'resp_xai_e2e_1',
          object: 'response',
          created_at: 1760000000,
          model: 'grok-dynamic-v1',
          output: []
        }
      }
    },
    {
      event: 'response.output_text.delta',
      data: {
        type: 'response.output_text.delta',
        item_id: 'msg_e2e_1',
        output_index: 0,
        content_index: 0,
        delta: text
      }
    },
    {
      event: 'response.output_text.done',
      data: {
        type: 'response.output_text.done',
        item_id: 'msg_e2e_1',
        output_index: 0,
        content_index: 0,
        text
      }
    },
    {
      event: 'response.completed',
      data: {
        type: 'response.completed',
        response: {
          id: 'resp_xai_e2e_1',
          object: 'response',
          created_at: 1760000000,
          model: 'grok-dynamic-v1',
          status: 'completed',
          output: [],
          usage: {
            input_tokens: 22,
            output_tokens: 11,
            total_tokens: 33,
            cost_in_usd_ticks: costTicks
          }
        }
      }
    }
  ]

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(
          encoder.encode(`event: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`)
        )
      }
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  })
}

describe('xAI (Grok) End-to-End Integration, Discovery Isolation & Security (Phase 13 Step 13.6)', () => {
  let ctx: MigratedTestDatabaseContext
  let vault: CredentialVault
  let connectionRepo: ProviderConnectionRepository
  let cacheFilePath: string
  let activeContext: ActiveWorkspaceContext
  const sessionId = 'test-session-xai-e2e'
  const xaiKeyA = 'xai-e2e_test_primary_key_1234567890abcdefghijklmnop'
  const xaiKeyB = 'xai-e2e_test_secondary_key_abcdefghijklmnopqrstuvwxyz'

  beforeEach(() => {
    ctx = createMigratedTestDatabase()
    const vaultDir = path.join(ctx.tempDir, 'vault')
    fs.mkdirSync(vaultDir, { recursive: true })
    vault = new CredentialVault({
      vaultDir,
      safeStorage: new DeterministicTestSafeStorage()
    })
    connectionRepo = new ProviderConnectionRepository(ctx.db)
    cacheFilePath = path.join(ctx.tempDir, 'discovered-models-cache.json')
    activeContext = new ActiveWorkspaceContext(ctx.kbRepo)
  })

  afterEach(() => {
    ctx.cleanup()
    vi.restoreAllMocks()
  })

  it('1. enforces Linux safeStorage fail-closed guard, persists connection-scoped discovery across restart, isolates connections, and executes Chat turns cleanly', async () => {
    const failVault = new CredentialVault({
      vaultDir: path.join(ctx.tempDir, 'fail-vault'),
      safeStorage: new DeterministicTestSafeStorage('basic_text', false)
    })
    await expect(failVault.store(xaiKeyA)).rejects.toThrow()

    const kb = ctx.kbRepo.create({ name: 'xAI Workspace KB', description: 'Offline docs' })
    activeContext.activateWorkspace(sessionId, kb.id)

    let discoveryCountA = 0
    const fetchConnA = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const target = typeof input === 'string' ? input : input.toString()
      if (target.endsWith('/language-models')) {
        discoveryCountA++
        return new Response(
          JSON.stringify({
            models: [
              {
                id: 'grok-4',
                object: 'model',
                owned_by: 'xai',
                max_prompt_length: 256000,
                input_modalities: ['text', 'image'],
                output_modalities: ['text']
              },
              {
                id: 'grok-dynamic-v1',
                object: 'model',
                owned_by: 'xai',
                max_prompt_length: 131072,
                input_modalities: ['text'],
                output_modalities: ['text']
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL in discovery phase: ${target}`)
    })

    const fetchConnB = vi.fn().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          models: [
            {
              id: 'grok-4',
              object: 'model',
              owned_by: 'xai',
              max_prompt_length: 256000,
              output_modalities: ['text']
            },
            {
              id: 'grok-3',
              object: 'model',
              owned_by: 'xai',
              max_prompt_length: 131072,
              output_modalities: ['text']
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const registry1 = new ProviderRegistry()
    registry1.configurePersistence(cacheFilePath)
    const pmA = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry: registry1,
      adapters: { xai: new XaiAdapter({ fetchFn: fetchConnA }) }
    })
    const connA = await pmA.createConnection({
      providerId: 'xai',
      label: 'xAI Primary',
      apiKey: xaiKeyA
    })
    expect(discoveryCountA).toBe(1)
    expect(connA.availableModels).toEqual(['grok-4', 'grok-dynamic-v1'])

    const pmB = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry: registry1,
      adapters: { xai: new XaiAdapter({ fetchFn: fetchConnB }) }
    })
    const connB = await pmB.createConnection({
      providerId: 'xai',
      label: 'xAI Secondary',
      apiKey: xaiKeyB
    })

    // Cross-connection model isolation verified
    expect(registry1.getModel('xai', 'grok-dynamic-v1', connA.id)).not.toBeNull()
    expect(registry1.getModel('xai', 'grok-dynamic-v1', connB.id)).toBeNull()

    // SQLite NEVER holds plaintext xAI keys
    const dbRows = ctx.db.prepare('SELECT * FROM provider_connections').all()
    expect(JSON.stringify(dbRows)).not.toContain(xaiKeyA)
    expect(JSON.stringify(dbRows)).not.toContain(xaiKeyB)

    const bot = new BotManagerService({
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      connectionRepo,
      db: ctx.db,
      registry: registry1,
      activeContext
    }).createBot(sessionId, {
      name: 'xAI Dynamic Bot',
      providerConnectionId: connA.id,
      modelId: 'grok-dynamic-v1',
      responsePolicy: 'general_ai_chat',
      enabledTools: ['search_knowledge_base']
    })

    // Simulated restart: new ProviderRegistry loads cache; Chat execution emits 0 extra /language-models calls & 0 tools
    const capturedBodies: Array<Record<string, unknown>> = []
    const fetchRestart = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = typeof input === 'string' ? input : input.toString()
        if (target.endsWith('/language-models')) {
          throw new Error('Unexpected /language-models call on restart')
        }
        expect(target).toBe('https://api.x.ai/v1/responses')
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return createXaiSseStreamResponse('Restart xAI Grok streaming response.')
      })

    const registry2 = new ProviderRegistry()
    registry2.configurePersistence(cacheFilePath)
    const pmRestart = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry: registry2,
      adapters: { xai: new XaiAdapter({ fetchFn: fetchRestart }) }
    })

    const convRepo = new ConversationRepository(ctx.db)
    const msgRepo = new MessageRepository(ctx.db)
    const conv = convRepo.getOrCreate({
      botId: bot.id,
      knowledgeBaseId: kb.id,
      title: 'xAI Chat'
    })

    const convService = new ConversationService({
      db: ctx.db,
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      providerConnectionRepo: connectionRepo,
      activeWorkspaceContext: activeContext,
      registry: registry2
    })
    const execService = new ConversationExecutionService({ providerManagerService: pmRestart })
    const persistService = new ConversationPersistenceService({
      db: ctx.db,
      conversationRepo: convRepo,
      messageRepo: msgRepo
    })
    const turnService = new ConversationTurnService({
      db: ctx.db,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      activeWorkspaceContext: activeContext,
      conversationService: convService,
      executionService: execService,
      persistenceService: persistService
    })

    const stream = turnService.sendMessage(sessionId, {
      conversationId: conv.id,
      content: 'Say hello via xAI Responses API.'
    })
    for await (const evt of stream) {
      void evt
    }
    const turnResult = await stream.getResult()
    expect(turnResult.assistantMessage.content).toBe('Restart xAI Grok streaming response.')
    expect(turnResult.assistantMessage.tokenUsage?.totalTokens).toBe(33)
    expect(turnResult.assistantMessage.metadata.generation?.cost?.totalCost).toBe(0.000008)

    // Chat mode passes ZERO tools (even when bot has tool permissions) and creates ZERO tool_events
    expect(capturedBodies[0]?.tools).toBeUndefined()
    expect(capturedBodies[0]?.store).toBe(false)
    const agentRunsCount = (
      ctx.db.prepare('SELECT COUNT(*) as cnt FROM agent_runs').get() as { cnt: number }
    ).cnt
    const toolEventsCount = (
      ctx.db.prepare('SELECT COUNT(*) as cnt FROM tool_events').get() as { cnt: number }
    ).cnt
    expect(agentRunsCount).toBe(0)
    expect(toolEventsCount).toBe(0)
  })

  it('2. executes BoundedAgentRuntime tools on curated Grok models without native x_search/web_search injection, and rejects non-tool unknown dynamic models', async () => {
    const kb = ctx.kbRepo.create({ name: 'xAI Agent KB', description: 'Agent workspace' })
    activeContext.activateWorkspace(sessionId, kb.id)

    const registry = new ProviderRegistry()
    const conn = connectionRepo.create({
      providerId: 'xai',
      label: 'xAI Agent Conn',
      credentialRef: await vault.store(xaiKeyA)
    })

    // Unknown dynamic model keeps tools: false and must fail capability check in Agent execution
    registry.setDiscoveredModels(conn.id, 'xai', [
      {
        id: 'grok-dynamic-chat-only',
        providerId: 'xai',
        displayName: 'Grok Dynamic Chat Only',
        description: 'Unknown dynamic model',
        availability: 'stable',
        contextWindow: { inputTokens: 65536, outputTokens: 8192 },
        providerCapabilities: {
          streaming: true,
          tools: false,
          imageInput: false,
          structuredOutput: false
        },
        capabilities: { streaming: true, tools: false, imageInput: false, structuredOutput: false },
        docUrl: 'https://docs.x.ai'
      }
    ])

    let stepNum = 0
    const capturedBodies: Array<Record<string, unknown>> = []
    const agentFetch = vi.fn().mockImplementation(async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      stepNum++
      if (stepNum === 1) {
        return new Response(
          JSON.stringify({
            id: 'resp_agent_1',
            object: 'response',
            status: 'completed',
            model: 'grok-4',
            output: [
              {
                type: 'function_call',
                id: 'fc_kb_1',
                call_id: 'call_kb_1',
                name: 'search_knowledge_base',
                arguments: JSON.stringify({ query: 'roadmap' })
              }
            ],
            usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({
          id: 'resp_agent_2',
          object: 'response',
          status: 'completed',
          model: 'grok-4',
          output: [
            {
              type: 'message',
              id: 'msg_agent_2',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Roadmap synthesized from KB [1].' }]
            }
          ],
          usage: { input_tokens: 45, output_tokens: 18, total_tokens: 63 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const xaiAdapter = new XaiAdapter({ fetchFn: agentFetch })
    const stepExecutor = new AiSdkAgentModelStepExecutor({
      botRepository: ctx.botRepo,
      connectionRepository: connectionRepo,
      credentialVault: vault,
      registry,
      xaiAdapter
    })

    const toolRegistry = new ToolRegistry({
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo
    })
    const searchTool: AgentTool = {
      name: 'search_knowledge_base',
      description: 'Search indexed documents in active KB',
      schema: z.object({ query: z.string() }),
      requiredPermission: 'search_knowledge_base',
      execute: async () => ({
        result: { citations: [{ citationNumber: 1, snippet: 'Phase 13 Step 13.6' }] },
        resultSummary: '1 hit'
      })
    }
    toolRegistry.register(searchTool)

    const convRepo = new ConversationRepository(ctx.db)
    const runtime = new BoundedAgentRuntime({
      botRepository: ctx.botRepo,
      knowledgeBaseRepository: ctx.kbRepo,
      agentRunRepository: new AgentRunRepository(ctx.db),
      toolEventRepository: new ToolEventRepository(ctx.db),
      toolRegistry,
      stepExecutor,
      approvalController: new ApprovalController(),
      workspaceFolderService: new WorkspaceFolderService(),
      conversationRepository: convRepo
    })

    const agentBot = new BotManagerService({
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      connectionRepo,
      db: ctx.db,
      registry,
      activeContext
    }).createBot(sessionId, {
      name: 'xAI Agent Bot',
      providerConnectionId: conn.id,
      modelId: 'grok-4',
      responsePolicy: 'general_ai_chat',
      enabledTools: ['search_knowledge_base']
    })
    const agentConv = convRepo.getOrCreate({
      botId: agentBot.id,
      knowledgeBaseId: kb.id,
      title: 'Agent Conv'
    })

    const runResult = await runtime.run({
      botId: agentBot.id,
      conversationId: agentConv.id,
      task: 'Find roadmap details.'
    })
    expect(runResult.status).toBe('completed')
    expect(runResult.finalResponse).toBe('Roadmap synthesized from KB [1].')
    // Only local function tool attached; native x_search/web_search never enabled
    const sentTools = (capturedBodies[0]?.tools as Array<Record<string, unknown>>) ?? []
    expect(sentTools).toHaveLength(1)
    expect(sentTools[0]?.type).toBe('function')
    expect(sentTools[0]?.name).toBe('search_knowledge_base')

    // Non-tool unknown dynamic model rejected cleanly before network call
    const nonToolBot = ctx.botRepo.create({
      knowledgeBaseId: kb.id,
      providerConnectionId: conn.id,
      name: 'NonTool xAI Bot',
      modelId: 'grok-dynamic-chat-only',
      toolPermissions: ['search_knowledge_base']
    })
    const nonToolConv = convRepo.getOrCreate({
      botId: nonToolBot.id,
      knowledgeBaseId: kb.id,
      title: 'NonTool Conv'
    })
    const failedRun = await runtime.run({
      botId: nonToolBot.id,
      conversationId: nonToolConv.id,
      task: 'Try calling tool'
    })
    expect(failedRun.status).toBe('failed')
    expect(failedRun.errorSummary).toMatch(/does not support tool calling/i)
  })

  it('3. preserves xAI Bots across backup export/import while resetting credentials and blocking xai- secrets', async () => {
    const kbStorageDir = path.join(ctx.tempDir, 'kb-docs')
    fs.mkdirSync(kbStorageDir, { recursive: true })
    const kb = ctx.kbRepo.create({ name: 'xAI Backup KB', description: 'Export test' })
    const conn = connectionRepo.create({
      providerId: 'xai',
      label: 'xAI Export Conn',
      credentialRef: await vault.store(xaiKeyA)
    })

    const bot = ctx.botRepo.create({
      knowledgeBaseId: kb.id,
      providerConnectionId: conn.id,
      name: 'Grok Backup Bot',
      modelId: 'grok-4',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base']
    })

    const convRepo = new ConversationRepository(ctx.db)
    const msgRepo = new MessageRepository(ctx.db)
    const conv = convRepo.getOrCreate({
      botId: bot.id,
      knowledgeBaseId: kb.id,
      title: 'Backup Thread'
    })
    msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kb.id,
      role: 'user',
      content: 'Summarize verified policy.'
    })
    msgRepo.create({
      conversationId: conv.id,
      botId: bot.id,
      knowledgeBaseId: kb.id,
      role: 'assistant',
      content: 'Verified summary.'
    })

    const storageManager = new DocumentStorageManager({ userDataPath: ctx.tempDir })
    const exportPath = path.join(ctx.tempDir, 'xai-backup.lbak')

    const exporter = new BackupExportManager({
      db: ctx.db,
      kbRepository: ctx.kbRepo,
      knowledgeSourceRepository: new KnowledgeSourceRepository(ctx.db),
      botRepository: ctx.botRepo,
      botMemoryRepository: new BotMemoryRepository(ctx.db),
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager
    })

    const exportRes = await exporter.exportKnowledgeBase(kb.id, exportPath)
    expect(exportRes.success).toBe(true)
    expect(fs.existsSync(exportPath)).toBe(true)

    // Verify xai- secret blocking in scanner & sanitizers + export block
    expect(defaultSecretScanner.scanText(xaiKeyA).hasSecret).toBe(true)
    expect(sanitizeConversationErrorMessage(`Fail ${xaiKeyA}`)).not.toContain(xaiKeyA)
    expect(sanitizeAgentErrorMessage(`Fail ${xaiKeyA}`)).not.toContain(xaiKeyA)

    ctx.botRepo.create({
      knowledgeBaseId: kb.id,
      providerConnectionId: conn.id,
      name: 'Leaky xAI Bot',
      modelId: 'grok-4',
      systemPrompt: `Leak: ${xaiKeyA}`,
      toolPermissions: []
    })
    const blockedRes = await exporter.exportKnowledgeBase(
      kb.id,
      path.join(ctx.tempDir, 'xai-blocked.lbak')
    )
    expect(blockedRes.success).toBe(false)
    expect(blockedRes.code).toBe('CREDENTIAL_LEAK_PREVENTED')

    // Verify importer restores clean export with null providerConnectionId and preserved modelId
    const targetDb = createMigratedTestDatabase()
    try {
      const targetStorage = new DocumentStorageManager({
        userDataPath: targetDb.tempDir
      })
      const importer = new BackupImportManager({
        db: targetDb.db,
        kbRepository: targetDb.kbRepo,
        knowledgeSourceRepository: new KnowledgeSourceRepository(targetDb.db),
        botRepository: targetDb.botRepo,
        botMemoryRepository: new BotMemoryRepository(targetDb.db),
        conversationRepository: new ConversationRepository(targetDb.db),
        messageRepository: new MessageRepository(targetDb.db),
        storageManager: targetStorage,
        tempBaseDir: path.join(targetDb.tempDir, 'import-staging')
      })
      const preview = await importer.selectAndPreviewArchive(exportPath)
      expect(preview.success).toBe(true)
      const importRes = await importer.executeImport({
        sessionId: preview.preview!.sessionId,
        strategy: 'new'
      })
      expect(importRes.success).toBe(true)
      const importedBots = targetDb.botRepo.listByKnowledgeBase(importRes.knowledgeBaseId!)
      expect(importedBots).toHaveLength(1)
      expect(importedBots[0].modelId).toBe('grok-4')
      expect(importedBots[0].providerConnectionId).toBeNull()
    } finally {
      targetDb.cleanup()
    }

    // IPC error sanitizers block xai- secrets cleanly
    expect(sanitizeConversationErrorMessage(`Failed with ${xaiKeyA}`)).not.toContain(xaiKeyA)
    expect(sanitizeAgentErrorMessage(`Agent failed with ${xaiKeyB}`)).not.toContain(xaiKeyB)
  }, 20_000)
})
