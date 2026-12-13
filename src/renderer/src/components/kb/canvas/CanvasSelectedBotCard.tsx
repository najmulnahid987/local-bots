import { ReactElement, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  GitBranch,
  Link2,
  Star,
  Trash2,
  X
} from 'lucide-react'
import type { BotDto, BotFileAccessMode, BotFileConnectionRole } from '../../../../../shared/bots'
import type {
  BotFileConnectionDto,
  ConnectBotFileRequest,
  DisconnectBotFileRequest,
  SetBotFileAccessModeRequest,
  UpdateBotFileConnectionRoleRequest
} from '../../../../../shared/bot-files'
import type { MessageDto } from '../../../../../shared/conversations'
import type { KnowledgeSourceDto } from '../../../../../shared/knowledge-documents'
import { useBotConversation } from '../../../hooks/useBotConversation'
import { useConversationTurn } from '../../../hooks/useConversationTurn'
import { ConversationMessageList } from '../../chat/ConversationMessageList'

export interface CanvasQuickPromptRequest {
  readonly id: string
  readonly botId: string
  readonly text: string
}

export interface CanvasSelectedBotCardProps {
  readonly bot: BotDto
  readonly allBots?: readonly BotDto[]
  readonly documents?: readonly KnowledgeSourceDto[]
  readonly botConnections?: readonly BotFileConnectionDto[]
  readonly withoutKnowledgeBase?: boolean
  readonly isFileMutating?: boolean
  readonly fileError?: string | null
  readonly pendingPrompt?: CanvasQuickPromptRequest | null
  readonly onPendingPromptHandled?: (promptId: string) => void
  readonly onClose: () => void
  readonly onSelectBot?: (bot: BotDto) => void
  readonly onBranchBot?: (parentBot: BotDto) => void
  readonly onOpenOverview: (bot: BotDto, branchId?: string | null) => void
  readonly onConnectFile?: (request: ConnectBotFileRequest) => Promise<unknown>
  readonly onDisconnectFile?: (request: DisconnectBotFileRequest) => Promise<unknown>
  readonly onUpdateConnectionRole?: (
    request: UpdateBotFileConnectionRoleRequest
  ) => Promise<unknown>
  readonly onSetFileAccessMode?: (request: SetBotFileAccessModeRequest) => Promise<unknown>
}

export function CanvasSelectedBotCard({
  bot,
  allBots = [],
  documents = [],
  botConnections = [],
  withoutKnowledgeBase = false,
  isFileMutating = false,
  fileError = null,
  pendingPrompt = null,
  onPendingPromptHandled,
  onClose,
  onSelectBot,
  onBranchBot,
  onOpenOverview,
  onConnectFile,
  onDisconnectFile,
  onUpdateConnectionRole,
  onSetFileAccessMode
}: CanvasSelectedBotCardProps): ReactElement {
  const {
    conversation,
    segments,
    branches,
    messages,
    isLoading,
    error: conversationError,
    refresh,
    appendMessage,
    appendMessages
  } = useBotConversation({
    botId: bot.id,
    enabled: true
  })

  const [optimisticUserMsg, setOptimisticUserMsg] = useState<MessageDto | null>(null)
  const [isFilesExpanded, setIsFilesExpanded] = useState<boolean>(false)
  const [isBranchesExpanded, setIsBranchesExpanded] = useState<boolean>(false)
  const [pendingSelectedModeConfirm, setPendingSelectedModeConfirm] = useState<boolean>(false)
  const [selectedDocToConnect, setSelectedDocToConnect] = useState<string>('')
  const [connectRole, setConnectRole] = useState<BotFileConnectionRole>('standard')
  const [localActionError, setLocalActionError] = useState<string | null>(null)
  const [prevBotId, setPrevBotId] = useState<string>(bot.id)
  if (bot.id !== prevBotId) {
    setPrevBotId(bot.id)
    setOptimisticUserMsg(null)
    setIsFilesExpanded(false)
    setIsBranchesExpanded(false)
    setPendingSelectedModeConfirm(false)
    setSelectedDocToConnect('')
    setConnectRole('standard')
    setLocalActionError(null)
  }

  const dispatchedIdsRef = useRef<Set<string>>(new Set())

  const {
    isGenerating,
    streamingText,
    pendingUserMessage,
    error: turnError,
    sendMessage
  } = useConversationTurn({
    conversationId: conversation?.id ?? null,
    botId: bot.id,
    onFinish: (result) => {
      setOptimisticUserMsg(null)
      const toAppend = [result.userMessage, result.assistantMessage].filter(
        (m): m is NonNullable<typeof m> => Boolean(m)
      )
      if (toAppend.length > 0) {
        appendMessages(toAppend)
      } else {
        void refresh()
      }
    },
    onError: (err) => {
      setOptimisticUserMsg(null)
      if (err.partialMessage) {
        appendMessage(err.partialMessage)
      } else {
        void refresh()
      }
    }
  })

  useEffect(() => {
    if (!pendingPrompt || pendingPrompt.botId !== bot.id) return
    if (!conversation?.id || isLoading || isGenerating) return
    if (dispatchedIdsRef.current.has(pendingPrompt.id)) return

    dispatchedIdsRef.current.add(pendingPrompt.id)
    const targetConvId = conversation.id
    const targetPrompt = pendingPrompt

    const timer = window.setTimeout(() => {
      setOptimisticUserMsg({
        id: `pending-${targetPrompt.id}`,
        conversationId: targetConvId,
        role: 'user',
        content: targetPrompt.text,
        contentFormat: 'markdown',
        metadata: {},
        createdAt: Date.now()
      })
      onPendingPromptHandled?.(targetPrompt.id)
      void sendMessage(targetPrompt.text).catch(() => {
        // Error surfaced in turnError
      })
    }, 0)

    return () => window.clearTimeout(timer)
  }, [
    pendingPrompt,
    bot.id,
    conversation?.id,
    isLoading,
    isGenerating,
    onPendingPromptHandled,
    sendMessage
  ])

  const displayedMessages = useMemo(() => {
    const activePending =
      optimisticUserMsg && optimisticUserMsg.conversationId === conversation?.id
        ? optimisticUserMsg
        : pendingUserMessage && pendingUserMessage.conversationId === conversation?.id
          ? pendingUserMessage
          : null

    if (!activePending) {
      return messages
    }

    const lastMsg = messages[messages.length - 1]
    const alreadyPersisted =
      lastMsg &&
      lastMsg.role === 'user' &&
      lastMsg.content.trim() === activePending.content.trim() &&
      Math.abs(lastMsg.createdAt - activePending.createdAt) < 60_000
    if (alreadyPersisted) {
      return messages
    }
    return [...messages, activePending]
  }, [messages, optimisticUserMsg, pendingUserMessage, conversation?.id])

  const isArchived = bot.status === 'archived'
  const visibleError = turnError?.message ?? conversationError
  const parentBot = bot.parentBotId ? (allBots.find((b) => b.id === bot.parentBotId) ?? null) : null
  const parentLabel = parentBot?.name ?? bot.parentBotNameSnapshot ?? null
  const currentAccessMode: BotFileAccessMode = bot.fileAccessMode ?? 'all_kb_documents'

  const docById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents])
  const connectedSourceIds = useMemo(
    () => new Set(botConnections.map((c) => c.sourceId)),
    [botConnections]
  )
  const unconnectedDocs = useMemo(
    () => documents.filter((d) => !connectedSourceIds.has(d.id)),
    [documents, connectedSourceIds]
  )
  const effectiveSourceId =
    selectedDocToConnect && unconnectedDocs.some((d) => d.id === selectedDocToConnect)
      ? selectedDocToConnect
      : (unconnectedDocs[0]?.id ?? '')

  const handleRequestAccessModeChange = async (nextMode: BotFileAccessMode): Promise<void> => {
    if (!onSetFileAccessMode || nextMode === currentAccessMode) return
    setLocalActionError(null)
    if (nextMode === 'selected_documents') {
      setPendingSelectedModeConfirm(true)
      return
    }
    setPendingSelectedModeConfirm(false)
    try {
      await onSetFileAccessMode({ botId: bot.id, fileAccessMode: nextMode })
    } catch (err) {
      setLocalActionError(err instanceof Error ? err.message : 'Failed to update access mode.')
    }
  }

  const handleConfirmSelectedMode = async (): Promise<void> => {
    if (!onSetFileAccessMode) return
    setLocalActionError(null)
    try {
      await onSetFileAccessMode({ botId: bot.id, fileAccessMode: 'selected_documents' })
      setPendingSelectedModeConfirm(false)
    } catch (err) {
      setLocalActionError(err instanceof Error ? err.message : 'Failed to update access mode.')
    }
  }

  const handleConnectDoc = async (): Promise<void> => {
    if (!onConnectFile || !effectiveSourceId) return
    setLocalActionError(null)
    try {
      await onConnectFile({
        botId: bot.id,
        sourceId: effectiveSourceId,
        connectionRole: connectRole
      })
      setSelectedDocToConnect('')
    } catch (err) {
      setLocalActionError(err instanceof Error ? err.message : 'Failed to connect file.')
    }
  }

  const handleDisconnectDoc = async (sourceId: string): Promise<void> => {
    if (!onDisconnectFile) return
    setLocalActionError(null)
    try {
      await onDisconnectFile({ botId: bot.id, sourceId })
    } catch (err) {
      setLocalActionError(err instanceof Error ? err.message : 'Failed to disconnect file.')
    }
  }

  const handleToggleRole = async (
    sourceId: string,
    currentRole: BotFileConnectionRole
  ): Promise<void> => {
    if (!onUpdateConnectionRole) return
    setLocalActionError(null)
    try {
      await onUpdateConnectionRole({
        botId: bot.id,
        sourceId,
        connectionRole: currentRole === 'prioritized' ? 'standard' : 'prioritized'
      })
    } catch (err) {
      setLocalActionError(err instanceof Error ? err.message : 'Failed to update file role.')
    }
  }

  return (
    <section
      className="kb-canvas-panel kb-canvas-selected-bot-card"
      aria-label={`${bot.name} details and conversation`}
      data-testid="canvas-selected-bot-card"
    >
      <header className="kb-canvas-selected-bot-head">
        <div className="kb-canvas-selected-bot-title-row">
          <div className="kb-canvas-selected-bot-title-group">
            <button
              type="button"
              className="kb-canvas-selected-bot-close-btn"
              onClick={onClose}
              aria-label={`Close ${bot.name} card`}
              title="Close"
              data-testid="canvas-selected-bot-close-btn"
            >
              <X size={15} aria-hidden="true" />
            </button>
            <h3 className="kb-canvas-selected-bot-name" data-testid="canvas-selected-bot-name">
              {bot.name}
            </h3>
            <span
              className={`kb-canvas-selected-bot-pill ${isArchived ? 'is-archived' : ''}`}
              data-testid="canvas-selected-bot-status"
            >
              {bot.status}
            </span>
          </div>

          <div className="kb-canvas-selected-bot-actions">
            {onBranchBot && !isArchived && (
              <button
                type="button"
                className="kb-canvas-selected-bot-branch-btn"
                onClick={() => onBranchBot(bot)}
                title="Branch child Bot from this Bot"
                data-testid="canvas-branch-bot-btn"
              >
                <GitBranch size={11} aria-hidden="true" />
                <span>Branch Bot</span>
              </button>
            )}
            <button
              type="button"
              className="kb-canvas-selected-bot-overview-btn"
              onClick={() => onOpenOverview(bot)}
              title="Open full Bot conversation workspace"
              data-testid="canvas-selected-bot-overview-btn"
            >
              overview
            </button>
          </div>
        </div>

        {(parentLabel || bot.parentBotId) && (
          <div className="kb-canvas-lineage-row" data-testid="canvas-selected-bot-lineage">
            <GitBranch size={11} aria-hidden="true" />
            <span>Branched from </span>
            {parentBot && onSelectBot ? (
              <button
                type="button"
                className="kb-canvas-lineage-parent-link"
                onClick={() => onSelectBot(parentBot)}
                title={`Select ${parentBot.name}`}
              >
                {parentBot.name}
              </button>
            ) : (
              <strong>{parentLabel ?? 'Parent Bot'}</strong>
            )}
          </div>
        )}

        <div className="kb-canvas-selected-bot-model-row">
          <Cpu size={13} className="kb-canvas-selected-bot-model-icon" aria-hidden="true" />
          <span
            className="kb-canvas-selected-bot-model-pill"
            data-testid="canvas-selected-bot-model"
            title={bot.modelId}
          >
            {bot.modelId}
          </span>
        </div>

        {/* Compact Conversation Branch Summary + Optional Connected Files Drawer */}
        <div className="kb-canvas-compact-meta-bar">
          {branches.length > 0 ? (
            <button
              type="button"
              className="kb-canvas-meta-toggle-btn"
              onClick={() => setIsBranchesExpanded((prev) => !prev)}
              aria-expanded={isBranchesExpanded}
              data-testid="canvas-selected-bot-branches"
            >
              {isBranchesExpanded ? (
                <ChevronDown size={12} aria-hidden="true" />
              ) : (
                <ChevronRight size={12} aria-hidden="true" />
              )}
              <GitBranch size={11} aria-hidden="true" />
              <span>Branches ({branches.length})</span>
            </button>
          ) : (
            <button
              type="button"
              className="kb-canvas-meta-toggle-btn"
              onClick={() => onOpenOverview(bot)}
              data-testid="canvas-selected-bot-branches"
              title="Open conversation and manage branches"
            >
              <GitBranch size={11} aria-hidden="true" />
              <span>Open conversation</span>
            </button>
          )}

          {!withoutKnowledgeBase && (
            <button
              type="button"
              className="kb-canvas-meta-toggle-btn"
              onClick={() => setIsFilesExpanded((prev) => !prev)}
              aria-expanded={isFilesExpanded}
              data-testid="canvas-bot-files-toggle"
            >
              {isFilesExpanded ? (
                <ChevronDown size={12} aria-hidden="true" />
              ) : (
                <ChevronRight size={12} aria-hidden="true" />
              )}
              <FileText size={11} aria-hidden="true" />
              <span>Connected files ({botConnections.length})</span>
              <span className="kb-canvas-access-badge">
                {currentAccessMode === 'selected_documents' ? 'Selected' : 'All KB'}
              </span>
            </button>
          )}
        </div>

        {isBranchesExpanded && branches.length > 0 && (
          <div className="kb-canvas-inline-drawer" data-testid="canvas-bot-branches-drawer">
            <div className="kb-canvas-branch-quick-list">
              <button
                type="button"
                className="kb-canvas-branch-quick-item"
                onClick={() => onOpenOverview(bot, null)}
                data-testid="canvas-branch-open-main"
              >
                <span>Main Trunk</span>
                <span className="kb-canvas-branch-open-hint">Open</span>
              </button>
              {branches.map((br) => (
                <button
                  key={br.id}
                  type="button"
                  className="kb-canvas-branch-quick-item"
                  onClick={() => onOpenOverview(bot, br.id)}
                  data-testid={`canvas-branch-open-${br.id}`}
                >
                  <span>{br.title}</span>
                  <span className="kb-canvas-branch-open-hint">Open</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!withoutKnowledgeBase && isFilesExpanded && (
          <div className="kb-canvas-inline-drawer" data-testid="canvas-bot-files-panel">
            {(localActionError || fileError) && (
              <div
                className="section-alert section-alert-error"
                role="alert"
                style={{ fontSize: '11.5px', padding: '6px 8px' }}
                data-testid="canvas-bot-files-error"
              >
                {localActionError ?? fileError}
              </div>
            )}

            <div className="kb-canvas-access-mode-row">
              <span className="kb-canvas-drawer-label">File Access</span>
              <div className="kb-canvas-mode-switch" role="group" aria-label="Bot file access mode">
                <button
                  type="button"
                  className={`kb-canvas-mode-btn ${currentAccessMode === 'all_kb_documents' ? 'active' : ''}`}
                  onClick={() => void handleRequestAccessModeChange('all_kb_documents')}
                  disabled={isFileMutating}
                  data-testid="canvas-access-mode-all-btn"
                >
                  All KB docs
                </button>
                <button
                  type="button"
                  className={`kb-canvas-mode-btn ${currentAccessMode === 'selected_documents' ? 'active' : ''}`}
                  onClick={() => void handleRequestAccessModeChange('selected_documents')}
                  disabled={isFileMutating}
                  data-testid="canvas-access-mode-selected-btn"
                >
                  Selected only
                </button>
              </div>
            </div>

            {pendingSelectedModeConfirm && (
              <div className="kb-canvas-warning-box" data-testid="canvas-selected-docs-warning">
                <div className="kb-canvas-warning-head">
                  <AlertTriangle size={13} aria-hidden="true" />
                  <span>
                    In Selected documents mode, {bot.name} can only retrieve connected files.
                    {botConnections.length === 0
                      ? ' Warning: 0 files are currently connected — retrieval will be empty until a file is connected.'
                      : ''}
                  </span>
                </div>
                <div className="kb-canvas-warning-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setPendingSelectedModeConfirm(false)}
                    disabled={isFileMutating}
                    data-testid="canvas-cancel-selected-mode-btn"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleConfirmSelectedMode()}
                    disabled={isFileMutating}
                    data-testid="canvas-confirm-selected-mode-btn"
                  >
                    Confirm Selected Mode
                  </button>
                </div>
              </div>
            )}

            {!pendingSelectedModeConfirm &&
              currentAccessMode === 'selected_documents' &&
              botConnections.length === 0 && (
                <div
                  className="kb-canvas-warning-box"
                  data-testid="canvas-selected-docs-zero-warning"
                >
                  <div className="kb-canvas-warning-head">
                    <AlertTriangle size={13} aria-hidden="true" />
                    <span>
                      0 files connected — connect a document so this Bot can retrieve KB context.
                    </span>
                  </div>
                </div>
              )}

            <div className="kb-canvas-conn-list">
              {botConnections.length === 0 ? (
                <div className="kb-canvas-empty-note">No connected files yet.</div>
              ) : (
                botConnections.map((conn) => {
                  const sourceMeta = conn.source ?? docById.get(conn.sourceId)
                  const fileName = sourceMeta?.originalFileName ?? 'Connected Document'
                  const isPrioritized = conn.connectionRole === 'prioritized'
                  return (
                    <div
                      key={conn.id}
                      className="kb-canvas-conn-item"
                      data-testid={`canvas-bot-conn-row-${conn.sourceId}`}
                    >
                      <span className="kb-canvas-conn-filename" title={fileName}>
                        {fileName}
                      </span>
                      <div className="kb-canvas-conn-item-actions">
                        {onUpdateConnectionRole && (
                          <button
                            type="button"
                            className={`kb-canvas-role-btn ${isPrioritized ? 'is-prioritized' : ''}`}
                            onClick={() =>
                              void handleToggleRole(conn.sourceId, conn.connectionRole)
                            }
                            disabled={isFileMutating}
                            data-testid={`canvas-bot-conn-role-${conn.sourceId}`}
                          >
                            <Star size={11} aria-hidden="true" />
                            <span>{isPrioritized ? 'Prioritized' : 'Standard'}</span>
                          </button>
                        )}
                        {onDisconnectFile && (
                          <button
                            type="button"
                            className="kb-canvas-icon-danger-btn"
                            onClick={() => void handleDisconnectDoc(conn.sourceId)}
                            disabled={isFileMutating}
                            aria-label={`Disconnect ${fileName}`}
                            data-testid={`canvas-bot-disconnect-file-${conn.sourceId}`}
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
              <div className="kb-canvas-connect-row">
                <select
                  className="kb-canvas-compact-select"
                  aria-label="Select file to connect"
                  value={effectiveSourceId}
                  onChange={(e) => setSelectedDocToConnect(e.target.value)}
                  disabled={isFileMutating || unconnectedDocs.length === 0}
                  data-testid="canvas-bot-connect-file-select"
                >
                  {unconnectedDocs.length === 0 ? (
                    <option value="">All KB files connected</option>
                  ) : (
                    unconnectedDocs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.originalFileName}
                      </option>
                    ))
                  )}
                </select>
                <select
                  className="kb-canvas-compact-select kb-canvas-role-select"
                  aria-label="Connection role"
                  value={connectRole}
                  onChange={(e) => setConnectRole(e.target.value as BotFileConnectionRole)}
                  disabled={isFileMutating || unconnectedDocs.length === 0}
                  data-testid="canvas-bot-connect-role-select"
                >
                  <option value="standard">Standard</option>
                  <option value="prioritized">Prioritized</option>
                </select>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleConnectDoc()}
                  disabled={isFileMutating || !effectiveSourceId}
                  data-testid="canvas-bot-connect-file-btn"
                >
                  <Link2 size={12} className="inline-icon" aria-hidden="true" />
                  <span>Connect</span>
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      <div className="kb-canvas-selected-bot-body">
        {visibleError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ margin: '10px 12px 0', fontSize: '12px' }}
            data-testid="canvas-selected-bot-error"
          >
            {visibleError}
          </div>
        )}
        <ConversationMessageList
          messages={displayedMessages}
          segments={segments}
          isLoading={isLoading}
          isGenerating={isGenerating}
          streamingText={streamingText}
          botName={bot.name}
          conversationId={conversation?.id ?? null}
          isArchived={isArchived}
        />
      </div>
    </section>
  )
}
