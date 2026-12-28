/**
 * Shared provider types, DTOs, and interface contracts.
 * Strictly independent of Electron, Node.js, and Main-process persistence models.
 * Safe for import in Preload and Renderer codebases.
 */

export const SUPPORTED_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'groq',
  'xai',
  'openrouter',
  'perplexity',
  'ollama'
] as const
export type ProviderId = (typeof SUPPORTED_PROVIDERS)[number]

export const ENABLED_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'groq',
  'xai',
  'openrouter',
  'perplexity',
  'ollama'
] as const
export type EnabledProviderId = (typeof ENABLED_PROVIDERS)[number]

export const PROVIDER_AUTH_MODES = ['api_key', 'none'] as const
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number]

/** @deprecated Prefer ENABLED_PROVIDERS for active runtime providers. */
export const FIRST_WAVE_PROVIDERS = ENABLED_PROVIDERS
export type FirstWaveProviderId = EnabledProviderId

export const OPENROUTER_ROUTING_SORTS = ['default', 'price', 'latency', 'throughput'] as const
export type OpenRouterRoutingSort = (typeof OPENROUTER_ROUTING_SORTS)[number]

export interface OpenRouterRoutingPreferences {
  readonly sort?: OpenRouterRoutingSort
  readonly allowFallbacks?: boolean
  readonly zdr?: boolean
}

export interface ModelPricingDto {
  readonly promptPerTokenUsd?: string
  readonly completionPerTokenUsd?: string
  readonly requestUsd?: string
  readonly imageUsd?: string
  readonly isFree?: boolean
}

export const PROVIDER_CONNECTION_STATUSES = ['active', 'revoked', 'error'] as const
export type ProviderConnectionStatus = (typeof PROVIDER_CONNECTION_STATUSES)[number]

export type CredentialStorageState =
  | 'available'
  | 'initializing'
  | 'unavailable'
  | 'basic_text_rejected'
  | 'linux_keyring_unavailable'
  | 'linux_keyring_locked'
  | 'unknown_backend'

export type CredentialBackendId =
  | 'dpapi'
  | 'keychain'
  | 'gnome_libsecret'
  | 'kwallet'
  | 'kwallet5'
  | 'kwallet6'
  | 'basic_text'
  | 'unknown'

/**
 * Cross-platform status and recovery guidance for OS-backed BYOK credential encryption.
 * Local Ollama remains usable regardless of keyring state.
 */
export interface CredentialStorageStatusDto {
  readonly available: boolean
  readonly state: CredentialStorageState
  readonly platform: string
  readonly backend: CredentialBackendId
  readonly isWeakFallbackRejected: boolean
  readonly localOllamaAvailable: true
  readonly summary: string
  readonly guidance?: string
}

/**
 * Model capabilities supported natively by the provider's underlying model.
 */
export interface ProviderNativeCapabilities {
  readonly streaming: boolean
  readonly tools: boolean
  readonly imageInput: boolean
  readonly structuredOutput: boolean
  readonly reasoning?: boolean
}

/**
 * Capabilities supported by the local application implementation in the current development phase.
 */
export interface ApplicationCapabilities {
  readonly streaming: boolean
  readonly tools: boolean
  readonly imageInput: boolean
  readonly structuredOutput: boolean
}

/**
 * Authoritative capability baseline supported by the current Phase 3 application runtime.
 * Text generation and streaming are operational; tool calling, image input, and structured output
 * schemas are deferred to later phases.
 */
export const CURRENT_APPLICATION_CAPABILITIES: Readonly<ApplicationCapabilities> = Object.freeze({
  streaming: true,
  tools: false,
  imageInput: false,
  structuredOutput: false
})

/**
 * Computes effective capabilities by intersecting provider native capabilities
 * with actual application runtime capabilities.
 */
export function computeEffectiveCapabilities(
  providerNative: ProviderNativeCapabilities,
  applicationSupported: ApplicationCapabilities = CURRENT_APPLICATION_CAPABILITIES
): ModelCapabilityDto {
  return {
    streaming: Boolean(providerNative.streaming && applicationSupported.streaming),
    tools: Boolean(providerNative.tools && applicationSupported.tools),
    imageInput: Boolean(providerNative.imageInput && applicationSupported.imageInput),
    structuredOutput: Boolean(
      providerNative.structuredOutput && applicationSupported.structuredOutput
    )
  }
}

/**
 * Public, safe representation of model capabilities for UI and client inspection.
 * Represents the effective capabilities currently executable by the application.
 */
export interface ModelCapabilityDto {
  readonly streaming: boolean
  readonly tools: boolean
  readonly imageInput: boolean
  readonly structuredOutput: boolean
}

/**
 * Public descriptor for a supported model.
 */
export interface ModelDescriptorDto {
  readonly id: string
  readonly providerId: ProviderId
  readonly displayName: string
  readonly description: string
  readonly availability: string
  readonly canonicalSlug?: string
  readonly contextWindow?: {
    readonly inputTokens: number
    readonly outputTokens: number
  }
  readonly inputModalities?: readonly string[]
  readonly outputModalities?: readonly string[]
  readonly supportedParameters?: readonly string[]
  readonly pricing?: ModelPricingDto
  readonly metadataSource?: 'catalog' | 'user_models' | 'public_catalog' | 'local_server'
  readonly sizeBytes?: number
  readonly digest?: string
  readonly modifiedAt?: string
  readonly family?: string
  readonly families?: readonly string[]
  readonly parameterSize?: string
  readonly quantizationLevel?: string
  readonly format?: string
  readonly capabilitiesList?: readonly string[]
  readonly providerCapabilities?: ProviderNativeCapabilities
  readonly applicationCapabilities?: ApplicationCapabilities
  readonly capabilities: ModelCapabilityDto
  readonly docUrl: string
}

/**
 * Public descriptor for a supported AI provider.
 */
export interface ProviderDescriptorDto {
  readonly id: ProviderId
  readonly displayName: string
  readonly description: string
  readonly docUrl: string
  readonly isSupported: boolean
  readonly defaultModelId: string
  readonly authMode?: ProviderAuthMode
}

/**
 * Catalog of available providers and authorized models.
 */
export interface ProviderCatalogDto {
  readonly providers: readonly ProviderDescriptorDto[]
  readonly models: readonly ModelDescriptorDto[]
}

/**
 * Safe connection summary returned to Renderer.
 * Guarantees zero leakage of plaintext keys, ciphertexts, or credential_ref pointers.
 */
export interface ProviderConnectionSummary {
  readonly id: string
  readonly providerId: ProviderId
  readonly label: string
  readonly status: ProviderConnectionStatus
  readonly authMode?: ProviderAuthMode
  readonly endpointUrl?: string
  readonly hasCredential: boolean
  readonly createdAt: number
  readonly updatedAt: number
  readonly availableModels?: readonly string[]
}

/**
 * Sanitized, safe error representation across IPC and streaming.
 */
export interface ProviderErrorDto {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
}

export type ConnectionTestState =
  | 'reachable_with_models'
  | 'reachable_no_models'
  | 'model_verified'
  | 'model_unavailable'
  | 'unavailable'
  | 'refused'
  | 'timeout'
  | 'invalid_response'
  | 'unexpected_status'
  | 'incompatible'

/**
 * Result of testing a draft or saved connection.
 */
export interface ConnectionTestResult {
  readonly ok: boolean
  readonly success: boolean
  readonly latencyMs: number
  readonly testedModelId: string
  readonly serverVersion?: string
  readonly connectionState?: ConnectionTestState
  readonly error?: ProviderErrorDto
  readonly availableModels?: readonly string[]
}

/**
 * Result of removing a provider connection.
 */
export interface RemoveConnectionResult {
  readonly success: boolean
  readonly connectionId: string
  readonly credentialCleaned: boolean
}

/**
 * Token usage metadata.
 */
export interface ProviderTokenUsage {
  readonly promptTokens: number
  readonly completionTokens: number
  readonly totalTokens: number
}

/**
 * Single text generation response.
 */
export interface GenerateTextResult {
  readonly text: string
  readonly finishReason: string
  readonly usage: ProviderTokenUsage
}

/**
 * Stream event delivered through the dedicated stream channel.
 */
export type ProviderStreamEvent =
  | { readonly type: 'text-delta'; readonly textDelta: string }
  | { readonly type: 'finish'; readonly finishReason: string; readonly usage: ProviderTokenUsage }
  | { readonly type: 'error'; readonly error: ProviderErrorDto }

/**
 * Handle returned to Renderer for managing an active stream session.
 */
export interface ProviderStreamHandle {
  cancel(): void
}

/**
 * Normalized chat message for text generation.
 */
export interface ChatMessageDto {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

/**
 * Tool parameter definition DTO.
 */
export interface ToolDefinitionDto {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
}

/**
 * Generation options for single text or streaming inference.
 */
export interface GenerateTextOptionsDto {
  readonly messages: readonly ChatMessageDto[]
  readonly systemPrompt?: string
  readonly temperature?: number
  readonly maxTokens?: number
  readonly maxOutputTokens?: number
  readonly tools?: unknown
  readonly jsonSchema?: unknown
  readonly abortSignal?: AbortSignal
}

// ==========================================
// IPC Input Payloads
// ==========================================

export type CloudProviderId = Exclude<ProviderId, 'ollama'>

export interface CloudTestDraftConnectionInput {
  readonly providerId: CloudProviderId
  readonly apiKey: string
  readonly modelId?: string
}

export interface OllamaTestDraftConnectionInput {
  readonly providerId: 'ollama'
  readonly apiKey?: undefined
  readonly endpointUrl?: string
  readonly modelId?: string
}

export type TestDraftConnectionInput =
  | CloudTestDraftConnectionInput
  | OllamaTestDraftConnectionInput

export interface CloudCreateProviderConnectionInput {
  readonly providerId: CloudProviderId
  readonly label: string
  readonly apiKey: string
  readonly modelId?: string
}

export interface OllamaCreateProviderConnectionInput {
  readonly providerId: 'ollama'
  readonly label: string
  readonly apiKey?: undefined
  readonly endpointUrl?: string
  readonly modelId?: string
}

export type CreateProviderConnectionInput =
  | CloudCreateProviderConnectionInput
  | OllamaCreateProviderConnectionInput

export interface TestProviderConnectionInput {
  readonly connectionId: string
  readonly modelId?: string
}

export interface UpdateConnectionLabelInput {
  readonly connectionId: string
  readonly label: string
}

export interface ReplaceCredentialInput {
  readonly connectionId: string
  readonly apiKey: string
  readonly modelId?: string
}

export interface RemoveProviderConnectionInput {
  readonly connectionId: string
}

export interface GenerateTextInput {
  readonly connectionId: string
  readonly modelId: string
  readonly options: GenerateTextOptionsDto
}

export interface StreamTextInput {
  readonly connectionId: string
  readonly modelId: string
  readonly options: GenerateTextOptionsDto
}

/**
 * Internal IPC payload for initiating a stream session with a request UUID.
 */
export interface StreamStartIpcPayload extends StreamTextInput {
  readonly streamId: string
}

// ==========================================
// Typed Bridge Interface (window.api.providers)
// ==========================================

export interface ProviderApi {
  getCatalog(): Promise<ProviderCatalogDto>
  getCredentialStorageStatus?(): Promise<CredentialStorageStatusDto>
  listConnections(): Promise<readonly ProviderConnectionSummary[]>
  getAvailableModels(input: { connectionId: string }): Promise<readonly ModelDescriptorDto[]>
  testDraftConnection(input: TestDraftConnectionInput): Promise<ConnectionTestResult>
  createConnection(input: CreateProviderConnectionInput): Promise<ProviderConnectionSummary>
  testConnection(input: TestProviderConnectionInput): Promise<ConnectionTestResult>
  updateConnectionLabel(input: UpdateConnectionLabelInput): Promise<ProviderConnectionSummary>
  replaceCredential(input: ReplaceCredentialInput): Promise<ProviderConnectionSummary>
  removeConnection(input: RemoveProviderConnectionInput): Promise<RemoveConnectionResult>
  generateText(input: GenerateTextInput): Promise<GenerateTextResult>
  streamText(
    input: StreamTextInput,
    onEvent: (event: ProviderStreamEvent) => void
  ): Promise<ProviderStreamHandle>
}

/**
 * Normalized error class instantiated in Renderer/Preload when bridge calls reject.
 */
export class ProviderBridgeError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(message: string, code = 'PROVIDER_ERROR', retryable = false) {
    super(message)
    this.name = 'ProviderBridgeError'
    this.code = code
    this.retryable = retryable
  }
}
