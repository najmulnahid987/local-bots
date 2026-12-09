import { ReactElement, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type {
  OllamaBotReferenceDto,
  OllamaDeletePreflightDto,
  OllamaDeleteResultDto,
  OllamaInstalledModelEntryDto,
  OllamaInstalledModelsListResultDto,
  OllamaModelDetailsResultDto,
  OllamaPullPreflightDto,
  OllamaPullProgressDto
} from '../../../../shared/ollama-model-management'

export interface OllamaModelManagerPanelProps {
  readonly requestedDownloadModelId?: string | null
  readonly onClearRequestedDownload?: () => void
  readonly onModelsChanged?: () => void
  readonly onSelectInstalledModel?: (modelId: string) => void
  readonly compact?: boolean
  readonly blockDeleteWhenReferenced?: boolean
  readonly refreshTrigger?: number
  readonly onInstalledListUpdated?: (list: OllamaInstalledModelsListResultDto | null) => void
  readonly onPullStateChanged?: (progress: OllamaPullProgressDto | null) => void
  readonly onOpenBotSettings?: (bot: OllamaBotReferenceDto) => void
  readonly onBrowseRecommendations?: () => void
}

function isEmbeddingOnlyEntry(entry: OllamaInstalledModelEntryDto): boolean {
  const m = entry.model
  if (m.capabilities.streaming === false) {
    return true
  }
  const caps = (m.capabilitiesList ?? []).map((c) => c.toLowerCase())
  if (caps.includes('embedding') && !caps.includes('completion')) {
    return true
  }
  if (/(^|[:/_-])embed(ding)?s?([:_-]|$)/i.test(m.id) && !caps.includes('completion')) {
    return true
  }
  return false
}

function getRowCapabilityBadges(entry: OllamaInstalledModelEntryDto): readonly string[] {
  if (isEmbeddingOnlyEntry(entry)) {
    return ['Embeddings only']
  }
  const caps: string[] = ['Chat']
  const listLower = new Set((entry.model.capabilitiesList ?? []).map((c) => c.toLowerCase()))
  const pc = entry.model.providerCapabilities
  if (pc?.tools || entry.model.capabilities.tools || listLower.has('tools')) {
    caps.push('Tools')
  }
  if (pc?.imageInput || entry.model.capabilities.imageInput || listLower.has('vision')) {
    caps.push('Vision')
  }
  if (pc?.reasoning || listLower.has('thinking')) {
    caps.push('Thinking')
  }
  return caps
}

function formatBytes(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return null
  }
  if (bytes === 0) return '0 B'
  const gib = bytes / (1024 * 1024 * 1024)
  if (gib >= 1) {
    return `${gib >= 10 ? gib.toFixed(0) : gib.toFixed(1)} GB`
  }
  const mib = bytes / (1024 * 1024)
  if (mib >= 1) {
    return `${Math.round(mib)} MB`
  }
  const kib = bytes / 1024
  return `${Math.max(1, Math.round(kib))} KB`
}

export function OllamaModelManagerPanel({
  requestedDownloadModelId = null,
  onClearRequestedDownload,
  onModelsChanged,
  onSelectInstalledModel,
  compact = false,
  blockDeleteWhenReferenced = false,
  refreshTrigger = 0,
  onInstalledListUpdated,
  onPullStateChanged,
  onOpenBotSettings,
  onBrowseRecommendations
}: OllamaModelManagerPanelProps): ReactElement {
  const [installedList, setInstalledList] = useState<OllamaInstalledModelsListResultDto | null>(
    null
  )
  const [isLoadingList, setIsLoadingList] = useState<boolean>(true)
  const [listError, setListError] = useState<string | null>(null)

  const [pullProgress, setPullProgress] = useState<OllamaPullProgressDto | null>(null)
  const [pullPreflight, setPullPreflight] = useState<OllamaPullPreflightDto | null>(null)
  const [isLoadingPullPreflight, setIsLoadingPullPreflight] = useState<boolean>(false)
  const [isSubmittingPull, setIsSubmittingPull] = useState<boolean>(false)

  const [deletePreflight, setDeletePreflight] = useState<OllamaDeletePreflightDto | null>(null)
  const [isLoadingDeletePreflight, setIsLoadingDeletePreflight] = useState<boolean>(false)
  const [isDeleting, setIsDeleting] = useState<boolean>(false)
  const [lastDeleteResult, setLastDeleteResult] = useState<OllamaDeleteResultDto | null>(null)

  const [expandedDetailsId, setExpandedDetailsId] = useState<string | null>(null)
  const [detailsByModelId, setDetailsByModelId] = useState<
    Record<string, OllamaModelDetailsResultDto>
  >({})
  const [actionError, setActionError] = useState<string | null>(null)

  const isMountedRef = useRef<boolean>(true)
  const lastCompletedOpRef = useRef<string | null>(null)
  const lastRefreshTriggerRef = useRef<number>(refreshTrigger)

  const fetchInstalledModels = useCallback(
    async (isRefresh = false): Promise<void> => {
      const modelsApi = window.api?.ollamaModels
      if (!modelsApi) {
        setListError('Ollama model management bridge is unavailable.')
        setIsLoadingList(false)
        onInstalledListUpdated?.(null)
        return
      }
      setIsLoadingList(true)
      setListError(null)
      try {
        const res = isRefresh
          ? await modelsApi.refreshInstalledModels()
          : await modelsApi.listInstalledModels()
        if (!isMountedRef.current) return
        setInstalledList(res)
        onInstalledListUpdated?.(res)
        if (res.activePull) {
          setPullProgress(res.activePull)
          onPullStateChanged?.(res.activePull)
        }
      } catch (err: unknown) {
        if (!isMountedRef.current) return
        setListError(err instanceof Error ? err.message : 'Failed to inspect installed models.')
        onInstalledListUpdated?.(null)
      } finally {
        if (isMountedRef.current) {
          setIsLoadingList(false)
        }
      }
    },
    [onInstalledListUpdated, onPullStateChanged]
  )

  useEffect(() => {
    isMountedRef.current = true
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi) {
      return
    }

    let unsubscribe: (() => void) | undefined
    if (typeof modelsApi.onPullProgress === 'function') {
      unsubscribe = modelsApi.onPullProgress((progress) => {
        if (!isMountedRef.current) return
        setPullProgress(progress)
        onPullStateChanged?.(progress)
        if (progress.phase === 'completed' && lastCompletedOpRef.current !== progress.operationId) {
          lastCompletedOpRef.current = progress.operationId
          void fetchInstalledModels(true)
          onModelsChanged?.()
        }
      })
    }

    void (async () => {
      try {
        const [listRes, activeSnap] = await Promise.all([
          modelsApi.listInstalledModels(),
          typeof modelsApi.getPullStatus === 'function'
            ? modelsApi.getPullStatus()
            : Promise.resolve(null)
        ])
        if (!isMountedRef.current) return
        setInstalledList(listRes)
        onInstalledListUpdated?.(listRes)
        if (activeSnap) {
          setPullProgress(activeSnap)
          onPullStateChanged?.(activeSnap)
        } else if (listRes.activePull) {
          setPullProgress(listRes.activePull)
          onPullStateChanged?.(listRes.activePull)
        }
      } catch (err: unknown) {
        if (!isMountedRef.current) return
        setListError(err instanceof Error ? err.message : 'Failed to load installed models.')
        onInstalledListUpdated?.(null)
      } finally {
        if (isMountedRef.current) {
          setIsLoadingList(false)
        }
      }
    })()

    return () => {
      isMountedRef.current = false
      unsubscribe?.()
    }
  }, [fetchInstalledModels, onInstalledListUpdated, onModelsChanged, onPullStateChanged])

  useEffect(() => {
    if (refreshTrigger !== lastRefreshTriggerRef.current) {
      lastRefreshTriggerRef.current = refreshTrigger
      void Promise.resolve().then(() => {
        if (isMountedRef.current) {
          void fetchInstalledModels(true)
        }
      })
    }
  }, [refreshTrigger, fetchInstalledModels])

  // Open Pull Preflight dialog whenever a parent component requests a catalog model download
  useEffect(() => {
    if (!requestedDownloadModelId) return
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi) return

    let cancelled = false
    void (async () => {
      try {
        const preflight = await modelsApi.getPullPreflight(requestedDownloadModelId)
        if (!cancelled && isMountedRef.current) {
          setPullPreflight(preflight)
          setActionError(null)
        }
      } catch (err: unknown) {
        if (!cancelled && isMountedRef.current) {
          setActionError(err instanceof Error ? err.message : 'Failed to prepare model download.')
        }
      } finally {
        if (!cancelled && isMountedRef.current) {
          setIsLoadingPullPreflight(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [requestedDownloadModelId])

  const handleClosePullDialog = (): void => {
    if (isSubmittingPull) return
    setPullPreflight(null)
    setIsLoadingPullPreflight(false)
    onClearRequestedDownload?.()
  }

  const handleConfirmDownload = async (): Promise<void> => {
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi || !pullPreflight || isSubmittingPull) return

    setIsSubmittingPull(true)
    setActionError(null)
    try {
      const result = await modelsApi.pullModel(pullPreflight.modelId, true)
      if (!isMountedRef.current) return
      setPullProgress(result.progress)
      onPullStateChanged?.(result.progress)
      setPullPreflight(null)
      onClearRequestedDownload?.()
      if (result.alreadyInstalled || result.progress.phase === 'completed') {
        void fetchInstalledModels(true)
        onModelsChanged?.()
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setActionError(err instanceof Error ? err.message : 'Failed to start model download.')
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingPull(false)
      }
    }
  }

  const handleStopMonitoring = async (): Promise<void> => {
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi || !pullProgress) return
    setActionError(null)
    try {
      const res = await modelsApi.stopPullMonitoring(pullProgress.operationId)
      if (!isMountedRef.current) return
      if (res.progress) {
        setPullProgress(res.progress)
        onPullStateChanged?.(res.progress)
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setActionError(err instanceof Error ? err.message : 'Failed to stop monitoring.')
    }
  }

  const handleRetryPull = async (modelId: string): Promise<void> => {
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi || isSubmittingPull) return
    setIsSubmittingPull(true)
    setActionError(null)
    try {
      const result = await modelsApi.retryPull(modelId, true)
      if (!isMountedRef.current) return
      setPullProgress(result.progress)
      onPullStateChanged?.(result.progress)
      if (result.alreadyInstalled || result.progress.phase === 'completed') {
        void fetchInstalledModels(true)
        onModelsChanged?.()
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setActionError(err instanceof Error ? err.message : 'Failed to retry model download.')
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingPull(false)
      }
    }
  }

  const handleOpenDeletePreflight = async (modelId: string): Promise<void> => {
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi || isLoadingDeletePreflight) return
    setIsLoadingDeletePreflight(true)
    setActionError(null)
    try {
      const preflight = await modelsApi.getDeletePreflight(modelId)
      if (!isMountedRef.current) return
      setDeletePreflight(preflight)
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setActionError(
        err instanceof Error ? err.message : 'Failed to inspect model before deletion.'
      )
    } finally {
      if (isMountedRef.current) {
        setIsLoadingDeletePreflight(false)
      }
    }
  }

  const handleConfirmDelete = async (): Promise<void> => {
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi || !deletePreflight || isDeleting) return
    setIsDeleting(true)
    setActionError(null)
    try {
      const result = await modelsApi.deleteModel(deletePreflight.modelId, true)
      if (!isMountedRef.current) return
      setLastDeleteResult(result)
      setDeletePreflight(null)
      if (result.deleted) {
        await fetchInstalledModels(true)
        onModelsChanged?.()
      } else {
        setActionError(result.errorMessage ?? result.message)
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setActionError(err instanceof Error ? err.message : 'Failed to delete local model.')
    } finally {
      if (isMountedRef.current) {
        setIsDeleting(false)
      }
    }
  }

  const handleToggleDetails = async (entry: OllamaInstalledModelEntryDto): Promise<void> => {
    const modelId = entry.model.id
    if (expandedDetailsId === modelId) {
      setExpandedDetailsId(null)
      return
    }
    setExpandedDetailsId(modelId)
    const modelsApi = window.api?.ollamaModels
    if (!modelsApi || detailsByModelId[modelId]) return
    try {
      const details = await modelsApi.getModelDetails(modelId)
      if (!isMountedRef.current) return
      setDetailsByModelId((prev) => ({ ...prev, [modelId]: details }))
    } catch {
      // Keep inline descriptor visible even if /api/show details fail
    }
  }

  const isPullActive =
    pullProgress !== null &&
    [
      'preparing',
      'pulling_manifest',
      'downloading',
      'verifying',
      'writing_manifest',
      'cleaning'
    ].includes(pullProgress.phase)

  const canRetryPull =
    pullProgress !== null &&
    (pullProgress.phase === 'failed' ||
      pullProgress.phase === 'interrupted' ||
      pullProgress.phase === 'verification_failed')

  return (
    <div
      style={{
        marginTop: compact ? '10px' : '14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px'
      }}
      data-testid="ollama-model-manager-panel"
    >
      {actionError && (
        <div
          className="section-alert section-alert-error"
          role="alert"
          data-testid="model-manager-action-error"
        >
          <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
          <div className="alert-body">
            <span>{actionError}</span>
          </div>
        </div>
      )}

      {lastDeleteResult && (
        <div
          className="privacy-callout-card"
          style={{ padding: '8px 12px', marginTop: 0 }}
          role="status"
          data-testid="model-delete-result-banner"
        >
          <Info size={14} className="inline-icon text-accent" aria-hidden="true" />{' '}
          <span style={{ fontSize: '12.5px' }}>{lastDeleteResult.message}</span>
        </div>
      )}

      {/* Pull Preflight / Download Confirmation Dialog */}
      {(isLoadingPullPreflight || pullPreflight) && (
        <div
          className="privacy-callout-card"
          style={{
            padding: '12px',
            marginTop: 0,
            border: '1.5px solid var(--accent-primary, #6366f1)'
          }}
          role="dialog"
          aria-modal="false"
          aria-label="Confirm local model download"
          data-testid="pull-confirmation-dialog"
        >
          {isLoadingPullPreflight && !pullPreflight ? (
            <div className="section-loading-state">
              <Loader2 size={15} className="spinner inline-icon text-accent" aria-hidden="true" />
              <span>Checking disk space and model requirements...</span>
            </div>
          ) : (
            pullPreflight && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: '6px'
                  }}
                >
                  <strong style={{ fontSize: '14px' }}>
                    {pullPreflight.alreadyInstalled
                      ? `${pullPreflight.catalogEntry?.displayName ?? pullPreflight.modelId} is already installed`
                      : `Download ${pullPreflight.catalogEntry?.displayName ?? pullPreflight.modelId}?`}
                  </strong>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleClosePullDialog}
                    aria-label="Close download confirmation"
                    data-testid="btn-close-pull-dialog"
                  >
                    <X size={13} />
                  </button>
                </div>

                <div
                  className="settings-metadata-list"
                  style={{ fontSize: '12.5px', marginBottom: '8px' }}
                >
                  <div className="settings-metadata-row">
                    <span className="settings-metadata-key">Estimated download size</span>
                    <span className="settings-metadata-val">
                      {formatBytes(pullPreflight.estimatedDownloadBytes) ?? 'Unknown'}
                    </span>
                  </div>
                  <div className="settings-metadata-row">
                    <span className="settings-metadata-key">Available model storage</span>
                    <span className="settings-metadata-val">
                      {formatBytes(pullPreflight.availableStorageBytes)
                        ? `${formatBytes(pullPreflight.availableStorageBytes)} free (${pullPreflight.storageLocationSummary ?? 'Local storage'})`
                        : (pullPreflight.storageLocationSummary ?? 'Unknown')}
                    </span>
                  </div>
                </div>

                <details style={{ marginBottom: '8px', fontSize: '12px' }}>
                  <summary style={{ cursor: 'pointer', opacity: 0.85 }}>Technical details</summary>
                  <div style={{ marginTop: '4px', opacity: 0.85 }}>
                    Exact Ollama model ID: <code>{pullPreflight.modelId}</code>
                    {pullPreflight.serverVersion ? ` · Server v${pullPreflight.serverVersion}` : ''}
                  </div>
                </details>

                <p className="form-helper" style={{ margin: '0 0 8px 0' }}>
                  {pullPreflight.internetRequiredReminder}
                </p>

                {pullPreflight.warnings.length > 0 && (
                  <ul style={{ margin: '0 0 8px 16px', fontSize: '12px' }}>
                    {pullPreflight.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}

                {pullPreflight.blockers.length > 0 && (
                  <div
                    className="section-alert section-alert-error"
                    role="alert"
                    style={{ marginBottom: '8px' }}
                  >
                    <AlertCircle size={15} className="alert-icon" aria-hidden="true" />
                    <div className="alert-body">
                      <span>{pullPreflight.blockers[0]}</span>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {pullPreflight.alreadyInstalled ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onSelectInstalledModel?.(pullPreflight.modelId)
                        handleClosePullDialog()
                      }}
                      data-testid="btn-use-already-installed"
                    >
                      Use installed model
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={pullPreflight.blockers.length > 0 || isSubmittingPull}
                      onClick={() => void handleConfirmDownload()}
                      data-testid="btn-confirm-pull-download"
                    >
                      {isSubmittingPull ? (
                        <>
                          <Loader2 size={13} className="spinner inline-icon" aria-hidden="true" />
                          Starting download...
                        </>
                      ) : (
                        <>
                          <Download size={13} className="inline-icon" aria-hidden="true" />
                          Approve &amp; Download
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isSubmittingPull}
                    onClick={handleClosePullDialog}
                    data-testid="btn-cancel-pull-dialog"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )
          )}
        </div>
      )}

      {/* Active / Recent Download Progress & Verified Completion Section */}
      {pullProgress && (
        <div
          className="privacy-callout-card"
          style={{ padding: '12px', marginTop: 0 }}
          role="region"
          aria-live="polite"
          aria-label="Model download progress"
          data-testid="pull-progress-card"
        >
          {pullProgress.phase === 'completed' ? (
            <div data-testid="pull-completed-state">
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}
              >
                <CheckCircle2 size={16} className="text-accent" aria-hidden="true" />
                <strong style={{ fontSize: '14px' }}>Your AI model is ready</strong>
                <span className="status-badge status-badge-active">Installed and verified</span>
              </div>
              <p className="privacy-block-text" style={{ margin: '0 0 8px 0', fontSize: '12.5px' }}>
                Model: <code>{pullProgress.verifiedModel?.id ?? pullProgress.modelId}</code>
                {formatBytes(pullProgress.verifiedModel?.sizeBytes)
                  ? ` · ${formatBytes(pullProgress.verifiedModel?.sizeBytes)}`
                  : ''}
              </p>
              {onSelectInstalledModel && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    onSelectInstalledModel(pullProgress.verifiedModel?.id ?? pullProgress.modelId)
                  }
                  data-testid="btn-select-verified-model"
                >
                  Use {pullProgress.verifiedModel?.id ?? pullProgress.modelId}
                </button>
              )}
            </div>
          ) : (
            <div>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  marginBottom: '6px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {isPullActive ? (
                    <Loader2 size={16} className="spinner text-accent" aria-hidden="true" />
                  ) : (
                    <AlertCircle size={16} className="text-accent" aria-hidden="true" />
                  )}
                  <strong style={{ fontSize: '14px' }}>
                    {isPullActive
                      ? 'Downloading your AI model'
                      : pullProgress.phase === 'interrupted'
                        ? 'Download monitoring stopped'
                        : 'Download did not complete'}
                  </strong>
                </div>
                <span className="status-badge status-badge-neutral">{pullProgress.phase}</span>
              </div>

              <div
                className="settings-metadata-list"
                style={{ fontSize: '12.5px', marginBottom: '8px' }}
              >
                <div className="settings-metadata-row">
                  <span className="settings-metadata-key">Selected model</span>
                  <span className="settings-metadata-val">
                    <code>{pullProgress.modelId}</code>
                  </span>
                </div>
                <div className="settings-metadata-row">
                  <span className="settings-metadata-key">Current status</span>
                  <span className="settings-metadata-val" data-testid="pull-status-text">
                    {pullProgress.status}
                  </span>
                </div>
                <div className="settings-metadata-row">
                  <span className="settings-metadata-key">Progress</span>
                  <span className="settings-metadata-val" data-testid="pull-progress-percent">
                    {pullProgress.isIndeterminate || pullProgress.progressPercent === undefined
                      ? 'Calculating size...'
                      : `${pullProgress.progressPercent}%`}
                  </span>
                </div>
                {(pullProgress.downloadedBytes !== undefined ||
                  pullProgress.totalBytes !== undefined) && (
                  <div className="settings-metadata-row">
                    <span className="settings-metadata-key">Transferred</span>
                    <span className="settings-metadata-val">
                      {formatBytes(pullProgress.downloadedBytes) ?? '0 B'}
                      {pullProgress.totalBytes !== undefined
                        ? ` / ${formatBytes(pullProgress.totalBytes)}`
                        : ' (total size pending)'}
                    </span>
                  </div>
                )}
              </div>

              {/* Accessible progressbar */}
              {isPullActive && (
                <div
                  role="progressbar"
                  aria-label={`Download progress for ${pullProgress.modelId}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={
                    pullProgress.isIndeterminate ? undefined : pullProgress.progressPercent
                  }
                  style={{
                    width: '100%',
                    height: '6px',
                    borderRadius: '999px',
                    background: 'rgba(128, 128, 128, 0.25)',
                    overflow: 'hidden',
                    marginBottom: '8px'
                  }}
                  data-testid="pull-progressbar"
                >
                  <div
                    style={{
                      width: pullProgress.isIndeterminate
                        ? '35%'
                        : `${pullProgress.progressPercent ?? 0}%`,
                      height: '100%',
                      background: 'var(--accent-primary, #6366f1)',
                      transition: 'width 150ms ease'
                    }}
                  />
                </div>
              )}

              {pullProgress.resumableHint && (
                <p className="form-helper" style={{ margin: '0 0 8px 0' }}>
                  {pullProgress.resumableHint}
                </p>
              )}

              {pullProgress.error && (
                <p
                  className="form-helper"
                  role="alert"
                  style={{ margin: '0 0 8px 0' }}
                  data-testid="pull-error-message"
                >
                  {pullProgress.error.message}
                </p>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {isPullActive && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleStopMonitoring()}
                    data-testid="btn-stop-monitoring-pull"
                  >
                    <Square size={13} className="inline-icon" aria-hidden="true" />
                    Stop monitoring
                  </button>
                )}
                {canRetryPull && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={isSubmittingPull}
                    onClick={() => void handleRetryPull(pullProgress.modelId)}
                    data-testid="btn-retry-pull"
                  >
                    <RotateCcw size={13} className="inline-icon" aria-hidden="true" />
                    Retry download
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {(isLoadingDeletePreflight || deletePreflight) && (
        <div
          className="privacy-callout-card"
          style={{
            padding: '12px',
            marginTop: 0,
            border: '1.5px solid var(--danger-color, #ef4444)'
          }}
          role="dialog"
          aria-modal="false"
          aria-label="Confirm local model deletion"
          data-testid="delete-confirmation-dialog"
        >
          {isLoadingDeletePreflight && !deletePreflight ? (
            <div className="section-loading-state">
              <Loader2 size={15} className="spinner inline-icon text-accent" aria-hidden="true" />
              <span>Checking model usage across Bots and memory...</span>
            </div>
          ) : (
            deletePreflight && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: '6px'
                  }}
                >
                  <strong style={{ fontSize: '14px' }}>
                    Delete <code>{deletePreflight.modelId}</code>?
                  </strong>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isDeleting}
                    onClick={() => setDeletePreflight(null)}
                    aria-label="Close deletion confirmation"
                  >
                    <X size={13} />
                  </button>
                </div>

                {deletePreflight.installedModel?.sizeBytes && (
                  <p className="form-helper" style={{ margin: '0 0 6px 0' }}>
                    Reported size: {formatBytes(deletePreflight.installedModel.sizeBytes)}
                  </p>
                )}

                <ul style={{ margin: '0 0 8px 16px', fontSize: '12px' }}>
                  {deletePreflight.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>

                {deletePreflight.referencingBots.length > 0 && (
                  <div
                    className="privacy-callout-card"
                    style={{ padding: '8px 10px', marginBottom: '8px', fontSize: '12px' }}
                    data-testid="delete-affected-bots-warning"
                  >
                    <strong>
                      {blockDeleteWhenReferenced
                        ? 'Deletion blocked — Bots currently reference this model:'
                        : 'Affected Bots (configurations preserved):'}
                    </strong>
                    <ul style={{ margin: '4px 0 6px 16px' }}>
                      {deletePreflight.referencingBots.map((bot) => (
                        <li key={bot.botId}>
                          {bot.botName}
                          {bot.knowledgeBaseName ? ` (${bot.knowledgeBaseName})` : ''}
                          {onOpenBotSettings && (
                            <>
                              {' '}
                              <button
                                type="button"
                                className="btn-link"
                                onClick={() => onOpenBotSettings(bot)}
                                data-testid={`btn-open-dependent-bot-${bot.botId}`}
                              >
                                Configure Bot
                              </button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    {blockDeleteWhenReferenced && (
                      <p className="form-helper" style={{ margin: 0 }}>
                        Switch these Bots to another installed model or Cloud provider first, then
                        refresh dependencies to allow deletion.
                      </p>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={
                      isDeleting ||
                      !deletePreflight.installed ||
                      (blockDeleteWhenReferenced && deletePreflight.referencingBots.length > 0)
                    }
                    onClick={() => void handleConfirmDelete()}
                    data-testid="btn-confirm-delete-model"
                  >
                    {isDeleting ? (
                      <>
                        <Loader2 size={13} className="spinner inline-icon" aria-hidden="true" />
                        Deleting...
                      </>
                    ) : (
                      <>
                        <Trash2 size={13} className="inline-icon" aria-hidden="true" />
                        Confirm Delete
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isDeleting || isLoadingDeletePreflight}
                    onClick={() => void handleOpenDeletePreflight(deletePreflight.modelId)}
                    data-testid="btn-refresh-delete-dependencies"
                  >
                    <RefreshCw
                      size={13}
                      className={isLoadingDeletePreflight ? 'spinner inline-icon' : 'inline-icon'}
                      aria-hidden="true"
                    />
                    Refresh dependencies
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isDeleting}
                    onClick={() => setDeletePreflight(null)}
                    data-testid="btn-cancel-delete-dialog"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )
          )}
        </div>
      )}

      {/* B. Live Installed Models Management */}
      <section
        aria-labelledby="installed-models-mgr-heading"
        data-testid="installed-models-manager-section"
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            marginBottom: '6px'
          }}
        >
          <div>
            <h4 id="installed-models-mgr-heading" style={{ margin: 0, fontSize: '14px' }}>
              Installed models
            </h4>
            <p className="form-helper" style={{ margin: '2px 0 0 0' }}>
              Live model list retrieved from your local Ollama server (including models added
              outside Orbit).
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isLoadingList}
            onClick={() => void fetchInstalledModels(true)}
            data-testid="btn-refresh-installed-models"
          >
            <RefreshCw
              size={13}
              className={isLoadingList ? 'spinner inline-icon' : 'inline-icon'}
              aria-hidden="true"
            />
            Refresh installed
          </button>
        </div>

        {isLoadingList && !installedList && (
          <div
            className="section-loading-state"
            role="status"
            data-testid="installed-models-loading"
          >
            <Loader2 size={15} className="spinner inline-icon text-accent" aria-hidden="true" />
            <span>Loading installed Ollama models...</span>
          </div>
        )}

        {(listError ||
          (installedList &&
            (installedList.status === 'server_unavailable' ||
              installedList.status === 'discovery_failed' ||
              installedList.status === 'malformed_response'))) && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            data-testid="installed-models-error"
          >
            <AlertCircle size={15} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <span>
                {listError ??
                  installedList?.errorMessage ??
                  'Failed to retrieve installed models from Ollama.'}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm retry-btn"
                onClick={() => void fetchInstalledModels(true)}
                data-testid="btn-retry-installed-models"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {installedList?.status === 'empty' && (
          <div
            className="privacy-callout-card"
            style={{ padding: '10px 12px', marginTop: 0 }}
            data-testid="installed-models-empty"
          >
            <p
              className="form-helper"
              style={{ margin: onBrowseRecommendations ? '0 0 8px 0' : 0 }}
            >
              Ollama is running, but no local models are installed yet. Review hardware-matched
              recommendations below to download a model.
            </p>
            {onBrowseRecommendations && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onBrowseRecommendations}
                data-testid="btn-empty-browse-recommendations"
              >
                <Download size={13} className="inline-icon" aria-hidden="true" />
                Install Recommended Model
              </button>
            )}
          </div>
        )}

        {installedList?.status === 'ready' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {installedList.models.map((entry) => {
              const sizeStr = formatBytes(entry.model.sizeBytes)
              const isExpanded = expandedDetailsId === entry.model.id
              const details = detailsByModelId[entry.model.id]
              const capBadges = getRowCapabilityBadges(entry)
              const embeddingOnly = isEmbeddingOnlyEntry(entry)
              return (
                <div
                  key={entry.model.id}
                  className="privacy-callout-card"
                  style={{ padding: '10px 12px', marginTop: 0 }}
                  data-testid={`installed-model-row-${entry.model.id}`}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      marginBottom: '4px'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: '6px'
                      }}
                    >
                      <strong style={{ fontSize: '13.5px', wordBreak: 'break-word' }}>
                        {entry.friendlyName ?? entry.model.displayName ?? entry.model.id}
                      </strong>
                      <code style={{ wordBreak: 'break-all' }}>{entry.model.id}</code>
                      {sizeStr && (
                        <span className="status-badge status-badge-neutral">{sizeStr}</span>
                      )}
                      {capBadges.map((cap) => (
                        <span
                          key={cap}
                          className={
                            embeddingOnly
                              ? 'status-badge status-badge-neutral'
                              : 'status-badge status-badge-active'
                          }
                        >
                          {cap}
                        </span>
                      ))}
                      {entry.isCurrentlyLoaded && (
                        <span className="status-badge status-badge-active">Loaded in memory</span>
                      )}
                      {entry.verifiedMetadata && (
                        <span className="status-badge status-badge-active">Verified</span>
                      )}
                      {!entry.isCatalogModel && (
                        <span className="status-badge status-badge-neutral">Custom / External</span>
                      )}
                    </div>
                  </div>

                  <div className="form-helper" style={{ margin: '0 0 6px 0' }}>
                    {[entry.model.family, entry.model.parameterSize, entry.model.quantizationLevel]
                      .filter(Boolean)
                      .join(' · ') || 'Local Ollama model'}
                    {entry.referencingBots.length > 0 &&
                      ` · Used by ${entry.referencingBots.length} Bot${entry.referencingBots.length === 1 ? '' : 's'}`}
                  </div>

                  {isExpanded && (
                    <div
                      style={{
                        marginBottom: '8px',
                        padding: '6px 8px',
                        fontSize: '12px',
                        background: 'rgba(128,128,128,0.08)',
                        borderRadius: '6px'
                      }}
                      data-testid={`installed-model-details-${entry.model.id}`}
                    >
                      <div>
                        Context window: {entry.model.contextWindow?.inputTokens ?? 'Unknown'}
                      </div>
                      {embeddingOnly && (
                        <div>
                          Purpose: Restricted to text embeddings (cannot be assigned to Chat/Agent
                          Bots).
                        </div>
                      )}
                      {details?.parameters && <div>Parameters: {details.parameters}</div>}
                      {entry.referencingBots.length > 0 && (
                        <div>
                          Assigned Bots:{' '}
                          {entry.referencingBots.map((b, idx) => (
                            <span key={b.botId}>
                              {idx > 0 ? ', ' : ''}
                              {onOpenBotSettings ? (
                                <button
                                  type="button"
                                  className="btn-link"
                                  onClick={() => onOpenBotSettings(b)}
                                  data-testid={`btn-details-open-bot-${b.botId}`}
                                >
                                  {b.botName}
                                </button>
                              ) : (
                                b.botName
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {onSelectInstalledModel && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => onSelectInstalledModel(entry.model.id)}
                        data-testid={`btn-use-installed-${entry.model.id}`}
                      >
                        Select model
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-expanded={isExpanded}
                      onClick={() => void handleToggleDetails(entry)}
                      data-testid={`btn-details-installed-${entry.model.id}`}
                    >
                      {isExpanded ? 'Hide details' : 'View details'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-outline btn-sm"
                      disabled={isDeleting || isLoadingDeletePreflight}
                      onClick={() => void handleOpenDeletePreflight(entry.model.id)}
                      data-testid={`btn-delete-installed-${entry.model.id}`}
                    >
                      <Trash2 size={13} className="inline-icon" aria-hidden="true" />
                      Delete
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
