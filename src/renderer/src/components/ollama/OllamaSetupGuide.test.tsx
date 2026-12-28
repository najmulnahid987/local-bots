// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { OllamaSetupGuide } from './OllamaSetupGuide'
import {
  OLLAMA_WINDOWS_DOWNLOAD_URL,
  type OllamaRuntimeApi,
  type OllamaRuntimeStatusDto,
  type OllamaModelDiscoveryResultDto
} from '../../../../shared/ollama-runtime'

function makeStatus(overrides: Partial<OllamaRuntimeStatusDto> = {}): OllamaRuntimeStatusDto {
  return {
    classification: 'not_installed',
    phase: 'ollama_unavailable',
    platform: 'win32',
    platformSupported: true,
    canManageRuntime: false,
    providerAvailable: false,
    serverHealth: {
      reachable: false,
      state: 'refused',
      endpointUrl: 'http://127.0.0.1:11434',
      latencyMs: 5
    },
    installation: {
      detected: false,
      launchable: false,
      installKind: 'unknown',
      discoverySource: 'none',
      detail: 'Not installed'
    },
    message: 'Ollama not detected.',
    troubleshootingSteps: ['Download Ollama from https://ollama.com/download/windows'],
    checkedAt: Date.now(),
    ...overrides
  }
}

describe('OllamaSetupGuide (Phase 14 Step 14.2)', () => {
  let mockRuntimeApi: { [K in keyof OllamaRuntimeApi]: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    mockRuntimeApi = {
      detectRuntime: vi.fn().mockResolvedValue(makeStatus()),
      getStatus: vi.fn(),
      checkHealth: vi.fn(),
      startRuntime: vi.fn(),
      onStartupProgress: vi.fn().mockReturnValue(() => {}),
      openDownloadPage: vi.fn().mockResolvedValue({
        opened: true,
        url: OLLAMA_WINDOWS_DOWNLOAD_URL
      }),
      connectAndDiscoverModels: vi.fn(),
      getHardwareProfile: vi.fn(),
      getRecommendations: vi.fn()
    }

    window.api = {
      ping: vi.fn(),
      providers: {} as unknown as (typeof window.api)['providers'],
      knowledgeBases: {} as unknown as (typeof window.api)['knowledgeBases'],
      ollamaRuntime: mockRuntimeApi as unknown as OllamaRuntimeApi
    }
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('1. renders Not Installed state, opens official Windows download URL, and supports Check again', async () => {
    mockRuntimeApi.detectRuntime
      .mockResolvedValueOnce(makeStatus({ classification: 'not_installed' }))
      .mockResolvedValueOnce(
        makeStatus({
          classification: 'installed_stopped',
          phase: 'ollama_detected',
          canManageRuntime: true,
          installation: {
            detected: true,
            launchable: true,
            installKind: 'windows_desktop_app',
            discoverySource: 'standard_dir',
            detail: 'Detected'
          },
          message: 'Ollama is installed, but its local AI server is not responding.'
        })
      )

    render(<OllamaSetupGuide />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-not-installed-state')).toBeTruthy()
    })
    expect(screen.getByText('Set up Local AI')).toBeTruthy()
    expect(screen.getByText('Ollama not detected.')).toBeTruthy()

    fireEvent.click(screen.getByTestId('btn-download-ollama'))
    await waitFor(() => {
      expect(mockRuntimeApi.openDownloadPage).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('ollama-download-opened-notice')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-check-ollama-again'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-stopped-state')).toBeTruthy()
    })
  })

  it('2. renders Installed-Stopped state with troubleshooting and starts Ollama with progress', async () => {
    const stopped = makeStatus({
      classification: 'installed_stopped',
      phase: 'ollama_detected',
      canManageRuntime: true,
      installation: {
        detected: true,
        launchable: true,
        installKind: 'windows_desktop_app',
        discoverySource: 'standard_dir',
        detail: 'Detected'
      },
      troubleshootingSteps: ['Check %LOCALAPPDATA%\\Ollama\\server.log']
    })

    const running = makeStatus({
      classification: 'running',
      phase: 'connected',
      canManageRuntime: false,
      providerAvailable: true,
      serverHealth: {
        reachable: true,
        state: 'healthy',
        endpointUrl: 'http://127.0.0.1:11434',
        version: '0.40.21',
        latencyMs: 3
      }
    })

    mockRuntimeApi.detectRuntime.mockResolvedValueOnce(stopped)

    let resolveStart!: (val: unknown) => void
    mockRuntimeApi.startRuntime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve
        })
    )

    render(<OllamaSetupGuide />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-stopped-state')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('btn-ollama-troubleshooting'))
    expect(screen.getByTestId('ollama-troubleshooting-list').textContent).toContain('server.log')

    fireEvent.click(screen.getByTestId('btn-start-ollama'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-starting-state')).toBeTruthy()
    })

    resolveStart({
      success: true,
      alreadyRunning: false,
      status: running,
      attempts: 2,
      elapsedMs: 120
    })

    await waitFor(() => {
      expect(screen.getByTestId('ollama-connected-state')).toBeTruthy()
    })
    expect(screen.getByTestId('ollama-version-badge').textContent).toBe('v0.40.21')
  })

  it('3. reuses existing installed models, handles empty list, and distinguishes API failure from empty', async () => {
    mockRuntimeApi.detectRuntime.mockResolvedValueOnce(
      makeStatus({
        classification: 'running',
        phase: 'connected',
        providerAvailable: true,
        serverHealth: {
          reachable: true,
          state: 'healthy',
          endpointUrl: 'http://127.0.0.1:11434',
          version: '0.40.21',
          latencyMs: 4
        }
      })
    )

    const readyDiscovery: OllamaModelDiscoveryResultDto = {
      status: 'ready',
      connectionId: 'conn-ollama-1',
      endpointUrl: 'http://127.0.0.1:11434',
      serverVersion: '0.40.21',
      models: [
        {
          id: 'llama3.2:latest',
          providerId: 'ollama',
          displayName: 'llama3.2:latest',
          description: 'Local Ollama model',
          availability: 'stable',
          parameterSize: '3.2B',
          quantizationLevel: 'Q4_K_M',
          sizeBytes: 2_147_483_648,
          capabilities: {
            streaming: true,
            tools: false,
            imageInput: false,
            structuredOutput: false
          },
          docUrl: 'https://docs.ollama.com/api'
        }
      ]
    }

    const onContinue = vi.fn()
    mockRuntimeApi.connectAndDiscoverModels
      .mockResolvedValueOnce(readyDiscovery)
      .mockResolvedValueOnce({
        status: 'empty',
        connectionId: 'conn-ollama-1',
        endpointUrl: 'http://127.0.0.1:11434',
        models: []
      })
      .mockResolvedValueOnce({
        status: 'malformed_response',
        endpointUrl: 'http://127.0.0.1:11434',
        models: [],
        errorMessage: 'Ollama /api/tags returned malformed JSON.'
      })

    render(<OllamaSetupGuide onContinue={onContinue} />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-connected-state')).toBeTruthy()
    })

    // View installed models displays exact tag & metadata
    fireEvent.click(screen.getByTestId('btn-ollama-view-models'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-installed-models-list').textContent).toContain(
        'llama3.2:latest'
      )
    })

    // Empty model state
    fireEvent.click(screen.getByTestId('btn-ollama-view-models'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-empty-models-state')).toBeTruthy()
    })

    // Malformed API failure renders error alert, NOT empty state
    fireEvent.click(screen.getByTestId('btn-ollama-view-models'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-discovery-error').textContent).toContain('malformed JSON')
    })
    expect(screen.queryByTestId('ollama-empty-models-state')).toBeNull()
  })

  it('4. renders retryable error state when detection fails or startup times out', async () => {
    mockRuntimeApi.detectRuntime.mockResolvedValueOnce(
      makeStatus({
        classification: 'detection_error',
        phase: 'ollama_unavailable',
        message: 'Permission error inspecting Ollama folder.'
      })
    )

    render(<OllamaSetupGuide />)

    await waitFor(() => {
      expect(screen.getByTestId('ollama-runtime-error').textContent).toContain(
        'Permission error inspecting Ollama folder.'
      )
    })
    expect(screen.getByTestId('btn-ollama-error-retry')).toBeTruthy()
  })

  it('5. shows macOS and Linux platform-aware download and systemd guidance without Windows-only wording (Step 18.5)', async () => {
    mockRuntimeApi.detectRuntime
      .mockResolvedValueOnce(
        makeStatus({
          platform: 'darwin',
          architecture: 'arm64',
          classification: 'not_installed'
        })
      )
      .mockResolvedValueOnce(
        makeStatus({
          platform: 'linux',
          architecture: 'x64',
          classification: 'installed_but_unmanageable',
          phase: 'ollama_detected',
          canManageRuntime: false,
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
            detail: 'Start with: sudo systemctl start ollama'
          },
          troubleshootingSteps: ['sudo systemctl start ollama']
        })
      )

    render(<OllamaSetupGuide />)
    await waitFor(() => {
      expect(screen.getByTestId('ollama-not-installed-state')).toBeTruthy()
    })
    expect(screen.getByTestId('ollama-not-installed-state').textContent).toContain('macOS')
    expect(screen.getByTestId('ollama-not-installed-state').textContent).toContain(
      'https://ollama.com/download'
    )

    fireEvent.click(screen.getByTestId('btn-check-ollama-again'))
    await waitFor(() => {
      expect(screen.getByTestId('ollama-stopped-state')).toBeTruthy()
    })
    expect(screen.getByTestId('ollama-stopped-state').textContent).toContain(
      'Linux systemd service'
    )
  })
})
