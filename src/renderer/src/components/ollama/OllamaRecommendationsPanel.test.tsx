// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { OllamaRecommendationsPanel } from './OllamaRecommendationsPanel'
import { OllamaSetupGuide } from './OllamaSetupGuide'
import { DEFAULT_CURATED_OLLAMA_MODELS } from '../../../../main/providers/ollama/local-model-catalog'
import type { LocalModelRecommendationsResultDto } from '../../../../shared/ollama-recommendations'
import type { OllamaRuntimeApi, OllamaRuntimeStatusDto } from '../../../../shared/ollama-runtime'

const GIB = 1024 * 1024 * 1024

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
      latencyMs: 5
    },
    installation: {
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      detail: 'Detected'
    },
    message: 'Ollama server is running (v0.40.21).',
    troubleshootingSteps: [],
    checkedAt: Date.now(),
    ...overrides
  }
}

function makeRecommendationsData(
  overrides: Partial<LocalModelRecommendationsResultDto> = {}
): LocalModelRecommendationsResultDto {
  return {
    hardware: {
      platform: 'win32',
      architecture: 'x64',
      is64Bit: true,
      osName: 'Windows 11',
      osVersion: 'Windows 11 Home',
      cpu: {
        model: 'AMD Ryzen 5 5625U with Radeon Graphics',
        manufacturer: 'AMD',
        logicalCores: 12,
        architecture: 'x64'
      },
      memory: {
        totalBytes: 16 * GIB,
        availableBytes: 9.2 * GIB,
        confidence: 'high'
      },
      gpus: [
        {
          name: 'AMD Radeon (TM) Graphics',
          vendor: 'amd',
          deviceType: 'integrated',
          dedicatedMemoryBytes: 0.5 * GIB,
          driverVersion: '31.0.21924.12002',
          accelerationStatus: 'supported_by_ollama_docs',
          detectionConfidence: 'high'
        }
      ],
      storage: {
        modelStoragePathStatus: 'default_location',
        locationSummary: 'Default Ollama model storage (Drive C:)',
        freeBytes: 75 * GIB,
        detectionConfidence: 'high'
      },
      compatibility: {
        osCompatible: true,
        osCompatibilityNote: '64-bit Windows detected',
        accelerationSummary: 'Integrated graphics sharing system RAM.',
        highestAccelerationStatus: 'supported_by_ollama_docs'
      },
      detectionWarnings: [],
      detectedAt: Date.now()
    },
    runtimeStatus: makeRuntimeStatus(),
    runningModels: [],
    existingModels: [
      {
        model: {
          id: 'qwen3.5:4b',
          providerId: 'ollama',
          displayName: 'qwen3.5:4b',
          description: 'Local Ollama model',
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
          providerCapabilities: {
            streaming: true,
            tools: true,
            imageInput: true,
            structuredOutput: false,
            reasoning: true
          },
          docUrl: 'https://docs.ollama.com/api'
        },
        isCurrentlyLoaded: false,
        verifiedUsable: null,
        verificationNote: 'Installed on disk. Ready to use without downloading again.',
        suitability: 'recommended',
        reason: 'Fits your available RAM cleanly.',
        warnings: [],
        recommendedContextTokens: 8192,
        contextGuidance: 'Recommended context: 8K tokens.'
      }
    ],
    recommendations: [
      {
        entry: DEFAULT_CURATED_OLLAMA_MODELS[0], // lightweight qwen3.5:0.8b
        suitability: 'recommended',
        isTopPick: false,
        isAlreadyInstalled: false,
        isCurrentlyLoaded: false,
        score: 78,
        confidence: 'high',
        suggestedContextTokens: 8192,
        contextGuidance: 'Recommended context: 8K tokens.',
        estimatedRuntimeMemoryBytes: 2.2 * GIB,
        reason: 'Fits comfortably with fast responses.',
        warnings: [],
        executionModeEstimate: 'cpu_fallback'
      },
      {
        entry: DEFAULT_CURATED_OLLAMA_MODELS[5], // balanced qwen3.5:4b
        suitability: 'recommended',
        isTopPick: true,
        isAlreadyInstalled: true,
        isCurrentlyLoaded: false,
        score: 90,
        confidence: 'high',
        suggestedContextTokens: 8192,
        contextGuidance: 'Recommended context: 8K tokens.',
        estimatedRuntimeMemoryBytes: 5.5 * GIB,
        reason: 'Already installed on your computer.',
        warnings: [],
        executionModeEstimate: 'cpu_fallback'
      },
      {
        entry: DEFAULT_CURATED_OLLAMA_MODELS[8], // advanced qwen3.5:9b
        suitability: 'suitable_slower',
        isTopPick: false,
        isAlreadyInstalled: false,
        isCurrentlyLoaded: false,
        score: 48,
        confidence: 'high',
        suggestedContextTokens: 8192,
        contextGuidance: 'Recommended context: 8K tokens.',
        estimatedRuntimeMemoryBytes: 9.5 * GIB,
        reason: 'May be slower on system RAM and CPU.',
        warnings: ['Runs mainly on system RAM.'],
        executionModeEstimate: 'cpu_fallback'
      }
    ],
    topRecommendationId: 'qwen3.5:4b',
    summaryHeadline:
      'You already have 1 local AI model ready on your computer — no download required.',
    overallConfidence: 'high',
    knowledgeBaseContextNote: 'Knowledge Base queries increase memory usage.',
    generatedAt: Date.now(),
    ...overrides
  }
}

describe('OllamaRecommendationsPanel & OllamaSetupGuide integration (Phase 14 Step 14.3)', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('1. displays hardware summary, collapsible technical details, existing models first, and categorized recommendations', () => {
    const onRefresh = vi.fn()
    const onSelect = vi.fn()
    const data = makeRecommendationsData()

    render(
      <OllamaRecommendationsPanel
        data={data}
        selectedModelId="qwen3.5:4b"
        onRefreshHardware={onRefresh}
        onSelectModel={onSelect}
      />
    )

    expect(screen.getByTestId('hardware-summary-section')).toBeTruthy()
    expect(screen.getByTestId('hardware-ram-value').textContent).toContain('16 GB total')
    expect(screen.getByTestId('hardware-cpu-value').textContent).toContain('AMD Ryzen 5 5625U')
    expect(screen.getByTestId('hardware-gpu-value').textContent).toContain('AMD Radeon')

    // Technical details collapsed by default, toggles cleanly
    expect(screen.queryByTestId('hardware-technical-details')).toBeNull()
    fireEvent.click(screen.getByTestId('btn-toggle-hardware-details'))
    expect(screen.getByTestId('hardware-technical-details').textContent).toContain('Windows 11')

    // Existing model shown prominently
    expect(screen.getByTestId('existing-models-section').textContent).toContain(
      "You don't need to download these models again."
    )
    expect(screen.getByTestId('existing-model-card-qwen3.5:4b')).toBeTruthy()

    // Categorized recommendations & Best match highlight
    expect(screen.getByTestId('recommendation-category-lightweight')).toBeTruthy()
    expect(screen.getByTestId('recommendation-category-balanced')).toBeTruthy()
    expect(screen.getByTestId('recommendation-category-advanced')).toBeTruthy()
    expect(screen.getByTestId('top-pick-badge-qwen3.5:4b')).toBeTruthy()

    // Does NOT render any model download button in Step 14.3
    expect(screen.queryByRole('button', { name: /download model/i })).toBeNull()

    // Keyboard-accessible selection & refresh triggers
    const selectBtn = screen.getByTestId('select-recommended-model-qwen3.5:0.8b')
    expect(selectBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(selectBtn)
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: 'qwen3.5:0.8b', requiresDownload: true })
    )

    fireEvent.click(screen.getByTestId('btn-refresh-hardware'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('2. handles unknown hardware values, detection errors, and empty catalog gracefully', () => {
    const unknownData = makeRecommendationsData({
      existingModels: [],
      recommendations: [],
      hardware: {
        platform: 'win32',
        architecture: 'x64',
        is64Bit: true,
        osName: 'Windows',
        cpu: { architecture: 'x64' },
        memory: { confidence: 'unknown' },
        gpus: [],
        storage: {
          modelStoragePathStatus: 'unknown',
          locationSummary: 'Model storage location unknown',
          detectionConfidence: 'unknown'
        },
        compatibility: {
          osCompatible: true,
          osCompatibilityNote: 'Windows',
          accelerationSummary: 'Unknown',
          highestAccelerationStatus: 'unknown'
        },
        detectionWarnings: ['Total system RAM could not be determined.'],
        detectedAt: Date.now()
      }
    })

    render(<OllamaRecommendationsPanel data={unknownData} />)
    expect(screen.getByTestId('hardware-ram-value').textContent).toBe('Unavailable')
    expect(screen.getByTestId('hardware-gpu-value').textContent).toContain('CPU fallback')
    expect(screen.getByTestId('hardware-warnings-list').textContent).toContain(
      'could not be determined'
    )
    expect(screen.getByTestId('recommendations-catalog-empty')).toBeTruthy()

    cleanup()
    const retryFn = vi.fn()
    render(
      <OllamaRecommendationsPanel
        data={null}
        errorMessage="Hardware inspection failed."
        onRefreshHardware={retryFn}
      />
    )
    expect(screen.getByTestId('ollama-recommendations-error').textContent).toContain(
      'Hardware inspection failed.'
    )
    fireEvent.click(screen.getByTestId('btn-retry-hardware-recommendations'))
    expect(retryFn).toHaveBeenCalledTimes(1)
  })

  it('3. integrates cleanly into OllamaSetupGuide with toggle and refresh', async () => {
    const recData = makeRecommendationsData()
    const getRecommendations = vi.fn().mockResolvedValue(recData)
    const onSelectModel = vi.fn()

    const mockApi: Partial<OllamaRuntimeApi> = {
      detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
      getStatus: vi.fn(),
      checkHealth: vi.fn(),
      startRuntime: vi.fn(),
      onStartupProgress: vi.fn().mockReturnValue(() => {}),
      openDownloadPage: vi.fn(),
      connectAndDiscoverModels: vi.fn(),
      getRecommendations
    }

    window.api = {
      ping: vi.fn(),
      providers: {} as unknown as (typeof window.api)['providers'],
      knowledgeBases: {} as unknown as (typeof window.api)['knowledgeBases'],
      ollamaRuntime: mockApi as OllamaRuntimeApi
    }

    render(<OllamaSetupGuide onSelectModel={onSelectModel} />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-connected-state')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-toggle-ollama-recommendations'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-recommendations-panel')).toBeTruthy()
    })

    expect(getRecommendations).toHaveBeenCalledWith({ forceRefreshHardware: false })

    fireEvent.click(screen.getByTestId('select-existing-model-qwen3.5:4b'))
    expect(onSelectModel).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'existing',
        modelId: 'qwen3.5:4b',
        requiresDownload: false
      })
    )
  })
})
