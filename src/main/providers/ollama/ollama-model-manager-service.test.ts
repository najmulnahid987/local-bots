import http from 'node:http'
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  ollamaDeleteConfirmRequestSchema,
  ollamaPullStartRequestSchema
} from '../../../shared/ollama-model-management'
import { OllamaAdapter } from './ollama-adapter'
import { HardwareDetectionService } from './hardware-detection-service'
import { OllamaRuntimeService } from './ollama-runtime-service'
import { OllamaModelManagerService } from './ollama-model-manager-service'
import type { OllamaPlatformProbe } from './platform-runtime'
import type { AddressInfo } from 'node:net'

const GIB = 1024 * 1024 * 1024

function makeProbe(freeStorageBytes = 50 * GIB): OllamaPlatformProbe {
  return {
    platform: 'win32',
    detectInstallation: async () => ({
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      detail: 'Detected'
    }),
    isProcessRunning: async () => false,
    launchInstallation: async () => ({ spawned: false }),
    probeHardware: async () => ({
      platform: 'win32',
      architecture: 'x64',
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 10 * GIB,
      cpu: { model: 'Test CPU', logicalCores: 8 },
      gpu: { adapters: [] },
      storage: {
        modelStoragePathStatus: 'default_location',
        locationSummary: 'Default Ollama model storage (Drive C:)',
        freeBytes: freeStorageBytes,
        confidence: 'high'
      },
      probeWarnings: []
    })
  }
}

async function startMockOllamaHttpServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string
  ) => void | Promise<void>
): Promise<{
  readonly baseUrl: string
  readonly close: () => Promise<void>
}> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      void handler(req, res, Buffer.concat(chunks).toString('utf8'))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

describe('OllamaModelManagerService & Adapter Pull/Delete (Phase 14 Step 14.4)', () => {
  const closers: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (closers.length > 0) {
      const c = closers.pop()
      if (c) await c()
    }
    vi.clearAllMocks()
  })

  it('1. streams chunked/split NDJSON pull over real loopback HTTP, verifies via /api/tags & /api/show, and coalesces duplicate pulls', async () => {
    let pullRequests = 0
    let installedModels: string[] = []
    let releaseSecondChunk!: () => void
    const secondChunkGate = new Promise<void>((r) => {
      releaseSecondChunk = r
    })

    const srv = await startMockOllamaHttpServer(async (req, res, body) => {
      if (req.url === '/api/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            models: installedModels.map((name) => ({
              name,
              model: name,
              size: 1000000000,
              details: { family: 'qwen35', parameter_size: '0.8B', quantization_level: 'Q4_K_M' }
            }))
          })
        )
        return
      }
      if (req.url === '/api/show') {
        const reqJson = JSON.parse(body) as { model: string }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            details: { family: 'qwen35', parameter_size: '0.8B', quantization_level: 'Q4_K_M' },
            capabilities: ['completion']
          })
        )
        void reqJson
        return
      }
      if (req.url === '/api/ps') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ models: [] }))
        return
      }
      if (req.url === '/api/pull') {
        pullRequests++
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        // Write split JSON across chunks + blank lines + multiple events in one chunk
        res.write('{"status":"pulling manifest"}\n\n{"status":"down')
        await secondChunkGate
        res.write('loading","digest":"sha256:l1","total":1000,"completed":500}\n')
        res.write(
          '{"status":"downloading","digest":"sha256:l1","total":1000,"completed":1000}\n{"status":"verifying sha256 digest"}\n{"status":"writing manifest"}\n{"status":"success"}\n'
        )
        installedModels = ['qwen3.5:0.8b']
        res.end()
        return
      }
      res.writeHead(404).end()
    })
    closers.push(srv.close)

    const adapter = new OllamaAdapter({ baseURL: srv.baseUrl })
    const probe = makeProbe()
    const runtimeService = new OllamaRuntimeService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const hwService = new HardwareDetectionService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const manager = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService: hwService,
      endpointUrl: srv.baseUrl
    })

    const events: string[] = []
    const start1 = await manager.startPull('qwen3.5:0.8b', true, (p) => events.push(p.phase))
    expect(start1.started).toBe(true)
    expect(start1.coalesced).toBe(false)

    // Concurrent duplicate request coalesces without extra POST /api/pull
    const start2 = await manager.startPull('qwen3.5:0.8b', true)
    expect(start2.coalesced).toBe(true)

    // Different model blocked while pull is active
    await expect(manager.startPull('gemma3:1b', true)).rejects.toThrow(/currently active/i)

    releaseSecondChunk()
    const finalSnap = await manager.getActivePullCompletionPromise()!
    expect(pullRequests).toBe(1)
    expect(finalSnap.phase).toBe('completed')
    expect(finalSnap.progressPercent).toBe(100)
    expect(finalSnap.verifiedModel?.id).toBe('qwen3.5:0.8b')
    expect(events).toContain('downloading')
    expect(events).toContain('verifying')
    expect(events[events.length - 1]).toBe('completed')

    // Re-attempting after already installed must NOT pull again
    const alreadyRes = await manager.startPull('qwen3.5:0.8b', true)
    expect(alreadyRes.started).toBe(false)
    expect(alreadyRes.alreadyInstalled).toBe(true)
    expect(pullRequests).toBe(1)
    runtimeService.dispose()
  })

  it('2. rejects unapproved/unknown catalog models, blocks low storage, and detects malformed/EOF/4xx/embedded pull failures', async () => {
    let mode: 'http400' | 'embedded_err' | 'malformed' | 'eof' | 'verify_missing' = 'http400'
    const srv = await startMockOllamaHttpServer((req, res) => {
      if (req.url === '/api/version') {
        res.writeHead(200).end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200).end(JSON.stringify({ models: [] }))
        return
      }
      if (req.url === '/api/pull') {
        if (mode === 'http400') {
          res.writeHead(400).end(JSON.stringify({ error: 'invalid model name' }))
        } else if (mode === 'embedded_err') {
          res.writeHead(200).end('{"error":"pull model manifest: file does not exist"}\n')
        } else if (mode === 'malformed') {
          res.writeHead(200).end('{bad json\n')
        } else if (mode === 'eof') {
          res
            .writeHead(200)
            .end('{"status":"downloading","digest":"sha256:a","total":100,"completed":50}\n')
        } else {
          // verify_missing: emits success, but /api/tags still returns []!
          res.writeHead(200).end('{"status":"success"}\n')
        }
        return
      }
      res.writeHead(404).end()
    })
    closers.push(srv.close)

    const adapter = new OllamaAdapter({ baseURL: srv.baseUrl })
    const probe = makeProbe()
    const runtimeService = new OllamaRuntimeService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const hwService = new HardwareDetectionService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const manager = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService: hwService,
      endpointUrl: srv.baseUrl
    })

    // Unknown catalog model rejected
    await expect(manager.startPull('unvetted/arbitrary:latest', true)).rejects.toThrow(
      /curated catalog/i
    )
    // Missing approval rejected
    await expect(manager.startPull('qwen3.5:0.8b', false)).rejects.toThrow(/confirmation/i)

    // Embedded error (model not found)
    mode = 'embedded_err'
    await manager.startPull('qwen3.5:0.8b', true)
    const errRes = await manager.getActivePullCompletionPromise()!
    expect(errRes.phase).toBe('failed')
    expect(errRes.error?.kind).toBe('model_not_found')

    // Malformed NDJSON chunk
    mode = 'malformed'
    await manager.startPull('qwen3.5:0.8b', true)
    const malRes = await manager.getActivePullCompletionPromise()!
    expect(malRes.phase).toBe('failed')
    expect(malRes.error?.kind).toBe('malformed_stream')

    // Unexpected EOF without success status
    mode = 'eof'
    await manager.startPull('qwen3.5:0.8b', true)
    const eofRes = await manager.getActivePullCompletionPromise()!
    expect(eofRes.phase).toBe('failed')
    expect(eofRes.error?.retryable).toBe(true)

    // Verification fails cleanly if success reported but model missing from /api/tags
    mode = 'verify_missing'
    await manager.startPull('qwen3.5:0.8b', true)
    const verFail = await manager.getActivePullCompletionPromise()!
    expect(verFail.phase).toBe('verification_failed')

    // Insufficient storage blocks pull in preflight
    const lowDiskHw = new HardwareDetectionService({
      adapter,
      platformProbe: makeProbe(0.2 * GIB),
      endpointUrl: srv.baseUrl
    })
    const blockedMgr = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService: lowDiskHw,
      endpointUrl: srv.baseUrl
    })
    const pre = await blockedMgr.getPullPreflight('qwen3.5:0.8b')
    expect(pre.storageSufficient).toBe(false)
    expect(pre.blockers.length).toBeGreaterThan(0)
    await expect(blockedMgr.startPull('qwen3.5:0.8b', true)).rejects.toThrow(/disk space/i)

    runtimeService.dispose()
  })

  it('3. stopMonitoringPull aborts HTTP monitoring without falsely claiming daemon cancellation, and supports Retry', async () => {
    let releaseHang!: () => void
    const hangGate = new Promise<void>((r) => {
      releaseHang = r
    })
    let installed = false

    const srv = await startMockOllamaHttpServer(async (req, res) => {
      if (req.url === '/api/version') {
        res.writeHead(200).end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200).end(
          JSON.stringify({
            models: installed ? [{ name: 'qwen3.5:0.8b', model: 'qwen3.5:0.8b', size: 1e9 }] : []
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.writeHead(200).end(JSON.stringify({ capabilities: ['completion'] }))
        return
      }
      if (req.url === '/api/pull') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        res.write('{"status":"downloading","digest":"sha256:p","total":1000,"completed":200}\n')
        if (!installed) {
          await hangGate
        } else {
          res.write('{"status":"downloading","digest":"sha256:p","total":1000,"completed":1000}\n')
          res.write('{"status":"success"}\n')
        }
        res.end()
        return
      }
      res.writeHead(404).end()
    })
    closers.push(async () => {
      releaseHang?.()
      await srv.close()
    })

    const adapter = new OllamaAdapter({ baseURL: srv.baseUrl })
    const probe = makeProbe()
    const runtimeService = new OllamaRuntimeService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const hwService = new HardwareDetectionService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const manager = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService: hwService,
      endpointUrl: srv.baseUrl
    })

    const started = await manager.startPull('qwen3.5:0.8b', true)
    await new Promise((r) => setTimeout(r, 40))

    const stopRes = manager.stopMonitoringPull(started.progress.operationId)
    expect(stopRes.stopped).toBe(true)
    expect(stopRes.serverMayContinueInBackground).toBe(true)
    expect(stopRes.progress?.phase).toBe('interrupted')
    expect(stopRes.message).toContain('continue downloading in the background')

    // Retry resumes/Completes cleanly
    installed = true
    await manager.retryPull('qwen3.5:0.8b', true)
    const retried = manager.getPullStatus()
    expect(retried?.phase).toBe('completed')
    runtimeService.dispose()
  })

  it('4. manages external models, checks active /api/ps & Bot assignments on delete preflight, and verifies post-delete removal', async () => {
    let models = ['custom-external:latest', 'qwen3.5:4b']
    let loadedModel: string | null = 'qwen3.5:4b'
    let deleteFails = false

    const srv = await startMockOllamaHttpServer((req, res, body) => {
      if (req.url === '/api/version') {
        res.writeHead(200).end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res.writeHead(200).end(
          JSON.stringify({
            models: models.map((m) => ({ name: m, model: m, size: 2_000_000_000 }))
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.writeHead(200).end(JSON.stringify({ capabilities: ['completion'] }))
        return
      }
      if (req.url === '/api/ps') {
        res.writeHead(200).end(
          JSON.stringify({
            models: loadedModel
              ? [
                  {
                    name: loadedModel,
                    model: loadedModel,
                    size: 2e9,
                    size_vram: 1e9,
                    context_length: 4096
                  }
                ]
              : []
          })
        )
        return
      }
      if (req.url === '/api/delete' && req.method === 'DELETE') {
        if (deleteFails) {
          res.writeHead(500).end(JSON.stringify({ error: 'internal error' }))
          return
        }
        const parsed = JSON.parse(body) as { model: string }
        models = models.filter((m) => m !== parsed.model)
        if (loadedModel === parsed.model) loadedModel = null
        res.writeHead(200).end()
        return
      }
      res.writeHead(404).end()
    })
    closers.push(srv.close)

    const botRefs = [
      { botId: 'b1', botName: 'Research Bot', knowledgeBaseId: 'kb1', status: 'active' as const },
      { botId: 'b2', botName: 'Coding Bot', knowledgeBaseId: 'kb2', status: 'active' as const }
    ]

    const adapter = new OllamaAdapter({ baseURL: srv.baseUrl })
    const probe = makeProbe()
    const runtimeService = new OllamaRuntimeService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const hwService = new HardwareDetectionService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const manager = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService: hwService,
      endpointUrl: srv.baseUrl,
      listBotsReferencingModel: (id) => (id === 'qwen3.5:4b' ? botRefs : [])
    })

    const listed = await manager.listInstalledModels()
    expect(listed.status).toBe('ready')
    expect(listed.models).toHaveLength(2)
    expect(listed.models.find((m) => m.model.id === 'custom-external:latest')?.isCatalogModel).toBe(
      false
    )

    // Delete preflight warns about loaded /api/ps state & referencing Bots
    const delPre = await manager.getDeletePreflight('qwen3.5:4b')
    expect(delPre.isCurrentlyLoaded).toBe(true)
    expect(delPre.referencingBots).toHaveLength(2)
    expect(delPre.warnings.some((w) => w.includes('2 Bots currently use'))).toBe(true)

    // Missing confirmation rejected
    await expect(manager.deleteModel('qwen3.5:4b', false)).rejects.toThrow(/confirmation/i)

    // HTTP failure handled cleanly
    deleteFails = true
    await expect(manager.deleteModel('qwen3.5:4b', true)).rejects.toThrow(/500/)

    // Valid delete verifies removal via /api/tags and preserves unaffected model + Bot list
    deleteFails = false
    const delRes = await manager.deleteModel('qwen3.5:4b', true)
    expect(delRes.deleted).toBe(true)
    expect(delRes.verifiedRemoved).toBe(true)
    expect(delRes.remainingModels.map((m) => m.model.id)).toEqual(['custom-external:latest'])
    expect(delRes.affectedBots).toHaveLength(2)
    runtimeService.dispose()
  })

  it('5. handles pull timeouts, unavailable server, lingering post-delete verification failures, and strict Zod IPC guards', async () => {
    // 1) Timeout on /api/pull
    const srv = await startMockOllamaHttpServer(async (req, res) => {
      if (req.url === '/api/version') {
        res.writeHead(200).end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        res
          .writeHead(200)
          .end(JSON.stringify({ models: [{ name: 'qwen3.5:4b', model: 'qwen3.5:4b' }] }))
        return
      }
      if (req.url === '/api/show') {
        res.writeHead(200).end(JSON.stringify({ capabilities: ['completion'] }))
        return
      }
      if (req.url === '/api/ps') {
        res.writeHead(200).end(JSON.stringify({ models: [] }))
        return
      }
      if (req.url === '/api/delete') {
        // Delete returns 200 OK, but /api/tags still returns qwen3.5:4b!
        res.writeHead(200).end()
        return
      }
      if (req.url === '/api/pull') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        await new Promise((r) => setTimeout(r, 150))
        res.end()
        return
      }
      res.writeHead(404).end()
    })
    closers.push(srv.close)

    const adapter = new OllamaAdapter({ baseURL: srv.baseUrl, pullTimeoutMs: 40 })
    const probe = makeProbe()
    const runtimeService = new OllamaRuntimeService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const hwService = new HardwareDetectionService({
      adapter,
      platformProbe: probe,
      endpointUrl: srv.baseUrl
    })
    const manager = new OllamaModelManagerService({
      adapter,
      runtimeService,
      hardwareService: hwService,
      endpointUrl: srv.baseUrl
    })

    await manager.startPull('qwen3.5:0.8b', true)
    const timeoutRes = await manager.getActivePullCompletionPromise()!
    expect(timeoutRes.phase).toBe('failed')
    expect(timeoutRes.error?.kind).toBe('timeout')

    // Post-delete lingering model failure caught cleanly
    const delLingering = await manager.deleteModel('qwen3.5:4b', true)
    expect(delLingering.deleted).toBe(false)
    expect(delLingering.verifiedRemoved).toBe(false)

    // Strict Zod IPC validation rejects path traversal and missing approvals
    expect(
      ollamaPullStartRequestSchema.safeParse({ modelId: '../evil', approved: true }).success
    ).toBe(false)
    expect(
      ollamaPullStartRequestSchema.safeParse({ modelId: 'qwen3.5:0.8b', approved: false }).success
    ).toBe(false)
    expect(
      ollamaDeleteConfirmRequestSchema.safeParse({ modelId: 'C:\\Windows\\foo', confirmed: true })
        .success
    ).toBe(false)

    runtimeService.dispose()
  })
})
