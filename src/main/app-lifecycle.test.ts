import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { handleAppActivate, handleWindowAllClosed } from './app-lifecycle'
import type { SingleInstanceWindowLike } from './single-instance'

interface MockWindow extends SingleInstanceWindowLike {
  destroyed: boolean
  minimized: boolean
  visible: boolean
  restoreCalls: number
  showCalls: number
  focusCalls: number
}

function createMockWindow(initial?: {
  destroyed?: boolean
  minimized?: boolean
  visible?: boolean
}): MockWindow {
  const win: MockWindow = {
    destroyed: initial?.destroyed ?? false,
    minimized: initial?.minimized ?? false,
    visible: initial?.visible ?? true,
    restoreCalls: 0,
    showCalls: 0,
    focusCalls: 0,
    isDestroyed: () => win.destroyed,
    isMinimized: () => win.minimized,
    isVisible: () => win.visible,
    restore: () => {
      win.minimized = false
      win.restoreCalls++
    },
    show: () => {
      win.visible = true
      win.showCalls++
    },
    focus: () => {
      win.focusCalls++
    }
  }
  return win
}

describe('Cross-Platform & macOS Application Lifecycle (Step 18.2)', () => {
  const projectRoot = path.resolve(__dirname, '../..')

  it('1. keeps app alive on window-all-closed on macOS and quits on Windows/Linux', () => {
    const macApp = { quit: vi.fn() }
    expect(handleWindowAllClosed(macApp, 'darwin')).toBe(false)
    expect(macApp.quit).not.toHaveBeenCalled()

    const winApp = { quit: vi.fn() }
    expect(handleWindowAllClosed(winApp, 'win32')).toBe(true)
    expect(winApp.quit).toHaveBeenCalledTimes(1)

    const linuxApp = { quit: vi.fn() }
    expect(handleWindowAllClosed(linuxApp, 'linux')).toBe(true)
    expect(linuxApp.quit).toHaveBeenCalledTimes(1)
  })

  it('2. recreates window on macOS activate when all windows are closed', () => {
    let activeWin: MockWindow | null = null
    const createWindow = vi.fn(() => {
      activeWin = createMockWindow()
      return activeWin
    })

    const outcome = handleAppActivate({
      platform: 'darwin',
      getMainWindow: () => activeWin,
      getWindowCount: () => 0,
      createWindow
    })

    expect(outcome).toBe('created_window')
    expect(createWindow).toHaveBeenCalledTimes(1)
    expect(activeWin).not.toBeNull()
  })

  it('3. restores and focuses existing minimized/hidden window on activate without duplicating windows', () => {
    const existingWin = createMockWindow({ minimized: true, visible: false })
    const createWindow = vi.fn(() => createMockWindow())

    const outcome = handleAppActivate({
      platform: 'darwin',
      getMainWindow: () => existingWin,
      getWindowCount: () => 1,
      createWindow
    })

    expect(outcome).toBe('focused_existing')
    expect(createWindow).not.toHaveBeenCalled()
    expect(existingWin.restoreCalls).toBe(1)
    expect(existingWin.showCalls).toBe(1)
    expect(existingWin.focusCalls).toBe(1)
  })

  it('4. ignores activate when a window exists externally but mainWindow reference is temporarily unset', () => {
    const createWindow = vi.fn(() => createMockWindow())

    const outcome = handleAppActivate({
      platform: 'darwin',
      getMainWindow: () => null,
      getWindowCount: () => 1,
      createWindow
    })

    expect(outcome).toBe('ignored')
    expect(createWindow).not.toHaveBeenCalled()
  })

  it('5. verifies src/main/index.ts preserves Electron security baselines and singleton window creation', async () => {
    const mainIndex = await fs.promises.readFile(
      path.join(projectRoot, 'src/main/index.ts'),
      'utf8'
    )

    expect(mainIndex).toContain('contextIsolation: true')
    expect(mainIndex).toContain('sandbox: true')
    expect(mainIndex).toContain('nodeIntegration: false')
    expect(mainIndex).toContain('webSecurity: true')
    expect(mainIndex).toContain('allowRunningInsecureContent: false')
    expect(mainIndex).toContain('webviewTag: false')
    expect(mainIndex).toContain('nodeIntegrationInWorker: false')
    expect(mainIndex).toContain('nodeIntegrationInSubFrames: false')

    expect(mainIndex).toContain('if (mainWindow && !mainWindow.isDestroyed())')
    expect(mainIndex).toContain('handleWindowAllClosed(app)')
    expect(mainIndex).toContain('handleAppActivate({')
    expect(mainIndex).toContain('if (platformCapabilities.supportsAppUserModelId)')
  })
})
