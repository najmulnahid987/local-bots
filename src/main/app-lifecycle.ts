import { getPlatformCapabilities } from './platform'
import { focusExistingWindow, type SingleInstanceWindowLike } from './single-instance'

export interface LifecycleAppLike {
  quit(): void
}

export interface ActivateLifecycleOptions<TWindow extends SingleInstanceWindowLike> {
  readonly platform?: NodeJS.Platform
  readonly getMainWindow: () => TWindow | null | undefined
  readonly getWindowCount: () => number
  readonly createWindow: () => TWindow
}

/**
 * Handles Electron's `window-all-closed` lifecycle event:
 * - Windows & Linux: quits the application cleanly.
 * - macOS (`darwin`): keeps the application process alive in the Dock.
 */
export function handleWindowAllClosed(
  appInstance: LifecycleAppLike,
  platform: NodeJS.Platform = process.platform
): boolean {
  const { quitOnWindowAllClosed } = getPlatformCapabilities(platform)
  if (quitOnWindowAllClosed) {
    appInstance.quit()
    return true
  }
  return false
}

/**
 * Handles Electron's `activate` lifecycle event (macOS Dock icon click / reopen):
 * - If a live BrowserWindow already exists, restores and focuses it without duplicating windows.
 * - If no windows remain open, recreates the primary BrowserWindow via `createWindow()`.
 */
export function handleAppActivate<TWindow extends SingleInstanceWindowLike>(
  options: ActivateLifecycleOptions<TWindow>
): 'focused_existing' | 'created_window' | 'ignored' {
  const existingWindow = options.getMainWindow()
  const windowCount = options.getWindowCount()

  if (existingWindow && !existingWindow.isDestroyed()) {
    focusExistingWindow(existingWindow)
    return 'focused_existing'
  }

  if (windowCount === 0) {
    options.createWindow()
    return 'created_window'
  }

  return 'ignored'
}
