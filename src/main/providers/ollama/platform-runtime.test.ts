import { describe, it, expect, vi } from 'vitest'
import { DefaultOllamaPlatformProbe, type FileStatResult } from './platform-runtime'

function fileStat(canonicalPath: string, sizeBytes = 1024): FileStatResult {
  return {
    exists: true,
    isFile: true,
    sizeBytes,
    canonicalPath
  }
}

const MISSING: FileStatResult = { exists: false, isFile: false, sizeBytes: 0 }

describe('DefaultOllamaPlatformProbe (Windows & Platform Isolation)', () => {
  it('1. detects standard Windows desktop app installation under %LOCALAPPDATA%\\Programs\\Ollama', async () => {
    const stdDir = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Ollama'
    const appExe = `${stdDir}\\ollama app.exe`
    const cliExe = `${stdDir}\\ollama.exe`

    const probe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      statFile: async (p) => {
        if (p === appExe) return fileStat(appExe)
        if (p === cliExe) return fileStat(cliExe)
        return MISSING
      },
      readRegistryPathEntries: async () => [],
      readUninstallEntries: async () => []
    })

    const result = await probe.detectInstallation()
    expect(result.detected).toBe(true)
    expect(result.launchable).toBe(true)
    expect(result.installKind).toBe('windows_desktop_app')
    expect(result.discoverySource).toBe('standard_dir')
    expect(result.executablePath).toBe(appExe)
    expect(result.cliPath).toBe(cliExe)
  })

  it('2. detects standalone CLI via fresh Registry PATH when process PATH is stale', async () => {
    const scoopDir = 'C:\\Users\\Alice\\scoop\\apps\\ollama\\current'
    const cliExe = `${scoopDir}\\ollama.exe`

    const probe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: {
        LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
        USERPROFILE: 'C:\\Users\\Alice',
        PATH: 'C:\\Windows\\System32'
      },
      statFile: async (p) => (p === cliExe ? fileStat(cliExe) : MISSING),
      readRegistryPathEntries: async () => [scoopDir],
      readUninstallEntries: async () => []
    })

    const result = await probe.detectInstallation()
    expect(result.detected).toBe(true)
    expect(result.launchable).toBe(true)
    expect(result.installKind).toBe('standalone_cli')
    expect(result.discoverySource).toBe('path')
    expect(result.executablePath).toBe(cliExe)
  })

  it('3. marks unverified executable paths as detected but not launchable and blocks launching them', async () => {
    const rogueDir = 'C:\\Temp\\Untrusted'
    const rogueExe = `${rogueDir}\\ollama.exe`
    const spawnSpy = vi.fn()

    const probe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: {
        LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
        PATH: rogueDir
      },
      statFile: async (p) => (p === rogueExe ? fileStat(rogueExe) : MISSING),
      readRegistryPathEntries: async () => [],
      readUninstallEntries: async () => [],
      spawnDetached: spawnSpy
    })

    const detected = await probe.detectInstallation()
    expect(detected.detected).toBe(true)
    expect(detected.launchable).toBe(false)
    expect(detected.installKind).toBe('unknown')

    // Direct launch attempt of unverified/forbidden target must be rejected
    const blocked1 = await probe.launchInstallation(detected)
    expect(blocked1.spawned).toBe(false)

    const blocked2 = await probe.launchInstallation({
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      executablePath: 'C:\\Users\\Alice\\Downloads\\OllamaSetup.exe',
      installDir: 'C:\\Users\\Alice\\Downloads',
      detail: 'forged installer'
    })
    expect(blocked2.spawned).toBe(false)
    expect(blocked2.errorCode).toBe('INVALID_LAUNCH_TARGET')
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('4. detects uninstall registry fallback and handles malformed/missing uninstall files safely', async () => {
    const probe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      statFile: async () => MISSING,
      readRegistryPathEntries: async () => [],
      readUninstallEntries: async () => [
        { displayName: 'Ollama', publisher: 'Ollama', installLocation: 'D:\\Custom\\Ollama' }
      ]
    })

    const result = await probe.detectInstallation()
    expect(result.detected).toBe(true)
    expect(result.launchable).toBe(false)
    expect(result.discoverySource).toBe('registry')
  })

  it('5. propagates permission/filesystem errors during detection', async () => {
    const probe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      statFile: async () => ({ exists: false, isFile: false, sizeBytes: 0, errorCode: 'EACCES' }),
      readRegistryPathEntries: async () => [],
      readUninstallEntries: async () => []
    })

    await expect(probe.detectInstallation()).rejects.toThrow(/EACCES/)
  })

  it('6. spawns desktop app without shell and avoids duplicate CLI serve when already running', async () => {
    const stdDir = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Ollama'
    const appExe = `${stdDir}\\ollama app.exe`
    const cliExe = `${stdDir}\\ollama.exe`
    const spawnSpy = vi.fn().mockResolvedValue({ spawned: true, pid: 4321 })

    const desktopProbe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      statFile: async (p) => (p === appExe ? fileStat(appExe) : MISSING),
      readRegistryPathEntries: async () => [],
      readUninstallEntries: async () => [],
      checkProcessRunning: async () => false,
      spawnDetached: spawnSpy
    })

    const install = await desktopProbe.detectInstallation()
    const outcome = await desktopProbe.launchInstallation(install)
    expect(outcome).toEqual({ spawned: true, pid: 4321 })
    expect(spawnSpy).toHaveBeenCalledWith(appExe, [])

    // Standalone CLI skips duplicate spawn if ollama.exe is already running
    spawnSpy.mockClear()
    const cliProbe = new DefaultOllamaPlatformProbe({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      statFile: async (p) => (p === cliExe ? fileStat(cliExe) : MISSING),
      readRegistryPathEntries: async () => [],
      readUninstallEntries: async () => [],
      checkProcessRunning: async () => true,
      spawnDetached: spawnSpy
    })
    const cliInstall = await cliProbe.detectInstallation()
    const cliOutcome = await cliProbe.launchInstallation(cliInstall)
    expect(cliOutcome).toEqual({ spawned: true })
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('7. reports macOS/Linux honestly without claiming Windows startup automation', async () => {
    const macProbe = new DefaultOllamaPlatformProbe({
      platform: 'darwin',
      env: { PATH: '/usr/local/bin' },
      statFile: async (p) =>
        p === '/Applications/Ollama.app/Contents/MacOS/Ollama' ? fileStat(p) : MISSING
    })
    const macInstall = await macProbe.detectInstallation()
    expect(macInstall.detected).toBe(true)
    expect(macInstall.launchable).toBe(false)

    const launchRes = await macProbe.launchInstallation(macInstall)
    expect(launchRes.spawned).toBe(false)
    expect(launchRes.errorCode).toBe('UNSUPPORTED_PLATFORM')
  })
})
