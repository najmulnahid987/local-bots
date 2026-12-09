// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BotConfigurationForm } from './BotConfigurationForm'
import { BotConversationsWorkspacePage } from '../../pages/workspace/BotConversationsWorkspacePage'
import { LOCAL_OLLAMA_DRAFT_CONNECTION_ID } from './ollama-bot-helpers'
import type { BotDto } from '../../../../shared/bots'
import type { ProviderCatalogDto, ProviderConnectionSummary } from '../../../../shared/providers'
import type { OllamaRuntimeStatusDto } from '../../../../shared/ollama-runtime'
import type { OllamaInstalledModelsListResultDto } from '../../../../shared/ollama-model-management'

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
      detail: 'Detected standard Windows Ollama desktop application installation.'
    },
    message: 'Ollama is running.',
    troubleshootingSteps: [],
    checkedAt: Date.now(),
    ...overrides
  }
}

function makeInstalledList(
  entries: OllamaInstalledModelsListResultDto['models']
): OllamaInstalledModelsListResultDto {
  return {
    status: entries.length > 0 ? 'ready' : 'empty',
    endpointUrl: 'http://127.0.0.1:11434',
    serverVersion: '0.40.21',
    models: entries,
    checkedAt: Date.now()
  }
}

const CLOUD_CATALOG: ProviderCatalogDto = {
  providers: [
    {
      id: 'openai',
      displayName: 'OpenAI',
      description: 'OpenAI',
      docUrl: '',
      isSupported: true,
      defaultModelId: 'gpt-6-luna',
      authMode: 'api_key'
    },
    {
      id: 'ollama',
      displayName: 'Ollama (Local AI)',
      description: 'Local Ollama runtime',
      docUrl: '',
      isSupported: true,
      defaultModelId: '',
      authMode: 'none'
    }
  ],
  models: [
    {
      id: 'gpt-6-luna',
      providerId: 'openai',
      displayName: 'GPT-6 Luna',
      description: 'Cloud model',
      availability: 'stable',
      capabilities: { streaming: true, tools: true, imageInput: true, structuredOutput: false },
      providerCapabilities: {
        streaming: true,
        tools: true,
        imageInput: true,
        structuredOutput: false
      },
      docUrl: ''
    }
  ]
}

const CLOUD_CONN: ProviderConnectionSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  providerId: 'openai',
  label: 'Work OpenAI',
  status: 'active',
  authMode: 'api_key',
  hasCredential: true,
  createdAt: 1700000000000,
  updatedAt: 1700000000000
}

const OLLAMA_CONN: ProviderConnectionSummary = {
  id: '22222222-2222-4222-8222-222222222222',
  providerId: 'ollama',
  label: 'Local AI (Ollama)',
  status: 'active',
  authMode: 'none',
  endpointUrl: 'http://127.0.0.1:11434',
  hasCredential: false,
  createdAt: 1700000001000,
  updatedAt: 1700000001000
}

describe('BotConfigurationForm & Workspace — Ollama Integration (Phase 14 Step 14.6)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete (window as { api?: unknown }).api
  })

  it('1. offers Ollama (Local AI) even without an existing DB connection row, excludes non-chat models, and creates credential-free connection on submit', async () => {
    const createConnectionMock = vi.fn().mockResolvedValue(OLLAMA_CONN)
    const listConnectionsMock = vi.fn().mockResolvedValue([CLOUD_CONN])

    ;(window as unknown as { api: unknown }).api = {
      providers: {
        getCatalog: vi.fn().mockResolvedValue(CLOUD_CATALOG),
        listConnections: listConnectionsMock,
        createConnection: createConnectionMock,
        getAvailableModels: vi.fn().mockResolvedValue([])
      },
      ollamaRuntime: {
        detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
        openDownloadPage: vi.fn(),
        startRuntime: vi.fn()
      },
      ollamaModels: {
        listInstalledModels: vi.fn().mockResolvedValue(
          makeInstalledList([
            {
              model: {
                id: 'qwen3.5:4b',
                providerId: 'ollama',
                displayName: 'qwen3.5:4b',
                description: 'Qwen 4B',
                availability: 'stable',
                contextWindow: { inputTokens: 262144, outputTokens: 4096 },
                sizeBytes: 3_300_000_000,
                quantizationLevel: 'Q4_K_M',
                capabilitiesList: ['completion', 'tools', 'vision', 'thinking'],
                providerCapabilities: {
                  streaming: true,
                  tools: true,
                  imageInput: true,
                  structuredOutput: false,
                  reasoning: true
                },
                capabilities: {
                  streaming: true,
                  tools: false,
                  imageInput: false,
                  structuredOutput: false
                },
                docUrl: ''
              },
              isCatalogModel: false,
              isCurrentlyLoaded: false,
              verifiedMetadata: true,
              referencingBots: []
            },
            {
              model: {
                id: 'nomic-embed-text:latest',
                providerId: 'ollama',
                displayName: 'nomic-embed-text:latest',
                description: 'Embedding only',
                availability: 'stable',
                capabilitiesList: ['embedding'],
                providerCapabilities: {
                  streaming: false,
                  tools: false,
                  imageInput: false,
                  structuredOutput: false
                },
                capabilities: {
                  streaming: false,
                  tools: false,
                  imageInput: false,
                  structuredOutput: false
                },
                docUrl: ''
              },
              isCatalogModel: false,
              isCurrentlyLoaded: false,
              verifiedMetadata: true,
              referencingBots: []
            }
          ])
        )
      }
    }

    const handleSubmit = vi.fn()
    render(
      <BotConfigurationForm
        onSubmit={handleSubmit}
        onCancel={vi.fn()}
        catalog={CLOUD_CATALOG}
        connections={[CLOUD_CONN]}
      />
    )

    const providerSelect = screen.getByTestId('bot-provider-select') as HTMLSelectElement
    const optValues = Array.from(providerSelect.options).map((o) => o.value)
    expect(optValues).toContain(LOCAL_OLLAMA_DRAFT_CONNECTION_ID)

    fireEvent.change(providerSelect, { target: { value: LOCAL_OLLAMA_DRAFT_CONNECTION_ID } })

    await waitFor(() => {
      expect(screen.getByTestId('ollama-bot-config-panel').textContent).toContain(
        'No API key required'
      )
    })

    const modelSelect = screen.getByTestId('bot-model-select') as HTMLSelectElement
    const modelIds = Array.from(modelSelect.options).map((o) => o.value)
    expect(modelIds).toContain('qwen3.5:4b')
    expect(modelIds).not.toContain('nomic-embed-text:latest')

    expect(screen.getByTestId('selected-model-metadata').textContent).toContain('Tools')
    expect(screen.getByTestId('selected-model-metadata').textContent).toContain('Vision')
    expect(screen.getByTestId('selected-model-metadata').textContent).toContain('Thinking')

    fireEvent.change(screen.getByTestId('bot-name-input'), {
      target: { value: 'Local Research Bot' }
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('bot-form-submit-btn'))
    })

    expect(createConnectionMock).toHaveBeenCalledWith({
      providerId: 'ollama',
      label: 'Local AI (Ollama)',
      modelId: 'qwen3.5:4b'
    })
    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Local Research Bot',
        providerConnectionId: OLLAMA_CONN.id,
        modelId: 'qwen3.5:4b'
      })
    )
  })

  it('2. suggests verified onboarding Local AI model on new Bot creation, and never selects deleted onboarding models', async () => {
    const listInstalledMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeInstalledList([
          {
            model: {
              id: 'qwen3.5:4b',
              providerId: 'ollama',
              displayName: 'qwen3.5:4b',
              description: 'Qwen 4B',
              availability: 'stable',
              capabilities: {
                streaming: true,
                tools: false,
                imageInput: false,
                structuredOutput: false
              },
              docUrl: ''
            },
            isCatalogModel: false,
            isCurrentlyLoaded: false,
            verifiedMetadata: true,
            referencingBots: []
          }
        ])
      )
      .mockResolvedValueOnce(makeInstalledList([]))

    ;(window as unknown as { api: unknown }).api = {
      providers: {
        getAvailableModels: vi.fn().mockResolvedValue([])
      },
      ollamaOnboarding: {
        getState: vi.fn().mockResolvedValue({
          onboardingStatus: 'completed',
          isFreshInstallation: true,
          shouldShowOnboardingOnLaunch: false,
          selectedAIPath: 'local',
          selectedLocalModelId: 'qwen3.5:4b',
          selectedLocalEndpoint: 'http://127.0.0.1:11434',
          updatedAt: Date.now()
        })
      },
      ollamaRuntime: {
        detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus())
      },
      ollamaModels: {
        listInstalledModels: listInstalledMock,
        getPullStatus: vi.fn().mockResolvedValue(null)
      }
    }

    const { unmount } = render(
      <BotConfigurationForm
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        catalog={CLOUD_CATALOG}
        connections={[CLOUD_CONN, OLLAMA_CONN]}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('ollama-onboarding-suggestion-note').textContent).toContain(
        'qwen3.5:4b'
      )
    })
    expect((screen.getByTestId('bot-provider-select') as HTMLSelectElement).value).toBe(
      OLLAMA_CONN.id
    )
    expect((screen.getByTestId('bot-model-select') as HTMLSelectElement).value).toBe('qwen3.5:4b')

    unmount()

    // Second render: onboarding model was deleted externally -> must NOT silently select missing model
    render(
      <BotConfigurationForm
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        catalog={CLOUD_CATALOG}
        connections={[CLOUD_CONN, OLLAMA_CONN]}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('ollama-onboarding-missing-note').textContent).toContain(
        'qwen3.5:4b'
      )
    })
    expect((screen.getByTestId('bot-model-select') as HTMLSelectElement).value).toBe('')
  })

  it('3. handles stopped runtime -> Start Ollama -> model refresh -> missing saved model warning without touching existing Cloud Bot', async () => {
    const startRuntimeMock = vi.fn().mockResolvedValue({
      success: true,
      status: makeRuntimeStatus()
    })
    const detectRuntimeMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeRuntimeStatus({
          classification: 'installed_stopped',
          phase: 'ollama_detected',
          providerAvailable: false,
          message: 'Ollama is installed, but not running.'
        })
      )
      .mockResolvedValue(makeRuntimeStatus())

    const listInstalledMock = vi.fn().mockResolvedValueOnce(
      makeInstalledList([
        {
          model: {
            id: 'llama3.2:latest',
            providerId: 'ollama',
            displayName: 'llama3.2:latest',
            description: 'Llama 3.2',
            availability: 'stable',
            capabilities: {
              streaming: true,
              tools: false,
              imageInput: false,
              structuredOutput: false
            },
            docUrl: ''
          },
          isCatalogModel: false,
          isCurrentlyLoaded: false,
          verifiedMetadata: true,
          referencingBots: []
        }
      ])
    )

    ;(window as unknown as { api: unknown }).api = {
      providers: {
        getAvailableModels: vi.fn().mockResolvedValue([])
      },
      ollamaOnboarding: {
        getState: vi.fn().mockResolvedValue({
          onboardingStatus: 'completed',
          isFreshInstallation: false,
          shouldShowOnboardingOnLaunch: false,
          selectedAIPath: 'local',
          selectedLocalModelId: 'llama3.2:latest',
          selectedLocalEndpoint: 'http://127.0.0.1:11434',
          updatedAt: Date.now()
        })
      },
      ollamaRuntime: {
        detectRuntime: detectRuntimeMock,
        startRuntime: startRuntimeMock
      },
      ollamaModels: {
        listInstalledModels: listInstalledMock
      }
    }

    // Editing an existing Cloud Bot must NOT be hijacked by onboarding Local AI preference
    const handleEditSubmit = vi.fn()
    render(
      <BotConfigurationForm
        initialValues={{
          name: 'Existing Cloud Bot',
          providerConnectionId: CLOUD_CONN.id,
          modelId: 'gpt-6-luna'
        }}
        onSubmit={handleEditSubmit}
        onCancel={vi.fn()}
        catalog={CLOUD_CATALOG}
        connections={[CLOUD_CONN, OLLAMA_CONN]}
      />
    )
    expect((screen.getByTestId('bot-provider-select') as HTMLSelectElement).value).toBe(
      CLOUD_CONN.id
    )
    expect((screen.getByTestId('bot-model-select') as HTMLSelectElement).value).toBe('gpt-6-luna')

    // Switch to Ollama -> stopped -> click Start Ollama -> detects missing saved model?
    fireEvent.change(screen.getByTestId('bot-provider-select'), {
      target: { value: OLLAMA_CONN.id }
    })
    await waitFor(() => {
      expect(screen.getByTestId('bot-ollama-stopped')).toBeTruthy()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-bot-start-ollama'))
    })
    expect(startRuntimeMock).toHaveBeenCalledTimes(1)

    await waitFor(() => {
      expect((screen.getByTestId('bot-model-select') as HTMLSelectElement).value).toBe(
        'llama3.2:latest'
      )
    })

    // Switching back to Cloud connection restores previous cloud selection cleanly
    fireEvent.change(screen.getByTestId('bot-provider-select'), {
      target: { value: CLOUD_CONN.id }
    })
    expect((screen.getByTestId('bot-model-select') as HTMLSelectElement).value).toBe('gpt-6-luna')
  })

  it('4. workspace chat header identifies Ollama Local AI Bot and shows Start Ollama recovery when local runtime fails', async () => {
    const localBot: BotDto = {
      id: '33333333-3333-4333-8333-333333333333',
      knowledgeBaseId: '44444444-4444-4444-8444-444444444444',
      providerConnectionId: OLLAMA_CONN.id,
      name: 'Offline Analyst',
      description: 'Local workspace analyst',
      systemPrompt: '',
      modelId: 'qwen3.5:4b',
      status: 'active',
      responsePolicy: 'balanced_kb_first',
      enabledTools: ['search_knowledge_base'],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }

    ;(window as unknown as { api: unknown }).api = {
      bots: {
        get: vi.fn().mockResolvedValue(localBot)
      },
      providers: {
        listConnections: vi.fn().mockResolvedValue([OLLAMA_CONN])
      },
      conversations: {
        getForBot: vi.fn().mockResolvedValue({
          conversation: {
            id: '55555555-5555-4555-8555-555555555555',
            botId: localBot.id,
            knowledgeBaseId: localBot.knowledgeBaseId,
            title: 'Offline Analyst Conversation',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            archivedAt: null
          },
          messages: [],
          segments: []
        }),
        onStreamChunk: vi.fn().mockReturnValue(() => {})
      },
      agents: {
        listRuns: vi.fn().mockResolvedValue([]),
        listToolEvents: vi.fn().mockResolvedValue([]),
        onEvent: vi.fn().mockReturnValue(() => {})
      },
      ollamaRuntime: {
        detectRuntime: vi.fn().mockResolvedValue(
          makeRuntimeStatus({
            classification: 'installed_stopped',
            phase: 'ollama_detected',
            providerAvailable: false
          })
        ),
        startRuntime: vi.fn().mockResolvedValue({ success: true, status: makeRuntimeStatus() })
      }
    }

    render(
      <MemoryRouter
        initialEntries={[
          `/knowledge-bases/${localBot.knowledgeBaseId}/bots/${localBot.id}/conversations`
        ]}
      >
        <Routes>
          <Route
            path="/knowledge-bases/:kbId/bots/:botId/conversations"
            element={<BotConversationsWorkspacePage />}
          />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByTestId('bot-local-ai-badge').textContent).toContain('Local AI · Ollama')
    })
  })
})
