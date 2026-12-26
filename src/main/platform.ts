import fs from 'node:fs'
import path from 'node:path'

export type SupportedPlatform = 'win32' | 'darwin' | 'linux'
export type PlatformTarget = 'win32-x64' | 'darwin-arm64' | 'linux-x64'
export type PlatformCredentialBackendLabel = 'dpapi' | 'keychain' | 'libsecret' | 'unknown'

export interface PlatformCapabilities {
  readonly platform: NodeJS.Platform
  readonly arch: NodeJS.Architecture
  readonly target: PlatformTarget | 'unsupported'
  readonly isWindows: boolean
  readonly isMacOS: boolean
  readonly isLinux: boolean
  readonly isCaseInsensitiveFilesystem: boolean
  readonly supportsAppUserModelId: boolean
  readonly quitOnWindowAllClosed: boolean
  readonly recreateWindowOnActivate: boolean
  readonly usesPosixPermissions: boolean
  readonly executableSuffix: '.exe' | ''
  readonly credentialBackendLabel: PlatformCredentialBackendLabel
}

export interface ResolveResourcesPathOptions {
  readonly resourcesPath?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fallbackDir?: string
}

export interface AppStoragePaths {
  readonly userDataPath: string
  readonly databaseDir: string
  readonly databasePath: string
  readonly walPath: string
  readonly documentsDir: string
  readonly credentialsDir: string
  readonly tempDir: string
  readonly discoveredModelsCachePath: string
}

/**
 * Resolves the canonical Orbit distribution target identifier from OS platform and CPU architecture.
 */
export function resolvePlatformTarget(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch
): PlatformTarget | 'unsupported' {
  if (platform === 'win32' && arch === 'x64') {
    return 'win32-x64'
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return 'darwin-arm64'
  }
  if (platform === 'linux' && arch === 'x64') {
    return 'linux-x64'
  }
  return 'unsupported'
}

/**
 * Returns centralized, deterministic OS and architecture capabilities for the Main process.
 * Defaults to the active Node.js runtime platform and architecture when arguments are omitted.
 */
export function getPlatformCapabilities(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch
): PlatformCapabilities {
  const isWindows = platform === 'win32'
  const isMacOS = platform === 'darwin'
  const isLinux = platform === 'linux'

  return {
    platform,
    arch,
    target: resolvePlatformTarget(platform, arch),
    isWindows,
    isMacOS,
    isLinux,
    // Windows NTFS and default macOS APFS/HFS+ are case-insensitive; Linux filesystems are case-sensitive.
    isCaseInsensitiveFilesystem: isWindows || isMacOS,
    supportsAppUserModelId: isWindows,
    quitOnWindowAllClosed: !isMacOS,
    recreateWindowOnActivate: isMacOS,
    usesPosixPermissions: !isWindows,
    executableSuffix: isWindows ? '.exe' : '',
    credentialBackendLabel: isWindows
      ? 'dpapi'
      : isMacOS
        ? 'keychain'
        : isLinux
          ? 'libsecret'
          : 'unknown'
  }
}

/**
 * Formats a base binary name using the target platform's executable extension convention.
 */
export function formatExecutableName(
  baseName: string,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = baseName.trim()
  if (!trimmed) {
    throw new Error('Executable base name must be a non-empty string.')
  }

  const withoutExe = trimmed.replace(/\.exe$/i, '')
  return platform === 'win32' ? `${withoutExe}.exe` : withoutExe
}

/**
 * Resolves the authoritative Electron packaged resources directory (`process.resourcesPath` or
 * `ORBIT_RESOURCES_PATH` inside child/utility workers), falling back cleanly in dev/test runs.
 */
export function resolveResourcesBasePath(
  options: ResolveResourcesPathOptions = {}
): string | undefined {
  const env = options.env ?? process.env
  const rawCandidate =
    options.resourcesPath ??
    (typeof process.resourcesPath === 'string' ? process.resourcesPath : undefined) ??
    env['ORBIT_RESOURCES_PATH']

  if (typeof rawCandidate === 'string' && rawCandidate.trim().length > 0) {
    return path.resolve(rawCandidate)
  }

  if (typeof options.fallbackDir === 'string' && options.fallbackDir.trim().length > 0) {
    return path.resolve(options.fallbackDir)
  }

  return undefined
}

/**
 * Resolves a resource path inside the application's resources root using platform-safe joins.
 */
export function resolveResourcePath(
  relativeSegments: string | readonly string[],
  options: ResolveResourcesPathOptions = {}
): string {
  const basePath = resolveResourcesBasePath(options)
  if (!basePath) {
    throw new Error('Unable to resolve Orbit application resources base path.')
  }

  const segments = typeof relativeSegments === 'string' ? [relativeSegments] : relativeSegments
  return path.resolve(basePath, ...segments)
}

/**
 * Resolves all persistent application storage paths rooted under `userDataPath`.
 */
export function resolveAppStoragePaths(
  userDataPath: string,
  tempBaseDir?: string
): AppStoragePaths {
  if (!userDataPath || typeof userDataPath !== 'string' || userDataPath.trim().length === 0) {
    throw new Error('Unable to resolve application storage paths: userDataPath is empty.')
  }

  const resolvedRoot = path.resolve(userDataPath)
  const databaseDir = path.join(resolvedRoot, 'database')
  const databasePath = path.join(databaseDir, 'app.sqlite')

  return {
    userDataPath: resolvedRoot,
    databaseDir,
    databasePath,
    walPath: `${databasePath}-wal`,
    documentsDir: path.join(resolvedRoot, 'documents'),
    credentialsDir: path.join(resolvedRoot, 'credentials'),
    tempDir: tempBaseDir ? path.resolve(tempBaseDir) : path.join(resolvedRoot, 'temp'),
    discoveredModelsCachePath: path.join(resolvedRoot, 'discovered-models-cache.json')
  }
}

/**
 * Verifies whether `targetPath` is strictly inside `parentDir` (or equal when `allowEqual` is true).
 * Honors OS path case-sensitivity semantics without vulnerable prefix matching.
 */
export function isPathContainedInDirectory(
  parentDir: string,
  targetPath: string,
  options: {
    readonly allowEqual?: boolean
    readonly platform?: NodeJS.Platform
  } = {}
): boolean {
  const pathImpl =
    options.platform === 'win32'
      ? path.win32
      : options.platform === 'darwin' || options.platform === 'linux'
        ? path.posix
        : path
  const resolvedParent = pathImpl.resolve(parentDir)
  const resolvedTarget = pathImpl.resolve(targetPath)
  const capabilities = getPlatformCapabilities(options.platform)

  const normalizedParent = capabilities.isCaseInsensitiveFilesystem
    ? resolvedParent.toLowerCase()
    : resolvedParent
  const normalizedTarget = capabilities.isCaseInsensitiveFilesystem
    ? resolvedTarget.toLowerCase()
    : resolvedTarget

  const rel = pathImpl.relative(normalizedParent, normalizedTarget)
  if (rel === '') {
    return Boolean(options.allowEqual)
  }

  return !rel.startsWith('..') && !pathImpl.isAbsolute(rel)
}

/**
 * Ensures a directory exists with owner-only (`0o700`) permissions on POSIX systems.
 */
export function ensureSecureDirectorySync(
  dirPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const resolved = path.resolve(dirPath)
  const capabilities = getPlatformCapabilities(platform)
  if (capabilities.usesPosixPermissions) {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 })
  } else {
    fs.mkdirSync(resolved, { recursive: true })
  }
  return resolved
}
