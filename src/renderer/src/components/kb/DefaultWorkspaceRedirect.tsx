import { ReactElement, useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Cpu, FolderPlus, Loader2 } from 'lucide-react'
import { useKnowledgeBases } from '../../contexts/KnowledgeBaseContext'
import { useOnboarding } from '../../hooks/useOnboarding'
import { CreateKnowledgeBaseModal } from './CreateKnowledgeBaseModal'

export function DefaultWorkspaceRedirect(): ReactElement {
  const { knowledgeBases, activeKnowledgeBase, selectKnowledgeBase, loading, initialized } =
    useKnowledgeBases()
  const {
    loading: onboardingLoading,
    initialized: onboardingInitialized,
    shouldShowOnboardingOnLaunch,
    reopenOnboarding
  } = useOnboarding()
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

  if ((loading && !initialized) || (onboardingLoading && !onboardingInitialized)) {
    return (
      <div className="page-container" data-testid="default-workspace-loading">
        <div className="section-loading-state" role="status">
          <Loader2 size={24} className="spinner inline-icon text-accent" aria-hidden="true" />
          <span>Loading workspace...</span>
        </div>
      </div>
    )
  }

  if (shouldShowOnboardingOnLaunch) {
    return <Navigate to="/onboarding" replace />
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
            {typeof window.api?.ollamaOnboarding?.reopenOnboarding === 'function' && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  void reopenOnboarding().finally(() => navigate('/onboarding'))
                }}
                data-testid="btn-open-local-ai-setup"
              >
                <Cpu size={16} className="inline-icon" aria-hidden="true" /> Local AI Setup
              </button>
            )}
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
