import {
  ReactElement,
  ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react'
import type {
  PersistedOnboardingStateDto,
  UpdateOnboardingStateInput
} from '../../../shared/ollama-onboarding'
import type { ProviderId } from '../../../shared/providers'
import { OnboardingContext } from './onboarding-context-instance'

export function OnboardingProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const hasOnboardingBridge = typeof window.api?.ollamaOnboarding?.getState === 'function'
  const [onboardingState, setOnboardingState] = useState<PersistedOnboardingStateDto | null>(null)
  const [loading, setLoading] = useState<boolean>(hasOnboardingBridge)
  const [initialized, setInitialized] = useState<boolean>(!hasOnboardingBridge)
  const isMountedRef = useRef<boolean>(true)

  useEffect(() => {
    isMountedRef.current = true
    const api = window.api?.ollamaOnboarding
    if (!api) {
      return () => {
        isMountedRef.current = false
      }
    }

    let cancelled = false
    void (async () => {
      try {
        const res = await api.getState()
        if (!cancelled && isMountedRef.current) {
          setOnboardingState(res)
        }
      } catch {
        // Non-blocking fallback: do not trap users in onboarding if IPC fails
      } finally {
        if (!cancelled && isMountedRef.current) {
          setLoading(false)
          setInitialized(true)
        }
      }
    })()

    return () => {
      cancelled = true
      isMountedRef.current = false
    }
  }, [])

  const refreshState = useCallback(async (): Promise<PersistedOnboardingStateDto | null> => {
    const api = window.api?.ollamaOnboarding
    if (!api) return null
    try {
      const res = await api.getState()
      if (isMountedRef.current) {
        setOnboardingState(res)
      }
      return res
    } catch {
      return null
    }
  }, [])

  const updateState = useCallback(
    async (input: UpdateOnboardingStateInput): Promise<PersistedOnboardingStateDto | null> => {
      const api = window.api?.ollamaOnboarding
      if (!api) return null
      const res = await api.updateState(input)
      if (isMountedRef.current) {
        setOnboardingState(res)
      }
      return res
    },
    []
  )

  const completeLocalSetup = useCallback(
    async (modelId: string): Promise<PersistedOnboardingStateDto | null> => {
      const api = window.api?.ollamaOnboarding
      if (!api) return null
      const res = await api.completeLocalSetup(modelId)
      if (isMountedRef.current) {
        setOnboardingState(res)
      }
      return res
    },
    []
  )

  const completeCloudSetup = useCallback(
    async (providerId?: ProviderId): Promise<PersistedOnboardingStateDto | null> => {
      const api = window.api?.ollamaOnboarding
      if (!api) return null
      const res = await api.completeCloudSetup(providerId)
      if (isMountedRef.current) {
        setOnboardingState(res)
      }
      return res
    },
    []
  )

  const dismissOnboarding = useCallback(async (): Promise<PersistedOnboardingStateDto | null> => {
    const api = window.api?.ollamaOnboarding
    if (!api) return null
    const res = await api.dismissOnboarding()
    if (isMountedRef.current) {
      setOnboardingState(res)
    }
    return res
  }, [])

  const reopenOnboarding = useCallback(async (): Promise<PersistedOnboardingStateDto | null> => {
    const api = window.api?.ollamaOnboarding
    if (!api) return null
    const res = await api.reopenOnboarding()
    if (isMountedRef.current) {
      setOnboardingState(res)
    }
    return res
  }, [])

  const shouldShowOnboardingOnLaunch = Boolean(
    onboardingState && onboardingState.shouldShowOnboardingOnLaunch
  )

  return (
    <OnboardingContext.Provider
      value={{
        onboardingState,
        loading,
        initialized,
        shouldShowOnboardingOnLaunch,
        refreshState,
        updateState,
        completeLocalSetup,
        completeCloudSetup,
        dismissOnboarding,
        reopenOnboarding
      }}
    >
      {children}
    </OnboardingContext.Provider>
  )
}
