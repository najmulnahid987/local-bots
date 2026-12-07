import { BrowserWindow, ipcMain } from 'electron'
import {
  OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS,
  ollamaDeleteConfirmRequestSchema,
  ollamaModelIdRequestSchema,
  ollamaModelManagementEmptyRequestSchema,
  ollamaPullPreflightRequestSchema,
  ollamaPullStartRequestSchema,
  ollamaStopMonitoringRequestSchema,
  type OllamaDeletePreflightDto,
  type OllamaDeleteResultDto,
  type OllamaInstalledModelsListResultDto,
  type OllamaModelDetailsResultDto,
  type OllamaPullPreflightDto,
  type OllamaPullProgressDto,
  type OllamaPullStartResultDto,
  type OllamaStopMonitoringResultDto
} from '../../shared/ollama-model-management'
import { sanitizeOllamaError } from '../providers/ollama/errors'
import type { OllamaModelManagerService } from '../providers/ollama/ollama-model-manager-service'
import { validateIpcSender, type BrowserWindowLike, type IpcSenderEventLike } from '../security'
import type { WebContentsWithSend } from './ollama-runtime-handlers'

function formatManagementIpcError(err: unknown): Error {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    try {
      const parsed = JSON.parse(err.message) as {
        code?: string
        message?: string
        retryable?: boolean
      }
      if (parsed.code && parsed.message) {
        return new Error(JSON.stringify(parsed))
      }
    } catch {
      // Not pre-serialized JSON
    }
  }

  const sanitized = sanitizeOllamaError(err)
  return new Error(
    JSON.stringify({
      code: sanitized.code,
      message: sanitized.message,
      retryable: sanitized.retryable
    })
  )
}

function makeValidationError(message: string): Error {
  return new Error(
    JSON.stringify({
      code: 'INVALID_REQUEST',
      message,
      retryable: false
    })
  )
}

/**
 * Registers sender-validated Main-process IPC handlers for local Ollama model
 * download preflight, approved pull streaming, monitoring stop, retry,
 * installed model discovery/details, and Bot-aware deletion.
 */
export function registerOllamaModelManagementIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  managerService: OllamaModelManagerService
): void {
  const assertAuthorizedSender = (event: IpcSenderEventLike): BrowserWindowLike => {
    const mainWindow = getMainWindow()
    if (!validateIpcSender(event, mainWindow)) {
      throw new Error(
        JSON.stringify({
          code: 'UNAUTHORIZED_SENDER',
          message: 'Unauthorized IPC invocation: invalid or untrusted sender.',
          retryable: false
        })
      )
    }
    return mainWindow!
  }

  const broadcastProgressToMainWindow = (
    targetWindow: BrowserWindowLike,
    progress: OllamaPullProgressDto
  ): void => {
    if (!targetWindow.isDestroyed()) {
      const wc = targetWindow.webContents as unknown as Partial<WebContentsWithSend>
      if (typeof wc.send === 'function') {
        wc.send(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.PULL_PROGRESS_EVENT, progress)
      }
    }
  }

  // 1. Pull Preflight (Storage, Connection & Already-Installed Check)
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_PULL_PREFLIGHT)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_PULL_PREFLIGHT,
    async (event, rawPayload: unknown): Promise<OllamaPullPreflightDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaPullPreflightRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid model identifier for pull preflight.')
        }
        return await managerService.getPullPreflight(parsed.data.modelId)
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 2. Approved Catalog Pull (Streams NDJSON Progress Events)
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.PULL_MODEL)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.PULL_MODEL,
    async (event, rawPayload: unknown): Promise<OllamaPullStartResultDto> => {
      try {
        const mainWindow = assertAuthorizedSender(event)
        const parsed = ollamaPullStartRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Model download requires an approved catalog model identifier.')
        }
        return await managerService.startPull(
          parsed.data.modelId,
          parsed.data.approved,
          (progress) => broadcastProgressToMainWindow(mainWindow, progress)
        )
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 3. Retry / Resume Pull
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.RETRY_PULL)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.RETRY_PULL,
    async (event, rawPayload: unknown): Promise<OllamaPullStartResultDto> => {
      try {
        const mainWindow = assertAuthorizedSender(event)
        const parsed = ollamaPullStartRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Retry download requires an approved catalog model identifier.')
        }
        return await managerService.retryPull(
          parsed.data.modelId,
          parsed.data.approved,
          (progress) => broadcastProgressToMainWindow(mainWindow, progress)
        )
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 4. Stop Monitoring Pull (Does NOT kill Ollama daemon)
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.STOP_PULL_MONITORING)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.STOP_PULL_MONITORING,
    (event, rawPayload: unknown): OllamaStopMonitoringResultDto => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaStopMonitoringRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid stop monitoring payload.')
        }
        return managerService.stopMonitoringPull(parsed.data?.operationId)
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 5. Get Current / Latest Pull Snapshot (for Navigation / Re-subscribe Recovery)
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_PULL_STATUS)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_PULL_STATUS,
    (event, rawPayload: unknown): OllamaPullProgressDto | null => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaModelManagementEmptyRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid pull status request payload.')
        }
        return managerService.getPullStatus()
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 6. List Live Installed Models (+ Running Status + Bot References)
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.LIST_INSTALLED_MODELS)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.LIST_INSTALLED_MODELS,
    async (event, rawPayload: unknown): Promise<OllamaInstalledModelsListResultDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaModelManagementEmptyRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid installed models request payload.')
        }
        return await managerService.listInstalledModels()
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 7. Refresh Installed Models
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.REFRESH_INSTALLED_MODELS)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.REFRESH_INSTALLED_MODELS,
    async (event, rawPayload: unknown): Promise<OllamaInstalledModelsListResultDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaModelManagementEmptyRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid refresh models request payload.')
        }
        return await managerService.refreshInstalledModels()
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 8. Get Detailed Model Metadata
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_MODEL_DETAILS)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_MODEL_DETAILS,
    async (event, rawPayload: unknown): Promise<OllamaModelDetailsResultDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaModelIdRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid model details request payload.')
        }
        return await managerService.getModelDetails(parsed.data.modelId)
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 9. Delete Preflight Inspection (Active Usage + Referencing Bots)
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_DELETE_PREFLIGHT)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.GET_DELETE_PREFLIGHT,
    async (event, rawPayload: unknown): Promise<OllamaDeletePreflightDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaModelIdRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid delete preflight request payload.')
        }
        return await managerService.getDeletePreflight(parsed.data.modelId)
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )

  // 10. Confirmed Model Deletion + Post-Delete Verification
  ipcMain.removeHandler(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.DELETE_MODEL)
  ipcMain.handle(
    OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.DELETE_MODEL,
    async (event, rawPayload: unknown): Promise<OllamaDeleteResultDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = ollamaDeleteConfirmRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError(
            'Model deletion requires explicit confirmation and a valid model ID.'
          )
        }
        return await managerService.deleteModel(parsed.data.modelId, parsed.data.confirmed)
      } catch (err) {
        throw formatManagementIpcError(err)
      }
    }
  )
}

/**
 * Registers fail-closed handlers when Ollama model management fails to initialize.
 */
export function registerFailingOllamaModelManagementIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  reason: string
): void {
  const failHandler = async (event: IpcSenderEventLike): Promise<never> => {
    const mainWindow = getMainWindow()
    validateIpcSender(event, mainWindow)
    throw new Error(
      JSON.stringify({
        code: 'OLLAMA_MODEL_MANAGEMENT_UNAVAILABLE',
        message: reason,
        retryable: false
      })
    )
  }

  for (const channel of Object.values(OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS)) {
    if (channel === OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS.PULL_PROGRESS_EVENT) continue
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, failHandler)
  }
}
