import { ReactElement, useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { FolderPlus, Loader2 } from 'lucide-react'
import { useKnowledgeBases } from '../../contexts/KnowledgeBaseContext'
import { CreateKnowledgeBaseModal } from './CreateKnowledgeBaseModal'

export function DefaultWorkspaceRedirect(): ReactElement {
  const { knowledgeBases, activeKnowledgeBase, selectKnowledgeBase, loading, initialized } =
    useKnowledgeBases()
  const navigate = useNavigate()
  const location = useLocation()
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false)

  const activeKbs = knowledgeBases.filter((kb) => kb.archivedAt === null)
  const sortedActiveKbs = [...activeKbs].sort((a, b) => b.updatedAt - a.updatedAt)
  const targetKb =
    activeKnowledgeBase && activeKnowledgeBase.archivedAt === null
      ? activeKnowledgeBase
      : (sortedActiveKbs[0] ?? null)

  useEffect(() => {
    if (targetKb && activeKnowledgeBase?.id !== targetKb.id) {
      selectKnowledgeBase(targetKb.id)
    }
  }, [targetKb, activeKnowledgeBase?.id, selectKnowledgeBase])

  if (loading && !initialized) {
    return (
      <div className="page-container" data-testid="default-workspace-loading">
        <div className="section-loading-state" role="status">
          <Loader2 size={24} className="spinner inline-icon text-accent" aria-hidden="true" />
          <span>Loading workspace...</span>
        </div>
      </div>
    )
  }

  if (targetKb) {
    return <Navigate to={`/knowledge-bases/${targetKb.id}/canvas`} replace />
  }

  const archivedNotice = (location.state as { archivedNotice?: string } | null)?.archivedNotice

  return (
    <div className="page-container" data-testid="empty-orbit-state">
      {archivedNotice && (
        <div
          className="section-alert section-alert-info"
          role="status"
          style={{ marginBottom: '20px' }}
        >
          <span>{archivedNotice}</span>
        </div>
      )}

      <section className="empty-state-section" aria-label="No active workspaces">
        <div className="empty-state-card">
          <h1 className="empty-state-heading">No active Orbit workspaces</h1>
          <p className="empty-state-text">
            Create a new Orbit workspace to organize your documents and chat with connected Bots.
          </p>
          <div className="empty-state-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setIsCreateOpen(true)}
              data-testid="btn-empty-new-orbit"
            >
              <FolderPlus size={16} className="inline-icon" aria-hidden="true" /> New Orbit
            </button>
          </div>
        </div>
      </section>

      <CreateKnowledgeBaseModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSuccess={(created, options) => {
          selectKnowledgeBase(created.id)
          navigate(
            options.withoutKnowledgeBase
              ? `/knowledge-bases/${created.id}/canvas`
              : `/knowledge-bases/${created.id}/overview`
          )
        }}
      />
    </div>
  )
}
