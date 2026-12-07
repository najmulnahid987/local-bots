import { randomUUID } from 'node:crypto'
import type {
  OllamaBotReferenceDto,
  OllamaDeletePreflightDto,
  OllamaDeleteResultDto,
  OllamaInstalledModelEntryDto,
  OllamaInstalledModelsListResultDto,
  OllamaModelDetailsResultDto,
  OllamaPullErrorKind,
  OllamaPullPreflightDto,
  OllamaPullProgressDto,
  OllamaPullStartResultDto,
  OllamaStopMonitoringResultDto
} from '../../../shared/ollama-model-management'
import type { ModelDescriptorDto } from '../../../shared/providers'
import type { ProviderError } from '../types'
import { OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from './endpoint-security'
import { ProviderAdapterError, sanitizeOllamaError } from './errors'
import type { HardwareDetectionService } from './hardware-detection-service'
import { LocalModelCatalog } from './local-model-catalog'
import type { OllamaAdapter } from './ollama-adapter'
import { OllamaPullProgressTracker } from './ollama-pull-tracker'
import type { OllamaRuntimeService } from './ollama-runtime-service'

const MAX_RETAINED_OPERATION_HISTORY = 10

export interface OllamaModelManagerServiceOptions {
  readonly adapter: OllamaAdapter
  readonly runtimeService: OllamaRuntimeService
  readonly hardwareService: HardwareDetectionService
  readonly catalog?: LocalModelCatalog
  readonly endpointUrl?: string
  readonly listBotsReferencingModel?: (modelId: string) => readonly OllamaBotReferenceDto[]
  readonly generateOperationId?: () => string
  readonly nowFn?: () => number
}

function mapProviderErrorToPullKind(error: ProviderError): OllamaPullErrorKind {
  switch (error.code) {
    case 'MODEL_NOT_FOUND':
      return 'model_not_found'
    case 'TIMEOUT':
      return 'timeout'
    case 'INVALID_REQUEST':
      return 'invalid_request'
    case 'NETWORK_ERROR':
      return error.message.toLowerCase().includes('not running') ||
        error.message.toLowerCase().includes('refused')
        ? 'server_unavailable'
        : 'network_error'
    case 'SERVER_ERROR': {
      const lower = error.message.toLowerCase()
      if (lower.includes('malformed') || lower.includes('invalid json')) {
        return 'malformed_stream'
      }
      return 'http_error'
    }
    default:
      return 'unknown'
  }
}

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024)
  if (gib >= 10) return `${gib.toFixed(0)} GB`
  if (gib >= 1) return `${gib.toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
}

interface ActivePullOperation {
  readonly tracker: OllamaPullProgressTracker
  readonly controller: AbortController
  readonly promise: Promise<OllamaPullProgressDto>
  readonly listeners: Set<(progress: OllamaPullProgressDto) => void>
}

/**
 * Main-process service managing local Ollama model downloads (`POST /api/pull`),
 * multi-layer progress tracking, post-pull discovery/metadata verification,
 * installed model inspection, and safe Bot-aware model deletion (`DELETE /api/delete`).
 *
 * Cancellation & Lifecycle Invariant:
 * Stopping monitoring aborts only Orbit's local HTTP reader; it never terminates
 * the Ollama server/desktop app or deletes Ollama's partial download blobs.
 */
export class OllamaModelManagerService {
  private readonly adapter: OllamaAdapter
  private readonly runtimeService: OllamaRuntimeService
  private readonly hardwareService: HardwareDetectionService
  private readonly catalog: LocalModelCatalog
  private endpointUrl: string
  private readonly listBotsReferencingModel: (modelId: string) => readonly OllamaBotReferenceDto[]
  private readonly generateOperationId: () => string
  private readonly nowFn: () => number

  private activePull: ActivePullOperation | null = null
  private latestPullSnapshot: OllamaPullProgressDto | null = null
  private readonly completedHistory: OllamaPullProgressDto[] = []

  constructor(options: OllamaModelManagerServiceOptions) {
    this.adapter = options.adapter
    this.runtimeService = options.runtimeService
    this.hardwareService = options.hardwareService
    this.catalog = options.catalog ?? new LocalModelCatalog()
    this.endpointUrl = validateOllamaBaseUrl(options.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    this.listBotsReferencingModel = options.listBotsReferencingModel ?? (() => [])
    this.generateOperationId = options.generateOperationId ?? randomUUID
    this.nowFn = options.nowFn ?? Date.now
  }

  public getEndpointUrl(): string {
    return this.endpointUrl
  }

  public setEndpointUrl(rawEndpointUrl?: string): string {
    this.endpointUrl = validateOllamaBaseUrl(rawEndpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    return this.endpointUrl
  }

  public getPullStatus(): OllamaPullProgressDto | null {
    if (this.activePull) {
      return this.activePull.tracker.getSnapshot()
    }
    return this.latestPullSnapshot
  }

  public getActivePullCompletionPromise(): Promise<OllamaPullProgressDto> | null {
    return this.activePull?.promise ?? null
  }

  /**
   * Evaluates connection state, existing installation status, catalog metadata, and storage safety
   * before initiating a model download. Never initiates a pull automatically.
   */
  public async getPullPreflight(
    modelId: string,
    signal?: AbortSignal
  ): Promise<OllamaPullPreflightDto> {
    const trimmedId = modelId.trim()
    const catalogEntry = this.catalog.findById(trimmedId)
    const warnings: string[] = []
    const blockers: string[] = []

    if (!catalogEntry) {
      blockers.push(
        `Model '${trimmedId}' is not in Orbit's curated catalog. Only vetted catalog models can be pulled through Orbit.`
      )
    }

    const runtimeStatus = await this.runtimeService.detectRuntime(signal)
    const serverConnected = runtimeStatus.classification === 'running'
    if (!serverConnected) {
      blockers.push('Local Ollama server is not connected. Start Ollama first before downloading.')
    }

    let alreadyInstalled = false
    let alreadyInstalledModel: ModelDescriptorDto | undefined

    if (serverConnected) {
      const discovery = await this.runtimeService.connectAndDiscoverModels(signal)
      if (discovery.status === 'ready') {
        const match = discovery.models.find(
          (m) => m.id.trim().toLowerCase() === trimmedId.toLowerCase()
        )
        if (match) {
          alreadyInstalled = true
          alreadyInstalledModel = match
          warnings.push(
            `Model '${match.id}' is already installed on your computer. You can select it without downloading again.`
          )
        }
      } else if (discovery.status !== 'empty') {
        warnings.push(
          discovery.errorMessage ??
            'Could not verify currently installed models before preflight; check Ollama connection.'
        )
      }
    }

    const hardware = await this.hardwareService.detectHardware({
      skipRuntimeProbe: true,
      signal
    })

    const estimatedDownloadBytes = catalogEntry?.official.estimatedDownloadBytes
    const availableStorageBytes = hardware.storage.freeBytes
    let storageSufficient: boolean | null = null

    if (catalogEntry && !alreadyInstalled) {
      const neededBytes = Math.max(
        catalogEntry.estimates.minimumFreeStorageBytes,
        catalogEntry.official.estimatedDownloadBytes * 1.15
      )
      if (typeof availableStorageBytes === 'number') {
        if (availableStorageBytes >= neededBytes) {
          storageSufficient = true
          if (availableStorageBytes < neededBytes * 1.25) {
            warnings.push(
              `Free storage (${formatGiB(availableStorageBytes)}) will be tight after downloading ~${formatGiB(catalogEntry.official.estimatedDownloadBytes)}.`
            )
          }
        } else {
          storageSufficient = false
          blockers.push(
            `Not enough free disk space on ${hardware.storage.locationSummary}: ~${formatGiB(availableStorageBytes)} free, need at least ~${formatGiB(neededBytes)}.`
          )
        }
      } else {
        storageSufficient = null
        warnings.push(
          `Available disk space could not be verified automatically (${hardware.storage.locationSummary}). Ensure at least ~${formatGiB(neededBytes)} is free before downloading.`
        )
      }

      if (typeof hardware.memory.availableBytes === 'number') {
        if (hardware.memory.availableBytes < catalogEntry.estimates.baseRuntimeRamBytes * 0.75) {
          warnings.push(
            `Your currently free RAM (~${formatGiB(hardware.memory.availableBytes)}) is low for running this model; you may need to close background apps when using it.`
          )
        }
      }
    }

    return {
      modelId: catalogEntry?.id ?? trimmedId,
      ...(catalogEntry ? { catalogEntry } : {}),
      alreadyInstalled,
      ...(alreadyInstalledModel ? { alreadyInstalledModel } : {}),
      serverConnected,
      ...(runtimeStatus.serverHealth.version
        ? { serverVersion: runtimeStatus.serverHealth.version }
        : {}),
      ...(typeof estimatedDownloadBytes === 'number' ? { estimatedDownloadBytes } : {}),
      ...(typeof availableStorageBytes === 'number' ? { availableStorageBytes } : {}),
      storageLocationSummary: hardware.storage.locationSummary,
      storageSufficient,
      storageConfidence: hardware.storage.detectionConfidence,
      requiresExplicitApproval: !alreadyInstalled && blockers.length === 0,
      internetRequiredReminder:
        'Downloading this model from the Ollama library requires an active internet connection.',
      warnings,
      blockers
    }
  }

  /**
   * Initiates or retries an approved download from the curated catalog via POST /api/pull.
   * Coalesces repeated requests for the same model and enforces one active download at a time.
   */
  public async startPull(
    modelId: string,
    approved: boolean,
    onProgress?: (progress: OllamaPullProgressDto) => void
  ): Promise<OllamaPullStartResultDto> {
    if (approved !== true) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'Explicit user confirmation is required before downloading a local model.',
        retryable: false
      })
    }

    const trimmedId = modelId.trim()
    const catalogEntry = this.catalog.findById(trimmedId)
    if (!catalogEntry) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: `Model '${trimmedId}' is not permitted because it is not in Orbit's curated catalog.`,
        retryable: false
      })
    }

    // Coalesce duplicate request for the exact same active pull
    if (this.activePull) {
      if (this.activePull.tracker.modelId.toLowerCase() === catalogEntry.id.toLowerCase()) {
        if (onProgress) {
          this.activePull.listeners.add(onProgress)
        }
        return {
          started: true,
          coalesced: true,
          alreadyInstalled: false,
          progress: this.activePull.tracker.getSnapshot()
        }
      }

      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: `Another model download ('${this.activePull.tracker.modelId}') is currently active. Wait for it to finish or stop monitoring before starting another.`,
        retryable: true
      })
    }

    const preflight = await this.getPullPreflight(catalogEntry.id)
    if (preflight.alreadyInstalled && preflight.alreadyInstalledModel) {
      const tracker = new OllamaPullProgressTracker({
        operationId: this.generateOperationId(),
        modelId: catalogEntry.id,
        nowFn: this.nowFn
      })
      const snap = tracker.markVerified(preflight.alreadyInstalledModel)
      this.recordCompletedSnapshot(snap)
      onProgress?.(snap)
      return {
        started: false,
        coalesced: false,
        alreadyInstalled: true,
        progress: snap
      }
    }

    if (preflight.blockers.length > 0) {
      throw new ProviderAdapterError({
        code: preflight.serverConnected ? 'INVALID_REQUEST' : 'NETWORK_ERROR',
        message: preflight.blockers[0],
        retryable: !preflight.serverConnected
      })
    }

    const tracker = new OllamaPullProgressTracker({
      operationId: this.generateOperationId(),
      modelId: catalogEntry.id,
      nowFn: this.nowFn
    })
    const controller = new AbortController()
    const listeners = new Set<(progress: OllamaPullProgressDto) => void>()
    if (onProgress) {
      listeners.add(onProgress)
    }

    const initialSnapshot = tracker.getSnapshot()
    this.latestPullSnapshot = initialSnapshot

    const opPromise = this.executePullOperation(catalogEntry.id, tracker, controller, listeners)
    this.activePull = {
      tracker,
      controller,
      promise: opPromise,
      listeners
    }

    for (const listener of listeners) {
      listener(initialSnapshot)
    }

    return {
      started: true,
      coalesced: false,
      alreadyInstalled: false,
      progress: initialSnapshot
    }
  }

  public async retryPull(
    modelId: string,
    approved: boolean,
    onProgress?: (progress: OllamaPullProgressDto) => void
  ): Promise<OllamaPullStartResultDto> {
    return this.startPull(modelId, approved, onProgress)
  }

  /**
   * Stops Orbit's HTTP stream reader without terminating Ollama or deleting `-partial` blobs.
   * Reports honestly that Ollama itself may continue downloading in the background.
   */
  public stopMonitoringPull(operationId?: string): OllamaStopMonitoringResultDto {
    if (!this.activePull) {
      return {
        stopped: false,
        serverMayContinueInBackground: true,
        message: 'No active model download is currently being monitored.'
      }
    }

    if (operationId && this.activePull.tracker.operationId !== operationId) {
      return {
        stopped: false,
        operationId: this.activePull.tracker.operationId,
        serverMayContinueInBackground: true,
        message: 'The specified download operation is no longer active.'
      }
    }

    const current = this.activePull
    const finalSnapshot = current.tracker.markMonitoringStopped()
    this.recordCompletedSnapshot(finalSnapshot)
    this.activePull = null

    for (const listener of current.listeners) {
      listener(finalSnapshot)
    }

    if (!current.controller.signal.aborted) {
      current.controller.abort('Stopped monitoring Ollama model pull in Orbit.')
    }

    return {
      stopped: true,
      operationId: current.tracker.operationId,
      progress: finalSnapshot,
      serverMayContinueInBackground: true,
      message:
        'Stopped monitoring download progress in Orbit. Ollama may continue downloading in the background; check Refresh or Retry later.'
    }
  }

  private async executePullOperation(
    modelId: string,
    tracker: OllamaPullProgressTracker,
    controller: AbortController,
    listeners: Set<(progress: OllamaPullProgressDto) => void>
  ): Promise<OllamaPullProgressDto> {
    const emit = (snap: OllamaPullProgressDto): void => {
      this.latestPullSnapshot = snap
      for (const listener of listeners) {
        listener(snap)
      }
    }

    try {
      let pullCompletedCleanly = false

      for await (const chunk of this.adapter.pullModelStream(modelId, {
        endpointUrl: this.endpointUrl,
        signal: controller.signal
      })) {
        if (controller.signal.aborted || tracker.isTerminal()) {
          return tracker.getSnapshot()
        }

        if (chunk.type === 'error') {
          const snap = tracker.markFailed({
            code: chunk.error.code,
            message: chunk.error.message,
            retryable: chunk.error.retryable,
            kind: mapProviderErrorToPullKind(chunk.error)
          })
          emit(snap)
          this.recordCompletedSnapshot(snap)
          return snap
        }

        const snap = tracker.applyStreamEvent(chunk.event)
        emit(snap)

        if ((chunk.event.status ?? '').trim().toLowerCase() === 'success') {
          pullCompletedCleanly = true
        }
      }

      if (controller.signal.aborted || tracker.isTerminal()) {
        return tracker.getSnapshot()
      }

      if (!pullCompletedCleanly) {
        const snap = tracker.markFailed({
          code: 'NETWORK_ERROR',
          message: 'Ollama pull stream ended without confirmation.',
          retryable: true,
          kind: 'network_error'
        })
        emit(snap)
        this.recordCompletedSnapshot(snap)
        return snap
      }

      // Mandatory Step 14.4 Verification: Re-discover via /api/tags + /api/show
      const discovery = await this.runtimeService.connectAndDiscoverModels(controller.signal)
      if (discovery.status !== 'ready') {
        const snap = tracker.markVerificationFailed({
          code: 'VERIFICATION_FAILED',
          message:
            discovery.errorMessage ??
            `Pull finished, but '${modelId}' could not be confirmed via Ollama model discovery.`,
          retryable: true,
          kind: 'verification_failed'
        })
        emit(snap)
        this.recordCompletedSnapshot(snap)
        return snap
      }

      const foundModel = discovery.models.find(
        (m) => m.id.trim().toLowerCase() === modelId.trim().toLowerCase()
      )
      if (!foundModel) {
        const snap = tracker.markVerificationFailed({
          code: 'VERIFICATION_FAILED',
          message: `Pull completed, but '${modelId}' did not appear in Ollama's installed model list (/api/tags).`,
          retryable: true,
          kind: 'verification_failed'
        })
        emit(snap)
        this.recordCompletedSnapshot(snap)
        return snap
      }

      try {
        await this.adapter.showModel(foundModel.id, this.endpointUrl, controller.signal)
      } catch (showErr) {
        const sanitized = sanitizeOllamaError(showErr, { modelId: foundModel.id })
        const snap = tracker.markVerificationFailed({
          code: 'VERIFICATION_FAILED',
          message: `Model '${foundModel.id}' appeared in /api/tags, but /api/show metadata verification failed: ${sanitized.message}`,
          retryable: true,
          kind: 'verification_failed'
        })
        emit(snap)
        this.recordCompletedSnapshot(snap)
        return snap
      }

      const verifiedSnap = tracker.markVerified(foundModel)
      emit(verifiedSnap)
      this.recordCompletedSnapshot(verifiedSnap)
      return verifiedSnap
    } catch (err) {
      if (tracker.isTerminal()) {
        return tracker.getSnapshot()
      }
      const sanitized = sanitizeOllamaError(err, { modelId })
      const snap = tracker.markFailed({
        code: sanitized.code,
        message: sanitized.message,
        retryable: sanitized.retryable,
        kind: mapProviderErrorToPullKind(sanitized)
      })
      emit(snap)
      this.recordCompletedSnapshot(snap)
      return snap
    } finally {
      if (this.activePull?.tracker === tracker) {
        this.activePull = null
      }
    }
  }

  private recordCompletedSnapshot(snapshot: OllamaPullProgressDto): void {
    this.latestPullSnapshot = snapshot
    this.completedHistory.push(snapshot)
    if (this.completedHistory.length > MAX_RETAINED_OPERATION_HISTORY) {
      this.completedHistory.shift()
    }
  }

  public async listInstalledModels(
    signal?: AbortSignal
  ): Promise<OllamaInstalledModelsListResultDto> {
    const discovery = await this.runtimeService.connectAndDiscoverModels(signal)
    const activeSnapshot = this.getPullStatus() ?? undefined

    if (
      discovery.status === 'server_unavailable' ||
      discovery.status === 'discovery_failed' ||
      discovery.status === 'malformed_response'
    ) {
      return {
        status: discovery.status,
        endpointUrl: discovery.endpointUrl,
        ...(discovery.serverVersion ? { serverVersion: discovery.serverVersion } : {}),
        models: [],
        ...(activeSnapshot ? { activePull: activeSnapshot } : {}),
        ...(discovery.errorMessage ? { errorMessage: discovery.errorMessage } : {}),
        checkedAt: this.nowFn()
      }
    }

    let runningModels: Awaited<ReturnType<OllamaAdapter['listRunningModels']>> = []
    try {
      runningModels = await this.adapter.listRunningModels(this.endpointUrl, signal)
    } catch {
      // Optional enrichment; installed list does not depend on /api/ps
    }

    const runningByLower = new Map(
      runningModels.flatMap((r) => [
        [r.name.trim().toLowerCase(), r] as const,
        [r.model.trim().toLowerCase(), r] as const
      ])
    )

    const entries: OllamaInstalledModelEntryDto[] = discovery.models.map((model) => {
      const catalogEntry = this.catalog.findById(model.id)
      const running = runningByLower.get(model.id.trim().toLowerCase())
      const referencingBots = this.listBotsReferencingModel(model.id)

      return {
        model,
        ...(catalogEntry ? { friendlyName: catalogEntry.displayName } : {}),
        isCatalogModel: Boolean(catalogEntry),
        isCurrentlyLoaded: Boolean(running),
        ...(typeof running?.sizeVramBytes === 'number'
          ? { loadedSizeVramBytes: running.sizeVramBytes }
          : {}),
        ...(typeof running?.contextLength === 'number'
          ? { loadedContextLength: running.contextLength }
          : {}),
        verifiedMetadata: model.metadataSource === 'local_server',
        referencingBots
      }
    })

    return {
      status: entries.length > 0 ? 'ready' : 'empty',
      endpointUrl: discovery.endpointUrl,
      ...(discovery.serverVersion ? { serverVersion: discovery.serverVersion } : {}),
      models: entries,
      ...(activeSnapshot ? { activePull: activeSnapshot } : {}),
      checkedAt: this.nowFn()
    }
  }

  public async refreshInstalledModels(
    signal?: AbortSignal
  ): Promise<OllamaInstalledModelsListResultDto> {
    return this.listInstalledModels(signal)
  }

  public async getModelDetails(
    modelId: string,
    signal?: AbortSignal
  ): Promise<OllamaModelDetailsResultDto> {
    const trimmed = modelId.trim()
    const list = await this.listInstalledModels(signal)
    const entry = list.models.find((m) => m.model.id.toLowerCase() === trimmed.toLowerCase())

    try {
      const show = await this.adapter.showModel(trimmed, this.endpointUrl, signal)
      if (!entry) {
        return {
          found: false,
          errorMessage: `Model '${trimmed}' was not found in the installed model list.`
        }
      }
      return {
        found: true,
        model: entry,
        ...(show.parameters ? { parameters: show.parameters } : {}),
        ...(show.template ? { template: show.template } : {})
      }
    } catch (err) {
      const sanitized = sanitizeOllamaError(err, { modelId: trimmed })
      return {
        found: Boolean(entry),
        ...(entry ? { model: entry } : {}),
        errorMessage: sanitized.message
      }
    }
  }

  /**
   * Inspects installed status, live `/api/ps` active usage, and referencing Bots
   * before presenting destructive deletion confirmation to the user.
   */
  public async getDeletePreflight(
    modelId: string,
    signal?: AbortSignal
  ): Promise<OllamaDeletePreflightDto> {
    const trimmed = modelId.trim()
    const installedList = await this.listInstalledModels(signal)
    const entry = installedList.models.find(
      (m) => m.model.id.toLowerCase() === trimmed.toLowerCase()
    )
    const referencingBots = this.listBotsReferencingModel(entry?.model.id ?? trimmed)
    const isCurrentlyLoaded = Boolean(entry?.isCurrentlyLoaded)
    const warnings: string[] = []

    warnings.push(
      'Deleting this model removes it from Ollama. You will need to download it again to use it later.'
    )

    if (isCurrentlyLoaded) {
      warnings.push(
        'This model is currently loaded in Ollama memory (/api/ps). Wait for any active chat response to finish before deleting.'
      )
    }

    if (referencingBots.length > 0) {
      warnings.push(
        `${referencingBots.length} Bot${referencingBots.length === 1 ? ' currently uses' : 's currently use'} this model. Deleting it preserves those Bots, their prompts, Knowledge Bases, and chat history, but they will require another installed model before replying.`
      )
    }

    warnings.push(
      'Ollama may share underlying data layers across models, so exact disk space freed cannot be guaranteed.'
    )

    return {
      modelId: entry?.model.id ?? trimmed,
      installed: Boolean(entry),
      ...(entry ? { installedModel: entry.model } : {}),
      isCurrentlyLoaded,
      ...(typeof entry?.loadedSizeVramBytes === 'number'
        ? { loadedSizeVramBytes: entry.loadedSizeVramBytes }
        : {}),
      ...(typeof entry?.loadedContextLength === 'number'
        ? { loadedContextLength: entry.loadedContextLength }
        : {}),
      referencingBots,
      activeExecutionDetected: isCurrentlyLoaded,
      warnings
    }
  }

  /**
   * Executes confirmed deletion via DELETE /api/delete, then verifies removal via `/api/tags`.
   * Preserves all Bot records untouched and refreshes model discovery caches.
   */
  public async deleteModel(
    modelId: string,
    confirmed: boolean,
    signal?: AbortSignal
  ): Promise<OllamaDeleteResultDto> {
    if (confirmed !== true) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'Explicit user confirmation is required before deleting a local model.',
        retryable: false
      })
    }

    const trimmed = modelId.trim()
    const preList = await this.listInstalledModels(signal)
    if (preList.status === 'server_unavailable' || preList.status === 'discovery_failed') {
      throw new ProviderAdapterError({
        code: 'NETWORK_ERROR',
        message:
          preList.errorMessage ?? 'Cannot delete model because Ollama server could not be reached.',
        retryable: true
      })
    }

    const verifiedEntry = preList.models.find(
      (m) => m.model.id.toLowerCase() === trimmed.toLowerCase()
    )
    if (!verifiedEntry) {
      throw new ProviderAdapterError({
        code: 'MODEL_NOT_FOUND',
        message: `Model '${trimmed}' was not found in the current installed Ollama model list.`,
        statusCode: 404,
        retryable: false
      })
    }

    const affectedBots = this.listBotsReferencingModel(verifiedEntry.model.id)
    await this.adapter.deleteModel(verifiedEntry.model.id, this.endpointUrl, signal)

    // Mandatory post-deletion verification: re-query /api/tags and verify model absence
    const postList = await this.listInstalledModels(signal)
    if (
      postList.status === 'server_unavailable' ||
      postList.status === 'discovery_failed' ||
      postList.status === 'malformed_response'
    ) {
      return {
        deleted: true,
        modelId: verifiedEntry.model.id,
        verifiedRemoved: false,
        remainingModels: preList.models.filter(
          (m) => m.model.id.toLowerCase() !== verifiedEntry.model.id.toLowerCase()
        ),
        affectedBots,
        message: `Deletion succeeded on Ollama, but post-deletion model verification failed: ${postList.errorMessage ?? 'server unreachable'}.`,
        errorMessage: postList.errorMessage
      }
    }

    const stillPresent = postList.models.some(
      (m) => m.model.id.toLowerCase() === verifiedEntry.model.id.toLowerCase()
    )

    if (stillPresent) {
      return {
        deleted: false,
        modelId: verifiedEntry.model.id,
        verifiedRemoved: false,
        remainingModels: postList.models,
        affectedBots,
        message: `Ollama accepted DELETE /api/delete, but '${verifiedEntry.model.id}' still appears in the installed model list.`,
        errorMessage: 'Post-deletion verification failed because model still appears installed.'
      }
    }

    return {
      deleted: true,
      modelId: verifiedEntry.model.id,
      verifiedRemoved: true,
      remainingModels: postList.models,
      affectedBots,
      message:
        affectedBots.length > 0
          ? `Deleted '${verifiedEntry.model.id}'. ${affectedBots.length} referencing Bot${affectedBots.length === 1 ? '' : 's'} kept intact and will need another model selected.`
          : `Deleted '${verifiedEntry.model.id}' and verified removal from Ollama.`
    }
  }

  /**
   * Aborts active HTTP monitoring streams cleanly on shutdown without stopping Ollama.
   */
  public dispose(): void {
    if (this.activePull) {
      this.stopMonitoringPull(this.activePull.tracker.operationId)
    }
  }
}
