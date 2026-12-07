import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import type { OllamaInstallKind, OllamaInstallationDto } from '../../../shared/ollama-runtime'
import type { ModelStoragePathStatus } from '../../../shared/ollama-recommendations'

export interface FileStatResult {
  readonly exists: boolean
  readonly isFile: boolean
  readonly sizeBytes: number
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
  detectInstallation(): Promise<OllamaInstallationDto>
  isProcessRunning(processName: string): Promise<boolean>
  launchInstallation(installation: OllamaInstallationDto): Promise<SpawnOutcome>
  probeHardware?(): Promise<RawHardwareProbeSnapshot>
}

export interface WindowsPlatformProbeDeps {
  readonly platform?: string
  readonly architecture?: string
  readonly env?: Record<string, string | undefined>
  readonly statFile?: (targetPath: string) => Promise<FileStatResult>
  readonly readRegistryPathEntries?: () => Promise<readonly string[]>
  readonly readUninstallEntries?: () => Promise<readonly UninstallRegistryEntry[]>
  readonly checkProcessRunning?: (processName: string) => Promise<boolean>
  readonly spawnDetached?: (
    executablePath: string,
    args: readonly string[]
  ) => Promise<SpawnOutcome>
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

const WINDOWS_DESKTOP_EXE = 'ollama app.exe'
const WINDOWS_CLI_EXE = 'ollama.exe'
const FORBIDDEN_EXECUTABLE_NAMES = new Set([
  'ollamasetup.exe',
  'unins000.exe',
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'sh',
  'bash'
])

function defaultStatFile(targetPath: string): Promise<FileStatResult> {
  return (async () => {
    try {
      const stat = await fs.promises.stat(targetPath)
      const canonicalPath = await fs.promises.realpath(targetPath)
      return {
        exists: true,
        isFile: stat.isFile(),
        sizeBytes: stat.size,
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

async function defaultReadCpuInfo(platform: string): Promise<RawCpuProbeResult> {
  try {
    const cpus = os.cpus()
    let model = cpus[0]?.model?.trim() || undefined
    let manufacturer: string | undefined
    const logicalCores = Array.isArray(cpus) && cpus.length > 0 ? cpus.length : undefined

    if (platform === 'win32') {
      try {
        const out = await runExecFile(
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

/**
 * Windows-focused platform probe for Ollama installation discovery and safe process launch.
 * Never scans user model directories (~/.ollama or OLLAMA_MODELS).
 * Never uses shell execution or executes downloaded installers.
 */
export class DefaultOllamaPlatformProbe implements OllamaPlatformProbe {
  public readonly platform: string
  private readonly env: Record<string, string | undefined>
  private readonly statFile: (targetPath: string) => Promise<FileStatResult>
  private readonly readRegistryPathEntries: () => Promise<readonly string[]>
  private readonly readUninstallEntries: () => Promise<readonly UninstallRegistryEntry[]>
  private readonly checkProcessRunningFn: (processName: string) => Promise<boolean>
  private readonly spawnDetachedFn: (
    executablePath: string,
    args: readonly string[]
  ) => Promise<SpawnOutcome>
  private readonly architecture: string
  private readonly readOsInfoFn: () => {
    platform: string
    architecture: string
    release?: string
    version?: string
  }
  private readonly readMemoryInfoFn: () => {
    totalBytes?: number
    availableBytes?: number
  }
  private readonly readCpuInfoFn: () => Promise<RawCpuProbeResult>
  private readonly readGpuInfoFn: () => Promise<RawGpuProbeResult>
  private readonly readStorageInfoFn: () => Promise<RawStorageProbeResult>

  constructor(deps: WindowsPlatformProbeDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.architecture = deps.architecture ?? process.arch
    this.env = deps.env ?? process.env
    this.statFile = deps.statFile ?? defaultStatFile
    this.readRegistryPathEntries =
      deps.readRegistryPathEntries ?? (() => defaultReadRegistryPathEntries(this.env))
    this.readUninstallEntries = deps.readUninstallEntries ?? defaultReadUninstallEntries
    this.checkProcessRunningFn = deps.checkProcessRunning ?? defaultCheckWindowsProcessRunning
    this.spawnDetachedFn = deps.spawnDetached ?? defaultSpawnDetached
    this.readOsInfoFn =
      deps.readOsInfo ??
      (() => ({
        platform: this.platform,
        architecture: this.architecture,
        release: os.release(),
        version: typeof os.version === 'function' ? os.version() : undefined
      }))
    this.readMemoryInfoFn =
      deps.readMemoryInfo ??
      (() => ({
        totalBytes: os.totalmem(),
        availableBytes: os.freemem()
      }))
    this.readCpuInfoFn = deps.readCpuInfo ?? (() => defaultReadCpuInfo(this.platform))
    this.readGpuInfoFn =
      deps.readGpuInfo ??
      (() =>
        this.platform === 'win32'
          ? defaultReadWindowsGpus(this.env, this.statFile)
          : Promise.resolve({
              adapters: [],
              warning: `Detailed GPU adapter inspection is currently prioritized for Windows; running on ${this.platform}.`
            }))
    this.readStorageInfoFn =
      deps.readStorageInfo ?? (() => defaultReadStorageInfo(this.platform, this.env))
  }

  public async isProcessRunning(processName: string): Promise<boolean> {
    if (this.platform !== 'win32') {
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
    if (this.platform === 'darwin') {
      const appBinary = '/Applications/Ollama.app/Contents/MacOS/Ollama'
      const stat = await this.statFile(appBinary)
      if (stat.exists && stat.isFile && stat.sizeBytes > 0) {
        return {
          detected: true,
          launchable: false,
          installKind: 'unknown',
          discoverySource: 'standard_dir',
          executablePath: stat.canonicalPath ?? appBinary,
          installDir: '/Applications/Ollama.app',
          detail:
            'Detected Ollama on macOS. Automated runtime startup is currently supported on Windows; please start Ollama.app directly.'
        }
      }
    }

    const pathStr = this.env.PATH ?? ''
    for (const dir of pathStr.split(':')) {
      const trimmed = dir.trim()
      if (!trimmed) continue
      const candidate = path.posix.join(trimmed, 'ollama')
      const stat = await this.statFile(candidate)
      if (stat.exists && stat.isFile && stat.sizeBytes > 0) {
        return {
          detected: true,
          launchable: false,
          installKind: 'standalone_cli',
          discoverySource: 'path',
          cliPath: stat.canonicalPath ?? candidate,
          detail: `Detected Ollama CLI on ${this.platform}. Automated desktop startup is currently supported on Windows; please ensure the Ollama server is running.`
        }
      }
    }

    return {
      detected: false,
      launchable: false,
      installKind: 'unknown',
      discoverySource: 'none',
      detail: `Ollama was not detected. Automated Windows installer guidance is available for Windows; on ${this.platform}, install Ollama from ollama.com and run it locally.`
    }
  }

  public async launchInstallation(installation: OllamaInstallationDto): Promise<SpawnOutcome> {
    if (this.platform !== 'win32') {
      return {
        spawned: false,
        errorCode: 'UNSUPPORTED_PLATFORM',
        errorMessage: `Automated Ollama startup is not supported on ${this.platform}.`
      }
    }

    if (!installation.detected || !installation.launchable || !installation.executablePath) {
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
      const mem = this.readMemoryInfoFn()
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
