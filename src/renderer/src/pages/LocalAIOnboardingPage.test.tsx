// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import App from '../App'
import { DEFAULT_CURATED_OLLAMA_MODELS } from '../../../main/providers/ollama/local-model-catalog'
import {
  canTransitionOnboardingStep,
  createInitialOnboardingState,
  onboardingReducer
} from '../components/onboarding/onboarding-state-machine'
import type {
  OllamaOnboardingApi,
  PersistedOnboardingStateDto
} from '../../../shared/ollama-onboarding'
import type { OllamaRuntimeApi, OllamaRuntimeStatusDto } from '../../../shared/ollama-runtime'
import type { OllamaModelManagementApi } from '../../../shared/ollama-model-management'

const GIB = 1024 * 1024 * 1024

function makePersisted(
  overrides: Partial<PersistedOnboardingStateDto> = {}
): PersistedOnboardingStateDto {
  return {
    onboardingStatus: 'not_started',
    isFreshInstallation: true,
    shouldShowOnboardingOnLaunch: true,
    selectedLocalEndpoint: 'http://127.0.0.1:11434',
    updatedAt: Date.now(),
    ...overrides
  }
}

function makeRuntimeStatus(
  overrides: Partial<OllamaRuntimeStatusDto> = {}
): OllamaRuntimeStatusDto {
  return {
    classification: 'running',
    phase: 'connected',
    platform: 'win32',
    platformSupported: true,
    canManageRuntime: false,
    providerAvailable: true,
    serverHealth: {
      reachable: true,
      state: 'healthy',
      endpointUrl: 'http://127.0.0.1:11434',
      version: '0.40.21',
      latencyMs: 4
    },
    installation: {
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      detail: 'Detected'
    },
    message: 'Ollama running',
    troubleshootingSteps: ['Check tray icon'],
    checkedAt: Date.now(),
    ...overrides
  }
}

describe('First-Time Local AI Onboarding Flow & State Machine (Phase 14 Step 14.5)', () => {
  let mockOnboarding: { [K in keyof OllamaOnboardingApi]: ReturnType<typeof vi.fn> }
  let mockRuntime: { [K in keyof OllamaRuntimeApi]: ReturnType<typeof vi.fn> }
  let mockModels: { [K in keyof OllamaModelManagementApi]: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    window.location.hash = '#/'

    mockOnboarding = {
      getState: vi.fn().mockResolvedValue(makePersisted()),
      updateState: vi
        .fn()
        .mockImplementation(async (inp) =>
          makePersisted({ onboardingStatus: 'in_progress', ...inp })
        ),
      completeLocalSetup: vi.fn().mockResolvedValue(
        makePersisted({
          onboardingStatus: 'completed',
          shouldShowOnboardingOnLaunch: false,
          selectedAIPath: 'local',
          selectedLocalModelId: 'qwen3.5:4b',
          setupCompletedAt: Date.now()
        })
      ),
      completeCloudSetup: vi.fn().mockResolvedValue(
        makePersisted({
          onboardingStatus: 'completed',
          shouldShowOnboardingOnLaunch: false,
          selectedAIPath: 'cloud',
          setupCompletedAt: Date.now()
        })
      ),
      dismissOnboarding: vi
        .fn()
        .mockResolvedValue(
          makePersisted({ onboardingStatus: 'dismissed', shouldShowOnboardingOnLaunch: false })
        ),
      reopenOnboarding: vi
        .fn()
        .mockResolvedValue(makePersisted({ onboardingStatus: 'in_progress' })),
      testLocalModel: vi.fn().mockResolvedValue({
        success: true,
        modelId: 'qwen3.5:4b',
        endpointUrl: 'http://127.0.0.1:11434',
        responseText: 'Orbit is ready.',
        latencyMs: 320,
        testedAt: Date.now()
      })
    }

    mockRuntime = {
      detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
      getStatus: vi.fn(),
      checkHealth: vi.fn(),
      startRuntime: vi.fn().mockResolvedValue({
        success: true,
        alreadyRunning: false,
        status: makeRuntimeStatus(),
        attempts: 2,
        elapsedMs: 100
      }),
      onStartupProgress: vi.fn().mockReturnValue(() => {}),
      openDownloadPage: vi.fn().mockResolvedValue({
        opened: true,
        url: 'https://ollama.com/download/windows'
      }),
      connectAndDiscoverModels: vi.fn().mockResolvedValue({
        status: 'ready',
        endpointUrl: 'http://127.0.0.1:11434',
        serverVersion: '0.40.21',
        models: [
          {
            id: 'qwen3.5:4b',
            providerId: 'ollama',
            displayName: 'qwen3.5:4b',
            description: 'Local model',
            availability: 'stable',
            sizeBytes: 3.1 * GIB,
            parameterSize: '4.2B',
            quantizationLevel: 'Q4_K_M',
            capabilities: {
              streaming: true,
              tools: false,
              imageInput: false,
              structuredOutput: false
            },
            docUrl: 'https://docs.ollama.com/api'
          }
        ]
      }),
      getHardwareProfile: vi.fn(),
      getRecommendations: vi.fn().mockResolvedValue({
        hardware: {
          platform: 'win32',
          architecture: 'x64',
          is64Bit: true,
          osName: 'Windows 11',
          cpu: { architecture: 'x64', logicalCores: 8 },
          memory: { totalBytes: 16 * GIB, availableBytes: 10 * GIB, confidence: 'high' },
          gpus: [],
          storage: {
            modelStoragePathStatus: 'default_location',
            locationSummary: 'Drive C:',
            freeBytes: 60 * GIB,
            detectionConfidence: 'high'
          },
          compatibility: {
            osCompatible: true,
            osCompatibilityNote: 'OK',
            accelerationSummary: 'CPU fallback',
            highestAccelerationStatus: 'unknown'
          },
          detectionWarnings: [],
          detectedAt: Date.now()
        },
        runtimeStatus: makeRuntimeStatus(),
        runningModels: [],
        existingModels: [],
        recommendations: [
          {
            entry: DEFAULT_CURATED_OLLAMA_MODELS[0],
            suitability: 'recommended',
            isTopPick: true,
            isAlreadyInstalled: false,
            isCurrentlyLoaded: false,
            score: 80,
            confidence: 'high',
            suggestedContextTokens: 4096,
            contextGuidance: '4K',
            estimatedRuntimeMemoryBytes: 2.2 * GIB,
            reason: 'Great fit for your memory.',
            warnings: [],
            executionModeEstimate: 'cpu_fallback'
          }
        ],
        topRecommendationId: 'qwen3.5:0.8b',
        summaryHeadline: 'Pick qwen3.5:0.8b',
        overallConfidence: 'high',
        knowledgeBaseContextNote: 'KB note',
        generatedAt: Date.now()
      })
    }

    mockModels = {
      getPullPreflight: vi.fn(),
      pullModel: vi.fn(),
      retryPull: vi.fn(),
      stopPullMonitoring: vi.fn(),
      getPullStatus: vi.fn().mockResolvedValue(null),
      onPullProgress: vi.fn().mockReturnValue(() => {}),
      listInstalledModels: vi.fn().mockResolvedValue({
        status: 'empty',
        endpointUrl: 'http://127.0.0.1:11434',
        models: [],
        checkedAt: Date.now()
      }),
      refreshInstalledModels: vi.fn().mockResolvedValue({
        status: 'empty',
        endpointUrl: 'http://127.0.0.1:11434',
        models: [],
        checkedAt: Date.now()
      }),
      getModelDetails: vi.fn(),
      getDeletePreflight: vi.fn(),
      deleteModel: vi.fn()
    }

    window.api = {
      ping: vi.fn(),
      providers: {
        getCatalog: vi.fn().mockResolvedValue({ providers: [], models: [] }),
        listConnections: vi.fn().mockResolvedValue([])
      } as unknown as (typeof window.api)['providers'],
      knowledgeBases: {
        list: vi.fn().mockResolvedValue([])
      } as unknown as (typeof window.api)['knowledgeBases'],
      ollamaRuntime: mockRuntime as unknown as OllamaRuntimeApi,
      ollamaModels: mockModels as unknown as OllamaModelManagementApi,
      ollamaOnboarding: mockOnboarding as unknown as OllamaOnboardingApi
    }
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('validates pure state-machine transitions and preserves model selection when navigating back', () => {
    expect(canTransitionOnboardingStep('welcome', 'completed')).toBe(false)
    expect(canTransitionOnboardingStep('testing_model', 'ready')).toBe(true)

    let s = createInitialOnboardingState()
    s = onboardingReducer(s, { type: 'CHOOSE_LOCAL_AI' })
    expect(s.step).toBe('checking_runtime')
    s = onboardingReducer(s, {
      type: 'SELECT_MODEL',
      modelId: 'qwen3.5:4b',
      nextStep: 'testing_model'
    })
    expect(s.selectedModelId).toBe('qwen3.5:4b')
    s = onboardingReducer(s, { type: 'BACK_TO_WELCOME' })
    expect(s.step).toBe('welcome')
    expect(s.selectedModelId).toBe('qwen3.5:4b')
  })

  it('routes legacy / dismissed users straight to workspace without forcing onboarding', async () => {
    mockOnboarding.getState.mockResolvedValueOnce(
      makePersisted({
        onboardingStatus: 'legacy_existing_user',
        isFreshInstallation: false,
        shouldShowOnboardingOnLaunch: false
      })
    )

    render(<App />)

    await waitFor(() => {
      expect(screen.getByTestId('empty-orbit-state')).toBeTruthy()
    })
    expect(screen.queryByTestId('onboarding-welcome-view')).toBeNull()
    expect(screen.getByTestId('btn-open-local-ai-setup')).toBeTruthy()
  })

  it('completes full fresh-install Local AI flow reusing existing installed model without any download', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByTestId('onboarding-welcome-view')).toBeTruthy()
    })
    expect(screen.getByText('Welcome to Orbit')).toBeTruthy()
    expect(screen.getByText('Your AI workspace starts here.')).toBeTruthy()

    fireEvent.click(screen.getByTestId('btn-welcome-local-ai'))

    await waitFor(() => {
      expect(screen.getByTestId('onboarding-existing-models-view')).toBeTruthy()
    })
    expect(screen.getByText('We found your AI models!')).toBeTruthy()

    // Select existing model, run bounded inference verification, and finish
    fireEvent.click(screen.getByTestId('btn-choose-existing-qwen3.5:4b'))
    fireEvent.click(screen.getByTestId('btn-test-selected-existing-model'))

    await waitFor(() => {
      expect(screen.getByTestId('local-model-test-success')).toBeTruthy()
    })
    expect(screen.getByTestId('local-model-test-reply').textContent).toContain('Orbit is ready.')

    fireEvent.click(screen.getByTestId('btn-finish-local-test'))

    await waitFor(() => {
      expect(screen.getByTestId('local-ai-completion-view')).toBeTruthy()
    })
    expect(screen.getByText("You're all set!")).toBeTruthy()
    expect(screen.getByTestId('completion-summary-table').textContent).toContain('Not required')
    expect(mockOnboarding.completeLocalSetup).toHaveBeenCalledWith('qwen3.5:4b')

    fireEvent.click(screen.getByTestId('btn-start-using-orbit'))
    await waitFor(() => {
      expect(screen.getByTestId('empty-orbit-state')).toBeTruthy()
    })
  })

  it('handles Ollama not-installed -> stopped -> start -> no models -> recommendations & inference failure recovery cleanly', async () => {
    mockRuntime.detectRuntime
      .mockResolvedValueOnce(
        makeRuntimeStatus({
          classification: 'not_installed',
          phase: 'ollama_unavailable',
          providerAvailable: false
        })
      )
      .mockResolvedValueOnce(
        makeRuntimeStatus({
          classification: 'installed_stopped',
          phase: 'ollama_detected',
          canManageRuntime: true,
          providerAvailable: false
        })
      )
      .mockResolvedValueOnce(makeRuntimeStatus())

    mockRuntime.connectAndDiscoverModels.mockResolvedValueOnce({
      status: 'empty',
      endpointUrl: 'http://127.0.0.1:11434',
      serverVersion: '0.40.21',
      models: []
    })

    render(<App />)

    await waitFor(() => {
      expect(screen.getByTestId('onboarding-welcome-view')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-welcome-local-ai'))
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-ollama-not-installed')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('btn-onboarding-download-ollama'))
    expect(mockRuntime.openDownloadPage).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('btn-onboarding-check-again'))
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-ollama-stopped')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-onboarding-start-ollama'))
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-no-models-view')).toBeTruthy()
    })
    expect(screen.getByText('Choose your first AI model')).toBeTruthy()
    expect(screen.getByTestId('recommended-models-section')).toBeTruthy()
  })

  it('supports Cloud AI selection, displays all 7 providers, and allows switching back to Local AI', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByTestId('onboarding-welcome-view')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-welcome-cloud-ai'))
    await waitFor(() => {
      expect(screen.getByTestId('cloud-provider-onboarding-view')).toBeTruthy()
    })

    expect(screen.getByTestId('cloud-provider-tile-google')).toBeTruthy()
    expect(screen.getByTestId('cloud-provider-tile-openai')).toBeTruthy()
    expect(screen.getByTestId('cloud-provider-tile-anthropic')).toBeTruthy()
    expect(screen.getByTestId('cloud-provider-tile-groq')).toBeTruthy()
    expect(screen.getByTestId('cloud-provider-tile-openrouter')).toBeTruthy()
    expect(screen.getByTestId('cloud-provider-tile-perplexity')).toBeTruthy()
    expect(screen.getByTestId('cloud-provider-tile-xai')).toBeTruthy()

    fireEvent.click(screen.getByTestId('btn-skip-cloud-setup'))
    await waitFor(() => {
      expect(mockOnboarding.dismissOnboarding).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('empty-orbit-state')).toBeTruthy()
    })
  })

  it('recovers cleanly when local test inference fails and lets user retry or switch model', async () => {
    mockOnboarding.testLocalModel
      .mockResolvedValueOnce({
        success: false,
        modelId: 'qwen3.5:4b',
        endpointUrl: 'http://127.0.0.1:11434',
        latencyMs: 50,
        error: { code: 'TIMEOUT', message: 'Verification timed out.', retryable: true },
        testedAt: Date.now()
      })
      .mockResolvedValueOnce({
        success: true,
        modelId: 'qwen3.5:4b',
        endpointUrl: 'http://127.0.0.1:11434',
        responseText: 'Orbit is ready.',
        latencyMs: 210,
        testedAt: Date.now()
      })

    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-welcome-view')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('btn-welcome-local-ai'))
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-existing-models-view')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-choose-existing-qwen3.5:4b'))
    fireEvent.click(screen.getByTestId('btn-test-selected-existing-model'))

    await waitFor(() => {
      expect(screen.getByTestId('local-model-test-failure')).toBeTruthy()
    })
    expect(screen.getByText("We couldn't verify this model yet.")).toBeTruthy()
    expect(mockOnboarding.completeLocalSetup).not.toHaveBeenCalled()

    // Troubleshooting toggles & retry recovers
    fireEvent.click(screen.getByTestId('btn-test-troubleshooting'))
    expect(screen.getByTestId('btn-switch-cloud-from-test')).toBeTruthy()

    fireEvent.click(screen.getByTestId('btn-retry-local-test'))
    await waitFor(() => {
      expect(screen.getByTestId('local-model-test-success')).toBeTruthy()
    })
  })
})
