import { ReactElement, useEffect, useRef, useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { Bot, FilePlus2, Plus } from 'lucide-react'
import type { WorkspaceOutletContext } from '../../components/kb/KnowledgeBaseWorkspaceLayout'
import type { BotDto } from '../../../../shared/bots'
import type { KnowledgeSourceDto } from '../../../../shared/knowledge-documents'
import { useBots } from '../../hooks/useBots'
import { useBotFileConnections } from '../../hooks/useBotFileConnections'
import { useKnowledgeBaseOverview } from '../../hooks/useKnowledgeBaseOverview'
import { useKnowledgeDocuments } from '../../hooks/useKnowledgeDocuments'
import { CanvasViewport } from '../../components/kb/canvas/CanvasViewport'
import { CanvasDetailsPanel } from '../../components/kb/canvas/CanvasDetailsPanel'
import type { CanvasQuickPromptRequest } from '../../components/kb/canvas/CanvasSelectedBotCard'
import {
  loadCanvasBotColors,
  saveCanvasBotColors
} from '../../components/kb/canvas/canvas-geometry'
import { CreateBotModal } from '../../components/bots/CreateBotModal'
import { BranchBotModal } from '../../components/bots/BranchBotModal'
import { DocumentDuplicateModal } from '../../components/documents/DocumentDuplicateModal'

export function KnowledgeBaseCanvasPage(): ReactElement {
  const navigate = useNavigate()
  const outletCtx = useOutletContext<WorkspaceOutletContext>()
  const knowledgeBase = outletCtx.knowledgeBase
  const isWorkspaceActivated = outletCtx.isWorkspaceActivated ?? true
  const workspaceActivationError = outletCtx.workspaceActivationError ?? null
  const withoutKnowledgeBase = outletCtx.withoutKnowledgeBase ?? false

  const {
    bots,
    isLoading: botsLoading,
    error: botsError,
    refresh: refreshBots,
    createBot,
    branchBot,
    replaceBotLocal
  } = useBots({
    status: 'active',
    enabled: isWorkspaceActivated && !workspaceActivationError
  })

  const {
    connections: fileConnections,
    isMutating: fileConnectionsMutating,
    error: fileConnectionsError,
    refresh: refreshFileConnections,
    connectFile,
    disconnectFile,
    updateConnectionRole,
    setAccessMode: setFileAccessMode,
    clearError: clearFileConnectionError
  } = useBotFileConnections({
    knowledgeBaseId: knowledgeBase.id,
    enabled: isWorkspaceActivated && !workspaceActivationError && !withoutKnowledgeBase
  })

  const { overview, refresh: refreshOverview } = useKnowledgeBaseOverview(knowledgeBase.id)

  const {
    documents,
    importing,
    importError,
    importResult,
    refresh: refreshDocuments,
    selectAndImport,
    importPaths,
    clearErrors: clearDocErrors,
    clearImportResult
  } = useKnowledgeDocuments(knowledgeBase.id)

  const promptSeqRef = useRef<number>(0)
  const dragDepthRef = useRef<number>(0)
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false)
  const [pendingDropPaths, setPendingDropPaths] = useState<readonly string[] | null>(null)
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null)
  const [branchParentBot, setBranchParentBot] = useState<BotDto | null>(null)
  const [botColors, setBotColors] = useState<Record<string, string>>(() =>
    loadCanvasBotColors(knowledgeBase.id)
  )
  const [quickChatBotId, setQuickChatBotId] = useState<string | null>(null)
  const [pendingQuickPrompt, setPendingQuickPrompt] = useState<CanvasQuickPromptRequest | null>(
    null
  )
  const [prevKbId, setPrevKbId] = useState<string>(knowledgeBase.id)
  if (knowledgeBase.id !== prevKbId) {
    setPrevKbId(knowledgeBase.id)
    setSelectedBotId(null)
    setSelectedFileId(null)
    setBranchParentBot(null)
    setBotColors(loadCanvasBotColors(knowledgeBase.id))
    setQuickChatBotId(null)
    setPendingQuickPrompt(null)
  }
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false)
  const [isPanelOpen, setIsPanelOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 960 : true
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mql = window.matchMedia('(max-width: 959px)')
    const onChange = (e: MediaQueryListEvent): void => {
      setIsPanelOpen(!e.matches)
    }
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  const handleHoverCanvasBot = (bot: BotDto): void => {
    setQuickChatBotId(bot.id)
  }

  const handleSelectCanvasBot = (bot: BotDto): void => {
    setSelectedFileId(null)
    setSelectedBotId(bot.id)
    setQuickChatBotId(bot.id)
    setIsPanelOpen(true)
  }

  const handleSelectListBot = (bot: BotDto): void => {
    setSelectedFileId(null)
    setSelectedBotId(bot.id)
    setIsPanelOpen(true)
  }

  const handleSelectCanvasFile = (doc: KnowledgeSourceDto): void => {
    if (withoutKnowledgeBase) return
    setSelectedBotId(null)
    setQuickChatBotId(null)
    setSelectedFileId(doc.id)
    setIsPanelOpen(true)
  }

  const handleSendQuickChatPrompt = (bot: BotDto, text: string): void => {
    setSelectedFileId(null)
    setSelectedBotId(bot.id)
    setIsPanelOpen(true)
    setQuickChatBotId(null)
    setPendingQuickPrompt({
      id: `${Date.now()}-${++promptSeqRef.current}`,
      botId: bot.id,
      text
    })
  }

  const handleOpenBotConversation = (bot: BotDto, branchId?: string | null): void => {
    setSelectedFileId(null)
    setSelectedBotId(bot.id)
    if (bot.status !== 'archived') {
      const branchQuery = branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''
      navigate(`/knowledge-bases/${knowledgeBase.id}/bots/${bot.id}/conversations${branchQuery}`)
    }
  }

  const handleImportKnowledge = async (allowDuplicate = false): Promise<void> => {
    clearDocErrors()
    clearImportResult()
    const result = await selectAndImport(allowDuplicate)
    if (result && result.status === 'completed') {
      void refreshOverview()
      void refreshDocuments()
    }
  }

  const handleImportDroppedPaths = async (
    filePaths: readonly string[],
    allowDuplicate = false
  ): Promise<void> => {
    if (withoutKnowledgeBase || filePaths.length === 0) return
    clearDocErrors()
    clearImportResult()
    const result = await importPaths(filePaths, allowDuplicate)
    if (result && result.status === 'completed') {
      setPendingDropPaths(null)
      void refreshOverview()
      void refreshDocuments()
    } else if (result && result.status === 'duplicate') {
      setPendingDropPaths(filePaths)
    }
  }

  const hasDraggedFiles = (dataTransfer: DataTransfer | null): boolean =>
    Boolean(dataTransfer && Array.from(dataTransfer.types ?? []).includes('Files'))

  const combinedError = workspaceActivationError || botsError
  const isCanvasLoading = (!isWorkspaceActivated && !workspaceActivationError) || botsLoading
  const documentCount = overview?.documents.total ?? 0
  const effectiveSelectedBotId =
    selectedBotId && bots.some((b) => b.id === selectedBotId) ? selectedBotId : null
  const effectiveSelectedFileId =
    !withoutKnowledgeBase && selectedFileId && documents.some((d) => d.id === selectedFileId)
      ? selectedFileId
      : null

  return (
    <div
      className="kb-canvas-shell"
      data-testid="workspace-canvas-tab"
      onDragEnter={(e) => {
        if (withoutKnowledgeBase || !hasDraggedFiles(e.dataTransfer)) return
        e.preventDefault()
        dragDepthRef.current += 1
        setIsDraggingFiles(true)
      }}
      onDragOver={(e) => {
        if (withoutKnowledgeBase || !hasDraggedFiles(e.dataTransfer)) return
        e.preventDefault()
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDragLeave={(e) => {
        if (withoutKnowledgeBase || !hasDraggedFiles(e.dataTransfer)) return
        e.preventDefault()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) {
          setIsDraggingFiles(false)
        }
      }}
      onDrop={(e) => {
        if (withoutKnowledgeBase || !hasDraggedFiles(e.dataTransfer)) return
        e.preventDefault()
        dragDepthRef.current = 0
        setIsDraggingFiles(false)
        const files = Array.from(e.dataTransfer?.files ?? [])
        const getSinglePath = window.api?.knowledgeDocuments?.getPathForFile
        const resolvedPaths = getSinglePath
          ? files.map((f) => getSinglePath(f)).filter((p) => p.trim().length > 0)
          : window.api?.knowledgeDocuments?.getPathsForFiles
            ? window.api.knowledgeDocuments.getPathsForFiles(files)
            : files
                .map((f) => (f as unknown as { path?: string }).path)
                .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        if (resolvedPaths.length > 0) {
          void handleImportDroppedPaths(resolvedPaths, false)
        }
      }}
    >
      {isDraggingFiles && (
        <div className="kb-canvas-drop-overlay" data-testid="canvas-drop-overlay">
          <div className="kb-canvas-drop-card">
            <FilePlus2 size={28} className="text-accent" aria-hidden="true" />
            <strong>Drop files to add to {knowledgeBase.name}</strong>
            <span>You can drop multiple documents at once</span>
          </div>
        </div>
      )}
      {/* Interactive SVG Constellation Canvas */}
      <CanvasViewport
        key={knowledgeBase.id}
        knowledgeBase={knowledgeBase}
        bots={bots}
        documents={documents}
        connections={fileConnections}
        isLoading={isCanvasLoading}
        error={combinedError}
        selectedBotId={effectiveSelectedBotId}
        selectedFileId={effectiveSelectedFileId}
        quickChatBotId={quickChatBotId}
        isPanelOpen={isPanelOpen}
        onTogglePanel={() => setIsPanelOpen((prev) => !prev)}
        onHoverBot={handleHoverCanvasBot}
        onSelectBot={handleSelectCanvasBot}
        onSelectFile={handleSelectCanvasFile}
        onSendQuickChatPrompt={handleSendQuickChatPrompt}
        onOpenBotConversation={handleOpenBotConversation}
        onCloseQuickChat={() => setQuickChatBotId(null)}
        onCreateBot={() => setIsCreateOpen(true)}
        onRetry={() => void refreshBots()}
        onBranchBot={(bot) => setBranchParentBot(bot)}
        botColors={botColors}
        onConnectFile={connectFile}
        onDisconnectFile={disconnectFile}
        onUpdateConnectionRole={updateConnectionRole}
        onCloseSelectedFile={() => setSelectedFileId(null)}
        isFileMutating={fileConnectionsMutating}
        fileError={fileConnectionsError}
        onClearFileError={clearFileConnectionError}
        withoutKnowledgeBase={withoutKnowledgeBase}
      />

      {/* Top-Left Floating Workspace Header */}
      <div className="kb-canvas-float-head" data-testid="canvas-float-header">
        <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              if (bots.length > 0) {
                navigate(`/knowledge-bases/${knowledgeBase.id}/bots/${bots[0].id}/conversations`)
              } else {
                navigate(`/knowledge-bases/${knowledgeBase.id}/bots`)
              }
            }}
            data-testid="canvas-bots-btn"
          >
            <Bot size={14} className="inline-icon" aria-hidden="true" />
            <span>Bots</span>
          </button>
        </div>

        <div>
          <div className="kb-canvas-eyebrow">
            <span>{withoutKnowledgeBase ? 'Orbit Canvas' : 'Knowledge Base Canvas'}</span>
            <span className="kb-canvas-status-pill" data-testid="canvas-bot-count-status">
              {bots.length} {bots.length === 1 ? 'active Bot' : 'active Bots'}
            </span>
          </div>
          <h2 className="kb-canvas-title" data-testid="canvas-kb-title">
            {knowledgeBase.name}
          </h2>
          {knowledgeBase.description && (
            <p className="kb-canvas-subtitle">{knowledgeBase.description}</p>
          )}
        </div>

        <div className="kb-canvas-metric-row">
          <div className="kb-canvas-metric">
            <strong data-testid="canvas-metric-bots">{bots.length}</strong>
            <span>Connected Bots</span>
          </div>
          {!withoutKnowledgeBase && (
            <div className="kb-canvas-metric">
              <strong data-testid="canvas-metric-docs">{documentCount}</strong>
              <span>Knowledge files</span>
            </div>
          )}
        </div>

        <div className="kb-canvas-head-actions">
          {!withoutKnowledgeBase && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleImportKnowledge(false)}
              disabled={importing}
              data-testid="canvas-add-knowledge-btn"
            >
              <FilePlus2 size={14} className="inline-icon" aria-hidden="true" />
              <span>{importing ? 'Adding...' : 'Add knowledge'}</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setIsCreateOpen(true)}
            disabled={!isWorkspaceActivated || Boolean(workspaceActivationError)}
            data-testid="canvas-create-bot-btn"
          >
            <Plus size={14} className="inline-icon" aria-hidden="true" />
            <span>Create Bot</span>
          </button>
        </div>

        {importError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            style={{ padding: '8px 10px', fontSize: '12px' }}
            data-testid="canvas-import-error"
          >
            {importError}
          </div>
        )}
      </div>

      {/* Right-Side Collapsible Details Panel */}
      <CanvasDetailsPanel
        bots={bots}
        documents={documents}
        connections={fileConnections}
        withoutKnowledgeBase={withoutKnowledgeBase}
        isFileMutating={fileConnectionsMutating}
        fileError={fileConnectionsError}
        selectedBotId={effectiveSelectedBotId}
        pendingPrompt={pendingQuickPrompt}
        onPendingPromptHandled={(promptId) => {
          setPendingQuickPrompt((prev) => (prev?.id === promptId ? null : prev))
        }}
        isOpen={isPanelOpen}
        onSelectBot={handleSelectListBot}
        onCloseSelectedBot={() => setSelectedBotId(null)}
        onBranchBot={(parent) => setBranchParentBot(parent)}
        onOpenBotOverview={handleOpenBotConversation}
        onCreateBot={() => setIsCreateOpen(true)}
        onConnectFile={connectFile}
        onDisconnectFile={disconnectFile}
        onUpdateConnectionRole={updateConnectionRole}
        onSetFileAccessMode={async (req) => {
          const res = await setFileAccessMode(req)
          replaceBotLocal(res.bot)
          return res
        }}
      />

      {/* Create Bot Workflow Modal */}
      <CreateBotModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        createBotFn={createBot}
        knowledgeBaseName={knowledgeBase.name}
        withoutKnowledgeBase={withoutKnowledgeBase}
        onSuccess={() => {
          void refreshBots()
          void refreshOverview()
        }}
      />

      {/* Branch Bot Modal */}
      <BranchBotModal
        isOpen={Boolean(branchParentBot)}
        parentBot={branchParentBot}
        defaultColor={branchParentBot ? botColors[branchParentBot.id] : undefined}
        withoutKnowledgeBase={withoutKnowledgeBase}
        branchBotFn={branchBot}
        onClose={() => setBranchParentBot(null)}
        onSuccess={(createdChild, selectedColor) => {
          if (branchParentBot && selectedColor) {
            const nextColors = {
              ...botColors,
              [branchParentBot.id]: selectedColor
            }
            setBotColors(nextColors)
            saveCanvasBotColors(knowledgeBase.id, nextColors)
          }
          setSelectedFileId(null)
          setSelectedBotId(createdChild.id)
          setIsPanelOpen(true)
          void refreshBots()
          if (!withoutKnowledgeBase) {
            void refreshFileConnections()
          }
          void refreshOverview()
        }}
      />

      {/* Duplicate Document Confirmation Modal */}
      <DocumentDuplicateModal
        isOpen={importResult?.status === 'duplicate'}
        existingFileName={
          importResult?.status === 'duplicate'
            ? importResult.existingSource.originalFileName
            : undefined
        }
        existingFileSize={
          importResult?.status === 'duplicate' ? importResult.existingSource.fileSize : undefined
        }
        isImporting={importing}
        onConfirmDuplicate={async () => {
          clearImportResult()
          if (pendingDropPaths && pendingDropPaths.length > 0) {
            await handleImportDroppedPaths(pendingDropPaths, true)
          } else {
            await handleImportKnowledge(true)
          }
        }}
        onCancel={() => {
          setPendingDropPaths(null)
          clearImportResult()
        }}
      />
    </div>
  )
}
