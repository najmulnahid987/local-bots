import {
  CURRENT_APPLICATION_CAPABILITIES,
  computeEffectiveCapabilities,
  type ContextWindowMetadata,
  type ModelAvailability,
  type ModelDescriptor,
  type ModelPricingDto,
  type ProviderNativeCapabilities
} from '../types'
import { ProviderAdapterError } from './errors'
import {
  XAI_DOCS_MODELS_URL,
  xaiLanguageModelEntrySchema,
  xaiLanguageModelsEnvelopeSchema,
  type XaiLanguageModelEntry
} from './types'

export interface CuratedXaiModelProfile {
  readonly id: string
  readonly displayName: string
  readonly description: string
  readonly availability: ModelAvailability
  readonly contextWindow: ContextWindowMetadata
  readonly inputModalities: readonly string[]
  readonly outputModalities: readonly string[]
  readonly providerCapabilities: ProviderNativeCapabilities
  readonly docUrl: string
}

/**
 * Authoritative documented xAI Grok language models supported via the Responses API (`/v1/responses`).
 * Unknown dynamically discovered models fall back cleanly to conservative capabilities.
 */
export const XAI_CURATED_MODEL_PROFILES: Readonly<Record<string, CuratedXaiModelProfile>> =
  Object.freeze({
    'grok-4': {
      id: 'grok-4',
      displayName: 'Grok 4',
      description:
        'Flagship xAI Grok 4 reasoning and coding model supporting tools, vision inputs, and structured outputs via the Responses API.',
      availability: 'stable',
      contextWindow: { inputTokens: 256_000, outputTokens: 64_000 },
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: true,
        structuredOutput: true,
        reasoning: true
      },
      docUrl: XAI_DOCS_MODELS_URL
    },
    'grok-4-1-fast-reasoning': {
      id: 'grok-4-1-fast-reasoning',
      displayName: 'Grok 4.1 Fast (Reasoning)',
      description:
        'High-speed Grok 4.1 reasoning model optimized for rapid multi-step synthesis, agent tool calling, and multimodal inputs.',
      availability: 'stable',
      contextWindow: { inputTokens: 256_000, outputTokens: 64_000 },
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: true,
        structuredOutput: true,
        reasoning: true
      },
      docUrl: XAI_DOCS_MODELS_URL
    },
    'grok-4-1-fast-non-reasoning': {
      id: 'grok-4-1-fast-non-reasoning',
      displayName: 'Grok 4.1 Fast (Non-Reasoning)',
      description:
        'Low-latency Grok 4.1 instant model engineered for responsive chat and fast tool invocation.',
      availability: 'stable',
      contextWindow: { inputTokens: 256_000, outputTokens: 64_000 },
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: true,
        structuredOutput: true,
        reasoning: false
      },
      docUrl: XAI_DOCS_MODELS_URL
    },
    'grok-code-fast-1': {
      id: 'grok-code-fast-1',
      displayName: 'Grok Code Fast 1',
      description:
        'Specialized coding and technical reasoning Grok model supporting function tool calls.',
      availability: 'stable',
      contextWindow: { inputTokens: 256_000, outputTokens: 32_768 },
      inputModalities: ['text'],
      outputModalities: ['text'],
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: false,
        structuredOutput: true,
        reasoning: true
      },
      docUrl: XAI_DOCS_MODELS_URL
    },
    'grok-3': {
      id: 'grok-3',
      displayName: 'Grok 3',
      description:
        'Balanced xAI Grok 3 text model suited for structured extraction, instruction following, and tool workflows.',
      availability: 'stable',
      contextWindow: { inputTokens: 131_072, outputTokens: 32_768 },
      inputModalities: ['text'],
      outputModalities: ['text'],
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: false,
        structuredOutput: true,
        reasoning: false
      },
      docUrl: XAI_DOCS_MODELS_URL
    },
    'grok-3-mini': {
      id: 'grok-3-mini',
      displayName: 'Grok 3 Mini',
      description:
        'Lightweight, cost-efficient Grok 3 reasoning model for fast evaluation and structured tasks.',
      availability: 'stable',
      contextWindow: { inputTokens: 131_072, outputTokens: 32_768 },
      inputModalities: ['text'],
      outputModalities: ['text'],
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: false,
        structuredOutput: true,
        reasoning: true
      },
      docUrl: XAI_DOCS_MODELS_URL
    }
  })

const CONSERVATIVE_UNKNOWN_XAI_CAPABILITIES: ProviderNativeCapabilities = {
  streaming: true,
  tools: false,
  imageInput: false,
  structuredOutput: false
}

const NON_TEXT_XAI_MODEL_PATTERNS: readonly RegExp[] = [
  /^grok-imagine-image/i,
  /^grok-imagine-video/i,
  /^grok-voice-/i,
  /\bimagine\b/i,
  /-transcribe/i,
  /-tts\b/i
]

export function isNonTextXaiModel(entry: {
  readonly id: string
  readonly output_modalities?: readonly string[]
}): boolean {
  if (
    Array.isArray(entry.output_modalities) &&
    entry.output_modalities.length > 0 &&
    !entry.output_modalities.includes('text')
  ) {
    return true
  }
  return NON_TEXT_XAI_MODEL_PATTERNS.some((pattern) => pattern.test(entry.id.trim()))
}

/**
 * Converts integer xAI USD ticks (1 USD = 10^10 ticks) into a normalized per-token decimal USD string
 * without floating-point precision loss.
 * Example: 30000 ticks -> '0.000003' ($3.00 / 1M tokens).
 */
export function convertXaiTicksToPerTokenUsd(rawTicks: unknown): string | undefined {
  if (rawTicks === undefined || rawTicks === null) {
    return undefined
  }
  const str =
    typeof rawTicks === 'number' ? Math.trunc(rawTicks).toString() : String(rawTicks).trim()
  if (!/^\d+$/.test(str)) {
    return undefined
  }
  if (/^0+$/.test(str)) {
    return '0'
  }

  const padded = str.padStart(11, '0')
  const splitIdx = padded.length - 10
  const intPart = padded.slice(0, splitIdx).replace(/^0+/, '') || '0'
  const fracPart = padded.slice(splitIdx).replace(/0+$/, '')

  return fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart
}

function extractXaiPricing(entry: XaiLanguageModelEntry): ModelPricingDto | undefined {
  const promptPerTokenUsd = convertXaiTicksToPerTokenUsd(entry.prompt_text_token_price)
  const completionPerTokenUsd = convertXaiTicksToPerTokenUsd(entry.completion_text_token_price)
  const imageUsd = convertXaiTicksToPerTokenUsd(entry.prompt_image_token_price)

  if (!promptPerTokenUsd && !completionPerTokenUsd && !imageUsd) {
    return undefined
  }

  const isFree =
    promptPerTokenUsd !== undefined &&
    completionPerTokenUsd !== undefined &&
    promptPerTokenUsd === '0' &&
    completionPerTokenUsd === '0'

  return {
    ...(promptPerTokenUsd !== undefined ? { promptPerTokenUsd } : {}),
    ...(completionPerTokenUsd !== undefined ? { completionPerTokenUsd } : {}),
    ...(imageUsd && imageUsd !== '0' ? { imageUsd } : {}),
    isFree
  }
}

function formatXaiDisplayName(modelId: string): string {
  return modelId
    .split(/[-_]+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      if (/^\d+(?:\.\d+)?$/.test(segment)) return segment
      return segment.charAt(0).toUpperCase() + segment.slice(1)
    })
    .join(' ')
}

function resolveXaiContextWindow(
  entry: XaiLanguageModelEntry,
  curated?: CuratedXaiModelProfile
): ContextWindowMetadata {
  const rawInput = entry.max_prompt_length ?? entry.context_length
  const inputTokens =
    typeof rawInput === 'number' && Number.isFinite(rawInput) && rawInput >= 1024
      ? Math.min(2_000_000, Math.floor(rawInput))
      : (curated?.contextWindow.inputTokens ?? 32_768)

  const rawOutput = entry.max_output_tokens
  const outputTokens =
    typeof rawOutput === 'number' && Number.isFinite(rawOutput) && rawOutput >= 256
      ? Math.min(inputTokens, Math.floor(rawOutput))
      : Math.min(curated?.contextWindow.outputTokens ?? 8_192, inputTokens)

  return { inputTokens, outputTokens }
}

/**
 * Converts a validated xAI `/v1/language-models` entry into a ModelDescriptor.
 * Unknown models keep conservative defaults (`tools: false`, `structuredOutput: false`)
 * rather than copying capabilities from other Grok models.
 */
export function buildXaiModelDescriptorFromApi(rawEntry: unknown): ModelDescriptor | null {
  const parsed = xaiLanguageModelEntrySchema.safeParse(rawEntry)
  if (!parsed.success) {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: 'Malformed xAI model metadata entry encountered.',
      retryable: false
    })
  }

  const entry = parsed.data
  if (isNonTextXaiModel(entry)) {
    return null
  }

  const curated = XAI_CURATED_MODEL_PROFILES[entry.id]
  const inputModalities = Array.isArray(entry.input_modalities)
    ? entry.input_modalities.filter((m): m is string => typeof m === 'string')
    : curated?.inputModalities
  const outputModalities = Array.isArray(entry.output_modalities)
    ? entry.output_modalities.filter((m): m is string => typeof m === 'string')
    : curated?.outputModalities

  let providerCapabilities: ProviderNativeCapabilities
  if (curated) {
    providerCapabilities = {
      ...curated.providerCapabilities,
      ...(Array.isArray(inputModalities) ? { imageInput: inputModalities.includes('image') } : {})
    }
  } else {
    const hasReasoningEffort =
      Array.isArray(entry.capabilities?.reasoning_effort) &&
      entry.capabilities.reasoning_effort.length > 0
    providerCapabilities = {
      ...CONSERVATIVE_UNKNOWN_XAI_CAPABILITIES,
      imageInput: Array.isArray(inputModalities) ? inputModalities.includes('image') : false,
      ...(hasReasoningEffort ? { reasoning: true } : {})
    }
  }

  const applicationCapabilities = CURRENT_APPLICATION_CAPABILITIES
  const capabilities = computeEffectiveCapabilities(providerCapabilities, applicationCapabilities)
  const pricing = extractXaiPricing(entry)

  const aliasNote =
    Array.isArray(entry.aliases) && entry.aliases.length > 0
      ? ` Aliases: ${entry.aliases.slice(0, 3).join(', ')}.`
      : ''

  return {
    id: entry.id,
    providerId: 'xai',
    displayName: curated?.displayName ?? formatXaiDisplayName(entry.id),
    description:
      curated?.description ??
      `Dynamically discovered xAI language model${entry.owned_by ? ` (${entry.owned_by})` : ''}.${aliasNote}`,
    availability: entry.id.includes('beta') ? 'preview' : (curated?.availability ?? 'stable'),
    contextWindow: resolveXaiContextWindow(entry, curated),
    ...(inputModalities ? { inputModalities } : {}),
    ...(outputModalities ? { outputModalities } : {}),
    ...(pricing ? { pricing } : {}),
    metadataSource: 'user_models',
    providerCapabilities,
    applicationCapabilities,
    capabilities,
    docUrl: XAI_DOCS_MODELS_URL
  }
}

/**
 * Validates and parses xAI `GET /v1/language-models` (or `/v1/models`) JSON envelopes safely.
 * Preserves aliases on entries so explicit connection tests can match either `id` or documented aliases.
 */
export function parseXaiLanguageModelsResponse(rawPayload: unknown): {
  readonly descriptors: ModelDescriptor[]
  readonly aliasToIdMap: ReadonlyMap<string, string>
} {
  const envelope = xaiLanguageModelsEnvelopeSchema.safeParse(rawPayload)
  if (!envelope.success) {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: 'Malformed xAI language-models response payload.',
      retryable: false
    })
  }

  const rawItems: readonly unknown[] =
    'models' in envelope.data && Array.isArray(envelope.data.models)
      ? envelope.data.models
      : 'data' in envelope.data && Array.isArray(envelope.data.data)
        ? envelope.data.data
        : []
  const seen = new Set<string>()
  const descriptors: ModelDescriptor[] = []
  const aliasToIdMap = new Map<string, string>()
  let invalidCount = 0

  for (const item of rawItems) {
    try {
      const descriptor = buildXaiModelDescriptorFromApi(item)
      if (!descriptor) continue
      if (!seen.has(descriptor.id)) {
        seen.add(descriptor.id)
        descriptors.push(descriptor)
      }
      const parsedEntry = xaiLanguageModelEntrySchema.safeParse(item)
      if (parsedEntry.success && Array.isArray(parsedEntry.data.aliases)) {
        for (const alias of parsedEntry.data.aliases) {
          const cleanAlias = alias.trim()
          if (cleanAlias) {
            aliasToIdMap.set(cleanAlias, descriptor.id)
          }
        }
      }
    } catch {
      invalidCount++
    }
  }

  if (rawItems.length > 0 && descriptors.length === 0 && invalidCount > 0) {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: 'All xAI model entries failed schema validation.',
      retryable: false
    })
  }

  return { descriptors, aliasToIdMap }
}

/**
 * Returns frozen initial catalog models for xAI before user-scoped discovery refreshes them.
 */
export function getXaiCuratedCatalogModels(): ReadonlyArray<ModelDescriptor> {
  const applicationCapabilities = CURRENT_APPLICATION_CAPABILITIES
  return Object.values(XAI_CURATED_MODEL_PROFILES).map((profile) =>
    Object.freeze({
      id: profile.id,
      providerId: 'xai' as const,
      displayName: profile.displayName,
      description: profile.description,
      availability: profile.availability,
      contextWindow: Object.freeze({ ...profile.contextWindow }),
      inputModalities: Object.freeze([...profile.inputModalities]),
      outputModalities: Object.freeze([...profile.outputModalities]),
      metadataSource: 'catalog' as const,
      providerCapabilities: Object.freeze({ ...profile.providerCapabilities }),
      applicationCapabilities,
      capabilities: Object.freeze(
        computeEffectiveCapabilities(profile.providerCapabilities, applicationCapabilities)
      ),
      docUrl: profile.docUrl
    })
  )
}
