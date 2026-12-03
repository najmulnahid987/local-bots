// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { KnowledgeBaseRecentActivity } from './KnowledgeBaseRecentActivity'
import type { KnowledgeBaseActivityItemDto } from '../../../../shared/knowledge-bases'

describe('Renderer Component: KnowledgeBaseRecentActivity (Phase 4 Step 4.6C)', () => {
  afterEach(() => {
    cleanup()
  })

  it('1. renders empty activity placeholder when array is empty', () => {
    render(<KnowledgeBaseRecentActivity activity={[]} />)

    expect(screen.getByTestId('activity-empty-state')).toBeDefined()
    expect(screen.getByText('No recent workspace activity.')).toBeDefined()
    expect(screen.queryByTestId('activity-list')).toBeNull()
  })

  it('2. renders all 6 supported event types with human-readable type labels', () => {
    const activityItems: KnowledgeBaseActivityItemDto[] = [
      {
        id: 'act-1',
        type: 'bot_created',
        title: 'Customer Support Bot',
        timestamp: 1700000000000,
        status: 'active'
      },
      {
        id: 'act-2',
        type: 'bot_updated',
        title: 'Sales Assistant',
        timestamp: 1700000010000,
        status: 'active'
      },
      {
        id: 'act-3',
        type: 'document_registered',
        title: 'whitepaper.pdf',
        detail: 'PDF source registered',
        timestamp: 1700000020000,
        status: 'queued'
      },
      {
        id: 'act-4',
        type: 'document_indexed',
        title: 'handbook.md',
        detail: 'Indexing complete',
        timestamp: 1700000030000,
        status: 'ready'
      },
      {
        id: 'act-5',
        type: 'document_failed',
        title: 'corrupt.pdf',
        detail: 'Failed to extract text',
        timestamp: 1700000040000,
        status: 'failed'
      },
      {
        id: 'act-6',
        type: 'agent_run',
        title: 'Run with Customer Support Bot',
        detail: 'Completed task successfully',
        timestamp: 1700000050000,
        status: 'completed'
      }
    ]

    render(<KnowledgeBaseRecentActivity activity={activityItems} />)

    expect(screen.getByTestId('activity-list')).toBeDefined()
    expect(screen.getByText('Bot created')).toBeDefined()
    expect(screen.getByText('Bot updated')).toBeDefined()
    expect(screen.getByText('Document registered')).toBeDefined()
    expect(screen.getByText('Document indexed')).toBeDefined()
    expect(screen.getByText('Document processing failed')).toBeDefined()
    expect(screen.getByText('AI agent execution')).toBeDefined()

    expect(screen.getByText('Customer Support Bot')).toBeDefined()
    expect(screen.getByText('whitepaper.pdf')).toBeDefined()
    expect(screen.getByText('handbook.md')).toBeDefined()
  })

  it('3. safely redacts filesystem paths from activity detail', () => {
    const sensitiveActivity: KnowledgeBaseActivityItemDto[] = [
      {
        id: 'act-leak',
        type: 'document_failed',
        title: 'secret.pdf',
        detail: 'Parser error reading /Users/admin/documents/secret.pdf: invalid trailer',
        timestamp: 1700000000000,
        status: 'failed'
      }
    ]

    render(<KnowledgeBaseRecentActivity activity={sensitiveActivity} />)

    const detailEl = screen.getByText(/Parser error reading/i)
    expect(detailEl.textContent).toContain('[REDACTED_PATH]')
    expect(detailEl.textContent).not.toContain('/Users/admin')
  })

  it('4. displays status badges when status is provided', () => {
    const activityWithStatus: KnowledgeBaseActivityItemDto[] = [
      {
        id: 'act-status',
        type: 'document_indexed',
        title: 'guide.md',
        timestamp: 1700000000000,
        status: 'ready'
      }
    ]

    render(<KnowledgeBaseRecentActivity activity={activityWithStatus} />)

    const badge = screen.getByTestId('activity-status-ready')
    expect(badge.textContent).toBe('ready')
    expect(badge.className).toContain('status-ready')
  })

  it('5. opens popup menu on document items with Preview, Reindex, and Delete actions', () => {
    const onPreview = vi.fn()
    const onReindex = vi.fn()
    const onDelete = vi.fn()

    const items: KnowledgeBaseActivityItemDto[] = [
      {
        id: 'bot-1',
        type: 'bot_created',
        title: 'Helper Bot',
        timestamp: 1700000000000,
        status: 'active'
      },
      {
        id: 'doc-123:indexed',
        type: 'document_indexed',
        title: 'architecture.pdf',
        timestamp: 1700000010000,
        status: 'ready'
      }
    ]

    render(
      <KnowledgeBaseRecentActivity
        activity={items}
        onPreviewDocument={onPreview}
        onReindexDocument={onReindex}
        onDeleteDocument={onDelete}
      />
    )

    // Non-document items should not have the ... menu
    expect(screen.queryByTestId('activity-menu-btn-bot-1')).toBeNull()

    // Document item has ... button
    const menuBtn = screen.getByTestId('activity-menu-btn-doc-123:indexed')
    fireEvent.click(menuBtn)

    const menu = screen.getByTestId('activity-menu-doc-123:indexed')
    expect(menu).toBeDefined()

    // Preview
    fireEvent.click(screen.getByTestId('activity-action-preview-doc-123:indexed'))
    expect(onPreview).toHaveBeenCalledWith('doc-123')

    // Reopen & Reindex
    fireEvent.click(menuBtn)
    fireEvent.click(screen.getByTestId('activity-action-reindex-doc-123:indexed'))
    expect(onReindex).toHaveBeenCalledWith('doc-123')

    // Reopen & Delete
    fireEvent.click(menuBtn)
    fireEvent.click(screen.getByTestId('activity-action-delete-doc-123:indexed'))
    expect(onDelete).toHaveBeenCalledWith('doc-123', 'architecture.pdf')
  })

  it('6. opens popup menu on bot items with Memories, Edit, Archive, and Delete actions', () => {
    const onBotMemories = vi.fn()
    const onEditBot = vi.fn()
    const onArchiveBot = vi.fn()
    const onDeleteBot = vi.fn()

    const items: KnowledgeBaseActivityItemDto[] = [
      {
        id: 'bot-42:updated',
        type: 'bot_updated',
        title: 'Architecture Reviewer',
        timestamp: 1700000000000,
        status: 'active'
      },
      {
        id: 'run-1',
        type: 'agent_run',
        title: 'Run task',
        timestamp: 1700000010000,
        status: 'completed'
      }
    ]

    render(
      <KnowledgeBaseRecentActivity
        activity={items}
        onBotMemories={onBotMemories}
        onEditBot={onEditBot}
        onArchiveBot={onArchiveBot}
        onDeleteBot={onDeleteBot}
      />
    )

    // agent_run has no ... menu
    expect(screen.queryByTestId('activity-menu-btn-run-1')).toBeNull()

    const menuBtn = screen.getByTestId('activity-menu-btn-bot-42:updated')
    fireEvent.click(menuBtn)
    expect(screen.getByTestId('activity-menu-bot-42:updated')).toBeDefined()

    // Memories
    fireEvent.click(screen.getByTestId('activity-action-memories-bot-42:updated'))
    expect(onBotMemories).toHaveBeenCalledWith('bot-42')

    // Edit
    fireEvent.click(menuBtn)
    fireEvent.click(screen.getByTestId('activity-action-edit-bot-42:updated'))
    expect(onEditBot).toHaveBeenCalledWith('bot-42')

    // Archive
    fireEvent.click(menuBtn)
    fireEvent.click(screen.getByTestId('activity-action-archive-bot-42:updated'))
    expect(onArchiveBot).toHaveBeenCalledWith('bot-42')

    // Delete
    fireEvent.click(menuBtn)
    fireEvent.click(screen.getByTestId('activity-action-delete-bot-bot-42:updated'))
    expect(onDeleteBot).toHaveBeenCalledWith('bot-42')
  })

  it('7. clicking a Bot row invokes onSelectBot without triggering when clicking menu button', () => {
    const onSelectBot = vi.fn()
    const onEditBot = vi.fn()

    const items: KnowledgeBaseActivityItemDto[] = [
      {
        id: 'bot-99',
        type: 'bot_created',
        title: 'nazmul',
        detail: 'gemini-3.8-flash',
        timestamp: 1700000000000,
        status: 'active'
      }
    ]

    render(
      <KnowledgeBaseRecentActivity
        activity={items}
        onSelectBot={onSelectBot}
        onEditBot={onEditBot}
      />
    )

    fireEvent.click(screen.getByTestId('activity-menu-btn-bot-99'))
    expect(onSelectBot).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('activity-item-bot-99'))
    expect(onSelectBot).toHaveBeenCalledWith('bot-99')
  })
})
