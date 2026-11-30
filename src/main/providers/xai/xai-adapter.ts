import { createXai } from '@ai-sdk/xai'
import { generateText, streamText, type LanguageModel, type ModelMessage } from 'ai'
import { mapToolsToAiSdk, mapToolCalls } from '../../agents/ai-sdk-tool-mapper'
import { ProviderAdapterError, sanitizeXaiError } from './errors'
import { XAI_CURATED_MODEL_PROFILES, parseXaiLanguageModelsResponse } from './model-metadata'
import {
  DEFAULT_CONNECTION_TEST_TIMEOUT_MS,
  DEFAULT_GENERATION_TIMEOUT_MS,
  DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS,
  XAI_DEFAULT_TEST_MODEL,
  XAI_OFFICIAL_BASE_URL,
  type XaiAdapterOptions
} from './types'
import type {
  ConnectionTestResult,
  GenerateTextOptions,
  GenerateTextResult,
  ModelDescriptor,
  ProviderAdapter,
  ProviderCostMetadata,
  StreamTextChunk,
  TokenUsage
} from '../types'

function resolveVerifiedXaiBaseUrl(rawBaseUrl?: string): string {
  const candidate = (rawBaseUrl ?? XAI_OFFICIAL_BASE_URL).trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: 'Invalid xAI API base URL configuration.',
      retryable: false
    })
  }

  if (parsed.protocol !== 'https:') {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: 'xAI API base URL must use HTTPS.',
      retryable: false
    })
  }

  return parsed.toString().replace(/\/+$/, '')
}

function composeTimeoutAbortSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined

  const onCallerAbort = (): void => {
    controller.abort(
      callerSignal?.reason ?? new DOMException('Request aborted by caller.', 'AbortError')
    )
  }

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort()
      return { signal: controller.signal, cleanup: () => {} }
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true })
  }

  timer = setTimeout(() => {
    controller.abort(
      new DOMException(`xAI request timed out after ${timeoutMs}ms.`, 'TimeoutError')
    )
  }, timeoutMs)

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    }
  }
}

function extractXaiCostMetadata(rawProviderMetadata: unknown): ProviderCostMetadata | undefined {
  if (!rawProviderMetadata || typeof rawProviderMetadata !== 'object') {
    return undefined
  }
  const xaiMeta = (rawProviderMetadata as { xai?: unknown }).xai
  if (!xaiMeta || typeof xaiMeta !== 'object') {
    return undefined
  }
  const ticks = (xaiMeta as { costInUsdTicks?: unknown }).costInUsdTicks
  if (typeof ticks !== 'number' || !Number.isFinite(ticks) || ticks < 0) {
    return undefined
  }

  // Exact integer scaling by 10^10 ticks = $1 USD
  const totalCost = ticks / 10_000_000_000
  return {
    totalCost,
    currency: 'USD'
  }
}

/**
 * Production xAI (Grok) adapter communicating directly over HTTPS (`https://api.x.ai/v1`)
 * via `@ai-sdk/xai` Responses API (`xai.responses(...)`).
 *
 * Security & Privacy Invariants:
 * 1. Direct HTTPS endpoint only (`https://api.x.ai/v1`), zero proxy or env-var key fallback.
 * 2. Sets `store: false` and `parallelToolCalls: false` on Responses API payloads.
 * 3. Connection testing uses zero-generation `GET /v1/language-models` with conservative capability assignment.
 * 4. Disables all xAI native server tools (`web_search`, `x_search`, `mcp`, `file_search`, `code_execution`).
 */
export class XaiAdapter implements ProviderAdapter {
  public readonly providerId = 'xai' as const

  private readonly baseURL: string
  private readonly fetchFn: typeof fetch
  private readonly connectionTestTimeoutMs: number
  private readonly discoveryTimeoutMs: number
  private readonly generationTimeoutMs: number

  constructor(options: XaiAdapterOptions = {}) {
    this.baseURL = resolveVerifiedXaiBaseUrl(options.baseURL)
    this.fetchFn = options.fetchFn ?? globalThis.fetch
    this.connectionTestTimeoutMs =
      options.connectionTestTimeoutMs ?? DEFAULT_CONNECTION_TEST_TIMEOUT_MS
    this.discoveryTimeoutMs = options.discoveryTimeoutMs ?? DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS
    this.generationTimeoutMs = options.generationTimeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS
  }

  /**
   * Builds an AI SDK LanguageModel targeting xAI's official Responses API (`POST /v1/responses`).
   */
  public createLanguageModel(apiKey: string, modelId: string): LanguageModel {
    const trimmedKey = apiKey.trim()
    if (!trimmedKey) {
      throw new ProviderAdapterError({
        code: 'AUTHENTICATION_FAILED',
        message: 'xAI API key is required.',
        retryable: false
      })
    }

    const trimmedModelId = modelId.trim()
    if (!trimmedModelId) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'xAI model ID cannot be blank.',
        retryable: false
      })
    }

    const client = createXai({
      apiKey: trimmedKey,
      baseURL: this.baseURL,
      fetch: this.fetchFn
    })

    return client.responses(trimmedModelId) as unknown as LanguageModel
  }

  /**
   * Tests xAI API credentials via `GET /v1/language-models` (zero generation tokens)
   * and returns discovered language-model descriptors.
   */
  public async testConnection(
    apiKey: string,
    modelId?: string,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    const startedAt = Date.now()
    const trimmedModelId = modelId?.trim()

    if (!apiKey || apiKey.trim().length === 0) {
      return {
        success: false,
        latencyMs: Date.now() - startedAt,
        testedModelId: trimmedModelId || XAI_DEFAULT_TEST_MODEL,
        error: {
          code: 'AUTHENTICATION_FAILED',
          message: 'xAI API key is missing or blank.',
          retryable: false
        }
      }
    }

    const trimmedKey = apiKey.trim()
    const { signal: combinedSignal, cleanup } = composeTimeoutAbortSignal(
      this.connectionTestTimeoutMs,
      signal
    )

    try {
      const { descriptors, aliasToIdMap } = await this.fetchLanguageModelsInternal(
        trimmedKey,
        combinedSignal
      )
      const availableModels = descriptors.map((m) => m.id)

      if (trimmedModelId) {
        const isExactMatch = availableModels.includes(trimmedModelId)
        const mappedAliasId = aliasToIdMap.get(trimmedModelId)
        if (!isExactMatch && !mappedAliasId) {
          return {
            success: false,
            latencyMs: Date.now() - startedAt,
            testedModelId: trimmedModelId,
            error: {
              code: 'MODEL_NOT_FOUND',
              message: `Requested xAI model '${trimmedModelId}' is not available under this API key.`,
              statusCode: 404,
              retryable: false
            }
          }
        }
      }

      const chosenModelId =
        trimmedModelId ||
        (availableModels.includes(XAI_DEFAULT_TEST_MODEL)
          ? XAI_DEFAULT_TEST_MODEL
          : (availableModels[0] ?? XAI_DEFAULT_TEST_MODEL))

      return {
        success: true,
        latencyMs: Date.now() - startedAt,
        testedModelId: chosenModelId,
        availableModels,
        discoveredModels: descriptors
      }
    } catch (err) {
      const effectiveError = combinedSignal.aborted ? (combinedSignal.reason ?? err) : err
      return {
        success: false,
        latencyMs: Date.now() - startedAt,
        testedModelId: trimmedModelId || XAI_DEFAULT_TEST_MODEL,
        error: sanitizeXaiError(effectiveError, undefined, undefined, [trimmedKey])
      }
    } finally {
      cleanup()
    }
  }

  /**
   * Lists accessible xAI language-model IDs for the authenticated connection.
   */
  public async discoverAvailableModels(
    apiKey: string,
    signal?: AbortSignal
  ): Promise<readonly string[]> {
    const models = await this.discoverModelMetadata(apiKey, signal)
    return models.map((m) => m.id)
  }

  /**
   * Queries `GET /v1/language-models` and maps validated metadata into `ModelDescriptor[]`.
   */
  public async discoverModelMetadata(
    apiKey: string,
    signal?: AbortSignal
  ): Promise<ReadonlyArray<ModelDescriptor>> {
    const trimmedKey = apiKey.trim()
    if (!trimmedKey) {
      throw new ProviderAdapterError({
        code: 'AUTHENTICATION_FAILED',
        message: 'xAI API key is missing or blank.',
        retryable: false
      })
    }

    const { signal: combinedSignal, cleanup } = composeTimeoutAbortSignal(
      this.discoveryTimeoutMs,
      signal
    )

    try {
      const { descriptors } = await this.fetchLanguageModelsInternal(trimmedKey, combinedSignal)
      return descriptors
    } catch (err) {
      const effectiveError = combinedSignal.aborted ? (combinedSignal.reason ?? err) : err
      throw new ProviderAdapterError(
        sanitizeXaiError(effectiveError, undefined, undefined, [trimmedKey])
      )
    } finally {
      cleanup()
    }
  }

  /**
   * Executes a non-streaming text generation call via xAI Responses API (`/v1/responses`).
   */
  public async generateText(
    apiKey: string,
    options: GenerateTextOptions
  ): Promise<GenerateTextResult> {
    const trimmedKey = apiKey.trim()
    const { languageModel, system, messages, aiTools, temperature, signal, cleanup } =
      this.prepareGenerationRequest(trimmedKey, options)

    try {
      const result = await generateText({
        model: languageModel,
        system,
        messages,
        tools: aiTools,
        temperature,
        maxOutputTokens: options.maxTokens,
        abortSignal: signal,
        providerOptions: {
          xai: {
            store: false,
            parallelToolCalls: false
          }
        }
      })

      const usage: TokenUsage = {
        promptTokens: result.usage.inputTokens ?? 0,
        completionTokens: result.usage.outputTokens ?? 0,
        totalTokens:
          result.usage.totalTokens ??
          (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0)
      }

      const toolCalls = mapToolCalls(result.toolCalls)
      const providerCost = extractXaiCostMetadata(result.providerMetadata)

      return {
        text: result.text,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        finishReason: this.mapFinishReason(result.finishReason),
        usage,
        ...(providerCost ? { providerCost } : {})
      }
    } catch (err) {
      const effectiveError = signal.aborted ? (signal.reason ?? err) : err
      throw new ProviderAdapterError(
        sanitizeXaiError(effectiveError, undefined, undefined, [trimmedKey])
      )
    } finally {
      cleanup()
    }
  }

  /**
   * Executes a streaming text generation request via xAI Responses API (`/v1/responses`),
   * preserving delta order, usage/cost metadata, cancellation cleanup, and mid-stream error handling.
   */
  public async *streamText(
    apiKey: string,
    options: GenerateTextOptions
  ): AsyncIterable<StreamTextChunk> {
    const trimmedKey = apiKey.trim()
    if (options.abortSignal?.aborted) {
      yield {
        type: 'error',
        error: sanitizeXaiError(
          options.abortSignal.reason ??
            new DOMException('xAI request was cancelled.', 'AbortError'),
          undefined,
          undefined,
          [trimmedKey]
        )
      }
      return
    }

    const { languageModel, system, messages, aiTools, temperature, signal, cleanup } =
      this.prepareGenerationRequest(trimmedKey, options)

    let terminatedWithTerminalChunk = false
    let hasYieldedText = false
    let requestId: string | undefined

    try {
      const result = streamText({
        model: languageModel,
        system,
        messages,
        tools: aiTools,
        temperature,
        maxOutputTokens: options.maxTokens,
        abortSignal: signal,
        providerOptions: {
          xai: {
            store: false,
            parallelToolCalls: false
          }
        }
      })

      for await (const part of result.fullStream) {
        if (part.type === 'text-delta') {
          const textDelta =
            typeof part.text === 'string'
              ? part.text
              : typeof (part as unknown as { textDelta?: unknown }).textDelta === 'string'
                ? (part as unknown as { textDelta: string }).textDelta
                : ''
          if (textDelta.length > 0) {
            hasYieldedText = true
            yield { type: 'text-delta', textDelta }
          }
        } else if (part.type === 'tool-input-delta') {
          const deltaPart = part as { id?: string; toolName?: string; delta?: string }
          if (deltaPart.id) {
            yield {
              type: 'tool-call-delta',
              toolCallId: deltaPart.id,
              toolName: deltaPart.toolName,
              argsDelta: deltaPart.delta ?? ''
            }
          }
        } else if (part.type === 'tool-call') {
          const mapped = mapToolCalls([part])[0]
          if (mapped) {
            yield { type: 'tool-call', toolCall: mapped }
          }
        } else if (part.type === 'finish-step') {
          const id = (part as { response?: { id?: unknown } }).response?.id
          if (typeof id === 'string' && id.trim().length > 0) {
            requestId = id.trim()
          }
        } else if (part.type === 'abort') {
          terminatedWithTerminalChunk = true
          yield {
            type: 'error',
            error: sanitizeXaiError(
              signal.reason ?? new DOMException('xAI stream was aborted.', 'AbortError'),
              undefined,
              requestId,
              [trimmedKey]
            )
          }
          return
        } else if (part.type === 'error') {
          terminatedWithTerminalChunk = true
          yield {
            type: 'error',
            error: sanitizeXaiError(part.error, undefined, requestId, [trimmedKey])
          }
          return
        } else if (part.type === 'finish') {
          const rawUnifiedFinish =
            typeof part.finishReason === 'string'
              ? part.finishReason
              : (part.finishReason as unknown as { unified?: unknown })?.unified

          if (rawUnifiedFinish === 'content-filter' && !hasYieldedText) {
            terminatedWithTerminalChunk = true
            yield {
              type: 'error',
              error: {
                code: 'INVALID_REQUEST',
                message: 'xAI blocked this response due to content safety filters.',
                retryable: false
              }
            }
            return
          }

          if (rawUnifiedFinish === 'error' && !hasYieldedText) {
            terminatedWithTerminalChunk = true
            yield {
              type: 'error',
              error: sanitizeXaiError(
                new Error('xAI Responses API terminated stream with error.'),
                502,
                requestId,
                [trimmedKey]
              )
            }
            return
          }

          let providerCost: ProviderCostMetadata | undefined
          try {
            const resolvedMeta =
              (part as { totalProviderMetadata?: unknown }).totalProviderMetadata ??
              (await result.providerMetadata)
            providerCost = extractXaiCostMetadata(resolvedMeta)
          } catch {
            // Optional billing metadata
          }

          terminatedWithTerminalChunk = true
          const totalUsage = part.totalUsage
          const usage: TokenUsage | undefined = totalUsage
            ? {
                promptTokens: totalUsage.inputTokens ?? 0,
                completionTokens: totalUsage.outputTokens ?? 0,
                totalTokens:
                  totalUsage.totalTokens ??
                  (totalUsage.inputTokens ?? 0) + (totalUsage.outputTokens ?? 0)
              }
            : undefined

          yield {
            type: 'finish',
            finishReason: this.mapFinishReason(part.finishReason),
            usage,
            ...(providerCost ? { providerCost } : {})
          }
          return
        }
      }

      if (!terminatedWithTerminalChunk) {
        if (signal.aborted) {
          yield {
            type: 'error',
            error: sanitizeXaiError(
              signal.reason ?? new DOMException('xAI stream was cancelled.', 'AbortError'),
              undefined,
              requestId,
              [trimmedKey]
            )
          }
        } else {
          yield {
            type: 'error',
            error: sanitizeXaiError(
              new Error('xAI stream ended unexpectedly without completion.'),
              502,
              requestId,
              [trimmedKey]
            )
          }
        }
      }
    } catch (err) {
      if (!terminatedWithTerminalChunk) {
        const effectiveError = signal.aborted ? (signal.reason ?? err) : err
        yield {
          type: 'error',
          error: sanitizeXaiError(effectiveError, undefined, requestId, [trimmedKey])
        }
      }
    } finally {
      cleanup()
    }
  }

  /**
   * Explicit streaming alias aligned with ProviderAdapter stream contract.
   */
  public executeStream(
    apiKey: string,
    options: GenerateTextOptions
  ): AsyncIterable<StreamTextChunk> {
    return this.streamText(apiKey, options)
  }

  private async fetchLanguageModelsInternal(
    apiKey: string,
    signal: AbortSignal
  ): Promise<{
    readonly descriptors: ModelDescriptor[]
    readonly aliasToIdMap: ReadonlyMap<string, string>
  }> {
    const response = await this.fetchFn(`${this.baseURL}/language-models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'User-Agent': 'LocalFirstAIWorkspace/1.0 (Electron; Main)'
      },
      signal
    })

    if (!response.ok) {
      const responseBody = await response.text().catch(() => '')
      throw {
        statusCode: response.status,
        responseHeaders: response.headers,
        message: `xAI language-models request failed (HTTP ${response.status}).`,
        responseBody
      }
    }

    const payload = (await response.json()) as unknown
    return parseXaiLanguageModelsResponse(payload)
  }

  private prepareGenerationRequest(
    apiKey: string,
    options: GenerateTextOptions
  ): {
    languageModel: LanguageModel
    system?: string
    messages: ModelMessage[]
    aiTools: ReturnType<typeof mapToolsToAiSdk> | undefined
    temperature?: number
    signal: AbortSignal
    cleanup: () => void
  } {
    if (options.jsonSchema !== undefined) {
      throw new ProviderAdapterError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: 'Structured jsonSchema mode is not enabled on this adapter endpoint.',
        retryable: false
      })
    }

    for (const msg of options.messages) {
      if (Array.isArray(msg.content) && msg.content.some((p) => p.type === 'image')) {
        throw new ProviderAdapterError({
          code: 'UNSUPPORTED_CAPABILITY',
          message: 'Multimodal image input is not supported in this adapter step.',
          retryable: false
        })
      }
    }

    if (options.tools && options.tools.length > 0) {
      const curated = XAI_CURATED_MODEL_PROFILES[options.modelId]
      if (curated && !curated.providerCapabilities.tools) {
        throw new ProviderAdapterError({
          code: 'UNSUPPORTED_CAPABILITY',
          message: `Model '${options.modelId}' does not support tool calling.`,
          retryable: false
        })
      }
    }

    const languageModel = this.createLanguageModel(apiKey, options.modelId)
    const { system, messages } = this.convertMessages(options)
    const aiTools =
      options.tools && options.tools.length > 0 ? mapToolsToAiSdk(options.tools) : undefined

    const temperature =
      typeof options.temperature === 'number' && Number.isFinite(options.temperature)
        ? Math.min(2, Math.max(0, options.temperature))
        : undefined

    const { signal, cleanup } = composeTimeoutAbortSignal(
      this.generationTimeoutMs,
      options.abortSignal
    )

    return {
      languageModel,
      system,
      messages,
      aiTools,
      temperature,
      signal,
      cleanup
    }
  }

  private convertMessages(options: GenerateTextOptions): {
    system?: string
    messages: ModelMessage[]
  } {
    const systemParts: string[] = []
    if (options.systemPrompt && options.systemPrompt.trim().length > 0) {
      systemParts.push(options.systemPrompt.trim())
    }

    const messages: ModelMessage[] = []
    const pushMergedTextMessage = (role: 'user' | 'assistant', text: string): void => {
      const last = messages[messages.length - 1]
      if (last && last.role === role && typeof last.content === 'string') {
        last.content = `${last.content}\n\n${text}`
        return
      }
      messages.push({ role, content: text })
    }

    for (const msg of options.messages) {
      if (msg.role === 'system') {
        const text =
          typeof msg.content === 'string' ? msg.content : this.extractTextFromParts(msg.content)
        if (text.trim().length > 0) {
          systemParts.push(text.trim())
        }
        continue
      }

      if (msg.role === 'user') {
        const text =
          typeof msg.content === 'string' ? msg.content : this.extractTextFromParts(msg.content)
        if (text.trim().length > 0) {
          pushMergedTextMessage('user', text)
        }
        continue
      }

      if (msg.role === 'assistant') {
        const text =
          typeof msg.content === 'string' ? msg.content : this.extractTextFromParts(msg.content)
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          const parts: Array<
            | { type: 'text'; text: string }
            | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
          > = []
          if (text.trim().length > 0) {
            parts.push({ type: 'text', text })
          }
          for (const tc of msg.toolCalls) {
            parts.push({
              type: 'tool-call',
              toolCallId: tc.id,
              toolName: tc.name,
              input: tc.arguments
            })
          }
          messages.push({ role: 'assistant', content: parts } as ModelMessage)
        } else if (text.trim().length > 0) {
          pushMergedTextMessage('assistant', text)
        }
        continue
      }

      if (msg.role === 'tool') {
        const text =
          typeof msg.content === 'string' ? msg.content : this.extractTextFromParts(msg.content)
        messages.push({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: msg.toolCallId || 'call_0',
              toolName: msg.name || 'tool',
              output: { type: 'text', value: text }
            }
          ]
        } as ModelMessage)
      }
    }

    return {
      system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
      messages
    }
  }

  private extractTextFromParts(parts: GenerateTextOptions['messages'][number]['content']): string {
    if (typeof parts === 'string') return parts
    return parts
      .filter((p): p is { readonly type: 'text'; readonly text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
  }

  private mapFinishReason(reason: unknown): GenerateTextResult['finishReason'] {
    const normalized =
      typeof reason === 'string'
        ? reason
        : reason && typeof reason === 'object' && 'unified' in reason
          ? (reason as { unified?: unknown }).unified
          : undefined

    switch (normalized) {
      case 'stop':
        return 'stop'
      case 'length':
        return 'length'
      case 'tool-calls':
      case 'tool_calls':
        return 'tool_calls'
      case 'content-filter':
      case 'content_filter':
        return 'content_filter'
      case 'abort':
      case 'cancelled':
        return 'abort'
      default:
        return 'other'
    }
  }
}
