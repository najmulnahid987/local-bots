import { ReactElement, useEffect, useMemo, useRef, useState } from 'react'
import { Cpu, X } from 'lucide-react'
import type { BotDto } from '../../../../../shared/bots'
import type { MessageDto } from '../../../../../shared/conversations'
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
  readonly pendingPrompt?: CanvasQuickPromptRequest | null
  readonly onPendingPromptHandled?: (promptId: string) => void
  readonly onClose: () => void
  readonly onOpenOverview: (bot: BotDto) => void
}

export function CanvasSelectedBotCard({
  bot,
  pendingPrompt = null,
  onPendingPromptHandled,
  onClose,
  onOpenOverview
}: CanvasSelectedBotCardProps): ReactElement {
  const {
    conversation,
    segments,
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
  const [prevBotId, setPrevBotId] = useState<string>(bot.id)
  if (bot.id !== prevBotId) {
    setPrevBotId(bot.id)
    setOptimisticUserMsg(null)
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
            <button
              type="button"
              className="kb-canvas-selected-bot-overview-btn"
              onClick={() => onOpenOverview(bot)}
              title="Open full Bot workspace"
              data-testid="canvas-selected-bot-overview-btn"
            >
              overview
            </button>
          </div>
        </div>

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
