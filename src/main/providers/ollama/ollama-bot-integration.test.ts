import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../../database/testing/test-database'
import { ProviderConnectionRepository } from '../../database/repositories/provider-connection-repository'
import { KnowledgeBaseRepository } from '../../database/repositories/knowledge-base-repository'
import { BotRepository } from '../../database/repositories/bot-repository'
import { BotMemoryRepository } from '../../database/repositories/bot-memory-repository'
import { KnowledgeSourceRepository } from '../../database/repositories/knowledge-source-repository'
import { ConversationRepository } from '../../database/repositories/conversation-repository'
import { MessageRepository } from '../../database/repositories/message-repository'
import { AgentRunRepository } from '../../database/repositories/agent-run-repository'
import { ToolEventRepository } from '../../database/repositories/tool-event-repository'
import {
  CredentialVault,
  type ISafeStorageAdapter,
  type LinuxStorageBackend,
  type SafeStorageDecryptionResult
} from '../../security/credential-vault'
import { ProviderRegistry } from '../provider-registry'
import { ProviderManagerService } from '../provider-manager/provider-manager-service'
import { OllamaAdapter } from './ollama-adapter'
import { ActiveWorkspaceContext } from '../../services/active-workspace-context'
import { BotManagerService } from '../../services/bot-manager'
import { BotRagService } from '../../services/bot-rag-service'
import { ConversationService } from '../../services/conversation-service'
import { ConversationExecutionService } from '../../services/conversation-execution-service'
import { ConversationPersistenceService } from '../../services/conversation-persistence-service'
import { ConversationTurnService } from '../../services/conversation-turn-service'
import { AiSdkAgentModelStepExecutor } from '../../agents/ai-sdk-agent-model-step-executor'
import { BoundedAgentRuntime } from '../../services/bounded-agent-runtime'
import { AgentTaskService } from '../../services/agent-task-service'
import { ToolRegistry } from '../../tools/tool-registry'
import { SearchKnowledgeBaseTool } from '../../tools/knowledge-base/search-knowledge-base-tool'
import { ApprovalController } from '../../services/approval-controller'
import { WorkspaceFolderService } from '../../services/workspace-folder-service'
import { DocumentStorageManager } from '../../documents/document-storage-manager'
import { BackupExportManager } from '../../services/backup-export-manager'
import { BackupImportManager } from '../../services/backup-import-manager'
import { DocumentIngestionService } from '../../documents/ingestion/document-ingestion-service'
import type { ProviderAdapter } from '../types'

class TestSafeStorageAdapter implements ISafeStorageAdapter {
  private key = crypto.randomBytes(32)
  public async isAsyncEncryptionAvailable(): Promise<boolean> {
    return true
  }
  public async encryptStringAsync(plainText: string): Promise<Buffer> {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([iv, tag, encrypted])
  }
  public async decryptStringAsync(encrypted: Buffer): Promise<SafeStorageDecryptionResult> {
    const iv = encrypted.subarray(0, 12)
    const tag = encrypted.subarray(12, 28)
    const data = encrypted.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv)
    decipher.setAuthTag(tag)
    return {
      result: Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'),
      shouldReEncrypt: false
    }
  }
  public isEncryptionAvailable(): boolean {
    return true
  }
  public encryptString(plainText: string): Buffer {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([iv, tag, encrypted])
  }
  public decryptString(encrypted: Buffer): string {
    const iv = encrypted.subarray(0, 12)
    const tag = encrypted.subarray(12, 28)
    const data = encrypted.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  }
  public getSelectedStorageBackend(): LinuxStorageBackend {
    return 'gnome_libsecret'
  }
}

describe('Bot-Level Local AI Integration (Phase 14 Step 14.6)', () => {
  let dbContext: MigratedTestDatabaseContext
  let tempVaultDir: string
  let tempStorageDir: string
  let vault: CredentialVault
  let connectionRepo: ProviderConnectionRepository
  let registry: ProviderRegistry
  let server: http.Server
  let baseURL: string
  let installedModels: Array<{ name: string; size: number; capabilities: string[] }>
  let chatModelsSeen: string[]
  let serverDown: boolean

  beforeEach(async () => {
    dbContext = createMigratedTestDatabase()
    tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'step146-vault-'))
    tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'step146-storage-'))
    vault = new CredentialVault({
      vaultDir: tempVaultDir,
      safeStorage: new TestSafeStorageAdapter(),
      platform: 'linux'
    })
    connectionRepo = new ProviderConnectionRepository(dbContext.db)
    registry = new ProviderRegistry()

    installedModels = [
      { name: 'qwen3.5:4b', size: 3_324_000_000, capabilities: ['completion', 'tools', 'vision'] },
      { name: 'chat-only:3b', size: 2_000_000_000, capabilities: ['completion'] },
      { name: 'nomic-embed-text:latest', size: 274_000_000, capabilities: ['embedding'] }
    ]
    chatModelsSeen = []
    serverDown = false

    server = http.createServer((req, res) => {
      if (serverDown) {
        req.socket.destroy()
        return
      }
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (req.url === '/api/version') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ version: '0.40.21' }))
          return
        }
        if (req.url === '/api/tags') {
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              models: installedModels.map((m) => ({
                name: m.name,
                model: m.name,
                size: m.size,
                details: { family: 'qwen35', parameter_size: '4.2B', quantization_level: 'Q4_K_M' }
              }))
            })
          )
          return
        }
        if (req.url === '/api/show') {
          const parsed = JSON.parse(body) as { model: string }
          const match = installedModels.find((m) => m.name === parsed.model)
          if (!match) {
            res.statusCode = 404
            res.end(JSON.stringify({ error: `model '${parsed.model}' not found` }))
            return
          }
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              details: { family: 'qwen35', parameter_size: '4.2B', quantization_level: 'Q4_K_M' },
              model_info: { 'qwen35.context_length': 32768 },
              capabilities: match.capabilities
            })
          )
          return
        }
        if (req.url === '/api/chat') {
          const parsed = JSON.parse(body) as {
            model: string
            stream?: boolean
            tools?: unknown[]
            messages?: Array<{ role: string; content: string }>
          }
          chatModelsSeen.push(parsed.model)

          if (parsed.stream === false) {
            const hasTools = Array.isArray(parsed.tools) && parsed.tools.length > 0
            const hasToolResult = parsed.messages?.some((m) => m.role === 'tool')
            res.setHeader('Content-Type', 'application/json')
            if (hasTools && !hasToolResult) {
              res.end(
                JSON.stringify({
                  model: parsed.model,
                  done: true,
                  done_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        function: {
                          name: 'search_knowledge_base',
                          arguments: { query: 'local policy' }
                        }
                      }
                    ]
                  },
                  prompt_eval_count: 20,
                  eval_count: 10
                })
              )
              return
            }
            res.end(
              JSON.stringify({
                model: parsed.model,
                done: true,
                done_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: `Verified answer from ${parsed.model} [1].`
                },
                prompt_eval_count: 25,
                eval_count: 12
              })
            )
            return
          }

          res.setHeader('Content-Type', 'application/x-ndjson')
          res.write(
            JSON.stringify({
              model: parsed.model,
              done: false,
              message: { role: 'assistant', content: `Hello from ` }
            }) + '\n'
          )
          res.write(
            JSON.stringify({
              model: parsed.model,
              done: true,
              done_reason: 'stop',
              message: { role: 'assistant', content: `${parsed.model}!` },
              prompt_eval_count: 18,
              eval_count: 7
            }) + '\n'
          )
          res.end()
          return
        }
        res.statusCode = 404
        res.end()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    baseURL = `http://127.0.0.1:${addr.port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    dbContext.cleanup()
    fs.rmSync(tempVaultDir, { recursive: true, force: true })
    fs.rmSync(tempStorageDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('1. Bot-specific model isolation, non-chat model rejection, RAG policies, streaming cancellation & zero cloud fallback', async () => {
    const mockOpenAi: ProviderAdapter = {
      providerId: 'openai',
      testConnection: vi
        .fn()
        .mockResolvedValue({ success: true, latencyMs: 5, testedModelId: 'gpt-6-luna' }),
      generateText: vi.fn(),
      streamText: vi.fn()
    }

    const ollamaAdapter = new OllamaAdapter({ baseURL })
    const providerManager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry,
      adapters: { ollama: ollamaAdapter, openai: mockOpenAi }
    })

    const ollamaConn = await providerManager.createConnection({
      providerId: 'ollama',
      label: 'Local AI',
      endpointUrl: baseURL
    })
    const cloudConn = await providerManager.createConnection({
      providerId: 'openai',
      label: 'Work OpenAI',
      apiKey: 'sk-proj-step146testkey1234567890'
    })

    await providerManager.refreshOllamaModelsIfConnected(ollamaConn.id)

    const kbRepo = new KnowledgeBaseRepository(dbContext.db)
    const botRepo = new BotRepository(dbContext.db)
    const convRepo = new ConversationRepository(dbContext.db)
    const msgRepo = new MessageRepository(dbContext.db)
    const activeCtx = new ActiveWorkspaceContext(kbRepo)
    const kb = kbRepo.create({ name: 'Local Policy KB', description: 'KB docs' })
    activeCtx.activateWorkspace(1, kb.id)

    const botManager = new BotManagerService({
      botRepo,
      kbRepo,
      connectionRepo,
      conversationRepo: convRepo,
      db: dbContext.db,
      registry,
      activeContext: activeCtx
    })

    // Non-chat embedding model must be rejected cleanly
    expect(() =>
      botManager.createBot(1, {
        name: 'Bad Embedding Bot',
        providerConnectionId: ollamaConn.id,
        modelId: 'nomic-embed-text:latest'
      })
    ).toThrow(/does not support chat completions/i)

    // Create two distinct Ollama Bots using different models + one sibling Cloud Bot
    const botA = botManager.createBot(1, {
      name: 'Bot Strict Local',
      providerConnectionId: ollamaConn.id,
      modelId: 'qwen3.5:4b',
      responsePolicy: 'strict_kb_only'
    })
    const botB = botManager.createBot(1, {
      name: 'Bot General Local',
      providerConnectionId: ollamaConn.id,
      modelId: 'chat-only:3b',
      responsePolicy: 'general_ai_chat'
    })
    const cloudBot = botManager.createBot(1, {
      name: 'Cloud Sibling',
      providerConnectionId: cloudConn.id,
      modelId: 'gpt-6-luna',
      responsePolicy: 'balanced_kb_first'
    })

    // Verify ingested KB document flows strictly to local Ollama model
    const sourceRepo = new KnowledgeSourceRepository(dbContext.db)
    const storageMgr = new DocumentStorageManager({ userDataPath: tempStorageDir })
    const ingestService = new DocumentIngestionService({
      db: dbContext.db,
      sourceRepository: sourceRepo,
      storageManager: storageMgr
    })
    const sampleDoc = path.join(tempStorageDir, 'local-policy.txt')
    fs.writeFileSync(sampleDoc, 'Orbit strict local policy: Data never leaves your device.', 'utf8')
    await ingestService.ingest({ knowledgeBaseId: kb.id, filePath: sampleDoc })

    const convSvc = new ConversationService({
      db: dbContext.db,
      activeWorkspaceContext: activeCtx,
      registry
    })
    const execSvc = new ConversationExecutionService(providerManager)
    const persistSvc = new ConversationPersistenceService({
      db: dbContext.db,
      conversationRepo: convRepo,
      messageRepo: msgRepo
    })
    const turnSvc = new ConversationTurnService({
      db: dbContext.db,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      activeWorkspaceContext: activeCtx,
      conversationService: convSvc,
      executionService: execSvc,
      persistenceService: persistSvc
    })

    // Bot B (`general_ai_chat` with `chat-only:3b`) streams using its own model ID
    const convB = convRepo.getByBotId(botB.id, kb.id)!
    const streamB = turnSvc.sendMessage(1, { conversationId: convB.id, content: 'Say hello' })
    const deltas: string[] = []
    for await (const ev of streamB) {
      if (ev.type === 'text_delta') deltas.push(ev.textDelta)
    }
    const resB = await streamB.getResult()
    expect(deltas.join('')).toBe('Hello from chat-only:3b!')
    expect(resB.assistantMessage.content).toContain('chat-only:3b')

    // Bot A (`strict_kb_only`) refuses when KB has no matching evidence, and Cloud Bot stays completely untouched
    const convA = convRepo.getByBotId(botA.id, kb.id)!
    const streamStrictRefuse = turnSvc.sendMessage(1, {
      conversationId: convA.id,
      content: 'zxqymn nonmatching quantum unicorn query'
    })
    for await (const ev of streamStrictRefuse) {
      void ev
    }
    const refuseRes = await streamStrictRefuse.getResult()
    expect(refuseRes.assistantMessage.content.toLowerCase()).toContain('could not find')

    // Pre-abort triggers OPERATION_ABORTED cleanly
    const abortCtrl = new AbortController()
    abortCtrl.abort()
    expect(() =>
      turnSvc.sendMessage(
        1,
        { conversationId: convA.id, content: 'Will abort' },
        { abortSignal: abortCtrl.signal }
      )
    ).toThrow()

    // Stop server -> local Bot fails with error and ZERO cloud calls occur
    serverDown = true
    const streamErr = turnSvc.sendMessage(1, { conversationId: convA.id, content: 'local policy' })
    for await (const ev of streamErr) {
      void ev
    }
    await expect(streamErr.getResult()).rejects.toThrow()
    expect(mockOpenAi.streamText).not.toHaveBeenCalled()
    expect(mockOpenAi.generateText).not.toHaveBeenCalled()

    // Verify Cloud sibling config was never altered
    expect(botRepo.getById(cloudBot.id, kb.id)?.providerConnectionId).toBe(cloudConn.id)
    expect(chatModelsSeen).toEqual(['chat-only:3b'])
  })

  it('2. Agent runtime executes tool-capable Ollama Bot without credentials, rejects non-tool models clearly, and blocks unsupported vision', async () => {
    const ollamaAdapter = new OllamaAdapter({ baseURL })
    const providerManager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry,
      adapters: { ollama: ollamaAdapter }
    })
    const ollamaConn = await providerManager.createConnection({
      providerId: 'ollama',
      label: 'Local AI',
      endpointUrl: baseURL
    })
    await providerManager.refreshOllamaModelsIfConnected(ollamaConn.id)

    const kbRepo = new KnowledgeBaseRepository(dbContext.db)
    const sourceRepo = new KnowledgeSourceRepository(dbContext.db)
    const botRepo = new BotRepository(dbContext.db)
    const convRepo = new ConversationRepository(dbContext.db)
    const msgRepo = new MessageRepository(dbContext.db)
    const agentRunRepo = new AgentRunRepository(dbContext.db)
    const toolEventRepo = new ToolEventRepository(dbContext.db)
    const activeCtx = new ActiveWorkspaceContext(kbRepo)
    const kb = kbRepo.create({ name: 'Agent KB', description: 'Docs' })
    activeCtx.activateWorkspace(1, kb.id)

    const storageMgr = new DocumentStorageManager({ userDataPath: tempStorageDir })
    const ingestService = new DocumentIngestionService({
      db: dbContext.db,
      sourceRepository: sourceRepo,
      storageManager: storageMgr
    })
    const docPath = path.join(tempStorageDir, 'agent-local-policy.txt')
    fs.writeFileSync(docPath, 'Local policy summary: All agent evidence stays local.', 'utf8')
    await ingestService.ingest({ knowledgeBaseId: kb.id, filePath: docPath })

    const toolBot = botRepo.create({
      knowledgeBaseId: kb.id,
      providerConnectionId: ollamaConn.id,
      name: 'Tool Local Bot',
      modelId: 'qwen3.5:4b',
      toolPermissions: ['search_knowledge_base']
    })
    const toolConv = convRepo.getOrCreate({
      botId: toolBot.id,
      knowledgeBaseId: kb.id,
      title: 'Chat'
    })

    const chatOnlyBot = botRepo.create({
      knowledgeBaseId: kb.id,
      providerConnectionId: ollamaConn.id,
      name: 'No-Tools Local Bot',
      modelId: 'chat-only:3b',
      toolPermissions: ['search_knowledge_base']
    })
    const chatOnlyConv = convRepo.getOrCreate({
      botId: chatOnlyBot.id,
      knowledgeBaseId: kb.id,
      title: 'Chat Only'
    })

    const ragService = new BotRagService({
      db: dbContext.db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo
    })
    const toolRegistry = new ToolRegistry({
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo
    })
    toolRegistry.register(new SearchKnowledgeBaseTool(ragService))

    const stepExecutor = new AiSdkAgentModelStepExecutor({
      botRepository: botRepo,
      connectionRepository: connectionRepo,
      credentialVault: vault,
      registry,
      adapterResolver: (id) => providerManager.resolveAdapter(id)
    })

    const runtime = new BoundedAgentRuntime({
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      agentRunRepository: agentRunRepo,
      toolEventRepository: toolEventRepo,
      toolRegistry,
      stepExecutor,
      approvalController: new ApprovalController(),
      workspaceFolderService: new WorkspaceFolderService(),
      conversationRepository: convRepo
    })

    const agentTaskSvc = new AgentTaskService({
      botRepository: botRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      knowledgeBaseRepository: kbRepo,
      providerConnectionRepository: connectionRepo,
      credentialVault: vault,
      boundedAgentRuntime: runtime,
      toolRegistry,
      approvalController: new ApprovalController(),
      workspaceFolderService: new WorkspaceFolderService(),
      activeWorkspaceContext: activeCtx,
      registry
    })

    // A) Non-tool local model fails clearly without crashing credentials check
    await expect(
      agentTaskSvc.dispatchTask(1, {
        botId: chatOnlyBot.id,
        conversationId: chatOnlyConv.id,
        taskContent: 'Search local policy'
      })
    ).rejects.toThrow(/does not support native tool calling/i)

    // B) Tool-capable Ollama model runs full Agent task without credentialRef!
    const outcome = await agentTaskSvc.dispatchTask(1, {
      botId: toolBot.id,
      conversationId: toolConv.id,
      taskContent: 'Search local policy'
    })
    expect(outcome.success).toBe(true)
    expect(outcome.finalResponse).toContain('qwen3.5:4b')

    // C) Vision capability guard rejects sending image inputs to non-vision local model
    await expect(
      ollamaAdapter.generateText('', {
        modelId: 'chat-only:3b',
        connectionId: ollamaConn.id,
        endpointUrl: baseURL,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What is in this image?' },
              { type: 'image', data: 'aGVsbG8=', mediaType: 'image/png' }
            ]
          }
        ]
      })
    ).rejects.toThrow(/vision\/image input support/i)
  })

  it('3. persists Ollama Bot config across backup export/import cleanly while enforcing disconnected import security', async () => {
    const kbRepo = new KnowledgeBaseRepository(dbContext.db)
    const botRepo = new BotRepository(dbContext.db)
    const memRepo = new BotMemoryRepository(dbContext.db)
    const sourceRepo = new KnowledgeSourceRepository(dbContext.db)
    const convRepo = new ConversationRepository(dbContext.db)
    const msgRepo = new MessageRepository(dbContext.db)
    const storageMgr = new DocumentStorageManager({ userDataPath: tempStorageDir })

    const ollamaConn = connectionRepo.create({
      providerId: 'ollama',
      label: 'Local AI (Ollama)',
      authMode: 'none',
      credentialRef: null,
      endpointUrl: baseURL,
      status: 'active'
    })
    const kb = kbRepo.create({ name: 'Portable Local KB', description: 'Export test' })
    const localBot = botRepo.create({
      knowledgeBaseId: kb.id,
      providerConnectionId: ollamaConn.id,
      name: 'Portable Ollama Bot',
      modelId: 'qwen3.5:4b',
      systemPrompt: 'Summarize cleanly.',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base']
    })

    const archivePath = path.join(tempStorageDir, 'portable-ollama.voyaro-kb.zip')
    const exportMgr = new BackupExportManager({
      db: dbContext.db,
      kbRepository: kbRepo,
      botRepository: botRepo,
      botMemoryRepository: memRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager: storageMgr,
      appVersion: '1.0.0',
      showSaveDialog: async () => ({ canceled: false, filePath: archivePath })
    })

    const exportRes = await exportMgr.exportKnowledgeBase(kb.id, archivePath)
    expect(exportRes.success).toBe(true)

    const importMgr = new BackupImportManager({
      db: dbContext.db,
      kbRepository: kbRepo,
      botRepository: botRepo,
      botMemoryRepository: memRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager: storageMgr,
      tempBaseDir: tempStorageDir
    })
    const preview = await importMgr.selectAndPreviewArchive(archivePath)
    expect(preview.success).toBe(true)

    const importRes = await importMgr.executeImport({
      sessionId: preview.preview!.sessionId,
      strategy: 'new'
    })
    expect(importRes.success).toBe(true)

    const restoredBots = botRepo.listByKnowledgeBase(importRes.knowledgeBaseId!)
    expect(restoredBots.length).toBe(1)
    expect(restoredBots[0].name).toBe('Portable Ollama Bot')
    expect(restoredBots[0].modelId).toBe(localBot.modelId)
    expect(restoredBots[0].responsePolicy).toBe('strict_kb_only')
    // Mandatory import security invariant preserves disconnected state until user attaches local/cloud connection
    expect(restoredBots[0].providerConnectionId).toBeNull()

    // Deleting a model externally then running refreshOllamaModelsIfConnected purges stale cache cleanly
    installedModels = installedModels.filter((m) => m.name !== 'qwen3.5:4b')
    const adapter = new OllamaAdapter({ baseURL })
    const providerMgr = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry,
      adapters: { ollama: adapter }
    })
    await providerMgr.refreshOllamaModelsIfConnected(ollamaConn.id)
    expect(registry.getModel('ollama', 'qwen3.5:4b', ollamaConn.id)).toBeNull()
  })
})
