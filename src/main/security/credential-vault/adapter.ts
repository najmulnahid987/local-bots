import type { ISafeStorageAdapter, LinuxStorageBackend, SafeStorageDecryptionResult } from './types'

/**
 * Default production adapter delegating exclusively to Electron's asynchronous safeStorage APIs.
 * Synchronous safeStorage methods (deprecated for removal in Electron 46) are intentionally omitted.
 * Safely guards against invocation before app.whenReady() or in non-Electron environments.
 */
export class DefaultSafeStorageAdapter implements ISafeStorageAdapter {
  private getElectronModule(): typeof import('electron') | undefined {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron')
      if (electron && typeof electron === 'object') {
        return electron as typeof import('electron')
      }
      return undefined
    } catch {
      return undefined
    }
  }

  private getNativeSafeStorage(): typeof import('electron').safeStorage | undefined {
    const electron = this.getElectronModule()
    if (electron && 'safeStorage' in electron) {
      return electron.safeStorage
    }
    return undefined
  }

  public isAppReady(): boolean {
    const electron = this.getElectronModule()
    if (!electron?.app || typeof electron.app.isReady !== 'function') {
      return true
    }
    return electron.app.isReady()
  }

  public async isAsyncEncryptionAvailable(): Promise<boolean> {
    if (!this.isAppReady()) {
      return false
    }
    const safeStorage = this.getNativeSafeStorage()
    if (!safeStorage || typeof safeStorage.isAsyncEncryptionAvailable !== 'function') {
      return false
    }
    return safeStorage.isAsyncEncryptionAvailable()
  }

  public async encryptStringAsync(plainText: string): Promise<Buffer> {
    if (!this.isAppReady()) {
      throw new Error('Electron safeStorage cannot encrypt before app is ready')
    }
    const safeStorage = this.getNativeSafeStorage()
    if (!safeStorage || typeof safeStorage.encryptStringAsync !== 'function') {
      throw new Error('Electron safeStorage.encryptStringAsync is unavailable')
    }
    return safeStorage.encryptStringAsync(plainText)
  }

  public async decryptStringAsync(encrypted: Buffer): Promise<SafeStorageDecryptionResult> {
    if (!this.isAppReady()) {
      throw new Error('Electron safeStorage cannot decrypt before app is ready')
    }
    const safeStorage = this.getNativeSafeStorage()
    if (!safeStorage || typeof safeStorage.decryptStringAsync !== 'function') {
      throw new Error('Electron safeStorage.decryptStringAsync is unavailable')
    }
    return safeStorage.decryptStringAsync(encrypted)
  }

  public getSelectedStorageBackend(): LinuxStorageBackend {
    const safeStorage = this.getNativeSafeStorage()
    if (!safeStorage || typeof safeStorage.getSelectedStorageBackend !== 'function') {
      return 'unknown'
    }
    return safeStorage.getSelectedStorageBackend() as LinuxStorageBackend
  }
}
