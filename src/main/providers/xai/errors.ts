import { type ProviderError, type ProviderErrorCode, ProviderAdapterError } from '../types'
import { defaultErrorRingBuffer } from '../../services/error-ring-buffer'

export { ProviderAdapterError }

const MAX_SANITIZED_LENGTH = 400

interface CollectedErrorMetadata {
  readonly adapterError?: ProviderError
  readonly statusCode?: number
  readonly retryAfterSeconds?: number
  readonly requestId?: string
  readonly names: readonly string[]
  readonly errorCodes: readonly string[]
  readonly messagesRaw: readonly string[]
  readonly messagesLower: readonly string[]
  readonly combinedTextLower: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Redacts xAI API keys (`xai-...`), known vendor keys, Bearer tokens, auth headers,
 * URL query secrets, and any explicitly supplied key values regardless of prefix format.
 */
export function redactXaiSecrets(
  message: string,
  knownSecrets?: ReadonlyArray<string | undefined>
): string {
  if (!message || typeof message !== 'string') {
    return ''
  }

  let redacted = message
  if (knownSecrets) {
    for (const secret of knownSecrets) {
      const trimmed = typeof secret === 'string' ? secret.trim() : ''
      if (trimmed.length >= 4) {
        redacted = redacted.replace(new RegExp(escapeRegExp(trimmed), 'g'), '[REDACTED_KEY]')
      }
    }
  }

  return redacted
    .replace(
      /(xai-|sk-or-v1-|sk-or-|sk-proj-|sk-ant-|AIzaSy|gsk_|pplx-|sk-)[a-zA-Z0-9_\-+/=]{8,}/gi,
      '[REDACTED_KEY]'
    )
    .replace(/Bearer\s+[^\s,;'"\r\n]{4,}/gi, 'Bearer [REDACTED]')
    .replace(
      /([?&](?:api_?key|key|token|access_token|secret|auth)=)[^&\s"'<>]+/gi,
      '$1[REDACTED_SECRET]'
    )
    .replace(/\b((?:authorization|x-api-key)\s*[:=]\s*)[^\s,;'"\r\n]+/gi, '$1[REDACTED_SECRET]')
    .slice(0, MAX_SANITIZED_LENGTH)
}

function parseRetryAfter(headers: unknown): number | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  let raw: string | undefined
  if (typeof (headers as Headers).get === 'function') {
    raw = (headers as Headers).get('retry-after') ?? undefined
  } else {
    const rec = headers as Record<string, unknown>
    const candidate = rec['retry-after'] ?? rec['Retry-After']
    if (typeof candidate === 'string') raw = candidate
    else if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return Math.ceil(candidate)
    }
  }

  if (!raw) return undefined
  const trimmed = raw.trim()
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.ceil(numeric)
  }
  const parsedDate = Date.parse(trimmed)
  if (Number.isFinite(parsedDate)) {
    const deltaSec = Math.ceil((parsedDate - Date.now()) / 1000)
    return deltaSec > 0 ? deltaSec : undefined
  }
  return undefined
}

function collectErrorMetadata(
  err: unknown,
  statusCodeOverride?: number,
  requestIdOverride?: string
): CollectedErrorMetadata {
  const visited = new Set<unknown>()
  const names: string[] = []
  const errorCodes: string[] = []
  const messagesRaw: string[] = []
  const messagesLower: string[] = []
  let statusCode = statusCodeOverride
  let retryAfterSeconds: number | undefined
  let requestId = requestIdOverride
  let adapterError: ProviderError | undefined

  const visit = (node: unknown, depth: number): void => {
    if (node == null || depth > 7 || visited.has(node)) {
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

    if (typeof obj.name === 'string' && obj.name.trim().length > 0) {
      names.push(obj.name.trim())
    }

    if (typeof obj.id === 'string' && obj.id.trim().length > 0 && !requestId) {
      if (obj.id.startsWith('resp_') || obj.id.startsWith('req_')) {
        requestId = obj.id.trim()
      }
    }

    if (typeof obj.code === 'string' && obj.code.trim().length > 0) {
      errorCodes.push(obj.code.trim())
    } else if (
      typeof obj.code === 'number' &&
      statusCode === undefined &&
      obj.code >= 400 &&
      obj.code <= 599
    ) {
      statusCode = obj.code
    }

    if (typeof obj.statusCode === 'number' && statusCode === undefined) {
      statusCode = obj.statusCode
    } else if (typeof obj.status === 'number' && statusCode === undefined) {
      statusCode = obj.status
    } else if (typeof obj.status === 'string' && obj.status.trim().length > 0) {
      messagesRaw.push(obj.status.trim())
      messagesLower.push(obj.status.trim().toLowerCase())
    }

    if (typeof obj.type === 'string' && obj.type.trim().length > 0) {
      messagesLower.push(obj.type.trim().toLowerCase())
    }

    if (retryAfterSeconds === undefined && obj.responseHeaders) {
      retryAfterSeconds = parseRetryAfter(obj.responseHeaders)
    }
    if (retryAfterSeconds === undefined && obj.headers) {
      retryAfterSeconds = parseRetryAfter(obj.headers)
    }

    if (typeof obj.message === 'string' && obj.message.trim().length > 0) {
      messagesRaw.push(obj.message.trim())
      messagesLower.push(obj.message.trim().toLowerCase())
    }

    if (typeof obj.responseBody === 'string' && obj.responseBody.trim().length > 0) {
      messagesRaw.push(obj.responseBody.trim())
      messagesLower.push(obj.responseBody.trim().toLowerCase())
      try {
        visit(JSON.parse(obj.responseBody), depth + 1)
      } catch {
        // Non-JSON response body recorded above
      }
    }

    for (const key of ['lastError', 'cause', 'error', 'data'] as const) {
      if (key in obj && obj[key] !== undefined) {
        visit(obj[key], depth + 1)
      }
    }

    if (Array.isArray(obj.errors)) {
      for (let i = obj.errors.length - 1; i >= 0; i--) {
        visit(obj.errors[i], depth + 1)
      }
    }
  }

  visit(err, 0)

  return {
    adapterError,
    statusCode,
    retryAfterSeconds,
    requestId,
    names,
    errorCodes,
    messagesRaw,
    messagesLower,
    combinedTextLower: [...messagesLower, ...errorCodes.map((c) => c.toLowerCase())].join(' | ')
  }
}

function createNormalizedError(
  code: ProviderErrorCode,
  message: string,
  retryable: boolean,
  statusCode?: number,
  details?: string,
  requestId?: string,
  knownSecrets?: ReadonlyArray<string | undefined>
): ProviderError {
  const safeMessage = redactXaiSecrets(message, knownSecrets) || 'xAI provider request failed.'
  const requestNote = requestId ? ` [requestId=${redactXaiSecrets(requestId, knownSecrets)}]` : ''
  const combinedDetails = details
    ? `${redactXaiSecrets(details, knownSecrets)}${requestNote}`.slice(0, MAX_SANITIZED_LENGTH)
    : requestId
      ? `requestId=${redactXaiSecrets(requestId, knownSecrets)}`
      : undefined

  try {
    defaultErrorRingBuffer.addError({
      code,
      category: 'provider',
      message: `Provider [xai]: ${safeMessage}${requestNote}`
    })
  } catch {
    // Non-fatal ring buffer failure
  }

  return {
    code,
    message: safeMessage,
    retryable,
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(combinedDetails ? { details: combinedDetails } : {})
  }
}

/**
 * Classifies and sanitizes xAI API, AI SDK, HTTP, and stream failures into ProviderError.
 * Never exposes API keys (`xai-...` or arbitrary token formats), auth headers, or raw secrets.
 */
export function sanitizeXaiError(
  err: unknown,
  statusCodeOverride?: number,
  requestIdOverride?: string,
  knownSecrets?: ReadonlyArray<string | undefined>
): ProviderError {
  const meta = collectErrorMetadata(err, statusCodeOverride, requestIdOverride)

  if (meta.adapterError) {
    return {
      ...meta.adapterError,
      message: redactXaiSecrets(meta.adapterError.message, knownSecrets),
      ...(meta.adapterError.details
        ? { details: redactXaiSecrets(meta.adapterError.details, knownSecrets) }
        : {})
    }
  }

  const text = meta.combinedTextLower
  const rawPrimary = meta.messagesRaw[0]
    ? redactXaiSecrets(meta.messagesRaw[0], knownSecrets)
    : undefined
  const namesLower = meta.names.map((n) => n.toLowerCase())
  const codesUpper = meta.errorCodes.map((c) => c.toUpperCase())
  const status = meta.statusCode

  // 1. Timeout vs User Cancellation
  if (
    namesLower.includes('timeouterror') ||
    codesUpper.some((c) =>
      [
        'ETIMEDOUT',
        'UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_HEADERS_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT'
      ].includes(c)
    ) ||
    text.includes('timed out') ||
    text.includes('timeout')
  ) {
    return createNormalizedError(
      'TIMEOUT',
      'Request to xAI API timed out. Please try again.',
      true,
      status ?? 408,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  if (
    namesLower.includes('aborterror') ||
    codesUpper.includes('ABORT_ERR') ||
    text.includes('abort') ||
    text.includes('cancelled') ||
    text.includes('canceled')
  ) {
    return createNormalizedError(
      'OPERATION_ABORTED',
      'xAI request was cancelled.',
      false,
      status,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 2. Network / Socket failures
  if (
    codesUpper.some((c) =>
      [
        'ENOTFOUND',
        'ECONNREFUSED',
        'ECONNRESET',
        'EAI_AGAIN',
        'EHOSTUNREACH',
        'ENETUNREACH'
      ].includes(c)
    ) ||
    text.includes('fetch failed') ||
    text.includes('network error') ||
    text.includes('socket hang up') ||
    text.includes('econnreset') ||
    text.includes('enotfound') ||
    text.includes('econnrefused')
  ) {
    return createNormalizedError(
      'NETWORK_ERROR',
      'Unable to reach xAI API servers (api.x.ai). Check your internet connection and firewall settings.',
      true,
      status,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 3. Quota / Credits Exhaustion (402 or billing spend limits)
  if (
    status === 402 ||
    text.includes('insufficient credits') ||
    text.includes('out of credits') ||
    text.includes('spending limit') ||
    text.includes('quota exceeded') ||
    text.includes('insufficient_quota') ||
    text.includes('payment required')
  ) {
    return createNormalizedError(
      'QUOTA_EXCEEDED',
      'xAI API credits or spending limit exhausted. Check your xAI Console billing (consumer Grok subscriptions do not include API credits).',
      false,
      status ?? 402,
      undefined,
      meta.requestId,
      knownSecrets
    )
  }

  // 4. Authentication & Permission failures (omit raw body details to guarantee zero arbitrary-key leakage)
  if (
    status === 401 ||
    text.includes('invalid_api_key') ||
    text.includes('invalid api key') ||
    text.includes('incorrect api key') ||
    text.includes('unauthenticated') ||
    text.includes('unauthorized') ||
    text.includes('invalid token')
  ) {
    return createNormalizedError(
      'AUTHENTICATION_FAILED',
      'xAI authentication failed. Please verify your xAI API key in Settings.',
      false,
      status ?? 401,
      undefined,
      meta.requestId,
      knownSecrets
    )
  }

  if (
    status === 403 ||
    text.includes('permission denied') ||
    text.includes('forbidden') ||
    text.includes('access denied') ||
    text.includes('does not have permission') ||
    text.includes('team_restricted')
  ) {
    return createNormalizedError(
      'PERMISSION_DENIED',
      'xAI denied access for this API key or team permissions.',
      false,
      status ?? 403,
      undefined,
      meta.requestId,
      knownSecrets
    )
  }

  // 5. Context Length Exceeded (413 or token limit errors)
  if (
    status === 413 ||
    text.includes('context_length_exceeded') ||
    text.includes('maximum context length') ||
    text.includes('context window') ||
    text.includes('prompt is too long') ||
    text.includes('too many tokens')
  ) {
    return createNormalizedError(
      'CONTEXT_LENGTH_EXCEEDED',
      'The prompt or retrieved context exceeds the selected Grok model token limit.',
      false,
      status,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 6. Rate Limited (429)
  if (status === 429 || text.includes('rate limit') || text.includes('too many requests')) {
    const retryNote = meta.retryAfterSeconds
      ? ` Retry after ${meta.retryAfterSeconds}s.`
      : ' Please wait briefly and retry.'
    return createNormalizedError(
      'RATE_LIMITED',
      `xAI API rate limit reached.${retryNote}`,
      true,
      429,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 7. Model Not Found (404)
  if (
    status === 404 ||
    text.includes('model_not_found') ||
    (text.includes('model') &&
      (text.includes('not found') ||
        text.includes('does not exist') ||
        text.includes('unavailable')))
  ) {
    return createNormalizedError(
      'MODEL_NOT_FOUND',
      'The requested xAI Grok model was not found or is not accessible with this API key.',
      false,
      status ?? 404,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 8. Empty output / SDK stream validation failures (5xx-equivalent recovery)
  if (
    namesLower.includes('ai_nooutputgeneratederror') ||
    namesLower.includes('ai_typevalidationerror') ||
    namesLower.includes('ai_jsonparseerror') ||
    text.includes('no output generated')
  ) {
    return createNormalizedError(
      'SERVER_ERROR',
      'xAI returned an empty or invalid response payload. Please retry.',
      true,
      status ?? 502,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 9. Bad / Invalid Request (400 / 422)
  if (
    status === 400 ||
    status === 422 ||
    text.includes('invalid_request_error') ||
    text.includes('invalid argument') ||
    text.includes('unsupported parameter')
  ) {
    return createNormalizedError(
      'INVALID_REQUEST',
      'xAI rejected the request due to invalid parameters or unsupported options.',
      false,
      status ?? 400,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  // 10. Provider Server Errors (5xx)
  if (status !== undefined && status >= 500) {
    return createNormalizedError(
      'SERVER_ERROR',
      `xAI API service is temporarily unavailable (HTTP ${status}). Please try again shortly.`,
      true,
      status,
      rawPrimary,
      meta.requestId,
      knownSecrets
    )
  }

  return createNormalizedError(
    'UNKNOWN_ERROR',
    'An unexpected error occurred while communicating with xAI.',
    false,
    status,
    rawPrimary,
    meta.requestId,
    knownSecrets
  )
}
