import { createContext } from 'react'
import type {
  PersistedOnboardingStateDto,
  UpdateOnboardingStateInput
} from '../../../shared/ollama-onboarding'
import type { ProviderId } from '../../../shared/providers'

export interface OnboardingContextValue {
  readonly onboardingState: PersistedOnboardingStateDto | null
  readonly loading: boolean
  readonly initialized: boolean
  readonly shouldShowOnboardingOnLaunch: boolean
  readonly refreshState: () => Promise<PersistedOnboardingStateDto | null>
  readonly updateState: (
    input: UpdateOnboardingStateInput
  ) => Promise<PersistedOnboardingStateDto | null>
  readonly completeLocalSetup: (modelId: string) => Promise<PersistedOnboardingStateDto | null>
  readonly completeCloudSetup: (
    providerId?: ProviderId
  ) => Promise<PersistedOnboardingStateDto | null>
  readonly dismissOnboarding: () => Promise<PersistedOnboardingStateDto | null>
  readonly reopenOnboarding: () => Promise<PersistedOnboardingStateDto | null>
}

export const OnboardingContext = createContext<OnboardingContextValue | null>(null)
