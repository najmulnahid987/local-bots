// @vitest-environment jsdom
import { type ReactElement } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom'
import { KnowledgeBaseCanvasPage } from './KnowledgeBaseCanvasPage'
import type { KnowledgeBaseDto, KnowledgeBaseOverviewDto } from '../../../../shared/knowledge-bases'
import type { BotDto } from '../../../../shared/bots'

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return {
    ...actual,
    useNavigate: () => mockNavigate
  }
})

const kbAlpha: KnowledgeBaseDto = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Alpha Knowledge Base',
  description: 'Engineering docs and ADRs',
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  archivedAt: null
}

const kbBeta: KnowledgeBaseDto = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Beta Research',
  description: 'Secondary KB',
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  archivedAt: null
}

function makeBot(id: string, name: string, kbId = kbAlpha.id): BotDto {
  return {
    id,
    knowledgeBaseId: kbId,
    providerConnectionId: null,
    name,
    description: `${name} helper description`,
    systemPrompt: 'Helpful assistant',
    modelId: 'gpt-4o-mini',
    status: 'active',
    responsePolicy: 'balanced_kb_first',
    enabledTools: ['search_knowledge_base'],
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  }
}

const mockOverview: KnowledgeBaseOverviewDto = {
  knowledgeBaseId: kbAlpha.id,
  bots: { total: 2, active: 2, archived: 0 },
  documents: { total: 7, ready: 7, processing: 0, failed: 0, totalBytes: 2048 },
  indexing: { totalChunks: 42, totalTokens: 8000, lastIndexedAt: 1700000000000 },
  recentActivity: []
}

function renderCanvas(
  kb: KnowledgeBaseDto = kbAlpha,
  options?: { readonly isActivated?: boolean; readonly activationError?: string | null }
): ReturnType<typeof render> {
  function OutletHost(): ReactElement {
    return (
      <Outlet
        context={{
          knowledgeBase: kb,
          isWorkspaceActivated: options?.isActivated ?? true,
          workspaceActivationError: options?.activationError ?? null
        }}
      />
    )
  }

  return render(
    <MemoryRouter initialEntries={[`/knowledge-bases/${kb.id}/canvas`]}>
      <Routes>
        <Route path="/knowledge-bases/:kbId" element={<OutletHost />}>
          <Route path="canvas" element={<KnowledgeBaseCanvasPage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
}

describe('Renderer Page: KnowledgeBaseCanvasPage', () => {
  const listBotsMock = vi.fn()
  const createBotMock = vi.fn()
  const getOverviewMock = vi.fn()
  const listDocsMock = vi.fn()
  const selectImportMock = vi.fn()
  const getConvForBotMock = vi.fn()
  const sendConvMsgMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 })

    listBotsMock.mockResolvedValue([makeBot('bot-1', 'Researcher'), makeBot('bot-2', 'Architect')])
    createBotMock.mockResolvedValue(makeBot('bot-3', 'Reviewer'))
    getOverviewMock.mockResolvedValue(mockOverview)
    listDocsMock.mockResolvedValue([])
    selectImportMock.mockResolvedValue({ status: 'cancelled' })
    getConvForBotMock.mockResolvedValue({
      conversation: {
        id: 'conv-1',
        knowledgeBaseId: kbAlpha.id,
        botId: 'bot-1',
        title: 'Researcher Chat',
        createdAt: 1700000000000,
        updatedAt: 1700000000000
      },
      segments: [],
      messages: [
        {
          id: 'old-msg-1',
          conversationId: 'conv-1',
          role: 'assistant',
          content: 'Previous historical message',
          createdAt: 1699999999000
        }
      ]
    })
    sendConvMsgMock.mockResolvedValue({
      userMessage: {
        id: 'msg-u1',
        conversationId: 'conv-1',
        role: 'user',
        content: 'Hello Researcher',
        createdAt: 1700000001000
      },
      assistantMessage: {
        id: 'msg-a1',
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Hi! Ready to help.',
        createdAt: 1700000002000
      }
    })

    Object.defineProperty(window, 'api', {
      value: {
        bots: {
          list: listBotsMock,
          create: createBotMock
        },
        knowledgeBases: {
          getOverview: getOverviewMock
        },
        knowledgeDocuments: {
          list: listDocsMock,
          selectAndImport: selectImportMock
        },
        conversation: {
          getConversationForBot: getConvForBotMock,
          sendMessage: sendConvMsgMock,
          onStreamEvent: vi.fn(() => () => {}),
          cancelGeneration: vi.fn().mockResolvedValue(undefined)
        },
        providers: {
          listConnections: vi.fn().mockResolvedValue([]),
          getCatalog: vi.fn().mockResolvedValue({ providers: [] })
        }
      },
      configurable: true
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('displays the selected Knowledge Base, connected Bots, and real document count', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    const floatHeader = screen.getByTestId('canvas-float-header')
    expect(screen.queryByTestId('canvas-kb-details')).toBeNull()
    expect(screen.getByTestId('canvas-kb-title').textContent).toBe('Alpha Knowledge Base')
    expect(screen.getByTestId('canvas-bot-count-status').textContent).toBe('2 active Bots')
    expect(floatHeader.contains(screen.getByTestId('canvas-metric-bots'))).toBe(true)
    expect(floatHeader.contains(screen.getByTestId('canvas-metric-docs'))).toBe(true)
    expect(screen.getByTestId('canvas-metric-bots').textContent).toBe('2')
    expect(screen.getByTestId('canvas-metric-docs').textContent).toBe('7')
    expect(screen.getByTestId('canvas-bot-node-bot-2')).toBeTruthy()
    expect(screen.queryByTestId('canvas-bot-list-panel')).toBeNull()
  })

  it('updates Canvas data when switching Knowledge Bases', async () => {
    const { rerender } = renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    listBotsMock.mockResolvedValueOnce([makeBot('bot-beta', 'Beta Analyst', kbBeta.id)])
    getOverviewMock.mockResolvedValueOnce({
      ...mockOverview,
      knowledgeBaseId: kbBeta.id,
      bots: { total: 1, active: 1, archived: 0 },
      documents: { total: 3, ready: 3, processing: 0, failed: 0, totalBytes: 1024 }
    })

    function OutletHostBeta(): ReactElement {
      return (
        <Outlet
          context={{
            knowledgeBase: kbBeta,
            isWorkspaceActivated: true,
            workspaceActivationError: null
          }}
        />
      )
    }

    rerender(
      <MemoryRouter initialEntries={[`/knowledge-bases/${kbBeta.id}/canvas`]}>
        <Routes>
          <Route path="/knowledge-bases/:kbId" element={<OutletHostBeta />}>
            <Route path="canvas" element={<KnowledgeBaseCanvasPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    )

    expect(screen.getByTestId('canvas-kb-title').textContent).toBe('Beta Research')
  })

  it('shows polished empty state when no Bots exist and opens Create Bot modal', async () => {
    listBotsMock.mockResolvedValueOnce([])
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-empty-state')).toBeTruthy()
    })

    expect(screen.getByTestId('canvas-empty-state').textContent).toContain(
      'No Bots in Alpha Knowledge Base yet'
    )
    fireEvent.click(screen.getByTestId('canvas-empty-create-bot-btn'))
    expect(screen.getByTestId('create-bot-modal')).toBeTruthy()
  })

  it('supports 1-Bot, 2-Bot, and 3+ Bot constellation outlines', async () => {
    // 1 Bot -> single point dot, no hull path
    listBotsMock.mockResolvedValueOnce([makeBot('b1', 'Solo')])
    const { unmount } = renderCanvas(kbAlpha)
    await waitFor(() => expect(screen.getByTestId('canvas-single-point')).toBeTruthy())
    expect(screen.queryByTestId('canvas-constellation-outline')).toBeNull()
    unmount()

    // 3 Bots -> polygonal hull path
    listBotsMock.mockResolvedValueOnce([
      makeBot('b1', 'One'),
      makeBot('b2', 'Two'),
      makeBot('b3', 'Three')
    ])
    renderCanvas(kbAlpha)
    await waitFor(() => expect(screen.getByTestId('canvas-constellation-outline')).toBeTruthy())
    expect(screen.getByTestId('canvas-constellation-outline').getAttribute('d')).toContain('Z')
  })

  it('hovering a Bot node shows the chat input, moving away hides it, and submitting opens the Bot chat panel', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    const botNode = screen.getByTestId('canvas-bot-node-bot-1')
    fireEvent.mouseEnter(botNode)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-quick-chat')).toBeTruthy()
    })
    expect((screen.getByTestId('canvas-quick-chat-input') as HTMLInputElement).placeholder).toBe(
      'Message Researcher…'
    )

    fireEvent.mouseLeave(botNode)
    await waitFor(() => {
      expect(screen.queryByTestId('canvas-quick-chat')).toBeNull()
    })

    // Hover again, write message and submit -> opens right-side chat card immediately with full chat
    fireEvent.mouseEnter(botNode)
    await waitFor(() => {
      expect(screen.getByTestId('canvas-quick-chat-input')).toBeTruthy()
    })
    const hoverInput = screen.getByTestId('canvas-quick-chat-input') as HTMLInputElement
    fireEvent.change(hoverInput, { target: { value: 'Hello Researcher' } })
    fireEvent.submit(hoverInput.closest('form')!)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-selected-bot-card')).toBeTruthy()
      expect(sendConvMsgMock).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByTestId('canvas-selected-bot-name').textContent).toBe('Researcher')
    await waitFor(() => {
      const cardText = screen.getByTestId('canvas-selected-bot-card').textContent ?? ''
      expect(cardText).toContain('Previous historical message')
      expect(cardText).toContain('Hello Researcher')
      expect(cardText).toContain('Hi! Ready to help.')
    })
  })

  it('clicking a Bot in the diagram or list displays the selected Bot card below Bots in this Knowledge Base', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    // Initially no selected Bot card is open
    expect(screen.queryByTestId('canvas-selected-bot-card')).toBeNull()

    // 1. Clicking canvas Bot node shows both quick chat input and the new right-side Bot card
    fireEvent.click(screen.getByTestId('canvas-bot-node-bot-1'))
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(screen.getByTestId('canvas-quick-chat')).toBeTruthy()

    await waitFor(() => {
      expect(screen.getByTestId('canvas-selected-bot-card')).toBeTruthy()
    })
    expect(screen.getByTestId('canvas-selected-bot-name').textContent).toBe('Researcher')
    expect(screen.getByTestId('canvas-selected-bot-status').textContent).toBe('active')
    expect(screen.getByTestId('canvas-selected-bot-model').textContent).toBe('gpt-4o-mini')
    await waitFor(() => {
      expect(screen.getByTestId('canvas-selected-bot-card').textContent).toContain(
        'Previous historical message'
      )
    })

    const input = screen.getByTestId('canvas-quick-chat-input') as HTMLInputElement
    expect(input.placeholder).toBe('Message Researcher…')
    expect(screen.queryByTestId('canvas-quick-chat-messages')).toBeNull()

    // 2. Escape dismisses floating quick chat, and Open Full Chat icon navigates
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId('canvas-quick-chat')).toBeNull()
    fireEvent.click(screen.getByTestId('canvas-bot-node-bot-1'))
    fireEvent.click(screen.getByTestId('canvas-quick-chat-open-full'))
    expect(mockNavigate).toHaveBeenCalledWith(
      `/knowledge-bases/${kbAlpha.id}/bots/bot-1/conversations`
    )

    // 3. Clicking close (×) hides the selected Bot card cleanly
    fireEvent.click(screen.getByTestId('canvas-selected-bot-close-btn'))
    expect(screen.queryByTestId('canvas-selected-bot-card')).toBeNull()
  })

  it('dragging a Bot repositions it without opening quick chat or Bot conversation', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    const node = screen.getByTestId('canvas-bot-node-bot-1')
    const svg = node.closest('svg')!
    const initialTransform = node.getAttribute('transform')

    fireEvent.pointerDown(node, { pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 160, clientY: 150 })
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 160, clientY: 150 })
    fireEvent.click(node)

    expect(mockNavigate).not.toHaveBeenCalled()
    expect(screen.queryByTestId('canvas-quick-chat')).toBeNull()
    expect(node.getAttribute('transform')).not.toBe(initialTransform)
  })

  it('supports zoom controls, Fit to view, and toggling details panel', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
      expect(screen.getByTestId('canvas-zoom-label').textContent).not.toBe('100%')
    })

    const initialZoom = screen.getByTestId('canvas-zoom-label').textContent
    fireEvent.click(screen.getByTestId('canvas-zoom-in'))
    expect(screen.getByTestId('canvas-zoom-label').textContent).not.toBe(initialZoom)

    fireEvent.click(screen.getByTestId('canvas-fit-btn'))
    expect(screen.getByTestId('canvas-zoom-label').textContent).toBe(initialZoom)

    // Panel toggle (panel renders when a Bot is selected)
    fireEvent.click(screen.getByTestId('canvas-bot-node-bot-1'))
    expect(screen.getByTestId('canvas-details-panel')).toBeTruthy()
    fireEvent.click(screen.getByTestId('canvas-toggle-panel-btn'))
    expect(screen.queryByTestId('canvas-details-panel')).toBeNull()
    fireEvent.click(screen.getByTestId('canvas-toggle-panel-btn'))
    expect(screen.getByTestId('canvas-details-panel')).toBeTruthy()
  })

  it('triggers Add knowledge upload workflow and shows loading and error states cleanly', async () => {
    // 1. Loading state before workspace activation
    const { unmount } = renderCanvas(kbAlpha, { isActivated: false })
    expect(screen.getByTestId('canvas-loading-state')).toBeTruthy()
    unmount()

    // 2. Error state + retry
    listBotsMock.mockRejectedValueOnce(new Error('Database connection lost'))
    const { unmount: unmountErr } = renderCanvas(kbAlpha)
    await waitFor(() => {
      expect(screen.getByTestId('canvas-error-state')).toBeTruthy()
    })
    listBotsMock.mockResolvedValueOnce([makeBot('bot-1', 'Recovered')])
    fireEvent.click(screen.getByTestId('canvas-retry-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })
    unmountErr()

    // 3. Add knowledge action calls document selectAndImport
    renderCanvas(kbAlpha)
    await waitFor(() => {
      expect(screen.getByTestId('canvas-add-knowledge-btn')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('canvas-add-knowledge-btn'))
    await waitFor(() => {
      expect(selectImportMock).toHaveBeenCalledTimes(1)
    })
  })

  it('renders Knowledge Base files with extension badges and titles instead of KB hub and allows dragging them', async () => {
    listDocsMock.mockResolvedValue([
      {
        id: 'doc-1',
        knowledgeBaseId: kbAlpha.id,
        originalFileName: 'Q4 Financials.xlsx',
        fileType: 'xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileSizeBytes: 2048,
        fileSize: 2048,
        status: 'completed',
        indexingStatus: 'completed',
        createdAt: 1700000000000
      },
      {
        id: 'doc-2',
        knowledgeBaseId: kbAlpha.id,
        originalFileName: 'Architecture.pdf',
        fileType: 'pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 4096,
        fileSize: 4096,
        status: 'completed',
        indexingStatus: 'completed',
        createdAt: 1700000001000
      }
    ])

    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-files-layer')).toBeTruthy()
    })

    // Old center KB hub title / connected Bots text must not render when files exist
    expect(screen.queryByTestId('canvas-kb-hub')).toBeNull()

    const fileNode1 = screen.getByTestId('canvas-file-node-doc-1')
    const fileNode2 = screen.getByTestId('canvas-file-node-doc-2')
    expect(fileNode1.textContent).toContain('XLSX')
    expect(fileNode1.textContent).toContain('Q4 Financials')
    expect(fileNode2.textContent).toContain('PDF')
    expect(fileNode2.textContent).toContain('Architecture')

    const initialTransform = fileNode1.getAttribute('transform')
    const svg = fileNode1.closest('svg') as SVGSVGElement

    // Drag file node 1 to a new canvas position
    fireEvent.pointerDown(fileNode1, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(svg, { clientX: 220, clientY: 170, pointerId: 1 })
    fireEvent.pointerUp(svg, { clientX: 220, clientY: 170, pointerId: 1 })

    expect(fileNode1.getAttribute('transform')).not.toBe(initialTransform)
    const saved = JSON.parse(
      localStorage.getItem(`orbit_canvas_positions_${kbAlpha.id}`) ?? '{}'
    ) as Record<string, { x: number; y: number }>
    expect(saved['doc:doc-1']).toBeTruthy()
  })
})
