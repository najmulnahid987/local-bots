import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import {
  BotFileBridgeError,
  type BotFileApi,
  type BotFileConnectionDto,
  type SetBotFileAccessModeResultDto,
  type DisconnectBotFileResultDto
} from '../../shared/ipc'
import { registerBotFileIpcHandlers, registerFailingBotFileIpcHandlers } from './bot-file-handlers'
import { resetMonitoredSenders } from './bot-handlers'
import { createBotFilesApi, normalizeBotFileBridgeError } from '../../preload'
import { BotFileAccessService } from '../services/bot-file-access-service'
import { ActiveWorkspaceContext } from '../services/active-workspace-context'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import type {
  BrowserWindowLike,
  IpcSenderEventLike,
  WebContentsLike,
  WebFrameMainLike
} from '../security'

const mockIpcHandlers = new Map<
  string,
  (event: IpcSenderEventLike, ...args: unknown[]) => Promise<unknown>
>()

vi.mock('electron', () => {
  return {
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
    contextBridge: {
      exposeInMainWorld: vi.fn()
    },
    ipcRenderer: {
      invoke: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn()
    },
    BrowserWindow: vi.fn()
  }
})

interface MockWebContentsWithEvents extends WebContentsLike {
  id: number
  isDestroyed: () => boolean
  once: (event: string, listener: () => void) => void
}

function createMockWebContents(id = 1): MockWebContentsWithEvents {
  const mainFrame = {
    url: 'http://localhost:5173/index.html'
  } as WebFrameMainLike

  return {
    id,
    mainFrame,
    isDestroyed: () => false,
    once: () => {}
  }
}

describe('Bot-File IPC Handlers & Preload Bridge (Phase 15.3)', () => {
  let ctx: MigratedTestDatabaseContext
  let sourceRepo: KnowledgeSourceRepository
  let connectionRepo: BotFileConnectionRepository
  let activeContext: ActiveWorkspaceContext
  let botFileAccessService: BotFileAccessService
  let mockMainWindow: BrowserWindowLike
  let validContents: MockWebContentsWithEvents
  let validEvent: IpcSenderEventLike

  let kbAId: string
  let kbBId: string
  let botAId: string
  let botBId: string
  let sourceAId: string
  let sourceBId: string

  beforeEach(() => {
    mockIpcHandlers.clear()
    resetMonitoredSenders()
    ;(process.env as Record<string, string | undefined>)['ELECTRON_RENDERER_URL'] =
      'http://localhost:5173'
    ctx = createMigratedTestDatabase()
    sourceRepo = new KnowledgeSourceRepository(ctx.db)
    connectionRepo = new BotFileConnectionRepository(ctx.db)
    activeContext = new ActiveWorkspaceContext({ kbRepo: ctx.kbRepo })

    botFileAccessService = new BotFileAccessService({
      db: ctx.db,
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      sourceRepo,
      connectionRepo,
      activeContext
    })

    validContents = createMockWebContents(101)
    mockMainWindow = {
      isDestroyed: () => false,
      webContents: validContents
    }
    validEvent = {
      sender: validContents,
      senderFrame: validContents.mainFrame
    }

    registerBotFileIpcHandlers({
      getMainWindow: () => mockMainWindow,
      botFileAccessService,
      activeContext
    })

    kbAId = ctx.kbRepo.create({ name: 'KB Alpha' }).id
    kbBId = ctx.kbRepo.create({ name: 'KB Beta' }).id

    botAId = ctx.botRepo.create({ knowledgeBaseId: kbAId, name: 'Alpha Bot', modelId: 'gpt-4o' }).id
    botBId = ctx.botRepo.create({ knowledgeBaseId: kbBId, name: 'Beta Bot', modelId: 'gpt-4o' }).id

    sourceAId = randomUUID()
    sourceRepo.create({
      id: sourceAId,
      knowledge_base_id: kbAId,
      file_name: 'secret-path.md',
      original_file_name: 'Alpha Spec.md',
      relative_file_path: `originals/${sourceAId}.md`,
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 1024,
      content_hash: createHash('sha256').update('alpha').digest('hex'),
      indexing_status: 'completed'
    })

    sourceBId = randomUUID()
    sourceRepo.create({
      id: sourceBId,
      knowledge_base_id: kbBId,
      file_name: 'beta.md',
      original_file_name: 'Beta Spec.md',
      relative_file_path: `originals/${sourceBId}.md`,
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 512,
      content_hash: createHash('sha256').update('beta').digest('hex'),
      indexing_status: 'completed'
    })

    activeContext.activateWorkspace(validContents.id, kbAId)
  })

  afterEach(() => {
    ctx.cleanup()
  })

  const buildPreloadApi = (eventOverride?: IpcSenderEventLike): BotFileApi => {
    const fakeIpcRenderer = {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = mockIpcHandlers.get(channel)
        if (!handler) {
          throw new Error(`No handler registered for ${channel}`)
        }
        return handler(eventOverride ?? validEvent, ...args)
      }
    }
    return createBotFilesApi(fakeIpcRenderer as unknown as Parameters<typeof createBotFilesApi>[0])
  }

  it('1. performs typed Preload round-trips for connect, list, updateRole, setAccessMode, and disconnect without path/secret leakage', async () => {
    const api = buildPreloadApi()

    const connected: BotFileConnectionDto = await api.connect({
      botId: botAId,
      sourceId: sourceAId,
      connectionRole: 'standard'
    })
    expect(connected.botId).toBe(botAId)
    expect(connected.sourceId).toBe(sourceAId)
    expect(connected.knowledgeBaseId).toBe(kbAId)
    expect(connected.connectionRole).toBe('standard')
    expect(connected.source?.originalFileName).toBe('Alpha Spec.md')

    // Ensure internal relative paths or DB paths are absent
    const serialized = JSON.stringify(connected)
    expect(serialized).not.toContain('originals/')
    expect(serialized).not.toContain('relative_file_path')
    expect(serialized).not.toContain('workspace.db')

    const updated = await api.updateRole({
      botId: botAId,
      sourceId: sourceAId,
      connectionRole: 'prioritized'
    })
    expect(updated.connectionRole).toBe('prioritized')

    const byBot = await api.listByBot(botAId)
    expect(byBot).toHaveLength(1)
    expect(byBot[0].connectionRole).toBe('prioritized')

    const byKb = await api.listByKnowledgeBase()
    expect(byKb).toHaveLength(1)

    const modeResult: SetBotFileAccessModeResultDto = await api.setAccessMode({
      botId: botAId,
      fileAccessMode: 'selected_documents'
    })
    expect(modeResult.bot.fileAccessMode).toBe('selected_documents')

    const disc: DisconnectBotFileResultDto = await api.disconnect({
      botId: botAId,
      sourceId: sourceAId
    })
    expect(disc).toEqual({
      success: true,
      botId: botAId,
      sourceId: sourceAId,
      disconnected: true
    })
    expect(await api.listByBot(botAId)).toHaveLength(0)
  })

  it('2. rejects untrusted IPC senders, extra knowledgeBaseId properties, and cross-KB Bot/source IDs', async () => {
    const rogueContents = createMockWebContents(999)
    const rogueEvent: IpcSenderEventLike = {
      sender: rogueContents,
      senderFrame: { url: 'https://evil.example/iframe.html' } as WebFrameMainLike
    }
    const rogueApi = buildPreloadApi(rogueEvent)

    await expect(rogueApi.listByKnowledgeBase()).rejects.toThrowError(BotFileBridgeError)
    await expect(rogueApi.listByKnowledgeBase()).rejects.toMatchObject({
      code: 'UNAUTHORIZED_SENDER'
    })

    const api = buildPreloadApi()

    // Extra knowledgeBaseId property rejected by strict Zod schema
    await expect(
      api.connect({
        botId: botAId,
        sourceId: sourceAId,
        knowledgeBaseId: kbBId
      } as unknown as Parameters<typeof api.connect>[0])
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    await expect(
      api.setAccessMode({
        botId: botAId,
        fileAccessMode: 'selected_documents',
        knowledgeBaseId: kbBId
      } as unknown as Parameters<typeof api.setAccessMode>[0])
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    // Cross-KB Bot & cross-KB source rejected authoritatively
    await expect(api.connect({ botId: botBId, sourceId: sourceAId })).rejects.toMatchObject({
      code: 'BOT_KB_MISMATCH'
    })

    await expect(api.connect({ botId: botAId, sourceId: sourceBId })).rejects.toMatchObject({
      code: 'SOURCE_KB_MISMATCH'
    })
  })

  it('3. registers safe failing IPC handlers when subsystem init fails and normalizes errors', async () => {
    mockIpcHandlers.clear()
    registerFailingBotFileIpcHandlers(() => mockMainWindow, 'Simulated init error')

    const api = buildPreloadApi()
    await expect(api.listByKnowledgeBase()).rejects.toMatchObject({
      code: 'SUBSYSTEM_INITIALIZATION_FAILED',
      message: 'Simulated init error'
    })

    const plainErr = normalizeBotFileBridgeError(new Error('Raw failure'))
    expect(plainErr).toBeInstanceOf(BotFileBridgeError)
    expect(plainErr.code).toBe('BOT_FILE_ERROR')
  })
})
