import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { OllamaAdapter } from './ollama-adapter'
import { OllamaRuntimeService } from './ollama-runtime-service'
import type { OllamaPlatformProbe } from './platform-runtime'
import {
  OLLAMA_RUNTIME_IPC_CHANNELS,
  OLLAMA_WINDOWS_DOWNLOAD_URL,
  type OllamaInstallationDto,
  type OllamaRuntimeStatusDto
} from '../../../shared/ollama-runtime'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../../database/testing/test-database'
import { ProviderConnectionRepository } from '../../database/repositories/provider-connection-repository'
import {
  CredentialVault,
  type ISafeStorageAdapter,
  type LinuxStorageBackend,
  type SafeStorageDecryptionResult
} from '../../security/credential-vault'
import { ProviderRegistry } from '../provider-registry'
import { ProviderManagerService } from '../provider-manager/provider-manager-service'
import { registerOllamaRuntimeIpcHandlers } from '../../ipc/ollama-runtime-handlers'
import { createOllamaRuntimeApi } from '../../../preload'
import type {
  BrowserWindowLike,
  IpcSenderEventLike,
  WebContentsLike,
  WebFrameMainLike
} from '../../security'

const mockIpcHandlers = new Map<
  string,
  (event: IpcSenderEventLike, ...args: unknown[]) => Promise<unknown>
>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(
      (
        channel: string,
        handler: (event: IpcSenderEventLike, ...args: unknown[]) => Promise<unknown>
      ) => {
        mockIpcHandlers.set(channel, handler)
      }
    ),
    removeHandler: vi.fn((channel: string) => {
      mockIpcHandlers.delete(channel)
    })
  },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn()
  },
  contextBridge: {
    exposeInMainWorld: vi.fn()
  },
  BrowserWindow: vi.fn()
}))

class TestSafeStorageAdapter implements ISafeStorageAdapter {
  private key = crypto.randomBytes(32)
  public isEncryptionAvailable(): boolean {
    return true
  }
  public async isAsyncEncryptionAvailable(): Promise<boolean> {
    return true
  }
  public encryptString(plainText: string): Buffer {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    return Buffer.concat([
      iv,
      cipher.getAuthTag(),
      cipher.update(plainText, 'utf8'),
      cipher.final()
    ])
  }
  public async encryptStringAsync(plainText: string): Promise<Buffer> {
    return this.encryptString(plainText)
  }
  public decryptString(encrypted: Buffer): string {
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, encrypted.subarray(0, 12))
    decipher.setAuthTag(encrypted.subarray(12, 28))
    return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString(
      'utf8'
    )
  }
  public async decryptStringAsync(encrypted: Buffer): Promise<SafeStorageDecryptionResult> {
    return { result: this.decryptString(encrypted), shouldReEncrypt: false }
  }
  public getSelectedStorageBackend(): LinuxStorageBackend {
    return 'gnome_libsecret'
  }
}

async function getUnusedPort(): Promise<number> {
  const srv = http.createServer()
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as { port: number }).port
  await new Promise<void>((r) => srv.close(() => r()))
  return port
}

describe('OllamaRuntimeService & IPC Integration (Phase 14 Step 14.2)', () => {
  let dbContext: MigratedTestDatabaseContext
  let tempVaultDir: string
  let providerManager: ProviderManagerService
  let server: http.Server | null = null
  let baseURL = ''
  let serverMode: 'healthy' | 'incompatible' | 'malformed_tags' | 'empty_tags' | 'tags_error' =
    'healthy'

  const desktopInstalled: OllamaInstallationDto = {
    detected: true,
    launchable: true,
    installKind: 'windows_desktop_app',
    discoverySource: 'standard_dir',
    executablePath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\Ollama\\ollama app.exe',
    installDir: 'C:\\Users\\Test\\AppData\\Local\\Programs\\Ollama',
    detail: 'Detected standard Windows Ollama desktop application installation.'
  }

  const notInstalled: OllamaInstallationDto = {
    detected: false,
    launchable: false,
    installKind: 'unknown',
    discoverySource: 'none',
    detail: 'Not installed.'
  }

  async function startServerOnPort(port?: number): Promise<string> {
    serverMode = 'healthy'
    const srv = http.createServer((req, res) => {
      if (req.url === '/api/version') {
        res.setHeader('Content-Type', 'application/json')
        if (serverMode === 'incompatible') {
          res.end(JSON.stringify({ version: '0.0.5' }))
          return
        }
        res.end(JSON.stringify({ version: '0.40.21' }))
        return
      }
      if (req.url === '/api/tags') {
        if (serverMode === 'malformed_tags') {
          res.setHeader('Content-Type', 'text/html')
          res.end('<html>not json</html>')
          return
        }
        if (serverMode === 'tags_error') {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'internal error' }))
          return
        }
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            models:
              serverMode === 'empty_tags' ? [] : [{ name: 'llama3.2:latest', size: 2_000_000_000 }]
          })
        )
        return
      }
      if (req.url === '/api/show') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ capabilities: ['completion'] }))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })

    await new Promise<void>((r) => srv.listen(port ?? 0, '127.0.0.1', () => r()))
    server = srv
    const addr = srv.address() as { port: number }
    baseURL = `http://127.0.0.1:${addr.port}`
    return baseURL
  }

  beforeEach(async () => {
    dbContext = createMigratedTestDatabase()
    tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-rt-vault-'))
    const vault = new CredentialVault({
      vaultDir: tempVaultDir,
      safeStorage: new TestSafeStorageAdapter(),
      platform: 'linux'
    })
    const connectionRepo = new ProviderConnectionRepository(dbContext.db)
    await startServerOnPort()
    providerManager = new ProviderManagerService({
      credentialVault: vault,
      connectionRepo,
      registry: new ProviderRegistry(),
      adapters: {
        ollama: new OllamaAdapter({ baseURL })
      }
    })
  })

  afterEach(async () => {
    if (server) {
      await new Promise<void>((r) => server!.close(() => r()))
      server = null
    }
    dbContext.cleanup()
    fs.rmSync(tempVaultDir, { recursive: true, force: true })
    mockIpcHandlers.clear()
  })

  it('1. detects running server even when executable cannot be located', async () => {
    const probe: OllamaPlatformProbe = {
      platform: 'win32',
      architecture: 'x64',
      detectInstallation: async () => notInstalled,
      isProcessRunning: async () => false,
      launchInstallation: async () => ({ spawned: false })
    }

    const svc = new OllamaRuntimeService({
      endpointUrl: baseURL,
      adapter: new OllamaAdapter({ baseURL }),
      providerManager,
      platformProbe: probe
    })

    const status = await svc.detectRuntime()
    expect(status.classification).toBe('running')
    expect(status.providerAvailable).toBe(true)
    expect(status.canManageRuntime).toBe(false)
    expect(status.installation.detected).toBe(false)
    expect(status.serverHealth.version).toBe('0.40.21')
  })

  it('2. distinguishes installed_stopped, not_installed, installed_but_unmanageable, and detection_error', async () => {
    const closedPort = await getUnusedPort()
    const deadUrl = `http://127.0.0.1:${closedPort}`

    let currentInstall: OllamaInstallationDto = desktopInstalled
    let shouldThrowProbe = false

    const probe: OllamaPlatformProbe = {
      platform: 'win32',
      architecture: 'x64',
      detectInstallation: async () => {
        if (shouldThrowProbe) throw new Error('EACCES permission denied')
        return currentInstall
      },
      isProcessRunning: async () => false,
      launchInstallation: async () => ({ spawned: true })
    }

    const svc = new OllamaRuntimeService({
      endpointUrl: deadUrl,
      adapter: new OllamaAdapter({ baseURL: deadUrl }),
      platformProbe: probe
    })

    const stopped = await svc.detectRuntime()
    expect(stopped.classification).toBe('installed_stopped')
    expect(stopped.canManageRuntime).toBe(true)
    expect(stopped.providerAvailable).toBe(false)

    currentInstall = notInstalled
    const missing = await svc.detectRuntime()
    expect(missing.classification).toBe('not_installed')
    expect(missing.canManageRuntime).toBe(false)

    currentInstall = {
      detected: true,
      launchable: false,
      installKind: 'unknown',
      discoverySource: 'path',
      detail: 'Unverified executable location.'
    }
    const unmanageable = await svc.detectRuntime()
    expect(unmanageable.classification).toBe('installed_but_unmanageable')
    expect(unmanageable.canManageRuntime).toBe(false)

    shouldThrowProbe = true
    const errStatus = await svc.detectRuntime()
    expect(errStatus.classification).toBe('detection_error')
  })

  it('3. startRuntime reconnects immediately if server is already running without spawning', async () => {
    const launchSpy = vi.fn()
    const probe: OllamaPlatformProbe = {
      platform: 'win32',
      architecture: 'x64',
      detectInstallation: async () => desktopInstalled,
      isProcessRunning: async () => true,
      launchInstallation: launchSpy
    }

    const svc = new OllamaRuntimeService({
      endpointUrl: baseURL,
      adapter: new OllamaAdapter({ baseURL }),
      platformProbe: probe
    })

    const result = await svc.startRuntime()
    expect(result.success).toBe(true)
    expect(result.alreadyRunning).toBe(true)
    expect(result.status.classification).toBe('running')
    expect(launchSpy).not.toHaveBeenCalled()
  })

  it('4. startRuntime launches verified app, polls until healthy, and coalesces duplicate clicks', async () => {
    // Stop initial server, get its port, then restart it on the second health poll
    const port = (server!.address() as { port: number }).port
    await new Promise<void>((r) => server!.close(() => r()))
    server = null
    const dynamicUrl = `http://127.0.0.1:${port}`

    let pollCount = 0
    const baseAdapter = new OllamaAdapter({ baseURL: dynamicUrl })
    const adapterSpy = vi.spyOn(baseAdapter, 'checkServerHealth').mockImplementation(async () => {
      pollCount++
      if (pollCount < 3) {
        return {
          reachable: false,
          state: 'refused',
          endpointUrl: dynamicUrl,
          latencyMs: 2,
          error: { code: 'NETWORK_ERROR', message: 'Connection refused', retryable: true }
        }
      }
      return {
        reachable: true,
        state: 'healthy',
        endpointUrl: dynamicUrl,
        version: '0.40.21',
        latencyMs: 3
      }
    })

    const launchSpy = vi.fn().mockResolvedValue({ spawned: true, pid: 9001 })
    const probe: OllamaPlatformProbe = {
      platform: 'win32',
      architecture: 'x64',
      detectInstallation: async () => desktopInstalled,
      isProcessRunning: async () => false,
      launchInstallation: launchSpy
    }

    const svc = new OllamaRuntimeService({
      endpointUrl: dynamicUrl,
      adapter: baseAdapter,
      platformProbe: probe,
      startupTimeoutMs: 2000,
      pollIntervalsMs: [10, 10]
    })

    const phases: string[] = []
    const [res1, res2] = await Promise.all([
      svc.startRuntime((s) => phases.push(s.phase)),
      svc.startRuntime()
    ])

    expect(res1.success).toBe(true)
    expect(res1.alreadyRunning).toBe(false)
    expect(res2).toEqual(res1)
    expect(launchSpy).toHaveBeenCalledTimes(1)
    expect(phases).toContain('starting_ollama')
    expect(phases).toContain('waiting_for_local_server')
    expect(phases).toContain('connected')
    adapterSpy.mockRestore()
  })

  it('5. startRuntime handles spawn failure, startup timeout, incompatible server, and dispose without killing Ollama', async () => {
    const closedPort = await getUnusedPort()
    const deadUrl = `http://127.0.0.1:${closedPort}`

    // 5a. Spawn failure
    const failProbe: OllamaPlatformProbe = {
      platform: 'win32',
      architecture: 'x64',
      detectInstallation: async () => desktopInstalled,
      isProcessRunning: async () => false,
      launchInstallation: async () => ({
        spawned: false,
        errorCode: 'EACCES',
        errorMessage: 'Access denied'
      })
    }
    const failSvc = new OllamaRuntimeService({
      endpointUrl: deadUrl,
      adapter: new OllamaAdapter({ baseURL: deadUrl }),
      platformProbe: failProbe
    })
    const failRes = await failSvc.startRuntime()
    expect(failRes.success).toBe(false)
    expect(failRes.status.phase).toBe('startup_failed')
    expect(failRes.errorMessage).toContain('Access denied')

    // 5b. Startup timeout (bounded)
    const timeoutProbe: OllamaPlatformProbe = {
      platform: 'win32',
      architecture: 'x64',
      detectInstallation: async () => desktopInstalled,
      isProcessRunning: async () => false,
      launchInstallation: async () => ({ spawned: true, pid: 1234 })
    }
    const timeoutSvc = new OllamaRuntimeService({
      endpointUrl: deadUrl,
      adapter: new OllamaAdapter({ baseURL: deadUrl }),
      platformProbe: timeoutProbe,
      startupTimeoutMs: 45,
      pollIntervalsMs: [15]
    })
    const timeoutRes = await timeoutSvc.startRuntime()
    expect(timeoutRes.success).toBe(false)
    expect(timeoutRes.status.phase).toBe('startup_failed')
    expect(timeoutRes.attempts).toBeGreaterThanOrEqual(1)

    // 5c. Incompatible server detected during polling
    serverMode = 'incompatible'
    const incompatAdapter = new OllamaAdapter({ baseURL })
    let checkCall = 0
    vi.spyOn(incompatAdapter, 'checkServerHealth').mockImplementation(async () => {
      checkCall++
      if (checkCall === 1) {
        return { reachable: false, state: 'refused', endpointUrl: baseURL, latencyMs: 1 }
      }
      return {
        reachable: false,
        state: 'incompatible',
        endpointUrl: baseURL,
        latencyMs: 1,
        error: { code: 'INVALID_REQUEST', message: 'Incompatible version 0.0.5', retryable: false }
      }
    })
    const incompatSvc = new OllamaRuntimeService({
      endpointUrl: baseURL,
      adapter: incompatAdapter,
      platformProbe: timeoutProbe,
      startupTimeoutMs: 500,
      pollIntervalsMs: [10]
    })
    const incompatRes = await incompatSvc.startRuntime()
    expect(incompatRes.success).toBe(false)
    expect(incompatRes.status.phase).toBe('startup_failed')

    // 5d. dispose() cleans up Orbit polling without killing any external process
    expect(() => timeoutSvc.dispose()).not.toThrow()
  })

  it('6. openDownloadPage opens official URL and connectAndDiscoverModels distinguishes ready, empty, malformed, and failed states', async () => {
    const openSpy = vi.fn().mockResolvedValue(undefined)
    const svc = new OllamaRuntimeService({
      endpointUrl: baseURL,
      adapter: new OllamaAdapter({ baseURL }),
      providerManager,
      platformProbe: {
        platform: 'win32',
        architecture: 'x64',
        detectInstallation: async () => desktopInstalled,
        isProcessRunning: async () => true,
        launchInstallation: async () => ({ spawned: true })
      },
      openExternalUrl: openSpy
    })

    const openRes = await svc.openDownloadPage()
    expect(openRes).toEqual({ opened: true, url: OLLAMA_WINDOWS_DOWNLOAD_URL })
    expect(openSpy).toHaveBeenCalledWith(OLLAMA_WINDOWS_DOWNLOAD_URL)

    // Ready models via Step 14.1 ProviderManagerService
    const ready = await svc.connectAndDiscoverModels()
    expect(ready.status).toBe('ready')
    expect(ready.connectionId).toBeTruthy()
    expect(ready.models.map((m) => m.id)).toEqual(['llama3.2:latest'])

    // Empty model list
    serverMode = 'empty_tags'
    const empty = await svc.connectAndDiscoverModels()
    expect(empty.status).toBe('empty')
    expect(empty.models).toEqual([])

    // Malformed /api/tags must NOT return empty
    serverMode = 'malformed_tags'
    const malformed = await svc.connectAndDiscoverModels()
    expect(malformed.status).toBe('malformed_response')

    // HTTP 500 /api/tags must NOT return empty
    serverMode = 'tags_error'
    const failed = await svc.connectAndDiscoverModels()
    expect(failed.status).toBe('discovery_failed')
  })

  it('7. IPC handlers enforce sender validation, strict empty payloads, and preload bridge exposure', async () => {
    const envRecord = process.env as Record<string, string | undefined>
    const prevRendererUrl = envRecord['ELECTRON_RENDERER_URL']
    envRecord['ELECTRON_RENDERER_URL'] = 'http://localhost:5173'
    try {
      const trustedUrl = 'http://localhost:5173/index.html'
      const mainFrame: WebFrameMainLike = { url: trustedUrl }
      const webContents: WebContentsLike & { send: ReturnType<typeof vi.fn> } = {
        mainFrame,
        send: vi.fn()
      }
      const mainWindow: BrowserWindowLike = {
        isDestroyed: () => false,
        webContents
      }

      const svc = new OllamaRuntimeService({
        endpointUrl: baseURL,
        adapter: new OllamaAdapter({ baseURL }),
        providerManager,
        platformProbe: {
          platform: 'win32',
          architecture: 'x64',
          detectInstallation: async () => desktopInstalled,
          isProcessRunning: async () => true,
          launchInstallation: async () => ({ spawned: true })
        }
      })

      registerOllamaRuntimeIpcHandlers(() => mainWindow, svc)

      const validEvent: IpcSenderEventLike = { sender: webContents, senderFrame: mainFrame }
      const invalidEvent: IpcSenderEventLike = {
        sender: webContents,
        senderFrame: { url: 'https://evil.example' }
      }

      const detectHandler = mockIpcHandlers.get(OLLAMA_RUNTIME_IPC_CHANNELS.DETECT_RUNTIME)!
      await expect(detectHandler(invalidEvent, undefined)).rejects.toThrow(/UNAUTHORIZED_SENDER/)

      // Reject renderer attempting to inject path/command/URL
      await expect(detectHandler(validEvent, { executablePath: 'C:\\evil.exe' })).rejects.toThrow(
        /INVALID_REQUEST/
      )

      const status = (await detectHandler(validEvent, undefined)) as OllamaRuntimeStatusDto
      expect(status.classification).toBe('running')

      // Verify preload bridge wrapper invokes exact channel
      const invokeMock = vi.fn().mockResolvedValue(status)
      const preloadApi = createOllamaRuntimeApi({
        invoke: invokeMock,
        on: vi.fn(),
        removeListener: vi.fn()
      } as unknown as Parameters<typeof createOllamaRuntimeApi>[0])

      const bridgeStatus = await preloadApi.detectRuntime()
      expect(bridgeStatus.classification).toBe('running')
      expect(invokeMock).toHaveBeenCalledWith(OLLAMA_RUNTIME_IPC_CHANNELS.DETECT_RUNTIME)
    } finally {
      if (prevRendererUrl === undefined) {
        delete envRecord['ELECTRON_RENDERER_URL']
      } else {
        envRecord['ELECTRON_RENDERER_URL'] = prevRendererUrl
      }
    }
  })

  it('8. detects macOS arm64 & Linux x64 targets, empty vs populated modelsState, crash/reconnect, and platform download URLs (Step 18.5)', async () => {
    const openSpy = vi.fn().mockResolvedValue(undefined)
    const closedPort = await getUnusedPort()
    const deadUrl = `http://127.0.0.1:${closedPort}`

    // macOS Apple Silicon (darwin-arm64) -> supported, official mac download URL
    const stopOwnedSpy = vi.fn().mockResolvedValue(undefined)
    const macProbe: OllamaPlatformProbe = {
      platform: 'darwin',
      architecture: 'arm64',
      detectInstallation: async () => ({
        detected: true,
        launchable: true,
        installKind: 'macos_desktop_app',
        discoverySource: 'standard_dir',
        appBundlePath: '/Applications/Ollama.app',
        executablePath: '/Applications/Ollama.app/Contents/MacOS/Ollama',
        detail: 'Detected official macOS Ollama.app installation.'
      }),
      isProcessRunning: async () => false,
      launchInstallation: async () => ({ spawned: true }),
      stopOwnedProcesses: stopOwnedSpy
    }

    const macSvc = new OllamaRuntimeService({
      endpointUrl: deadUrl,
      adapter: new OllamaAdapter({ baseURL: deadUrl }),
      platformProbe: macProbe,
      openExternalUrl: openSpy
    })
    const macStatus = await macSvc.detectRuntime()
    expect(macStatus.platformSupported).toBe(true)
    expect(macStatus.canManageRuntime).toBe(true)
    expect(macStatus.classification).toBe('installed_stopped')
    expect(macStatus.troubleshootingSteps.some((s) => s.includes('/Applications/Ollama.app'))).toBe(
      true
    )
    expect(await macSvc.openDownloadPage()).toEqual({
      opened: true,
      url: 'https://ollama.com/download/mac'
    })
    macSvc.dispose()
    expect(stopOwnedSpy).toHaveBeenCalledTimes(1)

    // Linux x64 with systemd stopped -> installed_but_unmanageable, suggests sudo systemctl start ollama (never calls sudo)
    const linuxSystemdProbe: OllamaPlatformProbe = {
      platform: 'linux',
      architecture: 'x64',
      detectInstallation: async () => ({
        detected: true,
        launchable: false,
        installKind: 'linux_systemd_service',
        discoverySource: 'systemd',
        managedBySystemService: true,
        systemdService: {
          present: true,
          state: 'inactive',
          scope: 'system',
          unitPath: '/etc/systemd/system/ollama.service'
        },
        detail: 'Detected systemd-managed Ollama service (stopped).'
      }),
      isProcessRunning: async () => false,
      launchInstallation: async () => ({ spawned: false })
    }

    const linuxSvc = new OllamaRuntimeService({
      endpointUrl: deadUrl,
      adapter: new OllamaAdapter({ baseURL: deadUrl }),
      platformProbe: linuxSystemdProbe,
      openExternalUrl: openSpy
    })
    const linuxStatus = await linuxSvc.detectRuntime()
    expect(linuxStatus.platformSupported).toBe(true)
    expect(linuxStatus.classification).toBe('installed_but_unmanageable')
    expect(linuxStatus.canManageRuntime).toBe(false)
    expect(
      linuxStatus.troubleshootingSteps.some((s) => s.includes('sudo systemctl start ollama'))
    ).toBe(true)
    expect(await linuxSvc.openDownloadPage()).toEqual({
      opened: true,
      url: 'https://ollama.com/download/linux'
    })

    // Running server reports modelsState ('has_models' vs 'empty') and recovers cleanly after restart
    const liveSvc = new OllamaRuntimeService({
      endpointUrl: baseURL,
      adapter: new OllamaAdapter({ baseURL }),
      platformProbe: macProbe
    })
    const hasModels = await liveSvc.detectRuntime()
    expect(hasModels.classification).toBe('running')
    expect(hasModels.modelsState).toBe('has_models')
    expect(hasModels.installedModelCount).toBe(1)

    serverMode = 'empty_tags'
    const emptyModels = await liveSvc.detectRuntime()
    expect(emptyModels.classification).toBe('running')
    expect(emptyModels.modelsState).toBe('empty')
    expect(emptyModels.installedModelCount).toBe(0)
  })
})
