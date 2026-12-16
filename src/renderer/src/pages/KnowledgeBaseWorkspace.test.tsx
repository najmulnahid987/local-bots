// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react'
import App from '../App'
import { ACTIVE_KB_STORAGE_KEY } from '../contexts/KnowledgeBaseContext'
import { saveCanvasBotColors } from '../components/kb/canvas/canvas-geometry'
import type {
  KnowledgeBaseDto,
  KnowledgeBaseOverviewDto,
  CreateKnowledgeBaseRequest,
  UpdateKnowledgeBaseRequest,
  DeleteKnowledgeBaseResult,
  KnowledgeBaseApi
} from '../../../shared/knowledge-bases'

describe('Renderer: Knowledge Base Workspace Shell & Navigation (Phase 4 Step 4.5)', () => {
  const activeKb1: KnowledgeBaseDto = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Research Workspace',
    description: 'Core research documents and AI notes',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    archivedAt: null
  }

  const activeKb2: KnowledgeBaseDto = {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Engineering Specs',
    description: 'Architecture documentation and runbooks',
    createdAt: 1700000010000,
    updatedAt: 1700000010000,
    archivedAt: null
  }

  const archivedKb: KnowledgeBaseDto = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Legacy Project',
    description: 'Archived historical documents',
    createdAt: 1690000000000,
    updatedAt: 1695000000000,
    archivedAt: 1695000000000
  }

  interface MockApiResult {
    api: KnowledgeBaseApi
    listMock: ReturnType<typeof vi.fn>
    getByIdMock: ReturnType<typeof vi.fn>
    createMock: ReturnType<typeof vi.fn>
    updateMock: ReturnType<typeof vi.fn>
    archiveMock: ReturnType<typeof vi.fn>
    unarchiveMock: ReturnType<typeof vi.fn>
    deleteMock: ReturnType<typeof vi.fn>
  }

  let mockApi: MockApiResult

  function createMockApi(initialKbs: KnowledgeBaseDto[] = []): MockApiResult {
    let currentKbs = [...initialKbs]

    const listMock = vi.fn(async () => [...currentKbs])
    const getByIdMock = vi.fn(async (id: string) => currentKbs.find((kb) => kb.id === id) ?? null)
    const createMock = vi.fn(async (input: CreateKnowledgeBaseRequest) => {
      const newKb: KnowledgeBaseDto = {
        id: '44444444-4444-4444-8444-444444444444',
        name: input.name,
        description: input.description ?? '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        archivedAt: null
      }
      currentKbs = [newKb, ...currentKbs]
      return newKb
    })
    const updateMock = vi.fn(async (id: string, input: UpdateKnowledgeBaseRequest) => {
      const existing = currentKbs.find((kb) => kb.id === id)
      if (!existing) return null
      const updated: KnowledgeBaseDto = {
        ...existing,
        name: input.name ?? existing.name,
        description: input.description ?? existing.description,
        updatedAt: Date.now()
      }
      currentKbs = currentKbs.map((kb) => (kb.id === id ? updated : kb))
      return updated
    })
    const archiveMock = vi.fn(async (id: string) => {
      const existing = currentKbs.find((kb) => kb.id === id)
      if (!existing) return null
      const archived: KnowledgeBaseDto = {
        ...existing,
        archivedAt: Date.now(),
        updatedAt: Date.now()
      }
      currentKbs = currentKbs.map((kb) => (kb.id === id ? archived : kb))
      return archived
    })
    const unarchiveMock = vi.fn(async (id: string) => {
      const existing = currentKbs.find((kb) => kb.id === id)
      if (!existing) return null
      const unarchived: KnowledgeBaseDto = {
        ...existing,
        archivedAt: null,
        updatedAt: Date.now()
      }
      currentKbs = currentKbs.map((kb) => (kb.id === id ? unarchived : kb))
      return unarchived
    })
    const deleteMock = vi.fn(async (id: string): Promise<DeleteKnowledgeBaseResult> => {
      const exists = currentKbs.some((kb) => kb.id === id)
      if (!exists) {
        return {
          success: false,
          directoryCleaned: false,
          cleanupPending: false,
          code: 'NOT_FOUND',
          error: 'Knowledge Base not found'
        }
      }
      currentKbs = currentKbs.filter((kb) => kb.id !== id)
      return {
        success: true,
        directoryCleaned: true,
        cleanupPending: false
      }
    })
    const getOverviewMock = vi.fn(async (id: string): Promise<KnowledgeBaseOverviewDto> => {
      const kb = currentKbs.find((item) => item.id === id)
      if (!kb) {
        throw new Error(`Knowledge base not found: ${id}`)
      }
      return {
        knowledgeBaseId: kb.id,
        bots: {
          total: 0,
          active: 0,
          archived: 0
        },
        documents: {
          total: 0,
          ready: 0,
          processing: 0,
          failed: 0,
          totalBytes: 0
        },
        indexing: {
          totalChunks: 0,
          totalTokens: 0,
          lastIndexedAt: null
        },
        recentActivity: []
      }
    })

    const api: KnowledgeBaseApi = {
      list: listMock,
      getById: getByIdMock,
      create: createMock,
      update: updateMock,
      archive: archiveMock,
      unarchive: unarchiveMock,
      delete: deleteMock,
      getOverview: getOverviewMock
    }

    return {
      api,
      listMock,
      getByIdMock,
      createMock,
      updateMock,
      archiveMock,
      unarchiveMock,
      deleteMock
    }
  }

  beforeEach(() => {
    localStorage.clear()
    window.location.hash = '#/'
    mockApi = createMockApi([activeKb1, activeKb2, archivedKb])

    // Mount mocked Preload API onto window.api.knowledgeBases
    Object.defineProperty(window, 'api', {
      value: {
        knowledgeBases: mockApi.api
      },
      writable: true,
      configurable: true
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  // ---------------------------------------------------------------------------
  // 1. Nested Workspace Routing & Overview Redirection
  // ---------------------------------------------------------------------------
  describe('1. Nested Workspace Routing & Redirection', () => {
    it('redirects /knowledge-bases/:kbId to /knowledge-bases/:kbId/canvas', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })

      expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb1.id}/canvas`)
      expect(screen.queryByTestId('workspace-title')).toBeNull()
      expect(screen.queryByTestId('workspace-description')).toBeNull()
      expect(screen.getByTestId('canvas-kb-title').textContent).toBe('Research Workspace')
    })

    it('removes workspace tab bar and navigates to Overview, Activity, and Settings via sidebar Recents menu', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/canvas`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })

      // Workspace horizontal tab bar is removed
      expect(screen.queryByTestId('tab-overview')).toBeNull()
      expect(screen.queryByTestId('tab-activity')).toBeNull()
      expect(screen.queryByTestId('tab-settings')).toBeNull()
      expect(screen.queryByTestId('tab-canvas')).toBeNull()

      // Open ... menu for KB 1 in Sidebar Recents
      const menuBtn = screen.getByTestId(`sidebar-recent-menu-btn-${activeKb1.id}`)
      fireEvent.mouseDown(menuBtn)
      fireEvent.click(menuBtn)
      const menu = screen.getByTestId(`sidebar-recent-menu-${activeKb1.id}`)
      expect(menu).toBeTruthy()
      expect(menu.parentElement).toBe(document.body)

      // 1. Navigate to Overview (mouseDown + click mirrors real pointer sequence)
      const overviewBtn = screen.getByTestId(`sidebar-recent-nav-overview-${activeKb1.id}`)
      fireEvent.mouseDown(overviewBtn)
      fireEvent.click(overviewBtn)
      await waitFor(() => {
        expect(screen.getByTestId('workspace-overview-tab')).toBeTruthy()
      })
      expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb1.id}/overview`)

      // 2. Navigate to Activity
      fireEvent.click(screen.getByTestId(`sidebar-recent-menu-btn-${activeKb1.id}`))
      const activityBtn = screen.getByTestId(`sidebar-recent-nav-activity-${activeKb1.id}`)
      fireEvent.mouseDown(activityBtn)
      fireEvent.click(activityBtn)
      await waitFor(() => {
        expect(screen.getByTestId('workspace-activity-tab')).toBeTruthy()
      })
      expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb1.id}/activity`)

      // 3. Navigate to Settings
      fireEvent.click(screen.getByTestId(`sidebar-recent-menu-btn-${activeKb1.id}`))
      const settingsBtn = screen.getByTestId(`sidebar-recent-nav-settings-${activeKb1.id}`)
      fireEvent.mouseDown(settingsBtn)
      fireEvent.click(settingsBtn)
      await waitFor(() => {
        expect(screen.getByTestId('workspace-settings-tab')).toBeTruthy()
      })
      expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb1.id}/settings`)
    })

    it('opens Edit, Archive, and Delete dialogs from sidebar Recents menu', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/canvas`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })

      // 1. Open Edit modal
      fireEvent.click(screen.getByTestId(`sidebar-recent-menu-btn-${activeKb1.id}`))
      const editBtn = screen.getByTestId(`sidebar-recent-action-edit-${activeKb1.id}`)
      fireEvent.mouseDown(editBtn)
      fireEvent.click(editBtn)
      await waitFor(() => {
        expect(screen.getByTestId('edit-kb-modal')).toBeTruthy()
      })
      fireEvent.click(screen.getByTestId('btn-close-edit-kb'))

      // 2. Open Archive dialog
      fireEvent.click(screen.getByTestId(`sidebar-recent-menu-btn-${activeKb1.id}`))
      const archiveBtn = screen.getByTestId(`sidebar-recent-action-archive-${activeKb1.id}`)
      fireEvent.mouseDown(archiveBtn)
      fireEvent.click(archiveBtn)
      await waitFor(() => {
        expect(screen.getByTestId('archive-kb-dialog')).toBeTruthy()
      })
      fireEvent.click(screen.getByTestId('btn-close-archive-kb'))

      // 3. Open Delete modal
      fireEvent.click(screen.getByTestId(`sidebar-recent-menu-btn-${activeKb1.id}`))
      const deleteBtn = screen.getByTestId(`sidebar-recent-action-delete-${activeKb1.id}`)
      fireEvent.mouseDown(deleteBtn)
      fireEvent.click(deleteBtn)
      await waitFor(() => {
        expect(screen.getByTestId('delete-kb-modal')).toBeTruthy()
      })
      fireEvent.click(screen.getByTestId('btn-close-delete-kb'))
    })
  })

  // ---------------------------------------------------------------------------
  // 2. Workspace Isolation & Scoping
  // ---------------------------------------------------------------------------
  describe('2. Workspace Isolation & Scoping', () => {
    it('renders KB A workspace without displaying KB B data', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/overview`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-title')).toBeTruthy()
      })

      expect(screen.getByTestId('workspace-title').textContent).toBe(activeKb1.name)
      const stage = document.querySelector('.main-viewport') || screen.getByRole('main')
      expect(within(stage as HTMLElement).queryByText(activeKb2.name)).toBeNull()
    })

    it('switches between workspaces and isolates metadata correctly', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/settings`
      const { rerender } = render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('settings-val-name')).toBeTruthy()
      })
      expect(screen.getByTestId('settings-val-name').textContent).toBe('Research Workspace')
      expect(screen.getByTestId('settings-val-id').textContent).toContain(activeKb1.id)
      expect(screen.getByTestId('settings-val-storage').textContent).toContain(
        `documents/${activeKb1.id}`
      )
      expect(screen.getByTestId('settings-val-storage').textContent).not.toContain(
        'knowledge_bases/'
      )

      // Switch to KB 2
      act(() => {
        window.location.hash = `#/knowledge-bases/${activeKb2.id}/settings`
      })
      rerender(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('settings-val-name').textContent).toBe('Engineering Specs')
      })
      expect(screen.getByTestId('settings-val-id').textContent).toContain(activeKb2.id)
      expect(screen.getByTestId('settings-val-storage').textContent).toContain(
        `documents/${activeKb2.id}`
      )
      expect(screen.getByTestId('settings-val-storage').textContent).not.toContain(
        'knowledge_bases/'
      )
    })
  })

  // ---------------------------------------------------------------------------
  // 3. Disambiguation: Application Activity vs Workspace Activity
  // ---------------------------------------------------------------------------
  describe('3. Disambiguation: Global Activity vs Workspace Activity', () => {
    it('keeps global application Activity and workspace Activity routes completely distinct', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/activity`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-activity-tab')).toBeTruthy()
      })

      // The workspace activity tab explains scoped audit logs
      expect(screen.getByRole('heading', { level: 2, name: 'Workspace Activity' })).toBeTruthy()

      // Click global Activity link in sidebar
      const globalActivityLink = screen.getByRole('link', { name: 'Activity' })
      fireEvent.click(globalActivityLink)

      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeTruthy()
      })
      expect(window.location.hash).toBe('#/activity')
      expect(
        screen.getByText(/keep track of work and activity across your workspace\./i)
      ).toBeTruthy()
      expect(screen.queryByTestId('workspace-activity-tab')).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // 4. Route Validation and Edge Cases
  // ---------------------------------------------------------------------------
  describe('4. Route Validation and Safety Guards', () => {
    it('shows safe invalid-uuid alert when URL contains non-UUID string', async () => {
      window.location.hash = '#/knowledge-bases/not-a-valid-uuid/overview'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-invalid-uuid')).toBeTruthy()
      })

      expect(
        screen.getByText(/the identifier “not-a-valid-uuid” is not a valid uuid format\./i)
      ).toBeTruthy()
      expect(screen.getByTestId('btn-invalid-uuid-return')).toBeTruthy()
    })

    it('shows safe not-found state when UUID does not exist', async () => {
      const nonExistentId = '99999999-9999-4999-8999-999999999999'
      window.location.hash = `#/knowledge-bases/${nonExistentId}/overview`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-not-found')).toBeTruthy()
      })

      expect(screen.getByRole('heading', { level: 2, name: 'Workspace Not Found' })).toBeTruthy()
      expect(screen.getByTestId('btn-return-kbs')).toBeTruthy()
    })

    it('redirects archived Knowledge Base away from workspace to recent active Canvas', async () => {
      window.location.hash = `#/knowledge-bases/${archivedKb.id}/overview`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })

      expect(window.location.hash).not.toBe(`#/knowledge-bases/${archivedKb.id}/overview`)
    })
  })

  // ---------------------------------------------------------------------------
  // 5. Default Recent Canvas Routing & Sidebar Archive Section
  // ---------------------------------------------------------------------------
  describe('5. Default Recent Canvas & Sidebar Archive', () => {
    it('opens the most recent active Knowledge Base Canvas by default', async () => {
      window.location.hash = '#/'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })

      expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb2.id}/canvas`)
      expect(localStorage.getItem(ACTIVE_KB_STORAGE_KEY)).toBe(activeKb2.id)
    })

    it('lists archived Knowledge Bases in the sidebar Archive section above Recents with restore button', async () => {
      window.location.hash = '#/'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('sidebar-archive-section')).toBeTruthy()
      })

      expect(screen.getByTestId(`sidebar-archive-kb-${archivedKb.id}`)).toBeTruthy()
      expect(screen.getByTestId(`sidebar-archive-restore-${archivedKb.id}`)).toBeTruthy()
    })

    it('navigates to project overview page after creating a new orbit by default', async () => {
      window.location.hash = '#/'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('sidebar-new-orbit-btn')).toBeTruthy()
      })

      fireEvent.click(screen.getByTestId('sidebar-new-orbit-btn'))
      expect(screen.getByRole('heading', { level: 2, name: /create new orbit/i })).toBeTruthy()

      const checkbox = screen.getByTestId('checkbox-create-without-kb') as HTMLInputElement
      expect(checkbox.checked).toBe(false)

      fireEvent.change(screen.getByTestId('input-create-kb-name'), {
        target: { value: 'Orbit Overview Project' }
      })
      fireEvent.click(screen.getByTestId('btn-submit-create-kb'))

      await waitFor(() => {
        expect(window.location.hash).toMatch(/^#\/knowledge-bases\/[0-9a-f-]+\/overview$/)
      })
    })

    it('navigates directly to canvas when Create without knowledge base is checked', async () => {
      window.location.hash = '#/'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('sidebar-new-orbit-btn')).toBeTruthy()
      })

      fireEvent.click(screen.getByTestId('sidebar-new-orbit-btn'))

      const checkbox = screen.getByTestId('checkbox-create-without-kb') as HTMLInputElement
      fireEvent.click(checkbox)
      expect(checkbox.checked).toBe(true)

      fireEvent.change(screen.getByTestId('input-create-kb-name'), {
        target: { value: 'Orbit Canvas Project' }
      })
      fireEvent.click(screen.getByTestId('btn-submit-create-kb'))

      await waitFor(() => {
        expect(screen.getByTestId('canvas-kb-title').textContent).toBe('Orbit Canvas Project')
      })
      expect(window.location.hash).toMatch(/^#\/knowledge-bases\/[0-9a-f-]+\/canvas$/)

      // Everything related to Knowledge Base is hidden on Canvas and in Create Bot modal
      expect(screen.queryByTestId('canvas-add-knowledge-btn')).toBeNull()
      expect(screen.queryByTestId('canvas-metric-docs')).toBeNull()

      await waitFor(() => {
        expect((screen.getByTestId('canvas-create-bot-btn') as HTMLButtonElement).disabled).toBe(
          false
        )
      })
      fireEvent.click(screen.getByTestId('canvas-create-bot-btn'))
      await waitFor(() => {
        expect(screen.getByTestId('create-bot-modal')).toBeTruthy()
      })
      expect(screen.queryByTestId('bot-response-policy-section')).toBeNull()
      expect(screen.queryByTestId('tool-checkbox-search_knowledge_base')).toBeNull()
      expect(screen.queryByTestId('tool-checkbox-read_knowledge_base_document')).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // 6. Top Breadcrumb Removal & Workspace Header Structure
  // ---------------------------------------------------------------------------
  describe('6. Top Breadcrumb Removal & Workspace Header', () => {
    it.each(['overview', 'activity', 'settings'] as const)(
      'does not render top breadcrumb navigation on %s view while keeping workspace header and content',
      async (tab) => {
        window.location.hash = `#/knowledge-bases/${activeKb1.id}/${tab}`
        render(<App />)

        await waitFor(() => {
          expect(screen.getByTestId('workspace-title')).toBeTruthy()
        })

        expect(screen.queryByTestId('workspace-breadcrumbs')).toBeNull()
        expect(screen.queryByTestId('breadcrumb-link-kbs')).toBeNull()
        expect(screen.queryByTestId('breadcrumb-link-workspace')).toBeNull()
        expect(screen.queryByTestId('breadcrumb-current-tab')).toBeNull()
        expect(screen.getByTestId('workspace-description').textContent).toBe(activeKb1.description)
        expect(document.querySelector('main.workspace-content')).toBeTruthy()
      }
    )

    it('removes outer workspace header and breadcrumbs on canvas view for full-page canvas layout', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/canvas`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })

      expect(screen.queryByTestId('workspace-breadcrumbs')).toBeNull()
      expect(screen.queryByTestId('workspace-title')).toBeNull()
      expect(screen.queryByTestId('workspace-description')).toBeNull()
      expect(document.querySelector('.workspace-container.is-canvas-tab')).toBeTruthy()
    })
  })

  // ---------------------------------------------------------------------------
  // 7. Sidebar Recents & Workspace Switching
  // ---------------------------------------------------------------------------
  describe('7. Sidebar Recents & Workspace Switching', () => {
    it('shows non-archived knowledge bases in Recents list without active highlight when no workspace is active', async () => {
      window.location.hash = '#/activity'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId(`sidebar-recent-kb-${activeKb1.id}`)).toBeTruthy()
      })

      expect(screen.getByTestId(`sidebar-recent-kb-${activeKb1.id}`).className).not.toContain(
        'active'
      )
      expect(screen.getByTestId(`sidebar-recent-kb-${activeKb2.id}`).className).not.toContain(
        'active'
      )
      expect(screen.queryByTestId(`sidebar-recent-kb-${archivedKb.id}`)).toBeNull()
    })

    it('shows active knowledge base highlighted in Recents list when workspace is active', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/overview`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId(`sidebar-recent-kb-${activeKb1.id}`).className).toContain(
          'active'
        )
        expect(screen.getByTestId(`sidebar-recent-kb-${activeKb2.id}`).className).not.toContain(
          'active'
        )
      })
    })

    it('allows switching workspace directly via the sidebar Recents list', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/overview`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId(`sidebar-recent-kb-${activeKb1.id}`)).toBeTruthy()
      })

      // Non-archived KBs are listed; archived KB is not
      expect(screen.getByTestId(`sidebar-recent-kb-${activeKb2.id}`)).toBeTruthy()
      expect(screen.queryByTestId(`sidebar-recent-kb-${archivedKb.id}`)).toBeNull()

      // Switch to KB 2
      fireEvent.click(screen.getByTestId(`sidebar-recent-kb-${activeKb2.id}`))

      await waitFor(() => {
        expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb2.id}/canvas`)
      })

      expect(localStorage.getItem(ACTIVE_KB_STORAGE_KEY)).toBe(activeKb2.id)
      expect(screen.getByTestId('canvas-kb-title').textContent).toBe(activeKb2.name)
    })

    it('switches between Canvas and Bots pages using the Bots and Canvas buttons', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/canvas`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('canvas-bots-btn')).toBeTruthy()
      })

      // Click Bots button on Canvas -> redirects to overview when 0 bots exist
      fireEvent.click(screen.getByTestId('canvas-bots-btn'))

      await waitFor(() => {
        expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb1.id}/overview`)
      })
    })

    it('switches from Bot Conversations rail back to Canvas using the Canvas button', async () => {
      window.location.hash = `#/knowledge-bases/${activeKb1.id}/bots/11111111-1111-4111-8111-111111111111/conversations`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId('chat-bots-panel-canvas-btn')).toBeTruthy()
      })

      fireEvent.click(screen.getByTestId('chat-bots-panel-canvas-btn'))

      await waitFor(() => {
        expect(screen.getByTestId('workspace-canvas-tab')).toBeTruthy()
      })
      expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb1.id}/canvas`)
    })

    it('renders lineage colors and compact info in the Bot Conversations rail', async () => {
      const parentBotId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const childBotId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

      saveCanvasBotColors(activeKb1.id, {
        [parentBotId]: '#10b981',
        [childBotId]: '#f43f5e'
      })

      Object.defineProperty(window, 'api', {
        value: {
          knowledgeBases: mockApi.api,
          bots: {
            activateWorkspace: vi.fn(async () => undefined),
            deactivateWorkspace: vi.fn(async () => undefined),
            list: vi.fn(async () => [
              {
                id: parentBotId,
                knowledgeBaseId: activeKb1.id,
                providerConnectionId: null,
                parentBotId: null,
                name: 'hr',
                description: 'HR policy specialist',
                systemPrompt: '',
                modelId: 'openai/gpt-oss-120b',
                status: 'active',
                responsePolicy: 'strict_kb_only',
                fileAccessMode: 'all_kb_documents',
                enabledTools: [],
                createdAt: 1700000000000,
                updatedAt: 1700000000000
              },
              {
                id: childBotId,
                knowledgeBaseId: activeKb1.id,
                providerConnectionId: null,
                parentBotId,
                name: 'hr branch',
                description: 'Benefits branch',
                systemPrompt: '',
                modelId: 'anthropic/claude-sonnet-4',
                status: 'active',
                responsePolicy: 'strict_kb_only',
                fileAccessMode: 'selected_documents',
                enabledTools: [],
                createdAt: 1700000001000,
                updatedAt: 1700000001000
              }
            ])
          }
        },
        writable: true,
        configurable: true
      })

      window.location.hash = `#/knowledge-bases/${activeKb1.id}/bots/${parentBotId}/conversations`
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId(`chat-panel-bot-${parentBotId}`)).toBeTruthy()
        expect(screen.getByTestId(`chat-panel-bot-${childBotId}`)).toBeTruthy()
      })

      const parentBtn = screen.getByTestId(`chat-panel-bot-${parentBotId}`)
      const parentAvatar = parentBtn.querySelector('.kb-bot-rail-avatar') as HTMLElement
      expect(parentAvatar.style.border).toContain('rgb(16, 185, 129)')
      expect(screen.queryByTestId(`chat-panel-bot-lineage-dot-${parentBotId}`)).toBeNull()
      expect(screen.getByTestId(`chat-panel-bot-meta-${parentBotId}`).textContent).toBe(
        'gpt-oss-120b'
      )

      const childBtn = screen.getByTestId(`chat-panel-bot-${childBotId}`)
      const childAvatar = childBtn.querySelector('.kb-bot-rail-avatar') as HTMLElement
      expect(childAvatar.style.border).toContain('rgb(244, 63, 94)')
      const childDot = screen.getByTestId(`chat-panel-bot-lineage-dot-${childBotId}`) as HTMLElement
      expect(childDot.style.backgroundColor).toBe('rgb(16, 185, 129)')
      expect(screen.getByTestId(`chat-panel-bot-meta-${childBotId}`).textContent).toBe(
        'claude-sonnet-4 · Branch · Selected docs'
      )
    })

    it('opens Project Search modal from the sidebar search icon and navigates to a matching project', async () => {
      window.location.hash = '#/activity'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByLabelText('Search')).toBeTruthy()
      })

      fireEvent.click(screen.getByLabelText('Search'))

      const input = await screen.findByTestId('project-search-input')
      fireEvent.change(input, { target: { value: 'Engineering' } })

      await waitFor(() => {
        expect(screen.getByTestId(`project-search-item-${activeKb2.id}`)).toBeTruthy()
        expect(screen.queryByTestId(`project-search-item-${activeKb1.id}`)).toBeNull()
      })

      fireEvent.click(screen.getByTestId(`project-search-item-${activeKb2.id}`))

      await waitFor(() => {
        expect(window.location.hash).toBe(`#/knowledge-bases/${activeKb2.id}/canvas`)
      })
    })
  })

  // ---------------------------------------------------------------------------
  // 8. Active Selection Persistence
  // ---------------------------------------------------------------------------
  describe('8. Active Workspace Persistence', () => {
    it('persists selected workspace across re-renders and highlights it in Recents', async () => {
      localStorage.setItem(ACTIVE_KB_STORAGE_KEY, activeKb2.id)
      window.location.hash = '#/activity'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId(`sidebar-recent-kb-${activeKb2.id}`)).toBeTruthy()
      })

      expect(screen.getByTestId(`sidebar-recent-kb-${activeKb2.id}`).className).toContain('active')
    })

    it('ignores archived workspace stored in localStorage and does not highlight archived KB', async () => {
      localStorage.setItem(ACTIVE_KB_STORAGE_KEY, archivedKb.id)
      window.location.hash = '#/activity'
      render(<App />)

      await waitFor(() => {
        expect(screen.getByTestId(`sidebar-recent-kb-${activeKb1.id}`)).toBeTruthy()
      })

      expect(screen.queryByTestId(`sidebar-recent-kb-${archivedKb.id}`)).toBeNull()
      expect(localStorage.getItem(ACTIVE_KB_STORAGE_KEY)).toBeNull()
    })
  })
})
