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
import { ConversationRepository } from '../../database/repositories/conversation-repository'
import { MessageRepository } from '../../database/repositories/message-repository'
import {
  CredentialVault,
  type ISafeStorageAdapter,
  type LinuxStorageBackend,
  type SafeStorageDecryptionResult
} from '../../security/credential-vault'
import { ProviderRegistry } from '../provider-registry'
import { ProviderManagerService } from '../provider-manager/provider-manager-service'
import type { ProviderAdapter } from '../types'
import { OllamaAdapter } from './ollama-adapter'
import { OllamaRuntimeService } from './ollama-runtime-service'
import { HardwareDetectionService } from './hardware-detection-service'
import { ModelRecommendationService } from './model-recommendation-service'
import { OllamaModelManagerService } from './ollama-model-manager-service'
import { ONBOARDING_SETTING_KEYS, OnboardingService } from './onboarding-service'
import { assertNoOllamaRedirect, validateOllamaBaseUrl } from './endpoint-security'
import type { OllamaPlatformProbe } from './platform-runtime'
import { ActiveWorkspaceContext } from '../../services/active-workspace-context'
import { BotManagerService } from '../../services/bot-manager'
import { ConversationService } from '../../services/conversation-service'
import { ConversationExecutionService } from '../../services/conversation-execution-service'
import { ConversationPersistenceService } from '../../services/conversation-persistence-service'
import { ConversationTurnService } from '../../services/conversation-turn-service'
import { registerOllamaRuntimeIpcHandlers } from '../../ipc/ollama-runtime-handlers'
import { createOllamaRuntimeApi } from '../../../preload'
import type {
  BrowserWindowLike,
  IpcSenderEventLike,
  WebContentsLike,
  WebFrameMainLike
} from '../../security'
import type { OllamaInstallationDto } from '../../../shared/ollama-runtime'

const mockIpcHandlers = new Map<
  string,
  (event: IpcSenderEventLike, ...args: unknown[]) => Promise<unknown>
>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(
      (
        channel: string,
        handler: (event: IpcSenderEventLike, ...args: unknown[]) => Promise<unknown>
      ) => {
        mockIpcHandlers.set(channel, handler)
      }
    ),
    removeHandler: vi.fn((channel: string) => {
      mockIpcHandlers.delete(channel)
    })
  },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn()
  }
}))

class TestSafeStorageAdapter implements ISafeStorageAdapter {
  private readonly key = crypto.randomBytes(32)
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
  public async decryptStringAsync(payload: Buffer): Promise<SafeStorageDecryptionResult> {
    const iv = payload.subarray(0, 12)
    const tag = payload.subarray(12, 28)
    const ciphertext = payload.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return { result: decrypted.toString('utf8'), shouldReEncrypt: false }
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
  public decryptString(payload: Buffer): string {
    const iv = payload.subarray(0, 12)
    const tag = payload.subarray(12, 28)
    const ciphertext = payload.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  }
  public getSelectedStorageBackend(): LinuxStorageBackend {
    return 'gnome_libsecret'
  }
}

function createFakeSender(valid = true): {
  win: BrowserWindowLike
  event: IpcSenderEventLike
} {
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
  const mainFrame = { url: 'http://localhost:5173/index.html#/settings' } as WebFrameMainLike
  const otherFrame = { url: 'https://evil.example/' } as WebFrameMainLike
  const webContents = { mainFrame } as unknown as WebContentsLike
  const win: BrowserWindowLike = {
    isDestroyed: () => false,
    webContents
  }
  const event: IpcSenderEventLike = {
    sender: webContents,
    senderFrame: valid ? mainFrame : otherFrame
  }
  return { win, event }
}

function startMockOllamaServer(handler: http.RequestListener): Promise<{
  server: http.Server
  url: string
}> {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({ server, url: `http://127.0.0.1:${addr.port}` })
    })
  })
}

describe('Ollama Settings Management, Endpoint Security & Coordination (Phase 14 Step 14.7)', () => {
  let ctx: MigratedTestDatabaseContext
  let vaultDir: string
  let vault: CredentialVault
  let connRepo: ProviderConnectionRepository
  let kbRepo: KnowledgeBaseRepository
  let botRepo: BotRepository
  let registry: ProviderRegistry
  let providerManager: ProviderManagerService
  let servers: http.Server[]

  const makeProbe = (installed: OllamaInstallationDto): OllamaPlatformProbe => ({
    platform: 'win32',
    detectInstallation: vi.fn().mockResolvedValue(installed),
    isProcessRunning: vi.fn().mockResolvedValue(true),
    launchInstallation: vi.fn().mockResolvedValue({ spawned: true, pid: 4242 }),
    probeHardware: vi.fn().mockResolvedValue({
      platform: 'win32',
      architecture: 'x64',
      totalMemoryBytes: 32 * 1024 ** 3,
      availableMemoryBytes: 18 * 1024 ** 3,
      cpu: { model: 'Ryzen 7', logicalCores: 16 },
      gpu: { adapters: [] },
      storage: {
        modelStoragePathStatus: 'default_location',
        locationSummary: 'C: (120 GB free)',
        freeBytes: 120 * 1024 ** 3,
        confidence: 'high'
      },
      probeWarnings: []
    })
  })

  beforeEach(async () => {
    mockIpcHandlers.clear()
    servers = []
    ctx = createMigratedTestDatabase()
    vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-147-vault-'))
    vault = new CredentialVault({
      vaultDir,
      safeStorage: new TestSafeStorageAdapter(),
      platform: 'linux'
    })
    connRepo = new ProviderConnectionRepository(ctx.db)
    kbRepo = new KnowledgeBaseRepository(ctx.db)
    botRepo = new BotRepository(ctx.db)
    registry = new ProviderRegistry()
    const mockOpenAi: ProviderAdapter = {
      providerId: 'openai',
      testConnection: vi
        .fn()
        .mockResolvedValue({ success: true, latencyMs: 5, testedModelId: 'gpt-6-luna' }),
      generateText: vi.fn(),
      streamText: vi.fn()
    }
    providerManager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo: connRepo,
      registry,
      adapters: { openai: mockOpenAi, ollama: new OllamaAdapter() }
    })
    await providerManager.initialize()
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    for (const s of servers) {
      await new Promise<void>((r) => s.close(() => r()))
    }
    ctx.cleanup()
    fs.rmSync(vaultDir, { recursive: true, force: true })
  })

  it('1. validates loopback-only Ollama endpoints via Main IPC, rejects remote/LAN/credential/redirect URLs, and keeps Cloud connections untouched', async () => {
    const srvA = await startMockOllamaServer((req, res) => {
      if (req.url === '/api/version') {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            models: [{ name: 'qwen3.5:4b', model: 'qwen3.5:4b', size: 3_000_000_000 }]
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            capabilities: ['completion', 'tools'],
            details: { parameter_size: '4B', quantization_level: 'Q4_K_M' }
          })
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ models: [] }))
    })
    servers.push(srvA.server)

    // Create one Cloud connection (OpenAI) and one Local Ollama connection
    const cloudConn = await providerManager.createConnection({
      providerId: 'openai',
      label: 'Work OpenAI',
      apiKey: 'sk-test-cloud-secret-12345'
    })
    const ollamaConn = await providerManager.createConnection({
      providerId: 'ollama',
      label: 'Local AI',
      endpointUrl: srvA.url
    })

    const adapter = new OllamaAdapter()
    const probe = makeProbe({
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      detail: 'Windows desktop app'
    })
    const runtimeService = new OllamaRuntimeService({
      adapter,
      providerManager,
      platformProbe: probe,
      endpointUrl: srvA.url
    })
    const hardwareService = new HardwareDetectionService({
      platformProbe: probe,
      adapter,
      endpointUrl: srvA.url
    })
    const recommendationService = new ModelRecommendationService({
      hardwareService,
      runtimeService,
      adapter,
      endpointUrl: srvA.url
    })
    const modelManagerService = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService,
      endpointUrl: srvA.url
    })
    const onboardingService = new OnboardingService({
      db: ctx.db,
      adapter,
      providerManager,
      endpointUrl: srvA.url,
      appliedMigrationVersions: [1]
    })

    const { win, event } = createFakeSender(true)
    registerOllamaRuntimeIpcHandlers(() => win, {
      runtimeService,
      hardwareService,
      recommendationService,
      onEndpointUpdated: async (validated) => {
        hardwareService.setEndpointUrl(validated)
        recommendationService.setEndpointUrl(validated)
        modelManagerService.setEndpointUrl(validated)
        onboardingService.setEndpointUrl(validated, true)
        await providerManager.updateOllamaEndpointUrl(validated)
      }
    })

    const preloadApi = createOllamaRuntimeApi({
      invoke: (channel: string, payload?: unknown) => {
        const handler = mockIpcHandlers.get(channel)
        if (!handler) throw new Error(`Missing handler ${channel}`)
        return handler(event, payload)
      },
      on: vi.fn(),
      removeListener: vi.fn()
    } as never)

    const initialCfg = await preloadApi.getEndpoint!()
    expect(initialCfg.endpointUrl).toBe(srvA.url)

    // Reject public IP, LAN IP, remote hostname, embedded credentials, subpath, HTTPS
    const invalidUrls = [
      'http://8.8.8.8:11434',
      'http://192.168.1.42:11434',
      'http://10.0.0.5:11434',
      'http://0.0.0.0:11434',
      'http://remote-ollama.example.com:11434',
      'https://127.0.0.1:11434',
      'http://user:pass@127.0.0.1:11434',
      'http://127.0.0.1:11434/api/chat'
    ]

    for (const badUrl of invalidUrls) {
      await expect(preloadApi.updateEndpoint!(badUrl)).rejects.toThrow()
      expect(runtimeService.getEndpointUrl()).toBe(srvA.url)
      expect(hardwareService.getEndpointUrl()).toBe(srvA.url)
      expect(modelManagerService.getEndpointUrl()).toBe(srvA.url)
      expect(connRepo.getById(ollamaConn.id)?.endpointUrl).toBe(srvA.url)
    }

    // Redirect rejection guard verified directly
    expect(() => assertNoOllamaRedirect({ status: 302, redirected: true })).toThrow(/redirect/i)
    expect(validateOllamaBaseUrl('http://[::1]:11434/')).toBe('http://[::1]:11434')

    // Cloud connection completely untouched
    const reloadedCloud = connRepo.getById(cloudConn.id)
    expect(reloadedCloud?.endpointUrl).toBeNull()
    expect(reloadedCloud?.authMode).toBe('api_key')

    // Dispose never throws or stops external process
    expect(() => runtimeService.dispose()).not.toThrow()
  })

  it('2. propagates validated loopback endpoint updates across Ollama services, SQLite, and Bot chat execution without invalidating Bots', async () => {
    const srvA = await startMockOllamaServer((req, res) => {
      if (req.url === '/api/version') {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            models: [{ name: 'qwen3.5:4b', model: 'qwen3.5:4b', size: 3_000_000_000 }]
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            capabilities: ['completion'],
            details: { parameter_size: '4B', quantization_level: 'Q4_K_M' }
          })
        )
        return
      }
      res.writeHead(404).end()
    })

    let srvBChatCalls = 0
    const srvB = await startMockOllamaServer((req, res) => {
      if (req.url === '/api/version') {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ version: '0.40.22' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            models: [{ name: 'qwen3.5:4b', model: 'qwen3.5:4b', size: 3_000_000_000 }]
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            capabilities: ['completion'],
            details: { parameter_size: '4B', quantization_level: 'Q4_K_M' }
          })
        )
        return
      }
      if (req.url === '/api/chat') {
        srvBChatCalls += 1
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        res.end(
          JSON.stringify({
            model: 'qwen3.5:4b',
            message: { role: 'assistant', content: 'Updated endpoint OK.' },
            done: true,
            prompt_eval_count: 10,
            eval_count: 4
          }) + '\n'
        )
        return
      }
      res.writeHead(404).end()
    })
    servers.push(srvA.server, srvB.server)

    const ollamaConn = await providerManager.createConnection({
      providerId: 'ollama',
      label: 'Local AI',
      endpointUrl: srvA.url
    })
    const kb = kbRepo.create({ name: 'Local Endpoint KB' })
    const convRepo = new ConversationRepository(ctx.db)
    const activeCtx = new ActiveWorkspaceContext(kbRepo)
    activeCtx.activateWorkspace(1, kb.id)
    const botMgr = new BotManagerService({
      db: ctx.db,
      botRepo,
      kbRepo,
      connectionRepo: connRepo,
      conversationRepo: convRepo,
      registry,
      activeContext: activeCtx
    })
    const bot = botMgr.createBot(1, {
      name: 'Endpoint Test Bot',
      providerConnectionId: ollamaConn.id,
      modelId: 'qwen3.5:4b',
      responsePolicy: 'general_ai_chat'
    })

    const adapter = new OllamaAdapter()
    const probe = makeProbe({
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      detail: 'Windows desktop app'
    })
    const runtimeService = new OllamaRuntimeService({
      adapter,
      providerManager,
      platformProbe: probe,
      endpointUrl: srvA.url
    })
    const hardwareService = new HardwareDetectionService({
      platformProbe: probe,
      adapter,
      endpointUrl: srvA.url
    })
    const recommendationService = new ModelRecommendationService({
      hardwareService,
      runtimeService,
      adapter,
      endpointUrl: srvA.url
    })
    const modelManagerService = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService,
      endpointUrl: srvA.url,
      listBotsReferencingModel: (id) =>
        botRepo
          .listByKnowledgeBase(kb.id)
          .filter((b) => b.modelId === id)
          .map((b) => ({
            botId: b.id,
            botName: b.name,
            knowledgeBaseId: kb.id,
            status: b.status
          }))
    })
    const onboardingService = new OnboardingService({
      db: ctx.db,
      adapter,
      providerManager,
      endpointUrl: srvA.url,
      appliedMigrationVersions: [1]
    })

    const { win, event } = createFakeSender(true)
    registerOllamaRuntimeIpcHandlers(() => win, {
      runtimeService,
      hardwareService,
      recommendationService,
      onEndpointUpdated: async (validated) => {
        hardwareService.setEndpointUrl(validated)
        recommendationService.setEndpointUrl(validated)
        modelManagerService.setEndpointUrl(validated)
        onboardingService.setEndpointUrl(validated, true)
        await providerManager.updateOllamaEndpointUrl(validated)
      }
    })

    const preloadApi = createOllamaRuntimeApi({
      invoke: (channel: string, payload?: unknown) => mockIpcHandlers.get(channel)!(event, payload),
      on: vi.fn(),
      removeListener: vi.fn()
    } as never)

    // Update endpoint to srvB (same port in loopback form)
    const updated = await preloadApi.updateEndpoint!(srvB.url)
    expect(updated.success).toBe(true)
    expect(updated.endpointUrl).toBe(srvB.url)
    expect(updated.runtimeStatus.serverHealth.version).toBe('0.40.22')

    // Persisted in app_settings + provider_connections + propagated to all services
    const savedRow = ctx.db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .get(ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT) as { value: string }
    expect(savedRow.value).toBe(srvB.url)
    expect(connRepo.getById(ollamaConn.id)?.endpointUrl).toBe(srvB.url)
    expect(runtimeService.getEndpointUrl()).toBe(srvB.url)
    expect(hardwareService.getEndpointUrl()).toBe(srvB.url)
    expect(recommendationService.getEndpointUrl()).toBe(srvB.url)
    expect(modelManagerService.getEndpointUrl()).toBe(srvB.url)
    expect(onboardingService.getEndpointUrl()).toBe(srvB.url)

    // Bot configuration remains untouched and executes against srvB
    const botAfter = botRepo.getById(bot.id, kb.id)!
    expect(botAfter.providerConnectionId).toBe(ollamaConn.id)
    expect(botAfter.modelId).toBe('qwen3.5:4b')

    const msgRepo = new MessageRepository(ctx.db)
    const convService = new ConversationService({
      db: ctx.db,
      activeWorkspaceContext: activeCtx,
      registry
    })
    const execService = new ConversationExecutionService(providerManager)
    const persistService = new ConversationPersistenceService({
      db: ctx.db,
      conversationRepo: convRepo,
      messageRepo: msgRepo
    })
    const turnService = new ConversationTurnService({
      db: ctx.db,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      activeWorkspaceContext: activeCtx,
      conversationService: convService,
      executionService: execService,
      persistenceService: persistService
    })
    const conv = convRepo.getByBotId(bot.id, kb.id)!
    const stream = turnService.sendMessage(1, { conversationId: conv.id, content: 'ping' })
    for await (const ev of stream) {
      void ev
    }
    const genRes = await stream.getResult()
    expect(genRes.assistantMessage.content).toContain('Updated endpoint OK')
    expect(srvBChatCalls).toBe(1)

    // Delete preflight reports Bot dependency accurately on srvB
    const delPre = await modelManagerService.getDeletePreflight('qwen3.5:4b')
    expect(delPre.referencingBots).toHaveLength(1)
    expect(delPre.referencingBots[0].botId).toBe(bot.id)
  })
})
