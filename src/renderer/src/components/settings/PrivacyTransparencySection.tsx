import { ReactElement, useState, useEffect, useCallback } from 'react'
import {
  Shield,
  ShieldCheck,
  HardDrive,
  KeyRound,
  FileText,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
  Lock,
  Loader2
} from 'lucide-react'
import type { LocalStorageInfoDto, StorageTarget } from '../../../../shared/privacy'

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`
}

const PRIVACY_PILLARS = [
  {
    number: '1',
    title: '1. Your API keys',
    icon: KeyRound,
    toneClass: 'is-keys',
    body: "We understand that an API key is more than a simple setting; it is access to your AI account. That's why Orbit protects stored keys using your operating system's secure storage. You remain in control of the providers you connect."
  },
  {
    number: '2',
    title: '2. Your documents',
    icon: FileText,
    toneClass: 'is-docs',
    body: 'Your original documents remain on your computer by default. Orbit processes and indexes your knowledge locally to help you find relevant information. When you use a cloud AI model, relevant document excerpts may be sent to that provider to generate an answer.'
  },
  {
    number: '3',
    title: '3. General privacy',
    icon: ShieldCheck,
    toneClass: 'is-general',
    body: 'Orbit is made for people who want more control over their digital workspace. Your Bots, conversations, and Knowledge Bases are stored locally. You choose which AI services become part of your workflow.'
  }
] as const

export function PrivacyTransparencySection(): ReactElement {
  const [storageInfo, setStorageInfo] = useState<LocalStorageInfoDto | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)
  const [isOpeningFolder, setIsOpeningFolder] = useState<string | null>(null)

  useEffect(() => {
    let isCancelled = false

    const loadStorageInfo = async (): Promise<void> => {
      setIsLoading(true)
      try {
        if (window.api?.privacy?.getStorageInfo) {
          const info = await window.api.privacy.getStorageInfo()
          if (!isCancelled) setStorageInfo(info)
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          const msg = err instanceof Error ? err.message : 'Failed to retrieve storage info.'
          setActionError(msg)
        }
      } finally {
        if (!isCancelled) setIsLoading(false)
      }
    }

    void loadStorageInfo()
    return () => {
      isCancelled = true
    }
  }, [])

  const handleOpenFolder = useCallback(async (target: StorageTarget): Promise<void> => {
    setIsOpeningFolder(target)
    setActionError(null)
    setActionSuccess(null)
    try {
      if (!window.api?.privacy?.openStorageFolder) {
        throw new Error('Privacy API bridge is unavailable.')
      }
      const res = await window.api.privacy.openStorageFolder(target)
      if (res.success) {
        setActionSuccess(
          `Opened application folder (${target}) in your operating system file manager.`
        )
      } else {
        setActionError(res.error ?? `Failed to open folder (${target}).`)
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to open ${target} folder.`
      setActionError(msg)
    } finally {
      setIsOpeningFolder(null)
    }
  }, [])

  return (
    <section
      className="settings-section"
      data-testid="privacy-transparency-section"
      aria-labelledby="privacy-settings-title"
    >
      <div className="settings-section-header">
        <div className="section-title-group">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Shield size={20} className="text-accent inline-icon" aria-hidden="true" />
            <h2 id="privacy-settings-title" className="section-title">
              Privacy &amp; Transparency
            </h2>
          </div>
          <p className="section-description">
            How Orbit keeps your API keys, documents, and workspace under your control.
          </p>
        </div>
      </div>

      {actionSuccess && (
        <div
          className="section-notification section-notification-success"
          role="status"
          data-testid="privacy-action-success"
        >
          <CheckCircle2 size={16} className="inline-icon" aria-hidden="true" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {actionError && (
        <div
          className="section-alert section-alert-error"
          role="alert"
          data-testid="privacy-action-error"
        >
          <AlertCircle size={18} className="alert-icon" aria-hidden="true" />
          <div className="alert-body">
            <strong>Privacy Action Notice</strong>
            <p>{actionError}</p>
          </div>
        </div>
      )}

      {/* Official Orbit Team Privacy Commitment Card */}
      <article
        className="orbit-team-trust-card"
        data-testid="privacy-overview-card"
        aria-label="Privacy Commitment from the Orbit Team"
      >
        <header className="orbit-team-trust-header">
          <div className="orbit-team-trust-identity">
            <span className="orbit-team-trust-emblem" aria-hidden="true">
              <ShieldCheck size={19} />
            </span>
            <div>
              <span className="orbit-team-trust-eyebrow">A commitment from the Orbit Team</span>
              <h3 className="orbit-team-trust-heading">Your Privacy, Built Into Orbit</h3>
            </div>
          </div>
          <span className="orbit-team-trust-badge">Orbit Team</span>
        </header>

        <div className="orbit-team-trust-sections">
          {PRIVACY_PILLARS.map((pillar) => {
            const Icon = pillar.icon
            return (
              <section key={pillar.number} className={`orbit-team-trust-item ${pillar.toneClass}`}>
                <div className="orbit-team-trust-item-marker" aria-hidden="true">
                  <span className={`privacy-pillar-icon ${pillar.toneClass}`}>
                    <Icon size={16} />
                  </span>
                </div>
                <div className="orbit-team-trust-item-content">
                  <h4 className="orbit-team-trust-item-title">{pillar.title}</h4>
                  <p className="orbit-team-trust-item-body">{pillar.body}</p>
                </div>
              </section>
            )
          })}
        </div>

        <footer className="orbit-team-trust-footer">
          <span className="orbit-team-trust-signature">— The Orbit Team</span>
          <span className="orbit-team-trust-meta">
            Local-first workspace · OS-encrypted credentials
          </span>
        </footer>
      </article>

      {/* Compact Local Storage & OS Encryption Card */}
      <div className="workspace-settings-card privacy-storage-card" data-testid="local-storage-card">
        <div className="privacy-storage-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HardDrive size={17} className="text-secondary" aria-hidden="true" />
            <strong style={{ fontSize: '14.5px' }}>Local Storage &amp; Protection</strong>
          </div>

          <div data-testid="encryption-status-val">
            {storageInfo?.encryptionAvailable ? (
              <span className="privacy-status-pill is-active">
                <Lock size={12} aria-hidden="true" />
                OS Storage Active ({storageInfo.encryptionBackend ?? 'Hardware/OS'})
              </span>
            ) : !isLoading ? (
              <span className="privacy-status-pill is-warn">
                Unavailable or Weak Backend Blocked
              </span>
            ) : null}
          </div>
        </div>

        {isLoading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 0' }}>
            <Loader2 size={15} className="spinner" />
            <span style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
              Loading storage locations...
            </span>
          </div>
        ) : storageInfo ? (
          <dl className="settings-metadata-list" data-testid="storage-paths-list">
            <div className="settings-metadata-row">
              <dt className="settings-metadata-key">Application Data</dt>
              <dd className="settings-metadata-val" data-testid="app-data-path-val">
                <code>{storageInfo.userDataPath}</code>
              </dd>
            </div>
            <div className="settings-metadata-row">
              <dt className="settings-metadata-key">SQLite Database</dt>
              <dd className="settings-metadata-val" data-testid="database-path-val">
                <code>{storageInfo.databasePath}</code>
                <span className="privacy-size-meta">
                  {formatBytes(storageInfo.databaseSizeBytes)} DB ·{' '}
                  {formatBytes(storageInfo.walSizeBytes)} WAL
                </span>
              </dd>
            </div>
            <div className="settings-metadata-row">
              <dt className="settings-metadata-key">Documents</dt>
              <dd className="settings-metadata-val" data-testid="documents-path-val">
                <code>{storageInfo.documentsPath}</code>
              </dd>
            </div>
            <div className="settings-metadata-row">
              <dt className="settings-metadata-key">Credentials</dt>
              <dd className="settings-metadata-val" data-testid="credentials-path-val">
                <code>{storageInfo.credentialsPath}</code>
              </dd>
            </div>
          </dl>
        ) : null}

        <div className="privacy-storage-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => handleOpenFolder('userData')}
            disabled={isOpeningFolder !== null}
            data-testid="btn-open-userdata-folder"
          >
            <FolderOpen size={14} className="inline-icon" aria-hidden="true" />
            <span>{isOpeningFolder === 'userData' ? 'Opening...' : 'Show App Data Folder'}</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => handleOpenFolder('documents')}
            disabled={isOpeningFolder !== null}
            data-testid="btn-open-documents-folder"
          >
            <FolderOpen size={14} className="inline-icon" aria-hidden="true" />
            <span>
              {isOpeningFolder === 'documents' ? 'Opening...' : 'Show Documents Folder'}
            </span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => handleOpenFolder('database')}
            disabled={isOpeningFolder !== null}
            data-testid="btn-open-database-folder"
          >
            <FolderOpen size={14} className="inline-icon" aria-hidden="true" />
            <span>{isOpeningFolder === 'database' ? 'Opening...' : 'Show Database Folder'}</span>
          </button>
        </div>
      </div>
    </section>
  )
}
