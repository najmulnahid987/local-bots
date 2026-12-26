import type { OllamaServerHealthDto, OllamaHealthState } from '../../../shared/ollama-runtime'
import { toJsonSchemaParameters } from '../../agents/ai-sdk-tool-mapper'
import type { OllamaRunningModelDto } from '../../../shared/ollama-recommendations'
import type { LocalModelTestResultDto } from '../../../shared/ollama-onboarding'
import type {
  ConnectionTestResult,
  GenerateTextOptions,
  GenerateTextResult,
  ModelDescriptor,
  ProviderAdapter,
  ProviderError,
  StreamTextChunk,
  TokenUsage,
  ToolCall
} from '../types'
import {
  createOllamaTimeoutError,
  ProviderAdapterError,
  sanitizeOllamaError,
  type OllamaTimeoutCategory
} from './errors'
import {
  assertNoOllamaRedirect,
  buildValidatedOllamaApiUrl,
  OLLAMA_DEFAULT_BASE_URL,
  validateOllamaBaseUrl
} from './endpoint-security'
import {
  buildOllamaModelDescriptor,
  isOllamaChatCapable,
  parseOllamaShowResponse,
  parseOllamaTagsResponse,
  parseOllamaVersionResponse,
  resolveOllamaNativeCapabilities
} from './model-metadata'
import {
  DEFAULT_OLLAMA_CONNECTION_TEST_TIMEOUT_MS,
  DEFAULT_OLLAMA_DISCOVERY_TIMEOUT_MS,
  DEFAULT_OLLAMA_GENERATION_TIMEOUT_MS,
  DEFAULT_OLLAMA_TOTAL_GENERATION_TIMEOUT_MS,
  DEFAULT_OLLAMA_PULL_TIMEOUT_MS,
  DEFAULT_OLLAMA_SHOW_TIMEOUT_MS,
  ollamaChatResponseSchema,
  ollamaModelIdSchema,
  ollamaPsResponseSchema,
  ollamaPullStreamEventSchema,
  type OllamaAdapterOptions,
  type OllamaChatResponse,
  type OllamaPullStreamEvent,
  type OllamaShowResponse
} from './types'
import { providerRegistry } from '../provider-registry'

function composeTimeoutAbortSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
  totalDeadlineMs?: number,
  initialCategory: OllamaTimeoutCategory = 'endpoint'
): {
  signal: AbortSignal
  isTimedOut: () => boolean
  getTimeoutReason: () => 'idle' | 'total' | null
  getTimeoutCategory: () => OllamaTimeoutCategory | null
  isCallerAborted: () => boolean
  markStreamStarted: () => void
  touch: () => void
  cleanup: () => void
} {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let totalTimer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  let timeoutReason: 'idle' | 'total' | null = null
  let activeCategory: OllamaTimeoutCategory = initialCategory
  let firedCategory: OllamaTimeoutCategory | null = null
  let callerAborted = false

  const clearIdleTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const clearTotalTimer = (): void => {
    if (totalTimer) {
      clearTimeout(totalTimer)
      totalTimer = undefined
    }
  }

  const clearTimers = (): void => {
    clearIdleTimer()
    clearTotalTimer()
  }

  const abortForTimeout = (
    reason: 'idle' | 'total',
    category: OllamaTimeoutCategory,
    message: string
  ): void => {
    if (callerAborted || controller.signal.aborted) {
      return
    }
    timedOut = true
    timeoutReason = reason
    firedCategory = category
    clearTimers()
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort)
    }
    controller.abort(createOllamaTimeoutError(category, message))
  }

  const scheduleIdleTimeout = (): void => {
    clearIdleTimer()
    timer = setTimeout(() => {
      timer = undefined
      const msg =
        activeCategory === 'initial_response'
          ? `Ollama initial response timed out after ${timeoutMs}ms.`
          : activeCategory === 'connection'
            ? `Ollama server connection timed out after ${timeoutMs}ms.`
            : activeCategory === 'stream_idle'
              ? `Ollama stream stalled with no data for ${timeoutMs}ms.`
              : `Ollama request timed out after ${timeoutMs}ms.`
      abortForTimeout('idle', activeCategory, msg)
    }, timeoutMs)
  }

  const onCallerAbort = (): void => {
    if (timedOut || controller.signal.aborted) {
      return
    }
    callerAborted = true
    clearTimers()
    controller.abort(
      callerSignal?.reason ?? new DOMException('Request aborted by caller.', 'AbortError')
    )
  }

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort()
      return {
        signal: controller.signal,
        isTimedOut: () => false,
        getTimeoutReason: () => null,
        getTimeoutCategory: () => null,
        isCallerAborted: () => true,
        markStreamStarted: () => {},
        touch: () => {},
        cleanup: () => {}
      }
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true })
  }

  scheduleIdleTimeout()
  if (
    typeof totalDeadlineMs === 'number' &&
    totalDeadlineMs > 0 &&
    Number.isFinite(totalDeadlineMs)
  ) {
    totalTimer = setTimeout(() => {
      totalTimer = undefined
      abortForTimeout(
        'total',
        'total_deadline',
        `Ollama generation exceeded total request deadline of ${totalDeadlineMs}ms.`
      )
    }, totalDeadlineMs)
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    getTimeoutReason: () => timeoutReason,
    getTimeoutCategory: () => firedCategory,
    isCallerAborted: () => callerAborted,
    markStreamStarted: () => {
      if (!timedOut && !callerAborted && !controller.signal.aborted) {
        activeCategory = 'stream_idle'
        scheduleIdleTimeout()
      }
    },
    touch: () => {
      if (!timedOut && !callerAborted && !controller.signal.aborted) {
        if (activeCategory === 'initial_response') {
          activeCategory = 'stream_idle'
        }
        scheduleIdleTimeout()
      }
    },
    cleanup: () => {
      clearTimers()
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    }
  }
}

function resolveExecutionError(
  err: unknown,
  timeoutMs: number,
  isTimedOut: () => boolean,
  isCallerAborted: () => boolean,
  callerSignal?: AbortSignal,
  getTimeoutReason?: () => 'idle' | 'total' | null,
  totalTimeoutMs?: number,
  getTimeoutCategory?: () => OllamaTimeoutCategory | null
): unknown {
  if (isCallerAborted() || callerSignal?.aborted) {
    return new DOMException('Ollama request was cancelled.', 'AbortError')
  }
  if (isTimedOut()) {
    const category = getTimeoutCategory?.() ?? 'endpoint'
    const reason = getTimeoutReason?.()
    if (reason === 'total' && totalTimeoutMs) {
      return createOllamaTimeoutError(
        'total_deadline',
        `Ollama generation exceeded total request deadline of ${totalTimeoutMs}ms.`
      )
    }
    return createOllamaTimeoutError(category, `Ollama request timed out after ${timeoutMs}ms.`)
  }
  return err
}

function mapOllamaFinishReason(
  doneReason: string | undefined,
  toolCalls?: ReadonlyArray<ToolCall>
): GenerateTextResult['finishReason'] {
  if (toolCalls && toolCalls.length > 0) {
    return 'tool_calls'
  }
  const normalized = (doneReason ?? 'stop').trim().toLowerCase()
  if (normalized === 'stop') return 'stop'
  if (normalized === 'length') return 'length'
  return 'other'
}

interface OllamaOutboundMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  images?: string[]
  tool_calls?: Array<{
    function: {
      name: string
      arguments: Record<string, unknown>
    }
  }>
  tool_name?: string
}

function buildOllamaChatMessages(options: GenerateTextOptions): OllamaOutboundMessage[] {
  const payloadMessages: OllamaOutboundMessage[] = []

  const trimmedSystem = options.systemPrompt?.trim()
  if (trimmedSystem) {
    payloadMessages.push({
      role: 'system',
      content: trimmedSystem
    })
  }

  for (const msg of options.messages) {
    let contentText: string
    const images: string[] = []

    if (typeof msg.content === 'string') {
      contentText = msg.content
    } else {
      const textParts: string[] = []
      for (const part of msg.content) {
        if (part.type === 'text') {
          textParts.push(part.text)
        } else if (part.type === 'image') {
          images.push(part.data)
        }
      }
      contentText = textParts.join('\n')
    }

    const outbound: OllamaOutboundMessage = {
      role: msg.role,
      content: contentText,
      ...(images.length > 0 ? { images } : {})
    }

    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      outbound.tool_calls = msg.toolCalls.map((tc) => ({
        function: {
          name: tc.name,
          arguments:
            tc.arguments && typeof tc.arguments === 'object' && !Array.isArray(tc.arguments)
              ? tc.arguments
              : {}
        }
      }))
    } else if (msg.role === 'tool' && msg.name && msg.name.trim().length > 0) {
      outbound.tool_name = msg.name.trim()
    }

    payloadMessages.push(outbound)
  }

  return payloadMessages
}

function extractOllamaToolCalls(parsed: OllamaChatResponse): ToolCall[] | undefined {
  const rawCalls = parsed.message?.tool_calls
  if (!Array.isArray(rawCalls) || rawCalls.length === 0) {
    return undefined
  }

  return rawCalls.map((call, idx) => ({
    id: `ollama_call_${idx + 1}`,
    name: call.function.name,
    arguments: call.function.arguments ?? {}
  }))
}

function extractOllamaUsage(parsed: OllamaChatResponse): TokenUsage {
  const promptTokens =
    typeof parsed.prompt_eval_count === 'number' && Number.isFinite(parsed.prompt_eval_count)
      ? Math.max(0, Math.floor(parsed.prompt_eval_count))
      : 0
  const completionTokens =
    typeof parsed.eval_count === 'number' && Number.isFinite(parsed.eval_count)
      ? Math.max(0, Math.floor(parsed.eval_count))
      : 0
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens
  }
}

/**
 * Local-first Ollama provider adapter communicating directly with the official Ollama REST API
 * (`GET /api/version`, `GET /api/tags`, `POST /api/show`, `POST /api/chat`) over strictly
 * validated loopback HTTP (`http://127.0.0.1:11434` / `localhost` / `[::1]`).
 *
 * Security & Privacy Invariants:
 * 1. Credential-free: never reads, stores, or transmits API keys or Authorization headers.
 * 2. Strict loopback enforcement on every request; blocks redirects, non-loopback hosts, and private LANs.
 * 3. Never silently routes failed requests to cloud providers.
 * 4. Conservative capability checks: never forwards tools or images to models lacking verified support.
 */
export class OllamaAdapter implements ProviderAdapter {
  public readonly providerId = 'ollama' as const

  private readonly baseURL: string
  private readonly fetchFn: typeof fetch
  private readonly connectionTestTimeoutMs: number
  private readonly discoveryTimeoutMs: number
  private readonly showTimeoutMs: number
  private readonly generationTimeoutMs: number
  private readonly generationTotalTimeoutMs: number
  private readonly pullTimeoutMs: number
  private readonly thinkingCapabilityCache = new Map<string, boolean>()
  private readonly modelShowCache = new Map<
    string,
    {
      readonly digest: string
      readonly modifiedAt: string
      readonly descriptor: ModelDescriptor
    }
  >()

  constructor(options: OllamaAdapterOptions = {}) {
    this.baseURL = validateOllamaBaseUrl(options.baseURL ?? OLLAMA_DEFAULT_BASE_URL)
    this.fetchFn = options.fetchFn ?? globalThis.fetch
    this.connectionTestTimeoutMs =
      options.connectionTestTimeoutMs ?? DEFAULT_OLLAMA_CONNECTION_TEST_TIMEOUT_MS
    this.discoveryTimeoutMs = options.discoveryTimeoutMs ?? DEFAULT_OLLAMA_DISCOVERY_TIMEOUT_MS
    this.showTimeoutMs = options.showTimeoutMs ?? DEFAULT_OLLAMA_SHOW_TIMEOUT_MS
    this.generationTimeoutMs = options.generationTimeoutMs ?? DEFAULT_OLLAMA_GENERATION_TIMEOUT_MS
    this.generationTotalTimeoutMs =
      options.generationTotalTimeoutMs ?? DEFAULT_OLLAMA_TOTAL_GENERATION_TIMEOUT_MS
    this.pullTimeoutMs = options.pullTimeoutMs ?? DEFAULT_OLLAMA_PULL_TIMEOUT_MS
  }

  private resolveTargetBaseUrl(overrideUrl?: string): string {
    return validateOllamaBaseUrl(overrideUrl ?? this.baseURL)
  }

  private async executeLoopbackFetch(
    baseUrl: string,
    apiPath: `/api/${string}`,
    init: RequestInit,
    timeoutMs: number,
    callerSignal?: AbortSignal
  ): Promise<Response> {
    const targetUrl = buildValidatedOllamaApiUrl(baseUrl, apiPath)
    const timeoutCategory: OllamaTimeoutCategory =
      apiPath === '/api/version' || apiPath === '/api/ps'
        ? 'connection'
        : apiPath === '/api/chat'
          ? 'initial_response'
          : 'endpoint'
    const composed = composeTimeoutAbortSignal(timeoutMs, callerSignal, undefined, timeoutCategory)

    try {
      const response = await this.fetchFn(targetUrl, {
        ...init,
        redirect: 'manual',
        signal: composed.signal
      })

      assertNoOllamaRedirect(response)
      return response
    } catch (err) {
      throw resolveExecutionError(
        err,
        timeoutMs,
        composed.isTimedOut,
        composed.isCallerAborted,
        callerSignal,
        composed.getTimeoutReason,
        undefined,
        composed.getTimeoutCategory
      )
    } finally {
      composed.cleanup()
    }
  }

  private async fetchJson<T>(
    baseUrl: string,
    apiPath: `/api/${string}`,
    init: RequestInit,
    timeoutMs: number,
    callerSignal?: AbortSignal
  ): Promise<{ status: number; data: T }> {
    const response = await this.executeLoopbackFetch(
      baseUrl,
      apiPath,
      init,
      timeoutMs,
      callerSignal
    )

    let rawText: string
    try {
      rawText = await response.text()
    } catch (err) {
      throw new ProviderAdapterError({
        code: 'NETWORK_ERROR',
        message: 'Failed to read response from local Ollama server.',
        statusCode: response.status,
        retryable: true,
        details: err instanceof Error ? err.message : String(err)
      })
    }

    if (!response.ok) {
      let parsedErrMsg: string | undefined
      try {
        const errJson = JSON.parse(rawText) as { error?: unknown }
        if (typeof errJson?.error === 'string' && errJson.error.trim().length > 0) {
          parsedErrMsg = errJson.error.trim()
        }
      } catch {
        // Non-JSON error body
      }
      throw new ProviderAdapterError(
        sanitizeOllamaError(
          {
            statusCode: response.status,
            message: parsedErrMsg || `Ollama server returned HTTP ${response.status}.`
          },
          { statusCode: response.status }
        )
      )
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawText)
    } catch (err) {
      throw new ProviderAdapterError({
        code: 'SERVER_ERROR',
        message: 'Local Ollama server returned invalid JSON.',
        statusCode: response.status,
        retryable: false,
        details: err instanceof Error ? err.message : String(err)
      })
    }

    return {
      status: response.status,
      data: parsedJson as T
    }
  }

  /**
   * Fetches model metadata from POST /api/show for a specific exact model identifier.
   */
  public async showModel(
    modelId: string,
    endpointUrl?: string,
    signal?: AbortSignal
  ): Promise<OllamaShowResponse> {
    const idCheck = ollamaModelIdSchema.safeParse(modelId)
    if (!idCheck.success) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'Invalid Ollama model identifier.',
        retryable: false
      })
    }

    const baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/show',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: idCheck.data })
        },
        this.showTimeoutMs,
        signal
      )
      const show = parseOllamaShowResponse(data)
      const supportsThinking =
        Array.isArray(show.capabilities) &&
        show.capabilities.some((c) => typeof c === 'string' && c.toLowerCase() === 'thinking')
      this.thinkingCapabilityCache.set(`${baseUrl}|${idCheck.data}`, supportsThinking)
      return show
    } catch (err) {
      throw new ProviderAdapterError(sanitizeOllamaError(err, { modelId: idCheck.data }))
    }
  }

  /**
   * Tests local Ollama reachability, API compatibility, installed model discovery,
   * and optional specific model usability verification.
   */
  public async testConnection(
    _apiKey: string,
    modelId?: string,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    return this.testEndpointConnection(this.baseURL, modelId, signal)
  }

  /**
   * Performs a lightweight loopback health & compatibility check against GET /api/version.
   * Reused by both connection testing and runtime startup polling.
   */
  public async checkServerHealth(
    endpointUrl?: string,
    signal?: AbortSignal
  ): Promise<OllamaServerHealthDto> {
    const startMs = performance.now()
    let baseUrl: string

    try {
      baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    } catch (err) {
      const sanitized = sanitizeOllamaError(err)
      return {
        reachable: false,
        state: 'unavailable',
        endpointUrl: OLLAMA_DEFAULT_BASE_URL,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        error: {
          code: sanitized.code,
          message: sanitized.message,
          retryable: sanitized.retryable
        }
      }
    }

    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/version',
        { method: 'GET' },
        this.connectionTestTimeoutMs,
        signal
      )
      const version = parseOllamaVersionResponse(data)
      return {
        reachable: true,
        state: 'healthy',
        endpointUrl: baseUrl,
        version,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs))
      }
    } catch (err) {
      const sanitized = sanitizeOllamaError(err)
      const state: OllamaHealthState =
        sanitized.code === 'TIMEOUT'
          ? 'timeout'
          : sanitized.code === 'INVALID_REQUEST' && sanitized.message.includes('incompatible')
            ? 'incompatible'
            : sanitized.code === 'SERVER_ERROR'
              ? 'invalid_response'
              : sanitized.message.includes('refused')
                ? 'refused'
                : 'unavailable'

      return {
        reachable: false,
        state,
        endpointUrl: baseUrl,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        error: {
          code: sanitized.code,
          message: sanitized.message,
          retryable: sanitized.retryable
        }
      }
    }
  }

  public async testEndpointConnection(
    endpointUrl: string,
    modelId?: string,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    const startMs = performance.now()
    const trimmedModelId = modelId?.trim() || undefined

    // 1. Verify /api/version reachability & compatibility via shared health helper
    const health = await this.checkServerHealth(endpointUrl, signal)
    if (!health.reachable || !health.version) {
      const connectionState =
        health.state === 'timeout'
          ? 'timeout'
          : health.state === 'incompatible'
            ? 'incompatible'
            : health.state === 'invalid_response'
              ? 'invalid_response'
              : health.state === 'refused'
                ? 'refused'
                : 'unavailable'
      return {
        success: false,
        latencyMs: health.latencyMs,
        testedModelId: trimmedModelId ?? '',
        connectionState,
        error: health.error
          ? {
              code: health.error.code as ConnectionTestResult['error'] extends { code: infer C }
                ? C
                : never,
              message: health.error.message,
              retryable: health.error.retryable
            }
          : undefined
      }
    }
    const baseUrl = health.endpointUrl
    const serverVersion = health.version

    // 2. Discover installed models via GET /api/tags
    let tagEntries
    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/tags',
        { method: 'GET' },
        this.discoveryTimeoutMs,
        signal
      )
      tagEntries = parseOllamaTagsResponse(data)
    } catch (err) {
      const sanitized = sanitizeOllamaError(err)
      return {
        success: false,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        testedModelId: trimmedModelId ?? '',
        serverVersion,
        connectionState: sanitized.code === 'TIMEOUT' ? 'timeout' : 'invalid_response',
        error: sanitized
      }
    }

    // 3. Enrich discovered models with /api/show metadata (best effort for list; strict for requested modelId)
    const discoveredModels: ModelDescriptor[] = []
    const showById = new Map<string, OllamaShowResponse>()
    for (const entry of tagEntries) {
      const exactId = (entry.name || entry.model || '').trim()
      let showData: OllamaShowResponse | undefined
      try {
        showData = await this.showModel(exactId, baseUrl, signal)
        showById.set(exactId, showData)
      } catch (err) {
        if (trimmedModelId === exactId) {
          const sanitized = sanitizeOllamaError(err, { modelId: exactId })
          return {
            success: false,
            latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
            testedModelId: exactId,
            serverVersion,
            connectionState: 'model_unavailable',
            error: sanitized,
            availableModels: tagEntries.map((e) => e.name!)
          }
        }
      }
      discoveredModels.push(buildOllamaModelDescriptor(entry, showData))
    }

    const availableModels = discoveredModels.map((m) => m.id)

    // 4. If a specific modelId was requested, verify it actually exists and is chat-usable
    if (trimmedModelId) {
      const matched = discoveredModels.find((m) => m.id === trimmedModelId)
      if (!matched) {
        return {
          success: false,
          latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
          testedModelId: trimmedModelId,
          serverVersion,
          connectionState: 'model_unavailable',
          error: {
            code: 'MODEL_NOT_FOUND',
            message: `Ollama model '${trimmedModelId}' is not installed on the local server.`,
            retryable: false
          },
          availableModels,
          discoveredModels
        }
      }

      const showData = showById.get(trimmedModelId)
      if (!isOllamaChatCapable(showData)) {
        return {
          success: false,
          latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
          testedModelId: trimmedModelId,
          serverVersion,
          connectionState: 'model_unavailable',
          error: {
            code: 'UNSUPPORTED_CAPABILITY',
            message: `Ollama model '${trimmedModelId}' does not support chat completion.`,
            retryable: false
          },
          availableModels,
          discoveredModels
        }
      }

      return {
        success: true,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        testedModelId: trimmedModelId,
        serverVersion,
        connectionState: 'model_verified',
        availableModels,
        discoveredModels
      }
    }

    return {
      success: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
      testedModelId: availableModels[0] ?? '',
      serverVersion,
      connectionState: availableModels.length > 0 ? 'reachable_with_models' : 'reachable_no_models',
      availableModels,
      discoveredModels
    }
  }

  public async discoverAvailableModels(
    _apiKey: string,
    signal?: AbortSignal
  ): Promise<readonly string[]> {
    return this.listInstalledModelIds(this.baseURL, signal)
  }

  public async listInstalledModelIds(
    endpointUrl: string = this.baseURL,
    signal?: AbortSignal
  ): Promise<readonly string[]> {
    const baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/tags',
        { method: 'GET' },
        this.discoveryTimeoutMs,
        signal
      )
      return parseOllamaTagsResponse(data).map((e) => (e.name || e.model || '').trim())
    } catch (err) {
      throw new ProviderAdapterError(sanitizeOllamaError(err))
    }
  }

  public async discoverModelMetadata(
    _apiKey: string,
    signal?: AbortSignal
  ): Promise<ReadonlyArray<ModelDescriptor>> {
    return this.discoverEndpointModelMetadata(this.baseURL, signal)
  }

  public invalidateModelDiscoveryCache(endpointUrl?: string): void {
    if (!endpointUrl) {
      this.modelShowCache.clear()
      return
    }
    const baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    const prefix = `${baseUrl}::`
    for (const key of this.modelShowCache.keys()) {
      if (key.startsWith(prefix)) {
        this.modelShowCache.delete(key)
      }
    }
  }

  public async discoverEndpointModelMetadata(
    endpointUrl: string,
    signal?: AbortSignal
  ): Promise<ReadonlyArray<ModelDescriptor>> {
    const baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/tags',
        { method: 'GET' },
        this.discoveryTimeoutMs,
        signal
      )
      const entries = parseOllamaTagsResponse(data)
      const prefix = `${baseUrl}::`
      const activeKeys = new Set<string>()
      const descriptors: Array<ModelDescriptor | undefined> = new Array(entries.length)
      const uncachedIndices: number[] = []

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const exactId = (entry.name || entry.model || '').trim()
        const cacheKey = `${prefix}${exactId}`
        activeKeys.add(cacheKey)
        const digest = (entry.digest ?? '').trim()
        const modifiedAt = (entry.modified_at ?? '').trim()
        const cached = this.modelShowCache.get(cacheKey)
        const digestMatch = digest.length > 0 ? cached?.digest === digest : cached?.digest === ''
        const modifiedMatch =
          modifiedAt.length > 0 ? cached?.modifiedAt === modifiedAt : cached?.modifiedAt === ''
        if (
          cached &&
          (digest.length > 0 || modifiedAt.length > 0) &&
          digestMatch &&
          modifiedMatch
        ) {
          descriptors[i] = cached.descriptor
        } else {
          uncachedIndices.push(i)
        }
      }

      // Evict deleted models from /api/show cache for this endpoint
      for (const key of this.modelShowCache.keys()) {
        if (key.startsWith(prefix) && !activeKeys.has(key)) {
          this.modelShowCache.delete(key)
        }
      }

      // Fetch missing or changed model metadata with bounded concurrency (max 4)
      if (uncachedIndices.length > 0) {
        const concurrency = Math.min(4, uncachedIndices.length)
        let cursor = 0
        const runWorker = async (): Promise<void> => {
          while (cursor < uncachedIndices.length) {
            const idx = uncachedIndices[cursor++]
            const entry = entries[idx]
            const exactId = (entry.name || entry.model || '').trim()
            let showData: OllamaShowResponse | undefined
            try {
              showData = await this.showModel(exactId, baseUrl, signal)
            } catch {
              // Preserve model entry with conservative defaults if /api/show fails on one model
            }
            const descriptor = buildOllamaModelDescriptor(entry, showData)
            descriptors[idx] = descriptor
            if (showData) {
              this.modelShowCache.set(`${prefix}${exactId}`, {
                digest: (entry.digest ?? '').trim(),
                modifiedAt: (entry.modified_at ?? '').trim(),
                descriptor
              })
            }
          }
        }
        await Promise.all(Array.from({ length: concurrency }, () => runWorker()))
      }

      return descriptors.filter((d): d is ModelDescriptor => d !== undefined)
    } catch (err) {
      throw new ProviderAdapterError(sanitizeOllamaError(err))
    }
  }

  /**
   * Lists models currently loaded in memory on the local Ollama server via GET /api/ps.
   * Used as runtime evidence for VRAM/offloading status; an empty list does NOT mean no models are installed.
   */
  public async listRunningModels(
    endpointUrl?: string,
    signal?: AbortSignal
  ): Promise<readonly OllamaRunningModelDto[]> {
    const baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/ps',
        { method: 'GET' },
        this.connectionTestTimeoutMs,
        signal
      )
      const parsed = ollamaPsResponseSchema.safeParse(data)
      if (!parsed.success) {
        throw new ProviderAdapterError({
          code: 'SERVER_ERROR',
          message: 'Ollama /api/ps returned a malformed running-models payload.',
          retryable: false
        })
      }

      return parsed.data.models
        .map((m): OllamaRunningModelDto | null => {
          const exactName = (m.name || m.model || '').trim()
          if (!exactName) return null
          return {
            name: exactName,
            model: (m.model || exactName).trim(),
            ...(typeof m.size === 'number' ? { sizeBytes: m.size } : {}),
            ...(typeof m.size_vram === 'number' ? { sizeVramBytes: m.size_vram } : {}),
            ...(typeof m.context_length === 'number' ? { contextLength: m.context_length } : {}),
            ...(m.digest ? { digest: m.digest } : {}),
            ...(m.expires_at ? { expiresAt: m.expires_at } : {})
          }
        })
        .filter((item): item is OllamaRunningModelDto => item !== null)
    } catch (err) {
      throw new ProviderAdapterError(sanitizeOllamaError(err))
    }
  }

  /**
   * Streams a local model pull via POST /api/pull (stream: true) over validated loopback HTTP.
   * Never enables `insecure: true`. Robustly handles partial lines, multi-event chunks,
   * blank lines, malformed JSON, embedded API error payloads, and unexpected EOF.
   */
  public async *pullModelStream(
    modelId: string,
    options: { readonly endpointUrl?: string; readonly signal?: AbortSignal } = {}
  ): AsyncIterable<
    | { readonly type: 'event'; readonly event: OllamaPullStreamEvent }
    | { readonly type: 'error'; readonly error: ProviderError }
  > {
    const idCheck = ollamaModelIdSchema.safeParse(modelId)
    if (!idCheck.success) {
      yield {
        type: 'error',
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid Ollama model identifier.',
          retryable: false
        }
      }
      return
    }

    let baseUrl: string
    try {
      baseUrl = this.resolveTargetBaseUrl(options.endpointUrl)
    } catch (err) {
      yield { type: 'error', error: sanitizeOllamaError(err, { modelId: idCheck.data }) }
      return
    }

    const composed = composeTimeoutAbortSignal(this.pullTimeoutMs, options.signal)
    let response: Response
    try {
      const targetUrl = buildValidatedOllamaApiUrl(baseUrl, '/api/pull')
      response = await this.fetchFn(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: idCheck.data, stream: true }),
        redirect: 'manual',
        signal: composed.signal
      })
      assertNoOllamaRedirect(response)
    } catch (err) {
      composed.cleanup()
      const resolved = resolveExecutionError(
        err,
        this.pullTimeoutMs,
        composed.isTimedOut,
        composed.isCallerAborted,
        options.signal
      )
      yield {
        type: 'error',
        error: sanitizeOllamaError(resolved, { modelId: idCheck.data })
      }
      return
    }

    if (!response.ok) {
      let errMsg = `Ollama server returned HTTP ${response.status}.`
      try {
        const rawText = await response.text()
        const parsedErr = JSON.parse(rawText) as { error?: unknown }
        if (typeof parsedErr?.error === 'string' && parsedErr.error.trim().length > 0) {
          errMsg = parsedErr.error.trim()
        }
      } catch {
        // Ignore error body parse failures
      }
      composed.cleanup()
      yield {
        type: 'error',
        error: sanitizeOllamaError(
          { statusCode: response.status, message: errMsg },
          { statusCode: response.status, modelId: idCheck.data }
        )
      }
      return
    }

    if (!response.body) {
      composed.cleanup()
      yield {
        type: 'error',
        error: {
          code: 'SERVER_ERROR',
          message: 'Ollama /api/pull response did not include a readable progress stream.',
          retryable: true
        }
      }
      return
    }

    // Response headers arrived: switch timeout phase from initial_response to stream_idle
    composed.markStreamStarted()

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: false })
    let buffer = ''
    let successStatusReceived = false

    const parseLine = (
      rawLine: string
    ):
      | { readonly kind: 'blank' }
      | {
          readonly kind: 'event'
          readonly event: OllamaPullStreamEvent
          readonly isSuccess: boolean
        }
      | { readonly kind: 'error'; readonly error: ProviderError } => {
      const trimmed = rawLine.trim()
      if (!trimmed) {
        return { kind: 'blank' }
      }

      let rawJson: unknown
      try {
        rawJson = JSON.parse(trimmed)
      } catch (parseErr) {
        return {
          kind: 'error',
          error: sanitizeOllamaError(parseErr, { modelId: idCheck.data })
        }
      }

      const parsed = ollamaPullStreamEventSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          kind: 'error',
          error: {
            code: 'SERVER_ERROR',
            message: 'Ollama /api/pull stream emitted a malformed progress event.',
            retryable: false
          }
        }
      }

      if (parsed.data.error) {
        return {
          kind: 'error',
          error: sanitizeOllamaError({ message: parsed.data.error }, { modelId: idCheck.data })
        }
      }

      const normalizedStatus = (parsed.data.status ?? '').trim().toLowerCase()
      const isSuccess = normalizedStatus === 'success'
      return { kind: 'event', event: parsed.data, isSuccess }
    }

    try {
      while (true) {
        const { value, done } = await reader.read()

        if (composed.isTimedOut()) {
          yield {
            type: 'error',
            error: sanitizeOllamaError(
              new DOMException(
                `Ollama pull timed out after ${this.pullTimeoutMs}ms.`,
                'TimeoutError'
              ),
              { modelId: idCheck.data }
            )
          }
          return
        }

        if (composed.isCallerAborted() || options.signal?.aborted) {
          yield {
            type: 'error',
            error: sanitizeOllamaError(
              new DOMException('Ollama pull monitoring was stopped by caller.', 'AbortError'),
              { modelId: idCheck.data }
            )
          }
          return
        }

        if (done) {
          break
        }

        // Extend active streaming deadline whenever Ollama delivers live bytes
        composed.touch()

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          const outcome = parseLine(line)
          if (outcome.kind === 'blank') continue
          if (outcome.kind === 'error') {
            yield { type: 'error', error: outcome.error }
            return
          }
          if (outcome.isSuccess) {
            successStatusReceived = true
          }
          yield { type: 'event', event: outcome.event }
          if (outcome.isSuccess) {
            return
          }
        }
      }

      buffer += decoder.decode()
      if (buffer.trim().length > 0) {
        const outcome = parseLine(buffer)
        if (outcome.kind === 'error') {
          yield { type: 'error', error: outcome.error }
          return
        }
        if (outcome.kind === 'event') {
          if (outcome.isSuccess) {
            successStatusReceived = true
          }
          yield { type: 'event', event: outcome.event }
          if (outcome.isSuccess) {
            return
          }
        }
      }

      if (!successStatusReceived) {
        yield {
          type: 'error',
          error: {
            code: 'NETWORK_ERROR',
            message: 'Ollama download stream ended unexpectedly before completion.',
            retryable: true
          }
        }
      }
    } catch (err) {
      const resolved = resolveExecutionError(
        err,
        this.pullTimeoutMs,
        composed.isTimedOut,
        composed.isCallerAborted,
        options.signal
      )
      yield {
        type: 'error',
        error: sanitizeOllamaError(resolved, { modelId: idCheck.data })
      }
    } finally {
      composed.cleanup()
      try {
        await reader.cancel()
      } catch {
        // Ignore reader cleanup errors
      }
    }
  }

  /**
   * Deletes an installed model from the local Ollama server via DELETE /api/delete.
   * Accepts an exact verified model ID only — never filesystem paths.
   */
  public async deleteModel(
    modelId: string,
    endpointUrl?: string,
    signal?: AbortSignal
  ): Promise<{ readonly deleted: true; readonly modelId: string }> {
    const idCheck = ollamaModelIdSchema.safeParse(modelId)
    if (!idCheck.success) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'Invalid Ollama model identifier.',
        retryable: false
      })
    }

    const baseUrl = this.resolveTargetBaseUrl(endpointUrl)
    try {
      const response = await this.executeLoopbackFetch(
        baseUrl,
        '/api/delete',
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: idCheck.data })
        },
        this.discoveryTimeoutMs,
        signal
      )

      const rawText = await response.text()
      if (!response.ok) {
        let parsedErrMsg: string | undefined
        if (rawText.trim().length > 0) {
          try {
            const errJson = JSON.parse(rawText) as { error?: unknown }
            if (typeof errJson?.error === 'string' && errJson.error.trim().length > 0) {
              parsedErrMsg = errJson.error.trim()
            }
          } catch {
            // Non-JSON error body
          }
        }
        throw new ProviderAdapterError(
          sanitizeOllamaError(
            {
              statusCode: response.status,
              message: parsedErrMsg || `Ollama server returned HTTP ${response.status}.`
            },
            { statusCode: response.status, modelId: idCheck.data }
          )
        )
      }

      if (rawText.trim().length > 0) {
        try {
          const parsedBody = JSON.parse(rawText) as { error?: unknown }
          if (typeof parsedBody?.error === 'string' && parsedBody.error.trim().length > 0) {
            throw new ProviderAdapterError(
              sanitizeOllamaError({ message: parsedBody.error }, { modelId: idCheck.data })
            )
          }
        } catch (err) {
          if (err instanceof ProviderAdapterError) throw err
          throw new ProviderAdapterError({
            code: 'SERVER_ERROR',
            message: 'Local Ollama server returned malformed JSON from /api/delete.',
            statusCode: response.status,
            retryable: false
          })
        }
      }

      this.modelShowCache.delete(`${baseUrl}::${idCheck.data}`)
      this.thinkingCapabilityCache.delete(`${baseUrl}::${idCheck.data}`)
      return { deleted: true, modelId: idCheck.data }
    } catch (err) {
      throw new ProviderAdapterError(sanitizeOllamaError(err, { modelId: idCheck.data }))
    }
  }

  /**
   * Executes a minimal, bounded local inference verification against POST /api/chat
   * using only the validated local Ollama endpoint (never cloud, never persisted).
   */
  public async testLocalModelInference(
    modelId: string,
    options: {
      readonly endpointUrl?: string
      readonly prompt?: string
      readonly maxTokens?: number
      readonly timeoutMs?: number
      readonly signal?: AbortSignal
    } = {}
  ): Promise<LocalModelTestResultDto> {
    const startMs = performance.now()
    const idCheck = ollamaModelIdSchema.safeParse(modelId)
    if (!idCheck.success) {
      return {
        success: false,
        modelId: modelId.trim(),
        endpointUrl: this.baseURL,
        latencyMs: 0,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid Ollama model identifier.',
          retryable: false
        },
        testedAt: Date.now()
      }
    }

    let baseUrl: string
    try {
      baseUrl = this.resolveTargetBaseUrl(options.endpointUrl)
    } catch (err) {
      const sanitized = sanitizeOllamaError(err, { modelId: idCheck.data })
      return {
        success: false,
        modelId: idCheck.data,
        endpointUrl: this.baseURL,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        error: {
          code: sanitized.code,
          message: sanitized.message,
          retryable: sanitized.retryable
        },
        testedAt: Date.now()
      }
    }

    const prompt = options.prompt ?? 'Reply with exactly: Orbit is ready.'
    const maxTokens = Math.min(64, Math.max(8, options.maxTokens ?? 32))
    const timeoutMs = Math.min(45_000, Math.max(2_000, options.timeoutMs ?? 25_000))

    try {
      // Confirm model identity and chat capability via /api/show first
      const showData = await this.showModel(idCheck.data, baseUrl, options.signal)
      if (!isOllamaChatCapable(showData)) {
        return {
          success: false,
          modelId: idCheck.data,
          endpointUrl: baseUrl,
          latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
          error: {
            code: 'UNSUPPORTED_CAPABILITY',
            message: `Model '${idCheck.data}' does not advertise chat completion support (it may be an embedding-only model).`,
            retryable: false
          },
          testedAt: Date.now()
        }
      }

      const supportsThinking =
        Array.isArray(showData.capabilities) &&
        showData.capabilities.some((c) => typeof c === 'string' && c.toLowerCase() === 'thinking')

      const payload: Record<string, unknown> = {
        model: idCheck.data,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        ...(supportsThinking ? { think: false } : {}),
        options: {
          temperature: 0,
          num_predict: maxTokens
        }
      }

      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        },
        timeoutMs,
        options.signal
      )

      const parsed = ollamaChatResponseSchema.safeParse(data)
      if (!parsed.success) {
        return {
          success: false,
          modelId: idCheck.data,
          endpointUrl: baseUrl,
          latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
          error: {
            code: 'SERVER_ERROR',
            message: 'Ollama /api/chat returned a malformed verification response.',
            retryable: true
          },
          testedAt: Date.now()
        }
      }

      if (parsed.data.error) {
        const sanitized = sanitizeOllamaError(
          { message: parsed.data.error },
          { modelId: idCheck.data }
        )
        return {
          success: false,
          modelId: idCheck.data,
          endpointUrl: baseUrl,
          latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
          error: {
            code: sanitized.code,
            message: sanitized.message,
            retryable: sanitized.retryable
          },
          testedAt: Date.now()
        }
      }

      const content = parsed.data.message?.content?.trim() ?? ''
      if (!content) {
        return {
          success: false,
          modelId: idCheck.data,
          endpointUrl: baseUrl,
          latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
          error: {
            code: 'SERVER_ERROR',
            message: `Model '${idCheck.data}' did not produce a non-empty verification reply.`,
            retryable: true
          },
          testedAt: Date.now()
        }
      }

      return {
        success: true,
        modelId: idCheck.data,
        endpointUrl: baseUrl,
        responseText: content.slice(0, 200),
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        testedAt: Date.now()
      }
    } catch (err) {
      const sanitized = sanitizeOllamaError(err, { modelId: idCheck.data })
      return {
        success: false,
        modelId: idCheck.data,
        endpointUrl: baseUrl,
        latencyMs: Math.max(0, Math.round(performance.now() - startMs)),
        error: {
          code: sanitized.code,
          message: sanitized.message,
          retryable: sanitized.retryable
        },
        testedAt: Date.now()
      }
    }
  }

  private async verifyRequestedCapabilities(
    baseUrl: string,
    options: GenerateTextOptions
  ): Promise<void> {
    if (options.jsonSchema) {
      throw new ProviderAdapterError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: 'Structured output schema is not supported by the Ollama adapter in this step.',
        retryable: false
      })
    }

    const wantsTools = Boolean(options.tools && options.tools.length > 0)
    const wantsImages = options.messages.some(
      (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image')
    )

    if (!wantsTools && !wantsImages) {
      return
    }

    let nativeCaps = options.connectionId
      ? providerRegistry.getModel('ollama', options.modelId, options.connectionId)
          ?.providerCapabilities
      : undefined

    if (!nativeCaps) {
      const show = await this.showModel(options.modelId, baseUrl, options.abortSignal)
      nativeCaps = resolveOllamaNativeCapabilities(show)
    }

    if (wantsTools && !nativeCaps.tools) {
      throw new ProviderAdapterError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: `Ollama model '${options.modelId}' does not have verified tool-calling support.`,
        retryable: false
      })
    }

    if (wantsImages && !nativeCaps.imageInput) {
      throw new ProviderAdapterError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: `Ollama model '${options.modelId}' does not have verified vision/image input support.`,
        retryable: false
      })
    }
  }

  private shouldDisableThinkingForChat(baseUrl: string, options: GenerateTextOptions): boolean {
    const trimmedId = options.modelId.trim()
    const cacheKey = `${baseUrl}|${trimmedId}`
    if (this.thinkingCapabilityCache.has(cacheKey)) {
      return this.thinkingCapabilityCache.get(cacheKey) === true
    }

    const descriptor =
      (options.connectionId
        ? providerRegistry.getModel('ollama', trimmedId, options.connectionId)
        : undefined) ?? providerRegistry.getModels('ollama').find((m) => m.id === trimmedId)

    if (descriptor) {
      const supportsThinking =
        descriptor.providerCapabilities?.reasoning === true ||
        Boolean(descriptor.capabilitiesList?.some((c) => c.toLowerCase() === 'thinking'))
      this.thinkingCapabilityCache.set(cacheKey, supportsThinking)
      return supportsThinking
    }

    return false
  }

  private buildChatRequestBody(
    options: GenerateTextOptions,
    stream: boolean,
    disableThinking = false
  ): Record<string, unknown> {
    const modelOptions: Record<string, unknown> = {}
    if (typeof options.temperature === 'number' && Number.isFinite(options.temperature)) {
      modelOptions.temperature = Math.min(2, Math.max(0, options.temperature))
    }
    if (typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens)) {
      modelOptions.num_predict = Math.max(1, Math.floor(options.maxTokens))
    }

    const body: Record<string, unknown> = {
      model: options.modelId.trim(),
      messages: buildOllamaChatMessages(options),
      stream,
      ...(disableThinking ? { think: false } : {})
    }

    if (Object.keys(modelOptions).length > 0) {
      body.options = modelOptions
    }

    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: toJsonSchemaParameters(t.parameters)
        }
      }))
    }

    return body
  }

  /**
   * Non-streaming chat completion via POST /api/chat (stream: false).
   */
  public async generateText(
    _apiKey: string,
    options: GenerateTextOptions
  ): Promise<GenerateTextResult> {
    const idCheck = ollamaModelIdSchema.safeParse(options.modelId)
    if (!idCheck.success) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'Invalid Ollama model identifier.',
        retryable: false
      })
    }

    const baseUrl = this.resolveTargetBaseUrl(options.endpointUrl)
    await this.verifyRequestedCapabilities(baseUrl, options)

    const requestBody = this.buildChatRequestBody(
      options,
      false,
      this.shouldDisableThinkingForChat(baseUrl, options)
    )

    try {
      const { data } = await this.fetchJson<unknown>(
        baseUrl,
        '/api/chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody)
        },
        this.generationTimeoutMs,
        options.abortSignal
      )

      const parsed = ollamaChatResponseSchema.safeParse(data)
      if (!parsed.success) {
        throw new ProviderAdapterError({
          code: 'SERVER_ERROR',
          message: 'Ollama /api/chat returned a malformed response payload.',
          retryable: false
        })
      }

      if (parsed.data.error) {
        throw new ProviderAdapterError(
          sanitizeOllamaError({ message: parsed.data.error }, { modelId: idCheck.data })
        )
      }

      if (!parsed.data.message) {
        throw new ProviderAdapterError({
          code: 'SERVER_ERROR',
          message: 'Ollama /api/chat response did not contain a message object.',
          retryable: false
        })
      }

      const toolCalls = extractOllamaToolCalls(parsed.data)
      const msgContent = parsed.data.message.content ?? ''
      const fallbackThinking =
        !msgContent && (!toolCalls || toolCalls.length === 0)
          ? (parsed.data.message.thinking?.trim() ?? '')
          : ''
      return {
        text: msgContent || fallbackThinking,
        ...(toolCalls ? { toolCalls } : {}),
        finishReason: mapOllamaFinishReason(parsed.data.done_reason, toolCalls),
        usage: extractOllamaUsage(parsed.data)
      }
    } catch (err) {
      throw new ProviderAdapterError(sanitizeOllamaError(err, { modelId: idCheck.data }))
    }
  }

  /**
   * Streaming chat completion via POST /api/chat (stream: true, NDJSON chunks).
   */
  public async *streamText(
    _apiKey: string,
    options: GenerateTextOptions
  ): AsyncIterable<StreamTextChunk> {
    const idCheck = ollamaModelIdSchema.safeParse(options.modelId)
    if (!idCheck.success) {
      yield {
        type: 'error',
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid Ollama model identifier.',
          retryable: false
        }
      }
      return
    }

    let baseUrl: string
    try {
      baseUrl = this.resolveTargetBaseUrl(options.endpointUrl)
      await this.verifyRequestedCapabilities(baseUrl, options)
    } catch (err) {
      yield {
        type: 'error',
        error: sanitizeOllamaError(err, { modelId: idCheck.data })
      }
      return
    }

    const composed = composeTimeoutAbortSignal(
      this.generationTimeoutMs,
      options.abortSignal,
      this.generationTotalTimeoutMs,
      'initial_response'
    )
    const requestBody = this.buildChatRequestBody(
      options,
      true,
      this.shouldDisableThinkingForChat(baseUrl, options)
    )

    let response: Response
    try {
      const targetUrl = buildValidatedOllamaApiUrl(baseUrl, '/api/chat')
      response = await this.fetchFn(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        redirect: 'manual',
        signal: composed.signal
      })
      assertNoOllamaRedirect(response)
    } catch (err) {
      composed.cleanup()
      const resolved = resolveExecutionError(
        err,
        this.generationTimeoutMs,
        composed.isTimedOut,
        composed.isCallerAborted,
        options.abortSignal,
        composed.getTimeoutReason,
        this.generationTotalTimeoutMs,
        composed.getTimeoutCategory
      )
      yield {
        type: 'error',
        error: sanitizeOllamaError(resolved, { modelId: idCheck.data })
      }
      return
    }

    if (!response.ok) {
      let errMsg = `Ollama server returned HTTP ${response.status}.`
      try {
        const rawText = await response.text()
        const parsedErr = JSON.parse(rawText) as { error?: unknown }
        if (typeof parsedErr?.error === 'string' && parsedErr.error.trim().length > 0) {
          errMsg = parsedErr.error.trim()
        }
      } catch {
        // Ignore error body parse failures
      }
      composed.cleanup()
      yield {
        type: 'error',
        error: sanitizeOllamaError(
          { statusCode: response.status, message: errMsg },
          { statusCode: response.status, modelId: idCheck.data }
        )
      }
      return
    }

    if (!response.body) {
      composed.cleanup()
      yield {
        type: 'error',
        error: {
          code: 'SERVER_ERROR',
          message: 'Ollama streaming response did not include a readable body.',
          retryable: false
        }
      }
      return
    }

    // Response headers arrived: switch timeout phase from initial_response to stream_idle
    composed.markStreamStarted()

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: false })
    let buffer = ''
    let doneReceived = false
    let hasEmittedContent = false
    let hasEmittedToolCall = false
    let accumulatedThinking = ''

    const processLine = (rawLine: string): { chunks: StreamTextChunk[]; terminal: boolean } => {
      const trimmed = rawLine.trim()
      if (!trimmed) {
        return { chunks: [], terminal: false }
      }

      let rawObj: unknown
      try {
        rawObj = JSON.parse(trimmed)
      } catch (parseErr) {
        return {
          chunks: [
            {
              type: 'error',
              error: sanitizeOllamaError(parseErr, { modelId: idCheck.data })
            }
          ],
          terminal: true
        }
      }

      const parsed = ollamaChatResponseSchema.safeParse(rawObj)
      if (!parsed.success) {
        return {
          chunks: [
            {
              type: 'error',
              error: {
                code: 'SERVER_ERROR',
                message: 'Ollama stream emitted a malformed JSON chunk.',
                retryable: false
              }
            }
          ],
          terminal: true
        }
      }

      const data = parsed.data
      if (data.error) {
        return {
          chunks: [
            {
              type: 'error',
              error: sanitizeOllamaError({ message: data.error }, { modelId: idCheck.data })
            }
          ],
          terminal: true
        }
      }

      const chunks: StreamTextChunk[] = []
      const thinkingDelta = data.message?.thinking
      if (typeof thinkingDelta === 'string' && thinkingDelta.length > 0) {
        accumulatedThinking += thinkingDelta
      }

      const textDelta = data.message?.content
      if (typeof textDelta === 'string' && textDelta.length > 0) {
        hasEmittedContent = true
        chunks.push({ type: 'text-delta', textDelta })
      }

      const toolCalls = extractOllamaToolCalls(data)
      if (toolCalls) {
        hasEmittedToolCall = true
        for (const tc of toolCalls) {
          chunks.push({ type: 'tool-call', toolCall: tc })
        }
      }

      if (data.done === true) {
        doneReceived = true
        if (!hasEmittedContent && !hasEmittedToolCall && accumulatedThinking.trim().length > 0) {
          hasEmittedContent = true
          chunks.push({ type: 'text-delta', textDelta: accumulatedThinking.trim() })
        }
        chunks.push({
          type: 'finish',
          finishReason: mapOllamaFinishReason(data.done_reason, toolCalls),
          usage: extractOllamaUsage(data)
        })
        return { chunks, terminal: true }
      }

      return { chunks, terminal: false }
    }

    try {
      while (true) {
        const { value, done } = await reader.read()

        if (composed.isCallerAborted() || options.abortSignal?.aborted) {
          yield {
            type: 'error',
            error: sanitizeOllamaError(
              new DOMException('Ollama request was cancelled.', 'AbortError'),
              { modelId: idCheck.data }
            )
          }
          return
        }

        if (composed.isTimedOut()) {
          const category = composed.getTimeoutCategory() ?? 'stream_idle'
          const timeoutMsg =
            category === 'total_deadline'
              ? `Ollama generation exceeded total request deadline of ${this.generationTotalTimeoutMs}ms.`
              : `Ollama stream stalled with no data for ${this.generationTimeoutMs}ms.`
          yield {
            type: 'error',
            error: sanitizeOllamaError(createOllamaTimeoutError(category, timeoutMsg), {
              modelId: idCheck.data
            })
          }
          return
        }

        if (done) {
          break
        }

        // Extend active streaming deadline whenever Ollama delivers live bytes
        composed.touch()

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          const { chunks, terminal } = processLine(line)
          for (const chunk of chunks) {
            yield chunk
          }
          if (terminal) {
            return
          }
        }
      }

      // Flush remaining UTF-8 bytes and trailing buffered line on clean EOF
      buffer += decoder.decode()
      if (buffer.trim().length > 0) {
        const { chunks, terminal } = processLine(buffer)
        for (const chunk of chunks) {
          yield chunk
        }
        if (terminal) {
          return
        }
      }

      if (!doneReceived) {
        yield {
          type: 'error',
          error: {
            code: 'SERVER_ERROR',
            message: 'Ollama stream terminated unexpectedly before completion.',
            retryable: true
          }
        }
      }
    } catch (err) {
      const resolved = resolveExecutionError(
        err,
        this.generationTimeoutMs,
        composed.isTimedOut,
        composed.isCallerAborted,
        options.abortSignal,
        composed.getTimeoutReason,
        this.generationTotalTimeoutMs,
        composed.getTimeoutCategory
      )
      yield {
        type: 'error',
        error: sanitizeOllamaError(resolved, { modelId: idCheck.data })
      }
    } finally {
      composed.cleanup()
      try {
        await reader.cancel()
      } catch {
        // Ignore reader cleanup errors
      }
      try {
        reader.releaseLock()
      } catch {
        // Ignore reader lock release errors
      }
    }
  }
}
