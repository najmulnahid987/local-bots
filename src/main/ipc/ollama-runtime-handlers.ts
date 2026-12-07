import { ipcMain, BrowserWindow } from 'electron'
import {
  OLLAMA_RUNTIME_IPC_CHANNELS,
  ollamaRuntimeEmptyRequestSchema,
  type OllamaModelDiscoveryResultDto,
  type OllamaOpenDownloadResultDto,
  type OllamaRuntimeStatusDto,
  type OllamaServerHealthDto,
  type OllamaStartResultDto
} from '../../shared/ollama-runtime'
import {
  OLLAMA_RECOMMENDATIONS_IPC_CHANNELS,
  hardwareProfileRequestSchema,
  modelRecommendationsRequestSchema,
  type HardwareProfileDto,
  type LocalModelRecommendationsResultDto
} from '../../shared/ollama-recommendations'
import { HardwareDetectionService } from '../providers/ollama/hardware-detection-service'
import { ModelRecommendationService } from '../providers/ollama/model-recommendation-service'
import { OllamaRuntimeService } from '../providers/ollama/ollama-runtime-service'
import { sanitizeOllamaError } from '../providers/ollama/errors'
import { validateIpcSender, type BrowserWindowLike, type IpcSenderEventLike } from '../security'

function formatOllamaRuntimeIpcError(err: unknown): Error {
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

function validateEmptyRequest(rawPayload: unknown): void {
  const result = ollamaRuntimeEmptyRequestSchema.safeParse(rawPayload)
  if (!result.success) {
    throw new Error(
      JSON.stringify({
        code: 'INVALID_REQUEST',
        message: 'Invalid Ollama runtime IPC payload.',
        retryable: false
      })
    )
  }
}

export interface WebContentsWithSend {
  send(channel: string, ...args: unknown[]): void
}

export interface OllamaRuntimeIpcServices {
  readonly runtimeService: OllamaRuntimeService
  readonly hardwareService?: HardwareDetectionService
  readonly recommendationService?: ModelRecommendationService
}

/**
 * Registers sender-validated Main-process IPC handlers for Ollama runtime detection,
 * safe Windows startup, health checking, download link opening, model discovery reuse,
 * hardware inspection, and curated local model recommendations.
 */
export function registerOllamaRuntimeIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  servicesOrRuntime: OllamaRuntimeService | OllamaRuntimeIpcServices
): void {
  const runtimeService =
    servicesOrRuntime instanceof OllamaRuntimeService
      ? servicesOrRuntime
      : servicesOrRuntime.runtimeService
  const hardwareService =
    servicesOrRuntime instanceof OllamaRuntimeService
      ? undefined
      : servicesOrRuntime.hardwareService
  const recommendationService =
    servicesOrRuntime instanceof OllamaRuntimeService
      ? undefined
      : servicesOrRuntime.recommendationService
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

  // 1. Detect Runtime (Server Health + OS Installation)
  ipcMain.removeHandler(OLLAMA_RUNTIME_IPC_CHANNELS.DETECT_RUNTIME)
  ipcMain.handle(
    OLLAMA_RUNTIME_IPC_CHANNELS.DETECT_RUNTIME,
    async (event, rawPayload: unknown): Promise<OllamaRuntimeStatusDto> => {
      try {
        assertAuthorizedSender(event)
        validateEmptyRequest(rawPayload)
        return await runtimeService.detectRuntime()
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 2. Get Cached/Current Runtime Status
  ipcMain.removeHandler(OLLAMA_RUNTIME_IPC_CHANNELS.GET_STATUS)
  ipcMain.handle(
    OLLAMA_RUNTIME_IPC_CHANNELS.GET_STATUS,
    async (event, rawPayload: unknown): Promise<OllamaRuntimeStatusDto> => {
      try {
        assertAuthorizedSender(event)
        validateEmptyRequest(rawPayload)
        return await runtimeService.getStatus()
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 3. Check Local Server Health (/api/version)
  ipcMain.removeHandler(OLLAMA_RUNTIME_IPC_CHANNELS.CHECK_HEALTH)
  ipcMain.handle(
    OLLAMA_RUNTIME_IPC_CHANNELS.CHECK_HEALTH,
    async (event, rawPayload: unknown): Promise<OllamaServerHealthDto> => {
      try {
        assertAuthorizedSender(event)
        validateEmptyRequest(rawPayload)
        return await runtimeService.checkHealth()
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 4. Start Verified Ollama Runtime & Poll Health
  ipcMain.removeHandler(OLLAMA_RUNTIME_IPC_CHANNELS.START_RUNTIME)
  ipcMain.handle(
    OLLAMA_RUNTIME_IPC_CHANNELS.START_RUNTIME,
    async (event, rawPayload: unknown): Promise<OllamaStartResultDto> => {
      try {
        const mainWindow = assertAuthorizedSender(event)
        validateEmptyRequest(rawPayload)

        return await runtimeService.startRuntime((progressStatus) => {
          if (!mainWindow.isDestroyed()) {
            const wc = mainWindow.webContents as unknown as Partial<WebContentsWithSend>
            if (typeof wc.send === 'function') {
              wc.send(OLLAMA_RUNTIME_IPC_CHANNELS.START_PROGRESS, progressStatus)
            }
          }
        })
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 5. Open Official Windows Download Page
  ipcMain.removeHandler(OLLAMA_RUNTIME_IPC_CHANNELS.OPEN_DOWNLOAD_PAGE)
  ipcMain.handle(
    OLLAMA_RUNTIME_IPC_CHANNELS.OPEN_DOWNLOAD_PAGE,
    async (event, rawPayload: unknown): Promise<OllamaOpenDownloadResultDto> => {
      try {
        assertAuthorizedSender(event)
        validateEmptyRequest(rawPayload)
        return await runtimeService.openDownloadPage()
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 6. Connect & Reuse Step 14.1 Model Discovery
  ipcMain.removeHandler(OLLAMA_RUNTIME_IPC_CHANNELS.CONNECT_AND_DISCOVER_MODELS)
  ipcMain.handle(
    OLLAMA_RUNTIME_IPC_CHANNELS.CONNECT_AND_DISCOVER_MODELS,
    async (event, rawPayload: unknown): Promise<OllamaModelDiscoveryResultDto> => {
      try {
        assertAuthorizedSender(event)
        validateEmptyRequest(rawPayload)
        return await runtimeService.connectAndDiscoverModels()
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 7. Hardware Detection Profile (Step 14.3)
  ipcMain.removeHandler(OLLAMA_RECOMMENDATIONS_IPC_CHANNELS.GET_HARDWARE_PROFILE)
  ipcMain.handle(
    OLLAMA_RECOMMENDATIONS_IPC_CHANNELS.GET_HARDWARE_PROFILE,
    async (event, rawPayload: unknown): Promise<HardwareProfileDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = hardwareProfileRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw new Error(
            JSON.stringify({
              code: 'INVALID_REQUEST',
              message: 'Invalid hardware profile IPC payload.',
              retryable: false
            })
          )
        }
        const resolvedHardware = hardwareService ?? new HardwareDetectionService()
        return await resolvedHardware.detectHardware({
          forceRefresh: parsed.data?.forceRefresh
        })
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )

  // 8. Hardware-Aware Local AI Model Recommendations (Step 14.3)
  ipcMain.removeHandler(OLLAMA_RECOMMENDATIONS_IPC_CHANNELS.GET_RECOMMENDATIONS)
  ipcMain.handle(
    OLLAMA_RECOMMENDATIONS_IPC_CHANNELS.GET_RECOMMENDATIONS,
    async (event, rawPayload: unknown): Promise<LocalModelRecommendationsResultDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = modelRecommendationsRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw new Error(
            JSON.stringify({
              code: 'INVALID_REQUEST',
              message: 'Invalid model recommendations IPC payload.',
              retryable: false
            })
          )
        }
        const resolvedHardware = hardwareService ?? new HardwareDetectionService()
        const resolvedRecommendations =
          recommendationService ??
          new ModelRecommendationService({
            hardwareService: resolvedHardware,
            runtimeService
          })
        return await resolvedRecommendations.getRecommendations({
          forceRefreshHardware: parsed.data?.forceRefreshHardware
        })
      } catch (err) {
        throw formatOllamaRuntimeIpcError(err)
      }
    }
  )
}

/**
 * Registers fail-closed handlers when the Ollama runtime subsystem fails to initialize.
 */
export function registerFailingOllamaRuntimeIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  reason: string
): void {
  const failHandler = async (event: IpcSenderEventLike): Promise<never> => {
    const mainWindow = getMainWindow()
    validateIpcSender(event, mainWindow)
    throw new Error(
      JSON.stringify({
        code: 'OLLAMA_RUNTIME_UNAVAILABLE',
        message: reason,
        retryable: false
      })
    )
  }

  for (const channel of [
    ...Object.values(OLLAMA_RUNTIME_IPC_CHANNELS),
    ...Object.values(OLLAMA_RECOMMENDATIONS_IPC_CHANNELS)
  ]) {
    if (channel === OLLAMA_RUNTIME_IPC_CHANNELS.START_PROGRESS) continue
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, failHandler)
  }
}
