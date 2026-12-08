import { ProviderAdapterError, type ProviderError, type ProviderErrorCode } from '../types'

export { ProviderAdapterError }

const MAX_SANITIZED_LENGTH = 400

/**
 * Redacts any accidental credentials or filesystem paths from error strings.
 */
export function redactOllamaErrorText(message: string): string {
  if (!message || typeof message !== 'string') {
    return ''
  }

  return message
    .replace(
      /(xai-|sk-or-v1-|sk-or-|sk-proj-|sk-ant-|AIzaSy|gsk_|pplx-|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi,
      '[REDACTED_KEY]'
    )
    .replace(/Bearer\s+[a-zA-Z0-9_\-.~+/=]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/[A-Za-z]:\\[^;*?"<>|\r\n\t]+/g, '[REDACTED_PATH]')
    .slice(0, MAX_SANITIZED_LENGTH)
}

export type OllamaTimeoutCategory =
  | 'connection'
  | 'endpoint'
  | 'initial_response'
  | 'stream_idle'
  | 'total_deadline'

export function createOllamaTimeoutError(
  category: OllamaTimeoutCategory,
  message: string
): Error {
  const err = new DOMException(message, 'TimeoutError') as DOMException & {
    timeoutCategory?: OllamaTimeoutCategory
  }
  err.timeoutCategory = category
  return err
}

interface CollectedMetadata {
  readonly adapterError?: ProviderError
  readonly statusCode?: number
  readonly timeoutCategory?: OllamaTimeoutCategory
  readonly names: readonly string[]
  readonly errorCodes: readonly string[]
  readonly messagesRaw: readonly string[]
  readonly messagesLower: readonly string[]
  readonly combinedTextLower: string
}

function collectMetadata(err: unknown, statusCodeOverride?: number): CollectedMetadata {
  const visited = new Set<unknown>()
  const names: string[] = []
  const errorCodes: string[] = []
  const messagesRaw: string[] = []
  const messagesLower: string[] = []
  let statusCode = statusCodeOverride
  let adapterError: ProviderError | undefined
  let timeoutCategory: OllamaTimeoutCategory | undefined

  const visit = (node: unknown, depth: number): void => {
    if (node == null || depth > 6 || visited.has(node)) {
      return
    }
    visited.add(node)

    if (node instanceof ProviderAdapterError) {
      if (!adapterError) {
        adapterError = node.error
      }
      return
    }

    if (typeof node === 'string') {
      const trimmed = node.trim()
      if (trimmed.length > 0) {
        messagesRaw.push(trimmed)
        messagesLower.push(trimmed.toLowerCase())
      }
      return
    }

    if (typeof node !== 'object') {
      return
    }

    const obj = node as Record<string, unknown>

    if (
      typeof obj.timeoutCategory === 'string' &&
      timeoutCategory === undefined &&
      ['connection', 'endpoint', 'initial_response', 'stream_idle', 'total_deadline'].includes(
        obj.timeoutCategory
      )
    ) {
      timeoutCategory = obj.timeoutCategory as OllamaTimeoutCategory
    }
    if (typeof obj.name === 'string' && obj.name.trim().length > 0) {
      names.push(obj.name.trim())
    }
    if (typeof obj.code === 'string' && obj.code.trim().length > 0) {
      errorCodes.push(obj.code.trim().toUpperCase())
    }
    if (typeof obj.statusCode === 'number' && statusCode === undefined) {
      statusCode = obj.statusCode
    } else if (typeof obj.status === 'number' && statusCode === undefined) {
      statusCode = obj.status
    }
    if (typeof obj.message === 'string' && obj.message.trim().length > 0) {
      messagesRaw.push(obj.message.trim())
      messagesLower.push(obj.message.trim().toLowerCase())
    }
    if (typeof obj.error === 'string' && obj.error.trim().length > 0) {
      messagesRaw.push(obj.error.trim())
      messagesLower.push(obj.error.trim().toLowerCase())
    } else if (obj.error && typeof obj.error === 'object') {
      visit(obj.error, depth + 1)
    }
    if ('cause' in obj && obj.cause !== undefined) {
      visit(obj.cause, depth + 1)
    }
  }

  visit(err, 0)

  return {
    adapterError,
    statusCode,
    timeoutCategory,
    names,
    errorCodes,
    messagesRaw,
    messagesLower,
    combinedTextLower: messagesLower.join(' | ')
  }
}

function makeError(
  code: ProviderErrorCode,
  message: string,
  retryable: boolean,
  statusCode?: number,
  details?: string
): ProviderError {
  return {
    code,
    message: redactOllamaErrorText(message),
    ...(statusCode !== undefined ? { statusCode } : {}),
    retryable,
    ...(details ? { details: redactOllamaErrorText(details) } : {})
  }
}

/**
 * Classifies and sanitizes Ollama HTTP/network/runtime errors into Orbit ProviderError DTOs.
 */
export function sanitizeOllamaError(
  err: unknown,
  context?: { readonly statusCode?: number; readonly modelId?: string }
): ProviderError {
  const meta = collectMetadata(err, context?.statusCode)
  let normalized: ProviderError

  if (meta.adapterError) {
    normalized = makeError(
      meta.adapterError.code,
      meta.adapterError.message,
      meta.adapterError.retryable,
      meta.adapterError.statusCode ?? meta.statusCode,
      meta.adapterError.details
    )
  } else if (
    meta.timeoutCategory !== undefined ||
    meta.names.includes('TimeoutError') ||
    meta.errorCodes.some((c) => c === 'ETIMEDOUT' || c === 'UND_ERR_CONNECT_TIMEOUT') ||
    meta.combinedTextLower.includes('timed out') ||
    meta.combinedTextLower.includes('timeout')
  ) {
    let timeoutMessage =
      'Local Ollama server did not respond in time. Check that Ollama is running.'
    if (
      meta.timeoutCategory === 'connection' ||
      meta.errorCodes.some((c) => c === 'ETIMEDOUT' || c === 'UND_ERR_CONNECT_TIMEOUT')
    ) {
      timeoutMessage = 'Could not connect to the local Ollama server. Check that Ollama is running.'
    } else if (meta.timeoutCategory === 'initial_response') {
      timeoutMessage =
        'The local model has not started responding yet. It may still be loading or processing a large prompt.'
    } else if (meta.timeoutCategory === 'stream_idle') {
      timeoutMessage =
        'The local model stopped sending response data. The generation was interrupted.'
    } else if (meta.timeoutCategory === 'total_deadline') {
      timeoutMessage =
        'The local model exceeded its maximum generation time. Try a shorter prompt or a smaller context.'
    } else if (meta.timeoutCategory === 'endpoint') {
      timeoutMessage =
        'Local Ollama server did not respond in time while inspecting models. Check that Ollama is responsive.'
    }
    normalized = makeError('TIMEOUT', timeoutMessage, true, meta.statusCode)
  } else if (
    meta.names.includes('AbortError') ||
    meta.combinedTextLower.includes('aborted') ||
    meta.combinedTextLower.includes('cancelled') ||
    meta.combinedTextLower.includes('canceled')
  ) {
    normalized = makeError(
      'OPERATION_ABORTED',
      'Local Ollama request was cancelled.',
      false,
      meta.statusCode
    )
  } else if (
    meta.errorCodes.includes('ECONNREFUSED') ||
    meta.combinedTextLower.includes('econnrefused') ||
    meta.combinedTextLower.includes('connection refused')
  ) {
    normalized = makeError(
      'NETWORK_ERROR',
      'Local Ollama server is not running or refused the connection.',
      true,
      meta.statusCode
    )
  } else if (
    meta.errorCodes.some((c) =>
      [
        'ECONNRESET',
        'EPIPE',
        'EHOSTUNREACH',
        'ENETUNREACH',
        'ENOTFOUND',
        'UND_ERR_SOCKET'
      ].includes(c)
    ) ||
    meta.combinedTextLower.includes('fetch failed') ||
    meta.combinedTextLower.includes('network') ||
    meta.combinedTextLower.includes('socket') ||
    meta.combinedTextLower.includes('connection lost')
  ) {
    normalized = makeError(
      'NETWORK_ERROR',
      'Failed to communicate with local Ollama server.',
      true,
      meta.statusCode
    )
  } else if (
    meta.combinedTextLower.includes('does not support tools') ||
    meta.combinedTextLower.includes('does not support vision') ||
    meta.combinedTextLower.includes('unsupported capability')
  ) {
    normalized = makeError(
      'UNSUPPORTED_CAPABILITY',
      meta.messagesRaw[0] ?? 'Selected Ollama model does not support the requested capability.',
      false,
      meta.statusCode
    )
  } else if (
    meta.statusCode === 404 ||
    (meta.combinedTextLower.includes('model') && meta.combinedTextLower.includes('not found')) ||
    meta.combinedTextLower.includes('file does not exist') ||
    meta.combinedTextLower.includes('try pulling')
  ) {
    const modelLabel = context?.modelId ? ` '${context.modelId}'` : ''
    normalized = makeError(
      'MODEL_NOT_FOUND',
      `Ollama model${modelLabel} is not installed or unavailable on the local server.`,
      false,
      meta.statusCode ?? 404
    )
  } else if (
    meta.combinedTextLower.includes('context length') ||
    meta.combinedTextLower.includes('too many tokens') ||
    meta.combinedTextLower.includes('exceeds context')
  ) {
    normalized = makeError(
      'CONTEXT_LENGTH_EXCEEDED',
      'Input exceeds the selected Ollama model context window.',
      false,
      meta.statusCode
    )
  } else if (
    meta.names.includes('SyntaxError') ||
    meta.names.includes('ZodError') ||
    meta.combinedTextLower.includes('malformed') ||
    meta.combinedTextLower.includes('invalid json') ||
    meta.combinedTextLower.includes('unexpected token')
  ) {
    normalized = makeError(
      'SERVER_ERROR',
      'Received malformed or unexpected response from local Ollama server.',
      false,
      meta.statusCode
    )
  } else if (meta.statusCode === 400 || meta.statusCode === 422) {
    normalized = makeError(
      'INVALID_REQUEST',
      meta.messagesRaw[0] ?? 'Ollama rejected the request parameters.',
      false,
      meta.statusCode
    )
  } else if (meta.statusCode !== undefined && meta.statusCode >= 500) {
    normalized = makeError(
      'SERVER_ERROR',
      `Local Ollama server returned HTTP ${meta.statusCode}.`,
      true,
      meta.statusCode
    )
  } else if (meta.statusCode !== undefined && meta.statusCode >= 400) {
    normalized = makeError(
      'INVALID_REQUEST',
      `Local Ollama server returned unexpected HTTP ${meta.statusCode}.`,
      false,
      meta.statusCode
    )
  } else {
    normalized = makeError(
      'UNKNOWN_ERROR',
      meta.messagesRaw[0] ?? 'An unexpected error occurred communicating with local Ollama.',
      false,
      meta.statusCode
    )
  }

  return normalized
}
