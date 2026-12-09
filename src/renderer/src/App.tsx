import { ReactElement } from 'react'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import { KnowledgeBaseProvider } from './contexts/KnowledgeBaseContext'
import { BotSessionProvider } from './contexts/BotSessionContext'
import { OnboardingProvider } from './contexts/OnboardingContext'
import { AppLayout } from './components/layout/AppLayout'
import { DefaultWorkspaceRedirect } from './components/kb/DefaultWorkspaceRedirect'
import { ActivityPage } from './pages/ActivityPage'
import { SettingsPage } from './pages/SettingsPage'
import { LocalAIOnboardingPage } from './pages/LocalAIOnboardingPage'
import { KnowledgeBaseWorkspaceLayout } from './components/kb/KnowledgeBaseWorkspaceLayout'
import { WorkspaceOverviewTab } from './pages/workspace/WorkspaceOverviewTab'
import { BotConversationsWorkspacePage } from './pages/workspace/BotConversationsWorkspacePage'
import { WorkspaceActivityTab } from './pages/workspace/WorkspaceActivityTab'
import { WorkspaceSettingsTab } from './pages/workspace/WorkspaceSettingsTab'
import { KnowledgeBaseCanvasPage } from './pages/workspace/KnowledgeBaseCanvasPage'

export default function App(): ReactElement {
  return (
    <HashRouter>
      <OnboardingProvider>
        <KnowledgeBaseProvider>
          <BotSessionProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="/" element={<DefaultWorkspaceRedirect />} />
                <Route path="/onboarding" element={<LocalAIOnboardingPage />} />
                <Route path="/knowledge-bases" element={<DefaultWorkspaceRedirect />} />
                <Route path="/knowledge-bases/:kbId" element={<KnowledgeBaseWorkspaceLayout />}>
                  <Route index element={<Navigate to="canvas" replace />} />
                  <Route path="overview" element={<WorkspaceOverviewTab />} />
                  <Route path="knowledge" element={<Navigate to="../overview" replace />} />
                  <Route path="bots" element={<Navigate to="../overview" replace />} />
                  <Route
                    path="bots/:botId/conversations"
                    element={<BotConversationsWorkspacePage />}
                  />
                  <Route path="activity" element={<WorkspaceActivityTab />} />
                  <Route path="settings" element={<WorkspaceSettingsTab />} />
                  <Route path="canvas" element={<KnowledgeBaseCanvasPage />} />
                </Route>
                <Route path="/activity" element={<ActivityPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/settings/ollama" element={<SettingsPage initialSection="ollama" />} />
                <Route
                  path="/settings/providers"
                  element={<SettingsPage initialSection="providers" />}
                />
                <Route
                  path="/settings/database"
                  element={<SettingsPage initialSection="database" />}
                />
                <Route
                  path="/settings/privacy"
                  element={<SettingsPage initialSection="privacy" />}
                />
                <Route path="*" element={<DefaultWorkspaceRedirect />} />
              </Route>
            </Routes>
          </BotSessionProvider>
        </KnowledgeBaseProvider>
      </OnboardingProvider>
    </HashRouter>
  )
}
