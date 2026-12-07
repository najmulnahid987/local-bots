import { ReactElement, useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  HelpCircle,
  Loader2,
  Play,
  RefreshCw,
  Server
} from 'lucide-react'
import { useOnboarding } from '../hooks/useOnboarding'
import {
  createInitialOnboardingState,
  onboardingReducer
} from '../components/onboarding/onboarding-state-machine'
import { OnboardingProgressIndicator } from '../components/onboarding/OnboardingProgressIndicator'
import { WelcomeView } from '../components/onboarding/WelcomeView'
import { LocalAIModelTestView } from '../components/onboarding/LocalAIModelTestView'
import { LocalAICompletionView } from '../components/onboarding/LocalAICompletionView'
import { CloudProviderOnboardingView } from '../components/onboarding/CloudProviderOnboardingView'
import { OllamaRecommendationsPanel } from '../components/ollama/OllamaRecommendationsPanel'
import { OllamaModelManagerPanel } from '../components/ollama/OllamaModelManagerPanel'
import type { LocalModelRecommendationsResultDto } from '../../../shared/ollama-recommendations'
import type { ModelDescriptorDto } from '../../../shared/providers'

function formatModelSize(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
}

export function LocalAIOnboardingPage(): ReactElement {
  const navigate = useNavigate()
  const {
    onboardingState,
    updateState,
    completeLocalSetup,
    completeCloudSetup,
    dismissOnboarding
  } = useOnboarding()

  const [state, dispatch] = useReducer(
    onboardingReducer,
    onboardingState,
    createInitialOnboardingState
  )
  const [showTroubleshooting, setShowTroubleshooting] = useState<boolean>(false)
  const [downloadOpenedNotice, setDownloadOpenedNotice] = useState<boolean>(false)
  const [requestedDownloadModelId, setRequestedDownloadModelId] = useState<string | null>(null)
  const [isCompleting, setIsCompleting] = useState<boolean>(false)
  const [showAlternativeCatalog, setShowAlternativeCatalog] = useState<boolean>(false)

  const isMountedRef = useRef<boolean>(true)
  const hasAttemptedResumeRef = useRef<boolean>(false)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const runRuntimeCheckAndDiscover = useCallback(async (): Promise<void> => {
    hasAttemptedResumeRef.current = true
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi) {
      dispatch({
        type: 'SET_ERROR',
        message: 'Local AI runtime service is unavailable in this window.'
      })
      return
    }

    dispatch({ type: 'CHOOSE_LOCAL_AI' })
    void updateState({ selectedAIPath: 'local', lastSetupStep: 'checking_runtime' })

    try {
      const runtimeStatus = await runtimeApi.detectRuntime()
      if (!isMountedRef.current) return
      dispatch({ type: 'SET_RUNTIME_STATUS', status: runtimeStatus })

      if (runtimeStatus.classification !== 'running') {
        void updateState({
          selectedAIPath: 'local',
          lastSetupStep:
            runtimeStatus.classification === 'not_installed'
              ? 'ollama_not_installed'
              : 'ollama_installed_stopped'
        })
        return
      }

      dispatch({ type: 'DISCOVERY_BEGIN' })
      const discovery = await runtimeApi.connectAndDiscoverModels()
      if (!isMountedRef.current) return

      // Check hardware + recommendations alongside discovery cleanly (best effort)
      let recommendations: LocalModelRecommendationsResultDto | null = null
      if (typeof runtimeApi.getRecommendations === 'function') {
        try {
          recommendations = await runtimeApi.getRecommendations({ forceRefreshHardware: false })
        } catch {
          // Recommendations remain optional when discovery succeeds
        }
      }
      if (!isMountedRef.current) return

      dispatch({ type: 'DISCOVERY_RESULT', discovery, recommendations })
      void updateState({
        selectedAIPath: 'local',
        lastSetupStep:
          discovery.models.length > 0 ? 'existing_models_found' : 'showing_recommendations'
      })

      // Check if a background pull from before restart is still active or interrupted
      if (typeof window.api?.ollamaModels?.getPullStatus === 'function') {
        try {
          const activePull = await window.api.ollamaModels.getPullStatus()
          if (activePull && isMountedRef.current && activePull.phase !== 'completed') {
            dispatch({ type: 'SYNC_PULL_PROGRESS', progress: activePull })
          }
        } catch {
          // Non-fatal
        }
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      dispatch({
        type: 'SET_ERROR',
        message:
          err instanceof Error ? err.message : 'Unable to check local Ollama runtime right now.'
      })
    }
  }, [updateState])

  // Resume incomplete setup on launch/reopen without automatically starting any downloads
  useEffect(() => {
    if (hasAttemptedResumeRef.current || !onboardingState) return
    if (onboardingState.onboardingStatus === 'in_progress') {
      hasAttemptedResumeRef.current = true
      if (onboardingState.selectedAIPath === 'cloud') {
        dispatch({ type: 'CHOOSE_CLOUD_AI' })
      } else if (onboardingState.selectedAIPath === 'local') {
        void runRuntimeCheckAndDiscover()
      }
    }
  }, [onboardingState, runRuntimeCheckAndDiscover])

  // Subscribe to runtime startup progress events cleanly
  useEffect(() => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi?.onStartupProgress) return
    return runtimeApi.onStartupProgress((status) => {
      if (isMountedRef.current) {
        dispatch({ type: 'SET_RUNTIME_STATUS', status })
      }
    })
  }, [])

  const handleOpenDownloadPage = async (): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi) return
    try {
      const res = await runtimeApi.openDownloadPage()
      if (!isMountedRef.current) return
      if (res.opened) {
        setDownloadOpenedNotice(true)
      } else {
        dispatch({
          type: 'SET_ERROR',
          message: res.errorMessage ?? 'Unable to open official Ollama download page.'
        })
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      dispatch({
        type: 'SET_ERROR',
        message:
          err instanceof Error ? err.message : 'Unable to open official Ollama download page.'
      })
    }
  }

  const handleStartOllama = async (): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi) return
    dispatch({ type: 'START_OLLAMA_BEGIN' })
    setShowTroubleshooting(false)

    try {
      const startRes = await runtimeApi.startRuntime()
      if (!isMountedRef.current) return
      if (!startRes.success) {
        dispatch({
          type: 'START_OLLAMA_FAILED',
          status: startRes.status,
          message:
            startRes.errorMessage ?? startRes.status.message ?? 'Ollama could not be started.'
        })
        return
      }
      await runRuntimeCheckAndDiscover()
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      dispatch({
        type: 'START_OLLAMA_FAILED',
        message: err instanceof Error ? err.message : 'Unexpected error starting Ollama.'
      })
    }
  }

  const handleLoadRecommendations = async (forceRefreshHardware = false): Promise<void> => {
    const runtimeApi = window.api?.ollamaRuntime
    if (!runtimeApi?.getRecommendations) return
    dispatch({ type: 'LOAD_RECOMMENDATIONS_BEGIN', alternative: true })
    try {
      const recommendations = await runtimeApi.getRecommendations({ forceRefreshHardware })
      if (!isMountedRef.current) return
      dispatch({ type: 'RECOMMENDATIONS_LOADED', recommendations })
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      dispatch({
        type: 'SET_ERROR',
        message: err instanceof Error ? err.message : 'Failed to load hardware recommendations.'
      })
    }
  }

  const runModelTest = async (modelId: string): Promise<void> => {
    const onboardingApi = window.api?.ollamaOnboarding
    if (!onboardingApi) {
      dispatch({
        type: 'SET_ERROR',
        message: 'Local model verification service is unavailable.'
      })
      return
    }

    dispatch({ type: 'TEST_MODEL_BEGIN', modelId })
    void updateState({
      selectedAIPath: 'local',
      selectedLocalModelId: modelId,
      lastSetupStep: 'testing_model'
    })

    try {
      const res = await onboardingApi.testLocalModel(modelId)
      if (!isMountedRef.current) return
      dispatch({ type: 'TEST_MODEL_RESULT', result: res })
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      dispatch({
        type: 'TEST_MODEL_RESULT',
        result: {
          success: false,
          modelId,
          endpointUrl: 'http://127.0.0.1:11434',
          latencyMs: 0,
          error: {
            code: 'UNKNOWN_ERROR',
            message: err instanceof Error ? err.message : 'Local model verification failed.',
            retryable: true
          },
          testedAt: Date.now()
        }
      })
    }
  }

  const handleFinishLocalSetup = async (): Promise<void> => {
    if (!state.selectedModelId || isCompleting) return
    setIsCompleting(true)
    try {
      await completeLocalSetup(state.selectedModelId)
      if (!isMountedRef.current) return
      dispatch({ type: 'COMPLETE_SETUP' })
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      dispatch({
        type: 'SET_ERROR',
        message: err instanceof Error ? err.message : 'Failed to save onboarding completion.'
      })
    } finally {
      if (isMountedRef.current) {
        setIsCompleting(false)
      }
    }
  }

  const handleSkipOnboarding = async (): Promise<void> => {
    await dismissOnboarding()
    navigate('/knowledge-bases', { replace: true })
  }

  const handleCompleteCloud = async (
    providerId?: Parameters<typeof completeCloudSetup>[0]
  ): Promise<void> => {
    await completeCloudSetup(providerId)
    dispatch({ type: 'COMPLETE_SETUP' })
    navigate('/knowledge-bases', { replace: true })
  }

  const renderExistingModelDetails = (model: ModelDescriptorDto): ReactElement => {
    const assessment = state.recommendations?.existingModels.find(
      (e) => e.model.id.toLowerCase() === model.id.toLowerCase()
    )
    const sizeStr = formatModelSize(model.sizeBytes)
    const isSelected = state.selectedModelId === model.id

    return (
      <div
        key={model.id}
        className="privacy-callout-card"
        style={{
          padding: '12px',
          marginTop: 0,
          border: isSelected ? '1.5px solid var(--accent-primary, #6366f1)' : undefined
        }}
        data-testid={`onboarding-existing-model-${model.id}`}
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
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
            <strong style={{ fontSize: '14px' }}>{model.displayName || model.id}</strong>
            {sizeStr && <span className="status-badge status-badge-neutral">{sizeStr}</span>}
            {model.quantizationLevel && (
              <span className="status-badge status-badge-neutral">{model.quantizationLevel}</span>
            )}
            <span className="status-badge status-badge-active">Ready locally</span>
          </div>
          {assessment && (
            <span className="status-badge status-badge-neutral">{assessment.suitability}</span>
          )}
        </div>

        <p className="form-helper" style={{ margin: '0 0 6px 0' }}>
          {assessment?.reason ??
            'Installed on your computer and ready to verify without downloading.'}
        </p>

        <details style={{ marginBottom: '8px', fontSize: '12px' }}>
          <summary style={{ cursor: 'pointer', opacity: 0.85 }}>Technical details</summary>
          <div style={{ marginTop: '4px', opacity: 0.85 }}>
            Model ID: <code>{model.id}</code>
            {model.parameterSize ? ` · ${model.parameterSize}` : ''}
            {model.family ? ` · ${model.family}` : ''}
          </div>
        </details>

        <button
          type="button"
          className={isSelected ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
          aria-pressed={isSelected}
          onClick={() => {
            dispatch({ type: 'SELECT_MODEL', modelId: model.id })
            void updateState({
              selectedAIPath: 'local',
              selectedLocalModelId: model.id,
              lastSetupStep: 'existing_models_found'
            })
          }}
          data-testid={`btn-choose-existing-${model.id}`}
        >
          {isSelected ? 'Selected model' : 'Select this model'}
        </button>
      </div>
    )
  }

  return (
    <div className="page-container" data-testid="local-ai-onboarding-page">
      <div style={{ maxWidth: '880px', margin: '0 auto' }}>
        {state.step !== 'welcome' && <OnboardingProgressIndicator currentStep={state.step} />}

        {/* 1. Welcome Screen */}
        {state.step === 'welcome' && (
          <WelcomeView
            onSelectLocalAi={() => void runRuntimeCheckAndDiscover()}
            onSelectCloudAi={() => {
              hasAttemptedResumeRef.current = true
              dispatch({ type: 'CHOOSE_CLOUD_AI' })
              void updateState({ selectedAIPath: 'cloud', lastSetupStep: 'cloud_providers' })
            }}
            onDismiss={() => void handleSkipOnboarding()}
          />
        )}

        {/* 2. Checking / Starting / Connecting / Discovering Loading States */}
        {(state.step === 'checking_runtime' ||
          state.step === 'starting_ollama' ||
          state.step === 'connecting_ollama' ||
          state.step === 'discovering_models' ||
          state.step === 'loading_hardware') && (
          <div
            className="privacy-callout-card"
            style={{ padding: '20px', marginTop: 0 }}
            role="status"
            aria-live="polite"
            data-testid="onboarding-loading-state"
          >
            <div
              style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}
            >
              <Loader2 size={18} className="spinner text-accent" aria-hidden="true" />
              <h2 className="privacy-callout-title" style={{ margin: 0, fontSize: '16px' }}>
                {state.step === 'starting_ollama'
                  ? 'Starting Ollama...'
                  : state.step === 'connecting_ollama'
                    ? 'Connecting to Ollama...'
                    : state.step === 'discovering_models'
                      ? 'Checking installed AI models...'
                      : state.step === 'loading_hardware'
                        ? 'Inspecting your computer hardware...'
                        : 'Checking for local AI runtime...'}
              </h2>
            </div>
            <p className="privacy-block-text" style={{ margin: 0 }}>
              Orbit is checking your computer automatically — no terminal commands required.
            </p>
          </div>
        )}

        {/* 3. Situation A: Ollama Not Installed */}
        {state.step === 'ollama_not_installed' && (
          <section
            className="privacy-callout-card"
            style={{ padding: '20px', marginTop: 0 }}
            data-testid="onboarding-ollama-not-installed"
          >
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
                <h1 className="page-title" style={{ margin: 0, fontSize: '20px' }}>
                  Set up local AI
                </h1>
                <p className="page-description" style={{ margin: '4px 0 0 0' }}>
                  Let&apos;s get your local AI ready.
                </p>
              </div>
              <span className="status-badge status-badge-neutral">Ollama not detected.</span>
            </div>

            <p className="privacy-block-text" style={{ margin: '0 0 8px 0' }}>
              Ollama is required to run AI models locally on your computer.
            </p>
            <ul style={{ margin: '0 0 14px 18px', fontSize: '13px', lineHeight: 1.55 }}>
              <li>No API key required.</li>
              <li>No cloud AI subscription required for local inference.</li>
              <li>Models run on your computer.</li>
            </ul>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleOpenDownloadPage()}
                data-testid="btn-onboarding-download-ollama"
              >
                <Download size={14} className="inline-icon" aria-hidden="true" />
                Download Ollama
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void runRuntimeCheckAndDiscover()}
                data-testid="btn-onboarding-check-again"
              >
                <RefreshCw size={14} className="inline-icon" aria-hidden="true" />
                I&apos;ve installed Ollama — Check again
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => dispatch({ type: 'BACK_TO_WELCOME' })}
                data-testid="btn-onboarding-back"
              >
                <ArrowLeft size={13} className="inline-icon" aria-hidden="true" />
                Back
              </button>
            </div>

            <p className="form-helper" style={{ margin: 0 }}>
              Install Ollama using the official installer, then return to Orbit and select Check
              again.
            </p>

            {downloadOpenedNotice && (
              <p className="form-helper" role="status" style={{ marginTop: '6px' }}>
                Official Ollama download page opened in your browser.
              </p>
            )}
          </section>
        )}

        {/* 4. Situation B: Ollama Installed but Not Running */}
        {state.step === 'ollama_installed_stopped' && (
          <section
            className="privacy-callout-card"
            style={{ padding: '20px', marginTop: 0 }}
            data-testid="onboarding-ollama-stopped"
          >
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
                <h1 className="page-title" style={{ margin: 0, fontSize: '20px' }}>
                  Ollama detected
                </h1>
              </div>
              <span className="status-badge status-badge-revoked">Not running.</span>
            </div>

            <p className="privacy-block-text" style={{ margin: '0 0 10px 0' }}>
              Ollama is installed, but its local AI server is not responding.
            </p>

            {state.errorMessage && (
              <div
                className="section-alert section-alert-error"
                role="alert"
                style={{ marginBottom: '10px' }}
              >
                <AlertCircle size={15} className="alert-icon" aria-hidden="true" />
                <div className="alert-body">
                  <span>{state.errorMessage}</span>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
              {state.runtimeStatus?.canManageRuntime !== false && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleStartOllama()}
                  data-testid="btn-onboarding-start-ollama"
                >
                  <Play size={14} className="inline-icon" aria-hidden="true" />
                  Start Ollama
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void runRuntimeCheckAndDiscover()}
                data-testid="btn-onboarding-try-again"
              >
                <RefreshCw size={14} className="inline-icon" aria-hidden="true" />
                Try again
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-expanded={showTroubleshooting}
                onClick={() => setShowTroubleshooting((p) => !p)}
              >
                <HelpCircle size={14} className="inline-icon" aria-hidden="true" />
                Troubleshooting information
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => dispatch({ type: 'BACK_TO_WELCOME' })}
              >
                <ArrowLeft size={13} className="inline-icon" aria-hidden="true" />
                Back
              </button>
            </div>

            {showTroubleshooting && (state.runtimeStatus?.troubleshootingSteps.length ?? 0) > 0 && (
              <ul style={{ margin: '8px 0 0 18px', fontSize: '12.5px', lineHeight: 1.5 }}>
                {state.runtimeStatus?.troubleshootingSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* 5. Situation C / Existing Models Prioritized */}
        {state.step === 'existing_models_found' && state.discovery && (
          <section data-testid="onboarding-existing-models-view">
            <div style={{ marginBottom: '14px' }}>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}
              >
                <CheckCircle2 size={20} className="text-accent" aria-hidden="true" />
                <h1 className="page-title" style={{ margin: 0, fontSize: '20px' }}>
                  We found your AI models!
                </h1>
              </div>
              <p className="page-description" style={{ margin: 0 }}>
                Your computer already has local AI models installed. You don&apos;t need to download
                them again.
              </p>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
                gap: '10px',
                marginBottom: '14px'
              }}
            >
              {state.discovery.models.map(renderExistingModelDetails)}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!state.selectedModelId}
                onClick={() => {
                  if (state.selectedModelId) {
                    void runModelTest(state.selectedModelId)
                  }
                }}
                data-testid="btn-test-selected-existing-model"
              >
                {state.selectedModelId
                  ? `Test & continue with ${state.selectedModelId}`
                  : 'Select a model to test'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setShowAlternativeCatalog((p) => !p)
                  if (!state.recommendations) {
                    void handleLoadRecommendations(false)
                  }
                }}
                data-testid="btn-browse-more-models"
              >
                {showAlternativeCatalog
                  ? 'Hide additional model recommendations'
                  : 'Browse other recommended models'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void runRuntimeCheckAndDiscover()}
                data-testid="btn-refresh-existing-models"
              >
                <RefreshCw size={13} className="inline-icon" aria-hidden="true" />
                Refresh models
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => dispatch({ type: 'BACK_TO_WELCOME' })}
              >
                <ArrowLeft size={13} className="inline-icon" aria-hidden="true" />
                Back
              </button>
            </div>

            {showAlternativeCatalog && state.recommendations && (
              <OllamaRecommendationsPanel
                data={state.recommendations}
                selectedModelId={state.selectedModelId ?? null}
                onRefreshHardware={() => void handleLoadRecommendations(true)}
                onRequestDownload={(entry) => setRequestedDownloadModelId(entry.id)}
                onSelectModel={(choice) => {
                  dispatch({ type: 'SELECT_MODEL', modelId: choice.modelId })
                  if (choice.requiresDownload) {
                    setRequestedDownloadModelId(choice.modelId)
                  }
                }}
              />
            )}

            {(requestedDownloadModelId || showAlternativeCatalog) && (
              <OllamaModelManagerPanel
                requestedDownloadModelId={requestedDownloadModelId}
                onClearRequestedDownload={() => setRequestedDownloadModelId(null)}
                onSelectInstalledModel={(id) => {
                  dispatch({ type: 'SELECT_MODEL', modelId: id })
                  void runModelTest(id)
                }}
                onModelsChanged={() => void runRuntimeCheckAndDiscover()}
              />
            )}
          </section>
        )}

        {/* 6. No Models Found -> Hardware Recommendations & Verified Download Flow */}
        {(state.step === 'no_models_found' ||
          state.step === 'showing_recommendations' ||
          state.step === 'model_selected' ||
          state.step === 'download_confirmation' ||
          state.step === 'downloading' ||
          state.step === 'download_interrupted' ||
          state.step === 'verifying_model') && (
          <section data-testid="onboarding-no-models-view">
            <div style={{ marginBottom: '12px' }}>
              <h1 className="page-title" style={{ margin: 0, fontSize: '20px' }}>
                Choose your first AI model
              </h1>
              <p className="page-description" style={{ margin: '4px 0 0 0' }}>
                Ollama is ready, but it does not have a downloaded AI model yet. Orbit will help
                recommend a model that fits your computer.
              </p>
            </div>

            {state.recommendations ? (
              <OllamaRecommendationsPanel
                data={state.recommendations}
                selectedModelId={state.selectedModelId ?? null}
                onRefreshHardware={() => void handleLoadRecommendations(true)}
                onRequestDownload={(entry) => {
                  dispatch({ type: 'OPEN_DOWNLOAD_CONFIRMATION', modelId: entry.id })
                  setRequestedDownloadModelId(entry.id)
                }}
                onSelectModel={(choice) => {
                  dispatch({ type: 'SELECT_MODEL', modelId: choice.modelId })
                  if (!choice.requiresDownload) {
                    void runModelTest(choice.modelId)
                  } else {
                    setRequestedDownloadModelId(choice.modelId)
                  }
                }}
              />
            ) : (
              <div style={{ marginBottom: '12px' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleLoadRecommendations(false)}
                  data-testid="btn-load-recommendations"
                >
                  Inspect computer &amp; load recommendations
                </button>
              </div>
            )}

            <OllamaModelManagerPanel
              requestedDownloadModelId={requestedDownloadModelId}
              onClearRequestedDownload={() => setRequestedDownloadModelId(null)}
              onSelectInstalledModel={(id) => {
                dispatch({ type: 'SELECT_MODEL', modelId: id })
                void runModelTest(id)
              }}
              onModelsChanged={() => void runRuntimeCheckAndDiscover()}
            />

            <div style={{ marginTop: '12px', display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => dispatch({ type: 'BACK_TO_WELCOME' })}
              >
                <ArrowLeft size={13} className="inline-icon" aria-hidden="true" />
                Back
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleSkipOnboarding()}
              >
                Skip for now
              </button>
            </div>
          </section>
        )}

        {/* 7. Local Model Inference Verification */}
        {(state.step === 'testing_model' ||
          state.step === 'model_verification_failed' ||
          state.step === 'ready') &&
          state.selectedModelId && (
            <LocalAIModelTestView
              modelId={state.selectedModelId}
              isTesting={state.step === 'testing_model'}
              result={state.testResult}
              errorMessage={state.errorMessage}
              isCompleting={isCompleting}
              onRetryTest={() => void runModelTest(state.selectedModelId!)}
              onContinueToComplete={() => void handleFinishLocalSetup()}
              onSelectAnotherModel={() => {
                if (state.discovery && state.discovery.models.length > 0) {
                  dispatch({ type: 'SET_STEP', step: 'existing_models_found' })
                } else {
                  dispatch({ type: 'SET_STEP', step: 'showing_recommendations' })
                }
              }}
              onViewRecommendations={() => {
                if (!state.recommendations) {
                  void handleLoadRecommendations(false)
                } else {
                  dispatch({ type: 'SET_STEP', step: 'showing_recommendations' })
                }
              }}
              onSwitchToCloudAi={() => dispatch({ type: 'CHOOSE_CLOUD_AI' })}
            />
          )}

        {/* 8. Completion Screen */}
        {state.step === 'completed' && state.selectedModelId && (
          <LocalAICompletionView
            modelId={state.selectedModelId}
            endpointUrl={onboardingState?.selectedLocalEndpoint ?? 'http://127.0.0.1:11434'}
            onStartUsingOrbit={() => navigate('/knowledge-bases', { replace: true })}
          />
        )}

        {/* 9. Cloud AI Path */}
        {state.step === 'cloud_providers' && (
          <CloudProviderOnboardingView
            onBackToWelcome={() => dispatch({ type: 'BACK_TO_WELCOME' })}
            onSwitchToLocalAi={() => void runRuntimeCheckAndDiscover()}
            onCompleteCloud={(pid) => void handleCompleteCloud(pid)}
            onSkipToWorkspace={() => void handleSkipOnboarding()}
          />
        )}

        {/* 10. Recoverable Error View */}
        {state.step === 'error' && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            data-testid="onboarding-error-view"
          >
            <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <span>{state.errorMessage ?? 'Something went wrong during Local AI setup.'}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void runRuntimeCheckAndDiscover()}
                  data-testid="btn-onboarding-error-retry"
                >
                  Try again
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => dispatch({ type: 'CHOOSE_CLOUD_AI' })}
                >
                  Use Cloud AI instead
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => dispatch({ type: 'BACK_TO_WELCOME' })}
                >
                  Back to Welcome
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
