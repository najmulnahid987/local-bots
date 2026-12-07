import type {
  OllamaPullErrorKind,
  OllamaPullLayerProgressDto,
  OllamaPullPhase,
  OllamaPullProgressDto
} from '../../../shared/ollama-model-management'
import type { ModelDescriptorDto } from '../../../shared/providers'
import type { OllamaPullStreamEvent } from './types'

const TERMINAL_PHASES = new Set<OllamaPullPhase>([
  'completed',
  'failed',
  'interrupted',
  'verification_failed'
])

interface MutableLayerState {
  readonly digest: string
  totalBytes?: number
  completedBytes: number
  completed: boolean
  status: string
}

function classifyPullStatusPhase(
  status: string,
  hasDigestTransfer: boolean,
  currentPhase: OllamaPullPhase
): OllamaPullPhase {
  const lower = status.trim().toLowerCase()
  if (lower === 'success') {
    // Success from /api/pull enters post-pull discovery + metadata verification first
    return 'verifying'
  }
  if (lower.includes('pulling manifest')) {
    return 'pulling_manifest'
  }
  if (lower.includes('verifying')) {
    return 'verifying'
  }
  if (lower.includes('writing manifest')) {
    return 'writing_manifest'
  }
  if (lower.includes('removing') || lower.includes('cleaning')) {
    return 'cleaning'
  }
  if (hasDigestTransfer || lower.includes('downloading') || lower.startsWith('pulling ')) {
    return 'downloading'
  }
  return currentPhase === 'idle' || currentPhase === 'preparing' ? 'pulling_manifest' : currentPhase
}

function formatStatusLabel(phase: OllamaPullPhase, rawStatus: string): string {
  switch (phase) {
    case 'preparing':
      return 'Preparing download...'
    case 'pulling_manifest':
      return 'Pulling model manifest...'
    case 'downloading':
      return 'Downloading model files...'
    case 'verifying':
      return rawStatus.toLowerCase() === 'success'
        ? 'Download finished — verifying installed model...'
        : 'Verifying model files...'
    case 'writing_manifest':
      return 'Registering model manifest...'
    case 'cleaning':
      return 'Cleaning up unused layers...'
    case 'completed':
      return 'Installed and verified.'
    case 'interrupted':
      return 'Monitoring stopped. Ollama may continue downloading in the background.'
    case 'verification_failed':
      return 'Model verification failed.'
    case 'failed':
      return 'Download failed.'
    default:
      return rawStatus || 'Ready'
  }
}

export interface PullErrorInput {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly kind: OllamaPullErrorKind
}

/**
 * Pure per-operation state & multi-layer NDJSON progress aggregator.
 * Guarantees monotonic sequence numbers, locked terminal states, zero NaN/negative/>100%
 * calculations, and honest indeterminate progress when totals are missing or unknown.
 */
export class OllamaPullProgressTracker {
  public readonly operationId: string
  public readonly modelId: string
  public readonly startedAt: number

  private readonly nowFn: () => number
  private readonly layers = new Map<string, MutableLayerState>()
  private sequence = 0
  private phase: OllamaPullPhase = 'preparing'
  private statusText = 'Preparing download...'
  private currentDigest?: string
  private monitoringStopped = false
  private resumableHint?: string
  private verifiedModel?: ModelDescriptorDto
  private error?: PullErrorInput
  private updatedAt: number

  constructor(options: {
    readonly operationId: string
    readonly modelId: string
    readonly nowFn?: () => number
  }) {
    this.operationId = options.operationId
    this.modelId = options.modelId
    this.nowFn = options.nowFn ?? Date.now
    this.startedAt = this.nowFn()
    this.updatedAt = this.startedAt
  }

  public isTerminal(): boolean {
    return TERMINAL_PHASES.has(this.phase)
  }

  public getPhase(): OllamaPullPhase {
    return this.phase
  }

  public applyStreamEvent(event: OllamaPullStreamEvent): OllamaPullProgressDto {
    if (this.isTerminal()) {
      return this.getSnapshot()
    }

    this.sequence++
    this.updatedAt = this.nowFn()

    const rawStatus = typeof event.status === 'string' ? event.status.trim() : ''
    const digest =
      typeof event.digest === 'string' && event.digest.trim().length > 0
        ? event.digest.trim()
        : undefined
    const validTotal =
      typeof event.total === 'number' && Number.isFinite(event.total) && event.total > 0
        ? Math.floor(event.total)
        : undefined
    const validCompleted =
      typeof event.completed === 'number' &&
      Number.isFinite(event.completed) &&
      event.completed >= 0
        ? Math.floor(event.completed)
        : undefined

    const hasDigestTransfer = Boolean(
      digest && (validTotal !== undefined || validCompleted !== undefined)
    )
    this.phase = classifyPullStatusPhase(rawStatus, hasDigestTransfer, this.phase)
    this.statusText = formatStatusLabel(this.phase, rawStatus)

    if (digest) {
      this.currentDigest = digest
      const existing = this.layers.get(digest)
      if (existing) {
        if (validTotal !== undefined) {
          existing.totalBytes = validTotal
        }
        if (validCompleted !== undefined) {
          const capped =
            existing.totalBytes !== undefined
              ? Math.min(validCompleted, existing.totalBytes)
              : validCompleted
          existing.completedBytes = Math.max(existing.completedBytes, capped)
        }
        if (existing.totalBytes !== undefined && existing.completedBytes >= existing.totalBytes) {
          existing.completed = true
        }
        if (rawStatus) {
          existing.status = rawStatus
        }
      } else {
        const cappedCompleted =
          validCompleted !== undefined
            ? validTotal !== undefined
              ? Math.min(validCompleted, validTotal)
              : validCompleted
            : 0
        const isLayerComplete = validTotal !== undefined && cappedCompleted >= validTotal
        this.layers.set(digest, {
          digest,
          ...(validTotal !== undefined ? { totalBytes: validTotal } : {}),
          completedBytes: cappedCompleted,
          completed: isLayerComplete,
          status: rawStatus || 'downloading'
        })
      }
    }

    if (
      this.phase === 'verifying' ||
      this.phase === 'writing_manifest' ||
      this.phase === 'cleaning'
    ) {
      for (const layer of this.layers.values()) {
        if (layer.totalBytes !== undefined) {
          layer.completedBytes = Math.max(layer.completedBytes, layer.totalBytes)
          layer.completed = true
        }
      }
    }

    return this.getSnapshot()
  }

  public markVerified(model: ModelDescriptorDto): OllamaPullProgressDto {
    if (this.isTerminal()) {
      return this.getSnapshot()
    }
    this.sequence++
    this.updatedAt = this.nowFn()
    this.phase = 'completed'
    this.statusText = 'Installed and verified.'
    this.verifiedModel = model
    for (const layer of this.layers.values()) {
      if (layer.totalBytes !== undefined) {
        layer.completedBytes = layer.totalBytes
        layer.completed = true
      }
    }
    return this.getSnapshot()
  }

  public markVerificationFailed(error: PullErrorInput): OllamaPullProgressDto {
    if (this.isTerminal()) {
      return this.getSnapshot()
    }
    this.sequence++
    this.updatedAt = this.nowFn()
    this.phase = 'verification_failed'
    this.statusText = 'Download completed, but installation verification failed.'
    this.error = error
    return this.getSnapshot()
  }

  public markFailed(error: PullErrorInput): OllamaPullProgressDto {
    if (this.isTerminal()) {
      return this.getSnapshot()
    }
    this.sequence++
    this.updatedAt = this.nowFn()
    this.phase = 'failed'
    this.statusText = error.message
    this.error = error
    this.resumableHint = error.retryable
      ? 'If Ollama retained partial download layers while running, clicking Retry can resume or restart cleanly.'
      : undefined
    return this.getSnapshot()
  }

  public markMonitoringStopped(reason?: string): OllamaPullProgressDto {
    if (this.isTerminal()) {
      return this.getSnapshot()
    }
    this.sequence++
    this.updatedAt = this.nowFn()
    this.phase = 'interrupted'
    this.monitoringStopped = true
    this.statusText =
      reason ?? 'Stopped monitoring in Orbit. Ollama may continue downloading in the background.'
    this.resumableHint =
      'Click Refresh installed models to see if Ollama finished, or click Retry to reconnect to the pull.'
    return this.getSnapshot()
  }

  public getSnapshot(): OllamaPullProgressDto {
    const layerDtos: OllamaPullLayerProgressDto[] = []
    let totalExpected = 0
    let totalDownloaded = 0
    let completedLayers = 0
    let allLayersHaveTotals = this.layers.size > 0

    for (const layer of this.layers.values()) {
      layerDtos.push({
        digest: layer.digest,
        ...(layer.totalBytes !== undefined ? { totalBytes: layer.totalBytes } : {}),
        completedBytes: layer.completedBytes,
        completed: layer.completed,
        status: layer.status
      })

      if (layer.completed) {
        completedLayers++
      }

      totalDownloaded += layer.completedBytes
      if (layer.totalBytes !== undefined && layer.totalBytes > 0) {
        totalExpected += layer.totalBytes
      } else {
        allLayersHaveTotals = false
      }
    }

    const canComputeExactPercent = this.layers.size > 0 && allLayersHaveTotals && totalExpected > 0
    let progressPercent: number | undefined
    let isIndeterminate = true

    if (this.phase === 'completed') {
      progressPercent = 100
      isIndeterminate = false
    } else if (canComputeExactPercent) {
      const ratio = Math.min(1, Math.max(0, totalDownloaded / totalExpected))
      progressPercent = Math.min(100, Math.max(0, Math.round(ratio * 100)))
      isIndeterminate = false
    } else if (
      (this.phase === 'verifying' ||
        this.phase === 'writing_manifest' ||
        this.phase === 'cleaning') &&
      this.layers.size === 0
    ) {
      isIndeterminate = true
    }

    return {
      operationId: this.operationId,
      modelId: this.modelId,
      status: this.statusText,
      phase: this.phase,
      sequence: this.sequence,
      ...(totalDownloaded > 0 || canComputeExactPercent
        ? { downloadedBytes: totalDownloaded }
        : {}),
      ...(canComputeExactPercent && totalExpected > 0 ? { totalBytes: totalExpected } : {}),
      ...(progressPercent !== undefined ? { progressPercent } : {}),
      isIndeterminate,
      ...(this.currentDigest ? { currentDigest: this.currentDigest } : {}),
      completedLayers,
      knownLayers: this.layers.size,
      ...(layerDtos.length > 0 ? { layers: layerDtos } : {}),
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      ...(this.monitoringStopped ? { monitoringStopped: true } : {}),
      ...(this.resumableHint ? { resumableHint: this.resumableHint } : {}),
      ...(this.verifiedModel ? { verifiedModel: this.verifiedModel } : {}),
      ...(this.error ? { error: this.error } : {})
    }
  }
}
