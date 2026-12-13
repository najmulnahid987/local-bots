import { ReactElement, useMemo } from 'react'
import type { BotDto } from '../../../../../shared/bots'
import type {
  BotFileConnectionDto,
  ConnectBotFileRequest,
  DisconnectBotFileRequest,
  SetBotFileAccessModeRequest,
  UpdateBotFileConnectionRoleRequest
} from '../../../../../shared/bot-files'
import type { KnowledgeSourceDto } from '../../../../../shared/knowledge-documents'
import { CanvasSelectedBotCard, type CanvasQuickPromptRequest } from './CanvasSelectedBotCard'

export interface CanvasDetailsPanelProps {
  readonly bots: readonly BotDto[]
  readonly documents?: readonly KnowledgeSourceDto[]
  readonly connections?: readonly BotFileConnectionDto[]
  readonly withoutKnowledgeBase?: boolean
  readonly isFileMutating?: boolean
  readonly fileError?: string | null
  readonly selectedBotId: string | null
  readonly pendingPrompt?: CanvasQuickPromptRequest | null
  readonly onPendingPromptHandled?: (promptId: string) => void
  readonly isOpen: boolean
  readonly onSelectBot: (bot: BotDto) => void
  readonly onCloseSelectedBot: () => void
  readonly onBranchBot?: (parentBot: BotDto) => void
  readonly onOpenBotOverview: (bot: BotDto, branchId?: string | null) => void
  readonly onCreateBot: () => void
  readonly onConnectFile?: (request: ConnectBotFileRequest) => Promise<unknown>
  readonly onDisconnectFile?: (request: DisconnectBotFileRequest) => Promise<unknown>
  readonly onUpdateConnectionRole?: (
    request: UpdateBotFileConnectionRoleRequest
  ) => Promise<unknown>
  readonly onSetFileAccessMode?: (request: SetBotFileAccessModeRequest) => Promise<unknown>
}

export function CanvasDetailsPanel({
  bots,
  documents = [],
  connections = [],
  withoutKnowledgeBase = false,
  isFileMutating = false,
  fileError = null,
  selectedBotId,
  pendingPrompt = null,
  onPendingPromptHandled,
  isOpen,
  onSelectBot,
  onCloseSelectedBot,
  onBranchBot,
  onOpenBotOverview,
  onConnectFile,
  onDisconnectFile,
  onUpdateConnectionRole,
  onSetFileAccessMode
}: CanvasDetailsPanelProps): ReactElement | null {
  const selectedBot = selectedBotId ? (bots.find((b) => b.id === selectedBotId) ?? null) : null

  const botConnections = useMemo(
    () => (selectedBot ? connections.filter((c) => c.botId === selectedBot.id) : []),
    [connections, selectedBot]
  )

  if (!isOpen || !selectedBot) return null

  return (
    <aside
      className="kb-canvas-side-column has-selected-bot"
      aria-label="Knowledge Base canvas details"
      data-testid="canvas-details-panel"
    >
      <CanvasSelectedBotCard
        bot={selectedBot}
        allBots={bots}
        documents={documents}
        botConnections={botConnections}
        withoutKnowledgeBase={withoutKnowledgeBase}
        isFileMutating={isFileMutating}
        fileError={fileError}
        pendingPrompt={pendingPrompt}
        onPendingPromptHandled={onPendingPromptHandled}
        onClose={onCloseSelectedBot}
        onSelectBot={onSelectBot}
        onBranchBot={onBranchBot}
        onOpenOverview={onOpenBotOverview}
        onConnectFile={onConnectFile}
        onDisconnectFile={onDisconnectFile}
        onUpdateConnectionRole={onUpdateConnectionRole}
        onSetFileAccessMode={onSetFileAccessMode}
      />
    </aside>
  )
}
