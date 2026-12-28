import path from 'node:path'
import { ensureSecureDirectorySync } from './platform'

export const ORBIT_APP_ID = 'com.orbit.app'
export const ORBIT_PRODUCT_NAME = 'Orbit'
export const LEGACY_USER_DATA_DIR_NAME = 'local-first-ai-workspace'

export interface UserDataAppLike {
  getPath(name: 'appData' | 'userData'): string
  setPath(name: 'userData', targetPath: string): void
  commandLine?: {
    hasSwitch(switchName: string): boolean
  }
}

export interface ConfigureUserDataPathOptions {
  readonly argv?: readonly string[]
  readonly mkdirSync?: (dirPath: string, options: { recursive: true }) => unknown
}

export interface UserDataPathConfigurationResult {
  readonly userDataPath: string
  readonly preservedLegacyPath: boolean
  readonly usedCliOverride: boolean
}

/**
 * Checks whether the Electron process was started with an explicit `--user-data-dir`
 * CLI flag (used by isolated smoke tests and automated verification).
 */
export function hasExplicitUserDataDirSwitch(
  appInstance: Pick<UserDataAppLike, 'commandLine'>,
  argv: readonly string[] = process.argv
): boolean {
  if (appInstance.commandLine?.hasSwitch('user-data-dir')) {
    return true
  }

  return argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='))
}

/**
 * Resolves the stable legacy userData directory under the OS appData root:
 * - Windows: `%APPDATA%\local-first-ai-workspace`
 * - macOS: `~/Library/Application Support/local-first-ai-workspace`
 * - Linux: `$XDG_CONFIG_HOME/local-first-ai-workspace` (or `~/.config/local-first-ai-workspace`)
 */
export function resolveLegacyUserDataPath(appInstance: Pick<UserDataAppLike, 'getPath'>): string {
  const appDataDir = appInstance.getPath('appData')
  if (!appDataDir || typeof appDataDir !== 'string' || appDataDir.trim().length === 0) {
    throw new Error('Unable to resolve OS appData directory for Orbit userData preservation.')
  }
  return path.join(appDataDir, LEGACY_USER_DATA_DIR_NAME)
}

/**
 * Explicitly pins Electron's `userData` directory to the existing legacy path
 * (`<appData>/local-first-ai-workspace`) before `app.whenReady()` so changing
 * `productName` to `Orbit` never orphans existing SQLite databases, Knowledge Base
 * documents, or DPAPI-encrypted provider credentials.
 *
 * Respects explicit `--user-data-dir` CLI overrides for isolated test launches.
 */
export function configureLegacyCompatibleUserDataPath(
  appInstance: UserDataAppLike,
  options: ConfigureUserDataPathOptions = {}
): UserDataPathConfigurationResult {
  const argv = options.argv ?? process.argv
  if (hasExplicitUserDataDirSwitch(appInstance, argv)) {
    return {
      userDataPath: appInstance.getPath('userData'),
      preservedLegacyPath: false,
      usedCliOverride: true
    }
  }

  const targetUserDataPath = resolveLegacyUserDataPath(appInstance)
  if (options.mkdirSync) {
    options.mkdirSync(targetUserDataPath, { recursive: true })
  } else {
    ensureSecureDirectorySync(targetUserDataPath)
  }
  appInstance.setPath('userData', targetUserDataPath)

  return {
    userDataPath: appInstance.getPath('userData'),
    preservedLegacyPath: true,
    usedCliOverride: false
  }
}
