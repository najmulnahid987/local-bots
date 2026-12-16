import { ReactElement, useState } from 'react'
import { ProviderConnectionsSection } from '../components/settings/ProviderConnectionsSection'
import { OllamaSettingsSection } from '../components/settings/OllamaSettingsSection'
import { DatabaseHealthSection } from '../components/settings/DatabaseHealthSection'
import { PrivacyTransparencySection } from '../components/settings/PrivacyTransparencySection'

export type SettingsSectionId = 'all' | 'ollama' | 'providers' | 'database' | 'privacy'

export interface SettingsPageProps {
  readonly initialSection?: SettingsSectionId
}

const SETTINGS_TABS: ReadonlyArray<{ readonly id: SettingsSectionId; readonly label: string }> = [
  { id: 'all', label: 'All Settings' },
  { id: 'ollama', label: 'Ollama — Local AI' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'database', label: 'Database & Diagnostics' },
  { id: 'privacy', label: 'Privacy & Storage' }
]

export function SettingsPage({ initialSection = 'all' }: SettingsPageProps = {}): ReactElement {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection)
  const [trackedInitialSection, setTrackedInitialSection] =
    useState<SettingsSectionId>(initialSection)

  if (initialSection !== trackedInitialSection) {
    setTrackedInitialSection(initialSection)
    setActiveSection(initialSection)
  }

  const handleSelectTab = (tabId: SettingsSectionId): void => {
    setActiveSection(tabId)
    if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
      const nextHash = tabId === 'all' ? '#/settings' : `#/settings/${tabId}`
      window.history.replaceState(null, '', nextHash)
    }
  }

  const showOllama = activeSection === 'all' || activeSection === 'ollama'
  const showProviders = activeSection === 'all' || activeSection === 'providers'
  const showDatabase = activeSection === 'all' || activeSection === 'database'
  const showPrivacy = activeSection === 'all' || activeSection === 'privacy'

  return (
    <div className="page-container settings-page">
      <header className="page-header settings-page-header">
        <h1 className="page-title">Settings</h1>
        <p className="page-description">Manage local AI, providers, diagnostics, and privacy.</p>

        <nav
          aria-label="Settings sections"
          className="settings-section-nav"
          data-testid="settings-section-nav"
        >
          {SETTINGS_TABS.map((tab) => {
            const isSelected = activeSection === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                className={`settings-nav-pill ${isSelected ? 'is-active' : ''}`}
                aria-current={isSelected ? 'page' : undefined}
                onClick={() => handleSelectTab(tab.id)}
                data-testid={`settings-nav-${tab.id}`}
              >
                {tab.label}
              </button>
            )
          })}
        </nav>
      </header>

      <div className="settings-sections-stack">
        {showOllama && <OllamaSettingsSection />}
        {showProviders && <ProviderConnectionsSection />}
        {showDatabase && <DatabaseHealthSection />}
        {showPrivacy && <PrivacyTransparencySection />}
      </div>
    </div>
  )
}
