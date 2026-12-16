import { ReactElement, useEffect, useRef, useState } from 'react'
import { useParams, useLocation, useNavigate, Link, Outlet, Navigate } from 'react-router-dom'
import {
  FolderOpen,
  Check,
  AlertCircle,
  Loader2,
  ChevronRight,
  Plus,
  Network,
  ShieldAlert
} from 'lucide-react'
import { useKnowledgeBases } from '../../contexts/KnowledgeBaseContext'
import {
  BotSessionProviderIfMissing,
  useBotSessionActivity
} from '../../contexts/BotSessionContext'
import { useBots } from '../../hooks/useBots'
import { getBotInitials, loadCanvasBotColors } from './canvas/canvas-geometry'
import { CreateBotModal } from '../bots/CreateBotModal'
import type { BotDto } from '../../../../shared/bots'
import type { KnowledgeBaseDto } from '../../../../shared/knowledge-bases'

export interface WorkspaceOutletContext {
  readonly knowledgeBase: KnowledgeBaseDto
  readonly isWorkspaceActivated?: boolean
  readonly workspaceActivationError?: string | null
  readonly withoutKnowledgeBase?: boolean
}

interface WorkspaceBotRailItemProps {
  readonly item: BotDto
  readonly isSelected: boolean
  readonly botColor?: string
  readonly parentBotColor?: string
  readonly parentBotName?: string
  readonly onSelect: () => void
}

function formatShortModel(modelId: string): string {
  const parts = modelId.split('/')
  return parts[parts.length - 1] || modelId
}

function WorkspaceBotRailItem({
  item,
  isSelected,
  botColor,
  parentBotColor,
  parentBotName,
  onSelect
}: WorkspaceBotRailItemProps): ReactElement {
  const activity = useBotSessionActivity(item.id)
  const trimmedDesc = item.description.trim()
  const statusOrDesc = activity.needsApproval
    ? 'Approval needed'
    : activity.isWorking
      ? 'Working in background...'
      : trimmedDesc

  const shortModel = formatShortModel(item.modelId)
  const metaParts = [shortModel]
  if (item.parentBotId) {
    metaParts.push('Branch')
  }
  if (item.fileAccessMode === 'selected_documents') {
    metaParts.push('Selected docs')
  }
  const metaText = metaParts.join(' · ')

  const tooltipText = [
    item.name,
    item.modelId,
    parentBotName ? `Branched from ${parentBotName}` : null,
    trimmedDesc || null
  ]
    .filter(Boolean)
    .join(' — ')

  return (
    <button
      type="button"
      role="listitem"
      className={`kb-canvas-bot-item ${isSelected ? 'active' : ''} ${activity.isWorking ? 'is-working' : ''}`}
      style={isSelected && botColor ? { borderColor: botColor } : undefined}
      onClick={onSelect}
      title={tooltipText}
      data-testid={`chat-panel-bot-${item.id}`}
    >
      <span
        className="kb-canvas-bot-avatar kb-bot-rail-avatar"
        style={botColor ? { border: `2px solid ${botColor}` } : undefined}
        aria-hidden="true"
      >
        {getBotInitials(item.name)}
        {item.parentBotId && parentBotColor && (
          <span
            className="kb-bot-rail-lineage-dot"
            style={{ backgroundColor: parentBotColor }}
            data-testid={`chat-panel-bot-lineage-dot-${item.id}`}
          />
        )}
      </span>
      <span className="kb-canvas-bot-copy">
        <strong>{item.name}</strong>
        {statusOrDesc && <small>{statusOrDesc}</small>}
        <span className="kb-bot-rail-meta" data-testid={`chat-panel-bot-meta-${item.id}`}>
          {metaText}
        </span>
      </span>
      {activity.needsApproval ? (
        <ShieldAlert
          size={14}
          className="kb-bot-rail-status-icon is-approval"
          aria-label={`${item.name} needs approval`}
          data-testid={`chat-panel-bot-approval-${item.id}`}
        />
      ) : activity.isWorking ? (
        <Loader2
          size={14}
          className="spinner kb-bot-rail-status-icon is-working"
          aria-label={`${item.name} is working in background`}
          data-testid={`chat-panel-bot-busy-${item.id}`}
        />
      ) : (
        <ChevronRight size={15} className="chevron" aria-hidden="true" />
      )}
    </button>
  )
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function KnowledgeBaseWorkspaceLayout(): ReactElement {
  const { kbId, botId } = useParams<{ kbId: string; botId?: string }>()
  const location = useLocation()
  const navigate = useNavigate()

  const {
    knowledgeBases,
    activeKnowledgeBaseId,
    selectKnowledgeBase,
    isWithoutKnowledgeBase,
    loading,
    initialized,
    refresh
  } = useKnowledgeBases()

  const attemptedRefreshRef = useRef<boolean>(false)

  // 1. UUID Format Validation Guard
  const isValidUuid = Boolean(kbId && UUID_REGEX.test(kbId))

  // Find KB in authoritative context collection
  const kb = isValidUuid ? knowledgeBases.find((item) => item.id === kbId) : undefined
  const withoutKnowledgeBase = kb ? isWithoutKnowledgeBase(kb.id) : false

  // Attempt refresh if initialized but KB not found in memory (e.g. freshly created or deleted)
  useEffect(() => {
    if (isValidUuid && initialized && !kb && !attemptedRefreshRef.current) {
      attemptedRefreshRef.current = true
      void refresh()
    }
  }, [isValidUuid, initialized, kb, refresh])

  // Synchronize active workspace when valid and not archived
  useEffect(() => {
    if (kb && kb.archivedAt === null && activeKnowledgeBaseId !== kb.id) {
      selectKnowledgeBase(kb.id)
    }
  }, [kb, activeKnowledgeBaseId, selectKnowledgeBase])

  const [activatedKbId, setActivatedKbId] = useState<string | null>(null)
  const [workspaceActivationError, setWorkspaceActivationError] = useState<string | null>(null)

  const isWorkspaceActivated = Boolean(kb && kb.archivedAt === null && activatedKbId === kb.id)
  const segmentsForBots = location.pathname.split('/').filter(Boolean)
  const kbSegIdx = kb ? segmentsForBots.indexOf(kb.id) : -1
  const isBotConversationsRoute =
    Boolean(botId) && kbSegIdx !== -1 && segmentsForBots[kbSegIdx + 1] === 'bots'

  const {
    bots: kbBots,
    createBot,
    refresh: refreshBots
  } = useBots({
    status: 'active',
    enabled: Boolean(
      kb && kb.archivedAt === null && isWorkspaceActivated && isBotConversationsRoute
    )
  })
  const [isCreateBotOpen, setIsCreateBotOpen] = useState<boolean>(false)
  const [botColors, setBotColors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!kb) {
      setBotColors({})
      return
    }
    setBotColors(loadCanvasBotColors(kb.id))
  }, [kb, kbBots])

  // Synchronize authoritative active workspace context in Main process
  useEffect(() => {
    if (!kb || kb.archivedAt !== null) {
      return
    }

    let isCancelled = false

    const activate = async (): Promise<void> => {
      try {
        if (window.api?.bots?.activateWorkspace) {
          await window.api.bots.activateWorkspace(kb.id)
        } else if (window.api?.knowledgeBases?.activateWorkspace) {
          await window.api.knowledgeBases.activateWorkspace(kb.id)
        }
        if (!isCancelled) {
          setActivatedKbId(kb.id)
          setWorkspaceActivationError(null)
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          const msg = err instanceof Error ? err.message : 'Failed to activate workspace.'
          console.error('Failed to activate workspace context in main process:', err)
          setWorkspaceActivationError(msg)
          setActivatedKbId(null)
        }
      }
    }

    void activate()

    return () => {
      isCancelled = true
      setActivatedKbId(null)
      try {
        if (window.api?.bots?.deactivateWorkspace) {
          void window.api.bots.deactivateWorkspace().catch(() => {})
        } else if (window.api?.knowledgeBases?.deactivateWorkspace) {
          void window.api.knowledgeBases.deactivateWorkspace().catch(() => {})
        }
      } catch {
        // Ignore deactivation errors on unmount
      }
    }
  }, [kb])

  // Handle invalid UUID
  if (!isValidUuid) {
    return (
      <div className="workspace-container" data-testid="workspace-invalid-uuid">
        <div className="section-alert section-alert-error" role="alert">
          <AlertCircle size={20} className="inline-icon text-danger" aria-hidden="true" />
          <div className="alert-body">
            <strong>Invalid Workspace Identifier</strong>
            <span>The identifier &ldquo;{kbId}&rdquo; is not a valid UUID format.</span>
            <Link
              to="/knowledge-bases"
              className="btn btn-secondary btn-sm"
              style={{ marginTop: '8px', alignSelf: 'flex-start' }}
              data-testid="btn-invalid-uuid-return"
            >
              Return to Knowledge Bases
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // Handle context loading
  if (loading && !initialized) {
    return (
      <div className="workspace-container" data-testid="workspace-loading-state">
        <div className="section-loading-state" role="status">
          <Loader2 size={24} className="spinner inline-icon text-accent" aria-hidden="true" />
          <span>Loading workspace...</span>
        </div>
      </div>
    )
  }

  // Handle missing or deleted KB (after refresh attempt)
  if (!kb) {
    return (
      <div className="workspace-container" data-testid="workspace-not-found">
        <section className="empty-state-section" aria-label="Workspace Not Found">
          <div className="empty-state-card">
            <FolderOpen
              size={48}
              style={{ color: '#94a3b8', margin: '0 auto 12px auto' }}
              aria-hidden="true"
            />
            <h2 className="empty-state-heading">Workspace Not Found</h2>
            <p className="empty-state-text">
              The requested Knowledge Base does not exist or may have been deleted.
            </p>
            <div className="empty-state-actions">
              <Link to="/knowledge-bases" className="btn btn-primary" data-testid="btn-return-kbs">
                Return to Knowledge Bases
              </Link>
            </div>
          </div>
        </section>
      </div>
    )
  }

  // Handle archived KB: Archived KBs cannot be active workspaces
  if (kb.archivedAt !== null) {
    return (
      <Navigate
        to="/knowledge-bases"
        replace
        state={{
          archivedNotice: `Knowledge Base "${kb.name}" is archived and must be restored before opening.`
        }}
      />
    )
  }

  // Determine whether the Canvas view is currently active
  const segments = location.pathname.split('/').filter(Boolean)
  const tabIndex = segments.indexOf(kb.id)
  const currentTabSegment =
    tabIndex !== -1 && segments[tabIndex + 1] ? segments[tabIndex + 1] : 'canvas'
  const isCanvasTab = currentTabSegment === 'canvas'

  const workspaceBody = (
    <div
      className={`workspace-container ${isCanvasTab ? 'is-canvas-tab' : ''}`}
      data-testid={`workspace-${kb.id}`}
    >
      {/* Workspace Header (omitted on Canvas so Canvas fills the whole page) */}
      {!isCanvasTab && (
        <header className="workspace-header">
          <div className="workspace-header-title-row">
            <div className="workspace-title-group">
              <h1 className="workspace-title" data-testid="workspace-title">
                {kb.name}
              </h1>
              <div className="kb-card-badges">
                <span
                  className="status-badge status-badge-active"
                  data-testid="workspace-badge-active"
                >
                  Active
                </span>
                <span
                  className="status-badge status-badge-active"
                  data-testid="workspace-badge-current"
                >
                  <Check size={12} className="inline-icon" aria-hidden="true" /> Current Workspace
                </span>
              </div>
            </div>
          </div>

          {kb.description && (
            <p className="workspace-description" data-testid="workspace-description">
              {kb.description}
            </p>
          )}
        </header>
      )}

      {/* Main Tab Content */}
      <main className="workspace-content" tabIndex={-1}>
        <Outlet
          context={{
            knowledgeBase: kb,
            isWorkspaceActivated,
            workspaceActivationError,
            withoutKnowledgeBase
          }}
        />
      </main>
    </div>
  )

  if (!isBotConversationsRoute) {
    return <BotSessionProviderIfMissing>{workspaceBody}</BotSessionProviderIfMissing>
  }

  return (
    <BotSessionProviderIfMissing>
      <div className="kb-workspace-with-rail" data-testid="workspace-with-bots-rail">
        <aside
          className="kb-workspace-bots-rail"
          aria-label="Bots in this Knowledge Base"
          data-testid="chat-bots-panel"
        >
          <div className="kb-workspace-bots-rail-top">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => navigate(`/knowledge-bases/${kb.id}/canvas`)}
              data-testid="chat-bots-panel-canvas-btn"
            >
              <Network size={13} className="inline-icon" aria-hidden="true" />
              <span>Canvas</span>
            </button>
            <button
              type="button"
              className="kb-workspace-bots-rail-add-btn"
              onClick={() => setIsCreateBotOpen(true)}
              aria-label="Create Bot"
              title="Create Bot"
              data-testid="chat-bots-panel-create-btn"
            >
              <Plus size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="kb-canvas-bot-list kb-workspace-bots-rail-list" role="list">
            {kbBots.length === 0 ? (
              <div className="empty-note" style={{ padding: '16px 12px' }}>
                No active Bots in this Knowledge Base.
              </div>
            ) : (
              (() => {
                const botNameById = new Map(kbBots.map((b) => [b.id, b.name]))
                return kbBots.map((item) => (
                  <WorkspaceBotRailItem
                    key={item.id}
                    item={item}
                    isSelected={item.id === botId}
                    botColor={botColors[item.id]}
                    parentBotColor={item.parentBotId ? botColors[item.parentBotId] : undefined}
                    parentBotName={item.parentBotId ? botNameById.get(item.parentBotId) : undefined}
                    onSelect={() => {
                      if (item.id !== botId) {
                        navigate(`/knowledge-bases/${kb.id}/bots/${item.id}/conversations`)
                      }
                    }}
                  />
                ))
              })()
            )}
          </div>
        </aside>

        {workspaceBody}

        <CreateBotModal
          isOpen={isCreateBotOpen}
          onClose={() => setIsCreateBotOpen(false)}
          createBotFn={createBot}
          knowledgeBaseName={kb.name}
          withoutKnowledgeBase={withoutKnowledgeBase}
          onSuccess={(created) => {
            void refreshBots()
            navigate(`/knowledge-bases/${kb.id}/bots/${created.id}/conversations`)
          }}
        />
      </div>
    </BotSessionProviderIfMissing>
  )
}
