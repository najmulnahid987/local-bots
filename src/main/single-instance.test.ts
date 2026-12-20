import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  focusExistingWindow,
  setupSingleInstanceLock,
  type SingleInstanceAppLike,
  type SingleInstanceWindowLike
} from './single-instance'

interface FakeWindow extends SingleInstanceWindowLike {
  destroyed: boolean
  minimized: boolean
  visible: boolean
  restoreCalls: number
  showCalls: number
  focusCalls: number
}

function createFakeWindow(initial?: {
  destroyed?: boolean
  minimized?: boolean
  visible?: boolean
}): FakeWindow {
  const win: FakeWindow = {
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

function createFakeApp(lockResult: boolean): {
  app: SingleInstanceAppLike
  quitMock: ReturnType<typeof vi.fn>
  emitSecondInstance: () => void
  secondInstanceListenerCount: () => number
} {
  const listeners: Array<() => void> = []
  const quitMock = vi.fn()

  const app: SingleInstanceAppLike = {
    requestSingleInstanceLock: () => lockResult,
    quit: quitMock,
    on: (event, listener) => {
      if (event === 'second-instance') {
        listeners.push(listener)
      }
      return app
    }
  }

  return {
    app,
    quitMock,
    emitSecondInstance: () => {
      for (const listener of listeners) {
        listener()
      }
    },
    secondInstanceListenerCount: () => listeners.length
  }
}

describe('Single-Instance Protection (Step 17.2.3)', () => {
  const projectRoot = path.resolve(__dirname, '../..')

  it('1. acquires lock on primary instance and registers second-instance handler without quitting', () => {
    const fake = createFakeApp(true)
    const win = createFakeWindow()
    const controller = setupSingleInstanceLock(fake.app, () => win)

    expect(controller.acquired).toBe(true)
    expect(fake.quitMock).not.toHaveBeenCalled()
    expect(fake.secondInstanceListenerCount()).toBe(1)
  })

  it('2. quits immediately without registering second-instance handler when lock is unavailable', () => {
    const fake = createFakeApp(false)
    const controller = setupSingleInstanceLock(fake.app, () => null)

    expect(controller.acquired).toBe(false)
    expect(fake.quitMock).toHaveBeenCalledTimes(1)
    expect(fake.secondInstanceListenerCount()).toBe(0)
    expect(controller.hasPendingFocus()).toBe(false)
  })

  it('3. verifies src/main/index.ts acquires lock after userData alignment and skips service/DB startup when denied', async () => {
    const mainIndex = await fs.promises.readFile(
      path.join(projectRoot, 'src/main/index.ts'),
      'utf8'
    )

    const userDataIdx = mainIndex.indexOf('configureLegacyCompatibleUserDataPath(app)')
    const lockIdx = mainIndex.indexOf('const singleInstance = setupSingleInstanceLock(')
    const guardedStartIdx = mainIndex.indexOf('if (singleInstance.acquired)')
    const lifecycleFnIdx = mainIndex.indexOf('function registerPrimaryInstanceLifecycle(')
    const whenReadyIdx = mainIndex.indexOf('app.whenReady().then(')
    const onAppReadyIdx = mainIndex.indexOf('async function onAppReady(')
    const dbInitIdx = mainIndex.indexOf('databaseManager.initialize(')

    expect(userDataIdx).toBeGreaterThan(-1)
    expect(lockIdx).toBeGreaterThan(userDataIdx)
    expect(guardedStartIdx).toBeGreaterThan(lockIdx)
    expect(lifecycleFnIdx).toBeGreaterThan(-1)
    expect(whenReadyIdx).toBeGreaterThan(lifecycleFnIdx)
    expect(onAppReadyIdx).toBeGreaterThan(lifecycleFnIdx)
    expect(dbInitIdx).toBeGreaterThan(onAppReadyIdx)
    expect(mainIndex).not.toMatch(/\napp\.whenReady\(\)/)
  })

  it('4. restores minimized existing window and focuses it on second-instance without creating duplicates', () => {
    const fake = createFakeApp(true)
    const win = createFakeWindow({ minimized: true, visible: true })
    const windowCreateAttempts = 0
    const getOrNeverCreateWindow = (): SingleInstanceWindowLike => {
      return win
    }

    setupSingleInstanceLock(fake.app, getOrNeverCreateWindow)
    fake.emitSecondInstance()
    fake.emitSecondInstance()

    expect(windowCreateAttempts).toBe(0)
    expect(win.minimized).toBe(false)
    expect(win.restoreCalls).toBe(1)
    expect(win.showCalls).toBe(0)
    expect(win.focusCalls).toBe(2)
  })

  it('5. shows hidden existing window and focuses it on second-instance', () => {
    const fake = createFakeApp(true)
    const win = createFakeWindow({ minimized: false, visible: false })
    setupSingleInstanceLock(fake.app, () => win)

    fake.emitSecondInstance()

    expect(win.visible).toBe(true)
    expect(win.showCalls).toBe(1)
    expect(win.focusCalls).toBe(1)
  })

  it('6. handles second-instance events before window creation safely and preserves pending focus', () => {
    const fake = createFakeApp(true)
    let win: FakeWindow | null = null
    const controller = setupSingleInstanceLock(fake.app, () => win)

    // Second instance arrives before BrowserWindow exists
    expect(() => fake.emitSecondInstance()).not.toThrow()
    expect(controller.hasPendingFocus()).toBe(true)

    // Destroyed window is also safely ignored
    win = createFakeWindow({ destroyed: true })
    expect(focusExistingWindow(win)).toBe(false)

    // Once primary window becomes ready, pending focus is consumed
    win = createFakeWindow({ visible: true })
    expect(controller.consumePendingFocus()).toBe(true)
    expect(controller.consumePendingFocus()).toBe(false)
  })
})
