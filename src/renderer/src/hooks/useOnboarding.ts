import { useContext } from 'react'
import {
  OnboardingContext,
  type OnboardingContextValue
} from '../contexts/onboarding-context-instance'

export function useOnboarding(): OnboardingContextValue {
  const ctx = useContext(OnboardingContext)
  if (!ctx) {
    return {
      onboardingState: null,
      loading: false,
      initialized: true,
      shouldShowOnboardingOnLaunch: false,
      refreshState: async () => null,
      updateState: async () => null,
      completeLocalSetup: async () => null,
      completeCloudSetup: async () => null,
      dismissOnboarding: async () => null,
      reopenOnboarding: async () => null
    }
  }
  return ctx
}
