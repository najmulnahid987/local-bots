import { z } from 'zod'
import type { ModelDescriptorDto } from './providers'
import type { OllamaRuntimeStatusDto } from './ollama-runtime'

export const HARDWARE_CONFIDENCE_LEVELS = ['high', 'medium', 'low', 'unknown'] as const
export type HardwareConfidence = (typeof HARDWARE_CONFIDENCE_LEVELS)[number]

export const GPU_VENDORS = ['nvidia', 'amd', 'intel', 'apple', 'virtual', 'unknown'] as const
export type GpuVendor = (typeof GPU_VENDORS)[number]

export const GPU_DEVICE_TYPES = ['discrete', 'integrated', 'virtual', 'unknown'] as const
export type GpuDeviceType = (typeof GPU_DEVICE_TYPES)[number]

export const GPU_ACCELERATION_STATUSES = [
  'verified_by_runtime',
  'supported_by_ollama_docs',
  'driver_detected',
  'detected',
  'unsupported',
  'unknown'
] as const
export type GpuAccelerationStatus = (typeof GPU_ACCELERATION_STATUSES)[number]

export const MODEL_STORAGE_PATH_STATUSES = [
  'configured_env',
  'default_location',
  'fallback_root',
  'unknown'
] as const
export type ModelStoragePathStatus = (typeof MODEL_STORAGE_PATH_STATUSES)[number]

export const RECOMMENDATION_CATEGORIES = ['lightweight', 'balanced', 'advanced'] as const
export type RecommendationCategory = (typeof RECOMMENDATION_CATEGORIES)[number]

export const RECOMMENDATION_SUITABILITIES = [
  'recommended',
  'suitable_slower',
  'possible_with_limitations',
  'not_recommended',
  'insufficient_information'
] as const
export type RecommendationSuitability = (typeof RECOMMENDATION_SUITABILITIES)[number]

export const EXECUTION_MODE_ESTIMATES = [
  'gpu_accelerated',
  'hybrid_offload',
  'cpu_fallback',
  'unknown'
] as const
export type ExecutionModeEstimate = (typeof EXECUTION_MODE_ESTIMATES)[number]

export interface HardwareCpuDto {
  readonly model?: string
  readonly manufacturer?: string
  readonly physicalCores?: number
  readonly logicalCores?: number
  readonly architecture: string
  readonly estimationNote?: string
}

export interface HardwareMemoryDto {
  readonly totalBytes?: number
  readonly availableBytes?: number
  readonly isUnifiedMemory?: boolean
  readonly confidence: HardwareConfidence
  readonly note?: string
}

export interface HardwareGpuDto {
  readonly name: string
  readonly vendor: GpuVendor
  readonly deviceType: GpuDeviceType
  readonly unifiedMemory?: boolean
  readonly dedicatedMemoryBytes?: number
  readonly sharedMemoryBytes?: number
  readonly driverVersion?: string
  readonly matchingDeviceId?: string
  readonly accelerationStatus: GpuAccelerationStatus
  readonly detectionConfidence: HardwareConfidence
  readonly notes?: string
}

export interface HardwareStorageDto {
  readonly modelStoragePathStatus: ModelStoragePathStatus
  readonly locationSummary: string
  readonly volumeLabel?: string
  readonly freeBytes?: number
  readonly totalBytes?: number
  readonly detectionConfidence: HardwareConfidence
  readonly limitationNote?: string
}

export interface HardwareCompatibilitySummaryDto {
  readonly osCompatible: boolean
  readonly osCompatibilityNote: string
  readonly accelerationSummary: string
  readonly highestAccelerationStatus: GpuAccelerationStatus
}

export interface HardwareProfileDto {
  readonly platform: string
  readonly architecture: string
  readonly is64Bit: boolean
  readonly osName: string
  readonly osVersion?: string
  readonly cpu: HardwareCpuDto
  readonly memory: HardwareMemoryDto
  readonly gpus: readonly HardwareGpuDto[]
  readonly storage: HardwareStorageDto
  readonly compatibility: HardwareCompatibilitySummaryDto
  readonly detectionWarnings: readonly string[]
  readonly detectedAt: number
}

export interface OllamaRunningModelDto {
  readonly name: string
  readonly model: string
  readonly sizeBytes?: number
  readonly sizeVramBytes?: number
  readonly contextLength?: number
  readonly digest?: string
  readonly expiresAt?: string
}

export interface ModelCatalogSourceDto {
  readonly provider: 'ollama_library'
  readonly url: string
  readonly verifiedAt: string
  readonly license: string
}

export interface LocalModelCatalogEntryDto {
  readonly id: string
  readonly displayName: string
  readonly family: string
  readonly category: RecommendationCategory
  readonly description: string
  readonly intendedUse: string
  readonly official: {
    readonly parameterSize: string
    readonly parameterBillions: number
    readonly quantizationLevel: string
    readonly estimatedDownloadBytes: number
    readonly maxContextTokens: number
    readonly capabilities: {
      readonly text: boolean
      readonly vision: boolean
      readonly tools: boolean
      readonly reasoning: boolean
      readonly structuredOutput?: boolean
    }
    readonly capabilityVerificationNote: string
  }
  readonly estimates: {
    readonly recommendedUsableContextTokens: number
    readonly kvCachePer4kTokensBytes: number
    readonly baseRuntimeRamBytes: number
    readonly minimumSystemRamBytes: number
    readonly recommendedSystemRamBytes: number
    readonly minimumVramBytes?: number
    readonly recommendedVramBytes?: number
    readonly minimumFreeStorageBytes: number
  }
  readonly source: ModelCatalogSourceDto
}

export interface RecommendedModelDto {
  readonly entry: LocalModelCatalogEntryDto
  readonly suitability: RecommendationSuitability
  readonly isTopPick: boolean
  readonly isAlreadyInstalled: boolean
  readonly isCurrentlyLoaded: boolean
  readonly score: number
  readonly confidence: HardwareConfidence
  readonly suggestedContextTokens: number
  readonly contextGuidance: string
  readonly estimatedRuntimeMemoryBytes: number
  readonly reason: string
  readonly warnings: readonly string[]
  readonly executionModeEstimate: ExecutionModeEstimate
}

export interface ExistingModelAssessmentDto {
  readonly model: ModelDescriptorDto
  readonly isCurrentlyLoaded: boolean
  readonly loadedSizeVramBytes?: number
  readonly loadedContextLength?: number
  readonly verifiedUsable: boolean | null
  readonly verificationNote: string
  readonly suitability: RecommendationSuitability
  readonly reason: string
  readonly warnings: readonly string[]
  readonly recommendedContextTokens: number
  readonly contextGuidance: string
}

export interface LocalModelRecommendationsResultDto {
  readonly hardware: HardwareProfileDto
  readonly runtimeStatus: OllamaRuntimeStatusDto
  readonly runningModels: readonly OllamaRunningModelDto[]
  readonly existingModels: readonly ExistingModelAssessmentDto[]
  readonly recommendations: readonly RecommendedModelDto[]
  readonly topRecommendationId?: string
  readonly summaryHeadline: string
  readonly overallConfidence: HardwareConfidence
  readonly knowledgeBaseContextNote: string
  readonly generatedAt: number
}

export const hardwareProfileRequestSchema = z
  .union([
    z.undefined(),
    z
      .object({
        forceRefresh: z.boolean().optional()
      })
      .strict()
  ])
  .optional()

export type HardwareProfileRequest = z.infer<typeof hardwareProfileRequestSchema>

export const modelRecommendationsRequestSchema = z
  .union([
    z.undefined(),
    z
      .object({
        forceRefreshHardware: z.boolean().optional()
      })
      .strict()
  ])
  .optional()

export type ModelRecommendationsRequest = z.infer<typeof modelRecommendationsRequestSchema>

export const OLLAMA_RECOMMENDATIONS_IPC_CHANNELS = {
  GET_HARDWARE_PROFILE: 'ollama:hardware:get-profile',
  GET_RECOMMENDATIONS: 'ollama:recommendations:get'
} as const

export type OllamaRecommendationsIpcChannel =
  (typeof OLLAMA_RECOMMENDATIONS_IPC_CHANNELS)[keyof typeof OLLAMA_RECOMMENDATIONS_IPC_CHANNELS]
