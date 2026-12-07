import { z } from 'zod'
import type { ModelDescriptorDto } from './providers'
import type {
  HardwareProfileDto,
  HardwareProfileRequest,
  LocalModelRecommendationsResultDto,
  ModelRecommendationsRequest
} from './ollama-recommendations'

export const OLLAMA_WINDOWS_DOWNLOAD_URL = 'https://ollama.com/download/windows' as const

export const OLLAMA_RUNTIME_CLASSIFICATIONS = [
  'running',
  'installed_stopped',
  'not_installed',
  'installed_but_unmanageable',
  'detection_error'
] as const
export type OllamaRuntimeClassification = (typeof OLLAMA_RUNTIME_CLASSIFICATIONS)[number]

export const OLLAMA_INSTALL_KINDS = ['windows_desktop_app', 'standalone_cli', 'unknown'] as const
export type OllamaInstallKind = (typeof OLLAMA_INSTALL_KINDS)[number]

export const OLLAMA_HEALTH_STATES = [
  'healthy',
  'refused',
  'timeout',
  'invalid_response',
  'incompatible',
  'unavailable'
] as const
export type OllamaHealthState = (typeof OLLAMA_HEALTH_STATES)[number]

export const OLLAMA_STARTUP_PHASES = [
  'idle',
  'checking_installation',
  'ollama_detected',
  'starting_ollama',
  'waiting_for_local_server',
  'connecting',
  'connected',
  'startup_failed',
  'ollama_unavailable'
] as const
export type OllamaStartupPhase = (typeof OLLAMA_STARTUP_PHASES)[number]

export interface OllamaServerHealthDto {
  readonly reachable: boolean
  readonly state: OllamaHealthState
  readonly endpointUrl: string
  readonly version?: string
  readonly latencyMs: number
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
  }
}

export interface OllamaInstallationDto {
  readonly detected: boolean
  readonly launchable: boolean
  readonly installKind: OllamaInstallKind
  readonly discoverySource: 'standard_dir' | 'path' | 'registry' | 'none'
  readonly executablePath?: string
  readonly installDir?: string
  readonly cliPath?: string
  readonly detail: string
}

export interface OllamaRuntimeStatusDto {
  readonly classification: OllamaRuntimeClassification
  readonly phase: OllamaStartupPhase
  readonly platform: string
  readonly platformSupported: boolean
  readonly canManageRuntime: boolean
  readonly providerAvailable: boolean
  readonly serverHealth: OllamaServerHealthDto
  readonly installation: OllamaInstallationDto
  readonly message: string
  readonly troubleshootingSteps: readonly string[]
  readonly checkedAt: number
}

export interface OllamaStartResultDto {
  readonly success: boolean
  readonly alreadyRunning: boolean
  readonly status: OllamaRuntimeStatusDto
  readonly attempts: number
  readonly elapsedMs: number
  readonly errorMessage?: string
}

export interface OllamaOpenDownloadResultDto {
  readonly opened: boolean
  readonly url: typeof OLLAMA_WINDOWS_DOWNLOAD_URL
  readonly errorMessage?: string
}

export type OllamaModelDiscoveryStatus =
  'ready' | 'empty' | 'server_unavailable' | 'discovery_failed' | 'malformed_response'

export interface OllamaModelDiscoveryResultDto {
  readonly status: OllamaModelDiscoveryStatus
  readonly connectionId?: string
  readonly endpointUrl: string
  readonly serverVersion?: string
  readonly models: readonly ModelDescriptorDto[]
  readonly errorMessage?: string
}

export interface OllamaEndpointConfigDto {
  readonly endpointUrl: string
  readonly defaultEndpointUrl: string
  readonly isDefault: boolean
}

export interface OllamaUpdateEndpointRequest {
  readonly endpointUrl: string
}

export interface OllamaUpdateEndpointResultDto {
  readonly success: boolean
  readonly endpointUrl: string
  readonly defaultEndpointUrl: string
  readonly isDefault: boolean
  readonly runtimeStatus: OllamaRuntimeStatusDto
}

export const OLLAMA_RUNTIME_IPC_CHANNELS = {
  DETECT_RUNTIME: 'ollama:runtime:detect',
  GET_STATUS: 'ollama:runtime:get-status',
  CHECK_HEALTH: 'ollama:runtime:check-health',
  START_RUNTIME: 'ollama:runtime:start',
  START_PROGRESS: 'ollama:runtime:start-progress',
  OPEN_DOWNLOAD_PAGE: 'ollama:runtime:open-download-page',
  CONNECT_AND_DISCOVER_MODELS: 'ollama:runtime:connect-and-discover',
  GET_ENDPOINT: 'ollama:runtime:get-endpoint',
  UPDATE_ENDPOINT: 'ollama:runtime:update-endpoint'
} as const

export type OllamaRuntimeIpcChannel =
  (typeof OLLAMA_RUNTIME_IPC_CHANNELS)[keyof typeof OLLAMA_RUNTIME_IPC_CHANNELS]

/**
 * Empty strict payload schemas: Renderer never supplies paths, commands, or URLs.
 */
export const ollamaRuntimeEmptyRequestSchema = z.undefined().or(z.object({}).strict().optional())

export const ollamaUpdateEndpointRequestSchema = z
  .object({
    endpointUrl: z.string().trim().min(1).max(256)
  })
  .strict()

export interface OllamaRuntimeApi {
  detectRuntime(): Promise<OllamaRuntimeStatusDto>
  getStatus(): Promise<OllamaRuntimeStatusDto>
  checkHealth(): Promise<OllamaServerHealthDto>
  startRuntime(): Promise<OllamaStartResultDto>
  onStartupProgress(listener: (status: OllamaRuntimeStatusDto) => void): () => void
  openDownloadPage(): Promise<OllamaOpenDownloadResultDto>
  connectAndDiscoverModels(): Promise<OllamaModelDiscoveryResultDto>
  getHardwareProfile(options?: HardwareProfileRequest): Promise<HardwareProfileDto>
  getRecommendations(
    options?: ModelRecommendationsRequest
  ): Promise<LocalModelRecommendationsResultDto>
  getEndpoint?(): Promise<OllamaEndpointConfigDto>
  updateEndpoint?(endpointUrl: string): Promise<OllamaUpdateEndpointResultDto>
}

export class OllamaRuntimeBridgeError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(message: string, code = 'OLLAMA_RUNTIME_ERROR', retryable = false) {
    super(message)
    this.name = 'OllamaRuntimeBridgeError'
    this.code = code
    this.retryable = retryable
  }
}
