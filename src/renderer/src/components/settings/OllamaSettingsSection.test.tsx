// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { OllamaSettingsSection } from './OllamaSettingsSection'
import { SettingsPage } from '../../pages/SettingsPage'
import type {
  OllamaDeletePreflightDto,
  OllamaInstalledModelEntryDto,
  OllamaInstalledModelsListResultDto,
  OllamaModelManagementApi,
  OllamaPullPreflightDto,
  OllamaPullProgressDto
} from '../../../../shared/ollama-model-management'
import type { LocalModelRecommendationsResultDto } from '../../../../shared/ollama-recommendations'
import type { OllamaRuntimeApi, OllamaRuntimeStatusDto } from '../../../../shared/ollama-runtime'

function makeRuntimeStatus(
  overrides: Partial<OllamaRuntimeStatusDto> = {}
): OllamaRuntimeStatusDto {
  return {
    classification: 'running',
    phase: 'connected',
    platform: 'win32',
    platformSupported: true,
    canManageRuntime: true,
    providerAvailable: true,
    serverHealth: {
      reachable: true,
      state: 'healthy',
      endpointUrl: 'http://127.0.0.1:11434',
      version: '0.40.21',
      latencyMs: 12
    },
    installation: {
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      executablePath: 'C:\\Users\\SecretName\\AppData\\Local\\Programs\\Ollama\\ollama.exe',
      detail: 'Detected Windows Ollama desktop app.'
    },
    message: 'Ollama is running (v0.40.21).',
    troubleshootingSteps: [],
    checkedAt: Date.now(),
    ...overrides
  }
}

function makeRecommendations(
  existingModels: LocalModelRecommendationsResultDto['existingModels'] = [],
  overrides: Partial<LocalModelRecommendationsResultDto> = {}
): LocalModelRecommendationsResultDto {
  return {
    generatedAt: Date.now(),
    runtimeStatus: makeRuntimeStatus(),
    hardware: {
      platform: 'win32',
      architecture: 'x64',
      is64Bit: true,
      osName: 'Windows 11',
      cpu: { model: 'Ryzen 7', logicalCores: 16, architecture: 'x64' },
      memory: {
        totalBytes: 16 * 1024 ** 3,
        availableBytes: 5 * 1024 ** 3,
        confidence: 'high'
      },
      gpus: [],
      storage: {
        modelStoragePathStatus: 'default_location',
        freeBytes: 8 * 1024 ** 3,
        detectionConfidence: 'high',
        locationSummary: 'Local drive (8 GB free)'
      },
      compatibility: {
        osCompatible: true,
        osCompatibilityNote: 'Supported Windows environment.',
        accelerationSummary: 'CPU fallback (no verified GPU acceleration).',
        highestAccelerationStatus: 'unsupported'
      },
      detectionWarnings: ['Dedicated VRAM could not be verified.'],
      detectedAt: Date.now()
    },
    overallConfidence: 'medium',
    runningModels: [],
    existingModels,
    recommendations: [
      {
        entry: {
          id: 'llama3.2:3b',
          displayName: 'Llama 3.2 (3B)',
          family: 'llama',
          category: 'lightweight',
          description: 'Compact local assistant model.',
          intendedUse: 'Everyday chat & summarization.',
          source: {
            provider: 'ollama_library',
            url: 'https://ollama.com/library/llama3.2',
            verifiedAt: '2026-10-01',
            license: 'Llama 3.2 Community'
          },
          official: {
            parameterSize: '3B',
            parameterBillions: 3,
            quantizationLevel: 'Q4_K_M',
            estimatedDownloadBytes: 2_000_000_000,
            maxContextTokens: 131072,
            capabilities: { text: true, vision: false, tools: true, reasoning: false },
            capabilityVerificationNote: 'Tool calling verified on small prompts.'
          },
          estimates: {
            recommendedUsableContextTokens: 8192,
            baseRuntimeRamBytes: 2_800_000_000,
            kvCachePer4kTokensBytes: 256_000_000,
            minimumSystemRamBytes: 4_000_000_000,
            recommendedSystemRamBytes: 8_000_000_000,
            minimumFreeStorageBytes: 3_000_000_000
          }
        },
        suitability: 'suitable_slower',
        isTopPick: true,
        score: 72,
        confidence: 'medium',
        suggestedContextTokens: 8192,
        estimatedRuntimeMemoryBytes: 3_400_000_000,
        executionModeEstimate: 'cpu_fallback',
        reason: 'Low memory may cause slower inference.',
        warnings: ['Only 5 GB memory currently free.', 'Low disk space: 8 GB free.'],
        contextGuidance: '8K context recommended.',
        isAlreadyInstalled: false,
        isCurrentlyLoaded: false
      }
    ],
    summaryHeadline: 'Your computer has 16 GB RAM with partial GPU information.',
    knowledgeBaseContextNote: 'KB retrieval uses additional prompt context.',
    ...overrides
  }
}

const CHAT_ENTRY: OllamaInstalledModelEntryDto = {
  model: {
    id: 'qwen3.5:4b',
    providerId: 'ollama',
    displayName: 'qwen3.5:4b',
    description: 'Qwen 3.5 4B local model',
    availability: 'stable',
    sizeBytes: 3_200_000_000,
    family: 'qwen35',
    parameterSize: '4.2B',
    quantizationLevel: 'Q4_K_M',
    contextWindow: { inputTokens: 262144, outputTokens: 4096 },
    capabilitiesList: ['completion', 'tools', 'vision', 'thinking'],
    providerCapabilities: {
      streaming: true,
      tools: true,
      imageInput: true,
      structuredOutput: false,
      reasoning: true
    },
    capabilities: { streaming: true, tools: true, imageInput: true, structuredOutput: false },
    docUrl: ''
  },
  friendlyName: 'Qwen 3.5 (4B)',
  isCatalogModel: true,
  isCurrentlyLoaded: true,
  loadedSizeVramBytes: 2_900_000_000,
  verifiedMetadata: true,
  referencingBots: [
    {
      botId: 'bot-1',
      botName: 'Doc Assistant',
      knowledgeBaseId: 'kb-1',
      knowledgeBaseName: 'Research KB',
      status: 'active'
    }
  ]
}

const EMBED_ENTRY: OllamaInstalledModelEntryDto = {
  model: {
    id: 'nomic-embed-text:latest',
    providerId: 'ollama',
    displayName: 'nomic-embed-text:latest',
    description: 'Embedding model',
    availability: 'stable',
    sizeBytes: 274_000_000,
    capabilitiesList: ['embedding'],
    capabilities: { streaming: false, tools: false, imageInput: false, structuredOutput: false },
    docUrl: ''
  },
  isCatalogModel: false,
  isCurrentlyLoaded: false,
  verifiedMetadata: true,
  referencingBots: []
}

describe('OllamaSettingsSection & Settings Navigation (Phase 14 Step 14.7)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('1. displays running overview, installed + embedding models, hardware recommendations, refresh, and never exposes a destructive Stop Ollama button', async () => {
    const getRecMock = vi.fn().mockResolvedValue(makeRecommendations([]))
    const listModelsMock = vi.fn().mockResolvedValue({
      status: 'ready',
      endpointUrl: 'http://127.0.0.1:11434',
      serverVersion: '0.40.21',
      models: [CHAT_ENTRY, EMBED_ENTRY],
      checkedAt: Date.now()
    } satisfies OllamaInstalledModelsListResultDto)

    const runtimeApi: OllamaRuntimeApi = {
      detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
      getStatus: vi.fn().mockResolvedValue(makeRuntimeStatus()),
      checkHealth: vi.fn().mockResolvedValue(makeRuntimeStatus().serverHealth),
      startRuntime: vi.fn(),
      onStartupProgress: vi.fn(() => vi.fn()),
      openDownloadPage: vi.fn(),
      connectAndDiscoverModels: vi.fn(),
      getHardwareProfile: vi.fn(),
      getRecommendations: getRecMock,
      getEndpoint: vi.fn().mockResolvedValue({
        endpointUrl: 'http://127.0.0.1:11434',
        defaultEndpointUrl: 'http://127.0.0.1:11434',
        isDefault: true
      }),
      updateEndpoint: vi.fn()
    }

    const modelsApi: Partial<OllamaModelManagementApi> = {
      listInstalledModels: listModelsMock,
      refreshInstalledModels: listModelsMock,
      getPullStatus: vi.fn().mockResolvedValue(null),
      onPullProgress: vi.fn(() => vi.fn()),
      getModelDetails: vi.fn().mockResolvedValue({ found: true, model: CHAT_ENTRY })
    }

    ;(window as unknown as { api: unknown }).api = {
      ollamaRuntime: runtimeApi,
      ollamaModels: modelsApi
    }

    render(<OllamaSettingsSection />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-overview-status-badge').textContent).toBe('Running')
    })

    // Counts reflect actual installed (2) and currently loaded (1), never uninstalled catalog count
    expect(screen.getByTestId('ollama-overview-installed-count').textContent).toBe('2')
    expect(screen.getByTestId('ollama-overview-running-count').textContent).toBe('1')
    expect(screen.getByTestId('ollama-runtime-version').textContent).toBe('0.40.21')

    // Raw filesystem path from installation.executablePath must never leak into diagnostics/UI
    expect(document.body.textContent).not.toContain('SecretName')
    expect(document.body.textContent).not.toContain('ollama.exe')

    // Process safety: never expose a Stop Ollama termination control
    expect(screen.queryByRole('button', { name: /Stop Ollama/i })).toBeNull()

    // Installed chat & embedding models identified properly
    const chatRow = screen.getByTestId('installed-model-row-qwen3.5:4b')
    expect(chatRow.textContent).toContain('Chat')
    expect(chatRow.textContent).toContain('Tools')
    expect(chatRow.textContent).toContain('Vision')
    expect(chatRow.textContent).toContain('Thinking')
    expect(chatRow.textContent).toContain('Loaded in memory')

    const embedRow = screen.getByTestId('installed-model-row-nomic-embed-text:latest')
    expect(embedRow.textContent).toContain('Embeddings only')

    // Uninstalled catalog model appears under Recommendations (not installed library)
    expect(screen.queryByTestId('installed-model-row-llama3.2:3b')).toBeNull()
    expect(screen.getByTestId('select-recommended-model-llama3.2:3b')).toBeTruthy()
    expect(screen.getByTestId('ollama-diag-hw-confidence').textContent).toBe('medium')

    // Hardware refresh passes forceRefreshHardware: true
    fireEvent.click(screen.getByTestId('btn-refresh-hardware'))
    await waitFor(() => {
      expect(getRecMock).toHaveBeenCalledWith({ forceRefreshHardware: true })
    })
  })

  it('2. handles not-installed, installed-stopped -> startRuntime, and discovery errors with redacted actionable messages', async () => {
    const openDownloadMock = vi.fn().mockResolvedValue({
      opened: true,
      url: 'https://ollama.com/download/windows'
    })
    const startRuntimeMock = vi.fn().mockResolvedValue({
      success: true,
      alreadyRunning: false,
      status: makeRuntimeStatus(),
      attempts: 2,
      elapsedMs: 600
    })

    const detectMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeRuntimeStatus({
          classification: 'not_installed',
          phase: 'ollama_unavailable',
          providerAvailable: false,
          serverHealth: {
            reachable: false,
            state: 'unavailable',
            endpointUrl: 'http://127.0.0.1:11434',
            latencyMs: 5,
            error: {
              code: 'NETWORK_ERROR',
              message: 'Cannot reach C:\\Users\\Alice\\ollama.exe with key sk-abcdef1234567890',
              retryable: true
            }
          },
          installation: {
            detected: false,
            launchable: false,
            installKind: 'unknown',
            discoverySource: 'none',
            detail: 'Not installed'
          },
          message: 'Ollama is not installed.'
        })
      )
      .mockResolvedValueOnce(
        makeRuntimeStatus({
          classification: 'installed_stopped',
          phase: 'ollama_detected',
          providerAvailable: false,
          serverHealth: {
            reachable: false,
            state: 'refused',
            endpointUrl: 'http://127.0.0.1:11434',
            latencyMs: 3
          },
          message: 'Ollama is installed, but not running.'
        })
      )
      .mockResolvedValueOnce(makeRuntimeStatus())

    const listModelsMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'server_unavailable',
        endpointUrl: 'http://127.0.0.1:11434',
        models: [],
        errorMessage: 'Cannot reach C:\\Users\\Alice\\ollama.exe with key sk-abcdef1234567890',
        checkedAt: Date.now()
      } satisfies OllamaInstalledModelsListResultDto)
      .mockResolvedValueOnce({
        status: 'empty',
        endpointUrl: 'http://127.0.0.1:11434',
        serverVersion: '0.40.21',
        models: [],
        checkedAt: Date.now()
      } satisfies OllamaInstalledModelsListResultDto)

    ;(window as unknown as { api: unknown }).api = {
      ollamaRuntime: {
        detectRuntime: detectMock,
        startRuntime: startRuntimeMock,
        openDownloadPage: openDownloadMock,
        onStartupProgress: vi.fn(() => vi.fn()),
        getRecommendations: vi.fn().mockResolvedValue(makeRecommendations([])),
        getEndpoint: vi.fn().mockResolvedValue({
          endpointUrl: 'http://127.0.0.1:11434',
          defaultEndpointUrl: 'http://127.0.0.1:11434',
          isDefault: true
        })
      } satisfies Partial<OllamaRuntimeApi>,
      ollamaModels: {
        listInstalledModels: listModelsMock,
        refreshInstalledModels: listModelsMock,
        getPullStatus: vi.fn().mockResolvedValue(null),
        onPullProgress: vi.fn(() => vi.fn())
      } satisfies Partial<OllamaModelManagementApi>
    }

    render(<OllamaSettingsSection />)

    await waitFor(() => {
      expect(screen.getByTestId('btn-settings-download-ollama')).toBeTruthy()
    })

    // Discovery failure shows error alert, never fake empty state
    expect(screen.getByTestId('installed-models-error')).toBeTruthy()
    expect(screen.queryByTestId('installed-models-empty')).toBeNull()

    // Sensitive path and API key prefix are redacted in diagnostics
    const diagErr = screen.getByTestId('ollama-diag-last-error').textContent ?? ''
    expect(diagErr).not.toContain('C:\\Users\\Alice')
    expect(diagErr).not.toContain('sk-abcdef1234567890')
    expect(diagErr).toContain('[redacted-path]')

    // Download button opens official download page
    fireEvent.click(screen.getByTestId('btn-settings-download-ollama'))
    await waitFor(() => {
      expect(openDownloadMock).toHaveBeenCalledTimes(1)
    })

    // Check again -> Installed Stopped -> Start Ollama -> Running with Empty library CTA
    fireEvent.click(screen.getByTestId('btn-settings-check-again'))
    await waitFor(() => {
      expect(screen.getByTestId('btn-settings-start-ollama')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-settings-start-ollama'))
    await waitFor(() => {
      expect(startRuntimeMock).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('installed-models-empty')).toBeTruthy()
    })
    expect(screen.getByTestId('btn-empty-browse-recommendations')).toBeTruthy()
  })

  it('3. enforces explicit download approval, indeterminate progress, honest Stop Monitoring, Bot-locked deletion with Refresh dependencies, endpoint rejection, and unmount cleanup', async () => {
    const unsubStartup = vi.fn()
    const unsubPull = vi.fn()
    const listeners: Array<(p: OllamaPullProgressDto) => void> = []

    const updateEndpointMock = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'Ollama endpoint host must be a validated loopback address (127.0.0.1, localhost, or [::1]).'
        )
      )
      .mockResolvedValueOnce({
        success: true,
        endpointUrl: 'http://localhost:11435',
        defaultEndpointUrl: 'http://127.0.0.1:11434',
        isDefault: false,
        runtimeStatus: makeRuntimeStatus({
          serverHealth: {
            reachable: true,
            state: 'healthy',
            endpointUrl: 'http://localhost:11435',
            version: '0.40.21',
            latencyMs: 9
          }
        })
      })

    const pullModelMock = vi.fn().mockResolvedValue({
      started: true,
      coalesced: false,
      alreadyInstalled: false,
      progress: {
        operationId: 'op-1',
        modelId: 'llama3.2:3b',
        status: 'downloading manifest',
        phase: 'downloading',
        sequence: 1,
        downloadedBytes: 512_000_000,
        isIndeterminate: true,
        completedLayers: 0,
        knownLayers: 0,
        startedAt: Date.now(),
        updatedAt: Date.now()
      } satisfies OllamaPullProgressDto
    })

    const stopMonitoringMock = vi.fn().mockResolvedValue({
      stopped: true,
      operationId: 'op-1',
      serverMayContinueInBackground: true,
      message: 'Stopped monitoring only; Ollama server may continue downloading.',
      progress: {
        operationId: 'op-1',
        modelId: 'llama3.2:3b',
        status: 'Monitoring stopped',
        phase: 'interrupted',
        sequence: 2,
        isIndeterminate: true,
        completedLayers: 0,
        knownLayers: 0,
        monitoringStopped: true,
        resumableHint: 'Ollama may continue downloading in the background.',
        startedAt: Date.now(),
        updatedAt: Date.now()
      }
    })

    const getDeletePreflightMock = vi
      .fn()
      .mockResolvedValueOnce({
        modelId: 'qwen3.5:4b',
        installed: true,
        installedModel: CHAT_ENTRY.model,
        isCurrentlyLoaded: true,
        activeExecutionDetected: true,
        referencingBots: CHAT_ENTRY.referencingBots,
        warnings: ['1 Bot currently uses this model.', 'Loaded in memory.']
      } satisfies OllamaDeletePreflightDto)
      .mockResolvedValueOnce({
        modelId: 'qwen3.5:4b',
        installed: true,
        installedModel: CHAT_ENTRY.model,
        isCurrentlyLoaded: false,
        activeExecutionDetected: false,
        referencingBots: [],
        warnings: ['Deleting removes this model from Ollama.']
      } satisfies OllamaDeletePreflightDto)

    const deleteModelMock = vi.fn().mockResolvedValue({
      deleted: true,
      modelId: 'qwen3.5:4b',
      verifiedRemoved: true,
      remainingModels: [],
      affectedBots: [],
      message: "Deleted 'qwen3.5:4b' and verified removal from Ollama."
    })

    const listModelsMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'ready',
        endpointUrl: 'http://127.0.0.1:11434',
        serverVersion: '0.40.21',
        models: [CHAT_ENTRY],
        checkedAt: Date.now()
      } satisfies OllamaInstalledModelsListResultDto)
      .mockResolvedValue({
        status: 'empty',
        endpointUrl: 'http://127.0.0.1:11434',
        serverVersion: '0.40.21',
        models: [],
        checkedAt: Date.now()
      } satisfies OllamaInstalledModelsListResultDto)

    ;(window as unknown as { api: unknown }).api = {
      ollamaRuntime: {
        detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
        onStartupProgress: vi.fn(() => unsubStartup),
        getRecommendations: vi.fn().mockResolvedValue(makeRecommendations([])),
        getEndpoint: vi.fn().mockResolvedValue({
          endpointUrl: 'http://127.0.0.1:11434',
          defaultEndpointUrl: 'http://127.0.0.1:11434',
          isDefault: true
        }),
        updateEndpoint: updateEndpointMock
      } satisfies Partial<OllamaRuntimeApi>,
      ollamaModels: {
        listInstalledModels: listModelsMock,
        refreshInstalledModels: listModelsMock,
        getPullStatus: vi.fn().mockResolvedValue(null),
        onPullProgress: vi.fn((cb) => {
          listeners.push(cb)
          return unsubPull
        }),
        getPullPreflight: vi.fn().mockResolvedValue({
          modelId: 'llama3.2:3b',
          alreadyInstalled: false,
          serverConnected: true,
          estimatedDownloadBytes: 2_000_000_000,
          availableStorageBytes: 8_000_000_000,
          storageLocationSummary: 'Local disk',
          storageSufficient: true,
          storageConfidence: 'high',
          requiresExplicitApproval: true,
          internetRequiredReminder: 'Internet connection required to fetch from Ollama registry.',
          warnings: [],
          blockers: []
        } satisfies OllamaPullPreflightDto),
        pullModel: pullModelMock,
        stopPullMonitoring: stopMonitoringMock,
        getDeletePreflight: getDeletePreflightMock,
        deleteModel: deleteModelMock
      } satisfies Partial<OllamaModelManagementApi>
    }

    const onNavigateToBot = vi.fn()
    const { unmount } = render(<OllamaSettingsSection onNavigateToBot={onNavigateToBot} />)

    await waitFor(() => {
      expect(screen.getByTestId('btn-delete-installed-qwen3.5:4b')).toBeTruthy()
    })

    // 1. Download requires explicit approval & shows indeterminate progress + honest Stop Monitoring
    fireEvent.click(screen.getByTestId('btn-download-catalog-model-llama3.2:3b'))
    await waitFor(() => {
      expect(screen.getByTestId('pull-confirmation-dialog')).toBeTruthy()
    })
    expect(pullModelMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('btn-confirm-pull-download'))
    await waitFor(() => {
      expect(pullModelMock).toHaveBeenCalledWith('llama3.2:3b', true)
      expect(screen.getByTestId('pull-progress-percent').textContent).toBe('Calculating size...')
    })
    // Duplicate downloads disabled on recommendation card while pull is active
    expect(
      (screen.getByTestId('btn-download-catalog-model-llama3.2:3b') as HTMLButtonElement).disabled
    ).toBe(true)

    fireEvent.click(screen.getByTestId('btn-stop-monitoring-pull'))
    await waitFor(() => {
      expect(stopMonitoringMock).toHaveBeenCalledWith('op-1')
      expect(screen.getByTestId('pull-progress-card').textContent).toContain(
        'Download monitoring stopped'
      )
      expect(screen.getByTestId('pull-progress-card').textContent).toContain(
        'Ollama may continue downloading in the background'
      )
    })

    // Emit completed pull event via subscription -> refreshes model state cleanly
    for (const cb of listeners) {
      cb({
        operationId: 'op-1',
        modelId: 'llama3.2:3b',
        status: 'Verified',
        phase: 'completed',
        sequence: 5,
        isIndeterminate: false,
        progressPercent: 100,
        completedLayers: 1,
        knownLayers: 1,
        startedAt: Date.now(),
        updatedAt: Date.now()
      })
    }

    // 2. Delete blocks when Bots reference model, navigates to Bot, unlocks after Refresh dependencies
    fireEvent.click(screen.getByTestId('btn-delete-installed-qwen3.5:4b'))
    await waitFor(() => {
      expect(screen.getByTestId('delete-affected-bots-warning')).toBeTruthy()
    })
    expect((screen.getByTestId('btn-confirm-delete-model') as HTMLButtonElement).disabled).toBe(
      true
    )

    fireEvent.click(screen.getByTestId('btn-open-dependent-bot-bot-1'))
    expect(onNavigateToBot).toHaveBeenCalledWith(
      expect.objectContaining({ botId: 'bot-1', knowledgeBaseId: 'kb-1' })
    )

    fireEvent.click(screen.getByTestId('btn-refresh-delete-dependencies'))
    await waitFor(() => {
      expect((screen.getByTestId('btn-confirm-delete-model') as HTMLButtonElement).disabled).toBe(
        false
      )
    })

    fireEvent.click(screen.getByTestId('btn-confirm-delete-model'))
    await waitFor(() => {
      expect(deleteModelMock).toHaveBeenCalledWith('qwen3.5:4b', true)
    })

    // 3. Invalid remote endpoint rejected; valid loopback endpoint persists & updates UI
    fireEvent.change(screen.getByTestId('ollama-endpoint-input'), {
      target: { value: 'http://192.168.1.50:11434' }
    })
    fireEvent.click(screen.getByTestId('btn-save-ollama-endpoint'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-endpoint-error').textContent).toContain('loopback')
    })

    fireEvent.change(screen.getByTestId('ollama-endpoint-input'), {
      target: { value: 'http://localhost:11435' }
    })
    fireEvent.click(screen.getByTestId('btn-save-ollama-endpoint'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-current-endpoint').textContent).toContain(
        'http://localhost:11435'
      )
    })

    // 4. Unmount cleans up all IPC event subscriptions
    unmount()
    expect(unsubStartup).toHaveBeenCalledTimes(1)
    expect(unsubPull).toHaveBeenCalledTimes(1)
  })

  it('4. SettingsPage integrates Ollama — Local AI tab while keeping Cloud AI provider controls intact', async () => {
    ;(window as unknown as { api: unknown }).api = {
      providers: {
        getCatalog: vi.fn().mockResolvedValue({ providers: [], models: [] }),
        listConnections: vi.fn().mockResolvedValue([
          {
            id: 'cloud-1',
            providerId: 'openai',
            label: 'OpenAI Key',
            status: 'active',
            authMode: 'api_key',
            hasCredential: true,
            createdAt: 1,
            updatedAt: 1
          }
        ])
      },
      diagnostics: {
        getDatabaseHealth: vi.fn().mockResolvedValue({
          status: 'healthy',
          integrityStatus: 'ok',
          foreignKeyStatus: 'ok',
          databaseAvailable: true,
          databaseSizeBytes: 1024,
          walSizeBytes: 0,
          lastVerifiedAt: Date.now(),
          violationsCount: 0,
          violations: [],
          summary: 'OK',
          diagnosticCodes: [],
          recoveryGuidance: []
        })
      },
      privacy: {
        getStorageInfo: vi.fn().mockResolvedValue({
          userDataPath: 'C:\\data',
          databasePath: 'C:\\data\\app.db',
          documentsPath: 'C:\\data\\docs',
          credentialsPath: 'C:\\data\\creds',
          platform: 'win32',
          encryptionAvailable: true,
          encryptionBackend: 'dpapi',
          databaseSizeBytes: 1024,
          walSizeBytes: 0
        })
      },
      ollamaRuntime: {
        detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
        onStartupProgress: vi.fn(() => vi.fn()),
        getRecommendations: vi.fn().mockResolvedValue(makeRecommendations([])),
        getEndpoint: vi.fn().mockResolvedValue({
          endpointUrl: 'http://127.0.0.1:11434',
          defaultEndpointUrl: 'http://127.0.0.1:11434',
          isDefault: true
        })
      },
      ollamaModels: {
        listInstalledModels: vi.fn().mockResolvedValue({
          status: 'ready',
          endpointUrl: 'http://127.0.0.1:11434',
          serverVersion: '0.40.21',
          models: [CHAT_ENTRY],
          checkedAt: Date.now()
        }),
        refreshInstalledModels: vi.fn(),
        getPullStatus: vi.fn().mockResolvedValue(null),
        onPullProgress: vi.fn(() => vi.fn())
      }
    }

    render(<SettingsPage initialSection="ollama" />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-settings-section')).toBeTruthy()
    })
    expect(screen.queryByText('AI Provider Connections')).toBeNull()

    fireEvent.click(screen.getByTestId('settings-nav-providers'))
    await waitFor(() => {
      expect(screen.getByText('AI Provider Connections')).toBeTruthy()
      expect(screen.getByText('OpenAI Key')).toBeTruthy()
    })
  })

  it('5. displays macOS and Linux platform-aware installation summaries and guidance instead of Windows-only copy (Step 18.5)', async () => {
    window.api = {
      ping: vi.fn(),
      providers: {} as unknown as (typeof window.api)['providers'],
      knowledgeBases: {} as unknown as (typeof window.api)['knowledgeBases'],
      ollamaRuntime: {
        detectRuntime: vi.fn().mockResolvedValue(
          makeRuntimeStatus({
            classification: 'installed_but_unmanageable',
            phase: 'ollama_unavailable',
            platform: 'linux',
            architecture: 'x64',
            canManageRuntime: false,
            providerAvailable: false,
            serverHealth: {
              reachable: false,
              state: 'refused',
              endpointUrl: 'http://127.0.0.1:11434',
              latencyMs: 2
            },
            installation: {
              detected: true,
              launchable: false,
              installKind: 'linux_systemd_service',
              discoverySource: 'systemd',
              managedBySystemService: true,
              systemdService: {
                present: true,
                state: 'inactive',
                scope: 'system',
                unitPath: '/etc/systemd/system/ollama.service'
              },
              detail: 'Detected systemd-managed Ollama service (stopped).'
            },
            troubleshootingSteps: ['Start it with: sudo systemctl start ollama']
          })
        ),
        getStatus: vi.fn(),
        checkHealth: vi.fn(),
        startRuntime: vi.fn(),
        onStartupProgress: vi.fn(() => vi.fn()),
        openDownloadPage: vi.fn(),
        connectAndDiscoverModels: vi.fn(),
        getHardwareProfile: vi.fn(),
        getRecommendations: vi.fn().mockResolvedValue(makeRecommendations([])),
        getEndpoint: vi.fn().mockResolvedValue({
          endpointUrl: 'http://127.0.0.1:11434',
          defaultEndpointUrl: 'http://127.0.0.1:11434',
          isDefault: true
        }),
        updateEndpoint: vi.fn()
      }
    }

    render(<OllamaSettingsSection />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-runtime-install-status').textContent).toContain(
        'Linux systemd service'
      )
    })
    expect(screen.getByTestId('ollama-diag-next-action').textContent).toContain(
      'sudo systemctl start ollama'
    )
    expect(screen.getByTestId('ollama-diag-next-action').textContent).not.toContain('Start Menu')
  })
})
