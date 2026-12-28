import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  ORBIT_APP_ID,
  ORBIT_PRODUCT_NAME,
  LEGACY_USER_DATA_DIR_NAME,
  configureLegacyCompatibleUserDataPath,
  hasExplicitUserDataDirSwitch,
  resolveLegacyUserDataPath,
  type UserDataAppLike
} from './user-data-path'
import { DatabaseManager } from './database/connection'
import { DocumentStorageManager } from './documents/document-storage-manager'
import { KnowledgeBaseManager } from './services/knowledge-base-manager'
import { KnowledgeBaseRepository } from './database/repositories/knowledge-base-repository'
import { PrivacyService } from './services/privacy-service'
import { CredentialVault } from './security/credential-vault/credential-vault'
import type {
  ISafeStorageAdapter,
  LinuxStorageBackend,
  SafeStorageDecryptionResult
} from './security/credential-vault/types'

class InMemoryTestSafeStorageAdapter implements ISafeStorageAdapter {
  private readonly key = crypto.randomBytes(32)

  public async isAsyncEncryptionAvailable(): Promise<boolean> {
    return true
  }

  public async encryptStringAsync(plainText: string): Promise<Buffer> {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([iv, tag, encrypted])
  }

  public async decryptStringAsync(encrypted: Buffer): Promise<SafeStorageDecryptionResult> {
    const iv = encrypted.subarray(0, 12)
    const tag = encrypted.subarray(12, 28)
    const data = encrypted.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv)
    decipher.setAuthTag(tag)
    return {
      shouldReEncrypt: false,
      result: Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    }
  }

  public getSelectedStorageBackend(): LinuxStorageBackend {
    return 'gnome_libsecret'
  }
}

function createFakeElectronApp(
  appDataDir: string,
  initialUserDataDir: string,
  switches: readonly string[] = []
): UserDataAppLike & { setPathCalls: Array<{ name: string; targetPath: string }> } {
  let currentUserData = initialUserDataDir
  const switchSet = new Set(switches)
  const setPathCalls: Array<{ name: string; targetPath: string }> = []

  return {
    setPathCalls,
    commandLine: {
      hasSwitch: (name: string) => switchSet.has(name)
    },
    getPath: (name: 'appData' | 'userData') => {
      return name === 'appData' ? appDataDir : currentUserData
    },
    setPath: (name: 'userData', targetPath: string) => {
      setPathCalls.push({ name, targetPath })
      if (name === 'userData') {
        currentUserData = targetPath
      }
    }
  }
}

describe('Orbit Identity & Legacy User Data Path Alignment (Step 17.2.1)', () => {
  const projectRoot = path.resolve(__dirname, '../..')
  let tempRoot: string

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-userdata-align-'))
  })

  afterEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true })
  })

  it('1. verifies Orbit application identity is consistent across packaging and renderer metadata', async () => {
    const builderYml = await fs.promises.readFile(
      path.join(projectRoot, 'electron-builder.yml'),
      'utf8'
    )
    const rendererHtml = await fs.promises.readFile(
      path.join(projectRoot, 'src/renderer/index.html'),
      'utf8'
    )
    const mainIndex = await fs.promises.readFile(
      path.join(projectRoot, 'src/main/index.ts'),
      'utf8'
    )
    const pkgJson = JSON.parse(
      await fs.promises.readFile(path.join(projectRoot, 'package.json'), 'utf8')
    ) as Record<string, unknown>

    expect(builderYml).toMatch(/^appId:\s*com\.orbit\.app$/m)
    expect(builderYml).toMatch(/^productName:\s*Orbit$/m)
    expect(builderYml).toMatch(/^\s*executableName:\s*Orbit$/m)
    expect(builderYml).not.toContain('com.electron.app')
    expect(builderYml).not.toContain('example.com')

    expect(pkgJson.author).toBeUndefined()
    expect(pkgJson.homepage).toBeUndefined()
    expect(JSON.stringify(pkgJson)).not.toContain('example.com')
    expect(JSON.stringify(pkgJson)).not.toContain('electron-vite.org')

    expect(rendererHtml).toContain(`<title>${ORBIT_PRODUCT_NAME}</title>`)
    expect(mainIndex).toContain(`electronApp.setAppUserModelId(ORBIT_APP_ID)`)
    expect(ORBIT_APP_ID).toBe('com.orbit.app')
  })

  it('2. preserves existing package.json internal name and legacy userData identifier', async () => {
    const pkgJson = JSON.parse(
      await fs.promises.readFile(path.join(projectRoot, 'package.json'), 'utf8')
    ) as Record<string, unknown>

    expect(pkgJson.name).toBe('local-first-ai-workspace')
    expect(LEGACY_USER_DATA_DIR_NAME).toBe('local-first-ai-workspace')
  })

  it('3. configures userData in src/main/index.ts before app.whenReady() and before any app.getPath("userData") call', async () => {
    const mainIndex = await fs.promises.readFile(
      path.join(projectRoot, 'src/main/index.ts'),
      'utf8'
    )

    const configCallIdx = mainIndex.indexOf('\nconfigureLegacyCompatibleUserDataPath(app)')
    const whenReadyIdx = mainIndex.indexOf('app.whenReady().then(')
    const firstGetUserDataIdx = mainIndex.indexOf("app.getPath('userData')")

    expect(configCallIdx).toBeGreaterThan(-1)
    expect(whenReadyIdx).toBeGreaterThan(configCallIdx)
    expect(firstGetUserDataIdx).toBeGreaterThan(whenReadyIdx)
  })

  it('4. preserves the legacy <appData>/local-first-ai-workspace userData path and respects --user-data-dir overrides', () => {
    const appDataDir = path.join(tempRoot, 'AppData', 'Roaming')
    const orbitDefaultDir = path.join(appDataDir, ORBIT_PRODUCT_NAME)
    const fakeApp = createFakeElectronApp(appDataDir, orbitDefaultDir)

    const expectedLegacyPath = resolveLegacyUserDataPath(fakeApp)
    expect(expectedLegacyPath).toBe(path.join(appDataDir, 'local-first-ai-workspace'))

    const result = configureLegacyCompatibleUserDataPath(fakeApp, { argv: ['Orbit.exe'] })
    expect(result.preservedLegacyPath).toBe(true)
    expect(result.usedCliOverride).toBe(false)
    expect(result.userDataPath).toBe(expectedLegacyPath)
    expect(fakeApp.setPathCalls).toEqual([{ name: 'userData', targetPath: expectedLegacyPath }])
    expect(fs.existsSync(expectedLegacyPath)).toBe(true)
    expect(fs.existsSync(orbitDefaultDir)).toBe(false)

    // Verify explicit --user-data-dir CLI override is respected for isolated tests
    const customDir = path.join(tempRoot, 'custom-smoke-dir')
    const overrideApp = createFakeElectronApp(appDataDir, customDir, ['user-data-dir'])
    expect(hasExplicitUserDataDirSwitch(overrideApp, ['Orbit.exe'])).toBe(true)

    const overrideResult = configureLegacyCompatibleUserDataPath(overrideApp, {
      argv: ['Orbit.exe', `--user-data-dir=${customDir}`]
    })
    expect(overrideResult.usedCliOverride).toBe(true)
    expect(overrideResult.preservedLegacyPath).toBe(false)
    expect(overrideResult.userDataPath).toBe(customDir)
    expect(overrideApp.setPathCalls).toHaveLength(0)
  })

  it('5. ensures all Main-process services resolve the exact same preserved userData directory', async () => {
    const appDataDir = path.join(tempRoot, 'Roaming')
    const fakeApp = createFakeElectronApp(appDataDir, path.join(appDataDir, ORBIT_PRODUCT_NAME))
    const { userDataPath } = configureLegacyCompatibleUserDataPath(fakeApp, { argv: ['Orbit.exe'] })

    const dbManager = new DatabaseManager()
    try {
      const initResult = dbManager.initialize(userDataPath)
      const db = dbManager.getDatabase()
      const kbRepo = new KnowledgeBaseRepository(db)
      const kbManager = new KnowledgeBaseManager({ repository: kbRepo, userDataPath })
      const storageManager = new DocumentStorageManager({ userDataPath })
      const vault = new CredentialVault({
        vaultDir: path.join(userDataPath, 'credentials'),
        safeStorage: new InMemoryTestSafeStorageAdapter(),
        platform: 'linux'
      })
      const privacyService = new PrivacyService({
        userDataPath,
        credentialVault: vault,
        platform: 'win32'
      })

      const storageInfo = await privacyService.getStorageInfo()
      expect(storageInfo.userDataPath).toBe(path.resolve(userDataPath))
      expect(initResult.dbPath).toBe(storageInfo.databasePath)
      expect(kbManager.getDocumentsDirectory()).toBe(storageInfo.documentsPath)
      expect(storageManager.getDocumentsDirectory()).toBe(storageInfo.documentsPath)
      expect(vault.getVaultDirectory()).toBe(storageInfo.credentialsPath)
    } finally {
      dbManager.close()
    }
  })

  it('6. preserves CredentialVault encryption behavior and existing database/document/credential files without relocation or deletion', async () => {
    const appDataDir = path.join(tempRoot, 'Roaming')
    const legacyUserData = path.join(appDataDir, LEGACY_USER_DATA_DIR_NAME)
    const dbDir = path.join(legacyUserData, 'database')
    const docsDir = path.join(
      legacyUserData,
      'documents',
      '11111111-1111-4111-8111-111111111111',
      'originals'
    )
    const credsDir = path.join(legacyUserData, 'credentials')

    await fs.promises.mkdir(dbDir, { recursive: true })
    await fs.promises.mkdir(docsDir, { recursive: true })
    await fs.promises.mkdir(credsDir, { recursive: true })

    // Seed existing legacy files (SQLite DB, document, credential, and model cache)
    const seedDbManager = new DatabaseManager()
    seedDbManager.initialize(legacyUserData)
    seedDbManager
      .getDatabase()
      .exec('CREATE TABLE IF NOT EXISTS legacy_sentinel (id INTEGER PRIMARY KEY, label TEXT)')
    seedDbManager
      .getDatabase()
      .prepare('INSERT INTO legacy_sentinel (label) VALUES (?)')
      .run('keep-me')
    seedDbManager.close()

    const docFile = path.join(docsDir, '22222222-2222-4222-8222-222222222222.txt')
    await fs.promises.writeFile(docFile, 'legacy knowledge document', 'utf8')

    const adapter = new InMemoryTestSafeStorageAdapter()
    const vaultBefore = new CredentialVault({
      vaultDir: credsDir,
      safeStorage: adapter,
      platform: 'linux'
    })
    const existingCredRef = await vaultBefore.store('sk-legacy-orbit-key-12345')
    const existingCredFile = path.join(credsDir, `${existingCredRef}.enc`)

    const cacheFile = path.join(legacyUserData, 'discovered-models-cache.json')
    await fs.promises.writeFile(cacheFile, '{"models":["gpt-4o"]}', 'utf8')

    // Run Orbit userData path alignment
    const fakeApp = createFakeElectronApp(appDataDir, path.join(appDataDir, ORBIT_PRODUCT_NAME))
    const { userDataPath } = configureLegacyCompatibleUserDataPath(fakeApp, { argv: ['Orbit.exe'] })

    expect(userDataPath).toBe(legacyUserData)
    expect(fs.existsSync(path.join(dbDir, 'app.sqlite'))).toBe(true)
    expect(await fs.promises.readFile(docFile, 'utf8')).toBe('legacy knowledge document')
    expect(fs.existsSync(existingCredFile)).toBe(true)
    expect(await fs.promises.readFile(cacheFile, 'utf8')).toBe('{"models":["gpt-4o"]}')

    // Verify database and credentials remain readable in-place
    const verifyDbManager = new DatabaseManager()
    try {
      verifyDbManager.initialize(userDataPath)
      const row = verifyDbManager
        .getDatabase()
        .prepare('SELECT label FROM legacy_sentinel WHERE label = ?')
        .get('keep-me') as { label: string } | undefined
      expect(row?.label).toBe('keep-me')
    } finally {
      verifyDbManager.close()
    }

    const vaultAfter = new CredentialVault({
      vaultDir: path.join(userDataPath, 'credentials'),
      safeStorage: adapter,
      platform: 'linux'
    })
    expect(await vaultAfter.retrieve(existingCredRef)).toBe('sk-legacy-orbit-key-12345')

    const newCredRef = await vaultAfter.store('sk-new-orbit-key-67890')
    expect(await vaultAfter.retrieve(newCredRef)).toBe('sk-new-orbit-key-67890')
    expect(fs.existsSync(path.join(credsDir, `${newCredRef}.enc`))).toBe(true)
  })

  it('7. resolves legacy userData paths cleanly under macOS and Linux appData directories', () => {
    const macAppData = '/Users/tester/Library/Application Support'
    const macApp = createFakeElectronApp(
      macAppData,
      '/Users/tester/Library/Application Support/Orbit'
    )
    expect(resolveLegacyUserDataPath(macApp)).toBe(path.join(macAppData, LEGACY_USER_DATA_DIR_NAME))

    const linuxAppData = '/home/tester/.config'
    const linuxApp = createFakeElectronApp(linuxAppData, '/home/tester/.config/Orbit')
    expect(resolveLegacyUserDataPath(linuxApp)).toBe(
      path.join(linuxAppData, LEGACY_USER_DATA_DIR_NAME)
    )
  })
})
