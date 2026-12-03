import {
  ReactElement,
  RefObject,
  useEffect,
  useState,
  FormEvent,
  KeyboardEvent
} from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { BotDto } from '../../../../../shared/bots'

export interface CanvasBotQuickChatProps {
  readonly bot: BotDto
  readonly anchorX: number
  readonly anchorY: number
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly focusTrigger: number
  readonly inputRef: RefObject<HTMLInputElement | null>
  readonly onMouseEnter: () => void
  readonly onMouseLeave: () => void
  readonly onClose: () => void
  readonly onSendPrompt: (bot: BotDto, text: string) => void
  readonly onOpenFullConversation: (bot: BotDto) => void
}

const NODE_SCREEN_OFFSET = 26

export function CanvasBotQuickChat({
  bot,
  anchorX,
  anchorY,
  viewportWidth,
  viewportHeight,
  focusTrigger,
  inputRef,
  onMouseEnter,
  onMouseLeave,
  onClose,
  onSendPrompt,
  onOpenFullConversation
}: CanvasBotQuickChatProps): ReactElement {
  const [draft, setDraft] = useState<string>('')
  const [prevBotId, setPrevBotId] = useState<string>(bot.id)
  if (bot.id !== prevBotId) {
    setPrevBotId(bot.id)
    setDraft('')
  }

  // Focus input cleanly whenever a Bot is clicked
  useEffect(() => {
    if (focusTrigger === 0) return
    const id = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 20)
    return () => window.clearTimeout(id)
  }, [focusTrigger, inputRef])

  const safeWidth = Math.min(312, Math.max(220, viewportWidth - 24))
  const left = Math.max(12, Math.min(anchorX - safeWidth / 2, viewportWidth - safeWidth - 12))
  const openAbove = anchorY > viewportHeight / 2

  const positionStyle = openAbove
    ? {
        left: `${left.toFixed(1)}px`,
        bottom: `${Math.max(12, viewportHeight - (anchorY - NODE_SCREEN_OFFSET)).toFixed(1)}px`,
        width: `${safeWidth}px`,
        flexDirection: 'column' as const
      }
    : {
        left: `${left.toFixed(1)}px`,
        top: `${Math.max(12, Math.min(anchorY + NODE_SCREEN_OFFSET, viewportHeight - 80)).toFixed(1)}px`,
        width: `${safeWidth}px`,
        flexDirection: 'column-reverse' as const
      }

  const isArchived = bot.status === 'archived'

  const handleSubmit = (e?: FormEvent): void => {
    e?.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed || isArchived) return

    setDraft('')
    onSendPrompt(bot, trimmed)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <div
      className="kb-canvas-qc open"
      style={positionStyle}
      role="dialog"
      aria-label={`Quick chat with ${bot.name}`}
      data-testid="canvas-quick-chat"
      data-bot-id={bot.id}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <form className="kb-canvas-qc-row" onSubmit={handleSubmit}>
        <input
          ref={inputRef}
          type="text"
          className="kb-canvas-qc-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={`Message ${bot.name}…`}
          autoComplete="off"
          aria-label={`Message ${bot.name}`}
          data-testid="canvas-quick-chat-input"
          disabled={isArchived}
        />

        <button
          type="submit"
          className="kb-canvas-qc-icon-btn"
          disabled={!draft.trim() || isArchived}
          aria-label="Send message"
          title="Send message"
          data-testid="canvas-quick-chat-send"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" />
          </svg>
        </button>

        <button
          type="button"
          className="kb-canvas-qc-icon-btn kb-canvas-qc-expand-btn"
          onClick={() => onOpenFullConversation(bot)}
          aria-label={`Open full conversation with ${bot.name}`}
          title="Open full chat"
          data-testid="canvas-quick-chat-open-full"
        >
          <ArrowUpRight size={17} aria-hidden="true" />
        </button>
      </form>
    </div>
  )
}
