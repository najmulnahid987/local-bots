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
import { KnowledgeSourceRepository } from '../../database/repositories/knowledge-source-repository'
import { ConversationRepository } from '../../database/repositories/conversation-repository'
import { MessageRepository } from '../../database/repositories/message-repository'
import { AiSdkAgentModelStepExecutor } from '../../agents/ai-sdk-agent-model-step-executor'
import {
  createConnectionIpcSchema,
  testDraftConnectionIpcSchema,
  validateIpcPayload
} from '../../ipc/provider-validation'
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
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    return { result: decrypted, shouldReEncrypt: false }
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

describe('Ollama Provider End-to-End Integration (Phase 14 Step 14.1)', () => {
  let dbContext: MigratedTestDatabaseContext
  let tempVaultDir: string
  let vault: CredentialVault
  let connectionRepo: ProviderConnectionRepository
  let registry: ProviderRegistry
  let server: http.Server
  let baseURL: string
  let installedModels: Array<{ name: string; size: number; capabilities: string[] }>
  let chatShouldFail = false
  let capturedPrompts: string[] = []

  beforeEach(async () => {
    dbContext = createMigratedTestDatabase()
    tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-e2e-vault-'))
    vault = new CredentialVault({
      vaultDir: tempVaultDir,
      safeStorage: new TestSafeStorageAdapter(),
      platform: 'linux'
    })
    connectionRepo = new ProviderConnectionRepository(dbContext.db)
    registry = new ProviderRegistry()

    installedModels = [
      { name: 'llama3.2:latest', size: 2_000_000_000, capabilities: ['completion'] },
      { name: 'qwen2.5-coder:7b', size: 4_500_000_000, capabilities: ['completion', 'tools'] }
    ]
    chatShouldFail = false
    capturedPrompts = []

    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (req.url === '/api/version') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ version: '0.5.7' }))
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
                details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' }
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
              details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
              model_info: { 'llama.context_length': 32768 },
              capabilities: match.capabilities
            })
          )
          return
        }
        if (req.url === '/api/chat') {
          if (chatShouldFail) {
            res.statusCode = 500
            res.end(JSON.stringify({ error: 'local runtime failure' }))
            return
          }
          const parsed = JSON.parse(body) as {
            model: string
            stream: boolean
            messages: Array<{ role: string; content: string }>
          }
          capturedPrompts.push(JSON.stringify(parsed.messages))
          if (parsed.stream) {
            res.setHeader('Content-Type', 'application/x-ndjson')
            res.write(
              JSON.stringify({
                model: parsed.model,
                message: { role: 'assistant', content: 'Local KB answer [1].' },
                done: false
              }) + '\n'
            )
            res.end(
              JSON.stringify({
                model: parsed.model,
                message: { role: 'assistant', content: '' },
                done: true,
                done_reason: 'stop',
                prompt_eval_count: 25,
                eval_count: 10
              }) + '\n'
            )
          } else {
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                model: parsed.model,
                message: { role: 'assistant', content: 'Agent reply.' },
                done: true,
                done_reason: 'stop',
                prompt_eval_count: 20,
                eval_count: 5
              })
            )
          }
          return
        }
        res.statusCode = 404
        res.end('{}')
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
  })

  it('1. creates credential-free Ollama connection, preserves zero vault files, and refreshes models dynamically', async () => {
    const cloudSpy = vi.fn()
    const mockOpenAI: ProviderAdapter = {
      providerId: 'openai',
      testConnection: cloudSpy,
      generateText: cloudSpy,
      streamText: async function* () {
        cloudSpy()
        yield { type: 'text-delta', textDelta: '' }
      }
    }

    const manager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry,
      adapters: {
        openai: mockOpenAI,
        ollama: new OllamaAdapter({ baseURL })
      }
    })

    const recon = await manager.initialize()
    expect(recon.missingCredentialConnectionsMarkedError).toBe(0)

    const created = await manager.createConnection({
      providerId: 'ollama',
      label: 'Local Ollama',
      endpointUrl: baseURL
    })

    expect(created.providerId).toBe('ollama')
    expect(created.authMode).toBe('none')
    expect(created.hasCredential).toBe(false)
    expect(created.status).toBe('active')
    expect(created.endpointUrl).toBe(baseURL)
    expect(created.availableModels).toEqual(['llama3.2:latest', 'qwen2.5-coder:7b'])

    // Zero vault files created for Ollama
    expect(await vault.listStoredCredentialRefs()).toEqual([])

    // Re-running startup reconciliation must keep Ollama active and untouched
    const recon2 = await manager.initialize()
    expect(recon2.missingCredentialConnectionsMarkedError).toBe(0)
    expect(manager.getConnection(created.id)?.status).toBe('active')

    // Reject replaceCredential on Ollama
    await expect(manager.replaceCredential(created.id, 'sk-fake')).rejects.toThrow(
      /does not use API credentials/i
    )

    // External deletion & installation outside Orbit immediately reflects via getAvailableModels
    installedModels = [{ name: 'mistral:7b', size: 4_100_000_000, capabilities: ['completion'] }]
    const refreshed = await manager.getAvailableModels(created.id)
    expect(refreshed.map((m) => m.id)).toEqual(['mistral:7b'])
    expect(cloudSpy).not.toHaveBeenCalled()
  })

  it('2. executes KB-grounded conversation turn strictly over local Ollama without cloud fallback on error', async () => {
    const cloudSpy = vi.fn()
    const mockOpenAI: ProviderAdapter = {
      providerId: 'openai',
      testConnection: cloudSpy,
      generateText: cloudSpy,
      streamText: async function* () {
        cloudSpy()
        yield { type: 'text-delta', textDelta: '' }
      }
    }

    const manager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry,
      adapters: {
        openai: mockOpenAI,
        ollama: new OllamaAdapter({ baseURL })
      }
    })

    const conn = await manager.createConnection({
      providerId: 'ollama',
      label: 'Local Ollama',
      endpointUrl: baseURL
    })

    const kb = dbContext.kbRepo.create({ name: 'Private Local KB', description: 'Local data' })
    const sourceRepo = new KnowledgeSourceRepository(dbContext.db)
    const srcId = crypto.randomUUID()
    sourceRepo.create({
      id: srcId,
      knowledge_base_id: kb.id,
      file_name: 'local-notes.md',
      original_file_name: 'local-notes.md',
      relative_file_path: 'originals/local-notes.md',
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 120,
      content_hash: 'a'.repeat(64),
      indexing_status: 'completed'
    })
    sourceRepo.insertChunks([
      {
        id: crypto.randomUUID(),
        knowledge_base_id: kb.id,
        source_id: srcId,
        chunk_index: 0,
        content: 'Project Orbit stores all local inference requests on loopback port 11434.',
        page_number: null,
        token_count: 14,
        metadata_json: '{}'
      }
    ])

    const activeContext = new ActiveWorkspaceContext({ kbRepo: dbContext.kbRepo })
    activeContext.activateWorkspace('session-1', kb.id)

    const convRepo = new ConversationRepository(dbContext.db)
    const msgRepo = new MessageRepository(dbContext.db)
    const botManager = new BotManagerService({
      botRepo: dbContext.botRepo,
      kbRepo: dbContext.kbRepo,
      connectionRepo,
      conversationRepo: convRepo,
      db: dbContext.db,
      registry,
      activeContext
    })

    const bot = botManager.createBot('session-1', {
      name: 'Local Analyst',
      modelId: 'llama3.2:latest',
      providerConnectionId: conn.id,
      systemPrompt: 'Cite sources.',
      responsePolicy: 'balanced_kb_first',
      enabledTools: []
    })

    const conv = convRepo.getOrCreate({
      botId: bot.id,
      knowledgeBaseId: kb.id,
      title: 'Local Chat'
    })

    const turnService = new ConversationTurnService({
      conversationService: new ConversationService({
        activeWorkspaceContext: activeContext,
        botRepo: dbContext.botRepo,
        conversationRepo: convRepo,
        messageRepo: msgRepo,
        providerConnectionRepo: connectionRepo,
        registry,
        botRagService: new BotRagService({
          db: dbContext.db,
          botRepository: dbContext.botRepo,
          knowledgeSourceRepository: sourceRepo
        })
      }),
      executionService: new ConversationExecutionService({ providerManagerService: manager }),
      persistenceService: new ConversationPersistenceService({
        db: dbContext.db,
        conversationRepo: convRepo,
        messageRepo: msgRepo
      }),
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      activeWorkspaceContext: activeContext
    })

    const stream = turnService.sendMessage('session-1', {
      conversationId: conv.id,
      content: 'Where does Project Orbit send local inference?'
    })

    const events: string[] = []
    for await (const ev of stream) {
      events.push(ev.type)
    }
    const turnResult = await stream.getResult()
    expect(events).toEqual(['text_delta', 'finish'])
    expect(turnResult.assistantMessage.content).toContain('Local KB answer')
    expect(capturedPrompts[0]).toContain('loopback port 11434')
    expect(cloudSpy).not.toHaveBeenCalled()

    // Simulate failure: must return error without falling back to cloud adapter
    chatShouldFail = true
    const failedStream = turnService.sendMessage('session-1', {
      conversationId: conv.id,
      content: 'Follow up question'
    })
    const failEvents: Array<{ type: string }> = []
    for await (const ev of failedStream) {
      failEvents.push(ev)
    }
    await expect(failedStream.getResult()).rejects.toThrow()
    expect(failEvents.some((e) => e.type === 'error')).toBe(true)
    expect(cloudSpy).not.toHaveBeenCalled()
  })

  it('3. enforces capability checks in Agent step executor and strict IPC validation boundaries', async () => {
    const manager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry,
      adapters: { ollama: new OllamaAdapter({ baseURL }) }
    })

    const conn = await manager.createConnection({
      providerId: 'ollama',
      label: 'Local Ollama',
      endpointUrl: baseURL
    })

    const kb = dbContext.kbRepo.create({ name: 'Agent KB', description: 'desc' })
    const nonToolBot = dbContext.botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'No Tools Bot',
      modelId: 'llama3.2:latest',
      providerConnectionId: conn.id
    })

    const executor = new AiSdkAgentModelStepExecutor({
      botRepository: dbContext.botRepo,
      connectionRepository: connectionRepo,
      credentialVault: vault,
      registry,
      ollamaAdapter: new OllamaAdapter({ baseURL })
    })

    await expect(
      executor.executeStep({
        agentRunId: crypto.randomUUID(),
        botId: nonToolBot.id,
        knowledgeBaseId: kb.id,
        selectedModel: 'llama3.2:latest',
        history: [{ role: 'user', content: 'Find files' }],
        tools: [
          {
            name: 'search_knowledge_base',
            description: 'Search KB',
            parameters: { type: 'object', properties: {} }
          }
        ]
      })
    ).rejects.toThrow(/does not support tool calling/i)

    // Tool-capable Ollama model proceeds cleanly without Vault retrieval
    const toolBot = dbContext.botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Tool Bot',
      modelId: 'qwen2.5-coder:7b',
      providerConnectionId: conn.id
    })
    const stepRes = await executor.executeStep({
      agentRunId: crypto.randomUUID(),
      botId: toolBot.id,
      knowledgeBaseId: kb.id,
      selectedModel: 'qwen2.5-coder:7b',
      history: [{ role: 'user', content: 'Say ok' }],
      tools: [
        {
          name: 'search_knowledge_base',
          description: 'Search KB',
          parameters: { type: 'object', properties: {} }
        }
      ]
    })
    expect(stepRes.type).toBe('final')
    if (stepRes.type === 'final') {
      expect(stepRes.content).toBe('Agent reply.')
    }

    // IPC validation enforces strict loopback & forbids fake API keys or cloud HTTP overrides
    expect(() =>
      validateIpcPayload(testDraftConnectionIpcSchema, {
        providerId: 'ollama',
        endpointUrl: 'http://192.168.1.50:11434'
      })
    ).toThrow()

    expect(() =>
      validateIpcPayload(createConnectionIpcSchema, {
        providerId: 'ollama',
        label: 'Local',
        apiKey: 'fake-key'
      })
    ).toThrow()

    expect(() =>
      validateIpcPayload(createConnectionIpcSchema, {
        providerId: 'openai',
        label: 'Cloud',
        apiKey: ''
      })
    ).toThrow()
  })
})
