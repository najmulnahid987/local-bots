import { ipcMain, BrowserWindow } from 'electron'
import {
  BOT_FILE_IPC_CHANNELS,
  type BotFileConnectionDto,
  type DisconnectBotFileResultDto,
  type SetBotFileAccessModeResultDto
} from '../../shared/bot-files'
import type { ActiveWorkspaceContext } from '../services/active-workspace-context'
import type { BotFileAccessService } from '../services/bot-file-access-service'
import { validateIpcSender, type BrowserWindowLike, type IpcSenderEventLike } from '../security'
import { attachSessionCleanup, type DestroyableSenderLike } from './bot-handlers'
import {
  botFileConnectIpcSchema,
  botFileDisconnectIpcSchema,
  botFileListByBotIpcSchema,
  botFileListByKbIpcSchema,
  botFileSetAccessModeIpcSchema,
  botFileUpdateRoleIpcSchema,
  formatBotFileIpcError,
  sanitizeBotFileErrorMessage,
  validateBotFileIpcPayload
} from './bot-file-validation'

export interface BotFileIpcHandlerOptions {
  readonly getMainWindow: () => BrowserWindowLike | BrowserWindow | null
  readonly botFileAccessService: BotFileAccessService
  readonly activeContext?: ActiveWorkspaceContext
}

/**
 * Registers secure, typed Main-process IPC handlers for Bot-File connections and access mode.
 *
 * Security Invariants:
 * 1. Validates IPC sender & main frame on every invocation.
 * 2. Resolves authoritative Knowledge Base strictly via ActiveWorkspaceContext in Main.
 * 3. Rejects renderer-supplied knowledgeBaseId via strict Zod schemas.
 * 4. Verifies same-KB Bot and Knowledge Source ownership prior to all operations.
 * 5. Sanitizes error responses before crossing IPC boundary.
 */
export function registerBotFileIpcHandlers(options: BotFileIpcHandlerOptions): void {
  const { getMainWindow, botFileAccessService, activeContext } = options

  const assertAuthorizedSender = (
    event: IpcSenderEventLike
  ): { mainWindow: BrowserWindowLike; sessionId: number | string } => {
    const mainWindow = getMainWindow()
    if (!validateIpcSender(event, mainWindow)) {
      throw new Error(
        JSON.stringify({
          code: 'UNAUTHORIZED_SENDER',
          message: 'Unauthorized IPC invocation: invalid or untrusted sender.'
        })
      )
    }

    const sender = event.sender as DestroyableSenderLike
    attachSessionCleanup(sender, activeContext)

    const sessionId = sender?.id ?? 1
    return { mainWindow: mainWindow!, sessionId }
  }

  // 1. List all Bot-File connections for active Knowledge Base
  ipcMain.removeHandler(BOT_FILE_IPC_CHANNELS.LIST_BY_KB)
  ipcMain.handle(
    BOT_FILE_IPC_CHANNELS.LIST_BY_KB,
    async (event, rawPayload: unknown): Promise<BotFileConnectionDto[]> => {
      try {
        const { sessionId } = assertAuthorizedSender(event)
        if (rawPayload !== undefined) {
          validateBotFileIpcPayload(botFileListByKbIpcSchema, rawPayload)
        }
        return botFileAccessService.listConnectionsByKnowledgeBase(sessionId)
      } catch (err) {
        throw formatBotFileIpcError(err)
      }
    }
  )

  // 2. List Bot-File connections for a specific Bot
  ipcMain.removeHandler(BOT_FILE_IPC_CHANNELS.LIST_BY_BOT)
  ipcMain.handle(
    BOT_FILE_IPC_CHANNELS.LIST_BY_BOT,
    async (event, rawPayload: unknown): Promise<BotFileConnectionDto[]> => {
      try {
        const { sessionId } = assertAuthorizedSender(event)
        const payload = validateBotFileIpcPayload(botFileListByBotIpcSchema, rawPayload)
        return botFileAccessService.listConnectionsForBot(sessionId, payload.botId)
      } catch (err) {
        throw formatBotFileIpcError(err)
      }
    }
  )

  // 3. Connect an existing Knowledge Source to a Bot
  ipcMain.removeHandler(BOT_FILE_IPC_CHANNELS.CONNECT)
  ipcMain.handle(
    BOT_FILE_IPC_CHANNELS.CONNECT,
    async (event, rawPayload: unknown): Promise<BotFileConnectionDto> => {
      try {
        const { sessionId } = assertAuthorizedSender(event)
        const payload = validateBotFileIpcPayload(botFileConnectIpcSchema, rawPayload)
        return botFileAccessService.connectFile(sessionId, payload)
      } catch (err) {
        throw formatBotFileIpcError(err)
      }
    }
  )

  // 4. Disconnect a Knowledge Source from a Bot (preserves underlying document)
  ipcMain.removeHandler(BOT_FILE_IPC_CHANNELS.DISCONNECT)
  ipcMain.handle(
    BOT_FILE_IPC_CHANNELS.DISCONNECT,
    async (event, rawPayload: unknown): Promise<DisconnectBotFileResultDto> => {
      try {
        const { sessionId } = assertAuthorizedSender(event)
        const payload = validateBotFileIpcPayload(botFileDisconnectIpcSchema, rawPayload)
        return botFileAccessService.disconnectFile(sessionId, payload)
      } catch (err) {
        throw formatBotFileIpcError(err)
      }
    }
  )

  // 5. Update connection role ('standard' | 'prioritized')
  ipcMain.removeHandler(BOT_FILE_IPC_CHANNELS.UPDATE_ROLE)
  ipcMain.handle(
    BOT_FILE_IPC_CHANNELS.UPDATE_ROLE,
    async (event, rawPayload: unknown): Promise<BotFileConnectionDto> => {
      try {
        const { sessionId } = assertAuthorizedSender(event)
        const payload = validateBotFileIpcPayload(botFileUpdateRoleIpcSchema, rawPayload)
        return botFileAccessService.updateConnectionRole(sessionId, payload)
      } catch (err) {
        throw formatBotFileIpcError(err)
      }
    }
  )

  // 6. Set Bot file access mode ('all_kb_documents' | 'selected_documents')
  ipcMain.removeHandler(BOT_FILE_IPC_CHANNELS.SET_ACCESS_MODE)
  ipcMain.handle(
    BOT_FILE_IPC_CHANNELS.SET_ACCESS_MODE,
    async (event, rawPayload: unknown): Promise<SetBotFileAccessModeResultDto> => {
      try {
        const { sessionId } = assertAuthorizedSender(event)
        const payload = validateBotFileIpcPayload(botFileSetAccessModeIpcSchema, rawPayload)
        return botFileAccessService.setFileAccessMode(sessionId, payload)
      } catch (err) {
        throw formatBotFileIpcError(err)
      }
    }
  )
}

/**
 * Registers safe failing handlers for all Bot-File channels if subsystem init fails.
 */
export function registerFailingBotFileIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  reason: string
): void {
  const assertAuthorizedSender = (event: IpcSenderEventLike): BrowserWindowLike => {
    const mainWindow = getMainWindow()
    if (!validateIpcSender(event, mainWindow)) {
      throw new Error(
        JSON.stringify({
          code: 'UNAUTHORIZED_SENDER',
          message: 'Unauthorized IPC invocation: invalid or untrusted sender.'
        })
      )
    }
    return mainWindow!
  }

  const failingHandler = async (event: IpcSenderEventLike): Promise<never> => {
    assertAuthorizedSender(event)
    throw formatBotFileIpcError({
      code: 'SUBSYSTEM_INITIALIZATION_FAILED',
      message: sanitizeBotFileErrorMessage(reason)
    })
  }

  const channels = [
    BOT_FILE_IPC_CHANNELS.LIST_BY_KB,
    BOT_FILE_IPC_CHANNELS.LIST_BY_BOT,
    BOT_FILE_IPC_CHANNELS.CONNECT,
    BOT_FILE_IPC_CHANNELS.DISCONNECT,
    BOT_FILE_IPC_CHANNELS.UPDATE_ROLE,
    BOT_FILE_IPC_CHANNELS.SET_ACCESS_MODE
  ]

  for (const channel of channels) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, failingHandler)
  }
}
