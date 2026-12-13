import { ReactElement, useMemo, useState } from 'react'
import { FileText, Link2, Star, Trash2, X } from 'lucide-react'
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
}

/**
 * Compact File details card rendered inside the existing CanvasDetailsPanel
 * when a File node is selected on the Canvas.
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
  onConnectFile,
  onDisconnectFile,
  onUpdateConnectionRole
}: CanvasSelectedFileCardProps): ReactElement {
  const [selectedBotToConnect, setSelectedBotToConnect] = useState<string>('')
  const [selectedRole, setSelectedRole] = useState<BotFileConnectionRole>('standard')
  const [localError, setLocalError] = useState<string | null>(null)
  const [prevDocId, setPrevDocId] = useState<string>(doc.id)
  if (doc.id !== prevDocId) {
    setPrevDocId(doc.id)
    setSelectedBotToConnect('')
    setSelectedRole('standard')
    setLocalError(null)
  }

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots])
  const connectedIds = useMemo(() => new Set(connections.map((c) => c.botId)), [connections])
  const unconnectedBots = useMemo(
    () => bots.filter((b) => b.status === 'active' && !connectedIds.has(b.id)),
    [bots, connectedIds]
  )

  const effectiveTargetBotId =
    selectedBotToConnect && unconnectedBots.some((b) => b.id === selectedBotToConnect)
      ? selectedBotToConnect
      : (unconnectedBots[0]?.id ?? '')

  const visibleError = localError ?? error
  const extLabel = (doc.fileType || 'file').toUpperCase()

  const handleConnect = async (): Promise<void> => {
    if (!onConnectFile || !effectiveTargetBotId) return
    setLocalError(null)
    onClearError?.()
    try {
      await onConnectFile({
        botId: effectiveTargetBotId,
        sourceId: doc.id,
        connectionRole: selectedRole
      })
      setSelectedBotToConnect('')
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to connect Bot to file.')
    }
  }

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
      className="kb-canvas-panel kb-canvas-selected-bot-card"
      aria-label={`${doc.originalFileName} details and connected Bots`}
      data-testid="canvas-selected-file-card"
    >
      <header className="kb-canvas-selected-bot-head">
        <div className="kb-canvas-selected-bot-title-row">
          <div className="kb-canvas-selected-bot-title-group">
            <button
              type="button"
              className="kb-canvas-selected-bot-close-btn"
              onClick={onClose}
              aria-label={`Close ${doc.originalFileName} details`}
              title="Close"
              data-testid="canvas-selected-file-close-btn"
            >
              <X size={15} aria-hidden="true" />
            </button>
            <h3 className="kb-canvas-selected-bot-name" data-testid="canvas-selected-file-name">
              {doc.originalFileName}
            </h3>
          </div>
          <span className="kb-canvas-selected-bot-pill" data-testid="canvas-selected-file-status">
            {doc.indexingStatus}
          </span>
        </div>

        <div className="kb-canvas-selected-bot-model-row">
          <FileText size={13} className="kb-canvas-selected-bot-model-icon" aria-hidden="true" />
          <span
            className="kb-canvas-selected-bot-model-pill"
            data-testid="canvas-selected-file-type"
          >
            {extLabel}
          </span>
          <span className="kb-canvas-meta-chip" data-testid="canvas-selected-file-conn-count">
            Connected Bots ({connections.length})
          </span>
        </div>
      </header>

      <div className="kb-canvas-file-card-body">
        {visibleError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ fontSize: '12px', padding: '8px 10px' }}
            data-testid="canvas-selected-file-error"
          >
            {visibleError}
          </div>
        )}

        <p className="kb-canvas-file-hint">
          Connecting links this document without duplicating its contents. Disconnecting removes
          only the Bot link.
        </p>

        <div className="kb-canvas-conn-list" data-testid="canvas-file-connected-bots-list">
          {connections.length === 0 ? (
            <div className="kb-canvas-empty-note" data-testid="canvas-file-no-connections">
              No Bots are explicitly linked to this file yet.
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
                        <Star size={11} aria-hidden="true" />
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
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>

        {onConnectFile && (
          <div className="kb-canvas-connect-row" data-testid="canvas-file-connect-controls">
            <select
              className="kb-canvas-compact-select"
              aria-label="Select Bot to connect"
              value={effectiveTargetBotId}
              onChange={(e) => setSelectedBotToConnect(e.target.value)}
              disabled={isMutating || unconnectedBots.length === 0}
              data-testid="canvas-file-connect-bot-select"
            >
              {unconnectedBots.length === 0 ? (
                <option value="">All active Bots connected</option>
              ) : (
                unconnectedBots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))
              )}
            </select>
            <select
              className="kb-canvas-compact-select kb-canvas-role-select"
              aria-label="Connection role"
              value={selectedRole}
              onChange={(e) => setSelectedRole(e.target.value as BotFileConnectionRole)}
              disabled={isMutating || unconnectedBots.length === 0}
              data-testid="canvas-file-connect-role-select"
            >
              <option value="standard">Standard</option>
              <option value="prioritized">Prioritized</option>
            </select>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleConnect()}
              disabled={isMutating || !effectiveTargetBotId}
              data-testid="canvas-file-connect-bot-btn"
            >
              <Link2 size={12} className="inline-icon" aria-hidden="true" />
              <span>Connect</span>
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
