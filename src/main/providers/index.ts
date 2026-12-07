export * from './types'
export * from './model-catalog'
export * from './capability-validator'
export * from './provider-registry'

// Namespace exports for individual providers
export * as openai from './openai'
export * as anthropic from './anthropic'
export * as google from './google'
export * as groq from './groq'
export * as openrouter from './openrouter'
export * as perplexity from './perplexity'
export * as xai from './xai'
export * as ollama from './ollama'

// Direct provider adapters and configuration
export {
  OpenAIAdapter,
  OPENAI_OFFICIAL_BASE_URL,
  type OpenAIAdapterOptions,
  sanitizeOpenAIError
} from './openai'

export {
  AnthropicAdapter,
  ANTHROPIC_OFFICIAL_BASE_URL,
  ANTHROPIC_DEFAULT_VERSION,
  type AnthropicAdapterOptions,
  sanitizeAnthropicError
} from './anthropic'

export {
  GoogleAdapter,
  GOOGLE_OFFICIAL_BASE_URL,
  type GoogleAdapterOptions,
  sanitizeGoogleError
} from './google'

export {
  GroqAdapter,
  GROQ_OFFICIAL_BASE_URL,
  type GroqAdapterOptions,
  sanitizeGroqError
} from './groq'

export {
  PerplexityAdapter,
  PERPLEXITY_OFFICIAL_BASE_URL,
  type PerplexityAdapterOptions,
  sanitizePerplexityError
} from './perplexity'

export { XaiAdapter, XAI_OFFICIAL_BASE_URL, type XaiAdapterOptions, sanitizeXaiError } from './xai'

export {
  OllamaAdapter,
  OLLAMA_DEFAULT_BASE_URL,
  validateOllamaBaseUrl,
  type OllamaAdapterOptions,
  sanitizeOllamaError
} from './ollama'

export * from './provider-manager'
