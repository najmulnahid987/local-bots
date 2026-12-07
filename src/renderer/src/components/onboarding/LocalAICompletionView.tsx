import { ReactElement } from 'react'
import { CheckCircle2 } from 'lucide-react'

export interface LocalAICompletionViewProps {
  readonly modelId: string
  readonly endpointUrl: string
  readonly onStartUsingOrbit: () => void
}

export function LocalAICompletionView({
  modelId,
  endpointUrl,
  onStartUsingOrbit
}: LocalAICompletionViewProps): ReactElement {
  return (
    <section
      className="privacy-callout-card"
      style={{
        padding: '22px',
        marginTop: 0,
        border: '1.5px solid var(--accent-primary, #6366f1)'
      }}
      aria-labelledby="onboarding-complete-heading"
      data-testid="local-ai-completion-view"
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
        <CheckCircle2 size={22} className="text-accent" aria-hidden="true" />
        <div>
          <h1 id="onboarding-complete-heading" className="page-title" style={{ margin: 0 }}>
            You&apos;re all set!
          </h1>
          <p className="page-description" style={{ margin: '4px 0 0 0' }}>
            Your local AI assistant is ready to use.
          </p>
        </div>
      </div>

      <table
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          fontSize: '13px',
          marginBottom: '16px'
        }}
        data-testid="completion-summary-table"
      >
        <tbody>
          <tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', opacity: 0.75 }}>Provider</th>
            <td style={{ padding: '6px 8px' }}>Ollama</td>
          </tr>
          <tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', opacity: 0.75 }}>Model</th>
            <td style={{ padding: '6px 8px' }}>
              <code>{modelId}</code>
            </td>
          </tr>
          <tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', opacity: 0.75 }}>Connection</th>
            <td style={{ padding: '6px 8px' }}>Connected ({endpointUrl})</td>
          </tr>
          <tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', opacity: 0.75 }}>API key</th>
            <td style={{ padding: '6px 8px' }}>Not required</td>
          </tr>
          <tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', opacity: 0.75 }}>Processing</th>
            <td style={{ padding: '6px 8px' }}>Runs locally</td>
          </tr>
        </tbody>
      </table>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' }}>
        <button
          type="button"
          className="btn btn-primary"
          onClick={onStartUsingOrbit}
          data-testid="btn-start-using-orbit"
        >
          Start using Orbit
        </button>
      </div>

      <p className="form-helper" style={{ margin: '10px 0 0 0' }}>
        Your local AI setup is complete. You can manage Ollama and choose a different model later.
      </p>
    </section>
  )
}
