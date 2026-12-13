import { ReactElement, useMemo, useState } from 'react'
import { Star, Trash2, X } from 'lucide-react'
import type { BotDto, BotFileConnectionRole } from '../../../../../shared/bots'
import type {
  BotFileConnectionDto,
  ConnectBotFileRequest,
  DisconnectBotFileRequest,
  UpdateBotFileConnectionRoleRequest
} from '../../../../../shared/bot-files'
import type { KnowledgeSourceDto } from '../../../../../shared/knowledge-documents'

export interface CanvasSelectedFileCardProps {
  readonly doc: KnowledgeSourceDto
  readonly bots: readonly BotDto[]
  readonly connections: readonly BotFileConnectionDto[]
  readonly isMutating?: boolean
  readonly error?: string | null
  readonly onClearError?: () => void
  readonly onClose: () => void
  readonly onSelectBot: (bot: BotDto) => void
  readonly onConnectFile?: (request: ConnectBotFileRequest) => Promise<unknown>
  readonly onDisconnectFile?: (request: DisconnectBotFileRequest) => Promise<unknown>
  readonly onUpdateConnectionRole?: (
    request: UpdateBotFileConnectionRoleRequest
  ) => Promise<unknown>
  readonly anchorX?: number
  readonly anchorY?: number
  readonly viewportWidth?: number
  readonly viewportHeight?: number
}

const POPUP_WIDTH = 264
const FILE_NODE_TOP_OFFSET = 30

/**
 * Minimal floating popup card anchored above a clicked File node on the Canvas.
 */
export function CanvasSelectedFileCard({
  doc,
  bots,
  connections,
  isMutating = false,
  error = null,
  onClearError,
  onClose,
  onSelectBot,
  onDisconnectFile,
  onUpdateConnectionRole,
  anchorX,
  anchorY,
  viewportWidth = 900,
  viewportHeight = 560
}: CanvasSelectedFileCardProps): ReactElement {
  const [localError, setLocalError] = useState<string | null>(null)
  const [prevDocId, setPrevDocId] = useState<string>(doc.id)
  if (doc.id !== prevDocId) {
    setPrevDocId(doc.id)
    setLocalError(null)
  }

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots])

  const visibleError = localError ?? error
  const extLabel = (doc.fileType || 'file').toUpperCase()

  const popupStyle = useMemo(() => {
    if (anchorX === undefined || anchorY === undefined) return undefined
    const safeW = Math.min(POPUP_WIDTH, Math.max(210, viewportWidth - 24))
    const left = Math.max(12, Math.min(anchorX - safeW / 2, viewportWidth - safeW - 12))
    const openBelow = anchorY < 170
    return openBelow
      ? {
          left: `${left.toFixed(1)}px`,
          top: `${Math.max(12, Math.min(anchorY + 34, viewportHeight - 160)).toFixed(1)}px`,
          width: `${safeW}px`
        }
      : {
          left: `${left.toFixed(1)}px`,
          bottom: `${Math.max(12, viewportHeight - (anchorY - FILE_NODE_TOP_OFFSET)).toFixed(1)}px`,
          width: `${safeW}px`
        }
  }, [anchorX, anchorY, viewportWidth, viewportHeight])

  const handleDisconnect = async (botId: string): Promise<void> => {
    if (!onDisconnectFile) return
    setLocalError(null)
    onClearError?.()
    try {
      await onDisconnectFile({ botId, sourceId: doc.id })
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to disconnect Bot from file.')
    }
  }

  const handleToggleRole = async (
    botId: string,
    currentRole: BotFileConnectionRole
  ): Promise<void> => {
    if (!onUpdateConnectionRole) return
    setLocalError(null)
    onClearError?.()
    try {
      await onUpdateConnectionRole({
        botId,
        sourceId: doc.id,
        connectionRole: currentRole === 'prioritized' ? 'standard' : 'prioritized'
      })
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to update connection role.')
    }
  }

  return (
    <section
      className="kb-canvas-panel kb-canvas-file-popup"
      style={popupStyle}
      role="dialog"
      aria-label={`${doc.originalFileName} details and connected Bots`}
      data-testid="canvas-selected-file-card"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <header className="kb-canvas-file-popup-head">
        <div className="kb-canvas-file-popup-title-group">
          <span className="kb-canvas-file-popup-ext" data-testid="canvas-selected-file-type">
            {extLabel}
          </span>
          <h3
            className="kb-canvas-file-popup-name"
            title={doc.originalFileName}
            data-testid="canvas-selected-file-name"
          >
            {doc.originalFileName}
          </h3>
        </div>
        <button
          type="button"
          className="kb-canvas-selected-bot-close-btn"
          onClick={onClose}
          aria-label={`Close ${doc.originalFileName} details`}
          title="Close"
          data-testid="canvas-selected-file-close-btn"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </header>

      <div className="kb-canvas-file-popup-body">
        {visibleError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ fontSize: '11px', padding: '5px 8px' }}
            data-testid="canvas-selected-file-error"
          >
            {visibleError}
          </div>
        )}

        <div className="kb-canvas-file-popup-meta" data-testid="canvas-selected-file-conn-count">
          Connected Bots ({connections.length})
        </div>

        <div className="kb-canvas-conn-list" data-testid="canvas-file-connected-bots-list">
          {connections.length === 0 ? (
            <div className="kb-canvas-empty-note" data-testid="canvas-file-no-connections">
              Drag from the right dot to a Bot to connect.
            </div>
          ) : (
            connections.map((conn) => {
              const linkedBot = botById.get(conn.botId)
              const botName = linkedBot?.name ?? 'Unknown Bot'
              const isPrioritized = conn.connectionRole === 'prioritized'
              return (
                <div
                  key={conn.id}
                  className="kb-canvas-conn-item"
                  data-testid={`canvas-file-conn-row-${conn.botId}`}
                >
                  <button
                    type="button"
                    className="kb-canvas-conn-target-btn"
                    onClick={() => linkedBot && onSelectBot(linkedBot)}
                    disabled={!linkedBot}
                    title={linkedBot ? `Select ${linkedBot.name}` : undefined}
                  >
                    {botName}
                  </button>
                  <div className="kb-canvas-conn-item-actions">
                    {onUpdateConnectionRole && (
                      <button
                        type="button"
                        className={`kb-canvas-role-btn ${isPrioritized ? 'is-prioritized' : ''}`}
                        onClick={() => void handleToggleRole(conn.botId, conn.connectionRole)}
                        disabled={isMutating}
                        title={
                          isPrioritized
                            ? 'Prioritized context (click to switch to Standard)'
                            : 'Standard connection (click to prioritize in RAG)'
                        }
                        data-testid={`canvas-file-role-btn-${conn.botId}`}
                      >
                        <Star size={10} aria-hidden="true" />
                        <span>{isPrioritized ? 'Prioritized' : 'Standard'}</span>
                      </button>
                    )}
                    {onDisconnectFile && (
                      <button
                        type="button"
                        className="kb-canvas-icon-danger-btn"
                        onClick={() => void handleDisconnect(conn.botId)}
                        disabled={isMutating}
                        aria-label={`Disconnect ${botName}`}
                        title={`Disconnect ${botName}`}
                        data-testid={`canvas-file-disconnect-bot-${conn.botId}`}
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </section>
  )
}
