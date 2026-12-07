import {
  CURRENT_APPLICATION_CAPABILITIES,
  computeEffectiveCapabilities,
  type ContextWindowMetadata,
  type ModelDescriptor,
  type ProviderNativeCapabilities
} from '../types'
import {
  OLLAMA_DOCS_API_URL,
  ollamaShowResponseSchema,
  ollamaTagEntrySchema,
  ollamaTagsResponseSchema,
  ollamaVersionResponseSchema,
  type OllamaShowResponse,
  type OllamaTagEntry
} from './types'
import { ProviderAdapterError } from './errors'

const CONSERVATIVE_OLLAMA_CONTEXT_WINDOW: ContextWindowMetadata = {
  inputTokens: 8_192,
  outputTokens: 4_096
}

/**
 * Validates and parses Ollama GET /api/version response.
 * Rejects non-JSON, missing version, or incompatible version formats.
 */
export function parseOllamaVersionResponse(raw: unknown): string {
  const parsed = ollamaVersionResponseSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ProviderAdapterError({
      code: 'SERVER_ERROR',
      message: 'Local server did not return a valid Ollama /api/version payload.',
      retryable: false
    })
  }

  const version = parsed.data.version.trim()
  const semverMatch = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version)
  if (!semverMatch) {
    throw new ProviderAdapterError({
      code: 'SERVER_ERROR',
      message: `Unrecognized Ollama server version format: '${version}'.`,
      retryable: false
    })
  }

  const major = Number(semverMatch[1])
  const minor = Number(semverMatch[2])
  if (major === 0 && minor < 1) {
    throw new ProviderAdapterError({
      code: 'INVALID_REQUEST',
      message: `Ollama server version '${version}' is incompatible (requires >= 0.1.0).`,
      retryable: false
    })
  }

  return version
}

/**
 * Validates and extracts installed model entries from GET /api/tags.
 * Preserves exact model name and tag (e.g. 'llama3.2:latest', 'qwen2.5:7b-instruct').
 */
export function parseOllamaTagsResponse(raw: unknown): readonly OllamaTagEntry[] {
  const envelope = ollamaTagsResponseSchema.safeParse(raw)
  if (!envelope.success) {
    throw new ProviderAdapterError({
      code: 'SERVER_ERROR',
      message: 'Ollama /api/tags returned a malformed model list response.',
      retryable: false
    })
  }

  const entries: OllamaTagEntry[] = []
  const seenNames = new Set<string>()

  for (const item of envelope.data.models) {
    const parsedItem = ollamaTagEntrySchema.safeParse(item)
    if (!parsedItem.success) {
      throw new ProviderAdapterError({
        code: 'SERVER_ERROR',
        message: 'Ollama /api/tags contained a malformed model entry.',
        retryable: false
      })
    }

    const exactName = (parsedItem.data.name || parsedItem.data.model || '').trim()
    if (!seenNames.has(exactName)) {
      seenNames.add(exactName)
      entries.push({
        ...parsedItem.data,
        name: exactName
      })
    }
  }

  return entries
}

/**
 * Validates and parses POST /api/show response.
 */
export function parseOllamaShowResponse(raw: unknown): OllamaShowResponse {
  const parsed = ollamaShowResponseSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ProviderAdapterError({
      code: 'SERVER_ERROR',
      message: 'Ollama /api/show returned a malformed model metadata response.',
      retryable: false
    })
  }
  return parsed.data
}

function extractContextWindowFromShow(show?: OllamaShowResponse): ContextWindowMetadata {
  if (!show) {
    return CONSERVATIVE_OLLAMA_CONTEXT_WINDOW
  }

  let detectedContextLength: number | undefined

  if (show.model_info) {
    for (const [key, value] of Object.entries(show.model_info)) {
      if (
        (key === 'context_length' || key.endsWith('.context_length')) &&
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= 1024
      ) {
        detectedContextLength = Math.floor(value)
        break
      }
    }
  }

  if (detectedContextLength === undefined && typeof show.parameters === 'string') {
    const match = /\bnum_ctx\s+(\d+)\b/.exec(show.parameters)
    if (match) {
      const parsedNumCtx = Number(match[1])
      if (Number.isFinite(parsedNumCtx) && parsedNumCtx >= 1024) {
        detectedContextLength = Math.floor(parsedNumCtx)
      }
    }
  }

  if (detectedContextLength === undefined) {
    return CONSERVATIVE_OLLAMA_CONTEXT_WINDOW
  }

  const inputTokens = Math.min(2_000_000, Math.max(1024, detectedContextLength))
  const outputTokens = Math.min(8_192, Math.max(Math.min(4_096, Math.floor(inputTokens / 2)), 256))
  return { inputTokens, outputTokens }
}

/**
 * Computes conservative native capabilities from Ollama /api/show metadata.
 * Never assumes tools, vision, or structured output unless explicitly advertised.
 */
export function resolveOllamaNativeCapabilities(
  show?: OllamaShowResponse
): ProviderNativeCapabilities {
  const rawCaps = Array.isArray(show?.capabilities)
    ? show.capabilities.map((c) => c.trim().toLowerCase())
    : null

  if (!rawCaps || rawCaps.length === 0) {
    return {
      streaming: true,
      tools: false,
      imageInput: false,
      structuredOutput: false
    }
  }

  const supportsCompletion = rawCaps.includes('completion')
  const isEmbeddingOnly =
    !supportsCompletion && (rawCaps.includes('embedding') || rawCaps.includes('insert'))

  return {
    streaming: !isEmbeddingOnly,
    tools: !isEmbeddingOnly && rawCaps.includes('tools'),
    imageInput: !isEmbeddingOnly && rawCaps.includes('vision'),
    structuredOutput: false,
    ...(rawCaps.includes('thinking') ? { reasoning: true } : {})
  }
}

export function isOllamaChatCapable(show?: OllamaShowResponse): boolean {
  const rawCaps = Array.isArray(show?.capabilities)
    ? show.capabilities.map((c) => c.trim().toLowerCase())
    : null
  if (!rawCaps || rawCaps.length === 0) {
    return true
  }
  return rawCaps.includes('completion')
}

function formatByteSize(bytes?: number): string | undefined {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return undefined
  }
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`
  }
  const mb = bytes / (1024 * 1024)
  return `${Math.max(1, Math.round(mb))} MB`
}

/**
 * Builds an Orbit ModelDescriptor from Ollama /api/tags and optional /api/show metadata.
 */
export function buildOllamaModelDescriptor(
  tagEntry: OllamaTagEntry,
  showData?: OllamaShowResponse
): ModelDescriptor {
  const exactId = (tagEntry.name || tagEntry.model || '').trim()
  const mergedDetails = {
    ...(tagEntry.details ?? {}),
    ...(showData?.details ?? {})
  }

  const family = mergedDetails.family?.trim() || undefined
  const families = Array.isArray(mergedDetails.families)
    ? mergedDetails.families.filter((f) => typeof f === 'string' && f.trim().length > 0)
    : undefined
  const parameterSize = mergedDetails.parameter_size?.trim() || undefined
  const quantizationLevel = mergedDetails.quantization_level?.trim() || undefined
  const format = mergedDetails.format?.trim() || undefined
  const formattedSize = formatByteSize(tagEntry.size)

  const detailParts = [family, parameterSize, quantizationLevel, formattedSize].filter(
    (part): part is string => Boolean(part)
  )
  const description =
    detailParts.length > 0
      ? `Local Ollama model (${detailParts.join(' · ')})`
      : 'Locally installed Ollama model'

  const providerCapabilities = resolveOllamaNativeCapabilities(showData)
  const applicationCapabilities = CURRENT_APPLICATION_CAPABILITIES
  const capabilities = computeEffectiveCapabilities(providerCapabilities, applicationCapabilities)
  const contextWindow = extractContextWindowFromShow(showData)

  const rawCapsList = Array.isArray(showData?.capabilities)
    ? showData.capabilities.filter((c) => typeof c === 'string' && c.trim().length > 0)
    : undefined

  return {
    id: exactId,
    providerId: 'ollama',
    displayName: exactId,
    description,
    availability: 'stable',
    contextWindow,
    inputModalities: providerCapabilities.imageInput ? ['text', 'image'] : ['text'],
    outputModalities: ['text'],
    metadataSource: 'local_server',
    ...(typeof tagEntry.size === 'number' ? { sizeBytes: tagEntry.size } : {}),
    ...(tagEntry.digest ? { digest: tagEntry.digest } : {}),
    ...(tagEntry.modified_at ? { modifiedAt: tagEntry.modified_at } : {}),
    ...(family ? { family } : {}),
    ...(families && families.length > 0 ? { families } : {}),
    ...(parameterSize ? { parameterSize } : {}),
    ...(quantizationLevel ? { quantizationLevel } : {}),
    ...(format ? { format } : {}),
    ...(rawCapsList && rawCapsList.length > 0 ? { capabilitiesList: rawCapsList } : {}),
    providerCapabilities,
    applicationCapabilities,
    capabilities,
    docUrl: OLLAMA_DOCS_API_URL
  }
}
