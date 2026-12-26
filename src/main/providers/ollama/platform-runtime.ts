import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import {
  getPlatformCapabilities,
  isPathContainedInDirectory,
  resolvePlatformTarget
} from '../../platform'
import type {
  OllamaInstallKind,
  OllamaInstallationDto,
  OllamaSystemdServiceInfo
} from '../../../shared/ollama-runtime'
import type { ModelStoragePathStatus } from '../../../shared/ollama-recommendations'

export interface FileStatResult {
  readonly exists: boolean
  readonly isFile: boolean
  readonly sizeBytes: number
  readonly isExecutable?: boolean
  readonly canonicalPath?: string
  readonly errorCode?: string
}

export interface SpawnOutcome {
  readonly spawned: boolean
  readonly pid?: number
  readonly errorMessage?: string
  readonly errorCode?: string
}

export interface UninstallRegistryEntry {
  readonly displayName?: string
  readonly publisher?: string
  readonly installLocation?: string
  readonly displayIcon?: string
}

export interface RawCpuProbeResult {
  readonly model?: string
  readonly manufacturer?: string
  readonly physicalCores?: number
  readonly logicalCores?: number
  readonly warning?: string
}

export interface RawGpuProbeEntry {
  readonly name: string
  readonly vendorHint?: string
  readonly providerName?: string
  readonly driverVersion?: string
  readonly matchingDeviceId?: string
  readonly unifiedMemory?: boolean
  readonly dedicatedMemoryBytes?: number
  readonly sharedMemoryBytes?: number
  readonly nvidiaSmiDriverVersion?: string
  readonly nvidiaSmiMemoryTotalBytes?: number
  readonly isVirtualOrBasic?: boolean
}

export interface RawGpuProbeResult {
  readonly adapters: readonly RawGpuProbeEntry[]
  readonly failed?: boolean
  readonly warning?: string
}

export interface RawStorageProbeResult {
  readonly modelStoragePathStatus: ModelStoragePathStatus
  readonly locationSummary: string
  readonly volumeLabel?: string
  readonly freeBytes?: number
  readonly totalBytes?: number
  readonly confidence: 'high' | 'medium' | 'low' | 'unknown'
  readonly limitationNote?: string
}

export interface RawHardwareProbeSnapshot {
  readonly platform: string
  readonly architecture: string
  readonly osVersion?: string
  readonly osRelease?: string
  readonly totalMemoryBytes?: number
  readonly availableMemoryBytes?: number
  readonly cpu: RawCpuProbeResult
  readonly gpu: RawGpuProbeResult
  readonly storage: RawStorageProbeResult
  readonly probeWarnings: readonly string[]
}

export interface OllamaPlatformProbe {
  readonly platform: string
  readonly architecture?: string
  detectInstallation(): Promise<OllamaInstallationDto>
  isProcessRunning(processName: string): Promise<boolean>
  launchInstallation(installation: OllamaInstallationDto): Promise<SpawnOutcome>
  stopOwnedProcesses?(): Promise<void>
  probeHardware?(): Promise<RawHardwareProbeSnapshot>
}

export interface WindowsPlatformProbeDeps {
  readonly platform?: string
  readonly architecture?: string
  readonly env?: Record<string, string | undefined>
  readonly statFile?: (targetPath: string) => Promise<FileStatResult>
  readonly checkExecutable?: (targetPath: string) => Promise<boolean>
  readonly readFileText?: (targetPath: string) => Promise<string>
  readonly listDir?: (dirPath: string) => Promise<readonly string[]>
  readonly execCommand?: (
    command: string,
    args: readonly string[],
    timeoutMs?: number
  ) => Promise<string>
  readonly querySystemdService?: () => Promise<OllamaSystemdServiceInfo>
  readonly readRegistryPathEntries?: () => Promise<readonly string[]>
  readonly readUninstallEntries?: () => Promise<readonly UninstallRegistryEntry[]>
  readonly checkProcessRunning?: (processName: string) => Promise<boolean>
  readonly spawnDetached?: (
    executablePath: string,
    args: readonly string[]
  ) => Promise<SpawnOutcome>
  readonly killProcessPid?: (pid: number, signal: NodeJS.Signals) => void
  readonly readOsInfo?: () => {
    platform: string
    architecture: string
    release?: string
    version?: string
  }
  readonly readMemoryInfo?: () => {
    totalBytes?: number
    availableBytes?: number
  }
  readonly readCpuInfo?: () => Promise<RawCpuProbeResult>
  readonly readGpuInfo?: () => Promise<RawGpuProbeResult>
  readonly readStorageInfo?: () => Promise<RawStorageProbeResult>
}

export type PlatformProbeDeps = WindowsPlatformProbeDeps

const WINDOWS_DESKTOP_EXE = 'ollama app.exe'
const WINDOWS_CLI_EXE = 'ollama.exe'
const MACOS_OPEN_BIN = '/usr/bin/open'
const FORBIDDEN_EXECUTABLE_NAMES = new Set([
  'ollamasetup.exe',
  'unins000.exe',
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'sh',
  'bash',
  'zsh',
  'sudo',
  'su'
])

function defaultStatFile(targetPath: string): Promise<FileStatResult> {
  return (async () => {
    try {
      const stat = await fs.promises.stat(targetPath)
      const canonicalPath = await fs.promises.realpath(targetPath)
      let isExecutable: boolean | undefined = stat.isFile()
      if (stat.isFile() && process.platform !== 'win32') {
        try {
          await fs.promises.access(canonicalPath, fs.constants.X_OK)
          isExecutable = true
        } catch {
          isExecutable = false
        }
      }
      return {
        exists: true,
        isFile: stat.isFile(),
        sizeBytes: stat.size,
        ...(isExecutable !== undefined ? { isExecutable } : {}),
        canonicalPath
      }
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : 'UNKNOWN'
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { exists: false, isFile: false, sizeBytes: 0 }
      }
      return {
        exists: false,
        isFile: false,
        sizeBytes: 0,
        errorCode: code
      }
    }
  })()
}

function runExecFile(command: string, args: readonly string[], timeoutMs = 2500): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 512 * 1024
      },
      (err, stdout) => {
        if (err) {
          reject(err)
          return
        }
        resolve(String(stdout ?? ''))
      }
    )
  })
}

function expandWindowsEnvVars(rawValue: string, env: Record<string, string | undefined>): string {
  return rawValue.replace(/%([^%]+)%/g, (full, varName: string) => {
    const match = Object.entries(env).find(([k]) => k.toLowerCase() === varName.toLowerCase())
    return match?.[1] ?? full
  })
}

async function defaultReadRegistryPathEntries(
  env: Record<string, string | undefined>
): Promise<readonly string[]> {
  const keys = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
  ]
  const dirs: string[] = []

  for (const key of keys) {
    try {
      const out = await runExecFile('reg.exe', ['query', key, '/v', 'Path'])
      const match = /Path\s+REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(out)
      if (!match?.[1]) continue
      const expanded = expandWindowsEnvVars(match[1].trim(), env)
      for (const segment of expanded.split(';')) {
        const trimmed = segment.trim().replace(/^"|"$/g, '')
        if (trimmed) {
          dirs.push(trimmed)
        }
      }
    } catch {
      // Registry value may not exist (e.g., empty HKCU Path); continue safely
    }
  }

  return dirs
}

function parseRegUninstallOutput(rawOutput: string): UninstallRegistryEntry[] {
  const entries: UninstallRegistryEntry[] = []
  const blocks = rawOutput.split(/\r?\n\r?\n+/)
  for (const block of blocks) {
    const lines = block.split(/\r?\n/)
    let displayName: string | undefined
    let publisher: string | undefined
    let installLocation: string | undefined
    let displayIcon: string | undefined

    for (const line of lines) {
      const trimmed = line.trim()
      const nameMatch = /^DisplayName\s+REG_\w+\s+(.+)$/i.exec(trimmed)
      if (nameMatch) displayName = nameMatch[1].trim()
      const pubMatch = /^Publisher\s+REG_\w+\s+(.+)$/i.exec(trimmed)
      if (pubMatch) publisher = pubMatch[1].trim()
      const locMatch = /^InstallLocation\s+REG_\w+\s+(.+)$/i.exec(trimmed)
      if (locMatch) installLocation = locMatch[1].trim().replace(/^"|"$/g, '')
      const iconMatch = /^DisplayIcon\s+REG_\w+\s+(.+)$/i.exec(trimmed)
      if (iconMatch) displayIcon = iconMatch[1].trim().replace(/^"|"$/g, '').split(',')[0]
    }

    if (displayName || publisher || installLocation || displayIcon) {
      entries.push({ displayName, publisher, installLocation, displayIcon })
    }
  }
  return entries
}

async function defaultReadUninstallEntries(): Promise<readonly UninstallRegistryEntry[]> {
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  const results: UninstallRegistryEntry[] = []

  for (const root of roots) {
    try {
      const out = await runExecFile('reg.exe', ['query', root, '/s', '/f', 'Ollama', '/d'], 3000)
      for (const parsed of parseRegUninstallOutput(out)) {
        const isOllama =
          Boolean(parsed.displayName && /^ollama\b/i.test(parsed.displayName)) ||
          Boolean(parsed.publisher && /\bollama\b/i.test(parsed.publisher))
        if (isOllama) {
          results.push(parsed)
        }
      }
    } catch {
      // Ignore absent registry hives or non-matching queries
    }
  }

  return results
}

async function defaultCheckWindowsProcessRunning(processName: string): Promise<boolean> {
  try {
    const out = await runExecFile(
      'tasklist.exe',
      ['/FI', `IMAGENAME eq ${processName}`, '/FO', 'CSV', '/NH'],
      2500
    )
    return out.toLowerCase().includes(processName.toLowerCase())
  } catch {
    return false
  }
}

async function defaultSpawnDetached(
  executablePath: string,
  args: readonly string[]
): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    try {
      const child = spawn(executablePath, [...args], {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })

      let settled = false
      const settle = (outcome: SpawnOutcome): void => {
        if (settled) return
        settled = true
        resolve(outcome)
      }

      child.once('error', (err: NodeJS.ErrnoException) => {
        settle({
          spawned: false,
          errorCode: err.code ?? 'SPAWN_FAILED',
          errorMessage: err.message
        })
      })

      child.once('spawn', () => {
        try {
          child.unref()
        } catch {
          // Ignore unref errors
        }
        settle({
          spawned: true,
          pid: child.pid
        })
      })
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : 'SPAWN_FAILED'
      settleFailure(err, code, resolve)
    }
  })
}

function settleFailure(err: unknown, code: string, resolve: (value: SpawnOutcome) => void): void {
  resolve({
    spawned: false,
    errorCode: code,
    errorMessage: err instanceof Error ? err.message : String(err)
  })
}

function parseRegistryInteger(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 16)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const dec = Number(trimmed)
  return Number.isFinite(dec) && dec > 0 ? Math.floor(dec) : undefined
}

function extractDriveLabel(targetPath: string, platform: string): string | undefined {
  if (platform === 'win32') {
    const root = path.win32.parse(targetPath).root
    const match = /^([A-Za-z]):/.exec(root)
    return match ? `Drive ${match[1].toUpperCase()}:` : undefined
  }
  return undefined
}

async function defaultReadFileText(targetPath: string): Promise<string> {
  return fs.promises.readFile(targetPath, 'utf8')
}

async function defaultListDir(dirPath: string): Promise<readonly string[]> {
  return fs.promises.readdir(dirPath)
}

async function defaultReadCpuInfo(
  platform: string,
  architecture: string,
  execCommand: (command: string, args: readonly string[], timeoutMs?: number) => Promise<string>,
  readFileText: (targetPath: string) => Promise<string>
): Promise<RawCpuProbeResult> {
  try {
    const cpus = os.cpus()
    let model = cpus[0]?.model?.trim() || undefined
    let manufacturer: string | undefined
    const logicalCores = Array.isArray(cpus) && cpus.length > 0 ? cpus.length : undefined

    if (platform === 'win32') {
      try {
        const out = await execCommand(
          'reg.exe',
          ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0'],
          2000
        )
        const nameMatch = /ProcessorNameString\s+REG_SZ\s+(.+)/i.exec(out)
        if (nameMatch?.[1]?.trim()) {
          model = nameMatch[1].trim()
        }
        const vendorMatch = /VendorIdentifier\s+REG_SZ\s+(.+)/i.exec(out)
        if (vendorMatch?.[1]?.trim()) {
          const rawVendor = vendorMatch[1].trim()
          if (/amd/i.test(rawVendor)) manufacturer = 'AMD'
          else if (/intel/i.test(rawVendor)) manufacturer = 'Intel'
          else manufacturer = rawVendor
        }
      } catch {
        // Fallback silently to os.cpus() metadata
      }
    } else if (platform === 'darwin') {
      try {
        const brand = (
          await execCommand('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'], 2000)
        ).trim()
        if (brand) {
          model = brand
        }
      } catch {
        // sysctl may not expose machdep.cpu.brand_string on all Apple Silicon VMs; os.cpus() suffices
      }
      if (architecture === 'arm64' && (!manufacturer || /\bapple\b/i.test(model ?? ''))) {
        manufacturer = 'Apple'
      }
    } else if (platform === 'linux') {
      try {
        const cpuinfo = await readFileText('/proc/cpuinfo')
        const modelLine = /^model name\s*:\s*(.+)$/im.exec(cpuinfo)
        if (modelLine?.[1]?.trim()) {
          model = modelLine[1].trim()
        }
        const vendorLine = /^vendor_id\s*:\s*(.+)$/im.exec(cpuinfo)
        if (vendorLine?.[1]?.trim()) {
          const v = vendorLine[1].trim()
          if (/authenticamd/i.test(v)) manufacturer = 'AMD'
          else if (/genuineintel/i.test(v)) manufacturer = 'Intel'
        }
      } catch {
        // Fall back safely to os.cpus()
      }
    }

    if (!manufacturer && model) {
      if (/\bamd\b|\bryzen\b|\bepyc\b|\bathlon\b/i.test(model)) manufacturer = 'AMD'
      else if (/\bintel\b|\bcore\b|\bxeon\b|\bceleron\b|\bpentium\b/i.test(model))
        manufacturer = 'Intel'
      else if (/\bapple\b/i.test(model)) manufacturer = 'Apple'
    }

    return {
      ...(model ? { model } : {}),
      ...(manufacturer ? { manufacturer } : {}),
      ...(logicalCores ? { logicalCores } : {})
    }
  } catch (err: unknown) {
    return {
      warning:
        err instanceof Error
          ? `CPU detection failed: ${err.message}`
          : 'CPU detection failed unexpectedly.'
    }
  }
}

async function defaultReadLinuxMemoryInfo(
  readFileText: (targetPath: string) => Promise<string>
): Promise<{ totalBytes?: number; availableBytes?: number }> {
  let totalBytes: number | undefined = os.totalmem()
  let availableBytes: number | undefined = os.freemem()

  try {
    const meminfo = await readFileText('/proc/meminfo')
    const totalMatch = /^MemTotal:\s*(\d+)\s*kB/im.exec(meminfo)
    const availMatch = /^MemAvailable:\s*(\d+)\s*kB/im.exec(meminfo)
    const freeMatch = /^MemFree:\s*(\d+)\s*kB/im.exec(meminfo)

    if (totalMatch?.[1]) {
      const parsedTotal = Number(totalMatch[1]) * 1024
      if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
        totalBytes = parsedTotal
      }
    }
    if (availMatch?.[1]) {
      const parsedAvail = Number(availMatch[1]) * 1024
      if (Number.isFinite(parsedAvail) && parsedAvail >= 0) {
        availableBytes = parsedAvail
      }
    } else if (freeMatch?.[1]) {
      const parsedFree = Number(freeMatch[1]) * 1024
      if (Number.isFinite(parsedFree) && parsedFree >= 0) {
        availableBytes = parsedFree
      }
    }
  } catch {
    // Fallback to Node os.totalmem()/os.freemem()
  }

  return { totalBytes, availableBytes }
}

async function queryLinuxNvidiaSmiGpus(
  statFile: (targetPath: string) => Promise<FileStatResult>,
  execCommand: (command: string, args: readonly string[], timeoutMs?: number) => Promise<string>
): Promise<Array<{ name: string; driverVersion?: string; memoryTotalBytes?: number }>> {
  const candidates = ['/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi']
  let verifiedPath: string | undefined
  for (const candidate of candidates) {
    const st = await statFile(candidate)
    if (st.exists && st.isFile && st.sizeBytes > 0 && st.isExecutable !== false) {
      verifiedPath = st.canonicalPath ?? candidate
      break
    }
  }
  if (!verifiedPath) return []

  try {
    const out = await execCommand(
      verifiedPath,
      ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader,nounits'],
      2500
    )
    const rows: Array<{ name: string; driverVersion?: string; memoryTotalBytes?: number }> = []
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parts = trimmed.split(',').map((p) => p.trim())
      if (parts.length < 3) continue
      const name = parts[0]
      const driverVersion = parts[1] || undefined
      const mib = Number(parts[2])
      const memoryTotalBytes =
        Number.isFinite(mib) && mib > 0 ? Math.round(mib * 1024 * 1024) : undefined
      if (name) rows.push({ name, driverVersion, memoryTotalBytes })
    }
    return rows
  } catch {
    return []
  }
}

async function defaultReadMacOsGpus(
  architecture: string,
  execCommand: (command: string, args: readonly string[], timeoutMs?: number) => Promise<string>
): Promise<RawGpuProbeResult> {
  try {
    const rawJson = await execCommand(
      '/usr/sbin/system_profiler',
      ['SPDisplaysDataType', '-json'],
      2500
    )
    const parsed = JSON.parse(rawJson) as {
      SPDisplaysDataType?: Array<Record<string, unknown>>
    }
    const entries = Array.isArray(parsed?.SPDisplaysDataType) ? parsed.SPDisplaysDataType : []
    const adapters: RawGpuProbeEntry[] = []

    for (const item of entries) {
      const name =
        (typeof item['sppci_model'] === 'string' && item['sppci_model'].trim()) ||
        (typeof item['_name'] === 'string' && item['_name'].trim()) ||
        ''
      if (!name) continue

      const vendorRaw = typeof item['sppci_vendor'] === 'string' ? item['sppci_vendor'] : ''
      const isApple =
        /\bapple\b/i.test(name) ||
        /\bapple\b/i.test(vendorRaw) ||
        vendorRaw.toLowerCase().includes('0x106b')

      if (isApple) {
        adapters.push({
          name,
          vendorHint: 'apple',
          providerName: 'Apple',
          unifiedMemory: true
        })
      } else {
        adapters.push({
          name,
          ...(vendorRaw ? { providerName: vendorRaw } : {})
        })
      }
    }

    if (adapters.length === 0 && architecture === 'arm64') {
      return {
        adapters: [
          {
            name: 'Apple Silicon Unified GPU',
            vendorHint: 'apple',
            providerName: 'Apple',
            unifiedMemory: true
          }
        ],
        warning:
          'GPU details could not be read from system_profiler; Metal capability remains unverified until Ollama runs.'
      }
    }

    return { adapters }
  } catch {
    if (architecture === 'arm64') {
      return {
        adapters: [
          {
            name: 'Apple Silicon Unified GPU',
            vendorHint: 'apple',
            providerName: 'Apple',
            unifiedMemory: true
          }
        ],
        warning:
          'Unable to query system_profiler for GPU details; Apple Silicon unified memory will be conservatively evaluated.'
      }
    }
    return {
      adapters: [],
      warning: 'macOS GPU inspection unavailable; CPU/memory heuristics apply.'
    }
  }
}

async function defaultReadLinuxGpus(
  statFile: (targetPath: string) => Promise<FileStatResult>,
  execCommand: (command: string, args: readonly string[], timeoutMs?: number) => Promise<string>,
  readFileText: (targetPath: string) => Promise<string>,
  listDir: (dirPath: string) => Promise<readonly string[]>
): Promise<RawGpuProbeResult> {
  const adapters: RawGpuProbeEntry[] = []

  // 1. Optional NVIDIA probe via trusted read-only paths
  const nvidiaRows = await queryLinuxNvidiaSmiGpus(statFile, execCommand)
  for (const nv of nvidiaRows) {
    adapters.push({
      name: nv.name,
      vendorHint: 'nvidia',
      providerName: 'NVIDIA',
      nvidiaSmiDriverVersion: nv.driverVersion,
      nvidiaSmiMemoryTotalBytes: nv.memoryTotalBytes
    })
  }

  // 2. Non-privileged DRM sysfs inspection for AMD / Intel / unreported GPUs
  try {
    const drmEntries = await listDir('/sys/class/drm')
    const cardNames = drmEntries.filter((entry) => /^card\d+$/.test(entry))
    for (const card of cardNames) {
      const devDir = path.posix.join('/sys/class/drm', card, 'device')
      let vendorHex = ''
      try {
        vendorHex = (await readFileText(path.posix.join(devDir, 'vendor'))).trim().toLowerCase()
      } catch {
        continue
      }

      if (vendorHex === '0x10de') {
        if (adapters.some((a) => a.vendorHint === 'nvidia')) {
          continue
        }
        adapters.push({
          name: `NVIDIA DRM Adapter (${card})`,
          vendorHint: 'nvidia',
          providerName: 'NVIDIA'
        })
      } else if (vendorHex === '0x1002') {
        let vramBytes: number | undefined
        try {
          const rawVram = (
            await readFileText(path.posix.join(devDir, 'mem_info_vram_total'))
          ).trim()
          const parsedVram = Number(rawVram)
          if (Number.isFinite(parsedVram) && parsedVram > 0) {
            vramBytes = parsedVram
          }
        } catch {
          // Integrated AMD APUs or older kernels may omit mem_info_vram_total
        }
        adapters.push({
          name: `AMD Radeon Graphics (${card})`,
          vendorHint: 'amd',
          providerName: 'AMD',
          matchingDeviceId: 'PCI\\VEN_1002',
          ...(vramBytes !== undefined ? { dedicatedMemoryBytes: vramBytes } : {})
        })
      } else if (vendorHex === '0x8086') {
        adapters.push({
          name: `Intel Graphics (${card})`,
          vendorHint: 'intel',
          providerName: 'Intel',
          matchingDeviceId: 'PCI\\VEN_8086'
        })
      }
    }
  } catch {
    // /sys/class/drm unavailable in containers or sandboxed environments
  }

  if (adapters.length === 0) {
    return {
      adapters: [],
      warning:
        'No dedicated Linux GPU utility or DRM device was detected; recommendations assume CPU and system RAM execution.'
    }
  }

  return { adapters }
}

async function queryNvidiaSmiGpus(
  env: Record<string, string | undefined>,
  statFile: (targetPath: string) => Promise<FileStatResult>
): Promise<Array<{ name: string; driverVersion?: string; memoryTotalBytes?: number }>> {
  const candidates: string[] = []
  const systemRoot = env.SystemRoot?.trim() || 'C:\\Windows'
  const programFiles = env.ProgramFiles?.trim() || 'C:\\Program Files'
  candidates.push(path.win32.join(systemRoot, 'System32', 'nvidia-smi.exe'))
  candidates.push(path.win32.join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'))

  let verifiedPath: string | undefined
  for (const candidate of candidates) {
    const st = await statFile(candidate)
    if (st.exists && st.isFile && st.sizeBytes > 0) {
      verifiedPath = st.canonicalPath ?? candidate
      break
    }
  }

  if (!verifiedPath) {
    return []
  }

  try {
    const out = await runExecFile(
      verifiedPath,
      ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader,nounits'],
      2500
    )
    const rows: Array<{ name: string; driverVersion?: string; memoryTotalBytes?: number }> = []
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parts = trimmed.split(',').map((p) => p.trim())
      if (parts.length < 3) continue
      const name = parts[0]
      const driverVersion = parts[1] || undefined
      const mib = Number(parts[2])
      const memoryTotalBytes =
        Number.isFinite(mib) && mib > 0 ? Math.round(mib * 1024 * 1024) : undefined
      if (name) {
        rows.push({ name, driverVersion, memoryTotalBytes })
      }
    }
    return rows
  } catch {
    return []
  }
}

function parseVideoKeyProperties(rawOutput: string): {
  driverDesc?: string
  providerName?: string
  driverVersion?: string
  matchingDeviceId?: string
  memoryBytes?: number
} {
  let driverDesc: string | undefined
  let providerName: string | undefined
  let driverVersion: string | undefined
  let matchingDeviceId: string | undefined
  let qwMemoryBytes: number | undefined
  let dwMemoryBytes: number | undefined

  for (const line of rawOutput.split(/\r?\n/)) {
    const trimmed = line.trim()
    const descMatch = /^DriverDesc\s+REG_\w+\s+(.+)$/i.exec(trimmed)
    if (descMatch) driverDesc = descMatch[1].trim()
    const provMatch = /^ProviderName\s+REG_\w+\s+(.+)$/i.exec(trimmed)
    if (provMatch) providerName = provMatch[1].trim()
    const verMatch = /^DriverVersion\s+REG_\w+\s+(.+)$/i.exec(trimmed)
    if (verMatch) driverVersion = verMatch[1].trim()
    const devMatch = /^MatchingDeviceId\s+REG_\w+\s+(.+)$/i.exec(trimmed)
    if (devMatch) matchingDeviceId = devMatch[1].trim()
    const qwMatch = /^HardwareInformation\.qwMemorySize\s+REG_QWORD\s+(.+)$/i.exec(trimmed)
    if (qwMatch) qwMemoryBytes = parseRegistryInteger(qwMatch[1])
    const dwMatch = /^HardwareInformation\.MemorySize\s+REG_DWORD\s+(.+)$/i.exec(trimmed)
    if (dwMatch) dwMemoryBytes = parseRegistryInteger(dwMatch[1])
  }

  return {
    driverDesc,
    providerName,
    driverVersion,
    matchingDeviceId,
    memoryBytes: qwMemoryBytes ?? dwMemoryBytes
  }
}

async function defaultReadWindowsGpus(
  env: Record<string, string | undefined>,
  statFile: (targetPath: string) => Promise<FileStatResult>
): Promise<RawGpuProbeResult> {
  try {
    const adapters: RawGpuProbeEntry[] = []
    const seenAdapterKeys = new Set<string>()
    const seenVideoGuids = new Set<string>()

    try {
      const videoMapOut = await runExecFile(
        'reg.exe',
        ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\VIDEO'],
        2500
      )
      for (const line of videoMapOut.split(/\r?\n/)) {
        const match =
          /\\Registry\\Machine\\(System\\CurrentControlSet\\Control\\Video\\\{[^}]+\})\\(\d{4})/i.exec(
            line
          )
        if (!match) continue
        const videoRoot = `HKLM\\${match[1]}`
        const normalizedGuid = videoRoot.toLowerCase()
        if (seenVideoGuids.has(normalizedGuid)) continue
        seenVideoGuids.add(normalizedGuid)

        const subKey = `${videoRoot}\\0000`
        try {
          const propsOut = await runExecFile('reg.exe', ['query', subKey], 2500)
          const props = parseVideoKeyProperties(propsOut)
          if (!props.driverDesc) continue

          const isVirtualOrBasic =
            /microsoft basic display|basicdisplay|virtual|vmware|vbox|qxl|hyper-v/i.test(
              props.driverDesc
            ) || /VEN_1414/i.test(props.matchingDeviceId ?? '')

          const dedupeKey = (
            props.matchingDeviceId || `${props.driverDesc}|${props.providerName ?? ''}`
          ).toLowerCase()
          if (seenAdapterKeys.has(dedupeKey)) continue
          seenAdapterKeys.add(dedupeKey)

          adapters.push({
            name: props.driverDesc,
            providerName: props.providerName,
            driverVersion: props.driverVersion,
            matchingDeviceId: props.matchingDeviceId,
            ...(typeof props.memoryBytes === 'number'
              ? { dedicatedMemoryBytes: props.memoryBytes }
              : {}),
            isVirtualOrBasic
          })
        } catch {
          // Skip unreadable video subkey and continue inspecting remaining adapters
        }
      }
    } catch {
      // Fallback to Class registry below if DEVICEMAP\VIDEO is unavailable
    }

    if (adapters.length === 0) {
      try {
        const classRoot =
          'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
        const rootOut = await runExecFile('reg.exe', ['query', classRoot], 2500)
        const subKeys = rootOut
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /\\(\d{4})$/.test(l))

        for (const subKey of subKeys) {
          try {
            const propsOut = await runExecFile('reg.exe', ['query', subKey], 2500)
            const props = parseVideoKeyProperties(propsOut)
            if (!props.driverDesc) continue
            const dedupeKey = (props.matchingDeviceId || props.driverDesc).toLowerCase()
            if (seenAdapterKeys.has(dedupeKey)) continue
            seenAdapterKeys.add(dedupeKey)

            adapters.push({
              name: props.driverDesc,
              providerName: props.providerName,
              driverVersion: props.driverVersion,
              matchingDeviceId: props.matchingDeviceId,
              ...(typeof props.memoryBytes === 'number'
                ? { dedicatedMemoryBytes: props.memoryBytes }
                : {}),
              isVirtualOrBasic: /basic display|virtual|vmware|vbox/i.test(props.driverDesc)
            })
          } catch {
            // Continue
          }
        }
      } catch {
        // Ignore fallback registry errors
      }
    }

    // Optional verified nvidia-smi enrichment for accurate consumer driver version and VRAM >4GB
    const nvidiaRows = await queryNvidiaSmiGpus(env, statFile)
    for (const nv of nvidiaRows) {
      const existingIdx = adapters.findIndex(
        (a) =>
          /nvidia/i.test(a.name) ||
          /nvidia/i.test(a.providerName ?? '') ||
          /VEN_10DE/i.test(a.matchingDeviceId ?? '')
      )
      if (existingIdx >= 0) {
        adapters[existingIdx] = {
          ...adapters[existingIdx],
          nvidiaSmiDriverVersion: nv.driverVersion,
          nvidiaSmiMemoryTotalBytes: nv.memoryTotalBytes
        }
      } else {
        adapters.push({
          name: nv.name,
          vendorHint: 'nvidia',
          providerName: 'NVIDIA',
          nvidiaSmiDriverVersion: nv.driverVersion,
          nvidiaSmiMemoryTotalBytes: nv.memoryTotalBytes
        })
      }
    }

    const physicalAdapters = adapters.filter((a) => !a.isVirtualOrBasic)
    return {
      adapters: physicalAdapters.length > 0 ? physicalAdapters : adapters
    }
  } catch (err: unknown) {
    return {
      adapters: [],
      failed: true,
      warning:
        err instanceof Error
          ? `GPU detection encountered an error: ${err.message}`
          : 'GPU detection failed unexpectedly.'
    }
  }
}

async function defaultReadStorageInfo(
  platform: string,
  env: Record<string, string | undefined>
): Promise<RawStorageProbeResult> {
  try {
    let targetDir = env.OLLAMA_MODELS?.trim()
    let pathStatus: ModelStoragePathStatus = targetDir ? 'configured_env' : 'unknown'

    if (!targetDir && platform === 'win32') {
      for (const regKey of [
        'HKCU\\Environment',
        'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
      ]) {
        try {
          const out = await runExecFile('reg.exe', ['query', regKey, '/v', 'OLLAMA_MODELS'], 2000)
          const m = /OLLAMA_MODELS\s+REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(out)
          if (m?.[1]?.trim()) {
            targetDir = expandWindowsEnvVars(m[1].trim(), env)
            pathStatus = 'configured_env'
            break
          }
        } catch {
          // OLLAMA_MODELS not set in this hive
        }
      }
    }

    if (!targetDir) {
      const home = env.USERPROFILE?.trim() || os.homedir()
      if (home) {
        targetDir = path.join(home, '.ollama', 'models')
        pathStatus = 'default_location'
      }
    }

    if (!targetDir) {
      return {
        modelStoragePathStatus: 'unknown',
        locationSummary: 'Model storage location unknown',
        confidence: 'unknown',
        limitationNote:
          'Could not determine OLLAMA_MODELS or default user model directory; free storage space is unknown.'
      }
    }

    let candidate = targetDir
    let walkedToRoot = false
    for (let depth = 0; depth < 6; depth++) {
      try {
        await fs.promises.access(candidate)
        break
      } catch {
        const parent = path.dirname(candidate)
        if (parent === candidate) {
          walkedToRoot = true
          break
        }
        walkedToRoot = depth >= 1
        candidate = parent
      }
    }

    const statfs = await fs.promises.statfs(candidate)
    const bsize = Number(statfs.bsize)
    const bavail = Number(statfs.bavail)
    const blocks = Number(statfs.blocks)
    const freeBytes =
      Number.isFinite(bsize) && Number.isFinite(bavail) && bsize > 0 && bavail >= 0
        ? bsize * bavail
        : undefined
    const totalBytes =
      Number.isFinite(bsize) && Number.isFinite(blocks) && bsize > 0 && blocks > 0
        ? bsize * blocks
        : undefined

    if (typeof freeBytes !== 'number') {
      return {
        modelStoragePathStatus: 'unknown',
        locationSummary: 'Storage availability unavailable',
        confidence: 'unknown',
        limitationNote: 'Operating system returned invalid disk space metrics for target volume.'
      }
    }

    const driveLabel = extractDriveLabel(candidate, platform)
    const effectiveStatus: ModelStoragePathStatus =
      pathStatus === 'configured_env'
        ? 'configured_env'
        : walkedToRoot
          ? 'fallback_root'
          : 'default_location'

    const locationSummary =
      pathStatus === 'configured_env'
        ? `Custom OLLAMA_MODELS volume${driveLabel ? ` (${driveLabel})` : ''}`
        : walkedToRoot
          ? `Estimated default Ollama volume${driveLabel ? ` (${driveLabel})` : ''}`
          : `Default Ollama model storage${driveLabel ? ` (${driveLabel})` : ''}`

    return {
      modelStoragePathStatus: effectiveStatus,
      locationSummary,
      ...(driveLabel ? { volumeLabel: driveLabel } : {}),
      freeBytes,
      ...(typeof totalBytes === 'number' ? { totalBytes } : {}),
      confidence: walkedToRoot ? 'medium' : 'high',
      ...(walkedToRoot
        ? {
            limitationNote:
              'The default Ollama models directory has not been created yet; free space is measured on its parent volume.'
          }
        : {})
    }
  } catch (err: unknown) {
    return {
      modelStoragePathStatus: 'unknown',
      locationSummary: 'Model storage space unavailable',
      confidence: 'unknown',
      limitationNote:
        err instanceof Error
          ? `Unable to inspect model storage space: ${err.message}`
          : 'Unable to inspect model storage space.'
    }
  }
}

function normalizeWinPathForComparison(rawPath: string): string {
  return path.win32
    .normalize(rawPath)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
}

function isVerifiedWindowsOllamaDir(
  dirPath: string,
  recognizedDirs: ReadonlySet<string>,
  hasSiblingAppOrUninstaller: boolean
): boolean {
  const norm = normalizeWinPathForComparison(dirPath)
  if (recognizedDirs.has(norm)) {
    return true
  }
  if (hasSiblingAppOrUninstaller) {
    return true
  }
  if (
    norm.endsWith('\\programs\\ollama') ||
    norm.endsWith('\\ollama') ||
    norm.includes('\\scoop\\apps\\ollama\\')
  ) {
    return true
  }
  return false
}

function validateWindowsLaunchTarget(
  candidatePath: string,
  installKind: OllamaInstallKind,
  verifiedInstallDir?: string
): boolean {
  const normalized = path.win32.normalize(candidatePath)
  const baseName = path.win32.basename(normalized).toLowerCase()
  if (FORBIDDEN_EXECUTABLE_NAMES.has(baseName)) {
    return false
  }
  if (installKind === 'windows_desktop_app' && baseName !== WINDOWS_DESKTOP_EXE) {
    return false
  }
  if (installKind === 'standalone_cli' && baseName !== WINDOWS_CLI_EXE) {
    return false
  }
  if (installKind === 'unknown') {
    return false
  }
  if (verifiedInstallDir) {
    const parentDir = normalizeWinPathForComparison(path.win32.dirname(normalized))
    const expectedDir = normalizeWinPathForComparison(verifiedInstallDir)
    if (parentDir !== expectedDir) {
      return false
    }
  }
  return true
}

async function defaultCheckPosixProcessRunning(
  processName: string,
  execCommand: (command: string, args: readonly string[], timeoutMs?: number) => Promise<string>
): Promise<boolean> {
  const safeName = processName.trim()
  if (!/^[a-zA-Z0-9._-]+$/.test(safeName)) {
    return false
  }
  for (const pgrepBin of ['/usr/bin/pgrep', '/bin/pgrep']) {
    try {
      const out = await execCommand(pgrepBin, ['-x', safeName], 2000)
      if (out.trim().length > 0) {
        return true
      }
      return false
    } catch {
      // pgrep exits 1 when no matching process is found, or ENOENT if binary is at another location
    }
  }
  return false
}

async function defaultQueryLinuxSystemdService(
  env: Record<string, string | undefined>,
  statFile: (targetPath: string) => Promise<FileStatResult>,
  execCommand: (command: string, args: readonly string[], timeoutMs?: number) => Promise<string>
): Promise<OllamaSystemdServiceInfo> {
  const systemUnitCandidates = [
    '/etc/systemd/system/ollama.service',
    '/lib/systemd/system/ollama.service',
    '/usr/lib/systemd/system/ollama.service'
  ]
  const homeDir = env.HOME?.trim() || os.homedir()
  const userUnitCandidate = homeDir
    ? path.posix.join(homeDir, '.config', 'systemd', 'user', 'ollama.service')
    : undefined

  let foundUnitPath: string | undefined
  let scope: 'system' | 'user' | 'unknown' = 'unknown'

  for (const unitPath of systemUnitCandidates) {
    const st = await statFile(unitPath)
    if (st.exists && st.isFile) {
      foundUnitPath = unitPath
      scope = 'system'
      break
    }
  }

  if (!foundUnitPath && userUnitCandidate) {
    const st = await statFile(userUnitCandidate)
    if (st.exists && st.isFile) {
      foundUnitPath = userUnitCandidate
      scope = 'user'
    }
  }

  let state: OllamaSystemdServiceInfo['state'] = 'unknown'
  const systemctlBins = ['/bin/systemctl', '/usr/bin/systemctl']
  let systemctlBin: string | undefined
  for (const bin of systemctlBins) {
    const st = await statFile(bin)
    if (st.exists && st.isFile && st.isExecutable !== false) {
      systemctlBin = bin
      break
    }
  }

  if (systemctlBin) {
    const args = scope === 'user' ? ['--user', 'is-active', 'ollama'] : ['is-active', 'ollama']
    try {
      const out = (await execCommand(systemctlBin, args, 1500)).trim().toLowerCase()
      if (out === 'active') state = 'active'
      else if (out === 'inactive' || out === 'activating' || out === 'deactivating')
        state = 'inactive'
      else if (out === 'failed') state = 'failed'
    } catch (err: unknown) {
      const stdout =
        err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string'
          ? err.stdout.trim().toLowerCase()
          : ''
      if (stdout === 'inactive') state = 'inactive'
      else if (stdout === 'failed') state = 'failed'
      else if (stdout === 'active') state = 'active'
    }
  }

  return {
    present: Boolean(foundUnitPath) || state !== 'unknown',
    state,
    scope:
      foundUnitPath || state !== 'unknown' ? (scope === 'unknown' ? 'system' : scope) : 'unknown',
    ...(foundUnitPath ? { unitPath: foundUnitPath } : {})
  }
}

function isDisallowedPosixCliDir(dirPath: string): boolean {
  const normalized = path.posix.normalize(dirPath)
  if (!path.posix.isAbsolute(normalized)) return true
  if (normalized === '/tmp' || normalized.startsWith('/tmp/')) return true
  if (normalized === '/var/tmp' || normalized.startsWith('/var/tmp/')) return true
  const cwd = process.cwd()
  if (cwd && isPathContainedInDirectory(cwd, normalized, { allowEqual: true })) {
    return true
  }
  return false
}

/**
 * Cross-platform probe for Ollama installation discovery, safe process launch, and hardware inspection.
 * Supports Windows x64, macOS Apple Silicon (darwin-arm64), and Linux x64 (glibc).
 * Never scans user model directories (~/.ollama/models or OLLAMA_MODELS) as executables.
 * Never uses shell execution, never invokes sudo, and never kills external user/system Ollama services.
 */
export class DefaultOllamaPlatformProbe implements OllamaPlatformProbe {
  public readonly platform: string
  public readonly architecture: string
  private readonly env: Record<string, string | undefined>
  private readonly statFile: (targetPath: string) => Promise<FileStatResult>
  private readonly checkExecutableFn: (targetPath: string) => Promise<boolean>
  private readonly readFileTextFn: (targetPath: string) => Promise<string>
  private readonly listDirFn: (dirPath: string) => Promise<readonly string[]>
  private readonly execCommandFn: (
    command: string,
    args: readonly string[],
    timeoutMs?: number
  ) => Promise<string>
  private readonly querySystemdServiceFn: () => Promise<OllamaSystemdServiceInfo>
  private readonly readRegistryPathEntries: () => Promise<readonly string[]>
  private readonly readUninstallEntries: () => Promise<readonly UninstallRegistryEntry[]>
  private readonly checkProcessRunningFn: (processName: string) => Promise<boolean>
  private readonly spawnDetachedFn: (
    executablePath: string,
    args: readonly string[]
  ) => Promise<SpawnOutcome>
  private readonly killProcessPidFn: (pid: number, signal: NodeJS.Signals) => void
  private readonly ownedServerPids = new Set<number>()
  private readonly readOsInfoFn: () => {
    platform: string
    architecture: string
    release?: string
    version?: string
  }
  private readonly readMemoryInfoFn: () => Promise<{
    totalBytes?: number
    availableBytes?: number
  }>
  private readonly readCpuInfoFn: () => Promise<RawCpuProbeResult>
  private readonly readGpuInfoFn: () => Promise<RawGpuProbeResult>
  private readonly readStorageInfoFn: () => Promise<RawStorageProbeResult>

  constructor(deps: WindowsPlatformProbeDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.architecture =
      deps.architecture ??
      (this.platform !== process.platform
        ? this.platform === 'darwin'
          ? 'arm64'
          : 'x64'
        : process.arch)
    this.env = deps.env ?? process.env
    this.statFile = deps.statFile ?? defaultStatFile
    this.checkExecutableFn =
      deps.checkExecutable ??
      (async (targetPath: string) => {
        const st = await this.statFile(targetPath)
        return Boolean(st.exists && st.isFile && st.isExecutable !== false)
      })
    this.readFileTextFn = deps.readFileText ?? defaultReadFileText
    this.listDirFn = deps.listDir ?? defaultListDir
    this.execCommandFn = deps.execCommand ?? runExecFile
    this.querySystemdServiceFn =
      deps.querySystemdService ??
      (() => defaultQueryLinuxSystemdService(this.env, this.statFile, this.execCommandFn))
    this.readRegistryPathEntries =
      deps.readRegistryPathEntries ?? (() => defaultReadRegistryPathEntries(this.env))
    this.readUninstallEntries = deps.readUninstallEntries ?? defaultReadUninstallEntries
    this.checkProcessRunningFn =
      deps.checkProcessRunning ??
      (this.platform === 'win32'
        ? defaultCheckWindowsProcessRunning
        : (name) => defaultCheckPosixProcessRunning(name, this.execCommandFn))
    this.spawnDetachedFn = deps.spawnDetached ?? defaultSpawnDetached
    this.killProcessPidFn =
      deps.killProcessPid ??
      ((pid: number, signal: NodeJS.Signals) => {
        process.kill(pid, signal)
      })
    this.readOsInfoFn =
      deps.readOsInfo ??
      (() => ({
        platform: this.platform,
        architecture: this.architecture,
        release: os.release(),
        version: typeof os.version === 'function' ? os.version() : undefined
      }))
    this.readMemoryInfoFn = deps.readMemoryInfo
      ? async () => deps.readMemoryInfo!()
      : this.platform === 'linux'
        ? () => defaultReadLinuxMemoryInfo(this.readFileTextFn)
        : async () => ({
            totalBytes: os.totalmem(),
            availableBytes: os.freemem()
          })
    this.readCpuInfoFn =
      deps.readCpuInfo ??
      (() =>
        defaultReadCpuInfo(
          this.platform,
          this.architecture,
          this.execCommandFn,
          this.readFileTextFn
        ))
    this.readGpuInfoFn =
      deps.readGpuInfo ??
      (() => {
        if (this.platform === 'win32') {
          return defaultReadWindowsGpus(this.env, this.statFile)
        }
        if (this.platform === 'darwin') {
          return defaultReadMacOsGpus(this.architecture, this.execCommandFn)
        }
        if (this.platform === 'linux') {
          return defaultReadLinuxGpus(
            this.statFile,
            this.execCommandFn,
            this.readFileTextFn,
            this.listDirFn
          )
        }
        return Promise.resolve({
          adapters: [],
          warning: `GPU inspection is unavailable on unsupported platform '${this.platform}'.`
        })
      })
    this.readStorageInfoFn =
      deps.readStorageInfo ?? (() => defaultReadStorageInfo(this.platform, this.env))
  }

  public getOwnedServerPids(): readonly number[] {
    return [...this.ownedServerPids]
  }

  public async stopOwnedProcesses(): Promise<void> {
    const pids = [...this.ownedServerPids]
    this.ownedServerPids.clear()
    for (const pid of pids) {
      if (!Number.isInteger(pid) || pid <= 0) continue
      try {
        this.killProcessPidFn(pid, 'SIGTERM')
      } catch {
        // Process already exited (ESRCH) or inaccessible; never throw on shutdown
      }
    }
  }

  public async isProcessRunning(processName: string): Promise<boolean> {
    const capabilities = getPlatformCapabilities(
      this.platform as NodeJS.Platform,
      this.architecture as NodeJS.Architecture
    )
    if (capabilities.target === 'unsupported' && this.platform !== 'win32') {
      return false
    }
    return this.checkProcessRunningFn(processName)
  }

  public async detectInstallation(): Promise<OllamaInstallationDto> {
    if (this.platform !== 'win32') {
      return this.detectPosixInstallation()
    }

    const recognizedDirs = new Set<string>()
    const standardCandidateDirs: string[] = []
    const localAppData = this.env.LOCALAPPDATA?.trim()
    const programFiles = this.env.ProgramFiles?.trim()
    const userProfile = this.env.USERPROFILE?.trim()

    if (localAppData) {
      const stdDir = path.win32.join(localAppData, 'Programs', 'Ollama')
      standardCandidateDirs.push(stdDir)
      recognizedDirs.add(normalizeWinPathForComparison(stdDir))
    }
    if (programFiles) {
      const pfDir = path.win32.join(programFiles, 'Ollama')
      standardCandidateDirs.push(pfDir)
      recognizedDirs.add(normalizeWinPathForComparison(pfDir))
    }
    if (userProfile) {
      const scoopDir = path.win32.join(userProfile, 'scoop', 'apps', 'ollama', 'current')
      recognizedDirs.add(normalizeWinPathForComparison(scoopDir))
    }

    let encounteredErrorCode: string | undefined

    const inspectDirectory = async (
      dirPath: string,
      source: 'standard_dir' | 'path' | 'registry',
      allowUnverifiedFlag: boolean
    ): Promise<OllamaInstallationDto | null> => {
      const desktopPath = path.win32.join(dirPath, WINDOWS_DESKTOP_EXE)
      const cliPath = path.win32.join(dirPath, WINDOWS_CLI_EXE)
      const uninstallerPath = path.win32.join(dirPath, 'unins000.exe')

      const [desktopStat, cliStat, uninstallerStat] = await Promise.all([
        this.statFile(desktopPath),
        this.statFile(cliPath),
        this.statFile(uninstallerPath)
      ])

      for (const s of [desktopStat, cliStat]) {
        if (s.errorCode) {
          encounteredErrorCode = s.errorCode
        }
      }

      const desktopValid = desktopStat.exists && desktopStat.isFile && desktopStat.sizeBytes > 0
      const cliValid = cliStat.exists && cliStat.isFile && cliStat.sizeBytes > 0
      const hasSiblingMarker = desktopValid || (uninstallerStat.exists && uninstallerStat.isFile)
      const verifiedDir = isVerifiedWindowsOllamaDir(dirPath, recognizedDirs, hasSiblingMarker)

      if (desktopValid && verifiedDir) {
        return {
          detected: true,
          launchable: true,
          installKind: 'windows_desktop_app',
          discoverySource: source,
          executablePath: desktopStat.canonicalPath ?? desktopPath,
          installDir: path.win32.dirname(desktopStat.canonicalPath ?? desktopPath),
          ...(cliValid ? { cliPath: cliStat.canonicalPath ?? cliPath } : {}),
          detail: 'Detected standard Windows Ollama desktop application installation.'
        }
      }

      if (cliValid && verifiedDir) {
        return {
          detected: true,
          launchable: true,
          installKind: 'standalone_cli',
          discoverySource: source,
          executablePath: cliStat.canonicalPath ?? cliPath,
          installDir: path.win32.dirname(cliStat.canonicalPath ?? cliPath),
          cliPath: cliStat.canonicalPath ?? cliPath,
          detail: 'Detected standalone Ollama CLI installation.'
        }
      }

      if ((desktopStat.exists || cliStat.exists) && allowUnverifiedFlag) {
        return {
          detected: true,
          launchable: false,
          installKind: 'unknown',
          discoverySource: source,
          detail:
            'An Ollama binary was detected in an unverified or inaccessible directory and cannot be launched automatically.'
        }
      }

      return null
    }

    // 1. Standard installation directories (%LOCALAPPDATA%\Programs\Ollama, %ProgramFiles%\Ollama)
    for (const dir of standardCandidateDirs) {
      const found = await inspectDirectory(dir, 'standard_dir', true)
      if (found) {
        return found
      }
    }

    // 2. Gather Windows Uninstall registry entries (both to recognize install dirs and detect broken installs)
    const uninstallEntries = await this.readUninstallEntries()
    const registryDirs: string[] = []
    let hasCorruptOrMissingUninstallEntry = false

    for (const entry of uninstallEntries) {
      const candidateDir =
        entry.installLocation ||
        (entry.displayIcon ? path.win32.dirname(entry.displayIcon) : undefined)
      if (candidateDir && candidateDir.trim().length > 0) {
        recognizedDirs.add(normalizeWinPathForComparison(candidateDir))
        registryDirs.push(candidateDir)
      } else {
        hasCorruptOrMissingUninstallEntry = true
      }
    }

    // 3. Process PATH + fresh Windows Registry PATH
    const pathEntries = new Set<string>()
    const processPath = this.env.PATH ?? this.env.Path ?? ''
    for (const seg of processPath.split(';')) {
      const trimmed = seg.trim().replace(/^"|"$/g, '')
      if (trimmed) pathEntries.add(trimmed)
    }
    const freshPathDirs = await this.readRegistryPathEntries()
    for (const seg of freshPathDirs) {
      pathEntries.add(seg)
    }

    let unverifiedPathHit: OllamaInstallationDto | null = null
    for (const dir of pathEntries) {
      const found = await inspectDirectory(dir, 'path', true)
      if (found) {
        if (found.launchable) {
          return found
        }
        if (!unverifiedPathHit) {
          unverifiedPathHit = found
        }
      }
    }

    // 4. Explicit Windows Uninstall Registry install locations
    for (const dir of registryDirs) {
      const found = await inspectDirectory(dir, 'registry', true)
      if (found) {
        return found
      }
      hasCorruptOrMissingUninstallEntry = true
    }

    if (unverifiedPathHit) {
      return unverifiedPathHit
    }

    if (encounteredErrorCode) {
      throw new Error(
        `Filesystem error while inspecting Ollama installation (${encounteredErrorCode}).`
      )
    }

    if (hasCorruptOrMissingUninstallEntry) {
      return {
        detected: true,
        launchable: false,
        installKind: 'unknown',
        discoverySource: 'registry',
        detail:
          'Windows uninstall metadata mentions Ollama, but its executable files could not be verified.'
      }
    }

    return {
      detected: false,
      launchable: false,
      installKind: 'unknown',
      discoverySource: 'none',
      detail: 'Ollama installation was not detected on this Windows system.'
    }
  }

  private async detectPosixInstallation(): Promise<OllamaInstallationDto> {
    const target = resolvePlatformTarget(
      this.platform as NodeJS.Platform,
      this.architecture as NodeJS.Architecture
    )

    if (this.platform === 'darwin') {
      const homeDir = this.env.HOME?.trim() || os.homedir()
      const bundleCandidates = [
        '/Applications/Ollama.app',
        ...(homeDir ? [path.posix.join(homeDir, 'Applications', 'Ollama.app')] : [])
      ]

      let blockedPermissionDetail: string | undefined

      for (const bundlePath of bundleCandidates) {
        const appBinary = path.posix.join(bundlePath, 'Contents', 'MacOS', 'Ollama')
        const bundledCli = path.posix.join(bundlePath, 'Contents', 'Resources', 'ollama')
        const appStat = await this.statFile(appBinary)
        if (appStat.errorCode && appStat.errorCode !== 'ENOENT') {
          throw new Error(
            `Filesystem error while inspecting macOS Ollama installation (${appStat.errorCode}).`
          )
        }

        if (appStat.exists && appStat.isFile && appStat.sizeBytes > 0) {
          const executableOk =
            appStat.isExecutable !== false && (await this.checkExecutableFn(appBinary))
          const cliStat = await this.statFile(bundledCli)
          const cliPath =
            cliStat.exists && cliStat.isFile && cliStat.sizeBytes > 0
              ? (cliStat.canonicalPath ?? bundledCli)
              : undefined

          if (!executableOk) {
            blockedPermissionDetail =
              'Detected Ollama.app, but its executable lacks execute permissions.'
            continue
          }

          if (target !== 'darwin-arm64') {
            return {
              detected: true,
              launchable: false,
              installKind: 'macos_desktop_app',
              discoverySource: 'standard_dir',
              executablePath: appStat.canonicalPath ?? appBinary,
              appBundlePath: bundlePath,
              installDir: bundlePath,
              ...(cliPath ? { cliPath } : {}),
              detail: `Detected Ollama.app, but macOS '${this.architecture}' is unsupported. Orbit supports Apple Silicon (arm64).`
            }
          }

          return {
            detected: true,
            launchable: true,
            installKind: 'macos_desktop_app',
            discoverySource: 'standard_dir',
            executablePath: appStat.canonicalPath ?? appBinary,
            appBundlePath: bundlePath,
            installDir: bundlePath,
            ...(cliPath ? { cliPath } : {}),
            detail: 'Detected official macOS Ollama.app installation.'
          }
        }
      }

      const cliDirs = new Set<string>([
        '/usr/local/bin',
        '/opt/homebrew/bin',
        ...(homeDir ? [path.posix.join(homeDir, '.ollama', 'bin')] : [])
      ])
      const pathStr = this.env.PATH ?? ''
      for (const dir of pathStr.split(':')) {
        const trimmed = dir.trim()
        if (trimmed) cliDirs.add(trimmed)
      }

      for (const dir of cliDirs) {
        if (isDisallowedPosixCliDir(dir)) continue
        const candidate = path.posix.join(dir, 'ollama')
        const stat = await this.statFile(candidate)
        if (stat.errorCode && stat.errorCode !== 'ENOENT') {
          throw new Error(`Filesystem error while inspecting macOS Ollama CLI (${stat.errorCode}).`)
        }
        if (stat.exists && stat.isFile && stat.sizeBytes > 0) {
          const executableOk =
            stat.isExecutable !== false && (await this.checkExecutableFn(candidate))
          if (!executableOk) {
            blockedPermissionDetail =
              'Detected macOS Ollama CLI binary, but it lacks execute permissions.'
            continue
          }
          const isLaunchable = target === 'darwin-arm64'
          return {
            detected: true,
            launchable: isLaunchable,
            installKind: 'standalone_cli',
            discoverySource: dir === '/usr/local/bin' ? 'standard_dir' : 'path',
            executablePath: stat.canonicalPath ?? candidate,
            installDir: path.posix.dirname(stat.canonicalPath ?? candidate),
            cliPath: stat.canonicalPath ?? candidate,
            detail: isLaunchable
              ? 'Detected macOS Ollama CLI installation.'
              : `Detected macOS Ollama CLI, but '${this.architecture}' architecture is unsupported. Orbit supports Apple Silicon (arm64).`
          }
        }
      }

      if (blockedPermissionDetail) {
        return {
          detected: true,
          launchable: false,
          installKind: 'unknown',
          discoverySource: 'standard_dir',
          detail: blockedPermissionDetail
        }
      }

      return {
        detected: false,
        launchable: false,
        installKind: 'unknown',
        discoverySource: 'none',
        detail:
          target === 'darwin-arm64'
            ? 'Ollama was not detected on this Mac. Download Ollama from https://ollama.com/download/mac.'
            : `Unsupported macOS architecture (${this.architecture}). Orbit supports Apple Silicon (arm64).`
      }
    }

    if (this.platform === 'linux') {
      const homeDir = this.env.HOME?.trim() || os.homedir()
      let systemdInfo: OllamaSystemdServiceInfo
      try {
        systemdInfo = await this.querySystemdServiceFn()
      } catch {
        systemdInfo = { present: false, state: 'unknown', scope: 'unknown' }
      }

      const cliDirs = new Set<string>([
        '/usr/local/bin',
        '/usr/bin',
        ...(homeDir
          ? [path.posix.join(homeDir, '.local', 'bin'), path.posix.join(homeDir, '.ollama', 'bin')]
          : [])
      ])
      const pathStr = this.env.PATH ?? ''
      for (const dir of pathStr.split(':')) {
        const trimmed = dir.trim()
        if (trimmed) cliDirs.add(trimmed)
      }

      let foundCliPath: string | undefined
      let foundCliDir: string | undefined
      let foundCliSource: 'standard_dir' | 'path' = 'standard_dir'
      let permissionBlocked = false

      for (const dir of cliDirs) {
        if (isDisallowedPosixCliDir(dir)) continue
        const candidate = path.posix.join(dir, 'ollama')
        const stat = await this.statFile(candidate)
        if (stat.errorCode && stat.errorCode !== 'ENOENT') {
          throw new Error(`Filesystem error while inspecting Linux Ollama CLI (${stat.errorCode}).`)
        }
        if (stat.exists && stat.isFile && stat.sizeBytes > 0) {
          const executableOk =
            stat.isExecutable !== false && (await this.checkExecutableFn(candidate))
          if (!executableOk) {
            permissionBlocked = true
            continue
          }
          foundCliPath = stat.canonicalPath ?? candidate
          foundCliDir = path.posix.dirname(foundCliPath)
          foundCliSource = dir === '/usr/local/bin' || dir === '/usr/bin' ? 'standard_dir' : 'path'
          break
        }
      }

      const isSystemManaged = systemdInfo.present && systemdInfo.scope === 'system'
      if (isSystemManaged) {
        return {
          detected: true,
          launchable: false,
          installKind: 'linux_systemd_service',
          discoverySource: 'systemd',
          ...(foundCliPath ? { executablePath: foundCliPath, cliPath: foundCliPath } : {}),
          ...(foundCliDir ? { installDir: foundCliDir } : {}),
          systemdService: systemdInfo,
          managedBySystemService: true,
          detail:
            systemdInfo.state === 'active'
              ? 'Detected active systemd-managed Ollama service.'
              : 'Detected systemd-managed Ollama service (stopped). Start it cleanly with: sudo systemctl start ollama'
        }
      }

      if (foundCliPath) {
        const isLaunchable = target === 'linux-x64'
        return {
          detected: true,
          launchable: isLaunchable,
          installKind: 'standalone_cli',
          discoverySource: foundCliSource,
          executablePath: foundCliPath,
          installDir: foundCliDir,
          cliPath: foundCliPath,
          ...(systemdInfo.present ? { systemdService: systemdInfo } : {}),
          managedBySystemService: false,
          detail: isLaunchable
            ? 'Detected Linux Ollama CLI installation ready for user-managed startup.'
            : `Detected Linux Ollama CLI, but '${this.architecture}' architecture is unsupported. Orbit supports Linux x64 (glibc).`
        }
      }

      if (permissionBlocked) {
        return {
          detected: true,
          launchable: false,
          installKind: 'unknown',
          discoverySource: 'standard_dir',
          detail: 'Found an Ollama binary on Linux, but it lacks execute permissions (chmod +x).'
        }
      }

      return {
        detected: false,
        launchable: false,
        installKind: 'unknown',
        discoverySource: 'none',
        ...(systemdInfo.present ? { systemdService: systemdInfo } : {}),
        detail:
          target === 'linux-x64'
            ? 'Ollama was not detected on this Linux system. Install Ollama via https://ollama.com/download/linux.'
            : `Unsupported Linux architecture (${this.architecture}). Orbit supports Linux x64 (glibc).`
      }
    }

    return {
      detected: false,
      launchable: false,
      installKind: 'unknown',
      discoverySource: 'none',
      detail: `Platform '${this.platform}-${this.architecture}' is not supported. Orbit supports Windows x64, macOS Apple Silicon (arm64), and Linux x64.`
    }
  }

  public async launchInstallation(installation: OllamaInstallationDto): Promise<SpawnOutcome> {
    const target = resolvePlatformTarget(
      this.platform as NodeJS.Platform,
      this.architecture as NodeJS.Architecture
    )
    if (target === 'unsupported') {
      return {
        spawned: false,
        errorCode: 'UNSUPPORTED_PLATFORM',
        errorMessage: `Automated Ollama startup is not supported on ${this.platform}-${this.architecture}.`
      }
    }

    if (!installation.detected || !installation.launchable) {
      return {
        spawned: false,
        errorCode: installation.managedBySystemService
          ? 'SYSTEMD_MANAGED_SERVICE'
          : 'UNLAUNCHABLE_INSTALLATION',
        errorMessage: installation.managedBySystemService
          ? 'Ollama is managed by systemd; start it with: sudo systemctl start ollama'
          : 'No verified launchable Ollama executable was found.'
      }
    }

    if (this.platform === 'darwin') {
      if (installation.installKind === 'macos_desktop_app') {
        const bundlePath =
          installation.appBundlePath ?? installation.installDir ?? '/Applications/Ollama.app'
        if (!bundlePath.endsWith('.app') || isDisallowedPosixCliDir(bundlePath)) {
          return {
            spawned: false,
            errorCode: 'INVALID_LAUNCH_TARGET',
            errorMessage: 'Invalid macOS Ollama application bundle path.'
          }
        }
        const appBinary =
          installation.executablePath ?? path.posix.join(bundlePath, 'Contents', 'MacOS', 'Ollama')
        const liveStat = await this.statFile(appBinary)
        if (!liveStat.exists || !liveStat.isFile || liveStat.sizeBytes <= 0) {
          return {
            spawned: false,
            errorCode: liveStat.errorCode ?? 'EXECUTABLE_MISSING',
            errorMessage: 'Ollama.app could not be found in Applications.'
          }
        }
        if (liveStat.isExecutable === false || !(await this.checkExecutableFn(appBinary))) {
          return {
            spawned: false,
            errorCode: 'EACCES',
            errorMessage: 'Ollama.app lacks execute permission.'
          }
        }
        if ((await this.isProcessRunning('Ollama')) || (await this.isProcessRunning('ollama'))) {
          return { spawned: true }
        }
        return this.spawnDetachedFn(MACOS_OPEN_BIN, ['-a', bundlePath])
      }

      if (installation.installKind === 'standalone_cli' && installation.executablePath) {
        if (isDisallowedPosixCliDir(path.posix.dirname(installation.executablePath))) {
          return {
            spawned: false,
            errorCode: 'INVALID_LAUNCH_TARGET',
            errorMessage: 'Ollama CLI binary resides in an untrusted directory.'
          }
        }
        const liveStat = await this.statFile(installation.executablePath)
        if (!liveStat.exists || !liveStat.isFile || liveStat.sizeBytes <= 0) {
          return {
            spawned: false,
            errorCode: liveStat.errorCode ?? 'EXECUTABLE_MISSING',
            errorMessage: 'Ollama CLI binary is missing.'
          }
        }
        if (
          liveStat.isExecutable === false ||
          !(await this.checkExecutableFn(installation.executablePath))
        ) {
          return {
            spawned: false,
            errorCode: 'EACCES',
            errorMessage: 'Ollama CLI binary lacks execute permission.'
          }
        }
        const verifiedPath = liveStat.canonicalPath ?? installation.executablePath
        if (
          path.posix.basename(verifiedPath) !== 'ollama' ||
          FORBIDDEN_EXECUTABLE_NAMES.has(path.posix.basename(verifiedPath).toLowerCase())
        ) {
          return {
            spawned: false,
            errorCode: 'INVALID_LAUNCH_TARGET',
            errorMessage: 'Launch target failed verified macOS Ollama CLI checks.'
          }
        }
        if ((await this.isProcessRunning('ollama')) || (await this.isProcessRunning('Ollama'))) {
          return { spawned: true }
        }
        const outcome = await this.spawnDetachedFn(verifiedPath, ['serve'])
        if (outcome.spawned && typeof outcome.pid === 'number' && outcome.pid > 0) {
          this.ownedServerPids.add(outcome.pid)
        }
        return outcome
      }

      return {
        spawned: false,
        errorCode: 'UNLAUNCHABLE_INSTALLATION',
        errorMessage: 'No verified macOS Ollama launch target was found.'
      }
    }

    if (this.platform === 'linux') {
      if (
        installation.managedBySystemService ||
        installation.installKind === 'linux_systemd_service'
      ) {
        return {
          spawned: false,
          errorCode: 'SYSTEMD_MANAGED_SERVICE',
          errorMessage: 'Ollama is managed by systemd; start it with: sudo systemctl start ollama'
        }
      }

      if (installation.installKind !== 'standalone_cli' || !installation.executablePath) {
        return {
          spawned: false,
          errorCode: 'UNLAUNCHABLE_INSTALLATION',
          errorMessage: 'No verified Linux Ollama executable was found.'
        }
      }

      if (isDisallowedPosixCliDir(path.posix.dirname(installation.executablePath))) {
        return {
          spawned: false,
          errorCode: 'INVALID_LAUNCH_TARGET',
          errorMessage: 'Linux Ollama binary resides in an untrusted directory.'
        }
      }

      const liveStat = await this.statFile(installation.executablePath)
      if (!liveStat.exists || !liveStat.isFile || liveStat.sizeBytes <= 0) {
        return {
          spawned: false,
          errorCode: liveStat.errorCode ?? 'EXECUTABLE_MISSING',
          errorMessage: 'Linux Ollama executable is missing or inaccessible.'
        }
      }
      if (
        liveStat.isExecutable === false ||
        !(await this.checkExecutableFn(installation.executablePath))
      ) {
        return {
          spawned: false,
          errorCode: 'EACCES',
          errorMessage: 'Linux Ollama binary lacks execute permission (chmod +x).'
        }
      }

      const verifiedPath = liveStat.canonicalPath ?? installation.executablePath
      if (
        path.posix.basename(verifiedPath) !== 'ollama' ||
        FORBIDDEN_EXECUTABLE_NAMES.has(path.posix.basename(verifiedPath).toLowerCase())
      ) {
        return {
          spawned: false,
          errorCode: 'INVALID_LAUNCH_TARGET',
          errorMessage: 'Launch target failed verified Linux Ollama CLI checks.'
        }
      }

      if (await this.isProcessRunning('ollama')) {
        return { spawned: true }
      }

      const outcome = await this.spawnDetachedFn(verifiedPath, ['serve'])
      if (outcome.spawned && typeof outcome.pid === 'number' && outcome.pid > 0) {
        this.ownedServerPids.add(outcome.pid)
      }
      return outcome
    }

    if (!installation.executablePath) {
      return {
        spawned: false,
        errorCode: 'UNLAUNCHABLE_INSTALLATION',
        errorMessage: 'No verified launchable Ollama executable was found.'
      }
    }

    if (
      !validateWindowsLaunchTarget(
        installation.executablePath,
        installation.installKind,
        installation.installDir
      )
    ) {
      return {
        spawned: false,
        errorCode: 'INVALID_LAUNCH_TARGET',
        errorMessage: 'Launch target failed verified Ollama executable checks.'
      }
    }

    // Re-verify executable file right before spawning
    const liveStat = await this.statFile(installation.executablePath)
    if (!liveStat.exists || !liveStat.isFile || liveStat.sizeBytes <= 0) {
      return {
        spawned: false,
        errorCode: liveStat.errorCode ?? 'EXECUTABLE_MISSING',
        errorMessage: 'Ollama executable is missing or inaccessible.'
      }
    }

    const verifiedPath = liveStat.canonicalPath ?? installation.executablePath
    if (
      !validateWindowsLaunchTarget(verifiedPath, installation.installKind, installation.installDir)
    ) {
      return {
        spawned: false,
        errorCode: 'INVALID_LAUNCH_TARGET',
        errorMessage: 'Canonical Ollama executable path failed verification.'
      }
    }

    if (installation.installKind === 'windows_desktop_app') {
      const appRunning = await this.isProcessRunning(WINDOWS_DESKTOP_EXE)
      if (appRunning) {
        return { spawned: true }
      }
      return this.spawnDetachedFn(verifiedPath, [])
    }

    // Explicit standalone CLI mode: never spawn duplicate `ollama serve`
    const cliRunning = await this.isProcessRunning(WINDOWS_CLI_EXE)
    if (cliRunning) {
      return { spawned: true }
    }
    return this.spawnDetachedFn(verifiedPath, ['serve'])
  }

  /**
   * Probes OS, CPU, RAM, GPU adapters, and Ollama model-storage availability cleanly in Main.
   * Each subsystem fails independently without blocking or crashing the full probe.
   */
  public async probeHardware(): Promise<RawHardwareProbeSnapshot> {
    const warnings: string[] = []
    const osInfo = this.readOsInfoFn()
    let totalMemoryBytes: number | undefined
    let availableMemoryBytes: number | undefined

    try {
      const mem = await this.readMemoryInfoFn()
      totalMemoryBytes = mem.totalBytes
      availableMemoryBytes = mem.availableBytes
    } catch (err: unknown) {
      warnings.push(
        err instanceof Error
          ? `Memory detection failed: ${err.message}`
          : 'Memory detection failed unexpectedly.'
      )
    }

    const [cpuSettled, gpuSettled, storageSettled] = await Promise.allSettled([
      this.readCpuInfoFn(),
      this.readGpuInfoFn(),
      this.readStorageInfoFn()
    ])

    const cpu: RawCpuProbeResult =
      cpuSettled.status === 'fulfilled'
        ? cpuSettled.value
        : {
            warning:
              cpuSettled.reason instanceof Error
                ? `CPU detection failed: ${cpuSettled.reason.message}`
                : 'CPU detection failed.'
          }

    const gpu: RawGpuProbeResult =
      gpuSettled.status === 'fulfilled'
        ? gpuSettled.value
        : {
            adapters: [],
            failed: true,
            warning:
              gpuSettled.reason instanceof Error
                ? `GPU detection failed: ${gpuSettled.reason.message}`
                : 'GPU detection failed.'
          }

    const storage: RawStorageProbeResult =
      storageSettled.status === 'fulfilled'
        ? storageSettled.value
        : {
            modelStoragePathStatus: 'unknown',
            locationSummary: 'Model storage space unavailable',
            confidence: 'unknown',
            limitationNote:
              storageSettled.reason instanceof Error
                ? `Storage check failed: ${storageSettled.reason.message}`
                : 'Storage check failed.'
          }

    if (cpu.warning) warnings.push(cpu.warning)
    if (gpu.warning) warnings.push(gpu.warning)
    if (storage.limitationNote) warnings.push(storage.limitationNote)

    return {
      platform: osInfo.platform,
      architecture: osInfo.architecture,
      ...(osInfo.version ? { osVersion: osInfo.version } : {}),
      ...(osInfo.release ? { osRelease: osInfo.release } : {}),
      ...(typeof totalMemoryBytes === 'number' ? { totalMemoryBytes } : {}),
      ...(typeof availableMemoryBytes === 'number' ? { availableMemoryBytes } : {}),
      cpu,
      gpu,
      storage,
      probeWarnings: warnings
    }
  }
}
