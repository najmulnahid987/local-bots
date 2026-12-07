import { ReactElement } from 'react'
import { ArrowRight, Cloud, Cpu, Sparkles } from 'lucide-react'

export interface WelcomeViewProps {
  readonly onSelectLocalAi: () => void
  readonly onSelectCloudAi: () => void
  readonly onDismiss?: () => void
}

export function WelcomeView({
  onSelectLocalAi,
  onSelectCloudAi,
  onDismiss
}: WelcomeViewProps): ReactElement {
  return (
    <section aria-labelledby="welcome-orbit-heading" data-testid="onboarding-welcome-view">
      <div style={{ marginBottom: '20px' }}>
        <span
          className="status-badge status-badge-neutral"
          style={{ marginBottom: '10px', display: 'inline-flex', textTransform: 'lowercase' }}
        >
          orbit
        </span>
        <h1 id="welcome-orbit-heading" className="page-title" style={{ marginBottom: '6px' }}>
          Welcome to Orbit
        </h1>
        <h2
          style={{
            margin: '0 0 6px 0',
            fontSize: '18px',
            fontWeight: 500
          }}
        >
          Your AI workspace starts here.
        </h2>
        <p className="page-description" style={{ margin: 0 }}>
          Choose how you want to power your AI assistant.
        </p>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: '16px',
          marginBottom: '16px'
        }}
      >
        {/* Local AI — Recommended */}
        <article
          className="privacy-callout-card"
          style={{
            padding: '18px',
            marginTop: 0,
            border: '1.5px solid var(--accent-primary, #6366f1)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: '14px'
          }}
          aria-label="Local AI setup option"
          data-testid="welcome-local-ai-card"
        >
          <div>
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
                <Cpu size={18} className="text-accent" aria-hidden="true" />
                <h3 className="privacy-callout-title" style={{ margin: 0, fontSize: '16px' }}>
                  Local AI
                </h3>
              </div>
              <span className="status-badge status-badge-active">
                <Sparkles size={11} className="inline-icon" aria-hidden="true" /> Recommended
              </span>
            </div>

            <p className="privacy-block-text" style={{ margin: '0 0 10px 0' }}>
              Run AI models directly on your computer.
            </p>
            <ul style={{ margin: '0 0 10px 18px', fontSize: '13px', lineHeight: 1.55 }}>
              <li>No API keys or cloud subscriptions required for local inference.</li>
              <li>Models run on your computer.</li>
              <li>Existing Ollama installations and models are detected automatically.</li>
            </ul>
          </div>

          <div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={onSelectLocalAi}
              data-testid="btn-welcome-local-ai"
            >
              Get started with free local AI
              <ArrowRight size={15} className="inline-icon" aria-hidden="true" />
            </button>
            <p className="form-helper" style={{ margin: '8px 0 0 0', textAlign: 'center' }}>
              Powered by Ollama · Requires a compatible computer.
            </p>
          </div>
        </article>

        {/* Cloud AI */}
        <article
          className="privacy-callout-card"
          style={{
            padding: '18px',
            marginTop: 0,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: '14px'
          }}
          aria-label="Cloud AI setup option"
          data-testid="welcome-cloud-ai-card"
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <Cloud size={18} className="text-accent" aria-hidden="true" />
              <h3 className="privacy-callout-title" style={{ margin: 0, fontSize: '16px' }}>
                Cloud AI
              </h3>
            </div>

            <p className="privacy-block-text" style={{ margin: '0 0 10px 0' }}>
              Connect providers such as Gemini, OpenAI, Anthropic, Groq, OpenRouter, Perplexity, and
              xAI using your own API keys.
            </p>
            <ul style={{ margin: '0 0 10px 18px', fontSize: '13px', lineHeight: 1.55 }}>
              <li>API keys are encrypted with your OS credential vault.</li>
              <li>Direct TLS connections with zero third-party Orbit proxies.</li>
            </ul>
          </div>

          <div>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={onSelectCloudAi}
              data-testid="btn-welcome-cloud-ai"
            >
              Connect a cloud provider
              <ArrowRight size={15} className="inline-icon" aria-hidden="true" />
            </button>
            <p className="form-helper" style={{ margin: '8px 0 0 0', textAlign: 'center' }}>
              You can change your AI provider anytime in Settings.
            </p>
          </div>
        </article>
      </div>

      {onDismiss && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onDismiss}
            data-testid="btn-welcome-skip"
          >
            Skip for now
          </button>
        </div>
      )}
    </section>
  )
}
