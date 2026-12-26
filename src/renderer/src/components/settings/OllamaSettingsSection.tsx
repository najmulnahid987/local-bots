import { ReactElement, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  Info,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck
} from 'lucide-react'
import type {
  OllamaBotReferenceDto,
  OllamaInstalledModelsListResultDto,
  OllamaPullProgressDto
} from '../../../../shared/ollama-model-management'
import type { LocalModelRecommendationsResultDto } from '../../../../shared/ollama-recommendations'
import type {
  OllamaRuntimeClassification,
  OllamaRuntimeStatusDto
} from '../../../../shared/ollama-runtime'
import { OllamaModelManagerPanel } from '../ollama/OllamaModelManagerPanel'
import { OllamaRecommendationsPanel } from '../ollama/OllamaRecommendationsPanel'

const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434'

export interface OllamaSettingsSectionProps {
  readonly onNavigateToBot?: (bot: OllamaBotReferenceDto) => void
  readonly onNavigateToOnboarding?: () => void
}

function redactDiagnosticText(raw: string): string {
  return raw
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, '[redacted-path]')
    .replace(/\/(Users|home|var|etc|opt|tmp)\/[^\s"'<>]+/g, '[redacted-path]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/g, '[redacted-credential]')
}

function formatRuntimeClassificationBadge(classification?: OllamaRuntimeClassification): {
  readonly label: string
  readonly badgeClass: string
} {
  switch (classification) {
    case 'running':
      return { label: 'Running', badgeClass: 'status-badge status-badge-active' }
    case 'installed_stopped':
      return { label: 'Installed (Stopped)', badgeClass: 'status-badge status-badge-neutral' }
    case 'not_installed':
      return { label: 'Not Installed', badgeClass: 'status-badge status-badge-revoked' }
    case 'installed_but_unmanageable':
      return {
        label: 'Installed (Manual Start Required)',
        badgeClass: 'status-badge status-badge-neutral'
      }
    case 'detection_error':
      return { label: 'Detection Error', badgeClass: 'status-badge status-badge-error' }
    default:
      return { label: 'Not Checked', badgeClass: 'status-badge status-badge-neutral' }
  }
}

function formatInstallSummary(status: OllamaRuntimeStatusDto | null): string {
  if (!status) return 'Not checked'
  if (!status.installation.detected) {
    return status.classification === 'running'
      ? 'Running locally (installation path external)'
      : 'Not installed'
  }
  switch (status.installation.installKind) {
    case 'windows_desktop_app':
      return 'Installed (Windows desktop app)'
    case 'macos_desktop_app':
      return 'Installed (macOS desktop app)'
    case 'linux_systemd_service':
      return status.installation.systemdService?.state === 'active'
        ? 'Installed (Linux systemd service — active)'
        : 'Installed (Linux systemd service — stopped)'
    case 'standalone_cli':
      return status.platform === 'linux'
        ? 'Installed (Linux CLI)'
        : status.platform === 'darwin'
          ? 'Installed (macOS CLI)'
          : 'Installed (Standalone service)'
    default:
      return 'Installed (Local runtime)'
  }
}

function formatCheckedTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return 'Never'
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  } catch {
    return 'Unknown'
  }
}

function getSuggestedNextAction(
  runtimeStatus: OllamaRuntimeStatusDto | null,
  installedList: OllamaInstalledModelsListResultDto | null,
  runtimeError: string | null
): string {
  if (runtimeError) {
    return 'Retry the local runtime connection or verify the loopback endpoint port below.'
  }
  if (!runtimeStatus) {
    return 'Click Refresh Status to inspect local Ollama availability.'
  }
  switch (runtimeStatus.classification) {
    case 'not_installed':
      if (runtimeStatus.platform === 'darwin') {
        return 'Download Ollama for macOS from https://ollama.com/download, drag it to Applications, and click Check Again.'
      }
      if (runtimeStatus.platform === 'linux') {
        return 'Install Ollama for Linux using the official guide at https://ollama.com/download, then click Check Again.'
      }
      return 'Download and install Ollama for Windows from https://ollama.com/download, then click Check Again.'
    case 'installed_stopped':
      return runtimeStatus.platform === 'darwin' &&
        runtimeStatus.installation.installKind === 'macos_desktop_app'
        ? 'Click Start Ollama to open Ollama.app safely.'
        : 'Click Start Ollama to launch the local Ollama service safely.'
    case 'installed_but_unmanageable':
      if (runtimeStatus.platform === 'linux' && runtimeStatus.installation.managedBySystemService) {
        return 'Start the Ollama systemd service with "sudo systemctl start ollama", then click Retry Connection.'
      }
      if (runtimeStatus.platform === 'darwin') {
        return 'Launch Ollama from /Applications/Ollama.app, then click Retry Connection.'
      }
      if (runtimeStatus.platform === 'linux') {
        return 'Run "ollama serve" or start your local Ollama service, then click Retry Connection.'
      }
      return 'Launch Ollama from your Start Menu or desktop tray, then click Retry Connection.'
    case 'detection_error':
      return 'Review troubleshooting guidance and click Retry Connection.'
    case 'running':
      if (installedList?.status === 'empty') {
        return 'Install a recommended chat model below (or pull one with Ollama) so Bots can run locally.'
      }
      if (
        installedList?.status === 'server_unavailable' ||
        installedList?.status === 'discovery_failed' ||
        installedList?.status === 'malformed_response'
      ) {
        return 'Refresh the installed model list or retry connection.'
      }
      return 'Local AI is ready. Assign any installed chat model in a Bot Settings panel.'
  }
}

export function OllamaSettingsSection({
  onNavigateToBot,
  onNavigateToOnboarding
}: OllamaSettingsSectionProps): ReactElement {
  const [runtimeStatus, setRuntimeStatus] = useState<OllamaRuntimeStatusDto | null>(null)
  const [isCheckingRuntime, setIsCheckingRuntime] = useState<boolean>(true)
  const [isStartingRuntime, setIsStartingRuntime] = useState<boolean>(false)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  const [downloadOpenedNotice, setDownloadOpenedNotice] = useState<boolean>(false)

  const [installedList, setInstalledList] = useState<OllamaInstalledModelsListResultDto | null>(
    null
  )
  const [modelRefreshCounter, setModelRefreshCounter] = useState<number>(0)
  const [requestedDownloadModelId, setRequestedDownloadModelId] = useState<string | null>(null)
  const [activePullSnapshot, setActivePullSnapshot] = useState<OllamaPullProgressDto | null>(null)

  const [recommendationsData, setRecommendationsData] =
    useState<LocalModelRecommendationsResultDto | null>(null)
  const [isLoadingRecommendations, setIsLoadingRecommendations] = useState<boolean>(false)
  const [recommendationsError, setRecommendationsError] = useState<string | null>(null)

  const [endpointUrl, setEndpointUrl] = useState<string>(DEFAULT_OLLAMA_ENDPOINT)
  const [endpointInput, setEndpointInput] = useState<string>(DEFAULT_OLLAMA_ENDPOINT)
  const [defaultEndpointUrl, setDefaultEndpointUrl] = useState<string>(DEFAULT_OLLAMA_ENDPOINT)
  const [isSavingEndpoint, setIsSavingEndpoint] = useState<boolean>(false)
  const [endpointError, setEndpointError] = useState<string | null>(null)
  const [endpointNotice, setEndpointNotice] = useState<string | null>(null)

  const isMountedRef = useRef<boolean>(true)
  const runtimeRequestIdRef = useRef<number>(0)
  const recRequestIdRef = useRef<number>(0)
  const modelLibrarySectionRef = useRef<HTMLDivElement | null>(null)
  const recommendationsSectionRef = useRef<HTMLDivElement | null>(null)

  const loadRecommendations = useCallback(async (forceRefreshHardware = false): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi || typeof runtimeApi.getRecommendations !== 'function') {
      return
    }
    const reqId = ++recRequestIdRef.current
    setIsLoadingRecommendations(true)
    setRecommendationsError(null)
    try {
      const recRes = await runtimeApi.getRecommendations({ forceRefreshHardware })
      if (!isMountedRef.current || reqId !== recRequestIdRef.current) return
      setRecommendationsData(recRes)
    } catch (err: unknown) {
      if (!isMountedRef.current || reqId !== recRequestIdRef.current) return
      setRecommendationsError(
        redactDiagnosticText(
          err instanceof Error
            ? err.message
            : 'Unable to inspect hardware and load local model recommendations.'
        )
      )
    } finally {
      if (isMountedRef.current && reqId === recRequestIdRef.current) {
        setIsLoadingRecommendations(false)
      }
    }
  }, [])

  const loadRuntimeAndEndpoint = useCallback(
    async (options?: { readonly alsoRefreshModels?: boolean }): Promise<void> => {
      const runtimeApi = window.api?.ollamaRuntime
      if (!runtimeApi) {
        setRuntimeError('Ollama local AI service bridge is not available in this window.')
        setIsCheckingRuntime(false)
        return
      }

      const reqId = ++runtimeRequestIdRef.current
      setIsCheckingRuntime(true)
      setRuntimeError(null)

      try {
        const [detected, endpointCfg] = await Promise.all([
          runtimeApi.detectRuntime(),
          typeof runtimeApi.getEndpoint === 'function'
            ? runtimeApi.getEndpoint()
            : Promise.resolve(null)
        ])

        if (!isMountedRef.current || reqId !== runtimeRequestIdRef.current) return
        setRuntimeStatus(detected)

        const resolvedUrl = endpointCfg?.endpointUrl ?? detected.serverHealth.endpointUrl
        if (resolvedUrl) {
          setEndpointUrl(resolvedUrl)
          setEndpointInput(resolvedUrl)
        }
        if (endpointCfg?.defaultEndpointUrl) {
          setDefaultEndpointUrl(endpointCfg.defaultEndpointUrl)
        }

        if (options?.alsoRefreshModels) {
          setModelRefreshCounter((c) => c + 1)
        }
      } catch (err: unknown) {
        if (!isMountedRef.current || reqId !== runtimeRequestIdRef.current) return
        setRuntimeError(
          redactDiagnosticText(
            err instanceof Error ? err.message : 'Unable to check local Ollama runtime status.'
          )
        )
      } finally {
        if (isMountedRef.current && reqId === runtimeRequestIdRef.current) {
          setIsCheckingRuntime(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    isMountedRef.current = true
    const runtimeApi = window.api?.ollamaRuntime
    let unsubscribeStartup: (() => void) | undefined

    if (runtimeApi && typeof runtimeApi.onStartupProgress === 'function') {
      unsubscribeStartup = runtimeApi.onStartupProgress((statusUpdate) => {
        if (!isMountedRef.current) return
        setRuntimeStatus(statusUpdate)
        if (statusUpdate.serverHealth?.endpointUrl) {
          setEndpointUrl(statusUpdate.serverHealth.endpointUrl)
          setEndpointInput(statusUpdate.serverHealth.endpointUrl)
        }
      })
    }

    void Promise.resolve().then(async () => {
      if (!isMountedRef.current) return
      await Promise.all([loadRuntimeAndEndpoint(), loadRecommendations(false)])
    })

    return () => {
      isMountedRef.current = false
      unsubscribeStartup?.()
    }
  }, [loadRuntimeAndEndpoint, loadRecommendations])

  const handleStartOllama = async (): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi || isStartingRuntime) return
    setIsStartingRuntime(true)
    setRuntimeError(null)
    try {
      const result = await runtimeApi.startRuntime()
      if (!isMountedRef.current) return
      setRuntimeStatus(result.status)
      if (!result.success && result.errorMessage) {
        setRuntimeError(redactDiagnosticText(result.errorMessage))
      } else {
        setModelRefreshCounter((c) => c + 1)
        void loadRecommendations(false)
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setRuntimeError(
        redactDiagnosticText(
          err instanceof Error ? err.message : 'Unable to start the local Ollama service.'
        )
      )
    } finally {
      if (isMountedRef.current) {
        setIsStartingRuntime(false)
      }
    }
  }

  const handleOpenDownloadPage = async (): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi) return
    setRuntimeError(null)
    try {
      const res = await runtimeApi.openDownloadPage()
      if (!isMountedRef.current) return
      if (res.opened) {
        setDownloadOpenedNotice(true)
      } else if (res.errorMessage) {
        setRuntimeError(redactDiagnosticText(res.errorMessage))
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setRuntimeError(
        redactDiagnosticText(
          err instanceof Error ? err.message : 'Unable to open the official Ollama download page.'
        )
      )
    }
  }

  const handleSaveEndpoint = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    await submitEndpointUpdate(endpointInput)
  }

  const submitEndpointUpdate = async (rawUrl: string): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi || typeof runtimeApi.updateEndpoint !== 'function') {
      setEndpointError('Endpoint updates require a newer Main-process bridge.')
      return
    }
    const trimmed = rawUrl.trim()
    if (!trimmed) {
      setEndpointError('Enter a valid local loopback URL such as http://127.0.0.1:11434.')
      return
    }

    setIsSavingEndpoint(true)
    setEndpointError(null)
    setEndpointNotice(null)
    try {
      const res = await runtimeApi.updateEndpoint(trimmed)
      if (!isMountedRef.current) return
      setEndpointUrl(res.endpointUrl)
      setEndpointInput(res.endpointUrl)
      setDefaultEndpointUrl(res.defaultEndpointUrl)
      setRuntimeStatus(res.runtimeStatus)
      setEndpointNotice(`Local Ollama endpoint updated to ${res.endpointUrl}.`)
      setModelRefreshCounter((c) => c + 1)
      void loadRecommendations(false)
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setEndpointError(
        redactDiagnosticText(
          err instanceof Error
            ? err.message
            : 'Endpoint must use http://127.0.0.1, http://localhost, or http://[::1].'
        )
      )
    } finally {
      if (isMountedRef.current) {
        setIsSavingEndpoint(false)
      }
    }
  }

  const handleModelsChanged = useCallback((): void => {
    void loadRuntimeAndEndpoint()
    void loadRecommendations(false)
  }, [loadRuntimeAndEndpoint, loadRecommendations])

  const handleInstalledListUpdated = useCallback(
    (list: OllamaInstalledModelsListResultDto | null): void => {
      setInstalledList(list)
    },
    []
  )

  const handlePullStateChanged = useCallback((progress: OllamaPullProgressDto | null): void => {
    setActivePullSnapshot(progress)
  }, [])

  const handleOpenBotSettings = useCallback(
    (bot: OllamaBotReferenceDto): void => {
      if (onNavigateToBot) {
        onNavigateToBot(bot)
        return
      }
      window.location.hash = `#/knowledge-bases/${bot.knowledgeBaseId}/overview`
    },
    [onNavigateToBot]
  )

  const scrollToRecommendations = useCallback((): void => {
    recommendationsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  const scrollToModelLibrary = useCallback((): void => {
    modelLibrarySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  const runtimeBadge = formatRuntimeClassificationBadge(runtimeStatus?.classification)
  const isConnected = runtimeStatus?.classification === 'running'
  const installedCountLabel =
    installedList?.status === 'ready' || installedList?.status === 'empty'
      ? String(installedList.models.length)
      : isConnected
        ? 'Checking...'
        : 'Unavailable'
  const runningCountLabel =
    installedList?.status === 'ready' || installedList?.status === 'empty'
      ? String(installedList.models.filter((m) => m.isCurrentlyLoaded).length)
      : isConnected
        ? 'Checking...'
        : 'Unavailable'

  const activeDownloadModelId = useMemo(() => {
    if (!activePullSnapshot) return null
    const activePhases = new Set([
      'preparing',
      'pulling_manifest',
      'downloading',
      'verifying',
      'writing_manifest',
      'cleaning'
    ])
    return activePhases.has(activePullSnapshot.phase) ? activePullSnapshot.modelId : null
  }, [activePullSnapshot])

  const lastDiagnosticError =
    runtimeError ??
    endpointError ??
    (installedList &&
    (installedList.status === 'server_unavailable' ||
      installedList.status === 'discovery_failed' ||
      installedList.status === 'malformed_response')
      ? (installedList.errorMessage ?? 'Unable to query installed models from Ollama.')
      : null) ??
    runtimeStatus?.serverHealth.error?.message ??
    null

  const suggestedAction = getSuggestedNextAction(runtimeStatus, installedList, runtimeError)

  return (
    <section
      className="settings-section"
      aria-labelledby="ollama-settings-heading"
      data-testid="ollama-settings-section"
    >
      {/* A. Local AI Overview */}
      <div className="settings-section-header">
        <div className="section-title-group">
          <h2 id="ollama-settings-heading" className="section-title">
            Ollama — Local AI
          </h2>
          <p className="section-description">
            Run AI models directly on your computer using your own hardware. Prompts and Knowledge
            Base documents stay local, require no API key, and never fall back to cloud AI.
          </p>
        </div>

        <div className="section-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isCheckingRuntime}
            onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
            data-testid="btn-refresh-ollama-overview"
          >
            <RefreshCw
              size={14}
              className={isCheckingRuntime ? 'spinner inline-icon' : 'inline-icon'}
              aria-hidden="true"
            />
            Refresh Status
          </button>
          {typeof window.api?.ollamaOnboarding?.reopenOnboarding === 'function' && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                if (onNavigateToOnboarding) {
                  onNavigateToOnboarding()
                  return
                }
                void window.api.ollamaOnboarding?.reopenOnboarding().finally(() => {
                  window.location.hash = '#/onboarding'
                })
              }}
              data-testid="btn-ollama-open-onboarding"
            >
              <Cpu size={14} className="inline-icon" aria-hidden="true" />
              Guided Setup
            </button>
          )}
        </div>
      </div>

      {/* Overview Summary Card */}
      <div className="privacy-callout-card" data-testid="ollama-overview-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            marginBottom: '12px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldCheck size={17} className="text-accent" aria-hidden="true" />
            <strong style={{ fontSize: '14.5px' }}>Local Inference Summary</strong>
          </div>
          <span className={runtimeBadge.badgeClass} data-testid="ollama-overview-status-badge">
            {isCheckingRuntime && !runtimeStatus ? 'Checking...' : runtimeBadge.label}
          </span>
        </div>

        <div className="settings-metadata-list">
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">API key requirement</span>
            <span className="settings-metadata-val">Not required</span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Processing location</span>
            <span className="settings-metadata-val">This computer ({endpointUrl})</span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Runtime status</span>
            <span className="settings-metadata-val">
              {runtimeStatus
                ? runtimeBadge.label
                : isCheckingRuntime
                  ? 'Checking...'
                  : 'Unavailable'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Installed models</span>
            <span className="settings-metadata-val" data-testid="ollama-overview-installed-count">
              {installedCountLabel}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Currently running in memory</span>
            <span className="settings-metadata-val" data-testid="ollama-overview-running-count">
              {runningCountLabel}
            </span>
          </div>
        </div>
      </div>

      {/* B. Runtime Management */}
      <div className="privacy-callout-card" data-testid="ollama-runtime-management">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            marginBottom: '10px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Server size={17} className="text-accent" aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: '15px' }}>Runtime Management</h3>
          </div>
          <span className={runtimeBadge.badgeClass} data-testid="ollama-runtime-classification">
            {isCheckingRuntime && !runtimeStatus ? 'Checking...' : runtimeBadge.label}
          </span>
        </div>

        {runtimeError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ marginBottom: '10px' }}
            data-testid="ollama-runtime-error"
          >
            <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <span>{runtimeError}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm retry-btn"
                onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
                data-testid="btn-retry-runtime-error"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        <p className="privacy-block-text" style={{ margin: '0 0 10px 0', fontSize: '13px' }}>
          {runtimeStatus?.message ??
            'Checking your local Ollama runtime installation and server status...'}
        </p>

        <div className="settings-metadata-list" style={{ marginBottom: '12px' }}>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Installation status</span>
            <span className="settings-metadata-val" data-testid="ollama-runtime-install-status">
              {formatInstallSummary(runtimeStatus)}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Ollama version</span>
            <span className="settings-metadata-val" data-testid="ollama-runtime-version">
              {runtimeStatus?.serverHealth.version ?? 'Unavailable'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Current local endpoint</span>
            <span className="settings-metadata-val">
              <code style={{ wordBreak: 'break-all' }}>{endpointUrl}</code>
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Last connection check</span>
            <span className="settings-metadata-val">
              {formatCheckedTime(runtimeStatus?.checkedAt)}
              {runtimeStatus?.serverHealth.reachable &&
              typeof runtimeStatus.serverHealth.latencyMs === 'number'
                ? ` (${runtimeStatus.serverHealth.latencyMs} ms)`
                : ''}
            </span>
          </div>
        </div>

        {downloadOpenedNotice && (
          <div
            className="privacy-callout-card"
            style={{ padding: '8px 10px', marginBottom: '10px' }}
            role="status"
            data-testid="ollama-download-opened-notice"
          >
            <Info size={14} className="inline-icon text-accent" aria-hidden="true" />{' '}
            <span style={{ fontSize: '12.5px' }}>
              Official Ollama download page opened in your browser. Complete installation, then
              click <strong>Check Again</strong>.
            </span>
          </div>
        )}

        {runtimeStatus?.troubleshootingSteps && runtimeStatus.troubleshootingSteps.length > 0 && (
          <ul style={{ margin: '0 0 12px 18px', fontSize: '12.5px' }}>
            {runtimeStatus.troubleshootingSteps.map((step, idx) => (
              <li key={idx}>{redactDiagnosticText(step)}</li>
            ))}
          </ul>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {runtimeStatus?.classification === 'running' && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isCheckingRuntime}
                onClick={() => void loadRuntimeAndEndpoint()}
                data-testid="btn-runtime-refresh"
              >
                <RefreshCw
                  size={13}
                  className={isCheckingRuntime ? 'spinner inline-icon' : 'inline-icon'}
                  aria-hidden="true"
                />
                Refresh status
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setModelRefreshCounter((c) => c + 1)
                }}
                data-testid="btn-runtime-rediscover"
              >
                <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
                Rediscover models
              </button>
            </>
          )}

          {runtimeStatus?.classification === 'installed_stopped' && (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={isStartingRuntime}
                onClick={() => void handleStartOllama()}
                data-testid="btn-settings-start-ollama"
              >
                {isStartingRuntime ? (
                  <>
                    <Loader2 size={13} className="spinner inline-icon" aria-hidden="true" />
                    Starting Ollama...
                  </>
                ) : (
                  <>
                    <Play size={13} className="inline-icon" aria-hidden="true" />
                    Start Ollama
                  </>
                )}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isCheckingRuntime || isStartingRuntime}
                onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
                data-testid="btn-settings-retry-connection"
              >
                <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
                Retry connection
              </button>
            </>
          )}

          {runtimeStatus?.classification === 'not_installed' && (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleOpenDownloadPage()}
                data-testid="btn-settings-download-ollama"
              >
                <ExternalLink size={13} className="inline-icon" aria-hidden="true" />
                Download Ollama
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isCheckingRuntime}
                onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
                data-testid="btn-settings-check-again"
              >
                <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
                Check again
              </button>
            </>
          )}

          {(runtimeStatus?.classification === 'installed_but_unmanageable' ||
            runtimeStatus?.classification === 'detection_error' ||
            !runtimeStatus) && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isCheckingRuntime}
                onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
                data-testid="btn-settings-reconnect-runtime"
              >
                <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
                Reconnect / Retry
              </button>
              {runtimeStatus?.classification === 'installed_but_unmanageable' && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleOpenDownloadPage()}
                  data-testid="btn-settings-open-download-fallback"
                >
                  <ExternalLink size={13} className="inline-icon" aria-hidden="true" />
                  Official Download Page
                </button>
              )}
            </>
          )}
        </div>

        <p className="form-helper" style={{ margin: '10px 0 0 0' }}>
          Orbit never terminates an Ollama process running on your computer.
        </p>
      </div>

      {/* C. Installed Model Library, Downloads & Safe Deletion */}
      <div
        ref={modelLibrarySectionRef}
        className="privacy-callout-card"
        data-testid="ollama-model-library-section"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
          <HardDrive size={17} className="text-accent" aria-hidden="true" />
          <h3 style={{ margin: 0, fontSize: '15px' }}>Installed Model Library &amp; Downloads</h3>
        </div>
        <p className="form-helper" style={{ margin: '0 0 4px 0' }}>
          Manage installed Ollama models, downloads, and Bot assignments.
        </p>

        {typeof window.api?.ollamaModels !== 'undefined' ? (
          <OllamaModelManagerPanel
            blockDeleteWhenReferenced={true}
            refreshTrigger={modelRefreshCounter}
            requestedDownloadModelId={requestedDownloadModelId}
            onClearRequestedDownload={() => setRequestedDownloadModelId(null)}
            onModelsChanged={handleModelsChanged}
            onInstalledListUpdated={handleInstalledListUpdated}
            onPullStateChanged={handlePullStateChanged}
            onOpenBotSettings={handleOpenBotSettings}
            onBrowseRecommendations={scrollToRecommendations}
          />
        ) : (
          <p className="form-helper" style={{ margin: '8px 0 0 0' }}>
            Local model management controls are unavailable outside the Electron bridge.
          </p>
        )}
      </div>

      {/* D. Hardware & Model Recommendations */}
      <div
        ref={recommendationsSectionRef}
        className="privacy-callout-card"
        data-testid="ollama-recommendations-section"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
          <Download size={17} className="text-accent" aria-hidden="true" />
          <h3 style={{ margin: 0, fontSize: '15px' }}>
            Hardware Detection &amp; Model Recommendations
          </h3>
        </div>
        <p className="form-helper" style={{ margin: '0 0 4px 0' }}>
          Approximate model fit based on detected system memory and VRAM.
        </p>

        <OllamaRecommendationsPanel
          data={recommendationsData}
          isLoading={isLoadingRecommendations}
          errorMessage={recommendationsError}
          activeDownloadModelId={activeDownloadModelId}
          onRefreshHardware={() => void loadRecommendations(true)}
          onRequestDownload={(entry) => setRequestedDownloadModelId(entry.id)}
        />
      </div>

      {/* E. Local Endpoint & Connection Settings */}
      <div className="privacy-callout-card" data-testid="ollama-endpoint-settings">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
          <Link2 size={17} className="text-accent" aria-hidden="true" />
          <h3 style={{ margin: 0, fontSize: '15px' }}>Local Endpoint &amp; Connection Settings</h3>
        </div>
        <p className="form-helper" style={{ margin: '0 0 10px 0' }}>
          Validated local loopback endpoints only (<code>127.0.0.1</code>, <code>localhost</code>,
          or <code>[::1]</code>).
        </p>

        <div className="settings-metadata-list" style={{ marginBottom: '12px' }}>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Active validated endpoint</span>
            <span className="settings-metadata-val" data-testid="ollama-current-endpoint">
              <code style={{ wordBreak: 'break-all' }}>{endpointUrl}</code>
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Default loopback endpoint</span>
            <span className="settings-metadata-val">
              <code>{defaultEndpointUrl}</code>
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Connection status</span>
            <span className="settings-metadata-val">
              {runtimeStatus?.serverHealth.reachable ? 'Connected' : 'Not connected'}
            </span>
          </div>
        </div>

        <form onSubmit={(e) => void handleSaveEndpoint(e)} noValidate>
          <label
            htmlFor="ollama-endpoint-input"
            style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '6px' }}
          >
            Local Ollama Endpoint URL
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <input
              id="ollama-endpoint-input"
              type="url"
              className="form-input"
              style={{ flex: '1 1 260px', minWidth: 0 }}
              value={endpointInput}
              onChange={(e) => {
                setEndpointInput(e.target.value)
                setEndpointError(null)
              }}
              placeholder={defaultEndpointUrl}
              disabled={isSavingEndpoint}
              data-testid="ollama-endpoint-input"
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={isSavingEndpoint}
              data-testid="btn-save-ollama-endpoint"
            >
              {isSavingEndpoint ? (
                <>
                  <Loader2 size={13} className="spinner inline-icon" aria-hidden="true" />
                  Validating...
                </>
              ) : (
                'Save & Connect'
              )}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isSavingEndpoint || endpointUrl === defaultEndpointUrl}
              onClick={() => {
                setEndpointInput(defaultEndpointUrl)
                void submitEndpointUpdate(defaultEndpointUrl)
              }}
              data-testid="btn-reset-ollama-endpoint"
            >
              <RotateCcw size={13} className="inline-icon" aria-hidden="true" />
              Reset Default
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isCheckingRuntime || isSavingEndpoint}
              onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
              data-testid="btn-retry-endpoint-connection"
            >
              <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
              Retry Connection
            </button>
          </div>
        </form>

        {endpointError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ marginTop: '10px' }}
            data-testid="ollama-endpoint-error"
          >
            <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <span>{endpointError}</span>
            </div>
          </div>
        )}

        {endpointNotice && !endpointError && (
          <div
            className="privacy-callout-card"
            style={{ padding: '8px 10px', marginTop: '10px' }}
            role="status"
            data-testid="ollama-endpoint-notice"
          >
            <CheckCircle2 size={14} className="inline-icon text-accent" aria-hidden="true" />{' '}
            <span style={{ fontSize: '12.5px' }}>{endpointNotice}</span>
          </div>
        )}
      </div>

      {/* F. Ollama Diagnostics & Troubleshooting */}
      <div className="privacy-callout-card" data-testid="ollama-diagnostics-section">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            marginBottom: '10px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Activity size={17} className="text-accent" aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: '15px' }}>Diagnostics &amp; Troubleshooting</h3>
          </div>
        </div>

        <div className="settings-metadata-list" style={{ marginBottom: '12px' }}>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Installation status</span>
            <span className="settings-metadata-val">{formatInstallSummary(runtimeStatus)}</span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Ollama version</span>
            <span className="settings-metadata-val">
              {runtimeStatus?.serverHealth.version ?? 'Unavailable'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Runtime state</span>
            <span className="settings-metadata-val">
              {runtimeStatus?.classification ?? 'unchecked'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Validated endpoint</span>
            <span className="settings-metadata-val">
              <code style={{ wordBreak: 'break-all' }}>{endpointUrl}</code>
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Model discovery result</span>
            <span className="settings-metadata-val" data-testid="ollama-diag-discovery-status">
              {installedList?.status ?? 'Not checked'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Installed model count</span>
            <span className="settings-metadata-val">{installedCountLabel}</span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Hardware detection confidence</span>
            <span className="settings-metadata-val" data-testid="ollama-diag-hw-confidence">
              {recommendationsData?.overallConfidence ?? 'Not inspected'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Most recent error</span>
            <span
              className="settings-metadata-val"
              style={{ wordBreak: 'break-word' }}
              data-testid="ollama-diag-last-error"
            >
              {lastDiagnosticError ? redactDiagnosticText(lastDiagnosticError) : 'None'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Suggested next action</span>
            <span className="settings-metadata-val" data-testid="ollama-diag-next-action">
              {suggestedAction}
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isCheckingRuntime}
            onClick={() => void loadRuntimeAndEndpoint({ alsoRefreshModels: true })}
            data-testid="btn-diag-retry-connection"
          >
            <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
            Retry Connection
          </button>
          {runtimeStatus?.classification === 'installed_stopped' && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={isStartingRuntime}
              onClick={() => void handleStartOllama()}
              data-testid="btn-diag-start-ollama"
            >
              <Play size={13} className="inline-icon" aria-hidden="true" />
              Start Ollama
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setModelRefreshCounter((c) => c + 1)}
            data-testid="btn-diag-refresh-models"
          >
            <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
            Refresh Models
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleOpenDownloadPage()}
            data-testid="btn-diag-download-ollama"
          >
            <ExternalLink size={13} className="inline-icon" aria-hidden="true" />
            Download Page
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={scrollToModelLibrary}
            data-testid="btn-diag-jump-models"
          >
            Model Library
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={scrollToRecommendations}
            data-testid="btn-diag-jump-recommendations"
          >
            Recommendations
          </button>
        </div>
      </div>
    </section>
  )
}
