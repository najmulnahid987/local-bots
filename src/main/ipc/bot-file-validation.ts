import { z } from 'zod'
import {
  listBotFileConnectionsByBotRequestSchema,
  connectBotFileRequestSchema,
  disconnectBotFileRequestSchema,
  updateBotFileConnectionRoleRequestSchema,
  setBotFileAccessModeRequestSchema
} from '../../shared/bot-files'
import { sanitizeBotErrorMessage } from '../services/bot-errors'

export interface BotFileErrorDto {
  code: string
  message: string
}

/**
 * Strips raw filesystem paths, secrets, API keys, or SQL internals from Bot-File error strings.
 */
export function sanitizeBotFileErrorMessage(message: string): string {
  if (!message || typeof message !== 'string') {
    return 'An error occurred during the Bot-File operation.'
  }
  return sanitizeBotErrorMessage(message)
}

/**
 * Normalizes any error into a safe JSON-stringified BotFileErrorDto.
 */
export function formatBotFileIpcError(err: unknown): Error {
  if (typeof err === 'string') {
    const safeDto: BotFileErrorDto = {
      code: 'BOT_FILE_OPERATION_FAILED',
      message: sanitizeBotFileErrorMessage(err)
    }
    return new Error(JSON.stringify(safeDto))
  }

  if (err && typeof err === 'object') {
    if ('message' in err && typeof err.message === 'string') {
      try {
        const parsed = JSON.parse(err.message) as { code?: string; message?: string }
        if (parsed.code && parsed.message) {
          const safeDto: BotFileErrorDto = {
            code: parsed.code,
            message: sanitizeBotFileErrorMessage(parsed.message)
          }
          return new Error(JSON.stringify(safeDto))
        }
      } catch {
        // Non-JSON message, fall through
      }
    }

    const code =
      'code' in err && typeof err.code === 'string' ? err.code : 'BOT_FILE_OPERATION_FAILED'
    const rawMessage =
      'message' in err && typeof err.message === 'string' ? err.message : String(err)

    const safeDto: BotFileErrorDto = {
      code,
      message: sanitizeBotFileErrorMessage(rawMessage)
    }
    return new Error(JSON.stringify(safeDto))
  }

  const fallback: BotFileErrorDto = {
    code: 'INTERNAL_ERROR',
    message: 'An internal error occurred during the Bot-File operation.'
  }
  return new Error(JSON.stringify(fallback))
}

/**
 * Validates an incoming Bot-File IPC payload against its strict Zod schema.
 */
export function validateBotFileIpcPayload<T>(schema: z.ZodType<T>, rawPayload: unknown): T {
  const result = schema.safeParse(rawPayload)
  if (!result.success) {
    const message = result.error.issues.map((i) => i.message).join('; ')
    throw new Error(
      JSON.stringify({
        code: 'VALIDATION_ERROR',
        message: sanitizeBotFileErrorMessage(message)
      })
    )
  }
  return result.data
}

export const botFileListByBotIpcSchema = listBotFileConnectionsByBotRequestSchema
export const botFileConnectIpcSchema = connectBotFileRequestSchema
export const botFileDisconnectIpcSchema = disconnectBotFileRequestSchema
export const botFileUpdateRoleIpcSchema = updateBotFileConnectionRoleRequestSchema
export const botFileSetAccessModeIpcSchema = setBotFileAccessModeRequestSchema
export const botFileListByKbIpcSchema = z.object({}).strict().optional()
