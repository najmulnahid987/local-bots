import { z } from 'zod'
import type { ModelDescriptorDto } from './providers'
import type { HardwareConfidence, LocalModelCatalogEntryDto } from './ollama-recommendations'

export const OLLAMA_PULL_PHASES = [
  'idle',
  'preparing',
  'pulling_manifest',
  'downloading',
  'verifying',
  'writing_manifest',
  'cleaning',
  'completed',
  'failed',
  'interrupted',
  'verification_failed'
] as const
export type OllamaPullPhase = (typeof OLLAMA_PULL_PHASES)[number]

export const OLLAMA_PULL_ERROR_KINDS = [
  'server_unavailable',
  'model_not_found',
  'network_error',
  'timeout',
  'http_error',
  'malformed_stream',
  'verification_failed',
  'invalid_request',
  'unknown'
] as const
export type OllamaPullErrorKind = (typeof OLLAMA_PULL_ERROR_KINDS)[number]

export interface OllamaPullLayerProgressDto {
  readonly digest: string
  readonly totalBytes?: number
  readonly completedBytes: number
  readonly completed: boolean
  readonly status: string
}

export interface OllamaPullProgressDto {
  readonly operationId: string
  readonly modelId: string
  readonly status: string
  readonly phase: OllamaPullPhase
  readonly sequence: number
  readonly downloadedBytes?: number
  readonly totalBytes?: number
  readonly progressPercent?: number
  readonly isIndeterminate: boolean
  readonly currentDigest?: string
  readonly completedLayers: number
  readonly knownLayers: number
  readonly layers?: readonly OllamaPullLayerProgressDto[]
  readonly startedAt: number
  readonly updatedAt: number
  readonly monitoringStopped?: boolean
  readonly resumableHint?: string
  readonly verifiedModel?: ModelDescriptorDto
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
    readonly kind: OllamaPullErrorKind
  }
}

export interface OllamaBotReferenceDto {
  readonly botId: string
  readonly botName: string
  readonly knowledgeBaseId: string
  readonly knowledgeBaseName?: string
  readonly status: 'active' | 'archived'
}

export interface OllamaInstalledModelEntryDto {
  readonly model: ModelDescriptorDto
  readonly friendlyName?: string
  readonly isCatalogModel: boolean
  readonly isCurrentlyLoaded: boolean
  readonly loadedSizeVramBytes?: number
  readonly loadedContextLength?: number
  readonly verifiedMetadata: boolean
  readonly referencingBots: readonly OllamaBotReferenceDto[]
}

export type OllamaInstalledListStatus =
  | 'ready'
  | 'empty'
  | 'server_unavailable'
  | 'discovery_failed'
  | 'malformed_response'

export interface OllamaInstalledModelsListResultDto {
  readonly status: OllamaInstalledListStatus
  readonly endpointUrl: string
  readonly serverVersion?: string
  readonly models: readonly OllamaInstalledModelEntryDto[]
  readonly activePull?: OllamaPullProgressDto
  readonly errorMessage?: string
  readonly checkedAt: number
}

export interface OllamaPullPreflightDto {
  readonly modelId: string
  readonly catalogEntry?: LocalModelCatalogEntryDto
  readonly alreadyInstalled: boolean
  readonly alreadyInstalledModel?: ModelDescriptorDto
  readonly serverConnected: boolean
  readonly serverVersion?: string
  readonly estimatedDownloadBytes?: number
  readonly availableStorageBytes?: number
  readonly storageLocationSummary?: string
  readonly storageSufficient: boolean | null
  readonly storageConfidence: HardwareConfidence
  readonly requiresExplicitApproval: boolean
  readonly internetRequiredReminder: string
  readonly warnings: readonly string[]
  readonly blockers: readonly string[]
}

export interface OllamaPullStartResultDto {
  readonly started: boolean
  readonly coalesced: boolean
  readonly alreadyInstalled: boolean
  readonly progress: OllamaPullProgressDto
}

export interface OllamaStopMonitoringResultDto {
  readonly stopped: boolean
  readonly operationId?: string
  readonly progress?: OllamaPullProgressDto
  readonly serverMayContinueInBackground: true
  readonly message: string
}

export interface OllamaModelDetailsResultDto {
  readonly found: boolean
  readonly model?: OllamaInstalledModelEntryDto
  readonly parameters?: string
  readonly template?: string
  readonly errorMessage?: string
}

export interface OllamaDeletePreflightDto {
  readonly modelId: string
  readonly installed: boolean
  readonly installedModel?: ModelDescriptorDto
  readonly isCurrentlyLoaded: boolean
  readonly loadedSizeVramBytes?: number
  readonly loadedContextLength?: number
  readonly referencingBots: readonly OllamaBotReferenceDto[]
  readonly activeExecutionDetected: boolean
  readonly warnings: readonly string[]
}

export interface OllamaDeleteResultDto {
  readonly deleted: boolean
  readonly modelId: string
  readonly verifiedRemoved: boolean
  readonly remainingModels: readonly OllamaInstalledModelEntryDto[]
  readonly affectedBots: readonly OllamaBotReferenceDto[]
  readonly message: string
  readonly errorMessage?: string
}

const SAFE_MODEL_ID_REGEX = /^[a-zA-Z0-9._:/-]+$/

const ipcModelIdSchema = z
  .string()
  .trim()
  .min(1, 'Model identifier is required.')
  .max(200)
  .refine((val) => SAFE_MODEL_ID_REGEX.test(val) && !val.includes('..') && !val.includes('\\'), {
    message: 'Invalid Ollama model identifier.'
  })

export const ollamaPullPreflightRequestSchema = z
  .object({
    modelId: ipcModelIdSchema
  })
  .strict()

export const ollamaPullStartRequestSchema = z
  .object({
    modelId: ipcModelIdSchema,
    approved: z.literal(true)
  })
  .strict()

export const ollamaStopMonitoringRequestSchema = z
  .union([
    z.undefined(),
    z
      .object({
        operationId: z.string().trim().min(1).max(120).optional()
      })
      .strict()
  ])
  .optional()

export const ollamaModelIdRequestSchema = z
  .object({
    modelId: ipcModelIdSchema
  })
  .strict()

export const ollamaDeleteConfirmRequestSchema = z
  .object({
    modelId: ipcModelIdSchema,
    confirmed: z.literal(true)
  })
  .strict()

export const ollamaModelManagementEmptyRequestSchema = z
  .union([z.undefined(), z.object({}).strict().optional()])
  .optional()

export const OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS = {
  GET_PULL_PREFLIGHT: 'ollama:models:pull-preflight',
  PULL_MODEL: 'ollama:models:pull',
  RETRY_PULL: 'ollama:models:retry-pull',
  STOP_PULL_MONITORING: 'ollama:models:stop-pull-monitoring',
  GET_PULL_STATUS: 'ollama:models:get-pull-status',
  PULL_PROGRESS_EVENT: 'ollama:models:pull-progress',
  LIST_INSTALLED_MODELS: 'ollama:models:list-installed',
  REFRESH_INSTALLED_MODELS: 'ollama:models:refresh-installed',
  GET_MODEL_DETAILS: 'ollama:models:get-details',
  GET_DELETE_PREFLIGHT: 'ollama:models:delete-preflight',
  DELETE_MODEL: 'ollama:models:delete'
} as const

export type OllamaModelManagementIpcChannel =
  (typeof OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS)[keyof typeof OLLAMA_MODEL_MANAGEMENT_IPC_CHANNELS]

export interface OllamaModelManagementApi {
  getPullPreflight(modelId: string): Promise<OllamaPullPreflightDto>
  pullModel(modelId: string, approved: true): Promise<OllamaPullStartResultDto>
  retryPull(modelId: string, approved: true): Promise<OllamaPullStartResultDto>
  stopPullMonitoring(operationId?: string): Promise<OllamaStopMonitoringResultDto>
  getPullStatus(): Promise<OllamaPullProgressDto | null>
  onPullProgress(listener: (progress: OllamaPullProgressDto) => void): () => void
  listInstalledModels(): Promise<OllamaInstalledModelsListResultDto>
  refreshInstalledModels(): Promise<OllamaInstalledModelsListResultDto>
  getModelDetails(modelId: string): Promise<OllamaModelDetailsResultDto>
  getDeletePreflight(modelId: string): Promise<OllamaDeletePreflightDto>
  deleteModel(modelId: string, confirmed: true): Promise<OllamaDeleteResultDto>
}

export class OllamaModelManagementBridgeError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(message: string, code = 'OLLAMA_MODEL_MANAGEMENT_ERROR', retryable = false) {
    super(message)
    this.name = 'OllamaModelManagementBridgeError'
    this.code = code
    this.retryable = retryable
  }
}
