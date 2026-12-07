import type { OllamaInstalledModelEntryDto } from '../../../../shared/ollama-model-management'
import type { ModelDescriptorDto } from '../../../../shared/providers'

export const LOCAL_OLLAMA_DRAFT_CONNECTION_ID = '__local_ollama__'

/**
 * Determines whether an Ollama model descriptor supports interactive chat completions.
 * Embedding-only models (e.g., capabilities: ['embedding']) are excluded from Bot selection.
 */
export function isOllamaChatCapableModel(model: ModelDescriptorDto): boolean {
  if (model.capabilities?.streaming === false) {
    return false
  }
  if (Array.isArray(model.capabilitiesList) && model.capabilitiesList.length > 0) {
    const normalized = model.capabilitiesList.map((c) => c.trim().toLowerCase())
    if (!normalized.includes('completion') && !normalized.includes('chat')) {
      return false
    }
  }
  return true
}

/**
 * Converts a Step 14.4 installed model entry DTO into a standard ModelDescriptorDto
 * for uniform Bot form selection and capability inspection.
 */
export function installedEntryToModelDescriptor(
  entry: OllamaInstalledModelEntryDto
): ModelDescriptorDto {
  return entry.model
}

export function formatOllamaSize(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return null
  }
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) {
    return `${gb >= 10 ? gb.toFixed(0) : gb.toFixed(1)} GB`
  }
  const mb = bytes / (1024 * 1024)
  return `${Math.max(1, Math.round(mb))} MB`
}

export function getOllamaCapabilityLabels(model: ModelDescriptorDto): readonly string[] {
  const labels: string[] = []
  if (model.providerCapabilities?.tools) {
    labels.push('Tools')
  }
  if (model.providerCapabilities?.imageInput) {
    labels.push('Vision')
  }
  const capsLower = (model.capabilitiesList ?? []).map((c) => c.toLowerCase())
  if (model.providerCapabilities?.reasoning || capsLower.includes('thinking')) {
    labels.push('Thinking')
  }
  if (labels.length === 0) {
    labels.push('Chat')
  }
  return labels
}
