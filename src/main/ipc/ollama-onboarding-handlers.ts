import { BrowserWindow, ipcMain } from 'electron'
import {
  OLLAMA_ONBOARDING_IPC_CHANNELS,
  completeCloudOnboardingRequestSchema,
  completeLocalOnboardingRequestSchema,
  onboardingEmptyRequestSchema,
  testLocalModelRequestSchema,
  updateOnboardingStateRequestSchema,
  type LocalModelTestResultDto,
  type PersistedOnboardingStateDto
} from '../../shared/ollama-onboarding'
import { sanitizeOllamaError } from '../providers/ollama/errors'
import type { OnboardingService } from '../providers/ollama/onboarding-service'
import { validateIpcSender, type BrowserWindowLike, type IpcSenderEventLike } from '../security'

function formatOnboardingIpcError(err: unknown): Error {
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
 * Registers sender-validated IPC handlers for first-run Local AI onboarding persistence
 * and isolated local model verification inference.
 */
export function registerOllamaOnboardingIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  onboardingService: OnboardingService
): void {
  const assertAuthorizedSender = (event: IpcSenderEventLike): void => {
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
  }

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.GET_STATE)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.GET_STATE,
    (event, rawPayload: unknown): PersistedOnboardingStateDto => {
      try {
        assertAuthorizedSender(event)
        const parsed = onboardingEmptyRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid onboarding getState payload.')
        }
        return onboardingService.getState()
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.UPDATE_STATE)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.UPDATE_STATE,
    (event, rawPayload: unknown): PersistedOnboardingStateDto => {
      try {
        assertAuthorizedSender(event)
        const parsed = updateOnboardingStateRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid onboarding updateState payload.')
        }
        return onboardingService.updateState(parsed.data)
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.COMPLETE_LOCAL)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.COMPLETE_LOCAL,
    async (event, rawPayload: unknown): Promise<PersistedOnboardingStateDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = completeLocalOnboardingRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Completing Local AI setup requires a verified model ID.')
        }
        return await onboardingService.completeLocalSetup(parsed.data.modelId)
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.COMPLETE_CLOUD)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.COMPLETE_CLOUD,
    (event, rawPayload: unknown): PersistedOnboardingStateDto => {
      try {
        assertAuthorizedSender(event)
        const parsed = completeCloudOnboardingRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid completeCloudSetup payload.')
        }
        return onboardingService.completeCloudSetup(parsed.data?.providerId)
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.DISMISS)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.DISMISS,
    (event, rawPayload: unknown): PersistedOnboardingStateDto => {
      try {
        assertAuthorizedSender(event)
        const parsed = onboardingEmptyRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid dismissOnboarding payload.')
        }
        return onboardingService.dismissOnboarding()
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.REOPEN)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.REOPEN,
    (event, rawPayload: unknown): PersistedOnboardingStateDto => {
      try {
        assertAuthorizedSender(event)
        const parsed = onboardingEmptyRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid reopenOnboarding payload.')
        }
        return onboardingService.reopenOnboarding()
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )

  ipcMain.removeHandler(OLLAMA_ONBOARDING_IPC_CHANNELS.TEST_LOCAL_MODEL)
  ipcMain.handle(
    OLLAMA_ONBOARDING_IPC_CHANNELS.TEST_LOCAL_MODEL,
    async (event, rawPayload: unknown): Promise<LocalModelTestResultDto> => {
      try {
        assertAuthorizedSender(event)
        const parsed = testLocalModelRequestSchema.safeParse(rawPayload)
        if (!parsed.success) {
          throw makeValidationError('Invalid model identifier for local test inference.')
        }
        return await onboardingService.testLocalModel(parsed.data.modelId)
      } catch (err) {
        throw formatOnboardingIpcError(err)
      }
    }
  )
}

export function registerFailingOllamaOnboardingIpcHandlers(
  getMainWindow: () => BrowserWindowLike | BrowserWindow | null,
  reason: string
): void {
  const failHandler = async (event: IpcSenderEventLike): Promise<never> => {
    const mainWindow = getMainWindow()
    validateIpcSender(event, mainWindow)
    throw new Error(
      JSON.stringify({
        code: 'OLLAMA_ONBOARDING_UNAVAILABLE',
        message: reason,
        retryable: false
      })
    )
  }

  for (const channel of Object.values(OLLAMA_ONBOARDING_IPC_CHANNELS)) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, failHandler)
  }
}
