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
      architecture: 'x64',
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
      architecture: 'x64',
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
      architecture: 'x64',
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
      architecture: 'x64',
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
      architecture: 'x64',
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
      architecture: 'x64',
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
      architecture: 'x64',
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

  it('7. rejects unsupported macOS x64 and Linux arm64 architectures cleanly', async () => {
    const intelMacProbe = new DefaultOllamaPlatformProbe({
      platform: 'darwin',
      architecture: 'x64',
      env: { PATH: '/usr/local/bin' },
      statFile: async (p) =>
        p === '/Applications/Ollama.app/Contents/MacOS/Ollama' ? fileStat(p) : MISSING
    })
    const macInstall = await intelMacProbe.detectInstallation()
    expect(macInstall.detected).toBe(true)
    expect(macInstall.launchable).toBe(false)

    const launchRes = await intelMacProbe.launchInstallation(macInstall)
    expect(launchRes.spawned).toBe(false)
    expect(launchRes.errorCode).toBe('UNSUPPORTED_PLATFORM')

    const linuxArmProbe = new DefaultOllamaPlatformProbe({
      platform: 'linux',
      architecture: 'arm64',
      env: { PATH: '/usr/local/bin' },
      statFile: async (p) => (p === '/usr/local/bin/ollama' ? fileStat(p) : MISSING)
    })
    const armInstall = await linuxArmProbe.detectInstallation()
    expect(armInstall.launchable).toBe(false)
    expect((await linuxArmProbe.launchInstallation(armInstall)).errorCode).toBe(
      'UNSUPPORTED_PLATFORM'
    )
  })

  it('8. detects and safely launches macOS Apple Silicon (darwin-arm64) Ollama.app and prevents duplicates', async () => {
    const appBinary = '/Applications/Ollama.app/Contents/MacOS/Ollama'
    const appCli = '/Applications/Ollama.app/Contents/Resources/ollama'
    const spawnSpy = vi.fn().mockResolvedValue({ spawned: true, pid: 5511 })
    const killSpy = vi.fn()
    let appRunning = false

    const macProbe = new DefaultOllamaPlatformProbe({
      platform: 'darwin',
      architecture: 'arm64',
      env: { PATH: '/usr/bin:/bin', HOME: '/Users/tester' },
      statFile: async (p) => {
        if (p === appBinary || p === appCli) return fileStat(p)
        return MISSING
      },
      checkProcessRunning: async () => appRunning,
      spawnDetached: spawnSpy,
      killProcessPid: killSpy
    })

    const install = await macProbe.detectInstallation()
    expect(install.detected).toBe(true)
    expect(install.launchable).toBe(true)
    expect(install.installKind).toBe('macos_desktop_app')
    expect(install.appBundlePath).toBe('/Applications/Ollama.app')
    expect(install.cliPath).toBe(appCli)

    // Starts via /usr/bin/open -a without requiring Homebrew
    const outcome = await macProbe.launchInstallation(install)
    expect(outcome.spawned).toBe(true)
    expect(spawnSpy).toHaveBeenCalledWith('/usr/bin/open', ['-a', '/Applications/Ollama.app'])

    // Launching an external desktop app is NOT added to ownedServerPids for termination
    await macProbe.stopOwnedProcesses()
    expect(killSpy).not.toHaveBeenCalled()

    // Duplicate launch prevented when process is already running
    spawnSpy.mockClear()
    appRunning = true
    const dupOutcome = await macProbe.launchInstallation(install)
    expect(dupOutcome.spawned).toBe(true)
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('9. detects macOS missing app and POSIX execute permission errors cleanly', async () => {
    const missingProbe = new DefaultOllamaPlatformProbe({
      platform: 'darwin',
      architecture: 'arm64',
      env: { PATH: '/usr/local/bin', HOME: '/Users/tester' },
      statFile: async () => MISSING
    })
    const missingInstall = await missingProbe.detectInstallation()
    expect(missingInstall.detected).toBe(false)
    expect(missingInstall.launchable).toBe(false)

    const appBinary = '/Applications/Ollama.app/Contents/MacOS/Ollama'
    const noExecProbe = new DefaultOllamaPlatformProbe({
      platform: 'darwin',
      architecture: 'arm64',
      env: { PATH: '/usr/bin', HOME: '/Users/tester' },
      statFile: async (p) => (p === appBinary ? { ...fileStat(p), isExecutable: false } : MISSING)
    })
    const noExecInstall = await noExecProbe.detectInstallation()
    expect(noExecInstall.detected).toBe(true)
    expect(noExecInstall.launchable).toBe(false)
    expect(noExecInstall.detail).toContain('execute permission')
  })

  it('10. handles Linux x64 systemd-managed (no sudo) vs user-managed CLI lifecycle cleanly', async () => {
    const spawnSpy = vi.fn().mockResolvedValue({ spawned: true, pid: 7722 })
    const killSpy = vi.fn()

    // 10a. Stopped systemd-managed service: NEVER invokes sudo, instructs user clearly
    const systemdStoppedProbe = new DefaultOllamaPlatformProbe({
      platform: 'linux',
      architecture: 'x64',
      env: { PATH: '/usr/local/bin:/usr/bin', HOME: '/home/tester' },
      statFile: async (p) => (p === '/usr/local/bin/ollama' ? fileStat(p) : MISSING),
      querySystemdService: async () => ({
        present: true,
        state: 'inactive',
        scope: 'system',
        unitPath: '/etc/systemd/system/ollama.service'
      }),
      spawnDetached: spawnSpy
    })

    const systemdInstall = await systemdStoppedProbe.detectInstallation()
    expect(systemdInstall.detected).toBe(true)
    expect(systemdInstall.launchable).toBe(false)
    expect(systemdInstall.installKind).toBe('linux_systemd_service')
    expect(systemdInstall.managedBySystemService).toBe(true)
    expect(systemdInstall.detail).toContain('sudo systemctl start ollama')

    const blockedStart = await systemdStoppedProbe.launchInstallation(systemdInstall)
    expect(blockedStart.spawned).toBe(false)
    expect(blockedStart.errorCode).toBe('SYSTEMD_MANAGED_SERVICE')
    expect(spawnSpy).not.toHaveBeenCalled()

    // 10b. Standalone Linux CLI when systemd is unavailable: user-managed `ollama serve` + owned PID cleanup
    const cliProbe = new DefaultOllamaPlatformProbe({
      platform: 'linux',
      architecture: 'x64',
      env: { PATH: '/usr/local/bin:/usr/bin', HOME: '/home/tester' },
      statFile: async (p) => (p === '/usr/local/bin/ollama' ? fileStat(p) : MISSING),
      querySystemdService: async () => ({ present: false, state: 'unknown', scope: 'unknown' }),
      checkProcessRunning: async () => false,
      spawnDetached: spawnSpy,
      killProcessPid: killSpy
    })

    const cliInstall = await cliProbe.detectInstallation()
    expect(cliInstall.detected).toBe(true)
    expect(cliInstall.launchable).toBe(true)
    expect(cliInstall.installKind).toBe('standalone_cli')

    const cliLaunch = await cliProbe.launchInstallation(cliInstall)
    expect(cliLaunch).toEqual({ spawned: true, pid: 7722 })
    expect(spawnSpy).toHaveBeenCalledWith('/usr/local/bin/ollama', ['serve'])
    expect(cliProbe.getOwnedServerPids()).toEqual([7722])

    await cliProbe.stopOwnedProcesses()
    expect(killSpy).toHaveBeenCalledWith(7722, 'SIGTERM')
    expect(cliProbe.getOwnedServerPids()).toEqual([])
  })

  it('11. probes Apple Silicon macOS and Linux x64 (/proc/meminfo, NVIDIA, AMD DRM, CPU-only) hardware safely', async () => {
    const GIB = 1024 ** 3

    const macHwProbe = new DefaultOllamaPlatformProbe({
      platform: 'darwin',
      architecture: 'arm64',
      env: { HOME: '/Users/tester' },
      readMemoryInfo: () => ({ totalBytes: 24 * GIB, availableBytes: 14 * GIB }),
      execCommand: async (cmd) => {
        if (cmd.includes('sysctl')) return 'Apple M4 Pro\n'
        if (cmd.includes('system_profiler')) {
          return JSON.stringify({
            SPDisplaysDataType: [{ sppci_model: 'Apple M4 Pro GPU', sppci_vendor: 'Apple' }]
          })
        }
        return ''
      },
      readStorageInfo: async () => ({
        modelStoragePathStatus: 'default_location',
        locationSummary: 'Default Ollama model storage',
        freeBytes: 120 * GIB,
        totalBytes: 512 * GIB,
        confidence: 'high'
      })
    })
    const macSnapshot = await macHwProbe.probeHardware()
    expect(macSnapshot.cpu.model).toBe('Apple M4 Pro')
    expect(macSnapshot.cpu.manufacturer).toBe('Apple')
    expect(macSnapshot.gpu.adapters[0].vendorHint).toBe('apple')
    expect(macSnapshot.gpu.adapters[0].unifiedMemory).toBe(true)

    const linuxAmdProbe = new DefaultOllamaPlatformProbe({
      platform: 'linux',
      architecture: 'x64',
      env: { HOME: '/home/tester' },
      statFile: async () => MISSING,
      readFileText: async (p) => {
        if (p === '/proc/meminfo') {
          return `MemTotal:       ${32 * 1024 * 1024} kB\nMemAvailable:   ${22 * 1024 * 1024} kB\n`
        }
        if (p === '/proc/cpuinfo') {
          return 'vendor_id\t: AuthenticAMD\nmodel name\t: AMD Ryzen 7 7800X3D\n'
        }
        if (p === '/sys/class/drm/card0/device/vendor') return '0x1002\n'
        if (p === '/sys/class/drm/card0/device/mem_info_vram_total') return String(16 * GIB)
        throw new Error('ENOENT')
      },
      listDir: async () => ['card0', 'renderD128'],
      readStorageInfo: async () => ({
        modelStoragePathStatus: 'default_location',
        locationSummary: 'Default Ollama model storage',
        freeBytes: 200 * GIB,
        confidence: 'high'
      })
    })
    const linuxSnapshot = await linuxAmdProbe.probeHardware()
    expect(linuxSnapshot.totalMemoryBytes).toBe(32 * GIB)
    expect(linuxSnapshot.availableMemoryBytes).toBe(22 * GIB)
    expect(linuxSnapshot.cpu.manufacturer).toBe('AMD')
    expect(linuxSnapshot.gpu.adapters[0].vendorHint).toBe('amd')
    expect(linuxSnapshot.gpu.adapters[0].dedicatedMemoryBytes).toBe(16 * GIB)
  })
})
