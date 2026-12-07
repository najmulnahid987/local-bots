import { ReactElement, useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, Cloud, KeyRound } from 'lucide-react'
import type {
  ProviderCatalogDto,
  ProviderConnectionSummary,
  ProviderId
} from '../../../../shared/providers'
import { AddProviderConnectionDialog } from '../settings/AddProviderConnectionDialog'

export interface CloudProviderOnboardingViewProps {
  readonly onBackToWelcome: () => void
  readonly onSwitchToLocalAi: () => void
  readonly onCompleteCloud: (providerId?: ProviderId) => void
  readonly onSkipToWorkspace: () => void
}

const CLOUD_PROVIDER_LABELS: ReadonlyArray<{
  readonly id: ProviderId
  readonly name: string
  readonly summary: string
}> = [
  { id: 'google', name: 'Google Gemini', summary: 'Gemini models with your Google AI API key.' },
  { id: 'openai', name: 'OpenAI', summary: 'GPT models with your OpenAI API key.' },
  { id: 'anthropic', name: 'Anthropic', summary: 'Claude models with your Anthropic API key.' },
  { id: 'groq', name: 'Groq', summary: 'Fast hosted inference with your Groq API key.' },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    summary: 'Unified cloud routing with your OpenRouter key.'
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    summary: 'Sonar research models with your Perplexity key.'
  },
  { id: 'xai', name: 'xAI', summary: 'Grok models with your xAI API key.' }
]

export function CloudProviderOnboardingView({
  onBackToWelcome,
  onSwitchToLocalAi,
  onCompleteCloud,
  onSkipToWorkspace
}: CloudProviderOnboardingViewProps): ReactElement {
  const [catalog, setCatalog] = useState<ProviderCatalogDto | null>(null)
  const [connections, setConnections] = useState<readonly ProviderConnectionSummary[]>([])
  const [isDialogOpen, setIsDialogOpen] = useState<boolean>(false)
  const [connectedProviderId, setConnectedProviderId] = useState<ProviderId | undefined>(undefined)

  useEffect(() => {
    const providersApi = window.api?.providers
    if (!providersApi) return
    let cancelled = false
    void (async () => {
      try {
        const [cat, conns] = await Promise.all([
          providersApi.getCatalog(),
          providersApi.listConnections()
        ])
        if (!cancelled) {
          setCatalog(cat)
          setConnections(conns.filter((c) => c.providerId !== 'ollama'))
        }
      } catch {
        // Non-blocking; dialog still handles errors cleanly
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <section
      className="privacy-callout-card"
      style={{ padding: '20px', marginTop: 0 }}
      aria-labelledby="cloud-onboarding-heading"
      data-testid="cloud-provider-onboarding-view"
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
        <Cloud size={18} className="text-accent" aria-hidden="true" />
        <h2
          id="cloud-onboarding-heading"
          className="privacy-callout-title"
          style={{ margin: 0, fontSize: '18px' }}
        >
          Connect a Cloud AI provider
        </h2>
      </div>
      <p className="privacy-block-text" style={{ margin: '0 0 12px 0' }}>
        Orbit connects directly to your chosen provider using your own API key encrypted in your
        operating system&apos;s credential vault.
      </p>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '8px',
          marginBottom: '14px'
        }}
      >
        {CLOUD_PROVIDER_LABELS.map((p) => {
          const isConnected = connections.some(
            (c) => c.providerId === p.id && c.status === 'active'
          )
          return (
            <div
              key={p.id}
              className="privacy-callout-card"
              style={{ padding: '10px', marginTop: 0 }}
              data-testid={`cloud-provider-tile-${p.id}`}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '4px'
                }}
              >
                <strong style={{ fontSize: '13px' }}>{p.name}</strong>
                {isConnected && <span className="status-badge status-badge-active">Connected</span>}
              </div>
              <p className="form-helper" style={{ margin: 0 }}>
                {p.summary}
              </p>
            </div>
          )
        })}
      </div>

      {connections.length > 0 && (
        <div
          className="privacy-callout-card"
          style={{ padding: '10px 12px', marginBottom: '12px' }}
          role="status"
          data-testid="cloud-connected-summary"
        >
          <CheckCircle2 size={15} className="inline-icon text-accent" aria-hidden="true" />{' '}
          <span style={{ fontSize: '13px' }}>
            Connected {connections.length} cloud provider connection
            {connections.length === 1 ? '' : 's'}. You are ready to continue to Orbit.
          </span>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => setIsDialogOpen(true)}
          data-testid="btn-open-cloud-provider-dialog"
        >
          <KeyRound size={14} className="inline-icon" aria-hidden="true" />
          Connect Cloud Provider
        </button>

        {connections.length > 0 && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onCompleteCloud(connectedProviderId ?? connections[0]?.providerId)}
            data-testid="btn-continue-cloud-to-orbit"
          >
            Continue to Orbit
          </button>
        )}

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onSkipToWorkspace}
          data-testid="btn-skip-cloud-setup"
        >
          Skip for now
        </button>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onBackToWelcome}
          data-testid="btn-back-to-welcome-from-cloud"
        >
          <ArrowLeft size={13} className="inline-icon" aria-hidden="true" />
          Back
        </button>
      </div>

      <p className="form-helper" style={{ margin: 0 }}>
        Don&apos;t have an API key yet?{' '}
        <button
          type="button"
          style={{
            background: 'transparent',
            border: 'none',
            padding: 0,
            color: 'var(--accent-primary, #2563eb)',
            textDecoration: 'underline',
            cursor: 'pointer',
            fontSize: 'inherit',
            fontWeight: 500
          }}
          onClick={onSwitchToLocalAi}
          data-testid="btn-switch-local-from-cloud"
        >
          Use free Local AI instead
        </button>
      </p>

      {isDialogOpen && (
        <AddProviderConnectionDialog
          isOpen={true}
          catalog={catalog}
          onClose={() => setIsDialogOpen(false)}
          onSuccess={(conn) => {
            setConnections((prev) => [...prev, conn])
            if (conn.providerId !== 'ollama') {
              setConnectedProviderId(conn.providerId)
            }
          }}
        />
      )}
    </section>
  )
}
