import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  type CredentialBackendId,
  type CredentialRef,
  type CredentialStorageStatusDto,
  type CredentialVaultOptions,
  type EncryptionAvailabilityResult,
  type ISafeStorageAdapter,
  type SafeStorageDecryptionResult,
  CREDENTIAL_FILE_EXTENSION,
  TEMP_FILE_PREFIX,
  isValidCredentialRef,
  CredentialVaultError,
  EncryptionUnavailableError,
  LinuxWeakBackendRejectedError,
  InvalidCredentialRefError,
  CredentialNotFoundError,
  EncryptionFailureError,
  DecryptionFailureError,
  CorruptedCredentialFileError,
  FilesystemWriteError,
  FilesystemReplacementError,
  ConcurrentOperationConflictError
} from './types'
import { DefaultSafeStorageAdapter } from './adapter'

/**
 * Main-process service providing secure, hardware-backed credential vault storage.
 *
 * Invariants:
 * 1. Exclusively executed in the Electron Main process.
 * 2. Plaintext credentials are never written to disk, SQLite, or exposed across IPC.
 * 3. File storage uses opaque, unpredictable references (cred_<uuidv4>).
 * 4. Writes are atomic (exclusive temporary file creation + flush + atomic rename).
 * 5. Weak Linux backends (basic_text) are rejected.
 */
export class CredentialVault {
  private readonly vaultDir: string
  private readonly safeStorage: ISafeStorageAdapter
  private readonly platform: NodeJS.Platform
  private readonly activeMutationLocks = new Set<string>()

  constructor(options?: CredentialVaultOptions) {
    this.platform = options?.platform ?? process.platform
    this.safeStorage = options?.safeStorage ?? new DefaultSafeStorageAdapter()

    if (options?.vaultDir) {
      this.vaultDir = path.resolve(options.vaultDir)
    } else if (options?.userDataPath) {
      this.vaultDir = path.resolve(options.userDataPath, 'credentials')
    } else {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { app } = require('electron')
        if (app && typeof app.getPath === 'function') {
          this.vaultDir = path.resolve(app.getPath('userData'), 'credentials')
        } else {
          this.vaultDir = path.resolve(process.cwd(), 'credentials')
        }
      } catch {
        this.vaultDir = path.resolve(process.cwd(), 'credentials')
      }
    }
  }

  /**
   * Returns the absolute path of the local credential vault directory.
   */
  public getVaultDirectory(): string {
    return this.vaultDir
  }

  /**
   * Verifies operating-system encryption availability and evaluates platform-specific backends.
   * On Linux: strictly rejects `basic_text` obfuscation and unverified backends.
   */
  public async checkAvailability(): Promise<EncryptionAvailabilityResult> {
    const platform = this.platform

    try {
      if (typeof this.safeStorage.isAppReady === 'function' && !this.safeStorage.isAppReady()) {
        return {
          available: false,
          state: 'initializing',
          platform,
          backend: platform === 'win32' ? 'dpapi' : platform === 'darwin' ? 'keychain' : 'unknown',
          reason: 'APP_INITIALIZING'
        }
      }

      const isAsyncAvailable = await this.safeStorage.isAsyncEncryptionAvailable()

      if (platform === 'linux') {
        const hasBackendProbe = typeof this.safeStorage.getSelectedStorageBackend === 'function'
        const backend: CredentialBackendId = hasBackendProbe
          ? this.safeStorage.getSelectedStorageBackend!()
          : 'unknown'

        if (backend === 'basic_text') {
          return {
            available: false,
            state: 'basic_text_rejected',
            platform: 'linux',
            backend: 'basic_text',
            reason: 'LINUX_WEAK_BACKEND_REJECTED'
          }
        }

        if (hasBackendProbe && backend === 'unknown') {
          return {
            available: false,
            state: 'unknown_backend',
            platform: 'linux',
            backend: 'unknown',
            reason: isAsyncAvailable ? 'UNKNOWN_BACKEND_REJECTED' : 'ASYNC_ENCRYPTION_UNAVAILABLE'
          }
        }

        if (!isAsyncAvailable) {
          return {
            available: false,
            state:
              backend === 'gnome_libsecret' ||
              backend === 'kwallet' ||
              backend === 'kwallet5' ||
              backend === 'kwallet6'
                ? 'linux_keyring_locked'
                : 'linux_keyring_unavailable',
            platform: 'linux',
            backend,
            reason: 'ASYNC_ENCRYPTION_UNAVAILABLE'
          }
        }

        return {
          available: true,
          state: 'available',
          platform: 'linux',
          backend
        }
      }

      if (platform === 'win32' || platform === 'darwin') {
        const backend: CredentialBackendId = platform === 'win32' ? 'dpapi' : 'keychain'
        if (!isAsyncAvailable) {
          return {
            available: false,
            state: 'unavailable',
            platform,
            backend,
            reason: 'ASYNC_ENCRYPTION_UNAVAILABLE'
          }
        }

        return {
          available: true,
          state: 'available',
          platform,
          backend
        }
      }

      return {
        available: false,
        state: 'unknown_backend',
        platform,
        backend: 'unknown',
        reason: 'UNKNOWN_BACKEND_REJECTED'
      }
    } catch {
      return {
        available: false,
        state: 'unavailable',
        platform,
        backend: platform === 'win32' ? 'dpapi' : platform === 'darwin' ? 'keychain' : 'unknown',
        reason: 'ENCRYPTION_INITIALIZATION_FAILED'
      }
    }
  }

  /**
   * Returns a cross-platform status summary and non-secret remediation guidance
   * suitable for Settings UI and diagnostics.
   */
  public async getStorageStatus(): Promise<CredentialStorageStatusDto> {
    const check = await this.checkAvailability()
    const base = {
      available: check.available,
      state: check.state,
      platform: check.platform,
      backend: check.backend,
      isWeakFallbackRejected: check.state === 'basic_text_rejected',
      localOllamaAvailable: true as const
    }

    if (check.available) {
      const backendLabel =
        check.backend === 'dpapi'
          ? 'Windows DPAPI'
          : check.backend === 'keychain'
            ? 'macOS Keychain'
            : check.backend === 'gnome_libsecret'
              ? 'Linux GNOME Keyring / Secret Service'
              : check.backend.startsWith('kwallet')
                ? `Linux KDE Wallet (${check.backend})`
                : 'OS Credential Storage'
      return {
        ...base,
        summary: `OS-backed credential encryption is active (${backendLabel}).`
      }
    }

    if (check.state === 'initializing') {
      return {
        ...base,
        summary: 'OS credential storage is initializing.',
        guidance:
          'Wait for Orbit startup to finish, then click Retry Check. Local Ollama models do not require a keyring.'
      }
    }

    if (check.state === 'basic_text_rejected') {
      return {
        ...base,
        summary:
          'Orbit detected an insecure plaintext fallback (basic_text) on Linux and blocked saving cloud API keys.',
        guidance:
          'Install and unlock a Secret Service keyring (such as GNOME Keyring / libsecret or KDE Wallet) in your desktop session, then click Retry Check. Local Ollama models remain usable without an API key or keyring.'
      }
    }

    if (check.state === 'linux_keyring_locked') {
      return {
        ...base,
        summary: `Your Linux keyring (${check.backend}) is currently locked or inaccessible.`,
        guidance:
          'Unlock your GNOME Keyring or KDE Wallet in your desktop session, then click Retry Check. Existing encrypted credentials were preserved untouched, and local Ollama models remain usable.'
      }
    }

    if (check.state === 'linux_keyring_unavailable' || check.state === 'unknown_backend') {
      if (check.platform === 'linux') {
        return {
          ...base,
          summary: 'No supported Linux OS keyring backend was detected for storing cloud API keys.',
          guidance:
            'Start a desktop session with GNOME Keyring (libsecret) or KDE Wallet (kwallet5/kwallet6), then click Retry Check. Local Ollama models remain usable without a keyring.'
        }
      }
      return {
        ...base,
        summary: `Operating system '${check.platform}' credential storage backend is unsupported or unavailable.`,
        guidance:
          'Cloud API keys cannot be stored securely without a supported OS vault. Local Ollama models remain usable without an API key.'
      }
    }

    if (check.platform === 'darwin') {
      return {
        ...base,
        summary: 'macOS Keychain encryption is currently unavailable.',
        guidance:
          'Ensure your macOS login Keychain is unlocked in Keychain Access and allow Orbit access if prompted, then click Retry Check. Local Ollama models remain usable.'
      }
    }

    return {
      ...base,
      summary: 'OS-backed credential encryption is currently unavailable on this system.',
      guidance:
        'Verify your operating system user profile credential protection is active, then click Retry Check. Local Ollama models remain usable without an API key.'
    }
  }

  /**
   * Ensures a verified OS-backed encryption backend is available before encrypting or decrypting.
   */
  private async assertSecureStorageReady(
    operation: 'store' | 'retrieve' | 'replace'
  ): Promise<void> {
    const availability = await this.checkAvailability()
    if (availability.available) {
      return
    }

    const preservedNotice =
      operation === 'store' ? '' : ' Existing encrypted credentials were preserved untouched.'

    if (availability.reason === 'LINUX_WEAK_BACKEND_REJECTED') {
      throw new LinuxWeakBackendRejectedError(
        `Linux basic_text storage backend was detected and rejected. Secure OS keyring (GNOME Keyring or KDE Wallet) is required.${preservedNotice}`
      )
    }

    if (availability.state === 'linux_keyring_locked') {
      throw new EncryptionUnavailableError(
        `Linux keyring (${availability.backend}) is locked or inaccessible. Unlock your desktop keyring and retry.${preservedNotice}`
      )
    }

    if (availability.platform === 'linux') {
      throw new EncryptionUnavailableError(
        `No supported Linux OS keyring backend is available (GNOME Keyring or KDE Wallet required). Local Ollama remains usable without a keyring.${preservedNotice}`
      )
    }

    if (availability.platform === 'darwin') {
      throw new EncryptionUnavailableError(
        `macOS Keychain encryption is unavailable (${availability.reason ?? 'UNKNOWN'}). Unlock your login Keychain and retry.${preservedNotice}`
      )
    }

    throw new EncryptionUnavailableError(
      `Encryption is unavailable on this system: ${availability.reason ?? 'UNKNOWN'}.${preservedNotice}`
    )
  }

  /**
   * Stores an API credential in the encrypted vault.
   * Generates an opaque reference, encrypts ciphertext, writes via atomic temp file, and flushes to disk.
   */
  public async store(credential: string): Promise<CredentialRef> {
    if (typeof credential !== 'string' || credential.length === 0) {
      throw new CredentialVaultError('Credential cannot be empty', 'INVALID_CREDENTIAL_INPUT')
    }

    await this.assertSecureStorageReady('store')

    await this.ensureVaultDir()

    const credentialRef = `cred_${randomUUID()}` as CredentialRef
    const finalPath = this.getCredentialFilePath(credentialRef)

    // Verify file does not already exist
    try {
      await fs.promises.access(finalPath)
      throw new FilesystemWriteError(`Target credential file already exists: ${credentialRef}`)
    } catch (err: unknown) {
      const nodeErr = err as NodeJS.ErrnoException
      if (nodeErr.code !== 'ENOENT') {
        throw err
      }
    }

    // Encrypt in memory
    let encryptedBuffer: Buffer
    try {
      encryptedBuffer = await this.safeStorage.encryptStringAsync(credential)
    } catch {
      throw new EncryptionFailureError('Failed to encrypt credential with safeStorage')
    }

    // Atomic write protocol:
    // POSIX (Linux/macOS): mode 0o600 restricts read/write permissions to owner.
    // Windows (NTFS): mode affects only read-only attribute; user data directory DACLs protect file.
    const tempFileName = `${TEMP_FILE_PREFIX}${credentialRef}_${randomUUID()}.tmp`
    const tempFilePath = path.join(this.vaultDir, tempFileName)
    let fileHandle: fs.promises.FileHandle | null = null

    try {
      fileHandle = await fs.promises.open(tempFilePath, 'wx', 0o600)
      await fileHandle.write(encryptedBuffer)
      if (typeof fileHandle.sync === 'function') {
        await fileHandle.sync()
      }
      await fileHandle.close()
      fileHandle = null

      await fs.promises.rename(tempFilePath, finalPath)
    } catch (err: unknown) {
      if (fileHandle) {
        await fileHandle.close().catch(() => {})
      }
      await fs.promises.unlink(tempFilePath).catch(() => {})
      if (err instanceof CredentialVaultError) {
        throw err
      }
      const message = err instanceof Error ? err.message : 'Unknown write failure'
      throw new FilesystemWriteError(`Failed to persist credential file: ${message}`)
    }

    return credentialRef
  }

  /**
   * Retrieves and decrypts the credential referenced by credentialRef.
   * Returns plaintext only to the calling Main-process service.
   * Handles automatic key rotation when shouldReEncrypt is flagged.
   */
  public async retrieve(credentialRef: string): Promise<string> {
    this.assertValidCredentialRef(credentialRef)

    if (this.activeMutationLocks.has(credentialRef)) {
      throw new ConcurrentOperationConflictError(
        `Concurrent operation conflict for credential reference: ${credentialRef}`
      )
    }

    const finalPath = this.getCredentialFilePath(credentialRef)

    let encryptedBuffer: Buffer
    try {
      encryptedBuffer = await fs.promises.readFile(finalPath)
    } catch (err: unknown) {
      const nodeErr = err as NodeJS.ErrnoException
      if (nodeErr.code === 'ENOENT') {
        throw new CredentialNotFoundError(`Credential not found: ${credentialRef}`)
      }
      const message = err instanceof Error ? err.message : 'Unknown read failure'
      throw new FilesystemWriteError(`Failed to read credential file: ${message}`)
    }

    if (encryptedBuffer.length === 0) {
      throw new CorruptedCredentialFileError(
        `Credential file is empty or corrupted: ${credentialRef}`
      )
    }

    await this.assertSecureStorageReady('retrieve')

    let decryptResult: SafeStorageDecryptionResult
    try {
      decryptResult = await this.safeStorage.decryptStringAsync(encryptedBuffer)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown decryption failure'
      throw new DecryptionFailureError(
        `Failed to decrypt credential file (existing encrypted file preserved): ${message}`
      )
    }

    // Handle shouldReEncrypt rotation
    if (decryptResult.shouldReEncrypt) {
      try {
        await this.withMutationLock(credentialRef, async () => {
          const newEncrypted = await this.safeStorage.encryptStringAsync(decryptResult.result)
          const tempFileName = `${TEMP_FILE_PREFIX}${credentialRef}_${randomUUID()}.tmp`
          const tempFilePath = path.join(this.vaultDir, tempFileName)
          let fileHandle: fs.promises.FileHandle | null = null

          try {
            fileHandle = await fs.promises.open(tempFilePath, 'wx', 0o600)
            await fileHandle.write(newEncrypted)
            if (typeof fileHandle.sync === 'function') {
              await fileHandle.sync()
            }
            await fileHandle.close()
            fileHandle = null

            await fs.promises.rename(tempFilePath, finalPath)
          } catch {
            if (fileHandle) {
              await fileHandle.close().catch(() => {})
            }
            await fs.promises.unlink(tempFilePath).catch(() => {})
            // Preserve existing file on rotation failure; do not log or fail retrieval
          }
        })
      } catch {
        // If mutation lock was contested, skip rotation and return decrypted plaintext
      }
    }

    return decryptResult.result
  }

  /**
   * Replaces an existing encrypted credential with a new secret value.
   * Encrypts and writes the new file atomically before overwriting, guaranteeing that
   * the original credential remains intact if encryption or writing fails.
   */
  public async replace(credentialRef: string, newCredential: string): Promise<void> {
    this.assertValidCredentialRef(credentialRef)

    if (typeof newCredential !== 'string' || newCredential.length === 0) {
      throw new CredentialVaultError('Credential cannot be empty', 'INVALID_CREDENTIAL_INPUT')
    }

    await this.assertSecureStorageReady('replace')

    return this.withMutationLock(credentialRef, async () => {
      const finalPath = this.getCredentialFilePath(credentialRef)

      try {
        await fs.promises.access(finalPath)
      } catch (err: unknown) {
        const nodeErr = err as NodeJS.ErrnoException
        if (nodeErr.code === 'ENOENT') {
          throw new CredentialNotFoundError(
            `Credential not found for replacement: ${credentialRef}`
          )
        }
        throw err
      }

      // Encrypt new credential first; if encryption fails, existing file is untouched
      let encryptedBuffer: Buffer
      try {
        encryptedBuffer = await this.safeStorage.encryptStringAsync(newCredential)
      } catch {
        throw new EncryptionFailureError('Failed to encrypt replacement credential')
      }

      const tempFileName = `${TEMP_FILE_PREFIX}${credentialRef}_${randomUUID()}.tmp`
      const tempFilePath = path.join(this.vaultDir, tempFileName)
      let fileHandle: fs.promises.FileHandle | null = null

      try {
        fileHandle = await fs.promises.open(tempFilePath, 'wx', 0o600)
        await fileHandle.write(encryptedBuffer)
        if (typeof fileHandle.sync === 'function') {
          await fileHandle.sync()
        }
        await fileHandle.close()
        fileHandle = null

        await fs.promises.rename(tempFilePath, finalPath)
      } catch (err: unknown) {
        if (fileHandle) {
          await fileHandle.close().catch(() => {})
        }
        await fs.promises.unlink(tempFilePath).catch(() => {})
        if (err instanceof CredentialVaultError) {
          throw err
        }
        const message = err instanceof Error ? err.message : 'Unknown replacement failure'
        throw new FilesystemReplacementError(`Failed to replace credential file: ${message}`)
      }
    })
  }

  /**
   * Deletes a single credential file referenced by credentialRef.
   * Validates format, deletes strictly the target file, and guards against directory deletion.
   */
  public async delete(credentialRef: string): Promise<void> {
    this.assertValidCredentialRef(credentialRef)

    return this.withMutationLock(credentialRef, async () => {
      const finalPath = this.getCredentialFilePath(credentialRef)

      try {
        await fs.promises.access(finalPath)
      } catch (err: unknown) {
        const nodeErr = err as NodeJS.ErrnoException
        if (nodeErr.code === 'ENOENT') {
          throw new CredentialNotFoundError(`Credential not found for deletion: ${credentialRef}`)
        }
        throw err
      }

      try {
        await fs.promises.unlink(finalPath)
      } catch (err: unknown) {
        const nodeErr = err as NodeJS.ErrnoException
        if (nodeErr.code === 'ENOENT') {
          throw new CredentialNotFoundError(`Credential not found for deletion: ${credentialRef}`)
        }
        const message = err instanceof Error ? err.message : 'Unknown deletion failure'
        throw new FilesystemWriteError(`Failed to delete credential file: ${message}`)
      }
    })
  }

  /**
   * Checks whether a credential reference file currently exists on disk.
   */
  public async exists(credentialRef: string): Promise<boolean> {
    if (!isValidCredentialRef(credentialRef)) {
      return false
    }
    try {
      const finalPath = this.getCredentialFilePath(credentialRef)
      const stat = await fs.promises.lstat(finalPath)
      return stat.isFile() && !stat.isSymbolicLink()
    } catch {
      return false
    }
  }

  /**
   * Synchronously checks whether a credential reference file currently exists on disk.
   * Invariant: Never follows symbolic links; strictly verifies that target is a regular file.
   */
  public existsSync(credentialRef: string): boolean {
    if (!isValidCredentialRef(credentialRef)) {
      return false
    }
    try {
      const finalPath = this.getCredentialFilePath(credentialRef)
      const stat = fs.lstatSync(finalPath)
      return stat.isFile() && !stat.isSymbolicLink()
    } catch {
      return false
    }
  }

  /**
   * Enumerates all valid encrypted credential references currently present in the vault directory.
   * Invariant: Never follows symbolic links; ignores unrecognized files and temp files.
   */
  public async listStoredCredentialRefs(): Promise<CredentialRef[]> {
    try {
      await this.ensureVaultDir()
      const entries = await fs.promises.readdir(this.vaultDir, { withFileTypes: true })
      const refs: CredentialRef[] = []

      for (const entry of entries) {
        if (!entry.isFile() || entry.isSymbolicLink()) {
          continue
        }
        if (!entry.name.endsWith(CREDENTIAL_FILE_EXTENSION)) {
          continue
        }
        const candidateRef = entry.name.slice(0, -CREDENTIAL_FILE_EXTENSION.length)
        if (isValidCredentialRef(candidateRef)) {
          refs.push(candidateRef)
        }
      }

      return refs
    } catch (err: unknown) {
      const nodeErr = err as NodeJS.ErrnoException
      if (nodeErr.code === 'ENOENT') {
        return []
      }
      const message = err instanceof Error ? err.message : 'Unknown readdir failure'
      throw new FilesystemWriteError(`Failed to list credential files: ${message}`)
    }
  }

  /**
   * Cleans up stale temporary files older than maxAgeMs (default 24h).
   * Invariant: Only touches files matching TEMP_FILE_PREFIX; never deletes directories or symlinks.
   */
  public async cleanStaleTempFiles(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<number> {
    try {
      await this.ensureVaultDir()
      const entries = await fs.promises.readdir(this.vaultDir, { withFileTypes: true })
      let cleanedCount = 0
      const now = Date.now()

      for (const entry of entries) {
        if (!entry.isFile() || entry.isSymbolicLink()) {
          continue
        }
        if (!entry.name.startsWith(TEMP_FILE_PREFIX)) {
          continue
        }

        const fullPath = path.join(this.vaultDir, entry.name)
        try {
          const stat = await fs.promises.lstat(fullPath)
          if (now - stat.mtimeMs > maxAgeMs) {
            await fs.promises.unlink(fullPath)
            cleanedCount++
          }
        } catch {
          // Ignore individual file removal errors during cleanup
        }
      }

      return cleanedCount
    } catch (err: unknown) {
      const nodeErr = err as NodeJS.ErrnoException
      if (nodeErr.code === 'ENOENT') {
        return 0
      }
      const message = err instanceof Error ? err.message : 'Unknown temp cleanup failure'
      throw new FilesystemWriteError(`Failed to clean temp files: ${message}`)
    }
  }

  /**
   * Canonical path resolution and boundary verification.
   * Hard-blocks path traversal, absolute injection, and null byte exploits.
   */
  private getCredentialFilePath(credentialRef: string): string {
    this.assertValidCredentialRef(credentialRef)
    const filePath = path.join(this.vaultDir, `${credentialRef}${CREDENTIAL_FILE_EXTENSION}`)
    const resolvedPath = path.resolve(filePath)
    const resolvedVaultDir = path.resolve(this.vaultDir)

    if (!resolvedPath.startsWith(resolvedVaultDir + path.sep)) {
      throw new InvalidCredentialRefError(
        `Invalid credential reference (path traversal detected): ${credentialRef}`
      )
    }

    return filePath
  }

  /**
   * Asserts that a credential reference matches the strict cred_<uuidv4> format.
   */
  private assertValidCredentialRef(credentialRef: unknown): asserts credentialRef is CredentialRef {
    if (!isValidCredentialRef(credentialRef)) {
      throw new InvalidCredentialRefError(
        `Invalid credential reference format: ${typeof credentialRef === 'string' ? credentialRef : 'non-string'}`
      )
    }
  }

  /**
   * Ensures the vault storage directory exists with owner-only access permissions.
   */
  private async ensureVaultDir(): Promise<void> {
    await fs.promises.mkdir(this.vaultDir, { recursive: true, mode: 0o700 })
  }

  /**
   * Concurrency lock runner for mutation operations on a specific credential reference.
   * Protects against race conditions between concurrent replacements, deletions, and reads.
   */
  private async withMutationLock<T>(credentialRef: string, fn: () => Promise<T>): Promise<T> {
    if (this.activeMutationLocks.has(credentialRef)) {
      throw new ConcurrentOperationConflictError(
        `Concurrent operation conflict for credential reference: ${credentialRef}`
      )
    }
    this.activeMutationLocks.add(credentialRef)
    try {
      return await fn()
    } finally {
      this.activeMutationLocks.delete(credentialRef)
    }
  }
}
