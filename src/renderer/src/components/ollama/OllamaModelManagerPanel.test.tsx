// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { OllamaModelManagerPanel } from './OllamaModelManagerPanel'
import { OllamaRecommendationsPanel } from './OllamaRecommendationsPanel'
import { DEFAULT_CURATED_OLLAMA_MODELS } from '../../../../main/providers/ollama/local-model-catalog'
import type {
  OllamaDeletePreflightDto,
  OllamaInstalledModelsListResultDto,
  OllamaModelManagementApi,
  OllamaPullPreflightDto,
  OllamaPullProgressDto
} from '../../../../shared/ollama-model-management'
import type { LocalModelRecommendationsResultDto } from '../../../../shared/ollama-recommendations'

const GIB = 1024 * 1024 * 1024

describe('OllamaModelManagerPanel & Recommendations Download UI (Phase 14 Step 14.4)', () => {
  let mockModelsApi: { [K in keyof OllamaModelManagementApi]: ReturnType<typeof vi.fn> }
  let progressListener: ((p: OllamaPullProgressDto) => void) | null = null

  beforeEach(() => {
    progressListener = null
    const listReady: OllamaInstalledModelsListResultDto = {
      status: 'ready',
      endpointUrl: 'http://127.0.0.1:11434',
      serverVersion: '0.40.21',
      models: [
        {
          model: {
            id: 'qwen3.5:4b',
            providerId: 'ollama',
            displayName: 'qwen3.5:4b',
            description: 'Local Ollama model',
            availability: 'stable',
            sizeBytes: 3.1 * GIB,
            family: 'qwen35',
            parameterSize: '4.2B',
            quantizationLevel: 'Q4_K_M',
            contextWindow: { inputTokens: 262144, outputTokens: 4096 },
            metadataSource: 'local_server',
            capabilities: {
              streaming: true,
              tools: false,
              imageInput: false,
              structuredOutput: false
            },
            docUrl: 'https://docs.ollama.com/api'
          },
          friendlyName: 'Qwen 3.5 (4B)',
          isCatalogModel: true,
          isCurrentlyLoaded: true,
          verifiedMetadata: true,
          referencingBots: [
            { botId: 'bot-1', botName: 'Doc Assistant', knowledgeBaseId: 'kb-1', status: 'active' }
          ]
        }
      ],
      checkedAt: Date.now()
    }

    mockModelsApi = {
      getPullPreflight: vi.fn().mockResolvedValue({
        modelId: 'qwen3.5:0.8b',
        catalogEntry: DEFAULT_CURATED_OLLAMA_MODELS[0],
        alreadyInstalled: false,
        serverConnected: true,
        serverVersion: '0.40.21',
        estimatedDownloadBytes: 1.0 * GIB,
        availableStorageBytes: 50 * GIB,
        storageLocationSummary: 'Drive C:',
        storageSufficient: true,
        storageConfidence: 'high',
        requiresExplicitApproval: true,
        internetRequiredReminder: 'Requires an active internet connection.',
        warnings: [],
        blockers: []
      } satisfies OllamaPullPreflightDto),
      pullModel: vi.fn().mockResolvedValue({
        started: true,
        coalesced: false,
        alreadyInstalled: false,
        progress: {
          operationId: 'op-pull-1',
          modelId: 'qwen3.5:0.8b',
          status: 'Preparing download...',
          phase: 'preparing',
          sequence: 0,
          isIndeterminate: true,
          completedLayers: 0,
          knownLayers: 0,
          startedAt: Date.now(),
          updatedAt: Date.now()
        }
      }),
      retryPull: vi.fn().mockResolvedValue({
        started: true,
        coalesced: false,
        alreadyInstalled: false,
        progress: {
          operationId: 'op-pull-2',
          modelId: 'qwen3.5:0.8b',
          status: 'Preparing download...',
          phase: 'preparing',
          sequence: 0,
          isIndeterminate: true,
          completedLayers: 0,
          knownLayers: 0,
          startedAt: Date.now(),
          updatedAt: Date.now()
        }
      }),
      stopPullMonitoring: vi.fn().mockResolvedValue({
        stopped: true,
        operationId: 'op-pull-1',
        serverMayContinueInBackground: true,
        message: 'Stopped monitoring.',
        progress: {
          operationId: 'op-pull-1',
          modelId: 'qwen3.5:0.8b',
          status: 'Stopped monitoring in Orbit. Ollama may continue downloading in the background.',
          phase: 'interrupted',
          sequence: 3,
          isIndeterminate: false,
          downloadedBytes: 300_000_000,
          totalBytes: 1_000_000_000,
          progressPercent: 30,
          completedLayers: 0,
          knownLayers: 1,
          startedAt: Date.now(),
          updatedAt: Date.now(),
          monitoringStopped: true,
          resumableHint: 'Click Retry to resume.'
        }
      }),
      getPullStatus: vi.fn().mockResolvedValue(null),
      onPullProgress: vi.fn().mockImplementation((cb: (p: OllamaPullProgressDto) => void) => {
        progressListener = cb
        return () => {
          progressListener = null
        }
      }),
      listInstalledModels: vi.fn().mockResolvedValue(listReady),
      refreshInstalledModels: vi.fn().mockResolvedValue(listReady),
      getModelDetails: vi.fn().mockResolvedValue({
        found: true,
        parameters: 'temperature 0.7'
      }),
      getDeletePreflight: vi.fn().mockResolvedValue({
        modelId: 'qwen3.5:4b',
        installed: true,
        isCurrentlyLoaded: true,
        referencingBots: [
          { botId: 'bot-1', botName: 'Doc Assistant', knowledgeBaseId: 'kb-1', status: 'active' }
        ],
        activeExecutionDetected: true,
        warnings: ['1 Bot currently uses this model.', 'Will need re-downloading.']
      } satisfies OllamaDeletePreflightDto),
      deleteModel: vi.fn().mockResolvedValue({
        deleted: true,
        modelId: 'qwen3.5:4b',
        verifiedRemoved: true,
        remainingModels: [],
        affectedBots: [
          { botId: 'bot-1', botName: 'Doc Assistant', knowledgeBaseId: 'kb-1', status: 'active' }
        ],
        message: "Deleted 'qwen3.5:4b'."
      })
    }

    window.api = {
      ping: vi.fn(),
      providers: {} as unknown as (typeof window.api)['providers'],
      knowledgeBases: {} as unknown as (typeof window.api)['knowledgeBases'],
      ollamaModels: mockModelsApi as unknown as OllamaModelManagementApi
    }
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('1. renders live installed models, details, refresh, and safe Bot-aware delete confirmation', async () => {
    render(<OllamaModelManagerPanel />)

    await waitFor(() => {
      expect(screen.getByTestId('installed-model-row-qwen3.5:4b')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-details-installed-qwen3.5:4b'))
    await waitFor(() => {
      expect(screen.getByTestId('installed-model-details-qwen3.5:4b').textContent).toContain(
        'Doc Assistant'
      )
    })

    // Refresh calls refreshInstalledModels
    fireEvent.click(screen.getByTestId('btn-refresh-installed-models'))
    await waitFor(() => {
      expect(mockModelsApi.refreshInstalledModels).toHaveBeenCalledTimes(1)
    })

    // Delete flow requires explicit confirmation & warns about Bot assignment
    fireEvent.click(screen.getByTestId('btn-delete-installed-qwen3.5:4b'))
    await waitFor(() => {
      expect(screen.getByTestId('delete-confirmation-dialog')).toBeTruthy()
    })
    expect(screen.getByTestId('delete-affected-bots-warning').textContent).toContain(
      'Doc Assistant'
    )

    fireEvent.click(screen.getByTestId('btn-confirm-delete-model'))
    await waitFor(() => {
      expect(mockModelsApi.deleteModel).toHaveBeenCalledWith('qwen3.5:4b', true)
      expect(screen.getByTestId('model-delete-result-banner')).toBeTruthy()
    })
  })

  it('2. handles download preflight confirmation, live progress, indeterminate progress, stop-monitoring, retry, and ready verification', async () => {
    const onClear = vi.fn()
    render(
      <OllamaModelManagerPanel
        requestedDownloadModelId="qwen3.5:0.8b"
        onClearRequestedDownload={onClear}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('pull-confirmation-dialog')).toBeTruthy()
    })
    expect(screen.getByTestId('pull-confirmation-dialog').textContent).toContain(
      'active internet connection'
    )

    // User approves download
    fireEvent.click(screen.getByTestId('btn-confirm-pull-download'))
    await waitFor(() => {
      expect(mockModelsApi.pullModel).toHaveBeenCalledWith('qwen3.5:0.8b', true)
      expect(screen.getByTestId('pull-progress-card')).toBeTruthy()
    })

    // Indeterminate initial state (never hardcoded %)
    expect(screen.getByTestId('pull-progress-percent').textContent).toBe('Calculating size...')

    // Stream live progress event
    progressListener?.({
      operationId: 'op-pull-1',
      modelId: 'qwen3.5:0.8b',
      status: 'Downloading model files...',
      phase: 'downloading',
      sequence: 2,
      downloadedBytes: 500_000_000,
      totalBytes: 1_000_000_000,
      progressPercent: 50,
      isIndeterminate: false,
      completedLayers: 0,
      knownLayers: 1,
      startedAt: Date.now(),
      updatedAt: Date.now()
    })

    await waitFor(() => {
      expect(screen.getByTestId('pull-progress-percent').textContent).toBe('50%')
    })

    // Stop monitoring & Retry
    fireEvent.click(screen.getByTestId('btn-stop-monitoring-pull'))
    await waitFor(() => {
      expect(mockModelsApi.stopPullMonitoring).toHaveBeenCalledWith('op-pull-1')
      expect(screen.getByTestId('btn-retry-pull')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-retry-pull'))
    await waitFor(() => {
      expect(mockModelsApi.retryPull).toHaveBeenCalledWith('qwen3.5:0.8b', true)
    })

    // Completion after verification
    progressListener?.({
      operationId: 'op-pull-2',
      modelId: 'qwen3.5:0.8b',
      status: 'Installed and verified.',
      phase: 'completed',
      sequence: 5,
      downloadedBytes: 1_000_000_000,
      totalBytes: 1_000_000_000,
      progressPercent: 100,
      isIndeterminate: false,
      completedLayers: 1,
      knownLayers: 1,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      verifiedModel: {
        id: 'qwen3.5:0.8b',
        providerId: 'ollama',
        displayName: 'qwen3.5:0.8b',
        description: 'Ready',
        availability: 'stable',
        capabilities: {
          streaming: true,
          tools: false,
          imageInput: false,
          structuredOutput: false
        },
        docUrl: 'https://docs.ollama.com/api'
      }
    })

    await waitFor(() => {
      expect(screen.getByTestId('pull-completed-state')).toBeTruthy()
    })
  })

  it('3. handles empty list, discovery failure retry, and recommendation Download button visibility', async () => {
    mockModelsApi.listInstalledModels.mockResolvedValueOnce({
      status: 'empty',
      endpointUrl: 'http://127.0.0.1:11434',
      models: [],
      checkedAt: Date.now()
    })
    render(<OllamaModelManagerPanel />)

    await waitFor(() => {
      expect(screen.getByTestId('installed-models-empty')).toBeTruthy()
    })

    cleanup()
    mockModelsApi.listInstalledModels.mockResolvedValueOnce({
      status: 'server_unavailable',
      endpointUrl: 'http://127.0.0.1:11434',
      models: [],
      errorMessage: 'Server offline',
      checkedAt: Date.now()
    })
    render(<OllamaModelManagerPanel />)
    await waitFor(() => {
      expect(screen.getByTestId('installed-models-error').textContent).toContain('Server offline')
    })

    cleanup()
    const onRequestDownload = vi.fn()
    const recData: LocalModelRecommendationsResultDto = {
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
          freeBytes: 50 * GIB,
          detectionConfidence: 'high'
        },
        compatibility: {
          osCompatible: true,
          osCompatibilityNote: 'OK',
          accelerationSummary: 'CPU',
          highestAccelerationStatus: 'unknown'
        },
        detectionWarnings: [],
        detectedAt: Date.now()
      },
      runtimeStatus: {} as never,
      runningModels: [],
      existingModels: [],
      recommendations: [
        {
          entry: DEFAULT_CURATED_OLLAMA_MODELS[0], // qwen3.5:0.8b NOT installed
          suitability: 'recommended',
          isTopPick: true,
          isAlreadyInstalled: false,
          isCurrentlyLoaded: false,
          score: 80,
          confidence: 'high',
          suggestedContextTokens: 4096,
          contextGuidance: '4K',
          estimatedRuntimeMemoryBytes: 2 * GIB,
          reason: 'Fits',
          warnings: [],
          executionModeEstimate: 'cpu_fallback'
        },
        {
          entry: DEFAULT_CURATED_OLLAMA_MODELS[5], // qwen3.5:4b ALREADY installed
          suitability: 'recommended',
          isTopPick: false,
          isAlreadyInstalled: true,
          isCurrentlyLoaded: false,
          score: 75,
          confidence: 'high',
          suggestedContextTokens: 4096,
          contextGuidance: '4K',
          estimatedRuntimeMemoryBytes: 5 * GIB,
          reason: 'Installed',
          warnings: [],
          executionModeEstimate: 'cpu_fallback'
        }
      ],
      topRecommendationId: 'qwen3.5:0.8b',
      summaryHeadline: 'Pick one',
      overallConfidence: 'high',
      knowledgeBaseContextNote: 'KB note',
      generatedAt: Date.now()
    }

    render(<OllamaRecommendationsPanel data={recData} onRequestDownload={onRequestDownload} />)
    expect(screen.getByTestId('btn-download-catalog-model-qwen3.5:0.8b')).toBeTruthy()
    expect(screen.queryByTestId('btn-download-catalog-model-qwen3.5:4b')).toBeNull()
    fireEvent.click(screen.getByTestId('btn-download-catalog-model-qwen3.5:0.8b'))
    expect(onRequestDownload).toHaveBeenCalledWith(DEFAULT_CURATED_OLLAMA_MODELS[0])
  })
})
