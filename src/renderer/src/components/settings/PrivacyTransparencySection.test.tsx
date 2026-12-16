// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { PrivacyTransparencySection } from './PrivacyTransparencySection'
import type { LocalStorageInfoDto } from '../../../../shared/privacy'

describe('PrivacyTransparencySection (Step 9.9)', () => {
  const dummyStorageInfo: LocalStorageInfoDto = {
    userDataPath: 'C:\\Users\\User\\AppData\\Roaming\\voyaro',
    databasePath: 'C:\\Users\\User\\AppData\\Roaming\\voyaro\\database\\app.sqlite',
    documentsPath: 'C:\\Users\\User\\AppData\\Roaming\\voyaro\\documents',
    credentialsPath: 'C:\\Users\\User\\AppData\\Roaming\\voyaro\\credentials',
    platform: 'win32',
    encryptionAvailable: true,
    encryptionBackend: 'dpapi',
    databaseSizeBytes: 2097152,
    walSizeBytes: 131072
  }

  let mockGetStorageInfo: ReturnType<typeof vi.fn>
  let mockOpenStorageFolder: ReturnType<typeof vi.fn>

  beforeEach(() => {
    mockGetStorageInfo = vi.fn().mockResolvedValue(dummyStorageInfo)
    mockOpenStorageFolder = vi.fn().mockResolvedValue({ success: true, target: 'userData' })

    window.api = {
      ...window.api,
      privacy: {
        getStorageInfo: mockGetStorageInfo,
        openStorageFolder: mockOpenStorageFolder
      }
    } as unknown as typeof window.api
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('1. renders the three decorated privacy pillars and compact local storage card', async () => {
    render(<PrivacyTransparencySection />)

    expect(screen.getByTestId('privacy-transparency-section')).toBeTruthy()
    expect(screen.getByTestId('privacy-overview-card')).toBeTruthy()
    expect(screen.getByTestId('local-storage-card')).toBeTruthy()
    expect(screen.getByText('A commitment from the Orbit Team')).toBeTruthy()
    expect(screen.getByText('— The Orbit Team')).toBeTruthy()

    expect(screen.getByText('1. Your API keys')).toBeTruthy()
    expect(
      screen.getByText(
        /Orbit protects stored keys using your operating system's secure storage/i
      )
    ).toBeTruthy()

    expect(screen.getByText('2. Your documents')).toBeTruthy()
    expect(
      screen.getByText(/Your original documents remain on your computer by default/i)
    ).toBeTruthy()

    expect(screen.getByText('3. General privacy')).toBeTruthy()
    expect(
      screen.getByText(
        /Orbit is made for people who want more control over their digital workspace/i
      )
    ).toBeTruthy()
  })

  it('2. loads and renders authoritative storage paths and encryption status', async () => {
    render(<PrivacyTransparencySection />)

    await waitFor(() => {
      expect(mockGetStorageInfo).toHaveBeenCalled()
      expect(screen.getByTestId('app-data-path-val').textContent).toContain(
        dummyStorageInfo.userDataPath
      )
      expect(screen.getByTestId('database-path-val').textContent).toContain(
        dummyStorageInfo.databasePath
      )
      expect(screen.getByTestId('documents-path-val').textContent).toContain(
        dummyStorageInfo.documentsPath
      )
      expect(screen.getByTestId('credentials-path-val').textContent).toContain(
        dummyStorageInfo.credentialsPath
      )
      expect(screen.getByTestId('encryption-status-val').textContent).toContain('dpapi')
    })
  })

  it('3. triggers safe folder open actions for allowlisted targets', async () => {
    render(<PrivacyTransparencySection />)

    await waitFor(() => {
      expect(screen.getByTestId('btn-open-userdata-folder')).toBeTruthy()
    })

    const appDataBtn = screen.getByTestId('btn-open-userdata-folder')
    fireEvent.click(appDataBtn)

    await waitFor(() => {
      expect(mockOpenStorageFolder).toHaveBeenCalledWith('userData')
      expect(screen.getByTestId('privacy-action-success')).toBeTruthy()
    })

    const docsBtn = screen.getByTestId('btn-open-documents-folder')
    fireEvent.click(docsBtn)

    await waitFor(() => {
      expect(mockOpenStorageFolder).toHaveBeenCalledWith('documents')
    })

    const dbBtn = screen.getByTestId('btn-open-database-folder')
    fireEvent.click(dbBtn)

    await waitFor(() => {
      expect(mockOpenStorageFolder).toHaveBeenCalledWith('database')
    })
  })

  it('4. displays error notification when folder open action fails', async () => {
    mockOpenStorageFolder.mockRejectedValueOnce(new Error('OS folder access failed'))

    render(<PrivacyTransparencySection />)

    await waitFor(() => {
      expect(screen.getByTestId('btn-open-userdata-folder')).toBeTruthy()
    })

    const appDataBtn = screen.getByTestId('btn-open-userdata-folder')
    fireEvent.click(appDataBtn)

    await waitFor(() => {
      expect(screen.getByTestId('privacy-action-error').textContent).toContain(
        'OS folder access failed'
      )
    })
  })
})
