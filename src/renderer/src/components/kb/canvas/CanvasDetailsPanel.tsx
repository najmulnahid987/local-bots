import { ReactElement } from 'react'
import type { BotDto } from '../../../../../shared/bots'
import { CanvasSelectedBotCard, type CanvasQuickPromptRequest } from './CanvasSelectedBotCard'

export interface CanvasDetailsPanelProps {
  readonly bots: readonly BotDto[]
  readonly selectedBotId: string | null
  readonly pendingPrompt?: CanvasQuickPromptRequest | null
  readonly onPendingPromptHandled?: (promptId: string) => void
  readonly isOpen: boolean
  readonly onSelectBot: (bot: BotDto) => void
  readonly onCloseSelectedBot: () => void
  readonly onOpenBotOverview: (bot: BotDto) => void
  readonly onCreateBot: () => void
}

export function CanvasDetailsPanel({
  bots,
  selectedBotId,
  pendingPrompt = null,
  onPendingPromptHandled,
  isOpen,
  onCloseSelectedBot,
  onOpenBotOverview
}: CanvasDetailsPanelProps): ReactElement | null {
  if (!isOpen) return null

  const selectedBot = selectedBotId ? (bots.find((b) => b.id === selectedBotId) ?? null) : null
  if (!selectedBot) return null

  return (
    <aside
      className="kb-canvas-side-column has-selected-bot"
      aria-label="Knowledge Base canvas details"
      data-testid="canvas-details-panel"
    >
      <CanvasSelectedBotCard
        bot={selectedBot}
        pendingPrompt={pendingPrompt}
        onPendingPromptHandled={onPendingPromptHandled}
        onClose={onCloseSelectedBot}
        onOpenOverview={onOpenBotOverview}
      />
    </aside>
  )
}
