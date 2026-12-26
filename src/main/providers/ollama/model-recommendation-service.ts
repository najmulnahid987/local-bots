import type {
  ExistingModelAssessmentDto,
  ExecutionModeEstimate,
  HardwareConfidence,
  HardwareProfileDto,
  LocalModelRecommendationsResultDto,
  OllamaRunningModelDto,
  RecommendationSuitability,
  RecommendedModelDto
} from '../../../shared/ollama-recommendations'
import type { ModelDescriptorDto } from '../../../shared/providers'
import type { OllamaRuntimeStatusDto } from '../../../shared/ollama-runtime'
import { OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from './endpoint-security'
import type { HardwareDetectionService } from './hardware-detection-service'
import { LocalModelCatalog } from './local-model-catalog'
import type { OllamaAdapter } from './ollama-adapter'
import type { OllamaRuntimeService } from './ollama-runtime-service'

const GIB = 1024 * 1024 * 1024
const MIB = 1024 * 1024

export const KNOWLEDGE_BASE_CONTEXT_NOTE =
  'Knowledge Base answers and long multi-turn chats add retrieved document snippets into the prompt context, which increases memory usage. Orbit conservatively recommends usable context sizes rather than maximum catalog limits.'

export interface ExistingModelVerificationStatus {
  readonly usable: boolean
  readonly note?: string
}

export interface ModelRecommendationServiceOptions {
  readonly hardwareService: HardwareDetectionService
  readonly runtimeService: OllamaRuntimeService
  readonly adapter?: OllamaAdapter
  readonly catalog?: LocalModelCatalog
  readonly endpointUrl?: string
  readonly nowFn?: () => number
}

export interface EvaluateRecommendationsInput {
  readonly hardware: HardwareProfileDto
  readonly runtimeStatus: OllamaRuntimeStatusDto
  readonly installedModels: readonly ModelDescriptorDto[]
  readonly runningModels?: readonly OllamaRunningModelDto[]
  readonly verificationByModelId?: Readonly<Record<string, ExistingModelVerificationStatus>>
}

function formatGiB(bytes: number): string {
  const gib = bytes / GIB
  if (gib >= 10) return `${gib.toFixed(0)} GB`
  return `${gib.toFixed(1)} GB`
}

function downgradeConfidence(c: HardwareConfidence): HardwareConfidence {
  if (c === 'high') return 'medium'
  if (c === 'medium') return 'low'
  return c
}

function parseParameterBillions(paramStr?: string): number | undefined {
  if (!paramStr) return undefined
  const m = /(\d+(?:\.\d+)?)\s*([BMK])/i.exec(paramStr)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = m[2].toUpperCase()
  if (unit === 'B') return num
  if (unit === 'M') return num / 1000
  return num / 1_000_000
}

function inferQuantizationFactor(quant?: string): number {
  const q = (quant ?? '').trim().toUpperCase()
  if (!q) return 1.25
  if (q.startsWith('F16') || q.startsWith('BF16')) return 1.15
  if (q.startsWith('Q8')) return 1.18
  if (q.startsWith('Q6')) return 1.2
  if (q.startsWith('Q5')) return 1.22
  if (q.startsWith('Q4')) return 1.25
  if (q.startsWith('Q3') || q.startsWith('Q2')) return 1.28
  return 1.25
}

function findSingleBestDiscreteGpu(hardware: HardwareProfileDto): {
  gpu?: HardwareProfileDto['gpus'][number]
  usableVramBytes: number
  hasUnsupportedGpu: boolean
  hasIntegratedOnly: boolean
} {
  let bestGpu: HardwareProfileDto['gpus'][number] | undefined
  let bestUsableVram = 0
  let hasUnsupportedGpu = false
  let hasIntegratedOnly = false

  for (const gpu of hardware.gpus) {
    if (gpu.accelerationStatus === 'unsupported') {
      hasUnsupportedGpu = true
      continue
    }
    if (gpu.deviceType === 'integrated') {
      hasIntegratedOnly = true
      continue
    }
    if (gpu.deviceType === 'discrete') {
      // NEVER sum VRAM across multiple GPUs; evaluate each discrete card independently.
      const dedicated = gpu.dedicatedMemoryBytes ?? 0
      const usable = dedicated > 0 ? Math.max(0, dedicated * 0.85 - 350 * MIB) : 0
      if (!bestGpu || usable > bestUsableVram) {
        bestGpu = gpu
        bestUsableVram = usable
      }
    }
  }

  return {
    gpu: bestGpu,
    usableVramBytes: bestUsableVram,
    hasUnsupportedGpu,
    hasIntegratedOnly: !bestGpu && hasIntegratedOnly
  }
}

function pickSuggestedContextTokens(
  maxContextTokens: number,
  usableRamCeiling: number,
  usableVramBytes: number,
  parameterBillions: number
): { suggestedTokens: number; guidance: string } {
  const cappedMax = Math.max(2048, maxContextTokens)

  // Aligned with Ollama context docs: <24 GiB VRAM defaults to 4k, 24-48 GiB -> 32k; conservative system RAM tiers
  let tier: number
  if (usableVramBytes >= 22 * GIB) {
    tier = Math.min(32_768, cappedMax)
  } else if (usableVramBytes >= 11 * GIB && parameterBillions <= 9) {
    tier = Math.min(16_384, cappedMax)
  } else if (
    usableRamCeiling >= 18 * GIB ||
    (usableVramBytes >= 7.5 * GIB && parameterBillions <= 5)
  ) {
    tier = Math.min(8_192, cappedMax)
  } else if (usableRamCeiling >= 9 * GIB && parameterBillions <= 4.5) {
    tier = Math.min(8_192, cappedMax)
  } else {
    tier = Math.min(4_096, cappedMax)
  }

  const maxLabel = cappedMax >= 1000 ? `${Math.round(cappedMax / 1024)}K` : String(cappedMax)
  const suggestedLabel = `${Math.round(tier / 1024)}K`

  const guidance =
    cappedMax > tier
      ? `Recommended context: ${suggestedLabel} tokens (out of ${maxLabel} max) to keep memory safe when answering Knowledge Base queries.`
      : `Recommended context: ${suggestedLabel} tokens for steady memory usage.`

  return { suggestedTokens: tier, guidance }
}

interface CoreHardwareEvaluation {
  readonly suitability: RecommendationSuitability
  readonly score: number
  readonly confidence: HardwareConfidence
  readonly suggestedContextTokens: number
  readonly contextGuidance: string
  readonly estimatedRuntimeMemoryBytes: number
  readonly reason: string
  readonly warnings: readonly string[]
  readonly executionModeEstimate: ExecutionModeEstimate
}

function evaluateResourceFit(params: {
  hardware: HardwareProfileDto
  parameterBillions: number
  downloadOrArtifactBytes: number
  baseRuntimeRamBytes: number
  kvCachePer4kTokensBytes: number
  maxContextTokens: number
  recommendedSystemRamBytes: number
  isAlreadyInstalled: boolean
  displayName: string
}): CoreHardwareEvaluation {
  const {
    hardware,
    parameterBillions,
    downloadOrArtifactBytes,
    baseRuntimeRamBytes,
    kvCachePer4kTokensBytes,
    maxContextTokens,
    isAlreadyInstalled
  } = params

  const warnings: string[] = []
  let confidence: HardwareConfidence = hardware.memory.confidence

  if (hardware.gpus.length === 0) {
    confidence = downgradeConfidence(confidence)
  } else if (hardware.gpus.some((g) => g.detectionConfidence === 'low')) {
    confidence = downgradeConfidence(confidence)
  }

  const totalRam = hardware.memory.totalBytes
  const availableRam = hardware.memory.availableBytes

  if (totalRam === undefined) {
    const contextPick = pickSuggestedContextTokens(maxContextTokens, 0, 0, parameterBillions)
    return {
      suitability: 'insufficient_information',
      score: 10,
      confidence: 'unknown',
      suggestedContextTokens: contextPick.suggestedTokens,
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes: baseRuntimeRamBytes,
      reason:
        'Total system memory could not be detected, so Orbit cannot safely confirm whether this model fits your computer.',
      warnings: ['System memory detection failed; choose smaller lightweight models cautiously.'],
      executionModeEstimate: 'unknown'
    }
  }

  // Reserve OS & essential foreground apps headroom
  const osReserveBytes = Math.max(3.5 * GIB, totalRam * 0.22)
  const safeTotalCeiling = Math.max(0, totalRam - osReserveBytes)

  // If available RAM was observed, account for active pressure cleanly (allow small cache reclaim allowance of 1 GiB)
  const hasAvailableSample = typeof availableRam === 'number'
  const effectiveAvailableCeiling = hasAvailableSample
    ? Math.max(0, availableRam + 0.75 * GIB)
    : safeTotalCeiling

  if (!hasAvailableSample) {
    confidence = downgradeConfidence(confidence)
    warnings.push(
      'Currently free RAM could not be measured; close background apps if performance slows.'
    )
  }

  const {
    gpu: bestDiscreteGpu,
    usableVramBytes,
    hasUnsupportedGpu,
    hasIntegratedOnly
  } = findSingleBestDiscreteGpu(hardware)

  if (hardware.gpus.length > 1) {
    warnings.push(
      'Evaluated using your strongest single GPU only (memory across multiple GPUs is not combined).'
    )
  }
  if (hasUnsupportedGpu) {
    warnings.push(
      'Detected GPU driver/hardware does not currently meet Ollama GPU acceleration requirements; planning for CPU + RAM.'
    )
  }
  if (hardware.gpus.length === 0) {
    warnings.push(
      'No confirmed discrete GPU was detected; evaluation conservatively assumes CPU + system RAM execution.'
    )
  }

  const contextPick = pickSuggestedContextTokens(
    maxContextTokens,
    Math.min(safeTotalCeiling, effectiveAvailableCeiling),
    usableVramBytes,
    parameterBillions
  )

  const extraContextBlocks = Math.max(0, contextPick.suggestedTokens / 4_096 - 1)
  const estimatedRuntimeMemoryBytes =
    baseRuntimeRamBytes + extraContextBlocks * kvCachePer4kTokensBytes

  // Storage check applies only if model still needs to be downloaded
  let storageDeficit = false
  if (!isAlreadyInstalled) {
    const freeDisk = hardware.storage.freeBytes
    const neededDisk = Math.max(downloadOrArtifactBytes * 1.15, downloadOrArtifactBytes + 0.4 * GIB)
    if (typeof freeDisk === 'number') {
      if (freeDisk < neededDisk) {
        storageDeficit = true
        warnings.push(
          `Not enough free storage detected (${formatGiB(freeDisk)} free vs ~${formatGiB(neededDisk)} needed).`
        )
      }
    } else {
      confidence = downgradeConfidence(confidence)
      warnings.push(
        `Free model storage could not be verified automatically; verify at least ${formatGiB(neededDisk)} is free before downloading.`
      )
    }
  }

  // Execution mode estimation
  let executionModeEstimate: ExecutionModeEstimate
  if (bestDiscreteGpu && usableVramBytes > 0) {
    if (estimatedRuntimeMemoryBytes <= usableVramBytes) {
      executionModeEstimate = 'gpu_accelerated'
    } else if (usableVramBytes >= estimatedRuntimeMemoryBytes * 0.55) {
      executionModeEstimate = 'hybrid_offload'
      warnings.push(
        `Model (${formatGiB(estimatedRuntimeMemoryBytes)} est.) exceeds dedicated VRAM headroom (${formatGiB(usableVramBytes)}); partial CPU RAM offloading may slow responses.`
      )
    } else {
      executionModeEstimate = 'cpu_fallback'
      warnings.push(
        'Model size significantly exceeds dedicated GPU VRAM and will mostly run on system RAM and CPU.'
      )
    }
  } else if (hasIntegratedOnly) {
    executionModeEstimate = 'cpu_fallback'
    warnings.push(
      'Integrated graphics shares system RAM, so responses depend on CPU speed and available system memory.'
    )
  } else {
    executionModeEstimate = 'cpu_fallback'
  }

  if (storageDeficit) {
    return {
      suitability: 'not_recommended',
      score: 5,
      confidence,
      suggestedContextTokens: contextPick.suggestedTokens,
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes,
      reason: `Not recommended right now because free storage appears too low for this ~${formatGiB(downloadOrArtifactBytes)} download.`,
      warnings,
      executionModeEstimate
    }
  }

  // Compare runtime requirement against total usable RAM AND currently free RAM
  if (estimatedRuntimeMemoryBytes > safeTotalCeiling) {
    return {
      suitability: 'not_recommended',
      score: 12,
      confidence,
      suggestedContextTokens: contextPick.suggestedTokens,
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes,
      reason: `Not recommended because the estimated memory requirement (~${formatGiB(estimatedRuntimeMemoryBytes)}) exceeds what is safely available on this computer after reserving memory for the operating system.`,
      warnings,
      executionModeEstimate
    }
  }

  const constrainedByActiveApps =
    hasAvailableSample && estimatedRuntimeMemoryBytes > effectiveAvailableCeiling

  if (constrainedByActiveApps) {
    if (estimatedRuntimeMemoryBytes > availableRam! * 1.6 + 1.5 * GIB) {
      return {
        suitability: 'possible_with_limitations',
        score: 36,
        confidence,
        suggestedContextTokens: 4_096,
        contextGuidance:
          'Keep context around 4K and close memory-heavy apps first — free RAM is currently tight even though total RAM is larger.',
        estimatedRuntimeMemoryBytes,
        reason: `Possible with limitations: total RAM allows this model, but only ~${formatGiB(availableRam!)} is currently free while other applications are open.`,
        warnings: [
          ...warnings,
          `Only ~${formatGiB(availableRam!)} RAM is currently free (of ${formatGiB(totalRam)} total).`
        ],
        executionModeEstimate
      }
    }

    return {
      suitability: 'possible_with_limitations',
      score: 45,
      confidence,
      suggestedContextTokens: Math.min(contextPick.suggestedTokens, 4_096),
      contextGuidance:
        'Keep context modest (around 4K tokens) or close unused browser tabs/apps for smoother performance.',
      estimatedRuntimeMemoryBytes,
      reason: `Possible with limitations because currently available RAM (~${formatGiB(availableRam!)}) is tight for its ~${formatGiB(estimatedRuntimeMemoryBytes)} requirement.`,
      warnings: [
        ...warnings,
        `Closing other open apps will free up part of your ${formatGiB(totalRam)} total RAM.`
      ],
      executionModeEstimate
    }
  }

  if (executionModeEstimate === 'gpu_accelerated') {
    const headroomRatio = usableVramBytes / Math.max(estimatedRuntimeMemoryBytes, 1)
    const bonus = Math.min(20, Math.round((headroomRatio - 1) * 15))
    const sizeFitBonus = Math.round(Math.min(25, parameterBillions * 2.2))
    const uncertainPenalty = confidence === 'low' ? 12 : confidence === 'medium' ? 4 : 0
    return {
      suitability: 'recommended',
      score: Math.max(60, 72 + bonus + sizeFitBonus - uncertainPenalty),
      confidence,
      suggestedContextTokens: contextPick.suggestedTokens,
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes,
      reason: `Recommended because your ${bestDiscreteGpu?.name ?? 'GPU'} and system memory have sufficient headroom for this model's estimated requirements.`,
      warnings,
      executionModeEstimate
    }
  }

  if (executionModeEstimate === 'hybrid_offload') {
    return {
      suitability: 'suitable_slower',
      score: 62 - Math.round(parameterBillions),
      confidence,
      suggestedContextTokens: contextPick.suggestedTokens,
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes,
      reason:
        'May be slower because parts of this model will offload from GPU VRAM into system RAM and CPU processing.',
      warnings,
      executionModeEstimate
    }
  }

  // Apple Silicon / Unified memory path: shares fast unified RAM between CPU and GPU
  const isAppleUnifiedArchitecture =
    (hardware.platform === 'darwin' && hardware.architecture === 'arm64') ||
    hardware.memory.isUnifiedMemory ||
    hardware.gpus.some((g) => g.vendor === 'apple' && g.unifiedMemory)

  if (isAppleUnifiedArchitecture) {
    const unifiedHeadroom =
      Math.min(safeTotalCeiling, effectiveAvailableCeiling) / estimatedRuntimeMemoryBytes
    if (parameterBillions <= 9.5 && unifiedHeadroom >= 1.25) {
      const verifiedMetal = hardware.gpus.some(
        (g) => g.vendor === 'apple' && g.accelerationStatus === 'verified_by_runtime'
      )
      return {
        suitability: confidence === 'low' ? 'suitable_slower' : 'recommended',
        score: 76 - Math.round(parameterBillions) - (confidence === 'low' ? 6 : 0),
        confidence,
        suggestedContextTokens: contextPick.suggestedTokens,
        contextGuidance: contextPick.guidance,
        estimatedRuntimeMemoryBytes,
        reason: verifiedMetal
          ? 'Recommended: fits comfortably in Apple Silicon unified memory with verified GPU offloading.'
          : 'Fits within your Apple Silicon unified system memory headroom (exact Metal acceleration is verified only when Ollama runs this model).',
        warnings,
        executionModeEstimate
      }
    }
  }

  // CPU / Integrated graphics path: smaller models are much more practical than large ones
  const headroom =
    Math.min(safeTotalCeiling, effectiveAvailableCeiling) / estimatedRuntimeMemoryBytes
  if (parameterBillions <= 4.5 && headroom >= 1.35) {
    // Lightweight/small balanced fits cleanly in RAM without swapping
    const score =
      parameterBillions <= 1.5
        ? 78 - (confidence === 'low' ? 5 : 0)
        : 74 - Math.round(parameterBillions) - (confidence === 'low' ? 8 : 0)
    return {
      suitability: confidence === 'low' ? 'suitable_slower' : 'recommended',
      score,
      confidence,
      suggestedContextTokens: contextPick.suggestedTokens,
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes,
      reason:
        parameterBillions <= 2.2
          ? 'Recommended because your computer has plenty of available memory for fast, reliable CPU-backed responses.'
          : 'Recommended for your available system memory, though generation runs on CPU + system RAM without discrete VRAM acceleration.',
      warnings,
      executionModeEstimate
    }
  }

  if (headroom >= 1.15 && parameterBillions <= 9.5) {
    return {
      suitability: 'suitable_slower',
      score: 54 - Math.round(parameterBillions * 1.5),
      confidence,
      suggestedContextTokens: Math.min(contextPick.suggestedTokens, 8_192),
      contextGuidance: contextPick.guidance,
      estimatedRuntimeMemoryBytes,
      reason:
        'May be slower because this model is likely to rely heavily on system RAM and CPU processing.',
      warnings,
      executionModeEstimate
    }
  }

  return {
    suitability: 'possible_with_limitations',
    score: 30,
    confidence,
    suggestedContextTokens: 4_096,
    contextGuidance: 'Keep context around 4K tokens; large CPU-only models respond slowly.',
    estimatedRuntimeMemoryBytes,
    reason:
      'Possible with limitations: fits within total system RAM headroom, but large parameter size on CPU-only inference will be slow.',
    warnings,
    executionModeEstimate
  }
}

/**
 * Generates conservative, human-understandable local model recommendations,
 * always prioritizing already-installed Ollama models without triggering downloads.
 */
export class ModelRecommendationService {
  private readonly hardwareService: HardwareDetectionService
  private readonly runtimeService: OllamaRuntimeService
  private readonly adapter?: OllamaAdapter
  private readonly catalog: LocalModelCatalog
  private endpointUrl: string
  private readonly nowFn: () => number

  constructor(options: ModelRecommendationServiceOptions) {
    this.hardwareService = options.hardwareService
    this.runtimeService = options.runtimeService
    this.adapter = options.adapter
    this.catalog = options.catalog ?? new LocalModelCatalog()
    this.endpointUrl = validateOllamaBaseUrl(options.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    this.nowFn = options.nowFn ?? Date.now
  }

  public getEndpointUrl(): string {
    return this.endpointUrl
  }

  public setEndpointUrl(rawEndpointUrl?: string): string {
    this.endpointUrl = validateOllamaBaseUrl(rawEndpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    return this.endpointUrl
  }

  public async getRecommendations(
    options: {
      readonly forceRefreshHardware?: boolean
      readonly verificationByModelId?: Readonly<Record<string, ExistingModelVerificationStatus>>
      readonly signal?: AbortSignal
    } = {}
  ): Promise<LocalModelRecommendationsResultDto> {
    const runtimeStatus = await this.runtimeService.detectRuntime(options.signal)

    let installedModels: readonly ModelDescriptorDto[] = []
    let runningModels: readonly OllamaRunningModelDto[] = []

    if (runtimeStatus.classification === 'running') {
      const [discoverySettled, psSettled] = await Promise.allSettled([
        this.runtimeService.connectAndDiscoverModels(options.signal),
        this.adapter
          ? this.adapter.listRunningModels(this.endpointUrl, options.signal)
          : Promise.resolve([])
      ])

      if (discoverySettled.status === 'fulfilled' && discoverySettled.value.status === 'ready') {
        installedModels = discoverySettled.value.models
      }

      if (psSettled.status === 'fulfilled') {
        runningModels = psSettled.value
      }
    }

    const hardware = await this.hardwareService.detectHardware({
      forceRefresh: options.forceRefreshHardware,
      runningModels,
      skipRuntimeProbe: true,
      signal: options.signal
    })

    return this.evaluateRecommendations({
      hardware,
      runtimeStatus,
      installedModels,
      runningModels,
      verificationByModelId: options.verificationByModelId
    })
  }

  /**
   * Pure deterministic recommendation evaluator allowing exhaustive unit testing
   * across fixed hardware fixtures, catalog variations, and existing-model states.
   */
  public evaluateRecommendations(
    input: EvaluateRecommendationsInput
  ): LocalModelRecommendationsResultDto {
    const { hardware, runtimeStatus, installedModels, verificationByModelId = {} } = input
    const runningModels = input.runningModels ?? []

    const installedIdsLower = new Set(installedModels.map((m) => m.id.trim().toLowerCase()))
    const runningByIdLower = new Map<string, OllamaRunningModelDto>()
    for (const r of runningModels) {
      runningByIdLower.set(r.name.trim().toLowerCase(), r)
      runningByIdLower.set(r.model.trim().toLowerCase(), r)
    }

    // 1. Always assess existing installed models first
    const existingModels: ExistingModelAssessmentDto[] = installedModels.map((model) => {
      const idLower = model.id.trim().toLowerCase()
      const runningMatch = runningByIdLower.get(idLower)
      const verification = verificationByModelId[model.id] ?? verificationByModelId[idLower]
      const catalogMatch = this.catalog.findById(model.id)

      const artifactBytes =
        typeof model.sizeBytes === 'number' && model.sizeBytes > 0
          ? model.sizeBytes
          : (catalogMatch?.official.estimatedDownloadBytes ?? 2.5 * GIB)

      const paramBillions =
        parseParameterBillions(model.parameterSize) ??
        catalogMatch?.official.parameterBillions ??
        Math.max(1, Number((artifactBytes / (0.75 * GIB)).toFixed(1)))

      const quantFactor = inferQuantizationFactor(model.quantizationLevel)
      const baseRuntime =
        catalogMatch?.estimates.baseRuntimeRamBytes ??
        Math.round(artifactBytes * quantFactor + 0.85 * GIB)

      const maxContext =
        model.contextWindow?.inputTokens ?? catalogMatch?.official.maxContextTokens ?? 8_192

      const kvPer4k =
        catalogMatch?.estimates.kvCachePer4kTokensBytes ??
        Math.round(Math.max(180 * MIB, paramBillions * 120 * MIB))

      const fit = evaluateResourceFit({
        hardware,
        parameterBillions: paramBillions,
        downloadOrArtifactBytes: artifactBytes,
        baseRuntimeRamBytes: baseRuntime,
        kvCachePer4kTokensBytes: kvPer4k,
        maxContextTokens: maxContext,
        recommendedSystemRamBytes: baseRuntime * 1.4,
        isAlreadyInstalled: true,
        displayName: model.displayName || model.id
      })

      const warnings = [...fit.warnings]
      let suitability = fit.suitability
      let reason = fit.reason
      let verifiedUsable: boolean | null = null
      let verificationNote: string
      if (verification) {
        verifiedUsable = verification.usable
        if (verification.usable) {
          verificationNote = verification.note ?? 'Verified usable with your local Ollama server.'
        } else {
          suitability = 'not_recommended'
          verificationNote =
            verification.note ?? 'Failed local usability verification on your Ollama server.'
          reason = `Existing model verification failed: ${verificationNote}`
          warnings.unshift(verificationNote)
        }
      } else if (runningMatch) {
        verificationNote =
          typeof runningMatch.sizeVramBytes === 'number' && runningMatch.sizeVramBytes > 0
            ? `Currently loaded in Ollama memory (${formatGiB(runningMatch.sizeVramBytes)} in GPU VRAM).`
            : 'Currently loaded and ready in Ollama memory.'
      } else {
        verificationNote =
          'Installed on disk (currently idle until you send a message). Ready to use without downloading again.'
      }

      return {
        model,
        isCurrentlyLoaded: Boolean(runningMatch),
        ...(typeof runningMatch?.sizeVramBytes === 'number'
          ? { loadedSizeVramBytes: runningMatch.sizeVramBytes }
          : {}),
        ...(typeof runningMatch?.contextLength === 'number'
          ? { loadedContextLength: runningMatch.contextLength }
          : {}),
        verifiedUsable,
        verificationNote,
        suitability,
        reason,
        warnings,
        recommendedContextTokens: fit.suggestedContextTokens,
        contextGuidance: fit.contextGuidance
      }
    })

    // 2. Score curated catalog entries cleanly
    const entries = this.catalog.getEntries()
    const scored: RecommendedModelDto[] = entries.map((entry) => {
      const idLower = entry.id.toLowerCase()
      const isAlreadyInstalled = installedIdsLower.has(idLower)
      const isCurrentlyLoaded = runningByIdLower.has(idLower)

      const fit = evaluateResourceFit({
        hardware,
        parameterBillions: entry.official.parameterBillions,
        downloadOrArtifactBytes: entry.official.estimatedDownloadBytes,
        baseRuntimeRamBytes: entry.estimates.baseRuntimeRamBytes,
        kvCachePer4kTokensBytes: entry.estimates.kvCachePer4kTokensBytes,
        maxContextTokens: entry.official.maxContextTokens,
        recommendedSystemRamBytes: entry.estimates.recommendedSystemRamBytes,
        isAlreadyInstalled,
        displayName: entry.displayName
      })

      const warnings = [...fit.warnings]
      const invalidCount = this.catalog.getInvalidEntryCount()
      if (invalidCount > 0) {
        warnings.push(`${invalidCount} malformed catalog entry was skipped automatically.`)
      }

      const finalScore =
        isAlreadyInstalled && fit.suitability !== 'not_recommended' ? fit.score + 20 : fit.score

      return {
        entry,
        suitability: fit.suitability,
        isTopPick: false,
        isAlreadyInstalled,
        isCurrentlyLoaded,
        score: finalScore,
        confidence: fit.confidence,
        suggestedContextTokens: fit.suggestedContextTokens,
        contextGuidance: fit.contextGuidance,
        estimatedRuntimeMemoryBytes: fit.estimatedRuntimeMemoryBytes,
        reason: isAlreadyInstalled
          ? `Already installed on your computer — ${fit.reason}`
          : fit.reason,
        warnings,
        executionModeEstimate: fit.executionModeEstimate
      }
    })

    // Determine best suitable candidate (never highlight 'not_recommended' or 'insufficient_information')
    const eligibleCandidates = [...scored]
      .filter(
        (r) =>
          r.suitability === 'recommended' ||
          r.suitability === 'suitable_slower' ||
          r.suitability === 'possible_with_limitations'
      )
      .sort((a, b) => b.score - a.score)

    const topId = eligibleCandidates[0]?.entry.id

    const recommendations = scored.map((item) => ({
      ...item,
      isTopPick: Boolean(topId && item.entry.id === topId)
    }))

    const usableExistingCount = existingModels.filter((m) => m.verifiedUsable !== false).length
    let summaryHeadline =
      'No compatible recommendations could be determined with the current hardware information.'

    if (usableExistingCount > 0) {
      summaryHeadline = `You already have ${usableExistingCount} local AI model${usableExistingCount === 1 ? '' : 's'} ready on your computer — no download required.`
    } else if (topId) {
      const topEntry = recommendations.find((r) => r.entry.id === topId)
      summaryHeadline = `Best match for your computer: ${topEntry?.entry.displayName ?? topId}.`
    } else if (entries.length === 0) {
      summaryHeadline = 'No curated model catalog entries are available.'
    }

    const overallConfidence: HardwareConfidence =
      hardware.memory.confidence === 'unknown'
        ? 'unknown'
        : (recommendations[0]?.confidence ?? hardware.memory.confidence)

    return {
      hardware,
      runtimeStatus,
      runningModels,
      existingModels,
      recommendations,
      ...(topId ? { topRecommendationId: topId } : {}),
      summaryHeadline,
      overallConfidence,
      knowledgeBaseContextNote: KNOWLEDGE_BASE_CONTEXT_NOTE,
      generatedAt: this.nowFn()
    }
  }
}
