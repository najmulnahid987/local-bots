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
import { CanvasSelectedFileCard } from './CanvasSelectedFileCard'

export interface CanvasDetailsPanelProps {
  readonly bots: readonly BotDto[]
  readonly documents?: readonly KnowledgeSourceDto[]
  readonly connections?: readonly BotFileConnectionDto[]
  readonly withoutKnowledgeBase?: boolean
  readonly isFileMutating?: boolean
  readonly fileError?: string | null
  readonly onClearFileError?: () => void
  readonly selectedBotId: string | null
  readonly selectedFileId?: string | null
  readonly pendingPrompt?: CanvasQuickPromptRequest | null
  readonly onPendingPromptHandled?: (promptId: string) => void
  readonly isOpen: boolean
  readonly onSelectBot: (bot: BotDto) => void
  readonly onCloseSelectedBot: () => void
  readonly onCloseSelectedFile?: () => void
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
  onClearFileError,
  selectedBotId,
  selectedFileId = null,
  pendingPrompt = null,
  onPendingPromptHandled,
  isOpen,
  onSelectBot,
  onCloseSelectedBot,
  onCloseSelectedFile,
  onBranchBot,
  onOpenBotOverview,
  onConnectFile,
  onDisconnectFile,
  onUpdateConnectionRole,
  onSetFileAccessMode
}: CanvasDetailsPanelProps): ReactElement | null {
  const selectedBot = selectedBotId ? (bots.find((b) => b.id === selectedBotId) ?? null) : null
  const selectedFile =
    !withoutKnowledgeBase && selectedFileId
      ? (documents.find((d) => d.id === selectedFileId) ?? null)
      : null

  const botConnections = useMemo(
    () => (selectedBot ? connections.filter((c) => c.botId === selectedBot.id) : []),
    [connections, selectedBot]
  )

  const fileConnections = useMemo(
    () => (selectedFile ? connections.filter((c) => c.sourceId === selectedFile.id) : []),
    [connections, selectedFile]
  )

  if (!isOpen) return null
  if (!selectedBot && !selectedFile) return null

  return (
    <aside
      className="kb-canvas-side-column has-selected-bot"
      aria-label="Knowledge Base canvas details"
      data-testid="canvas-details-panel"
    >
      {selectedBot ? (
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
      ) : selectedFile ? (
        <CanvasSelectedFileCard
          doc={selectedFile}
          bots={bots}
          connections={fileConnections}
          isMutating={isFileMutating}
          error={fileError}
          onClearError={onClearFileError}
          onClose={() => onCloseSelectedFile?.()}
          onSelectBot={onSelectBot}
          onConnectFile={onConnectFile}
          onDisconnectFile={onDisconnectFile}
          onUpdateConnectionRole={onUpdateConnectionRole}
        />
      ) : null}
    </aside>
  )
}
