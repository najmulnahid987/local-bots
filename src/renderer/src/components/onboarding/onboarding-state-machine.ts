import type { LocalModelRecommendationsResultDto } from '../../../../shared/ollama-recommendations'
import type {
  OllamaModelDiscoveryResultDto,
  OllamaRuntimeStatusDto
} from '../../../../shared/ollama-runtime'
import type { OllamaPullProgressDto } from '../../../../shared/ollama-model-management'
import type {
  LocalAiOnboardingStep,
  LocalModelTestResultDto,
  OnboardingAiPath,
  PersistedOnboardingStateDto
} from '../../../../shared/ollama-onboarding'

export interface LocalAiOnboardingState {
  readonly step: LocalAiOnboardingStep
  readonly selectedPath?: OnboardingAiPath
  readonly selectedModelId?: string
  readonly runtimeStatus: OllamaRuntimeStatusDto | null
  readonly discovery: OllamaModelDiscoveryResultDto | null
  readonly recommendations: LocalModelRecommendationsResultDto | null
  readonly activePull: OllamaPullProgressDto | null
  readonly testResult: LocalModelTestResultDto | null
  readonly errorMessage: string | null
  readonly showRecommendationsAlternative: boolean
}

const TERMINAL_LOCKED_STEPS = new Set<LocalAiOnboardingStep>(['completed'])

const ALLOWED_TRANSITIONS: Readonly<
  Record<LocalAiOnboardingStep, ReadonlySet<LocalAiOnboardingStep>>
> = {
  welcome: new Set(['checking_runtime', 'cloud_providers', 'loading_hardware', 'error']),
  checking_runtime: new Set([
    'welcome',
    'ollama_not_installed',
    'ollama_installed_stopped',
    'starting_ollama',
    'connecting_ollama',
    'discovering_models',
    'error'
  ]),
  ollama_not_installed: new Set(['welcome', 'checking_runtime', 'cloud_providers', 'error']),
  ollama_installed_stopped: new Set([
    'welcome',
    'checking_runtime',
    'starting_ollama',
    'discovering_models',
    'cloud_providers',
    'error'
  ]),
  starting_ollama: new Set([
    'connecting_ollama',
    'discovering_models',
    'ollama_installed_stopped',
    'ollama_not_installed',
    'error',
    'welcome'
  ]),
  connecting_ollama: new Set([
    'discovering_models',
    'ollama_installed_stopped',
    'error',
    'welcome'
  ]),
  discovering_models: new Set([
    'existing_models_found',
    'no_models_found',
    'loading_hardware',
    'showing_recommendations',
    'testing_model',
    'error',
    'welcome'
  ]),
  existing_models_found: new Set([
    'existing_models_found',
    'model_selected',
    'loading_hardware',
    'showing_recommendations',
    'testing_model',
    'discovering_models',
    'welcome',
    'error'
  ]),
  no_models_found: new Set([
    'loading_hardware',
    'showing_recommendations',
    'discovering_models',
    'welcome',
    'error'
  ]),
  loading_hardware: new Set([
    'showing_recommendations',
    'no_models_found',
    'existing_models_found',
    'welcome',
    'error'
  ]),
  showing_recommendations: new Set([
    'showing_recommendations',
    'model_selected',
    'download_confirmation',
    'downloading',
    'testing_model',
    'existing_models_found',
    'discovering_models',
    'welcome',
    'error'
  ]),
  model_selected: new Set([
    'download_confirmation',
    'downloading',
    'testing_model',
    'existing_models_found',
    'showing_recommendations',
    'welcome'
  ]),
  download_confirmation: new Set([
    'downloading',
    'verifying_model',
    'showing_recommendations',
    'existing_models_found',
    'welcome',
    'error'
  ]),
  downloading: new Set([
    'downloading',
    'download_interrupted',
    'verifying_model',
    'testing_model',
    'showing_recommendations',
    'error',
    'welcome'
  ]),
  download_interrupted: new Set([
    'downloading',
    'verifying_model',
    'discovering_models',
    'showing_recommendations',
    'welcome',
    'error'
  ]),
  verifying_model: new Set([
    'testing_model',
    'model_verification_failed',
    'existing_models_found',
    'showing_recommendations',
    'error'
  ]),
  testing_model: new Set([
    'ready',
    'model_verification_failed',
    'existing_models_found',
    'showing_recommendations',
    'welcome',
    'error'
  ]),
  model_verification_failed: new Set([
    'testing_model',
    'existing_models_found',
    'showing_recommendations',
    'discovering_models',
    'welcome',
    'cloud_providers'
  ]),
  ready: new Set([
    'completed',
    'testing_model',
    'existing_models_found',
    'showing_recommendations',
    'welcome'
  ]),
  completed: new Set(['welcome']),
  error: new Set([
    'welcome',
    'checking_runtime',
    'ollama_not_installed',
    'ollama_installed_stopped',
    'discovering_models',
    'showing_recommendations',
    'cloud_providers'
  ]),
  cloud_providers: new Set(['welcome', 'completed', 'checking_runtime'])
}

export function canTransitionOnboardingStep(
  from: LocalAiOnboardingStep,
  to: LocalAiOnboardingStep
): boolean {
  if (from === to) return true
  const allowed = ALLOWED_TRANSITIONS[from]
  return Boolean(allowed && allowed.has(to))
}

export function createInitialOnboardingState(
  persisted?: PersistedOnboardingStateDto | null
): LocalAiOnboardingState {
  if (persisted?.onboardingStatus === 'completed' && persisted.selectedAIPath === 'local') {
    return {
      step: 'welcome',
      selectedPath: 'local',
      selectedModelId: persisted.selectedLocalModelId,
      runtimeStatus: null,
      discovery: null,
      recommendations: null,
      activePull: null,
      testResult: null,
      errorMessage: null,
      showRecommendationsAlternative: false
    }
  }

  return {
    step: 'welcome',
    selectedPath: persisted?.selectedAIPath,
    selectedModelId: persisted?.selectedLocalModelId,
    runtimeStatus: null,
    discovery: null,
    recommendations: null,
    activePull: null,
    testResult: null,
    errorMessage: null,
    showRecommendationsAlternative: false
  }
}

export type OnboardingAction =
  | { readonly type: 'CHOOSE_LOCAL_AI' }
  | { readonly type: 'CHOOSE_CLOUD_AI' }
  | { readonly type: 'BACK_TO_WELCOME' }
  | { readonly type: 'REOPEN_WIZARD' }
  | { readonly type: 'SET_RUNTIME_STATUS'; readonly status: OllamaRuntimeStatusDto }
  | { readonly type: 'START_OLLAMA_BEGIN' }
  | {
      readonly type: 'START_OLLAMA_FAILED'
      readonly message: string
      readonly status?: OllamaRuntimeStatusDto
    }
  | { readonly type: 'DISCOVERY_BEGIN' }
  | {
      readonly type: 'DISCOVERY_RESULT'
      readonly discovery: OllamaModelDiscoveryResultDto
      readonly recommendations?: LocalModelRecommendationsResultDto | null
    }
  | { readonly type: 'LOAD_RECOMMENDATIONS_BEGIN'; readonly alternative?: boolean }
  | {
      readonly type: 'RECOMMENDATIONS_LOADED'
      readonly recommendations: LocalModelRecommendationsResultDto
    }
  | {
      readonly type: 'SELECT_MODEL'
      readonly modelId: string
      readonly nextStep?: LocalAiOnboardingStep
    }
  | { readonly type: 'OPEN_DOWNLOAD_CONFIRMATION'; readonly modelId: string }
  | { readonly type: 'SYNC_PULL_PROGRESS'; readonly progress: OllamaPullProgressDto }
  | { readonly type: 'TEST_MODEL_BEGIN'; readonly modelId: string }
  | { readonly type: 'TEST_MODEL_RESULT'; readonly result: LocalModelTestResultDto }
  | { readonly type: 'SET_STEP'; readonly step: LocalAiOnboardingStep }
  | { readonly type: 'COMPLETE_SETUP' }
  | { readonly type: 'SET_ERROR'; readonly message: string }

function transitionStep(
  current: LocalAiOnboardingStep,
  target: LocalAiOnboardingStep
): LocalAiOnboardingStep {
  if (TERMINAL_LOCKED_STEPS.has(current) && target !== 'welcome') {
    return current
  }
  return canTransitionOnboardingStep(current, target) ? target : current
}

export function onboardingReducer(
  state: LocalAiOnboardingState,
  action: OnboardingAction
): LocalAiOnboardingState {
  switch (action.type) {
    case 'REOPEN_WIZARD':
      return {
        ...state,
        step: 'welcome',
        errorMessage: null,
        testResult: null
      }

    case 'CHOOSE_LOCAL_AI':
      return {
        ...state,
        step: 'checking_runtime',
        selectedPath: 'local',
        errorMessage: null
      }

    case 'CHOOSE_CLOUD_AI':
      return {
        ...state,
        step: transitionStep(state.step, 'cloud_providers'),
        selectedPath: 'cloud',
        errorMessage: null
      }

    case 'BACK_TO_WELCOME':
      return {
        ...state,
        step: 'welcome',
        errorMessage: null
      }

    case 'SET_RUNTIME_STATUS': {
      const s = action.status
      let nextStep: LocalAiOnboardingStep = state.step
      if (s.phase === 'starting_ollama' || s.phase === 'waiting_for_local_server') {
        nextStep = transitionStep(state.step, 'starting_ollama')
      } else if (s.phase === 'connecting') {
        nextStep = transitionStep(state.step, 'connecting_ollama')
      } else if (s.classification === 'running') {
        nextStep = transitionStep(state.step, 'discovering_models')
      } else if (s.classification === 'not_installed') {
        nextStep = transitionStep(state.step, 'ollama_not_installed')
      } else if (
        s.classification === 'installed_stopped' ||
        s.classification === 'installed_but_unmanageable'
      ) {
        nextStep = transitionStep(state.step, 'ollama_installed_stopped')
      } else if (s.classification === 'detection_error') {
        nextStep = transitionStep(state.step, 'error')
      }

      return {
        ...state,
        step: nextStep,
        runtimeStatus: s,
        errorMessage: s.classification === 'detection_error' ? s.message : null
      }
    }

    case 'START_OLLAMA_BEGIN':
      return {
        ...state,
        step: transitionStep(state.step, 'starting_ollama'),
        errorMessage: null
      }

    case 'START_OLLAMA_FAILED':
      return {
        ...state,
        step: action.status
          ? transitionStep(state.step, 'ollama_installed_stopped')
          : transitionStep(state.step, 'error'),
        runtimeStatus: action.status ?? state.runtimeStatus,
        errorMessage: action.message
      }

    case 'DISCOVERY_BEGIN':
      return {
        ...state,
        step: transitionStep(state.step, 'discovering_models'),
        errorMessage: null
      }

    case 'DISCOVERY_RESULT': {
      const { discovery, recommendations } = action
      if (
        discovery.status === 'server_unavailable' ||
        discovery.status === 'discovery_failed' ||
        discovery.status === 'malformed_response'
      ) {
        return {
          ...state,
          discovery,
          recommendations: recommendations ?? state.recommendations,
          step: transitionStep(state.step, 'error'),
          errorMessage: discovery.errorMessage ?? 'Could not discover installed Ollama models.'
        }
      }

      if (discovery.models.length > 0) {
        return {
          ...state,
          discovery,
          recommendations: recommendations ?? state.recommendations,
          step: transitionStep(state.step, 'existing_models_found'),
          showRecommendationsAlternative: false,
          errorMessage: null
        }
      }

      return {
        ...state,
        discovery,
        recommendations: recommendations ?? state.recommendations,
        step: recommendations
          ? transitionStep(state.step, 'showing_recommendations')
          : transitionStep(state.step, 'no_models_found'),
        errorMessage: null
      }
    }

    case 'LOAD_RECOMMENDATIONS_BEGIN':
      return {
        ...state,
        step: transitionStep(state.step, 'loading_hardware'),
        showRecommendationsAlternative: Boolean(action.alternative),
        errorMessage: null
      }

    case 'RECOMMENDATIONS_LOADED':
      return {
        ...state,
        recommendations: action.recommendations,
        step: transitionStep(state.step, 'showing_recommendations'),
        errorMessage: null
      }

    case 'SELECT_MODEL':
      return {
        ...state,
        selectedModelId: action.modelId,
        step: action.nextStep ? transitionStep(state.step, action.nextStep) : state.step,
        errorMessage: null
      }

    case 'OPEN_DOWNLOAD_CONFIRMATION':
      return {
        ...state,
        selectedModelId: action.modelId,
        step: transitionStep(state.step, 'download_confirmation'),
        errorMessage: null
      }

    case 'SYNC_PULL_PROGRESS': {
      const p = action.progress
      let nextStep = state.step
      if (
        p.phase === 'preparing' ||
        p.phase === 'pulling_manifest' ||
        p.phase === 'downloading' ||
        p.phase === 'writing_manifest' ||
        p.phase === 'cleaning'
      ) {
        nextStep = transitionStep(state.step, 'downloading')
      } else if (p.phase === 'verifying') {
        nextStep = transitionStep(state.step, 'verifying_model')
      } else if (p.phase === 'interrupted') {
        nextStep = transitionStep(state.step, 'download_interrupted')
      } else if (p.phase === 'failed' || p.phase === 'verification_failed') {
        nextStep = transitionStep(state.step, 'model_verification_failed')
      } else if (p.phase === 'completed') {
        nextStep = transitionStep(state.step, 'testing_model')
      }

      return {
        ...state,
        step: nextStep,
        selectedModelId: p.modelId || state.selectedModelId,
        activePull: p,
        errorMessage: p.error?.message ?? state.errorMessage
      }
    }

    case 'TEST_MODEL_BEGIN':
      return {
        ...state,
        selectedModelId: action.modelId,
        step: transitionStep(state.step, 'testing_model'),
        testResult: null,
        errorMessage: null
      }

    case 'TEST_MODEL_RESULT':
      return {
        ...state,
        testResult: action.result,
        step: action.result.success
          ? transitionStep(state.step, 'ready')
          : transitionStep(state.step, 'model_verification_failed'),
        errorMessage: action.result.success
          ? null
          : (action.result.error?.message ?? 'Local model test verification failed.')
      }

    case 'SET_STEP':
      return {
        ...state,
        step: transitionStep(state.step, action.step),
        errorMessage: null
      }

    case 'COMPLETE_SETUP':
      return {
        ...state,
        step: 'completed',
        errorMessage: null
      }

    case 'SET_ERROR':
      return {
        ...state,
        step: transitionStep(state.step, 'error'),
        errorMessage: action.message
      }
  }
}
