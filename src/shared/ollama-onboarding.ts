import { z } from 'zod'
import type { ProviderId } from './providers'

export const ONBOARDING_STATUSES = [
  'not_started',
  'in_progress',
  'completed',
  'dismissed',
  'legacy_existing_user'
] as const
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number]

export const ONBOARDING_AI_PATHS = ['local', 'cloud'] as const
export type OnboardingAiPath = (typeof ONBOARDING_AI_PATHS)[number]

export const LOCAL_AI_ONBOARDING_STEPS = [
  'welcome',
  'checking_runtime',
  'ollama_not_installed',
  'ollama_installed_stopped',
  'starting_ollama',
  'connecting_ollama',
  'discovering_models',
  'existing_models_found',
  'no_models_found',
  'loading_hardware',
  'showing_recommendations',
  'model_selected',
  'download_confirmation',
  'downloading',
  'download_interrupted',
  'verifying_model',
  'testing_model',
  'model_verification_failed',
  'ready',
  'completed',
  'error',
  'cloud_providers'
] as const
export type LocalAiOnboardingStep = (typeof LOCAL_AI_ONBOARDING_STEPS)[number]

export interface PersistedOnboardingStateDto {
  readonly onboardingStatus: OnboardingStatus
  readonly isFreshInstallation: boolean
  readonly shouldShowOnboardingOnLaunch: boolean
  readonly selectedAIPath?: OnboardingAiPath
  readonly selectedLocalModelId?: string
  readonly selectedCloudProviderId?: ProviderId
  readonly selectedLocalEndpoint: string
  readonly lastSetupStep?: LocalAiOnboardingStep
  readonly setupCompletedAt?: number
  readonly setupDismissedAt?: number
  readonly updatedAt: number
}

export interface UpdateOnboardingStateInput {
  readonly selectedAIPath?: OnboardingAiPath
  readonly selectedLocalModelId?: string
  readonly selectedCloudProviderId?: ProviderId
  readonly lastSetupStep?: LocalAiOnboardingStep
}

export interface LocalModelTestResultDto {
  readonly success: boolean
  readonly modelId: string
  readonly endpointUrl: string
  readonly responseText?: string
  readonly latencyMs: number
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
  }
  readonly testedAt: number
}

const SAFE_MODEL_ID_REGEX = /^[a-zA-Z0-9._:/-]+$/

const onboardingModelIdSchema = z
  .string()
  .trim()
  .min(1, 'Model identifier is required.')
  .max(200)
  .refine((val) => SAFE_MODEL_ID_REGEX.test(val) && !val.includes('..') && !val.includes('\\'), {
    message: 'Invalid Ollama model identifier.'
  })

export const updateOnboardingStateRequestSchema = z
  .object({
    selectedAIPath: z.enum(ONBOARDING_AI_PATHS).optional(),
    selectedLocalModelId: onboardingModelIdSchema.optional(),
    selectedCloudProviderId: z
      .enum(['openai', 'anthropic', 'google', 'groq', 'xai', 'openrouter', 'perplexity'])
      .optional(),
    lastSetupStep: z.enum(LOCAL_AI_ONBOARDING_STEPS).optional()
  })
  .strict()

export const completeLocalOnboardingRequestSchema = z
  .object({
    modelId: onboardingModelIdSchema
  })
  .strict()

export const completeCloudOnboardingRequestSchema = z
  .union([
    z.undefined(),
    z
      .object({
        providerId: z
          .enum(['openai', 'anthropic', 'google', 'groq', 'xai', 'openrouter', 'perplexity'])
          .optional()
      })
      .strict()
  ])
  .optional()

export const testLocalModelRequestSchema = z
  .object({
    modelId: onboardingModelIdSchema
  })
  .strict()

export const onboardingEmptyRequestSchema = z
  .union([z.undefined(), z.object({}).strict().optional()])
  .optional()

export const OLLAMA_ONBOARDING_IPC_CHANNELS = {
  GET_STATE: 'ollama:onboarding:get-state',
  UPDATE_STATE: 'ollama:onboarding:update-state',
  COMPLETE_LOCAL: 'ollama:onboarding:complete-local',
  COMPLETE_CLOUD: 'ollama:onboarding:complete-cloud',
  DISMISS: 'ollama:onboarding:dismiss',
  REOPEN: 'ollama:onboarding:reopen',
  TEST_LOCAL_MODEL: 'ollama:onboarding:test-local-model'
} as const

export type OllamaOnboardingIpcChannel =
  (typeof OLLAMA_ONBOARDING_IPC_CHANNELS)[keyof typeof OLLAMA_ONBOARDING_IPC_CHANNELS]

export interface OllamaOnboardingApi {
  getState(): Promise<PersistedOnboardingStateDto>
  updateState(input: UpdateOnboardingStateInput): Promise<PersistedOnboardingStateDto>
  completeLocalSetup(modelId: string): Promise<PersistedOnboardingStateDto>
  completeCloudSetup(providerId?: ProviderId): Promise<PersistedOnboardingStateDto>
  dismissOnboarding(): Promise<PersistedOnboardingStateDto>
  reopenOnboarding(): Promise<PersistedOnboardingStateDto>
  testLocalModel(modelId: string): Promise<LocalModelTestResultDto>
}

export class OllamaOnboardingBridgeError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(message: string, code = 'OLLAMA_ONBOARDING_ERROR', retryable = false) {
    super(message)
    this.name = 'OllamaOnboardingBridgeError'
    this.code = code
    this.retryable = retryable
  }
}
