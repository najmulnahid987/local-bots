import { ReactElement } from 'react'
import { Check } from 'lucide-react'
import type { LocalAiOnboardingStep } from '../../../../shared/ollama-onboarding'

export interface OnboardingProgressIndicatorProps {
  readonly currentStep: LocalAiOnboardingStep
}

const STEPS = [
  { key: 'choose', label: 'Choose AI' },
  { key: 'connect', label: 'Connect Ollama' },
  { key: 'model', label: 'Pick Model' },
  { key: 'verify', label: 'Test & Ready' }
] as const

function resolveStepIndex(step: LocalAiOnboardingStep): number {
  switch (step) {
    case 'welcome':
    case 'cloud_providers':
      return 0
    case 'checking_runtime':
    case 'ollama_not_installed':
    case 'ollama_installed_stopped':
    case 'starting_ollama':
    case 'connecting_ollama':
      return 1
    case 'discovering_models':
    case 'existing_models_found':
    case 'no_models_found':
    case 'loading_hardware':
    case 'showing_recommendations':
    case 'model_selected':
    case 'download_confirmation':
    case 'downloading':
    case 'download_interrupted':
    case 'verifying_model':
      return 2
    case 'testing_model':
    case 'model_verification_failed':
    case 'ready':
    case 'completed':
      return 3
    case 'error':
      return 1
  }
}

export function OnboardingProgressIndicator({
  currentStep
}: OnboardingProgressIndicatorProps): ReactElement {
  const activeIdx = resolveStepIndex(currentStep)

  return (
    <nav
      aria-label="Onboarding progress"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '8px',
        marginBottom: '18px'
      }}
      data-testid="onboarding-progress-indicator"
    >
      {STEPS.map((s, idx) => {
        const isDone = idx < activeIdx || currentStep === 'completed'
        const isActive = idx === activeIdx && currentStep !== 'completed'
        return (
          <div
            key={s.key}
            aria-current={isActive ? 'step' : undefined}
            className={`status-badge ${
              isDone || isActive ? 'status-badge-active' : 'status-badge-neutral'
            }`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '4px 10px',
              fontWeight: isActive ? 600 : 500
            }}
          >
            {isDone ? <Check size={12} aria-hidden="true" /> : <span>{idx + 1}.</span>}
            <span>{s.label}</span>
          </div>
        )
      })}
    </nav>
  )
}
