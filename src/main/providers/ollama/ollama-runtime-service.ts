import {
  OLLAMA_WINDOWS_DOWNLOAD_URL,
  type OllamaInstallationDto,
  type OllamaModelDiscoveryResultDto,
  type OllamaOpenDownloadResultDto,
  type OllamaRuntimeClassification,
  type OllamaRuntimeStatusDto,
  type OllamaServerHealthDto,
  type OllamaStartResultDto
} from '../../../shared/ollama-runtime'
import type { ModelDescriptorDto } from '../../../shared/providers'
import type { ModelDescriptor } from '../types'
import type { ProviderManagerService } from '../provider-manager/provider-manager-service'
import { OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from './endpoint-security'
import { OllamaAdapter } from './ollama-adapter'
import { ProviderAdapterError } from './errors'
import { DefaultOllamaPlatformProbe, type OllamaPlatformProbe } from './platform-runtime'

const DEFAULT_STARTUP_TIMEOUT_MS = 20_000
const DEFAULT_POLL_INTERVALS_MS = [250, 500, 750, 1000, 1500, 2000] as const

export interface OllamaRuntimeServiceOptions {
  readonly adapter?: OllamaAdapter
  readonly providerManager?: ProviderManagerService
  readonly platformProbe?: OllamaPlatformProbe
  readonly endpointUrl?: string
  readonly openExternalUrl?: (url: string) => Promise<void>
  readonly startupTimeoutMs?: number
  readonly pollIntervalsMs?: readonly number[]
}

function toModelDescriptorDto(model: ModelDescriptor): ModelDescriptorDto {
  return {
    id: model.id,
    providerId: model.providerId,
    displayName: model.displayName,
    description: model.description,
    availability: model.availability,
    ...(model.canonicalSlug ? { canonicalSlug: model.canonicalSlug } : {}),
    ...(model.contextWindow ? { contextWindow: { ...model.contextWindow } } : {}),
    ...(model.inputModalities ? { inputModalities: [...model.inputModalities] } : {}),
    ...(model.outputModalities ? { outputModalities: [...model.outputModalities] } : {}),
    ...(model.supportedParameters ? { supportedParameters: [...model.supportedParameters] } : {}),
    ...(model.pricing ? { pricing: { ...model.pricing } } : {}),
    ...(model.metadataSource ? { metadataSource: model.metadataSource } : {}),
    ...(typeof model.sizeBytes === 'number' ? { sizeBytes: model.sizeBytes } : {}),
    ...(model.digest ? { digest: model.digest } : {}),
    ...(model.modifiedAt ? { modifiedAt: model.modifiedAt } : {}),
    ...(model.family ? { family: model.family } : {}),
    ...(model.families ? { families: [...model.families] } : {}),
    ...(model.parameterSize ? { parameterSize: model.parameterSize } : {}),
    ...(model.quantizationLevel ? { quantizationLevel: model.quantizationLevel } : {}),
    ...(model.format ? { format: model.format } : {}),
    ...(model.capabilitiesList ? { capabilitiesList: [...model.capabilitiesList] } : {}),
    ...(model.providerCapabilities
      ? { providerCapabilities: { ...model.providerCapabilities } }
      : {}),
    ...(model.applicationCapabilities
      ? { applicationCapabilities: { ...model.applicationCapabilities } }
      : {}),
    capabilities: { ...model.capabilities },
    docUrl: model.docUrl
  }
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function defaultOpenExternalUrl(url: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { shell } = require('electron')
  return shell.openExternal(url)
}

/**
 * Main-process service managing Ollama installation detection, safe startup,
 * bounded health polling, download-link guidance, and Step 14.1 model discovery reuse.
 *
 * Lifecycle Invariant:
 * Orbit NEVER terminates a running Ollama application or background server on Orbit shutdown.
 */
export class OllamaRuntimeService {
  private readonly adapter: OllamaAdapter
  private readonly providerManager?: ProviderManagerService
  private readonly platformProbe: OllamaPlatformProbe
  private endpointUrl: string
  private readonly openExternalUrl: (url: string) => Promise<void>
  private readonly startupTimeoutMs: number
  private readonly pollIntervalsMs: readonly number[]

  private latestStatus: OllamaRuntimeStatusDto | null = null
  private activeStartupPromise: Promise<OllamaStartResultDto> | null = null
  private activeStartupController: AbortController | null = null

  constructor(options: OllamaRuntimeServiceOptions = {}) {
    this.endpointUrl = validateOllamaBaseUrl(options.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    this.adapter = options.adapter ?? new OllamaAdapter({ baseURL: this.endpointUrl })
    this.providerManager = options.providerManager
    this.platformProbe = options.platformProbe ?? new DefaultOllamaPlatformProbe()
    this.openExternalUrl = options.openExternalUrl ?? defaultOpenExternalUrl
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
    this.pollIntervalsMs = options.pollIntervalsMs ?? DEFAULT_POLL_INTERVALS_MS
  }

  public getEndpointUrl(): string {
    return this.endpointUrl
  }

  public setEndpointUrl(rawEndpointUrl?: string): string {
    const validated = validateOllamaBaseUrl(rawEndpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    if (validated !== this.endpointUrl) {
      this.endpointUrl = validated
      this.latestStatus = null
    }
    return this.endpointUrl
  }

  public async checkHealth(signal?: AbortSignal): Promise<OllamaServerHealthDto> {
    return this.adapter.checkServerHealth(this.endpointUrl, signal)
  }

  public async getStatus(): Promise<OllamaRuntimeStatusDto> {
    if (this.latestStatus) {
      return this.latestStatus
    }
    return this.detectRuntime()
  }

  public async detectRuntime(signal?: AbortSignal): Promise<OllamaRuntimeStatusDto> {
    const platform = this.platformProbe.platform
    const platformSupported = platform === 'win32'

    // 1. Always check whether a compatible Ollama server is already responding first
    const serverHealth = await this.adapter.checkServerHealth(this.endpointUrl, signal)

    // 2. Separately probe installation location without letting probe failures block a running server
    let installation: OllamaInstallationDto
    let detectionErrorMsg: string | undefined

    try {
      installation = await this.platformProbe.detectInstallation()
    } catch (err: unknown) {
      detectionErrorMsg =
        err instanceof Error
          ? err.message
          : 'Unexpected error while checking for Ollama installation.'
      installation = {
        detected: false,
        launchable: false,
        installKind: 'unknown',
        discoverySource: 'none',
        detail: detectionErrorMsg
      }
    }

    let classification: OllamaRuntimeClassification
    let phase: OllamaRuntimeStatusDto['phase']
    let message: string
    let troubleshootingSteps: string[] = []

    if (serverHealth.reachable) {
      classification = 'running'
      phase = 'connected'
      message = installation.detected
        ? `Ollama server is running (v${serverHealth.version}).`
        : `Ollama server is running (v${serverHealth.version}), though its executable path could not be located.`
    } else if (serverHealth.state === 'incompatible' || serverHealth.state === 'invalid_response') {
      classification = 'detection_error'
      phase = 'startup_failed'
      message =
        serverHealth.error?.message ??
        'A local service responded on port 11434, but it is not a compatible Ollama server.'
      troubleshootingSteps = [
        'Verify that port 11434 is not occupied by another application.',
        'Restart Ollama from the Windows Start menu or system tray and try again.'
      ]
    } else if (detectionErrorMsg) {
      classification = 'detection_error'
      phase = 'ollama_unavailable'
      message = detectionErrorMsg
      troubleshootingSteps = [
        'Ensure your user account has read access to %LOCALAPPDATA%\\Programs\\Ollama.',
        'If Ollama is already installed, launch Ollama manually and click Try again.'
      ]
    } else if (installation.detected && installation.launchable && platformSupported) {
      classification = 'installed_stopped'
      phase = 'ollama_detected'
      message = 'Ollama is installed, but its local AI server is not responding.'
      troubleshootingSteps = [
        'Click Start Ollama to open the local Ollama runtime.',
        'Check %LOCALAPPDATA%\\Ollama\\server.log if Ollama fails to bind port 11434.',
        'Ensure antivirus or firewall rules allow local loopback traffic on 127.0.0.1:11434.'
      ]
    } else if (installation.detected) {
      classification = 'installed_but_unmanageable'
      phase = 'ollama_unavailable'
      message = installation.detail
      troubleshootingSteps = [
        platformSupported
          ? 'Open Ollama manually from the Windows Start menu or reinstall from ollama.com.'
          : `Start Ollama manually on ${platform}, then click Try again.`,
        'Orbit will automatically connect as soon as http://127.0.0.1:11434 responds.'
      ]
    } else {
      classification = 'not_installed'
      phase = 'ollama_unavailable'
      message = 'Ollama not detected.'
      troubleshootingSteps = [
        'Download and install Ollama from https://ollama.com/download/windows.',
        'After installation finishes, return to Orbit and click Check again.'
      ]
    }

    const status: OllamaRuntimeStatusDto = {
      classification,
      phase,
      platform,
      platformSupported,
      canManageRuntime:
        platformSupported &&
        installation.detected &&
        installation.launchable &&
        !serverHealth.reachable,
      providerAvailable: serverHealth.reachable,
      serverHealth,
      installation,
      message,
      troubleshootingSteps,
      checkedAt: Date.now()
    }

    this.latestStatus = status
    return status
  }

  /**
   * Safely starts an existing verified Ollama installation (reconnecting if already running)
   * and polls GET /api/version with bounded backoff until healthy or timed out.
   */
  public async startRuntime(
    onProgress?: (status: OllamaRuntimeStatusDto) => void,
    callerSignal?: AbortSignal
  ): Promise<OllamaStartResultDto> {
    if (this.activeStartupPromise) {
      return this.activeStartupPromise
    }

    const run = this.executeStartup(onProgress, callerSignal).finally(() => {
      this.activeStartupPromise = null
      this.activeStartupController = null
    })

    this.activeStartupPromise = run
    return run
  }

  private async executeStartup(
    onProgress?: (status: OllamaRuntimeStatusDto) => void,
    callerSignal?: AbortSignal
  ): Promise<OllamaStartResultDto> {
    const startMs = performance.now()
    const controller = new AbortController()
    this.activeStartupController = controller

    const onCallerAbort = (): void => {
      controller.abort(callerSignal?.reason)
    }
    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort()
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true })
      }
    }

    const emitStatus = (status: OllamaRuntimeStatusDto): OllamaRuntimeStatusDto => {
      this.latestStatus = status
      onProgress?.(status)
      return status
    }

    try {
      // 1. Re-check server health immediately; reconnect without spawning duplicate process
      const preCheck = await this.detectRuntime(controller.signal)
      emitStatus({
        ...preCheck,
        phase: preCheck.serverHealth.reachable ? 'connected' : 'checking_installation'
      })

      if (preCheck.serverHealth.reachable) {
        const connectedStatus = emitStatus({
          ...preCheck,
          classification: 'running',
          phase: 'connected',
          providerAvailable: true,
          canManageRuntime: false,
          message: `Connected to running Ollama server (v${preCheck.serverHealth.version}).`
        })
        return {
          success: true,
          alreadyRunning: true,
          status: connectedStatus,
          attempts: 1,
          elapsedMs: Math.max(0, Math.round(performance.now() - startMs))
        }
      }

      if (!preCheck.installation.detected) {
        const unavailableStatus = emitStatus({
          ...preCheck,
          phase: 'ollama_unavailable'
        })
        return {
          success: false,
          alreadyRunning: false,
          status: unavailableStatus,
          attempts: 1,
          elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
          errorMessage: 'Ollama is not installed on this device.'
        }
      }

      if (!preCheck.installation.launchable || !preCheck.platformSupported) {
        const unmanageableStatus = emitStatus({
          ...preCheck,
          phase: 'startup_failed'
        })
        return {
          success: false,
          alreadyRunning: false,
          status: unmanageableStatus,
          attempts: 1,
          elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
          errorMessage: preCheck.installation.detail
        }
      }

      emitStatus({
        ...preCheck,
        phase: 'starting_ollama',
        message: 'Starting Ollama local AI runtime...'
      })

      const spawnOutcome = await this.platformProbe.launchInstallation(preCheck.installation)
      if (!spawnOutcome.spawned) {
        const failMsg = spawnOutcome.errorMessage ?? 'Failed to start Ollama application.'
        const failedStatus = emitStatus({
          ...preCheck,
          phase: 'startup_failed',
          message: failMsg,
          checkedAt: Date.now()
        })
        return {
          success: false,
          alreadyRunning: false,
          status: failedStatus,
          attempts: 1,
          elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
          errorMessage: failMsg
        }
      }

      // 2. Bounded health polling with backoff
      let attempts = 0
      let pollIndex = 0
      let lastHealth = preCheck.serverHealth

      while (!controller.signal.aborted) {
        attempts++
        emitStatus({
          ...preCheck,
          phase: 'waiting_for_local_server',
          message: 'Waiting for local Ollama server on http://127.0.0.1:11434...',
          serverHealth: lastHealth,
          checkedAt: Date.now()
        })

        lastHealth = await this.adapter.checkServerHealth(this.endpointUrl, controller.signal)
        if (lastHealth.reachable) {
          emitStatus({
            ...preCheck,
            phase: 'connecting',
            serverHealth: lastHealth,
            message: 'Connecting to Ollama API...',
            checkedAt: Date.now()
          })

          const finalStatus = emitStatus({
            ...preCheck,
            classification: 'running',
            phase: 'connected',
            canManageRuntime: false,
            providerAvailable: true,
            serverHealth: lastHealth,
            message: `Ollama server is running (v${lastHealth.version}).`,
            checkedAt: Date.now()
          })

          return {
            success: true,
            alreadyRunning: false,
            status: finalStatus,
            attempts,
            elapsedMs: Math.max(0, Math.round(performance.now() - startMs))
          }
        }

        if (lastHealth.state === 'incompatible' || lastHealth.state === 'invalid_response') {
          const incompatibleMsg =
            lastHealth.error?.message ??
            'Local server returned an incompatible Ollama API response.'
          const failedStatus = emitStatus({
            ...preCheck,
            classification: 'detection_error',
            phase: 'startup_failed',
            serverHealth: lastHealth,
            message: incompatibleMsg,
            checkedAt: Date.now()
          })
          return {
            success: false,
            alreadyRunning: false,
            status: failedStatus,
            attempts,
            elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
            errorMessage: incompatibleMsg
          }
        }

        const elapsed = performance.now() - startMs
        if (elapsed >= this.startupTimeoutMs) {
          break
        }

        const stepDelay =
          this.pollIntervalsMs[Math.min(pollIndex, this.pollIntervalsMs.length - 1)] ?? 1000
        pollIndex++
        const remainingMs = Math.max(0, this.startupTimeoutMs - elapsed)
        const delayMs = Math.min(stepDelay, remainingMs)
        if (delayMs <= 0) {
          break
        }

        const continued = await waitWithSignal(delayMs, controller.signal)
        if (!continued) {
          break
        }
      }

      const timeoutMsg = controller.signal.aborted
        ? 'Ollama startup polling was cancelled.'
        : 'Ollama started, but the local API server did not respond before the timeout.'
      const finalFailedStatus = emitStatus({
        ...preCheck,
        classification: 'installed_stopped',
        phase: 'startup_failed',
        serverHealth: lastHealth,
        message: timeoutMsg,
        checkedAt: Date.now()
      })

      return {
        success: false,
        alreadyRunning: false,
        status: finalFailedStatus,
        attempts: Math.max(1, attempts),
        elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
        errorMessage: timeoutMsg
      }
    } finally {
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    }
  }

  /**
   * Opens only the official hardcoded Ollama Windows download page in the OS browser.
   */
  public async openDownloadPage(): Promise<OllamaOpenDownloadResultDto> {
    try {
      await this.openExternalUrl(OLLAMA_WINDOWS_DOWNLOAD_URL)
      return {
        opened: true,
        url: OLLAMA_WINDOWS_DOWNLOAD_URL
      }
    } catch (err: unknown) {
      return {
        opened: false,
        url: OLLAMA_WINDOWS_DOWNLOAD_URL,
        errorMessage:
          err instanceof Error ? err.message : 'Unable to open official Ollama download page.'
      }
    }
  }

  /**
   * Connects to the local Ollama runtime (reusing Step 14.1 ProviderManagerService & OllamaAdapter)
   * and retrieves installed models without initiating any download.
   * Strictly distinguishes server unavailable, malformed response, discovery failure, empty list, and ready models.
   */
  public async connectAndDiscoverModels(
    signal?: AbortSignal
  ): Promise<OllamaModelDiscoveryResultDto> {
    const health = await this.adapter.checkServerHealth(this.endpointUrl, signal)
    if (!health.reachable) {
      return {
        status: 'server_unavailable',
        endpointUrl: this.endpointUrl,
        models: [],
        errorMessage:
          health.error?.message ?? 'Local Ollama server is unavailable on http://127.0.0.1:11434.'
      }
    }

    let discoveredDescriptors
    try {
      discoveredDescriptors = await this.adapter.discoverEndpointModelMetadata(
        this.endpointUrl,
        signal
      )
    } catch (err: unknown) {
      const isMalformed =
        err instanceof ProviderAdapterError &&
        err.error.code === 'SERVER_ERROR' &&
        (err.error.message.toLowerCase().includes('malformed') ||
          err.error.message.toLowerCase().includes('invalid json'))

      return {
        status: isMalformed ? 'malformed_response' : 'discovery_failed',
        endpointUrl: this.endpointUrl,
        serverVersion: health.version,
        models: [],
        errorMessage:
          err instanceof Error
            ? err.message
            : 'Failed to retrieve installed models from the local Ollama server.'
      }
    }

    let connectionId: string | undefined
    if (this.providerManager) {
      const existing = this.providerManager
        .listConnections()
        .find(
          (c) => c.providerId === 'ollama' && (c.endpointUrl === this.endpointUrl || !c.endpointUrl)
        )

      if (existing) {
        connectionId = existing.id
        await this.providerManager.getAvailableModels(existing.id)
      } else {
        const created = await this.providerManager.createConnection({
          providerId: 'ollama',
          label: 'Local AI (Ollama)',
          endpointUrl: this.endpointUrl
        })
        connectionId = created.id
      }
    }

    const modelDtos = discoveredDescriptors.map(toModelDescriptorDto)
    return {
      status: modelDtos.length > 0 ? 'ready' : 'empty',
      ...(connectionId ? { connectionId } : {}),
      endpointUrl: this.endpointUrl,
      serverVersion: health.version,
      models: modelDtos
    }
  }

  /**
   * Cancels any active Orbit startup polling timers cleanly.
   * Never stops or terminates the user's running Ollama application/server.
   */
  public dispose(): void {
    if (this.activeStartupController && !this.activeStartupController.signal.aborted) {
      this.activeStartupController.abort('Ollama runtime service disposed.')
    }
  }
}
