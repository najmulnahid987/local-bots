import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  XaiAdapter,
  XAI_OFFICIAL_BASE_URL,
  XAI_DEFAULT_TEST_MODEL,
  convertXaiTicksToPerTokenUsd,
  isNonTextXaiModel,
  parseXaiLanguageModelsResponse,
  sanitizeXaiError,
  redactXaiSecrets,
  ProviderAdapterError
} from './index'
import { sanitizeErrorMessage } from '../provider-manager/errors'
import { DiagnosticSanitizer } from '../../services/diagnostic-sanitizer'
import { defaultSecretScanner, SecretScanner } from '../../services/secret-scanner'
import { defaultErrorRingBuffer } from '../../services/error-ring-buffer'
import type { StreamTextChunk } from '../types'

describe('XaiAdapter & xAI Responses API Safety (Phase 13 Step 13.6)', () => {
  const dummyApiKey = 'xai-test_secret_key_abcdefghijklmnopqrstuvwxyz1234567890'
  const arbitraryFormatKey = 'custom_token_format_secret_9876543210_xyz'

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const makeLanguageModelsResponse = (): Response =>
    new Response(
      JSON.stringify({
        models: [
          {
            id: 'grok-4',
            object: 'model',
            created: 1752000000,
            owned_by: 'xai',
            aliases: ['grok-4-latest'],
            max_prompt_length: 256000,
            input_modalities: ['text', 'image'],
            output_modalities: ['text'],
            prompt_text_token_price: 30000,
            completion_text_token_price: 150000
          },
          {
            id: 'grok-future-reasoning-experimental',
            object: 'model',
            created: 1765000000,
            owned_by: 'xai',
            aliases: ['grok-next-alias'],
            context_length: 500000,
            input_modalities: ['text'],
            output_modalities: ['text'],
            prompt_text_token_price: 20000,
            completion_text_token_price: 60000,
            capabilities: {
              reasoning_effort: ['low', 'medium', 'high']
            }
          },
          {
            id: 'grok-imagine-image',
            object: 'model',
            created: 1769472000,
            owned_by: 'xai',
            output_modalities: ['image']
          },
          {
            id: 'grok-imagine-video',
            object: 'model',
            created: 1769472001,
            owned_by: 'xai',
            output_modalities: ['video']
          },
          {
            id: 'grok-voice-transcribe-2.0',
            object: 'model',
            created: 1769472002,
            owned_by: 'xai'
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )

  const makeResponsesApiJson = (params: {
    text?: string
    status?: string
    incompleteReason?: string
    toolCall?: { id: string; callId: string; name: string; arguments: string }
    usage?: {
      input_tokens: number
      output_tokens: number
      total_tokens?: number
      cost_in_usd_ticks?: number
    }
  }): Response =>
    new Response(
      JSON.stringify({
        id: 'resp_xai_1',
        object: 'response',
        created_at: 1760000000,
        model: 'grok-4',
        status: params.status ?? 'completed',
        ...(params.incompleteReason
          ? { incomplete_details: { reason: params.incompleteReason } }
          : {}),
        output: params.toolCall
          ? [
              {
                type: 'function_call',
                id: params.toolCall.id,
                call_id: params.toolCall.callId,
                name: params.toolCall.name,
                arguments: params.toolCall.arguments
              }
            ]
          : [
              {
                type: 'message',
                id: 'msg_xai_1',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: params.text ?? 'Hello from Grok!' }]
              }
            ],
        usage: params.usage ?? {
          input_tokens: 18,
          output_tokens: 9,
          total_tokens: 27,
          cost_in_usd_ticks: 19500
        }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )

  const makeResponsesSseStream = (events: Array<{ event: string; data: unknown }>): Response => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const evt of events) {
          controller.enqueue(
            encoder.encode(`event: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`)
          )
        }
        controller.close()
      }
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    })
  }

  it('1. identifies as xai, enforces official HTTPS base URL, and rejects non-HTTPS overrides', () => {
    const adapter = new XaiAdapter()
    expect(adapter.providerId).toBe('xai')
    expect(XAI_OFFICIAL_BASE_URL).toBe('https://api.x.ai/v1')

    expect(() => new XaiAdapter({ baseURL: 'http://api.x.ai/v1' })).toThrow(ProviderAdapterError)
    expect(() => new XaiAdapter({ baseURL: 'not-a-url' })).toThrow(ProviderAdapterError)
  })

  it('2. testConnection uses zero-token GET /v1/language-models, filters non-text models, converts pricing ticks, and matches aliases', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => makeLanguageModelsResponse())
    const adapter = new XaiAdapter({ fetchFn: fetchMock })

    const res = await adapter.testConnection(dummyApiKey)
    expect(res.success).toBe(true)
    expect(res.testedModelId).toBe(XAI_DEFAULT_TEST_MODEL)
    expect(res.availableModels).toEqual(['grok-4', 'grok-future-reasoning-experimental'])
    expect(res.availableModels).not.toContain('grok-imagine-image')
    expect(res.availableModels).not.toContain('grok-imagine-video')
    expect(res.availableModels).not.toContain('grok-voice-transcribe-2.0')

    // Verify GET /v1/language-models without paid generation request
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.x.ai/v1/language-models')
    expect((init as RequestInit).method).toBe('GET')
    expect(new Headers((init as RequestInit).headers).get('authorization')).toBe(
      `Bearer ${dummyApiKey}`
    )

    // Verify integer tick pricing conversion ($3.00 / 1M input, $15.00 / 1M output)
    expect(convertXaiTicksToPerTokenUsd(30000)).toBe('0.000003')
    expect(convertXaiTicksToPerTokenUsd(150000)).toBe('0.000015')
    const grok4Desc = res.discoveredModels?.find((m) => m.id === 'grok-4')
    expect(grok4Desc?.pricing).toEqual({
      promptPerTokenUsd: '0.000003',
      completionPerTokenUsd: '0.000015',
      isFree: false
    })

    // Unknown dynamically discovered Grok model receives conservative defaults (tools: false)
    const unknownDesc = res.discoveredModels?.find(
      (m) => m.id === 'grok-future-reasoning-experimental'
    )
    expect(unknownDesc?.contextWindow?.inputTokens).toBe(500000)
    expect(unknownDesc?.providerCapabilities?.tools).toBe(false)
    expect(unknownDesc?.providerCapabilities?.structuredOutput).toBe(false)
    expect(unknownDesc?.providerCapabilities?.imageInput).toBe(false)
    expect(unknownDesc?.providerCapabilities?.reasoning).toBe(true)

    // Alias matching & unavailable model rejection
    const aliasRes = await adapter.testConnection(dummyApiKey, 'grok-4-latest')
    expect(aliasRes.success).toBe(true)
    const missingRes = await adapter.testConnection(dummyApiKey, 'grok-nonexistent-99')
    expect(missingRes.success).toBe(false)
    expect(missingRes.error?.code).toBe('MODEL_NOT_FOUND')
  })

  it('3. rejects blank keys, malformed /v1/language-models payloads, and classifies HTTP errors safely', async () => {
    const blankRes = await new XaiAdapter({ fetchFn: vi.fn() }).testConnection('  ')
    expect(blankRes.success).toBe(false)
    expect(blankRes.error?.code).toBe('AUTHENTICATION_FAILED')

    // Malformed envelope rejected cleanly
    expect(() => parseXaiLanguageModelsResponse({ broken: true })).toThrow(ProviderAdapterError)
    const malformedFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ invalid_envelope: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    const malformedRes = await new XaiAdapter({ fetchFn: malformedFetch }).testConnection(
      dummyApiKey
    )
    expect(malformedRes.success).toBe(false)
    expect(malformedRes.error?.code).toBe('INVALID_REQUEST')

    // Non-text classifier
    expect(isNonTextXaiModel({ id: 'grok-imagine-image-2.0' })).toBe(true)
    expect(isNonTextXaiModel({ id: 'grok-4', output_modalities: ['text'] })).toBe(false)
  })

  it('4. generateText uses official xAI Responses API (/v1/responses) with store=false, maps system/history, tool calls, usage, cost, and finish reasons', async () => {
    let capturedUrl = ''
    let capturedBody: Record<string, unknown> | undefined

    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = typeof input === 'string' ? input : input.toString()
        capturedBody = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : undefined
        return makeResponsesApiJson({
          text: 'Grok Responses API answer.',
          usage: {
            input_tokens: 40,
            output_tokens: 15,
            total_tokens: 55,
            cost_in_usd_ticks: 1200000
          }
        })
      })

    const adapter = new XaiAdapter({ fetchFn: fetchMock })
    const res = await adapter.generateText(dummyApiKey, {
      modelId: 'grok-4',
      systemPrompt: 'Respect KB rules.',
      temperature: 0.2,
      maxTokens: 256,
      messages: [
        { role: 'user', content: 'First prompt' },
        { role: 'assistant', content: 'First reply' },
        { role: 'user', content: 'Follow-up' }
      ]
    })

    expect(capturedUrl).toBe('https://api.x.ai/v1/responses')
    expect(capturedUrl).not.toContain('/chat/completions')
    expect(capturedBody?.model).toBe('grok-4')
    expect(capturedBody?.store).toBe(false)
    expect(capturedBody?.parallel_tool_calls).toBe(false)
    expect(capturedBody?.max_output_tokens).toBe(256)
    expect(capturedBody?.tools).toBeUndefined()
    expect(res.text).toBe('Grok Responses API answer.')
    expect(res.finishReason).toBe('stop')
    expect(res.usage).toEqual({ promptTokens: 40, completionTokens: 15, totalTokens: 55 })
    expect(res.providerCost).toEqual({ totalCost: 0.00012, currency: 'USD' })

    // Finish reason mapping for max_output_tokens -> length & tool call response
    const lengthAdapter = new XaiAdapter({
      fetchFn: vi
        .fn()
        .mockResolvedValueOnce(
          makeResponsesApiJson({ status: 'incomplete', incompleteReason: 'max_output_tokens' })
        )
    })
    const lengthRes = await lengthAdapter.generateText(dummyApiKey, {
      modelId: 'grok-4',
      messages: [{ role: 'user', content: 'Long text' }]
    })
    expect(lengthRes.finishReason).toBe('length')

    const toolAdapter = new XaiAdapter({
      fetchFn: vi.fn().mockResolvedValueOnce(
        makeResponsesApiJson({
          toolCall: {
            id: 'fc_xai_1',
            callId: 'call_xai_kb_1',
            name: 'search_knowledge_base',
            arguments: '{"query":"architecture"}'
          }
        })
      )
    })
    const toolRes = await toolAdapter.generateText(dummyApiKey, {
      modelId: 'grok-4',
      messages: [{ role: 'user', content: 'Search docs' }],
      tools: [
        {
          name: 'search_knowledge_base',
          description: 'Search indexed KB',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query']
          }
        }
      ]
    })
    expect(toolRes.finishReason).toBe('tool_calls')
    expect(toolRes.toolCalls).toEqual([
      {
        id: 'call_xai_kb_1',
        name: 'search_knowledge_base',
        arguments: { query: 'architecture' }
      }
    ])
  })

  it('5. executeStream / streamText delivers ordered deltas, finish metadata, cancellation, mid-stream error handling, and EOF detection', async () => {
    const okStream = makeResponsesSseStream([
      {
        event: 'response.created',
        data: {
          type: 'response.created',
          response: {
            id: 'resp_xai_stream_1',
            object: 'response',
            created_at: 1760000000,
            model: 'grok-4',
            output: []
          }
        }
      },
      {
        event: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'Alpha '
        }
      },
      {
        event: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'Beta'
        }
      },
      {
        event: 'response.output_text.done',
        data: {
          type: 'response.output_text.done',
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          text: 'Alpha Beta'
        }
      },
      {
        event: 'response.completed',
        data: {
          type: 'response.completed',
          response: {
            id: 'resp_xai_stream_1',
            object: 'response',
            created_at: 1760000000,
            model: 'grok-4',
            status: 'completed',
            output: [],
            usage: {
              input_tokens: 12,
              output_tokens: 8,
              total_tokens: 20,
              cost_in_usd_ticks: 50000
            }
          }
        }
      }
    ])

    const adapter = new XaiAdapter({ fetchFn: vi.fn().mockResolvedValueOnce(okStream) })
    const chunks: StreamTextChunk[] = []
    for await (const chunk of adapter.executeStream(dummyApiKey, {
      modelId: 'grok-4',
      messages: [{ role: 'user', content: 'Stream check' }]
    })) {
      chunks.push(chunk)
    }

    const deltas = chunks.filter((c) => c.type === 'text-delta').map((c) => c.textDelta)
    expect(deltas).toEqual(['Alpha ', 'Beta'])
    const finish = chunks.find((c) => c.type === 'finish')
    expect(finish).toMatchObject({
      type: 'finish',
      finishReason: 'stop',
      usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
      providerCost: { totalCost: 0.000005, currency: 'USD' }
    })

    // Mid-stream SSE failure keeps partial deltas cleanly and surfaces error without false finish
    const midFailStream = makeResponsesSseStream([
      {
        event: 'response.output_text.delta',
        data: {
          type: 'response.output_text.delta',
          item_id: 'msg_2',
          output_index: 0,
          content_index: 0,
          delta: 'Partial before failure '
        }
      },
      {
        event: 'response.failed',
        data: {
          type: 'response.failed',
          response: {
            error: {
              code: 'server_error',
              message: `Internal xAI failure with Bearer ${dummyApiKey}`
            }
          }
        }
      }
    ])
    const failChunks: StreamTextChunk[] = []
    for await (const chunk of new XaiAdapter({
      fetchFn: vi.fn().mockResolvedValueOnce(midFailStream)
    }).streamText(dummyApiKey, {
      modelId: 'grok-4',
      messages: [{ role: 'user', content: 'Mid-stream fail' }]
    })) {
      failChunks.push(chunk)
    }
    expect(
      failChunks.some((c) => c.type === 'text-delta' && c.textDelta === 'Partial before failure ')
    ).toBe(true)
    expect(failChunks.some((c) => c.type === 'finish')).toBe(false)
    const errChunk = failChunks.find((c) => c.type === 'error')
    expect(errChunk).toBeDefined()
    expect(JSON.stringify(errChunk)).not.toContain(dummyApiKey)

    // Pre-aborted AbortSignal yields OPERATION_ABORTED cleanly
    const ctrl = new AbortController()
    ctrl.abort(new DOMException('Cancelled by user', 'AbortError'))
    const cancelChunks: StreamTextChunk[] = []
    for await (const chunk of new XaiAdapter({ fetchFn: vi.fn() }).streamText(dummyApiKey, {
      modelId: 'grok-4',
      messages: [{ role: 'user', content: 'Cancel' }],
      abortSignal: ctrl.signal
    })) {
      cancelChunks.push(chunk)
    }
    expect(cancelChunks).toHaveLength(1)
    expect(cancelChunks[0]).toMatchObject({
      type: 'error',
      error: { code: 'OPERATION_ABORTED', retryable: false }
    })
  })

  it('6. enforces request timeout distinctly from cancellation, classifies all errors, rejects unsupported options, and redacts arbitrary-format secrets', async () => {
    // Reject image inputs and jsonSchema
    const capAdapter = new XaiAdapter({ fetchFn: vi.fn() })
    await expect(
      capAdapter.generateText(dummyApiKey, {
        modelId: 'grok-4',
        messages: [{ role: 'user', content: 'Schema' }],
        jsonSchema: { type: 'object' }
      })
    ).rejects.toMatchObject({ error: { code: 'UNSUPPORTED_CAPABILITY' } })

    await expect(
      capAdapter.generateText(dummyApiKey, {
        modelId: 'grok-4',
        messages: [
          {
            role: 'user',
            content: [{ type: 'image', mediaType: 'image/png', data: 'abc' }]
          }
        ]
      })
    ).rejects.toMatchObject({ error: { code: 'UNSUPPORTED_CAPABILITY' } })

    // Timeout during generateText yields TIMEOUT (not OPERATION_ABORTED)
    const slowFetch: typeof fetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted', 'AbortError')),
          { once: true }
        )
      })

    const timeoutAdapter = new XaiAdapter({ fetchFn: slowFetch, generationTimeoutMs: 20 })
    await expect(
      timeoutAdapter.generateText(dummyApiKey, {
        modelId: 'grok-4',
        messages: [{ role: 'user', content: 'Timeout' }]
      })
    ).rejects.toMatchObject({ error: { code: 'TIMEOUT', retryable: true } })

    // 401/403 with prefixless arbitrary-format key echoed by vendor must never leak raw secret
    const echo401Fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: `Incorrect key ${arbitraryFormatKey}` } }), {
        status: 401,
        headers: { 'content-type': 'application/json' }
      })
    )
    const authRes = await new XaiAdapter({ fetchFn: echo401Fetch }).testConnection(
      arbitraryFormatKey
    )
    expect(authRes.success).toBe(false)
    expect(authRes.error?.code).toBe('AUTHENTICATION_FAILED')
    expect(JSON.stringify(authRes.error)).not.toContain(arbitraryFormatKey)

    // Full sanitizer classifications
    expect(sanitizeXaiError({ statusCode: 403, message: 'Forbidden team access' }).code).toBe(
      'PERMISSION_DENIED'
    )
    expect(sanitizeXaiError({ statusCode: 402, message: 'Insufficient credits' }).code).toBe(
      'QUOTA_EXCEEDED'
    )
    expect(sanitizeXaiError({ statusCode: 404, message: 'model not found' }).code).toBe(
      'MODEL_NOT_FOUND'
    )
    const rateErr = sanitizeXaiError({
      statusCode: 429,
      message: 'Rate limit exceeded',
      headers: { 'retry-after': '15' }
    })
    expect(rateErr.code).toBe('RATE_LIMITED')
    expect(rateErr.retryable).toBe(true)
    expect(rateErr.message).toContain('15s')
    expect(sanitizeXaiError({ statusCode: 503, message: 'Service unavailable' }).code).toBe(
      'SERVER_ERROR'
    )
    expect(sanitizeXaiError({ code: 'ECONNRESET', message: 'fetch failed' }).code).toBe(
      'NETWORK_ERROR'
    )

    // Secret redaction across all pipeline sanitizers & error ring buffer
    const leaky = `Failed xAI request with Bearer ${dummyApiKey} and ${arbitraryFormatKey}`
    expect(redactXaiSecrets(leaky, [arbitraryFormatKey])).not.toContain(dummyApiKey)
    expect(redactXaiSecrets(leaky, [arbitraryFormatKey])).not.toContain(arbitraryFormatKey)
    expect(sanitizeErrorMessage(`Key ${dummyApiKey}`)).not.toContain(dummyApiKey)
    expect(DiagnosticSanitizer.sanitize(`Key ${dummyApiKey}`)).not.toContain(dummyApiKey)
    expect(defaultSecretScanner.scanText(`Key ${dummyApiKey}`)).toEqual({
      hasSecret: true,
      patternName: 'xAI API Key'
    })
    expect(new SecretScanner().scanText(dummyApiKey).hasSecret).toBe(true)

    for (const entry of defaultErrorRingBuffer.getRecentErrors()) {
      expect(entry.sanitizedMessage).not.toContain(dummyApiKey)
      expect(entry.sanitizedMessage).not.toContain(arbitraryFormatKey)
    }
  })
})
