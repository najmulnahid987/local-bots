import { ReactElement, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  HelpCircle,
  Loader2,
  Play,
  RefreshCw,
  Server
} from 'lucide-react'
import type {
  OllamaModelDiscoveryResultDto,
  OllamaRuntimeStatusDto,
  OllamaStartupPhase
} from '../../../../shared/ollama-runtime'
import type { LocalModelRecommendationsResultDto } from '../../../../shared/ollama-recommendations'
import {
  OllamaRecommendationsPanel,
  type SelectedLocalModelChoice
} from './OllamaRecommendationsPanel'
import { OllamaModelManagerPanel } from './OllamaModelManagerPanel'

export interface OllamaSetupGuideProps {
  readonly autoCheckOnMount?: boolean
  readonly compact?: boolean
  readonly initialShowRecommendations?: boolean
  readonly initialShowModelManager?: boolean
  readonly onContinue?: (discovery: OllamaModelDiscoveryResultDto) => void
  readonly onViewInstalledModels?: (discovery: OllamaModelDiscoveryResultDto) => void
  readonly onSelectModel?: (choice: SelectedLocalModelChoice) => void
}

function formatModelBytes(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return null
  }
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`
  }
  const mb = bytes / (1024 * 1024)
  return `${Math.max(1, Math.round(mb))} MB`
}

function formatStartupPhaseLabel(phase: OllamaStartupPhase): string {
  switch (phase) {
    case 'checking_installation':
      return 'Checking installation'
    case 'ollama_detected':
      return 'Ollama detected'
    case 'starting_ollama':
      return 'Starting Ollama'
    case 'waiting_for_local_server':
      return 'Waiting for local server'
    case 'connecting':
      return 'Connecting'
    case 'connected':
      return 'Connected'
    case 'startup_failed':
      return 'Startup failed'
    case 'ollama_unavailable':
      return 'Ollama unavailable'
    default:
      return 'Ready'
  }
}

export function OllamaSetupGuide({
  autoCheckOnMount = true,
  compact = false,
  initialShowRecommendations = false,
  initialShowModelManager = false,
  onContinue,
  onViewInstalledModels,
  onSelectModel
}: OllamaSetupGuideProps): ReactElement {
  const [status, setStatus] = useState<OllamaRuntimeStatusDto | null>(null)
  const [isChecking, setIsChecking] = useState<boolean>(autoCheckOnMount)
  const [isStarting, setIsStarting] = useState<boolean>(false)
  const [isDiscovering, setIsDiscovering] = useState<boolean>(false)
  const [discovery, setDiscovery] = useState<OllamaModelDiscoveryResultDto | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [showTroubleshooting, setShowTroubleshooting] = useState<boolean>(false)
  const [downloadOpenedNotice, setDownloadOpenedNotice] = useState<boolean>(false)
  const [showRecommendations, setShowRecommendations] = useState<boolean>(
    initialShowRecommendations
  )
  const [showModelManager, setShowModelManager] = useState<boolean>(initialShowModelManager)
  const [requestedDownloadModelId, setRequestedDownloadModelId] = useState<string | null>(null)
  const [recommendationsData, setRecommendationsData] =
    useState<LocalModelRecommendationsResultDto | null>(null)
  const [isLoadingRecommendations, setIsLoadingRecommendations] = useState<boolean>(
    initialShowRecommendations
  )
  const [recommendationsError, setRecommendationsError] = useState<string | null>(null)
  const [selectedModelChoice, setSelectedModelChoice] = useState<SelectedLocalModelChoice | null>(
    null
  )
  const isMountedRef = useRef<boolean>(true)

  const runDetection = useCallback(async (): Promise<void> => {
    if (!window.api?.ollamaRuntime) {
      setErrorMessage('Ollama runtime bridge is unavailable in this window.')
      setIsChecking(false)
      return
    }

    setIsChecking(true)
    setErrorMessage(null)

    try {
      const detected = await window.api.ollamaRuntime.detectRuntime()
      if (!isMountedRef.current) return
      setStatus(detected)
      if (detected.classification !== 'running') {
        setDiscovery(null)
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to check local Ollama runtime status.'
      )
    } finally {
      if (isMountedRef.current) {
        setIsChecking(false)
      }
    }
  }, [])

  useEffect(() => {
    isMountedRef.current = true
    let unsubscribe: (() => void) | undefined

    if (window.api?.ollamaRuntime?.onStartupProgress) {
      unsubscribe = window.api.ollamaRuntime.onStartupProgress((progressStatus) => {
        if (isMountedRef.current) {
          setStatus(progressStatus)
        }
      })
    }

    if (autoCheckOnMount) {
      void (async () => {
        if (!window.api?.ollamaRuntime) {
          if (isMountedRef.current) {
            setErrorMessage('Ollama runtime bridge is unavailable in this window.')
            setIsChecking(false)
          }
          return
        }
        try {
          const detected = await window.api.ollamaRuntime.detectRuntime()
          if (!isMountedRef.current) return
          setStatus(detected)
          if (detected.classification !== 'running') {
            setDiscovery(null)
          }
        } catch (err: unknown) {
          if (!isMountedRef.current) return
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to check local Ollama runtime status.'
          )
        } finally {
          if (isMountedRef.current) {
            setIsChecking(false)
          }
        }
      })()
    }

    return () => {
      isMountedRef.current = false
      unsubscribe?.()
    }
  }, [autoCheckOnMount])

  const handleOpenDownload = async (): Promise<void> => {
    if (!window.api?.ollamaRuntime) return
    setErrorMessage(null)
    try {
      const result = await window.api.ollamaRuntime.openDownloadPage()
      if (!isMountedRef.current) return
      if (result.opened) {
        setDownloadOpenedNotice(true)
      } else {
        setErrorMessage(
          result.errorMessage ?? 'Unable to open the official Ollama download website.'
        )
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to open the official Ollama download website.'
      )
    }
  }

  const handleStartOllama = async (): Promise<void> => {
    if (!window.api?.ollamaRuntime || isStarting) return

    setIsStarting(true)
    setErrorMessage(null)
    setShowTroubleshooting(false)

    try {
      const startResult = await window.api.ollamaRuntime.startRuntime()
      if (!isMountedRef.current) return
      setStatus(startResult.status)
      if (!startResult.success) {
        setErrorMessage(
          startResult.errorMessage ?? startResult.status.message ?? 'Failed to start Ollama.'
        )
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setErrorMessage(
        err instanceof Error ? err.message : 'Unexpected error while starting Ollama.'
      )
    } finally {
      if (isMountedRef.current) {
        setIsStarting(false)
      }
    }
  }

  const loadRecommendations = useCallback(async (forceRefreshHardware = false): Promise<void> => {
    const getRecommendationsFn = window.api?.ollamaRuntime?.getRecommendations
    if (typeof getRecommendationsFn !== 'function') {
      setRecommendationsError('Hardware recommendations are unavailable in this window.')
      return
    }
    setIsLoadingRecommendations(true)
    setRecommendationsError(null)
    try {
      const result = await getRecommendationsFn({ forceRefreshHardware })
      if (!isMountedRef.current) return
      setRecommendationsData(result)
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setRecommendationsError(
        err instanceof Error ? err.message : 'Failed to load hardware recommendations.'
      )
    } finally {
      if (isMountedRef.current) {
        setIsLoadingRecommendations(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!initialShowRecommendations) return
    const getRecommendationsFn = window.api?.ollamaRuntime?.getRecommendations
    if (typeof getRecommendationsFn !== 'function') {
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const result = await getRecommendationsFn({ forceRefreshHardware: false })
        if (!cancelled && isMountedRef.current) {
          setRecommendationsData(result)
          setRecommendationsError(null)
        }
      } catch (err: unknown) {
        if (!cancelled && isMountedRef.current) {
          setRecommendationsError(
            err instanceof Error ? err.message : 'Failed to load hardware recommendations.'
          )
        }
      } finally {
        if (!cancelled && isMountedRef.current) {
          setIsLoadingRecommendations(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [initialShowRecommendations])

  const handleToggleRecommendations = (): void => {
    const next = !showRecommendations
    setShowRecommendations(next)
    if (next && !recommendationsData && !isLoadingRecommendations) {
      void loadRecommendations(false)
    }
  }

  const handleDiscoverModels = async (mode: 'continue' | 'view'): Promise<void> => {
    if (!window.api?.ollamaRuntime || isDiscovering) return

    setIsDiscovering(true)
    setErrorMessage(null)

    try {
      const result = await window.api.ollamaRuntime.connectAndDiscoverModels()
      if (!isMountedRef.current) return
      setDiscovery(result)

      if (mode === 'continue') {
        if (result.status === 'ready' || result.status === 'empty') {
          onContinue?.(result)
        } else {
          setErrorMessage(result.errorMessage ?? 'Failed to connect to local Ollama models.')
        }
      } else {
        onViewInstalledModels?.(result)
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to discover installed Ollama models.'
      )
    } finally {
      if (isMountedRef.current) {
        setIsDiscovering(false)
      }
    }
  }

  const isStartingPhase =
    isStarting ||
    status?.phase === 'starting_ollama' ||
    status?.phase === 'waiting_for_local_server' ||
    status?.phase === 'connecting'

  return (
    <section
      className="privacy-callout-card"
      style={compact ? { padding: '14px', marginTop: '8px' } : undefined}
      aria-label="Local AI Ollama Runtime Setup"
      data-testid="ollama-setup-guide"
    >
      {/* Initial checking state */}
      {isChecking && !status && (
        <div
          className="section-loading-state"
          role="status"
          aria-live="polite"
          data-testid="ollama-checking-state"
        >
          <Loader2 size={18} className="spinner inline-icon text-accent" aria-hidden="true" />
          <span>Checking local Ollama installation and server status...</span>
        </div>
      )}

      {/* Situation C: Starting Ollama */}
      {isStartingPhase && (
        <div role="status" aria-live="polite" data-testid="ollama-starting-state">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
            <Loader2 size={18} className="spinner text-accent" aria-hidden="true" />
            <div>
              <h3 className="privacy-callout-title" style={{ margin: 0 }}>
                Starting Ollama
              </h3>
              <p className="privacy-callout-subtitle" style={{ margin: '2px 0 0 0' }}>
                {status ? formatStartupPhaseLabel(status.phase) : 'Starting Ollama'}
              </p>
            </div>
          </div>
          <p className="privacy-block-text" style={{ margin: '0 0 10px 0' }}>
            Orbit is opening your local AI runtime and waiting for the connection.
          </p>
          <button type="button" className="btn btn-secondary btn-sm" disabled>
            <Loader2 size={14} className="spinner inline-icon" aria-hidden="true" />
            Starting Ollama...
          </button>
        </div>
      )}

      {/* Situation A: Not Installed */}
      {!isStartingPhase && status?.classification === 'not_installed' && (
        <div data-testid="ollama-not-installed-state">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              marginBottom: '8px'
            }}
          >
            <div>
              <h3 className="privacy-callout-title" style={{ margin: 0 }}>
                Set up Local AI
              </h3>
              <p className="privacy-callout-subtitle" style={{ margin: '2px 0 0 0' }}>
                Let&apos;s get your local AI ready.
              </p>
            </div>
            <span className="status-badge status-badge-neutral">Ollama not detected.</span>
          </div>

          <p className="privacy-block-text" style={{ margin: '0 0 8px 0' }}>
            Ollama runs AI models directly on your computer. Orbit will guide you through the
            installation.
          </p>

          <ul style={{ margin: '0 0 12px 18px', fontSize: '13px', lineHeight: 1.5 }}>
            <li>No API key required.</li>
            <li>No cloud AI subscription required for local inference.</li>
            <li>Models run on your computer.</li>
          </ul>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleOpenDownload}
              disabled={isChecking}
              data-testid="btn-download-ollama"
            >
              <Download size={14} className="inline-icon" aria-hidden="true" />
              Download Ollama
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={runDetection}
              disabled={isChecking}
              data-testid="btn-check-ollama-again"
            >
              <RefreshCw
                size={14}
                className={isChecking ? 'spinner inline-icon' : 'inline-icon'}
                aria-hidden="true"
              />
              I&apos;ve installed Ollama — Check again
            </button>
          </div>

          <p className="form-helper" style={{ margin: 0 }}>
            {status.platform === 'darwin'
              ? 'Download Ollama for macOS from https://ollama.com/download, drag Ollama.app to Applications, then return to Orbit and select Check again.'
              : status.platform === 'linux'
                ? 'Install Ollama for Linux via https://ollama.com/download (systemd service or standalone CLI), then return to Orbit and select Check again.'
                : 'Download and install Ollama from https://ollama.com/download, then return to Orbit and select Check again.'}
          </p>

          {downloadOpenedNotice && (
            <p
              className="form-helper"
              role="status"
              style={{ marginTop: '6px' }}
              data-testid="ollama-download-opened-notice"
            >
              Official Ollama download page opened in your browser. Complete the installer, then
              select &ldquo;I&apos;ve installed Ollama — Check again&rdquo;.
            </p>
          )}
        </div>
      )}

      {/* Situation B: Installed but Stopped (or Unmanageable) */}
      {!isStartingPhase &&
        (status?.classification === 'installed_stopped' ||
          status?.classification === 'installed_but_unmanageable') && (
          <div data-testid="ollama-stopped-state">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                marginBottom: '8px'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Server size={18} className="text-accent" aria-hidden="true" />
                <h3 className="privacy-callout-title" style={{ margin: 0 }}>
                  Ollama detected
                </h3>
              </div>
              <span className="status-badge status-badge-revoked">Not running.</span>
            </div>

            <p className="privacy-block-text" style={{ margin: '0 0 10px 0' }}>
              {status.installation.managedBySystemService
                ? 'Ollama is installed as a Linux systemd service, and the local server is currently stopped.'
                : 'Ollama is installed, but its local AI server is not responding.'}
            </p>

            {status.classification === 'installed_but_unmanageable' && (
              <p className="form-helper" style={{ margin: '0 0 10px 0' }}>
                {status.installation.detail}
              </p>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
              {status.canManageRuntime && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleStartOllama}
                  disabled={isStarting || isChecking}
                  data-testid="btn-start-ollama"
                >
                  <Play size={14} className="inline-icon" aria-hidden="true" />
                  Start Ollama
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={runDetection}
                disabled={isChecking || isStarting}
                data-testid="btn-try-again-ollama"
              >
                <RefreshCw
                  size={14}
                  className={isChecking ? 'spinner inline-icon' : 'inline-icon'}
                  aria-hidden="true"
                />
                Try again
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-expanded={showTroubleshooting}
                onClick={() => setShowTroubleshooting((prev) => !prev)}
                data-testid="btn-ollama-troubleshooting"
              >
                <HelpCircle size={14} className="inline-icon" aria-hidden="true" />
                Troubleshooting information
              </button>
            </div>

            {showTroubleshooting && status.troubleshootingSteps.length > 0 && (
              <ul
                style={{ margin: '8px 0 0 18px', fontSize: '12.5px', lineHeight: 1.5 }}
                data-testid="ollama-troubleshooting-list"
              >
                {status.troubleshootingSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            )}
          </div>
        )}

      {/* Situation D: Connected / Running */}
      {!isStartingPhase && status?.classification === 'running' && (
        <div data-testid="ollama-connected-state">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              marginBottom: '8px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CheckCircle2 size={18} className="text-accent" aria-hidden="true" />
              <div>
                <h3 className="privacy-callout-title" style={{ margin: 0 }}>
                  Ollama connected
                </h3>
                <p className="privacy-callout-subtitle" style={{ margin: '2px 0 0 0' }}>
                  Your local AI runtime is ready.
                </p>
              </div>
            </div>
            {status.serverHealth.version && (
              <span className="status-badge status-badge-active" data-testid="ollama-version-badge">
                v{status.serverHealth.version}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleDiscoverModels('continue')}
              disabled={isDiscovering}
              data-testid="btn-ollama-continue"
            >
              {isDiscovering ? (
                <>
                  <Loader2 size={14} className="spinner inline-icon" aria-hidden="true" />
                  Connecting...
                </>
              ) : (
                'Continue'
              )}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleDiscoverModels('view')}
              disabled={isDiscovering}
              data-testid="btn-ollama-view-models"
            >
              <Cpu size={14} className="inline-icon" aria-hidden="true" />
              View installed models
            </button>
          </div>

          {discovery?.status === 'ready' && (
            <div style={{ marginTop: '10px' }} data-testid="ollama-installed-models-list">
              <p className="form-helper" style={{ margin: '0 0 6px 0' }}>
                Detected {discovery.models.length} installed local model
                {discovery.models.length === 1 ? '' : 's'} (no extra download needed):
              </p>
              <ul style={{ margin: '0 0 0 18px', fontSize: '13px', lineHeight: 1.6 }}>
                {discovery.models.map((m) => {
                  const sizeLabel = formatModelBytes(m.sizeBytes)
                  return (
                    <li key={m.id}>
                      <code>{m.id}</code>
                      {m.parameterSize ? ` · ${m.parameterSize}` : ''}
                      {m.quantizationLevel ? ` · ${m.quantizationLevel}` : ''}
                      {sizeLabel ? ` · ${sizeLabel}` : ''}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {discovery?.status === 'empty' && (
            <div
              className="form-helper"
              role="status"
              style={{ marginTop: '8px' }}
              data-testid="ollama-empty-models-state"
            >
              Ollama is connected, but no local models are currently available on this server.
            </div>
          )}

          {discovery &&
            (discovery.status === 'server_unavailable' ||
              discovery.status === 'discovery_failed' ||
              discovery.status === 'malformed_response') && (
              <div
                className="section-alert section-alert-error"
                role="alert"
                style={{ marginTop: '10px' }}
                data-testid="ollama-discovery-error"
              >
                <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
                <div className="alert-body">
                  <span>{discovery.errorMessage ?? 'Failed to retrieve installed models.'}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm retry-btn"
                    onClick={() => void handleDiscoverModels('view')}
                  >
                    Retry
                  </button>
                </div>
              </div>
            )}
        </div>
      )}

      {/* Detection or Startup Failure Banner */}
      {!isStartingPhase &&
        (status?.classification === 'detection_error' || Boolean(errorMessage)) && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ marginTop: status?.classification === 'detection_error' ? '0' : '10px' }}
            data-testid="ollama-runtime-error"
          >
            <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <span>{errorMessage ?? status?.message ?? 'Ollama runtime error.'}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm retry-btn"
                onClick={runDetection}
                disabled={isChecking}
                data-testid="btn-ollama-error-retry"
              >
                Try again
              </button>
            </div>
          </div>
        )}

      {/* Step 14.3: Reusable Hardware Inspection & Local Model Recommendations Toggle */}
      {typeof window.api?.ollamaRuntime?.getRecommendations === 'function' && (
        <div style={{ marginTop: '10px' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-expanded={showRecommendations}
            onClick={handleToggleRecommendations}
            data-testid="btn-toggle-ollama-recommendations"
          >
            <Cpu size={14} className="inline-icon" aria-hidden="true" />
            {showRecommendations
              ? 'Hide hardware & model recommendations'
              : 'Hardware & model recommendations'}
          </button>

          {showRecommendations && (
            <OllamaRecommendationsPanel
              data={recommendationsData}
              isLoading={isLoadingRecommendations}
              errorMessage={recommendationsError}
              selectedModelId={selectedModelChoice?.modelId ?? null}
              compact={compact}
              onRefreshHardware={() => void loadRecommendations(true)}
              onRequestDownload={
                typeof window.api?.ollamaModels?.getPullPreflight === 'function'
                  ? (entry) => {
                      setShowModelManager(true)
                      setRequestedDownloadModelId(entry.id)
                    }
                  : undefined
              }
              onSelectModel={(choice) => {
                setSelectedModelChoice(choice)
                onSelectModel?.(choice)
              }}
            />
          )}
        </div>
      )}

      {/* Step 14.4: Reusable Local Model Download & Management Toggle */}
      {typeof window.api?.ollamaModels?.listInstalledModels === 'function' && (
        <div style={{ marginTop: '8px' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-expanded={showModelManager}
            onClick={() => setShowModelManager((prev) => !prev)}
            data-testid="btn-toggle-ollama-model-manager"
          >
            <Download size={14} className="inline-icon" aria-hidden="true" />
            {showModelManager ? 'Hide model downloads & management' : 'Manage & download models'}
          </button>

          {showModelManager && (
            <OllamaModelManagerPanel
              requestedDownloadModelId={requestedDownloadModelId}
              onClearRequestedDownload={() => setRequestedDownloadModelId(null)}
              compact={compact}
              onSelectInstalledModel={(modelId) => {
                const choice: SelectedLocalModelChoice = {
                  kind: 'existing',
                  modelId,
                  displayName: modelId,
                  requiresDownload: false
                }
                setSelectedModelChoice(choice)
                onSelectModel?.(choice)
              }}
              onModelsChanged={() => {
                if (showRecommendations) {
                  void loadRecommendations(false)
                }
                if (status?.classification === 'running') {
                  void handleDiscoverModels('view')
                }
              }}
            />
          )}
        </div>
      )}
    </section>
  )
}
