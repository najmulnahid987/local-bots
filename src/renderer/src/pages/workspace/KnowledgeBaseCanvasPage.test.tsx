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

function makeBot(id: string, name: string, kbId = kbAlpha.id, extra?: Partial<BotDto>): BotDto {
  return {
    id,
    knowledgeBaseId: kbId,
    providerConnectionId: null,
    parentBotId: null,
    parentBotNameSnapshot: null,
    branchedAt: null,
    name,
    description: `${name} helper description`,
    systemPrompt: 'Helpful assistant',
    modelId: 'gpt-4o-mini',
    status: 'active',
    responsePolicy: 'balanced_kb_first',
    fileAccessMode: 'all_kb_documents',
    enabledTools: ['search_knowledge_base'],
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...extra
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
  options?: {
    readonly isActivated?: boolean
    readonly activationError?: string | null
    readonly withoutKnowledgeBase?: boolean
  }
): ReturnType<typeof render> {
  function OutletHost(): ReactElement {
    return (
      <Outlet
        context={{
          knowledgeBase: kb,
          isWorkspaceActivated: options?.isActivated ?? true,
          workspaceActivationError: options?.activationError ?? null,
          withoutKnowledgeBase: options?.withoutKnowledgeBase ?? false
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
  const branchBotMock = vi.fn()
  const getOverviewMock = vi.fn()
  const listDocsMock = vi.fn()
  const selectImportMock = vi.fn()
  const getConvForBotMock = vi.fn()
  const sendConvMsgMock = vi.fn()
  const listBranchesMock = vi.fn()
  const listBotFilesByKbMock = vi.fn()
  const connectBotFileMock = vi.fn()
  const disconnectBotFileMock = vi.fn()
  const updateBotFileRoleMock = vi.fn()
  const setBotFileAccessModeMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 })

    listBotsMock.mockResolvedValue([makeBot('bot-1', 'Researcher'), makeBot('bot-2', 'Architect')])
    createBotMock.mockResolvedValue(makeBot('bot-3', 'Reviewer'))
    branchBotMock.mockImplementation(async (req: { parentBotId: string; name: string }) =>
      makeBot('bot-branched', req.name, kbAlpha.id, {
        parentBotId: req.parentBotId,
        parentBotNameSnapshot: 'Researcher',
        branchedAt: 1700000005000
      })
    )
    getOverviewMock.mockResolvedValue(mockOverview)
    listDocsMock.mockResolvedValue([])
    selectImportMock.mockResolvedValue({ status: 'cancelled' })
    listBranchesMock.mockResolvedValue([])
    listBotFilesByKbMock.mockResolvedValue([])
    connectBotFileMock.mockImplementation(
      async (req: { botId: string; sourceId: string; connectionRole?: string }) => ({
        id: `conn-${req.botId}-${req.sourceId}`,
        botId: req.botId,
        knowledgeBaseId: kbAlpha.id,
        sourceId: req.sourceId,
        connectionRole: req.connectionRole ?? 'standard',
        createdAt: 1700000005000
      })
    )
    disconnectBotFileMock.mockImplementation(async (req: { botId: string; sourceId: string }) => ({
      success: true,
      botId: req.botId,
      sourceId: req.sourceId,
      disconnected: true
    }))
    updateBotFileRoleMock.mockImplementation(
      async (req: { botId: string; sourceId: string; connectionRole: string }) => ({
        id: `conn-${req.botId}-${req.sourceId}`,
        botId: req.botId,
        knowledgeBaseId: kbAlpha.id,
        sourceId: req.sourceId,
        connectionRole: req.connectionRole,
        createdAt: 1700000005000
      })
    )
    setBotFileAccessModeMock.mockImplementation(
      async (req: {
        botId: string
        fileAccessMode: 'all_kb_documents' | 'selected_documents'
      }) => ({
        bot: makeBot(req.botId, 'Researcher', kbAlpha.id, {
          fileAccessMode: req.fileAccessMode
        })
      })
    )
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
          create: createBotMock,
          branch: branchBotMock
        },
        botFiles: {
          listByKnowledgeBase: listBotFilesByKbMock,
          listByBot: vi.fn().mockResolvedValue([]),
          connect: connectBotFileMock,
          disconnect: disconnectBotFileMock,
          updateRole: updateBotFileRoleMock,
          setAccessMode: setBotFileAccessModeMock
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
          listBranches: listBranchesMock,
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

  it('selecting a Bot node opens the chat panel with an inline composer under it, and submitting sends a message', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    const botNode = screen.getByTestId('canvas-bot-node-bot-1')
    fireEvent.mouseEnter(botNode)
    expect(screen.queryByTestId('canvas-quick-chat')).toBeNull()

    fireEvent.click(botNode)
    const input = (await screen.findByTestId('canvas-selected-bot-input')) as HTMLInputElement
    expect(input.placeholder).toBe('Message Researcher…')
    fireEvent.change(input, { target: { value: 'Hello Researcher' } })
    fireEvent.submit(screen.getByTestId('canvas-selected-bot-composer'))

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

  it('clicking a Bot in the diagram displays the selected Bot card with composer and Overview navigation', async () => {
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    // Initially no selected Bot card is open
    expect(screen.queryByTestId('canvas-selected-bot-card')).toBeNull()

    // 1. Clicking canvas Bot node shows the right-side Bot card with inline composer
    fireEvent.click(screen.getByTestId('canvas-bot-node-bot-1'))
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(screen.queryByTestId('canvas-quick-chat')).toBeNull()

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

    const input = screen.getByTestId('canvas-selected-bot-input') as HTMLInputElement
    expect(input.placeholder).toBe('Message Researcher…')

    // 2. Overview button navigates to full conversation workspace
    fireEvent.click(screen.getByTestId('canvas-selected-bot-overview-btn'))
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

  it('Phase 15.6 (B): renders directional parent-child Bot lineage edges behind nodes, updates on drag, highlights selection, and hides deleted parents', async () => {
    const parent = makeBot('bot-parent', 'Office Assistant')
    const child = makeBot('bot-child', 'Policy Draft', kbAlpha.id, {
      parentBotId: 'bot-parent',
      parentBotNameSnapshot: 'Office Assistant',
      branchedAt: 1700000002000
    })
    const detachedChild = makeBot('bot-detached', 'Legacy Child', kbAlpha.id, {
      parentBotId: null,
      parentBotNameSnapshot: 'Removed Parent',
      branchedAt: 1700000001000
    })

    listBotsMock.mockResolvedValue([parent, child, detachedChild])
    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-lineage-edge-bot-parent-bot-child')).toBeTruthy()
    })

    // Non-parented & detached bots have no fake lineage edges
    const lineageEdgesGroup = screen.getByTestId('canvas-lineage-edges')
    expect(lineageEdgesGroup.querySelectorAll('line').length).toBe(1)
    expect(screen.getByTestId('canvas-bot-lineage-indicator-bot-child')).toBeTruthy()
    expect(screen.queryByTestId('canvas-bot-lineage-indicator-bot-detached')).toBeNull()

    // Non-interactive relationship container does not intercept clicks/drags
    const relLayer = screen.getByTestId('canvas-relationships-layer')
    expect(relLayer.getAttribute('style')).toContain('pointer-events: none')

    const edgeBefore = screen
      .getByTestId('canvas-lineage-edge-bot-parent-bot-child')
      .getAttribute('x2')

    // Drag child Bot -> edge coordinates update dynamically
    const childNode = screen.getByTestId('canvas-bot-node-bot-child')
    const svg = childNode.closest('svg') as SVGSVGElement
    fireEvent.pointerDown(childNode, { clientX: 100, clientY: 100, pointerId: 2 })
    fireEvent.pointerMove(svg, { clientX: 210, clientY: 160, pointerId: 2 })
    fireEvent.pointerUp(svg, { clientX: 210, clientY: 160, pointerId: 2 })

    const edgeAfter = screen
      .getByTestId('canvas-lineage-edge-bot-parent-bot-child')
      .getAttribute('x2')
    expect(edgeAfter).not.toBe(edgeBefore)

    // Dragging child Bot does not accidentally select it on the immediate pointerup click
    fireEvent.click(childNode)
    expect(screen.queryByTestId('canvas-selected-bot-card')).toBeNull()

    // Subsequent clean click selects child Bot, highlights lineage edge, and shows lineage snapshot label
    fireEvent.click(childNode)
    expect(
      screen
        .getByTestId('canvas-lineage-edge-bot-parent-bot-child')
        .classList.contains('is-highlighted')
    ).toBe(true)
    expect(screen.getByTestId('canvas-selected-bot-lineage').textContent).toContain(
      'Office Assistant'
    )
  })

  it('Phase 15.6 (C & D): renders Bot-File edges, prevents accidental selection on File drag, selects File via click or Enter, and connects/disconnects/updates roles safely', async () => {
    const doc1 = {
      id: 'doc-1',
      knowledgeBaseId: kbAlpha.id,
      originalFileName: 'Specs.pdf',
      fileType: 'pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 2048,
      fileSize: 2048,
      status: 'completed',
      indexingStatus: 'completed',
      createdAt: 1700000000000
    }
    const doc2 = {
      id: 'doc-2',
      knowledgeBaseId: kbAlpha.id,
      originalFileName: 'Unlinked.md',
      fileType: 'md',
      mimeType: 'text/markdown',
      fileSizeBytes: 512,
      fileSize: 512,
      status: 'completed',
      indexingStatus: 'completed',
      createdAt: 1700000001000
    }

    listDocsMock.mockResolvedValue([doc1, doc2])
    listBotFilesByKbMock.mockResolvedValue([
      {
        id: 'conn-1',
        botId: 'bot-1',
        knowledgeBaseId: kbAlpha.id,
        sourceId: 'doc-1',
        connectionRole: 'prioritized',
        createdAt: 1700000002000
      }
    ])

    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-file-edge-bot-1-doc-1')).toBeTruthy()
    })

    // Only connected Bot-File pair has an edge; unconnected doc2 renders visibly with 0 edges
    expect(screen.getByTestId('canvas-file-edges').querySelectorAll('line').length).toBe(1)
    expect(
      screen.getByTestId('canvas-file-edge-bot-1-doc-1').getAttribute('data-connection-role')
    ).toBe('prioritized')
    expect(screen.getByTestId('canvas-file-node-doc-2')).toBeTruthy()

    // Dragging doc1 > 6px followed by click must NOT open File details card
    const fileNode1 = screen.getByTestId('canvas-file-node-doc-1')
    const svg = fileNode1.closest('svg') as SVGSVGElement
    fireEvent.pointerDown(fileNode1, { clientX: 50, clientY: 50, pointerId: 3 })
    fireEvent.pointerMove(svg, { clientX: 90, clientY: 85, pointerId: 3 })
    fireEvent.pointerUp(svg, { clientX: 90, clientY: 85, pointerId: 3 })
    fireEvent.click(fileNode1)
    expect(screen.queryByTestId('canvas-selected-file-card')).toBeNull()

    // Clicking or pressing Enter on doc1 opens File details and highlights edges
    fireEvent.click(fileNode1)
    expect(screen.getByTestId('canvas-selected-file-card')).toBeTruthy()
    expect(screen.getByTestId('canvas-selected-file-name').textContent).toBe('Specs.pdf')
    expect(screen.getByTestId('canvas-selected-file-conn-count').textContent).toBe(
      'Connected Bots (1)'
    )
    expect(
      screen.getByTestId('canvas-file-edge-bot-1-doc-1').classList.contains('is-highlighted')
    ).toBe(true)

    // Toggle role on bot-1 -> standard
    fireEvent.click(screen.getByTestId('canvas-file-role-btn-bot-1'))
    await waitFor(() => {
      expect(updateBotFileRoleMock).toHaveBeenCalledWith({
        botId: 'bot-1',
        sourceId: 'doc-1',
        connectionRole: 'standard'
      })
    })

    // Connect bot-2 to doc-1 via drag-to-connect -> adds edge while keeping 1 doc node
    const handle1 = screen.getByTestId('canvas-file-connect-handle-doc-1')
    const bot2Node = screen.getByTestId('canvas-bot-node-bot-2')
    const origElFromPoint = document.elementFromPoint
    document.elementFromPoint = vi.fn(() => bot2Node)
    try {
      fireEvent.pointerDown(handle1, { clientX: 100, clientY: 100, pointerId: 4 })
      fireEvent.pointerMove(svg, { clientX: 250, clientY: 180, pointerId: 4 })
      fireEvent.pointerUp(svg, { clientX: 250, clientY: 180, pointerId: 4 })
    } finally {
      document.elementFromPoint = origElFromPoint
    }
    await waitFor(() => {
      expect(connectBotFileMock).toHaveBeenCalledWith({
        botId: 'bot-2',
        sourceId: 'doc-1',
        connectionRole: 'standard'
      })
      expect(screen.getByTestId('canvas-file-edge-bot-2-doc-1')).toBeTruthy()
    })

    // Disconnect bot-1 -> removes edge without deleting File node
    fireEvent.click(screen.getByTestId('canvas-file-disconnect-bot-bot-1'))
    await waitFor(() => {
      expect(disconnectBotFileMock).toHaveBeenCalledWith({ botId: 'bot-1', sourceId: 'doc-1' })
      expect(screen.queryByTestId('canvas-file-edge-bot-1-doc-1')).toBeNull()
      expect(screen.getByTestId('canvas-file-node-doc-1')).toBeTruthy()
    })

    // API error surfaces safely in File card alert
    disconnectBotFileMock.mockRejectedValueOnce(new Error('Permission check failed'))
    fireEvent.click(screen.getByTestId('canvas-file-disconnect-bot-bot-2'))
    await waitFor(() => {
      expect(screen.getByTestId('canvas-selected-file-error').textContent).toContain(
        'Permission check failed'
      )
    })

    // Keyboard Enter selection on doc2 switches File details safely
    fireEvent.keyDown(screen.getByTestId('canvas-file-node-doc-2'), { key: 'Enter' })
    expect(screen.getByTestId('canvas-selected-file-name').textContent).toBe('Unlinked.md')
  })

  it('Phase 15.6 (E, F & G): supports Branch Bot workflow, selected_documents warning confirmation, conversation branch navigation, and dark theme', async () => {
    document.documentElement.setAttribute('data-theme', 'dark')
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
      branches: [
        {
          id: 'branch-1',
          conversationId: 'conv-1',
          botId: 'bot-1',
          knowledgeBaseId: kbAlpha.id,
          parentBranchId: null,
          forkMessageId: 'old-msg-1',
          forkMessageCreatedAt: 1699999999000,
          title: 'Local Architecture',
          messageCount: 2,
          createdAt: 1700000002000,
          updatedAt: 1700000003000
        }
      ],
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

    const parentSelectedBot = makeBot('bot-1', 'Researcher', kbAlpha.id, {
      fileAccessMode: 'all_kb_documents'
    })
    let kbBots: BotDto[] = [parentSelectedBot, makeBot('bot-2', 'Architect')]
    listBotsMock.mockImplementation(async () => [...kbBots])
    setBotFileAccessModeMock.mockImplementation(
      async (req: { botId: string; fileAccessMode: 'all_kb_documents' | 'selected_documents' }) => {
        kbBots = kbBots.map((b) =>
          b.id === req.botId ? { ...b, fileAccessMode: req.fileAccessMode } : b
        )
        return { bot: kbBots.find((b) => b.id === req.botId)! }
      }
    )
    branchBotMock.mockImplementation(
      async (req: { parentBotId: string; name: string; copyFileConnections?: boolean }) => {
        const parent = kbBots.find((b) => b.id === req.parentBotId)!
        const created = makeBot('bot-branched', req.name, kbAlpha.id, {
          parentBotId: parent.id,
          parentBotNameSnapshot: parent.name,
          fileAccessMode: parent.fileAccessMode,
          branchedAt: 1700000005000
        })
        kbBots = [created, ...kbBots]
        return created
      }
    )

    renderCanvas(kbAlpha)
    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    // Select Researcher -> normal Bot shows no lineage label
    fireEvent.click(screen.getByTestId('canvas-bot-node-bot-1'))
    expect(screen.queryByTestId('canvas-selected-bot-lineage')).toBeNull()

    // Branch summary expands and navigates to full conversation workspace on selected branch
    await waitFor(() => {
      expect(screen.getByTestId('canvas-selected-bot-branches').textContent).toContain(
        'Branches (1)'
      )
    })
    fireEvent.click(screen.getByTestId('canvas-selected-bot-branches'))
    fireEvent.click(screen.getByTestId('canvas-branch-open-branch-1'))
    expect(mockNavigate).toHaveBeenCalledWith(
      `/knowledge-bases/${kbAlpha.id}/bots/bot-1/conversations?branchId=branch-1`
    )

    // File Access Mode warning when switching to selected_documents with 0 connected files
    fireEvent.click(screen.getByTestId('canvas-bot-files-toggle'))
    fireEvent.click(screen.getByTestId('canvas-access-mode-selected-btn'))
    expect(screen.getByTestId('canvas-selected-docs-warning').textContent).toContain(
      '0 files are currently connected'
    )
    expect(setBotFileAccessModeMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('canvas-confirm-selected-mode-btn'))
    await waitFor(() => {
      expect(setBotFileAccessModeMock).toHaveBeenCalledWith({
        botId: 'bot-1',
        fileAccessMode: 'selected_documents'
      })
    })

    // Branch Bot modal calls window.api.bots.branch and selects new child Bot
    fireEvent.click(screen.getByTestId('canvas-branch-bot-btn'))
    expect(screen.getByTestId('branch-bot-modal')).toBeTruthy()
    const nameInput = screen.getByTestId('branch-bot-name-input') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Child Specialist' } })
    fireEvent.click(screen.getByTestId('branch-bot-submit-btn'))

    await waitFor(() => {
      expect(branchBotMock).toHaveBeenCalledWith({
        parentBotId: 'bot-1',
        name: 'Child Specialist',
        copyFileConnections: true
      })
      expect(screen.getByTestId('canvas-bot-node-bot-branched')).toBeTruthy()
      expect(screen.getByTestId('canvas-lineage-edge-bot-1-bot-branched')).toBeTruthy()
      expect(screen.getByTestId('canvas-selected-bot-name').textContent).toBe('Child Specialist')
    })
  })

  it('Phase 15.6 (H): hides file connection controls in Without-Knowledge-Base mode while preserving Bot lineage', async () => {
    const parent = makeBot('bot-p', 'Orbit Parent')
    const child = makeBot('bot-c', 'Orbit Child', kbAlpha.id, {
      parentBotId: 'bot-p',
      parentBotNameSnapshot: 'Orbit Parent',
      branchedAt: 1700000002000
    })
    listBotsMock.mockResolvedValue([parent, child])

    renderCanvas(kbAlpha, { withoutKnowledgeBase: true })

    await waitFor(() => {
      expect(screen.getByTestId('canvas-lineage-edge-bot-p-bot-c')).toBeTruthy()
    })

    // Should not fetch KB-wide file connections in withoutKnowledgeBase mode
    expect(listBotFilesByKbMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('canvas-bot-node-bot-c'))
    expect(screen.getByTestId('canvas-selected-bot-lineage').textContent).toContain('Orbit Parent')
    expect(screen.queryByTestId('canvas-bot-files-toggle')).toBeNull()
  })

  it('connects a file to a Bot when dragging from the right-edge file connect handle to a Bot node', async () => {
    listBotsMock.mockResolvedValue([makeBot('bot-1', 'Researcher')])
    listDocsMock.mockResolvedValue([
      {
        id: 'doc-1',
        knowledgeBaseId: kbAlpha.id,
        originalFileName: 'architecture.md',
        fileType: 'md',
        fileSize: 2048,
        indexingStatus: 'completed',
        chunkCount: 4,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        errorMessage: null
      }
    ])

    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-file-connect-handle-doc-1')).toBeTruthy()
      expect(screen.getByTestId('canvas-bot-node-bot-1')).toBeTruthy()
    })

    const handle = screen.getByTestId('canvas-file-connect-handle-doc-1')
    const botNode = screen.getByTestId('canvas-bot-node-bot-1')
    const svg = handle.closest('svg')!
    const fileTransformBefore = screen.getByTestId('canvas-file-node-doc-1').getAttribute('transform')

    const originalElementFromPoint = document.elementFromPoint
    document.elementFromPoint = vi.fn(() => botNode)

    try {
      fireEvent.pointerDown(handle, { clientX: 100, clientY: 100, pointerId: 1 })
      expect(screen.getByTestId('canvas-connect-preview-edge')).toBeTruthy()

      fireEvent.pointerMove(svg, { clientX: 250, clientY: 180, pointerId: 1 })
      expect(botNode.getAttribute('class')).toContain('is-connect-target')

      fireEvent.pointerUp(svg, { clientX: 250, clientY: 180, pointerId: 1 })
    } finally {
      document.elementFromPoint = originalElementFromPoint
    }

    await waitFor(() => {
      expect(connectBotFileMock).toHaveBeenCalledWith({
        botId: 'bot-1',
        sourceId: 'doc-1',
        connectionRole: 'standard'
      })
      expect(screen.getByTestId('canvas-file-edge-bot-1-doc-1')).toBeTruthy()
    })

    expect(screen.queryByTestId('canvas-connect-preview-edge')).toBeNull()
    expect(screen.getByTestId('canvas-file-node-doc-1').getAttribute('transform')).toBe(
      fileTransformBefore
    )
    expect(screen.queryByTestId('canvas-selected-file-card')).toBeNull()
  })

  it('opens BranchBotModal from Bot hover branch circle, supports model & color selection, and colors parent border, child dot, and lineage line (including nested child)', async () => {
    const parent = makeBot('bot-1', 'hr', kbAlpha.id, { modelId: 'gpt-4o-mini' })
    let kbBots: BotDto[] = [parent]
    let seq = 0
    listBotsMock.mockImplementation(async () => [...kbBots])
    branchBotMock.mockImplementation(
      async (req: { parentBotId: string; name: string; modelId?: string }) => {
        seq += 1
        const parentRef = kbBots.find((b) => b.id === req.parentBotId) ?? parent
        const created = makeBot(`bot-branched-${seq}`, req.name, kbAlpha.id, {
          parentBotId: req.parentBotId,
          parentBotNameSnapshot: parentRef.name,
          modelId: req.modelId ?? parentRef.modelId,
          branchedAt: 1700000005000 + seq
        })
        kbBots = [...kbBots, created]
        return created
      }
    )

    renderCanvas(kbAlpha)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-branch-handle-bot-1')).toBeTruthy()
    })

    // 1. Branch 'hr branch' from 'hr' with Emerald (#10b981)
    fireEvent.click(screen.getByTestId('canvas-bot-branch-handle-bot-1'))
    expect(screen.getByTestId('branch-bot-modal')).toBeTruthy()

    const modelSelect = screen.getByTestId('branch-bot-model-select') as HTMLSelectElement
    expect(modelSelect.value).toContain('gpt-4o-mini')

    fireEvent.click(screen.getByTestId('branch-bot-color-emerald'))
    fireEvent.change(screen.getByTestId('branch-bot-name-input'), {
      target: { value: 'hr branch' }
    })
    fireEvent.click(screen.getByTestId('branch-bot-submit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-branched-1')).toBeTruthy()
    })

    const parentCore = screen
      .getByTestId('canvas-bot-node-bot-1')
      .querySelector('.kb-canvas-bot-core') as SVGElement
    const childDot = screen.getByTestId('canvas-bot-lineage-indicator-bot-branched-1')
    const lineageLine = screen.getByTestId('canvas-lineage-edge-bot-1-bot-branched-1')

    expect(parentCore.style.stroke).toBe('rgb(16, 185, 129)')
    expect(parentCore.style.fill).toBe('')
    expect(childDot.style.fill).toBe('rgb(16, 185, 129)')
    expect(lineageLine.style.stroke).toBe('rgb(16, 185, 129)')

    // 2. Branch a nested child from 'hr branch' with Rose (#f43f5e):
    // 'hr branch' keeps small dot = Emerald (parent color) and gets circle border = Rose (selected color)
    fireEvent.click(screen.getByTestId('canvas-bot-branch-handle-bot-branched-1'))
    fireEvent.click(screen.getByTestId('branch-bot-color-rose'))
    fireEvent.change(screen.getByTestId('branch-bot-name-input'), {
      target: { value: 'hr branch child' }
    })
    fireEvent.click(screen.getByTestId('branch-bot-submit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('canvas-bot-node-bot-branched-2')).toBeTruthy()
    })

    const hrBranchCore = screen
      .getByTestId('canvas-bot-node-bot-branched-1')
      .querySelector('.kb-canvas-bot-core') as SVGElement
    const hrBranchDot = screen.getByTestId('canvas-bot-lineage-indicator-bot-branched-1')
    const nestedLine = screen.getByTestId('canvas-lineage-edge-bot-branched-1-bot-branched-2')
    const nestedDot = screen.getByTestId('canvas-bot-lineage-indicator-bot-branched-2')

    expect(hrBranchDot.style.fill).toBe('rgb(16, 185, 129)')
    expect(hrBranchCore.style.stroke).toBe('rgb(244, 63, 94)')
    expect(hrBranchCore.style.fill).toBe('')
    expect(nestedLine.style.stroke).toBe('rgb(244, 63, 94)')
    expect(nestedDot.style.fill).toBe('rgb(244, 63, 94)')
  })
})
