export interface SingleInstanceWindowLike {
  isDestroyed(): boolean
  isMinimized(): boolean
  isVisible(): boolean
  restore(): void
  show(): void
  focus(): void
}

export interface SingleInstanceAppLike {
  requestSingleInstanceLock(): boolean
  quit(): void
  on(event: 'second-instance', listener: () => void): unknown
}

export interface SingleInstanceController {
  readonly acquired: boolean
  hasPendingFocus(): boolean
  consumePendingFocus(): boolean
  focusPrimaryWindow(): boolean
}

/**
 * Restores, unhides, and focuses the existing primary BrowserWindow when available.
 * Returns true if a live window was focused, false if no live window exists yet.
 */
export function focusExistingWindow(win: SingleInstanceWindowLike | null | undefined): boolean {
  if (!win || win.isDestroyed()) {
    return false
  }

  if (win.isMinimized()) {
    win.restore()
  }

  if (!win.isVisible()) {
    win.show()
  }

  win.focus()
  return true
}

/**
 * Acquires Electron's single-instance lock before app.whenReady() and persistent service startup.
 *
 * - Primary instance: registers a `second-instance` listener that restores, shows, and focuses
 *   the existing window without creating duplicates, safely deferring focus if a second launch
 *   arrives before `mainWindow` is constructed.
 * - Secondary instance: immediately invokes `app.quit()` and returns `acquired: false` so the
 *   caller skips service, database, credential vault, and window initialization.
 */
export function setupSingleInstanceLock(
  appInstance: SingleInstanceAppLike,
  getMainWindow: () => SingleInstanceWindowLike | null | undefined
): SingleInstanceController {
  const acquired = appInstance.requestSingleInstanceLock()

  if (!acquired) {
    appInstance.quit()
    return {
      acquired: false,
      hasPendingFocus: () => false,
      consumePendingFocus: () => false,
      focusPrimaryWindow: () => false
    }
  }

  let pendingFocus = false

  const focusPrimaryWindow = (): boolean => {
    const focused = focusExistingWindow(getMainWindow())
    if (!focused) {
      pendingFocus = true
      return false
    }
    pendingFocus = false
    return true
  }

  appInstance.on('second-instance', () => {
    focusPrimaryWindow()
  })

  return {
    acquired: true,
    hasPendingFocus: () => pendingFocus,
    consumePendingFocus: () => {
      const hadPending = pendingFocus
      pendingFocus = false
      return hadPending
    },
    focusPrimaryWindow
  }
}
