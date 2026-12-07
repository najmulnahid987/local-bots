import { ReactElement, useState } from 'react'
import { AlertCircle, ArrowLeft, CheckCircle2, HelpCircle, Loader2, RotateCcw } from 'lucide-react'
import type { LocalModelTestResultDto } from '../../../../shared/ollama-onboarding'

export interface LocalAIModelTestViewProps {
  readonly modelId: string
  readonly isTesting: boolean
  readonly result: LocalModelTestResultDto | null
  readonly errorMessage: string | null
  readonly isCompleting?: boolean
  readonly onRetryTest: () => void
  readonly onContinueToComplete: () => void
  readonly onSelectAnotherModel: () => void
  readonly onViewRecommendations: () => void
  readonly onSwitchToCloudAi: () => void
}

export function LocalAIModelTestView({
  modelId,
  isTesting,
  result,
  errorMessage,
  isCompleting = false,
  onRetryTest,
  onContinueToComplete,
  onSelectAnotherModel,
  onViewRecommendations,
  onSwitchToCloudAi
}: LocalAIModelTestViewProps): ReactElement {
  const [showTroubleshooting, setShowTroubleshooting] = useState<boolean>(false)

  if (isTesting) {
    return (
      <div
        className="privacy-callout-card"
        style={{ padding: '18px', marginTop: 0 }}
        role="status"
        aria-live="polite"
        data-testid="local-model-testing-view"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
          <Loader2 size={18} className="spinner text-accent" aria-hidden="true" />
          <h2 className="privacy-callout-title" style={{ margin: 0, fontSize: '16px' }}>
            Testing your local AI model...
          </h2>
        </div>
        <p className="privacy-block-text" style={{ margin: 0 }}>
          Orbit is running a short verification check directly with <code>{modelId}</code> on your
          local Ollama server. No cloud provider or Knowledge Base data is used.
        </p>
      </div>
    )
  }

  if (result?.success) {
    return (
      <div
        className="privacy-callout-card"
        style={{
          padding: '18px',
          marginTop: 0,
          border: '1.5px solid var(--accent-primary, #6366f1)'
        }}
        data-testid="local-model-test-success"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
          <CheckCircle2 size={20} className="text-accent" aria-hidden="true" />
          <div>
            <h2 className="privacy-callout-title" style={{ margin: 0, fontSize: '17px' }}>
              Your local AI is ready!
            </h2>
            <p className="privacy-callout-subtitle" style={{ margin: '2px 0 0 0' }}>
              The selected model successfully responded to Orbit.
            </p>
          </div>
        </div>

        <div
          className="settings-metadata-list"
          style={{ fontSize: '12.5px', marginBottom: '12px' }}
        >
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Verified model</span>
            <span className="settings-metadata-val">
              <code>{result.modelId}</code>
            </span>
          </div>
          {result.responseText && (
            <div className="settings-metadata-row">
              <span className="settings-metadata-key">Local response</span>
              <span className="settings-metadata-val" data-testid="local-model-test-reply">
                &ldquo;{result.responseText}&rdquo;
              </span>
            </div>
          )}
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Response time</span>
            <span className="settings-metadata-val">{result.latencyMs} ms</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={isCompleting}
            onClick={onContinueToComplete}
            data-testid="btn-finish-local-test"
          >
            {isCompleting ? (
              <>
                <Loader2 size={14} className="spinner inline-icon" aria-hidden="true" />
                Saving preferences...
              </>
            ) : (
              'Continue'
            )}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isCompleting}
            onClick={onSelectAnotherModel}
            data-testid="btn-change-verified-model"
          >
            <ArrowLeft size={14} className="inline-icon" aria-hidden="true" />
            Choose a different model
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="privacy-callout-card"
      style={{ padding: '18px', marginTop: 0 }}
      role="alert"
      data-testid="local-model-test-failure"
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
        <AlertCircle size={20} className="text-accent" aria-hidden="true" />
        <div>
          <h2 className="privacy-callout-title" style={{ margin: 0, fontSize: '17px' }}>
            We couldn&apos;t verify this model yet.
          </h2>
          <p className="privacy-callout-subtitle" style={{ margin: '2px 0 0 0' }}>
            Model: <code>{modelId}</code>
          </p>
        </div>
      </div>

      <p className="privacy-block-text" style={{ margin: '0 0 10px 0' }}>
        {errorMessage ??
          result?.error?.message ??
          'The local Ollama server did not return a usable verification reply.'}
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={onRetryTest}
          data-testid="btn-retry-local-test"
        >
          <RotateCcw size={13} className="inline-icon" aria-hidden="true" />
          Try again
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onSelectAnotherModel}
          data-testid="btn-select-another-model"
        >
          Select another model
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onViewRecommendations}
          data-testid="btn-back-to-recommendations"
        >
          View recommendations
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-expanded={showTroubleshooting}
          onClick={() => setShowTroubleshooting((p) => !p)}
          data-testid="btn-test-troubleshooting"
        >
          <HelpCircle size={13} className="inline-icon" aria-hidden="true" />
          Troubleshooting information
        </button>
      </div>

      {showTroubleshooting && (
        <ul style={{ margin: '8px 0 10px 18px', fontSize: '12.5px', lineHeight: 1.55 }}>
          <li>Confirm the Ollama server is running on http://127.0.0.1:11434.</li>
          <li>
            If the model is too large for currently free RAM, close other apps or pick a smaller
            lightweight model.
          </li>
          <li>
            You can also switch to Cloud AI on the Welcome screen anytime.{' '}
            <button
              type="button"
              className="btn-primary-link"
              onClick={onSwitchToCloudAi}
              data-testid="btn-switch-cloud-from-test"
            >
              Switch to Cloud AI
            </button>
          </li>
        </ul>
      )}
    </div>
  )
}
