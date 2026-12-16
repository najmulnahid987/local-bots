import { ReactElement } from 'react'
import { ExternalLink, ShieldCheck } from 'lucide-react'

export function ProviderPrivacyInformation(): ReactElement {
  return (
    <div className="privacy-callout-card privacy-vendor-compact" aria-label="Provider Data Policies">
      <div className="privacy-vendor-compact-header">
        <ShieldCheck size={16} className="text-accent" aria-hidden="true" />
        <h3 className="privacy-vendor-heading">Provider Data Policies</h3>
      </div>

      <ul className="privacy-vendor-grid">
        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>OpenAI</strong>
            <a
              href="https://openai.com/enterprise-privacy"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="OpenAI Enterprise Privacy policy (opens in new tab)"
            >
              Policy <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>Standard API inputs/outputs are not used for model training by default.</span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>Anthropic</strong>
            <a
              href="https://trust.anthropic.com"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="Anthropic Trust Center (opens in new tab)"
            >
              Trust Center <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>Commercial API terms apply unless Zero Data Retention (ZDR) is active.</span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>Google Gemini</strong>
            <a
              href="https://ai.google.dev/terms"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="Google Gemini API Terms of Service (opens in new tab)"
            >
              Terms <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>Free tiers may log prompts; paid Cloud/Gemini API tiers do not train.</span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>Groq:</strong>
            <a
              href="https://console.groq.com/docs/your-data"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="Groq Data Privacy Documentation (opens in new tab)"
            >
              Data Terms <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>Direct HTTPS to Groq LPU; commercial terms do not train on prompts.</span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>OpenRouter</strong>
            <a
              href="https://openrouter.ai/privacy"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="OpenRouter Privacy Policy (opens in new tab)"
            >
              Privacy Policy <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>
            Intermediary router governed by your routing settings; ZDR filtering is not an absolute
            zero-retention guarantee.
          </span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>Perplexity</strong>
            <a
              href="https://www.perplexity.ai/hub/legal/privacy-policy"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="Perplexity Privacy Policy (opens in new tab)"
            >
              Privacy Policy <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>
            Direct HTTPS to <code>api.perplexity.ai</code> with <code>store: false</code>; does not
            guarantee zero data retention across routed models.
          </span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>xAI (Grok)</strong>
            <a
              href="https://x.ai/legal/privacy-policy"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="xAI Privacy Policy (opens in new tab)"
            >
              Privacy Policy <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>
            Direct HTTPS to <code>api.x.ai</code> (<code>store: false</code>); a consumer Grok or X
            subscription does not include xAI API credits.
          </span>
        </li>

        <li className="privacy-vendor-tile">
          <div className="privacy-vendor-tile-head">
            <strong>Ollama (Local AI)</strong>
            <a
              href="https://docs.ollama.com/api"
              target="_blank"
              rel="noreferrer noopener"
              className="privacy-external-link"
              aria-label="Ollama API Documentation (opens in new tab)"
            >
              API Docs <ExternalLink size={11} className="inline-icon" aria-hidden="true" />
            </a>
          </div>
          <span>
            Runs locally via <code>http://127.0.0.1:11434</code> with zero cloud egress.
          </span>
        </li>
      </ul>
    </div>
  )
}
