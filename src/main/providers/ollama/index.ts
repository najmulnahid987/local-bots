export {
  OLLAMA_DEFAULT_HOST,
  OLLAMA_DEFAULT_PORT,
  OLLAMA_DEFAULT_BASE_URL,
  validateOllamaBaseUrl,
  buildValidatedOllamaApiUrl,
  assertNoOllamaRedirect
} from './endpoint-security'
export {
  OLLAMA_DOCS_API_URL,
  DEFAULT_OLLAMA_CONNECTION_TEST_TIMEOUT_MS,
  DEFAULT_OLLAMA_DISCOVERY_TIMEOUT_MS,
  DEFAULT_OLLAMA_SHOW_TIMEOUT_MS,
  DEFAULT_OLLAMA_GENERATION_TIMEOUT_MS,
  DEFAULT_OLLAMA_PULL_TIMEOUT_MS,
  ollamaModelIdSchema,
  ollamaPullStreamEventSchema,
  type OllamaAdapterOptions,
  type OllamaTagEntry,
  type OllamaShowResponse,
  type OllamaVersionResponse,
  type OllamaChatResponse,
  type OllamaPullStreamEvent
} from './types'
export { sanitizeOllamaError, redactOllamaErrorText, ProviderAdapterError } from './errors'
export {
  parseOllamaVersionResponse,
  parseOllamaTagsResponse,
  parseOllamaShowResponse,
  resolveOllamaNativeCapabilities,
  isOllamaChatCapable,
  buildOllamaModelDescriptor
} from './model-metadata'
export { OllamaAdapter } from './ollama-adapter'
export {
  DefaultOllamaPlatformProbe,
  type OllamaPlatformProbe,
  type FileStatResult,
  type SpawnOutcome,
  type UninstallRegistryEntry,
  type WindowsPlatformProbeDeps,
  type RawCpuProbeResult,
  type RawGpuProbeEntry,
  type RawGpuProbeResult,
  type RawStorageProbeResult,
  type RawHardwareProbeSnapshot
} from './platform-runtime'
export { OllamaRuntimeService, type OllamaRuntimeServiceOptions } from './ollama-runtime-service'
export {
  HardwareDetectionService,
  parseNvidiaDriverNumericVersion,
  type HardwareDetectionServiceOptions,
  type DetectHardwareOptions
} from './hardware-detection-service'
export {
  LocalModelCatalog,
  DEFAULT_CURATED_OLLAMA_MODELS,
  LOCAL_MODEL_CATALOG_VERIFIED_AT,
  localModelCatalogEntrySchema
} from './local-model-catalog'
export {
  ModelRecommendationService,
  KNOWLEDGE_BASE_CONTEXT_NOTE,
  type ModelRecommendationServiceOptions,
  type EvaluateRecommendationsInput,
  type ExistingModelVerificationStatus
} from './model-recommendation-service'
export { OllamaPullProgressTracker, type PullErrorInput } from './ollama-pull-tracker'
export {
  OllamaModelManagerService,
  type OllamaModelManagerServiceOptions
} from './ollama-model-manager-service'
export {
  OnboardingService,
  ONBOARDING_SETTING_KEYS,
  type OnboardingServiceOptions
} from './onboarding-service'
