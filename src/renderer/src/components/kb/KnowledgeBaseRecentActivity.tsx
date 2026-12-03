import { ReactElement, useEffect, useRef, useState } from 'react'
import {
  Bot,
  FileText,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Clock,
  Activity,
  MoreHorizontal,
  Eye,
  RotateCw,
  Trash2,
  Brain,
  Pencil,
  Archive,
  ArchiveRestore
} from 'lucide-react'
import type {
  KnowledgeBaseActivityItemDto,
  KnowledgeBaseActivityType
} from '../../../../shared/knowledge-bases'

export interface KnowledgeBaseRecentActivityProps {
  readonly activity: readonly KnowledgeBaseActivityItemDto[]
  readonly onPreviewDocument?: (sourceId: string) => void
  readonly onReindexDocument?: (sourceId: string) => void
  readonly onDeleteDocument?: (sourceId: string, title: string) => void
  readonly reindexingId?: string | null
  readonly deletingId?: string | null
  readonly onSelectBot?: (botId: string) => void
  readonly onBotMemories?: (botId: string) => void
  readonly onEditBot?: (botId: string) => void
  readonly onArchiveBot?: (botId: string) => void
  readonly onUnarchiveBot?: (botId: string) => void
  readonly onDeleteBot?: (botId: string) => void
}

function extractDocumentSourceId(item: KnowledgeBaseActivityItemDto): string | null {
  if (
    item.type !== 'document_registered' &&
    item.type !== 'document_indexed' &&
    item.type !== 'document_failed'
  ) {
    return null
  }
  return item.id.replace(/:(indexed|failed)$/, '')
}

function extractBotId(item: KnowledgeBaseActivityItemDto): string | null {
  if (item.type !== 'bot_created' && item.type !== 'bot_updated') {
    return null
  }
  return item.id.replace(/:updated$/, '')
}

interface ActivityMeta {
  readonly icon: ReactElement
  readonly typeLabel: string
  readonly iconClassName: string
}

function getActivityMeta(type: KnowledgeBaseActivityType): ActivityMeta {
  switch (type) {
    case 'bot_created':
      return {
        icon: <Bot size={16} aria-hidden="true" />,
        typeLabel: 'Bot created',
        iconClassName: 'activity-icon-bot'
      }
    case 'bot_updated':
      return {
        icon: <Bot size={16} aria-hidden="true" />,
        typeLabel: 'Bot updated',
        iconClassName: 'activity-icon-bot'
      }
    case 'document_registered':
      return {
        icon: <FileText size={16} aria-hidden="true" />,
        typeLabel: 'Document registered',
        iconClassName: 'activity-icon-doc'
      }
    case 'document_indexed':
      return {
        icon: <CheckCircle2 size={16} aria-hidden="true" />,
        typeLabel: 'Document indexed',
        iconClassName: 'activity-icon-success'
      }
    case 'document_failed':
      return {
        icon: <AlertCircle size={16} aria-hidden="true" />,
        typeLabel: 'Document processing failed',
        iconClassName: 'activity-icon-error'
      }
    case 'agent_run':
      return {
        icon: <Sparkles size={16} aria-hidden="true" />,
        typeLabel: 'AI agent execution',
        iconClassName: 'activity-icon-agent'
      }
    default:
      return {
        icon: <Activity size={16} aria-hidden="true" />,
        typeLabel: 'Activity',
        iconClassName: 'activity-icon-default'
      }
  }
}

function formatActivityTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return String(timestamp)
  }
}

function sanitizeDetail(detail?: string): string | undefined {
  if (!detail) return undefined
  return detail.replace(/([A-Z]:\\[^:\s]+|\/[^:\s]+)/gi, '[REDACTED_PATH]')
}

export function KnowledgeBaseRecentActivity({
  activity,
  onPreviewDocument,
  onReindexDocument,
  onDeleteDocument,
  reindexingId = null,
  deletingId = null,
  onSelectBot,
  onBotMemories,
  onEditBot,
  onArchiveBot,
  onUnarchiveBot,
  onDeleteBot
}: KnowledgeBaseRecentActivityProps): ReactElement {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const menuContainerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!openMenuId) return

    const handleMouseDown = (event: MouseEvent): void => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenuId(null)
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpenMenuId(null)
      }
    }

    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [openMenuId])

  if (!activity || activity.length === 0) {
    return (
      <div className="overview-activity-empty" data-testid="activity-empty-state">
        <Activity
          size={24}
          className="text-secondary"
          style={{ opacity: 0.5, marginBottom: '6px' }}
          aria-hidden="true"
        />
        <p>No recent workspace activity.</p>
      </div>
    )
  }

  const hasDocActions = Boolean(onPreviewDocument || onReindexDocument || onDeleteDocument)
  const hasBotActions = Boolean(
    onBotMemories || onEditBot || onArchiveBot || onUnarchiveBot || onDeleteBot
  )

  return (
    <ul className="overview-activity-list" data-testid="activity-list">
      {activity.map((item) => {
        const meta = getActivityMeta(item.type)
        const formattedTime = formatActivityTime(item.timestamp)
        const safeDetail = sanitizeDetail(item.detail)
        const sourceId = hasDocActions ? extractDocumentSourceId(item) : null
        const rawBotId = extractBotId(item)
        const botId = hasBotActions ? rawBotId : null
        const clickableBotId = onSelectBot && rawBotId ? rawBotId : null
        const isMenuOpen = openMenuId === item.id
        const isBusy = Boolean(
          sourceId && (reindexingId === sourceId || deletingId === sourceId)
        )
        const isArchivedBot = item.status === 'archived'

        return (
          <li
            key={item.id}
            className={`overview-activity-item ${clickableBotId ? 'is-clickable' : ''} ${isMenuOpen ? 'is-menu-open' : ''}`}
            data-testid={`activity-item-${item.id}`}
            onClick={
              clickableBotId
                ? (e) => {
                  if ((e.target as HTMLElement).closest('.overview-activity-actions')) return
                  onSelectBot?.(clickableBotId)
                }
                : undefined
            }
          >
            <div className={`overview-activity-icon ${meta.iconClassName}`}>{meta.icon}</div>
            <div className="overview-activity-content">
              <div className="overview-activity-top-row">
                <span className="overview-activity-type">{meta.typeLabel}</span>
                <time
                  className="overview-activity-time"
                  dateTime={new Date(item.timestamp).toISOString()}
                >
                  <Clock size={11} aria-hidden="true" />
                  {formattedTime}
                </time>
              </div>
              <div className="overview-activity-title" title={item.title}>
                {item.title}
              </div>
              {safeDetail && (
                <div className="overview-activity-detail" title={safeDetail}>
                  {safeDetail}
                </div>
              )}
            </div>
            {item.status && (
              <span
                className={`overview-activity-status status-${item.status}`}
                data-testid={`activity-status-${item.status}`}
              >
                {item.status}
              </span>
            )}
            {sourceId && (
              <div
                className="overview-activity-actions"
                ref={isMenuOpen ? menuContainerRef : undefined}
              >
                <button
                  type="button"
                  className="overview-activity-menu-btn"
                  aria-label={`Actions for ${item.title}`}
                  aria-haspopup="menu"
                  aria-expanded={isMenuOpen}
                  title="Document actions"
                  data-testid={`activity-menu-btn-${item.id}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setOpenMenuId((prev) => (prev === item.id ? null : item.id))
                  }}
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
                {isMenuOpen && (
                  <div
                    className="overview-activity-menu"
                    role="menu"
                    aria-label={`Document actions for ${item.title}`}
                    data-testid={`activity-menu-${item.id}`}
                  >
                    {onPreviewDocument && (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item"
                        data-testid={`activity-action-preview-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onPreviewDocument(sourceId)
                        }}
                      >
                        <Eye size={14} aria-hidden="true" />
                        <span>Preview</span>
                      </button>
                    )}
                    {onReindexDocument && (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item"
                        disabled={isBusy}
                        data-testid={`activity-action-reindex-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onReindexDocument(sourceId)
                        }}
                      >
                        <RotateCw
                          size={14}
                          className={reindexingId === sourceId ? 'spinner' : undefined}
                          aria-hidden="true"
                        />
                        <span>{reindexingId === sourceId ? 'Reindexing...' : 'Reindex'}</span>
                      </button>
                    )}
                    {onDeleteDocument && (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item danger"
                        disabled={isBusy}
                        data-testid={`activity-action-delete-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onDeleteDocument(sourceId, item.title)
                        }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {botId && (
              <div
                className="overview-activity-actions"
                ref={isMenuOpen ? menuContainerRef : undefined}
              >
                <button
                  type="button"
                  className="overview-activity-menu-btn"
                  aria-label={`Actions for ${item.title}`}
                  aria-haspopup="menu"
                  aria-expanded={isMenuOpen}
                  title="Bot actions"
                  data-testid={`activity-menu-btn-${item.id}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setOpenMenuId((prev) => (prev === item.id ? null : item.id))
                  }}
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
                {isMenuOpen && (
                  <div
                    className="overview-activity-menu"
                    role="menu"
                    aria-label={`Bot actions for ${item.title}`}
                    data-testid={`activity-menu-${item.id}`}
                  >
                    {onBotMemories && (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item"
                        data-testid={`activity-action-memories-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onBotMemories(botId)
                        }}
                      >
                        <Brain size={14} aria-hidden="true" />
                        <span>Memories</span>
                      </button>
                    )}
                    {onEditBot && (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item"
                        data-testid={`activity-action-edit-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onEditBot(botId)
                        }}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    )}
                    {isArchivedBot && onUnarchiveBot ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item"
                        data-testid={`activity-action-unarchive-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onUnarchiveBot(botId)
                        }}
                      >
                        <ArchiveRestore size={14} aria-hidden="true" />
                        <span>Unarchive</span>
                      </button>
                    ) : (
                      onArchiveBot && (
                        <button
                          type="button"
                          role="menuitem"
                          className="overview-activity-menu-item"
                          data-testid={`activity-action-archive-${item.id}`}
                          onClick={() => {
                            setOpenMenuId(null)
                            onArchiveBot(botId)
                          }}
                        >
                          <Archive size={14} aria-hidden="true" />
                          <span>Archive</span>
                        </button>
                      )
                    )}
                    {onDeleteBot && (
                      <button
                        type="button"
                        role="menuitem"
                        className="overview-activity-menu-item danger"
                        data-testid={`activity-action-delete-bot-${item.id}`}
                        onClick={() => {
                          setOpenMenuId(null)
                          onDeleteBot(botId)
                        }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
