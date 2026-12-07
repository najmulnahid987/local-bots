import { isIP } from 'node:net'
import { ProviderAdapterError } from '../types'

export const OLLAMA_DEFAULT_HOST = '127.0.0.1'
export const OLLAMA_DEFAULT_PORT = 11434
export const OLLAMA_DEFAULT_BASE_URL = `http://${OLLAMA_DEFAULT_HOST}:${OLLAMA_DEFAULT_PORT}`

const ALLOWED_LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1'])

function createEndpointValidationError(message: string): ProviderAdapterError {
  return new ProviderAdapterError({
    code: 'INVALID_REQUEST',
    message,
    retryable: false
  })
}

function normalizeHostname(rawHostname: string): string {
  const lowered = rawHostname.trim().toLowerCase()
  if (lowered.startsWith('[') && lowered.endsWith(']')) {
    return lowered.slice(1, -1)
  }
  return lowered
}

/**
 * Strictly validates and normalizes an Ollama local base URL.
 *
 * Security Invariants:
 * 1. Permits HTTP exclusively for exact loopback hosts (`127.0.0.1`, `localhost`, `[::1]`).
 * 2. Rejects HTTPS/WS/file/etc., embedded credentials, queries, fragments, and non-root paths.
 * 3. Rejects arbitrary hostnames, wildcard addresses (`0.0.0.0`), and private LAN/link-local IPs.
 * 4. Validates explicit port bounds (`1..65535`), defaulting to `11434` when omitted.
 */
export function validateOllamaBaseUrl(rawBaseUrl?: string | null): string {
  const candidate =
    rawBaseUrl === undefined || rawBaseUrl === null || rawBaseUrl.trim() === ''
      ? OLLAMA_DEFAULT_BASE_URL
      : rawBaseUrl.trim()

  if (candidate.length > 256 || /[\r\n\t\0]/.test(candidate)) {
    throw createEndpointValidationError('Invalid Ollama endpoint URL format.')
  }

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw createEndpointValidationError('Invalid Ollama endpoint URL.')
  }

  if (parsed.protocol !== 'http:') {
    throw createEndpointValidationError(
      'Ollama local endpoint must use HTTP over validated loopback only.'
    )
  }

  if (parsed.username || parsed.password) {
    throw createEndpointValidationError('Ollama endpoint URL must not include credentials.')
  }

  if (parsed.search || parsed.hash) {
    throw createEndpointValidationError(
      'Ollama endpoint URL must not include query parameters or fragments.'
    )
  }

  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    throw createEndpointValidationError(
      'Ollama endpoint URL must point to the server root without a subpath.'
    )
  }

  const normalizedHost = normalizeHostname(parsed.hostname)
  if (!normalizedHost || !ALLOWED_LOOPBACK_HOSTNAMES.has(normalizedHost)) {
    throw createEndpointValidationError(
      'Ollama endpoint host must be a validated loopback address (127.0.0.1, localhost, or [::1]).'
    )
  }

  // Extra defense-in-depth check on IP literals
  const ipVersion = isIP(normalizedHost)
  if (ipVersion === 4 && normalizedHost !== '127.0.0.1') {
    throw createEndpointValidationError('Only IPv4 loopback 127.0.0.1 is permitted for Ollama.')
  }
  if (ipVersion === 6 && normalizedHost !== '::1') {
    throw createEndpointValidationError('Only IPv6 loopback [::1] is permitted for Ollama.')
  }

  let port = OLLAMA_DEFAULT_PORT
  if (parsed.port !== '') {
    const numericPort = Number(parsed.port)
    if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
      throw createEndpointValidationError('Ollama endpoint port must be between 1 and 65535.')
    }
    port = numericPort
  }

  const formattedHost = normalizedHost === '::1' ? '[::1]' : normalizedHost
  return `http://${formattedHost}:${port}`
}

/**
 * Builds and re-validates a concrete Ollama API request URL against the strict loopback boundary.
 */
export function buildValidatedOllamaApiUrl(
  baseUrl: string | undefined | null,
  apiPath: `/api/${string}`
): string {
  const normalizedBase = validateOllamaBaseUrl(baseUrl)
  if (!apiPath.startsWith('/api/') || apiPath.includes('..') || /[?#\s]/.test(apiPath)) {
    throw createEndpointValidationError('Invalid Ollama API path.')
  }

  const target = new URL(apiPath, `${normalizedBase}/`)
  const expectedBase = new URL(normalizedBase)
  if (
    target.protocol !== 'http:' ||
    target.origin !== expectedBase.origin ||
    target.pathname !== apiPath
  ) {
    throw createEndpointValidationError(
      'Constructed Ollama request URL failed loopback verification.'
    )
  }

  return target.toString()
}

/**
 * Checks whether an HTTP status code or fetch Response indicates an unexpected redirect.
 */
export function assertNoOllamaRedirect(response: Pick<Response, 'status' | 'redirected'>): void {
  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: 'Unexpected HTTP redirect from local Ollama endpoint was blocked.',
      statusCode: response.status,
      retryable: false
    })
  }
}
