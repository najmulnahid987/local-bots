import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ensureSecureDirectorySync,
  formatExecutableName,
  getPlatformCapabilities,
  isPathContainedInDirectory,
  resolveAppStoragePaths,
  resolvePlatformTarget,
  resolveResourcePath,
  resolveResourcesBasePath
} from './platform'

describe('Platform Abstraction Foundation (Step 18.2)', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-platform-test-'))
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('1. resolves canonical platform targets for supported OS/architecture combinations', () => {
    expect(resolvePlatformTarget('win32', 'x64')).toBe('win32-x64')
    expect(resolvePlatformTarget('darwin', 'arm64')).toBe('darwin-arm64')
    expect(resolvePlatformTarget('linux', 'x64')).toBe('linux-x64')
    expect(resolvePlatformTarget('darwin', 'x64')).toBe('unsupported')
    expect(resolvePlatformTarget('linux', 'arm64')).toBe('unsupported')
    expect(resolvePlatformTarget('win32', 'arm64')).toBe('unsupported')
  })

  it('2. derives deterministic capabilities per operating system', () => {
    const win = getPlatformCapabilities('win32', 'x64')
    expect(win.target).toBe('win32-x64')
    expect(win.isWindows).toBe(true)
    expect(win.isMacOS).toBe(false)
    expect(win.isLinux).toBe(false)
    expect(win.isCaseInsensitiveFilesystem).toBe(true)
    expect(win.supportsAppUserModelId).toBe(true)
    expect(win.quitOnWindowAllClosed).toBe(true)
    expect(win.recreateWindowOnActivate).toBe(false)
    expect(win.usesPosixPermissions).toBe(false)
    expect(win.executableSuffix).toBe('.exe')
    expect(win.credentialBackendLabel).toBe('dpapi')

    const mac = getPlatformCapabilities('darwin', 'arm64')
    expect(mac.target).toBe('darwin-arm64')
    expect(mac.isMacOS).toBe(true)
    expect(mac.isCaseInsensitiveFilesystem).toBe(true)
    expect(mac.supportsAppUserModelId).toBe(false)
    expect(mac.quitOnWindowAllClosed).toBe(false)
    expect(mac.recreateWindowOnActivate).toBe(true)
    expect(mac.usesPosixPermissions).toBe(true)
    expect(mac.executableSuffix).toBe('')
    expect(mac.credentialBackendLabel).toBe('keychain')

    const linux = getPlatformCapabilities('linux', 'x64')
    expect(linux.target).toBe('linux-x64')
    expect(linux.isLinux).toBe(true)
    expect(linux.isCaseInsensitiveFilesystem).toBe(false)
    expect(linux.supportsAppUserModelId).toBe(false)
    expect(linux.quitOnWindowAllClosed).toBe(true)
    expect(linux.recreateWindowOnActivate).toBe(false)
    expect(linux.usesPosixPermissions).toBe(true)
    expect(linux.executableSuffix).toBe('')
    expect(linux.credentialBackendLabel).toBe('libsecret')
  })

  it('3. formats executable names with .exe on Windows and bare names on POSIX', () => {
    expect(formatExecutableName('tesseract', 'win32')).toBe('tesseract.exe')
    expect(formatExecutableName('tesseract.exe', 'win32')).toBe('tesseract.exe')
    expect(formatExecutableName('tesseract.exe', 'darwin')).toBe('tesseract')
    expect(formatExecutableName('tesseract', 'linux')).toBe('tesseract')
    expect(() => formatExecutableName('   ', 'linux')).toThrow()
  })

  it('4. resolves packaged resource paths cleanly without relying on cwd', () => {
    const customResources = path.join(tempDir, 'resources')
    expect(resolveResourcesBasePath({ resourcesPath: customResources })).toBe(
      path.resolve(customResources)
    )
    expect(
      resolveResourcesBasePath({
        env: { ORBIT_RESOURCES_PATH: customResources }
      })
    ).toBe(path.resolve(customResources))
    expect(
      resolveResourcePath(['tessdata', 'eng.traineddata'], { resourcesPath: customResources })
    ).toBe(path.resolve(customResources, 'tessdata', 'eng.traineddata'))
  })

  it('5. resolves all userData-rooted application storage paths consistently', () => {
    const paths = resolveAppStoragePaths(tempDir)
    expect(paths.userDataPath).toBe(path.resolve(tempDir))
    expect(paths.databaseDir).toBe(path.join(tempDir, 'database'))
    expect(paths.databasePath).toBe(path.join(tempDir, 'database', 'app.sqlite'))
    expect(paths.walPath).toBe(path.join(tempDir, 'database', 'app.sqlite-wal'))
    expect(paths.documentsDir).toBe(path.join(tempDir, 'documents'))
    expect(paths.credentialsDir).toBe(path.join(tempDir, 'credentials'))
    expect(paths.tempDir).toBe(path.join(tempDir, 'temp'))
    expect(paths.discoveredModelsCachePath).toBe(path.join(tempDir, 'discovered-models-cache.json'))
  })

  it('6. enforces strict directory containment with platform-appropriate case sensitivity', () => {
    const winRoot = 'C:\\OrbitRoot'
    const winChild = 'C:\\OrbitRoot\\documents\\file.txt'
    const winSibling = 'C:\\OrbitRoot2\\documents'
    const winUpperChild = 'C:\\ORBITROOT\\documents\\file.txt'

    expect(
      isPathContainedInDirectory(winRoot, winRoot, { allowEqual: false, platform: 'win32' })
    ).toBe(false)
    expect(
      isPathContainedInDirectory(winRoot, winRoot, { allowEqual: true, platform: 'win32' })
    ).toBe(true)
    expect(isPathContainedInDirectory(winRoot, winChild, { platform: 'win32' })).toBe(true)
    expect(isPathContainedInDirectory(winRoot, winSibling, { platform: 'win32' })).toBe(false)
    expect(isPathContainedInDirectory(winRoot, winUpperChild, { platform: 'win32' })).toBe(true)

    const posixRoot = '/var/tmp/OrbitRoot'
    const posixChild = '/var/tmp/OrbitRoot/documents/file.txt'
    const posixSibling = '/var/tmp/OrbitRoot2/documents'
    const posixUpperChild = '/var/tmp/ORBITROOT/documents/file.txt'

    expect(
      isPathContainedInDirectory(posixRoot, posixRoot, { allowEqual: false, platform: 'linux' })
    ).toBe(false)
    expect(
      isPathContainedInDirectory(posixRoot, posixRoot, { allowEqual: true, platform: 'linux' })
    ).toBe(true)
    expect(isPathContainedInDirectory(posixRoot, posixChild, { platform: 'linux' })).toBe(true)
    expect(isPathContainedInDirectory(posixRoot, posixSibling, { platform: 'linux' })).toBe(false)
    expect(isPathContainedInDirectory(posixRoot, posixUpperChild, { platform: 'linux' })).toBe(
      false
    )
    expect(isPathContainedInDirectory(posixRoot, posixUpperChild, { platform: 'darwin' })).toBe(
      true
    )
  })

  it('7. ensures secure directories exist across platforms', () => {
    const nested = path.join(tempDir, 'a', 'b')
    const created = ensureSecureDirectorySync(nested, 'darwin')
    expect(created).toBe(path.resolve(nested))
    expect(fs.existsSync(created)).toBe(true)
  })
})
