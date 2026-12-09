import { ReactElement, useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import {
  Sparkles,
  Bot,
  FileText,
  Activity,
  Layers,
  AlertCircle,
  Loader2,
  Search,
  X,
  FilePlus2,
  Plus
} from 'lucide-react'
import type { KnowledgeBaseDto } from '../../../../shared/knowledge-bases'
import type { BotDto } from '../../../../shared/bots'
import { useKnowledgeBaseOverview } from '../../hooks/useKnowledgeBaseOverview'
import { useKnowledgeDocuments } from '../../hooks/useKnowledgeDocuments'
import { useBots } from '../../hooks/useBots'
import { KnowledgeBaseRecentActivity } from '../../components/kb/KnowledgeBaseRecentActivity'
import { DocumentPreviewModal } from '../../components/documents/DocumentPreviewModal'
import { DocumentDeleteConfirmModal } from '../../components/documents/DocumentDeleteConfirmModal'
import { DocumentDuplicateModal } from '../../components/documents/DocumentDuplicateModal'
import { CreateBotModal } from '../../components/bots/CreateBotModal'
import { EditBotModal } from '../../components/bots/EditBotModal'
import { BotArchiveDialog } from '../../components/bots/BotArchiveDialog'
import { BotUnarchiveDialog } from '../../components/bots/BotUnarchiveDialog'
import { BotDeleteDialog } from '../../components/bots/BotDeleteDialog'
import { formatBytes, formatCount } from '../../utils/formatters'

export interface WorkspaceOutletContext {
  readonly knowledgeBase: KnowledgeBaseDto
  readonly isWorkspaceActivated?: boolean
  readonly workspaceActivationError?: string | null
  readonly withoutKnowledgeBase?: boolean
}

export function WorkspaceOverviewTab(): ReactElement {
  const navigate = useNavigate()
  const outletCtx = useOutletContext<WorkspaceOutletContext>()
  const { knowledgeBase } = outletCtx
  const isWorkspaceActivated = outletCtx.isWorkspaceActivated ?? true
  const workspaceActivationError = outletCtx.workspaceActivationError ?? null
  const withoutKnowledgeBase = outletCtx.withoutKnowledgeBase ?? false
  const { overview, loading, error, refresh } = useKnowledgeBaseOverview(knowledgeBase.id)
  const {
    bots,
    refresh: refreshBots,
    createBot,
    getBot,
    updateBot,
    archiveBot,
    unarchiveBot,
    deleteBot
  } = useBots({
    enabled: Boolean(
      isWorkspaceActivated &&
      !workspaceActivationError &&
      typeof window !== 'undefined' &&
      window.api?.bots?.list
    )
  })
  const {
    importing,
    importError,
    importResult,
    selectAndImport,
    clearImportResult,
    reindexingId,
    reindexError,
    reindexDocument,
    deletingId,
    deleteError,
    deleteDocument,
    clearErrors
  } = useKnowledgeDocuments(knowledgeBase.id)

  const [isCreateBotOpen, setIsCreateBotOpen] = useState<boolean>(false)
  const [searchQuery, setSearchQuery] = useState<string>('')

  const [previewSourceId, setPreviewSourceId] = useState<string | null>(null)
  const [documentToDelete, setDocumentToDelete] = useState<{
    readonly id: string
    readonly name: string
  } | null>(null)
  const [editingBot, setEditingBot] = useState<BotDto | null>(null)
  const [archivingBot, setArchivingBot] = useState<BotDto | null>(null)
  const [unarchivingBot, setUnarchivingBot] = useState<BotDto | null>(null)
  const [deletingBot, setDeletingBot] = useState<BotDto | null>(null)
  const [botActionError, setBotActionError] = useState<string | null>(null)

  const resolveBotById = async (botId: string): Promise<BotDto | null> => {
    const existing = bots.find((b) => b.id === botId)
    if (existing) return existing
    try {
      const fetched = await getBot(botId)
      if (!fetched) {
        setBotActionError('Could not load the selected Bot details.')
      }
      return fetched
    } catch (err) {
      setBotActionError(err instanceof Error ? err.message : 'Failed to load Bot details.')
      return null
    }
  }

  const handleImportKnowledge = async (allowDuplicate = false): Promise<void> => {
    clearErrors()
    clearImportResult()
    const result = await selectAndImport(allowDuplicate)
    if (result && result.status === 'completed') {
      void refresh()
    }
  }

  const docActionError = reindexError || deleteError || importError || botActionError

  const handleReindex = async (sourceId: string): Promise<void> => {
    clearErrors()
    const ok = await reindexDocument(sourceId)
    if (ok) {
      void refresh()
    }
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (!documentToDelete) return
    const ok = await deleteDocument(documentToDelete.id)
    if (ok) {
      setDocumentToDelete(null)
      void refresh()
    }
  }

  const trimmedQuery = searchQuery.trim().toLowerCase()
  const filteredActivity =
    overview && trimmedQuery
      ? overview.recentActivity.filter(
          (item) =>
            item.title.toLowerCase().includes(trimmedQuery) ||
            (item.detail?.toLowerCase().includes(trimmedQuery) ?? false) ||
            item.type.toLowerCase().includes(trimmedQuery)
        )
      : (overview?.recentActivity ?? [])

  return (
    <div className="workspace-tab-panel" data-testid="workspace-overview-tab">
      {/* Welcome & Search Header */}
      <div className="workspace-overview-welcome">
        <div className="overview-welcome-header">
          <div className="overview-welcome-title-group">
            <div className="overview-welcome-icon" aria-hidden="true">
              <Sparkles size={24} />
            </div>
            <div>
              <h2 className="overview-welcome-title">Welcome to {knowledgeBase.name}</h2>
              <p className="overview-welcome-subtitle">
                {knowledgeBase.description ||
                  (withoutKnowledgeBase
                    ? 'Dedicated workspace for your AI Bots.'
                    : 'Dedicated workspace for your documents and AI Bots.')}
              </p>
            </div>
          </div>

          <div
            className="overview-welcome-actions"
            style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
          >
            <div className="overview-search-box">
              <Search size={14} className="overview-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="overview-search-input"
                placeholder={withoutKnowledgeBase ? 'Search bots...' : 'Search docs and bots...'}
                aria-label={withoutKnowledgeBase ? 'Search bots' : 'Search docs and bots'}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                data-testid="overview-search-input"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="overview-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  data-testid="overview-search-clear"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            {!withoutKnowledgeBase && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleImportKnowledge(false)}
                disabled={importing}
                data-testid="overview-add-knowledge-btn"
              >
                <FilePlus2 size={14} className="inline-icon" aria-hidden="true" />
                <span>{importing ? 'Adding...' : 'Add knowledge'}</span>
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setIsCreateBotOpen(true)}
              disabled={!isWorkspaceActivated || Boolean(workspaceActivationError)}
              data-testid="overview-create-bot-btn"
            >
              <Plus size={14} className="inline-icon" aria-hidden="true" />
              <span>Create Bot</span>
            </button>
          </div>
        </div>

        {/* Document Action Error Alert */}
        {docActionError && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            data-testid="overview-doc-error"
          >
            <AlertCircle size={20} className="inline-icon text-danger" aria-hidden="true" />
            <div className="alert-body">
              <strong>Document operation failed</strong>
              <span>{docActionError}</span>
            </div>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div
            className="section-alert section-alert-error"
            role="alert"
            data-testid="overview-error-state"
          >
            <AlertCircle size={20} className="inline-icon text-danger" aria-hidden="true" />
            <div className="alert-body">
              <strong>Failed to load overview</strong>
              <span>{error}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: '8px', alignSelf: 'flex-start' }}
                onClick={() => void refresh()}
                data-testid="btn-overview-retry"
              >
                Retry
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Initial Loading State */}
      {loading && !overview && (
        <div className="section-loading-state" role="status" data-testid="overview-loading-state">
          <Loader2 size={24} className="spinner inline-icon text-accent" aria-hidden="true" />
          <span>Loading workspace overview...</span>
        </div>
      )}

      {/* Metrics Cards Grid */}
      {overview && (
        <>
          <div className="workspace-overview-cards-grid" data-testid="overview-metrics-grid">
            {/* Card 1: Specialized Bots */}
            <div className="overview-summary-card" data-testid="card-bots-stats">
              <div className="overview-card-header">
                <Bot size={18} className="text-secondary" aria-hidden="true" />
                <h3 className="overview-card-title">Specialized Bots</h3>
              </div>

              {overview.bots.total === 0 ? (
                <p className="overview-card-empty" data-testid="bots-empty-state">
                  No bots created in this workspace yet.
                </p>
              ) : (
                <>
                  <div className="overview-metric-primary" data-testid="bots-total-count">
                    {formatCount(overview.bots.total)}
                  </div>
                  <div className="overview-metric-breakdown">
                    <span className="overview-metric-stat" data-testid="bots-active-count">
                      <strong>{overview.bots.active}</strong> active
                    </span>
                    <span className="overview-metric-stat" data-testid="bots-archived-count">
                      <strong>{overview.bots.archived}</strong> archived
                    </span>
                  </div>
                </>
              )}
            </div>

            {/* Card 2 & 3: Knowledge Documents & Indexing Summary (hidden when Orbit has no KB) */}
            {!withoutKnowledgeBase && (
              <>
                {/* Card 2: Knowledge Documents */}
                <div className="overview-summary-card" data-testid="card-docs-stats">
                  <div className="overview-card-header">
                    <FileText size={18} className="text-secondary" aria-hidden="true" />
                    <h3 className="overview-card-title">Knowledge Documents</h3>
                  </div>

                  {overview.documents.total === 0 ? (
                    <p className="overview-card-empty" data-testid="docs-empty-state">
                      No documents added to this workspace yet.
                    </p>
                  ) : (
                    <>
                      <div className="overview-metric-primary" data-testid="docs-total-count">
                        {formatCount(overview.documents.total)}
                      </div>
                      <div className="overview-metric-breakdown">
                        <span className="overview-metric-stat" data-testid="docs-ready-count">
                          <strong>{overview.documents.ready}</strong> ready
                        </span>
                        <span className="overview-metric-stat" data-testid="docs-processing-count">
                          <strong>{overview.documents.processing}</strong> processing
                        </span>
                        {overview.documents.failed > 0 && (
                          <span
                            className="overview-metric-stat text-danger"
                            data-testid="docs-failed-count"
                          >
                            <strong>{overview.documents.failed}</strong> failed
                          </span>
                        )}
                        <span className="overview-metric-stat" data-testid="docs-bytes-count">
                          {formatBytes(overview.documents.totalBytes)}
                        </span>
                      </div>
                    </>
                  )}
                </div>

                {/* Card 3: Indexing Summary */}
                <div className="overview-summary-card" data-testid="card-indexing-stats">
                  <div className="overview-card-header">
                    <Layers size={18} className="text-secondary" aria-hidden="true" />
                    <h3 className="overview-card-title">Indexing Summary</h3>
                  </div>

                  {overview.indexing.totalChunks === 0 ? (
                    <p className="overview-card-empty" data-testid="indexing-empty-state">
                      No chunks generated yet.
                    </p>
                  ) : (
                    <>
                      <div className="overview-metric-primary" data-testid="indexing-chunks-count">
                        {formatCount(overview.indexing.totalChunks)} chunks
                      </div>
                      <div className="overview-metric-breakdown">
                        <span className="overview-metric-stat" data-testid="indexing-tokens-count">
                          <strong>{formatCount(overview.indexing.totalTokens)}</strong> tokens
                        </span>
                      </div>
                    </>
                  )}

                  <div className="overview-card-text" data-testid="indexing-last-indexed">
                    <strong>Last indexed:</strong>{' '}
                    {overview.indexing.lastIndexedAt
                      ? new Date(overview.indexing.lastIndexedAt).toLocaleString()
                      : 'Not indexed yet'}
                  </div>

                  <p className="overview-note">
                    Document processing and full-text search will become available in a later
                    implementation phase.
                  </p>
                </div>
              </>
            )}
          </div>

          {/* Activity Section */}
          <div className="overview-activity-card" data-testid="workspace-activity-card">
            <div className="overview-card-header">
              <Activity size={18} className="text-secondary" aria-hidden="true" />
              <h3 className="overview-card-title">Recent Workspace Activity</h3>
            </div>
            <KnowledgeBaseRecentActivity
              activity={filteredActivity}
              onPreviewDocument={(id) => setPreviewSourceId(id)}
              onReindexDocument={(id) => void handleReindex(id)}
              onDeleteDocument={(id, name) => setDocumentToDelete({ id, name })}
              reindexingId={reindexingId}
              deletingId={deletingId}
              onSelectBot={(botId) =>
                navigate(`/knowledge-bases/${knowledgeBase.id}/bots/${botId}/conversations`)
              }
              onBotMemories={(botId) =>
                navigate(
                  `/knowledge-bases/${knowledgeBase.id}/bots/${botId}/conversations?tab=memories`
                )
              }
              onEditBot={async (botId) => {
                setBotActionError(null)
                const bot = await resolveBotById(botId)
                if (bot) setEditingBot(bot)
              }}
              onArchiveBot={async (botId) => {
                setBotActionError(null)
                const bot = await resolveBotById(botId)
                if (bot) setArchivingBot(bot)
              }}
              onUnarchiveBot={async (botId) => {
                setBotActionError(null)
                const bot = await resolveBotById(botId)
                if (bot) setUnarchivingBot(bot)
              }}
              onDeleteBot={async (botId) => {
                setBotActionError(null)
                const bot = await resolveBotById(botId)
                if (bot) setDeletingBot(bot)
              }}
            />
          </div>
        </>
      )}

      {/* Bot Management Modals */}
      <EditBotModal
        isOpen={Boolean(editingBot)}
        bot={editingBot}
        onClose={() => setEditingBot(null)}
        updateBotFn={async (id, req) => {
          const updated = await updateBot(id, req)
          void refresh()
          return updated
        }}
        knowledgeBaseName={knowledgeBase.name}
        withoutKnowledgeBase={withoutKnowledgeBase}
      />

      <BotArchiveDialog
        isOpen={Boolean(archivingBot)}
        bot={archivingBot}
        onClose={() => setArchivingBot(null)}
        onArchive={async (id) => {
          const archived = await archiveBot(id)
          void refresh()
          void refreshBots()
          return archived
        }}
      />

      <BotUnarchiveDialog
        isOpen={Boolean(unarchivingBot)}
        bot={unarchivingBot}
        onClose={() => setUnarchivingBot(null)}
        onUnarchive={async (id) => {
          const restored = await unarchiveBot(id)
          void refresh()
          void refreshBots()
          return restored
        }}
      />

      <BotDeleteDialog
        isOpen={Boolean(deletingBot)}
        bot={deletingBot}
        onClose={() => setDeletingBot(null)}
        onDelete={async (id) => {
          const result = await deleteBot(id)
          void refresh()
          void refreshBots()
          return result
        }}
      />

      {/* Document Preview Modal */}
      <DocumentPreviewModal
        isOpen={previewSourceId !== null}
        sourceId={previewSourceId}
        knowledgeBaseId={knowledgeBase.id}
        onClose={() => setPreviewSourceId(null)}
      />

      {/* Document Delete Confirmation Modal */}
      <DocumentDeleteConfirmModal
        isOpen={documentToDelete !== null}
        documentName={documentToDelete?.name || ''}
        sourceId={documentToDelete?.id}
        isDeleting={deletingId !== null}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDocumentToDelete(null)}
      />

      <CreateBotModal
        isOpen={isCreateBotOpen}
        onClose={() => setIsCreateBotOpen(false)}
        createBotFn={createBot}
        knowledgeBaseName={knowledgeBase.name}
        withoutKnowledgeBase={withoutKnowledgeBase}
        onSuccess={() => {
          void refreshBots()
          void refresh()
        }}
      />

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
          await handleImportKnowledge(true)
        }}
        onCancel={() => clearImportResult()}
      />
    </div>
  )
}
