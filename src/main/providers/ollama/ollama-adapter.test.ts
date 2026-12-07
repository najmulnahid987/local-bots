import http from 'node:http'
import { describe, it, expect, afterEach } from 'vitest'
import { OllamaAdapter } from './ollama-adapter'

interface MockRouteHandler {
  (req: http.IncomingMessage, body: string, res: http.ServerResponse): void | Promise<void>
}

async function startMockOllamaServer(
  handler: MockRouteHandler
): Promise<{ baseURL: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      void Promise.resolve(handler(req, body, res)).catch((err) => {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
      })
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock Ollama HTTP server.')
  }

  return {
    baseURL: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
  }
}

async function getUnusedLocalPort(): Promise<number> {
  const srv = http.createServer()
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
  const addr = srv.address()
  const port = typeof addr === 'object' && addr ? addr.port : 19999
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

describe('OllamaAdapter (Official REST API + Loopback Security)', () => {
  const closers: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (closers.length > 0) {
      const close = closers.pop()!
      await close().catch(() => {})
    }
  })

  it('1. tests reachable server, discovers exact model tags, and fetches /api/show metadata', async () => {
    const server = await startMockOllamaServer((req, body, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET' && req.url === '/api/version') {
        res.end(JSON.stringify({ version: '0.5.7' }))
        return
      }
      if (req.method === 'GET' && req.url === '/api/tags') {
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'llama3.2:latest',
                model: 'llama3.2:latest',
                modified_at: '2026-11-01T10:00:00Z',
                size: 2019393189,
                digest: 'sha256-llama32',
                details: {
                  format: 'gguf',
                  family: 'llama',
                  families: ['llama'],
                  parameter_size: '3.2B',
                  quantization_level: 'Q4_K_M'
                }
              },
              {
                name: 'qwen2.5-coder:7b-instruct-q4_K_M',
                size: 4683075271,
                digest: 'sha256-qwen',
                details: {
                  format: 'gguf',
                  family: 'qwen2',
                  families: ['qwen2'],
                  parameter_size: '7.6B',
                  quantization_level: 'Q4_K_M'
                }
              }
            ]
          })
        )
        return
      }
      if (req.method === 'POST' && req.url === '/api/show') {
        const parsed = JSON.parse(body) as { model: string }
        if (parsed.model === 'llama3.2:latest') {
          res.end(
            JSON.stringify({
              details: {
                format: 'gguf',
                family: 'llama',
                parameter_size: '3.2B',
                quantization_level: 'Q4_K_M'
              },
              model_info: {
                'llama.context_length': 131072
              },
              capabilities: ['completion', 'tools']
            })
          )
          return
        }
        res.end(
          JSON.stringify({
            details: {
              format: 'gguf',
              family: 'qwen2',
              parameter_size: '7.6B',
              quantization_level: 'Q4_K_M'
            },
            capabilities: ['completion']
          })
        )
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not found' }))
    })
    closers.push(server.close)

    const adapter = new OllamaAdapter({ baseURL: server.baseURL })
    const result = await adapter.testConnection('')

    expect(result.success).toBe(true)
    expect(result.serverVersion).toBe('0.5.7')
    expect(result.connectionState).toBe('reachable_with_models')
    expect(result.availableModels).toEqual(['llama3.2:latest', 'qwen2.5-coder:7b-instruct-q4_K_M'])
    expect(result.discoveredModels).toHaveLength(2)

    const llama = result.discoveredModels![0]
    expect(llama.id).toBe('llama3.2:latest')
    expect(llama.sizeBytes).toBe(2019393189)
    expect(llama.digest).toBe('sha256-llama32')
    expect(llama.family).toBe('llama')
    expect(llama.parameterSize).toBe('3.2B')
    expect(llama.quantizationLevel).toBe('Q4_K_M')
    expect(llama.contextWindow?.inputTokens).toBe(131072)
    expect(llama.providerCapabilities?.tools).toBe(true)
    expect(llama.providerCapabilities?.imageInput).toBe(false)

    const qwen = result.discoveredModels![1]
    expect(qwen.id).toBe('qwen2.5-coder:7b-instruct-q4_K_M')
    expect(qwen.providerCapabilities?.tools).toBe(false)
    expect(qwen.contextWindow?.inputTokens).toBe(8192)
  })

  it('2. distinguishes empty model list vs model verification failure vs embedding-only models', async () => {
    const server = await startMockOllamaServer((req, _body, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/api/version') {
        res.end(JSON.stringify({ version: '0.5.7' }))
        return
      }
      if (req.url === '/api/tags') {
        res.end(
          JSON.stringify({
            models: [{ name: 'nomic-embed-text:latest', size: 274000000 }]
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.end(
          JSON.stringify({
            capabilities: ['embedding']
          })
        )
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
    closers.push(server.close)

    const adapter = new OllamaAdapter({ baseURL: server.baseURL })

    // Missing model must fail verification even though server returned 200
    const missingRes = await adapter.testConnection('', 'llama3.2:latest')
    expect(missingRes.success).toBe(false)
    expect(missingRes.connectionState).toBe('model_unavailable')
    expect(missingRes.error?.code).toBe('MODEL_NOT_FOUND')

    // Embedding-only model cannot be verified for chat generation
    const embedRes = await adapter.testConnection('', 'nomic-embed-text:latest')
    expect(embedRes.success).toBe(false)
    expect(embedRes.connectionState).toBe('model_unavailable')
    expect(embedRes.error?.code).toBe('UNSUPPORTED_CAPABILITY')
  })

  it('3. handles empty /api/tags cleanly as reachable_no_models', async () => {
    const server = await startMockOllamaServer((req, _body, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/api/version') {
        res.end(JSON.stringify({ version: '0.6.0' }))
        return
      }
      if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: [] }))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
    closers.push(server.close)

    const adapter = new OllamaAdapter({ baseURL: server.baseURL })
    const res = await adapter.testConnection('')
    expect(res.success).toBe(true)
    expect(res.connectionState).toBe('reachable_no_models')
    expect(res.availableModels).toEqual([])
    expect(res.discoveredModels).toEqual([])
  })

  it('4. distinguishes connection refused, timeout, malformed response, unexpected status, incompatibility, and redirects', async () => {
    // 4a. Connection refused on unused local port
    const closedPort = await getUnusedLocalPort()
    const refusedAdapter = new OllamaAdapter({ baseURL: `http://127.0.0.1:${closedPort}` })
    const refusedRes = await refusedAdapter.testConnection('')
    expect(refusedRes.success).toBe(false)
    expect(['refused', 'unavailable']).toContain(refusedRes.connectionState)
    expect(refusedRes.error?.code).toBe('NETWORK_ERROR')

    // 4b. Timeout
    const slowServer = await startMockOllamaServer((_req, _body, res) => {
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ version: '0.5.7' }))
      }, 250)
    })
    closers.push(slowServer.close)
    const timeoutAdapter = new OllamaAdapter({
      baseURL: slowServer.baseURL,
      connectionTestTimeoutMs: 40
    })
    const timeoutRes = await timeoutAdapter.testConnection('')
    expect(timeoutRes.success).toBe(false)
    expect(timeoutRes.connectionState).toBe('timeout')
    expect(timeoutRes.error?.code).toBe('TIMEOUT')

    // 4c. Malformed non-JSON response
    const htmlServer = await startMockOllamaServer((_req, _body, res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end('<html><body>Not Ollama</body></html>')
    })
    closers.push(htmlServer.close)
    const htmlAdapter = new OllamaAdapter({ baseURL: htmlServer.baseURL })
    const htmlRes = await htmlAdapter.testConnection('')
    expect(htmlRes.success).toBe(false)
    expect(htmlRes.connectionState).toBe('invalid_response')
    expect(htmlRes.error?.code).toBe('SERVER_ERROR')

    // 4d. Unexpected HTTP 503 status
    const errServer = await startMockOllamaServer((_req, _body, res) => {
      res.statusCode = 503
      res.end('Service Unavailable')
    })
    closers.push(errServer.close)
    const errAdapter = new OllamaAdapter({ baseURL: errServer.baseURL })
    const errRes = await errAdapter.testConnection('')
    expect(errRes.success).toBe(false)
    expect(errRes.error?.code).toBe('SERVER_ERROR')

    // 4e. Incompatible version
    const oldServer = await startMockOllamaServer((_req, _body, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ version: '0.0.9' }))
    })
    closers.push(oldServer.close)
    const oldAdapter = new OllamaAdapter({ baseURL: oldServer.baseURL })
    const oldRes = await oldAdapter.testConnection('')
    expect(oldRes.success).toBe(false)
    expect(oldRes.connectionState).toBe('incompatible')
    expect(oldRes.error?.code).toBe('INVALID_REQUEST')

    // 4f. Redirect blocked
    const redirectServer = await startMockOllamaServer((_req, _body, res) => {
      res.statusCode = 302
      res.setHeader('Location', 'https://evil.example/api/version')
      res.end()
    })
    closers.push(redirectServer.close)
    const redirectAdapter = new OllamaAdapter({ baseURL: redirectServer.baseURL })
    const redirectRes = await redirectAdapter.testConnection('')
    expect(redirectRes.success).toBe(false)
    expect(redirectRes.error?.code).toBe('INVALID_REQUEST')
    expect(redirectRes.error?.message).toMatch(/redirect/i)
  })

  it('5. executes non-streaming POST /api/chat with system prompt, history, and usage tracking', async () => {
    let capturedBody: Record<string, unknown> | null = null
    let capturedAuthHeader: string | undefined

    const server = await startMockOllamaServer((req, body, res) => {
      capturedAuthHeader = req.headers.authorization
      capturedBody = JSON.parse(body) as Record<string, unknown>
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          model: 'llama3.2:latest',
          message: {
            role: 'assistant',
            content: 'Grounded local reply.'
          },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 42,
          eval_count: 15
        })
      )
    })
    closers.push(server.close)

    const adapter = new OllamaAdapter({ baseURL: server.baseURL })
    const result = await adapter.generateText('', {
      modelId: 'llama3.2:latest',
      systemPrompt: 'Follow <retrieved_context> strictly.',
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'Summarize policy.' }
      ],
      temperature: 0.3,
      maxTokens: 512
    })

    expect(capturedAuthHeader).toBeUndefined()
    expect(capturedBody).toMatchObject({
      model: 'llama3.2:latest',
      stream: false,
      options: {
        temperature: 0.3,
        num_predict: 512
      }
    })
    expect((capturedBody!.messages as Array<{ role: string; content: string }>)[0]).toEqual({
      role: 'system',
      content: 'Follow <retrieved_context> strictly.'
    })

    expect(result).toEqual({
      text: 'Grounded local reply.',
      finishReason: 'stop',
      usage: {
        promptTokens: 42,
        completionTokens: 15,
        totalTokens: 57
      }
    })
  })

  it('6. rejects tool calling when Ollama model lacks verified tools capability', async () => {
    const server = await startMockOllamaServer((req, _body, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/api/show') {
        res.end(JSON.stringify({ capabilities: ['completion'] }))
        return
      }
      throw new Error('Should not invoke /api/chat when tool capability is unsupported')
    })
    closers.push(server.close)

    const adapter = new OllamaAdapter({ baseURL: server.baseURL })
    await expect(
      adapter.generateText('', {
        modelId: 'gemma2:2b',
        messages: [{ role: 'user', content: 'Search docs' }],
        tools: [
          {
            name: 'search_knowledge_base',
            description: 'Search KB',
            parameters: { type: 'object', properties: {} }
          }
        ]
      })
    ).rejects.toMatchObject({
      name: 'ProviderAdapterError',
      error: {
        code: 'UNSUPPORTED_CAPABILITY'
      }
    })
  })

  it('7. streams NDJSON chunks including split-line buffers, final usage, and rejects malformed/EOF/aborted streams', async () => {
    // 7a. Multi-chunk NDJSON with split UTF-8 line boundaries
    const streamServer = await startMockOllamaServer((_req, _body, res) => {
      res.setHeader('Content-Type', 'application/x-ndjson')
      const line1 = JSON.stringify({
        model: 'llama3.2:latest',
        message: { role: 'assistant', content: 'Hello ' },
        done: false
      })
      const line2 = JSON.stringify({
        model: 'llama3.2:latest',
        message: { role: 'assistant', content: 'Orbit' },
        done: false
      })
      const line3 = JSON.stringify({
        model: 'llama3.2:latest',
        message: { role: 'assistant', content: '!' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 11,
        eval_count: 7
      })

      res.write(line1.slice(0, 15))
      setTimeout(() => {
        res.write(line1.slice(15) + '\n' + line2 + '\n')
      }, 10)
      setTimeout(() => {
        res.end(line3 + '\n')
      }, 20)
    })
    closers.push(streamServer.close)

    const adapter = new OllamaAdapter({ baseURL: streamServer.baseURL })
    const chunks: unknown[] = []
    for await (const chunk of adapter.streamText('', {
      modelId: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'Say hi' }]
    })) {
      chunks.push(chunk)
    }

    expect(chunks).toEqual([
      { type: 'text-delta', textDelta: 'Hello ' },
      { type: 'text-delta', textDelta: 'Orbit' },
      { type: 'text-delta', textDelta: '!' },
      {
        type: 'finish',
        finishReason: 'stop',
        usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 }
      }
    ])

    // 7b. Unexpected EOF without done: true must emit error and NOT finish
    const eofServer = await startMockOllamaServer((_req, _body, res) => {
      res.setHeader('Content-Type', 'application/x-ndjson')
      res.write(
        JSON.stringify({ model: 'llama3.2:latest', message: { content: 'Partial' }, done: false }) +
          '\n'
      )
      res.end()
    })
    closers.push(eofServer.close)

    const eofAdapter = new OllamaAdapter({ baseURL: eofServer.baseURL })
    const eofChunks: Array<{ type: string; error?: { code: string } }> = []
    for await (const c of eofAdapter.streamText('', {
      modelId: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'hi' }]
    })) {
      eofChunks.push(c as { type: string; error?: { code: string } })
    }
    expect(eofChunks.map((c) => c.type)).toEqual(['text-delta', 'error'])
    expect(eofChunks[1].error?.code).toBe('SERVER_ERROR')

    // 7c. Malformed NDJSON chunk emits error without finish
    const badChunkServer = await startMockOllamaServer((_req, _body, res) => {
      res.setHeader('Content-Type', 'application/x-ndjson')
      res.write('{not-valid-json}\n')
      res.end()
    })
    closers.push(badChunkServer.close)

    const badAdapter = new OllamaAdapter({ baseURL: badChunkServer.baseURL })
    const badChunks: Array<{ type: string; error?: { code: string } }> = []
    for await (const c of badAdapter.streamText('', {
      modelId: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'hi' }]
    })) {
      badChunks.push(c as { type: string; error?: { code: string } })
    }
    expect(badChunks).toHaveLength(1)
    expect(badChunks[0].type).toBe('error')
    expect(badChunks[0].error?.code).toBe('SERVER_ERROR')

    // 7d. Mid-stream cancellation via AbortSignal
    const hangingServer = await startMockOllamaServer((_req, _body, res) => {
      res.setHeader('Content-Type', 'application/x-ndjson')
      res.write(
        JSON.stringify({ model: 'llama3.2:latest', message: { content: 'Start ' }, done: false }) +
          '\n'
      )
    })
    closers.push(hangingServer.close)

    const controller = new AbortController()
    const abortAdapter = new OllamaAdapter({ baseURL: hangingServer.baseURL })
    const abortChunks: Array<{ type: string; error?: { code: string } }> = []
    for await (const c of abortAdapter.streamText('', {
      modelId: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'hi' }],
      abortSignal: controller.signal
    })) {
      abortChunks.push(c as { type: string; error?: { code: string } })
      if (c.type === 'text-delta') {
        controller.abort()
      }
    }
    expect(abortChunks.map((c) => c.type)).toEqual(['text-delta', 'error'])
    expect(abortChunks[1].error?.code).toBe('OPERATION_ABORTED')
  })

  it('8. passes think:false for thinking-capable models, resets idle timeout on active streaming, and recovers thinking-only fallback', async () => {
    const capturedBodies: Array<Record<string, unknown>> = []

    const srv = await startMockOllamaServer((req, body, res) => {
      if (req.url === '/api/show') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ capabilities: ['completion', 'thinking'] }))
        return
      }
      const parsed = JSON.parse(body) as Record<string, unknown>
      capturedBodies.push(parsed)
      res.setHeader('Content-Type', 'application/x-ndjson')
      res.write(
        JSON.stringify({ model: 'qwen3.5:4b', message: { role: 'assistant', content: 'Fast ' }, done: false }) +
          '\n'
      )
      setTimeout(() => {
        res.write(
          JSON.stringify({ model: 'qwen3.5:4b', message: { role: 'assistant', content: 'local ' }, done: false }) +
            '\n'
        )
      }, 30)
      setTimeout(() => {
        res.write(
          JSON.stringify({ model: 'qwen3.5:4b', message: { role: 'assistant', content: 'reply!' }, done: false }) +
            '\n'
        )
      }, 60)
      setTimeout(() => {
        res.end(
          JSON.stringify({
            model: 'qwen3.5:4b',
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'stop'
          }) + '\n'
        )
      }, 90)
    })
    closers.push(srv.close)

    // Total stream duration (~100ms) > generationTimeoutMs (55ms), but each idle gap (~30ms) < 55ms
    const adapter = new OllamaAdapter({
      baseURL: srv.baseURL,
      generationTimeoutMs: 55
    })
    await adapter.showModel('qwen3.5:4b')

    const texts: string[] = []
    let finished = false
    for await (const chunk of adapter.streamText('', {
      modelId: 'qwen3.5:4b',
      messages: [{ role: 'user', content: 'Say hi' }]
    })) {
      if (chunk.type === 'text-delta') texts.push(chunk.textDelta)
      if (chunk.type === 'finish') finished = true
    }

    expect(finished).toBe(true)
    expect(texts.join('')).toBe('Fast local reply!')
    expect(capturedBodies[0].think).toBe(false)
  })
})
