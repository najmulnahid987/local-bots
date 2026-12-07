import type {
  GpuAccelerationStatus,
  GpuDeviceType,
  GpuVendor,
  HardwareCompatibilitySummaryDto,
  HardwareConfidence,
  HardwareGpuDto,
  HardwareMemoryDto,
  HardwareProfileDto,
  HardwareStorageDto,
  OllamaRunningModelDto
} from '../../../shared/ollama-recommendations'
import { OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from './endpoint-security'
import type { OllamaAdapter } from './ollama-adapter'
import {
  DefaultOllamaPlatformProbe,
  type OllamaPlatformProbe,
  type RawGpuProbeEntry,
  type RawHardwareProbeSnapshot
} from './platform-runtime'

const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const GIB = 1024 * 1024 * 1024
const MINIMUM_NVIDIA_WINDOWS_DRIVER = 551.61

export interface HardwareDetectionServiceOptions {
  readonly platformProbe?: OllamaPlatformProbe
  readonly adapter?: OllamaAdapter
  readonly endpointUrl?: string
  readonly cacheTtlMs?: number
  readonly probeTimeoutMs?: number
  readonly nowFn?: () => number
}

export interface DetectHardwareOptions {
  readonly forceRefresh?: boolean
  readonly runningModels?: readonly OllamaRunningModelDto[]
  readonly skipRuntimeProbe?: boolean
  readonly signal?: AbortSignal
}

function sanitizePositiveBytes(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    return undefined
  }
  return Math.floor(val)
}

function sanitizePositiveInt(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    return undefined
  }
  return Math.floor(val)
}

function formatOsDisplayName(platform: string, version?: string, release?: string): string {
  if (platform === 'win32') {
    if (version && /windows\s+\d+/i.test(version)) {
      return version.trim()
    }
    if (release) {
      const parts = release.split('.').map(Number)
      if (parts[0] === 10 && (parts[2] ?? 0) >= 22000) {
        return 'Windows 11'
      }
      if (parts[0] === 10) {
        return 'Windows 10'
      }
    }
    return 'Windows'
  }
  if (platform === 'darwin') return 'macOS'
  if (platform === 'linux') return 'Linux'
  return platform
}

/**
 * Extracts numeric consumer NVIDIA driver version (e.g. 551.61) either directly
 * from nvidia-smi or decoded from Windows WDDM driver strings (e.g. 31.0.15.5161 -> 551.61).
 */
export function parseNvidiaDriverNumericVersion(
  nvidiaSmiDriver?: string,
  wddmDriver?: string
): number | undefined {
  if (nvidiaSmiDriver) {
    const m = /^(\d{3,4}(?:\.\d+)?)/.exec(nvidiaSmiDriver.trim())
    if (m) {
      const val = Number(m[1])
      if (Number.isFinite(val) && val >= 300) {
        return val
      }
    }
  }

  if (wddmDriver) {
    const parts = wddmDriver.trim().split('.')
    if (parts.length === 4) {
      const tailA = parts[2]
      const tailB = parts[3].padStart(4, '0')
      const combined = `${tailA.slice(-1)}${tailB.slice(0, 2)}.${tailB.slice(2, 4)}`
      const val = Number(combined)
      if (Number.isFinite(val) && val >= 300 && val < 2000) {
        return val
      }
    }
  }

  return undefined
}

function resolveGpuVendor(raw: RawGpuProbeEntry): GpuVendor {
  if (raw.isVirtualOrBasic) return 'virtual'
  if (raw.vendorHint === 'nvidia') return 'nvidia'
  if (raw.vendorHint === 'amd') return 'amd'
  if (raw.vendorHint === 'intel') return 'intel'
  if (raw.vendorHint === 'apple') return 'apple'

  const devId = (raw.matchingDeviceId ?? '').toUpperCase()
  const combined = `${raw.name} ${raw.providerName ?? ''}`.toLowerCase()

  if (
    devId.includes('VEN_10DE') ||
    /\bnvidia\b|\bgeforce\b|\brtx\b|\bgtx\b|\bquadro\b/.test(combined)
  ) {
    return 'nvidia'
  }
  if (
    devId.includes('VEN_1002') ||
    /\bamd\b|\bradeon\b|\badvanced micro devices\b/.test(combined)
  ) {
    return 'amd'
  }
  if (devId.includes('VEN_8086') || /\bintel\b|\barc\b|\buhd\b|\biris\b/.test(combined)) {
    return 'intel'
  }
  if (/\bapple\b/.test(combined)) {
    return 'apple'
  }
  if (/\bmicrosoft basic\b|\bvmware\b|\bvirtualbox\b|\bqxl\b/.test(combined)) {
    return 'virtual'
  }
  return 'unknown'
}

function resolveGpuDeviceType(
  raw: RawGpuProbeEntry,
  vendor: GpuVendor,
  dedicatedBytes: number | undefined
): GpuDeviceType {
  if (raw.isVirtualOrBasic || vendor === 'virtual') return 'virtual'
  const lower = raw.name.toLowerCase()

  if (vendor === 'nvidia') {
    return 'discrete'
  }
  if (vendor === 'intel') {
    if (/\barc\b/.test(lower) && (dedicatedBytes === undefined || dedicatedBytes >= 3 * GIB)) {
      return 'discrete'
    }
    return 'integrated'
  }
  if (vendor === 'amd') {
    if (
      /\bradeon rx\b|\bradeon pro\b|\bfirepro\b|\binstinct\b|\brx \d{3,4}/.test(lower) ||
      (typeof dedicatedBytes === 'number' && dedicatedBytes >= 3 * GIB)
    ) {
      return 'discrete'
    }
    return 'integrated'
  }
  if (vendor === 'apple') {
    return 'integrated'
  }
  return 'unknown'
}

function normalizeGpuAdapter(
  raw: RawGpuProbeEntry,
  hasRuntimeVramEvidence: boolean,
  totalSystemRamBytes: number | undefined
): HardwareGpuDto {
  const vendor = resolveGpuVendor(raw)
  const dedicatedMemoryBytes =
    sanitizePositiveBytes(raw.nvidiaSmiMemoryTotalBytes) ??
    sanitizePositiveBytes(raw.dedicatedMemoryBytes)
  const deviceType = resolveGpuDeviceType(raw, vendor, dedicatedMemoryBytes)

  const sharedMemoryBytes =
    sanitizePositiveBytes(raw.sharedMemoryBytes) ??
    (deviceType === 'integrated' && typeof totalSystemRamBytes === 'number'
      ? Math.floor(totalSystemRamBytes / 2)
      : undefined)

  const driverVersion = raw.nvidiaSmiDriverVersion || raw.driverVersion
  let accelerationStatus: GpuAccelerationStatus = 'detected'
  const notes: string[] = []

  if (deviceType === 'virtual') {
    accelerationStatus = 'unsupported'
    notes.push('Virtual or basic display adapter does not provide hardware GPU acceleration.')
  } else if (hasRuntimeVramEvidence) {
    accelerationStatus = 'verified_by_runtime'
    notes.push('Active Ollama runtime verified GPU VRAM offloading.')
  } else if (vendor === 'nvidia') {
    const numericDriver = parseNvidiaDriverNumericVersion(
      raw.nvidiaSmiDriverVersion,
      raw.driverVersion
    )
    if (numericDriver !== undefined) {
      if (numericDriver >= MINIMUM_NVIDIA_WINDOWS_DRIVER) {
        accelerationStatus = 'supported_by_ollama_docs'
        notes.push(
          `NVIDIA driver (${numericDriver.toFixed(2)}) meets Ollama Windows requirement (>= 551.61); CUDA compute >= 5.0 required.`
        )
      } else {
        accelerationStatus = 'unsupported'
        notes.push(
          `Detected NVIDIA driver (${numericDriver.toFixed(2)}) is below Ollama Windows minimum (551.61). Update driver for CUDA acceleration.`
        )
      }
    } else if (driverVersion) {
      accelerationStatus = 'driver_detected'
      notes.push(
        'NVIDIA adapter detected; driver compatibility could not be verified automatically.'
      )
    }
  } else if (vendor === 'amd') {
    if (driverVersion) {
      accelerationStatus = 'supported_by_ollama_docs'
      notes.push(
        deviceType === 'integrated'
          ? 'AMD integrated Radeon graphics shares system RAM (UMA); Ollama may use Vulkan backend or fall back to CPU depending on model architecture.'
          : 'AMD Radeon adapter detected with active driver; Ollama supports ROCm (supported architectures) and Vulkan fallback on Windows.'
      )
    } else {
      accelerationStatus = 'detected'
    }
  } else if (vendor === 'intel') {
    if (driverVersion) {
      accelerationStatus =
        deviceType === 'discrete' ? 'supported_by_ollama_docs' : 'driver_detected'
      notes.push(
        deviceType === 'discrete'
          ? 'Intel Arc adapter detected; Vulkan backend may provide acceleration on supported models.'
          : 'Intel integrated graphics shares system RAM; larger models run primarily on CPU and system memory.'
      )
    }
  } else if (driverVersion) {
    accelerationStatus = 'driver_detected'
  }

  let confidence: HardwareConfidence = 'medium'
  if (dedicatedMemoryBytes !== undefined && (driverVersion || raw.nvidiaSmiDriverVersion)) {
    confidence = 'high'
  } else if (dedicatedMemoryBytes === undefined && !driverVersion) {
    confidence = 'low'
  }

  if (dedicatedMemoryBytes === undefined && deviceType !== 'virtual') {
    notes.push('Dedicated GPU memory size could not be read automatically.')
  }

  return {
    name: raw.name.trim() || 'Unknown GPU Adapter',
    vendor,
    deviceType,
    ...(dedicatedMemoryBytes !== undefined ? { dedicatedMemoryBytes } : {}),
    ...(sharedMemoryBytes !== undefined ? { sharedMemoryBytes } : {}),
    ...(driverVersion ? { driverVersion } : {}),
    ...(raw.matchingDeviceId ? { matchingDeviceId: raw.matchingDeviceId } : {}),
    accelerationStatus,
    detectionConfidence: confidence,
    ...(notes.length > 0 ? { notes: notes.join(' ') } : {})
  }
}

function buildCompatibilitySummary(
  platform: string,
  architecture: string,
  gpus: readonly HardwareGpuDto[]
): HardwareCompatibilitySummaryDto {
  const is64Bit = architecture === 'x64' || architecture === 'arm64'
  let osCompatible = true
  let osCompatibilityNote: string
  if (platform === 'win32') {
    if (!is64Bit) {
      osCompatible = false
      osCompatibilityNote = 'Ollama Windows desktop runtime requires a 64-bit operating system.'
    } else {
      osCompatibilityNote = '64-bit Windows detected (Ollama documents Windows 10 22H2 or newer).'
    }
  } else if (platform === 'darwin') {
    osCompatibilityNote =
      'macOS detected. Hardware acceleration follows Apple Silicon / Metal support when running Ollama locally.'
  } else if (platform === 'linux') {
    osCompatibilityNote =
      'Linux detected. GPU inspection focuses on local CPU, RAM, and available model storage.'
  } else {
    osCompatible = false
    osCompatibilityNote = `Platform '${platform}' is not an officially supported Orbit desktop target.`
  }

  const rank: Record<GpuAccelerationStatus, number> = {
    verified_by_runtime: 5,
    supported_by_ollama_docs: 4,
    driver_detected: 3,
    detected: 2,
    unsupported: 1,
    unknown: 0
  }

  let highest: GpuAccelerationStatus = gpus.length > 0 ? 'unknown' : 'unknown'
  for (const gpu of gpus) {
    if (rank[gpu.accelerationStatus] > rank[highest]) {
      highest = gpu.accelerationStatus
    }
  }

  let accelerationSummary =
    'GPU acceleration status could not be confirmed; recommendations conservatively plan for system RAM / CPU execution.'
  if (highest === 'verified_by_runtime') {
    accelerationSummary = 'GPU acceleration verified directly by the active Ollama runtime.'
  } else if (
    gpus.some(
      (g) => g.deviceType === 'discrete' && g.accelerationStatus === 'supported_by_ollama_docs'
    )
  ) {
    accelerationSummary =
      'Discrete GPU driver appears compatible per Ollama documentation; actual offloading depends on model fit and runtime configuration.'
  } else if (gpus.some((g) => g.deviceType === 'integrated')) {
    accelerationSummary =
      'Integrated graphics detected sharing system RAM. Models will rely primarily on system RAM and CPU (with optional Vulkan/iGPU assistance where supported).'
  } else if (highest === 'unsupported') {
    accelerationSummary =
      'Detected graphics hardware or driver does not currently support Ollama GPU acceleration; CPU execution applies.'
  }

  return {
    osCompatible,
    osCompatibilityNote,
    accelerationSummary,
    highestAccelerationStatus: highest
  }
}

/**
 * Main-process hardware inspection service.
 * Executes bounded probes in Node/Electron Main, sanitizes private details,
 * caches profiles within a short TTL, and never relies solely on one vendor tool.
 */
export class HardwareDetectionService {
  private readonly platformProbe: OllamaPlatformProbe
  private readonly adapter?: OllamaAdapter
  private endpointUrl: string
  private readonly cacheTtlMs: number
  private readonly probeTimeoutMs: number
  private readonly nowFn: () => number

  private cachedProfile: HardwareProfileDto | null = null
  private inflightPromise: Promise<HardwareProfileDto> | null = null

  constructor(options: HardwareDetectionServiceOptions = {}) {
    this.platformProbe = options.platformProbe ?? new DefaultOllamaPlatformProbe()
    this.adapter = options.adapter
    this.endpointUrl = validateOllamaBaseUrl(options.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    this.nowFn = options.nowFn ?? Date.now
  }

  public getEndpointUrl(): string {
    return this.endpointUrl
  }

  public setEndpointUrl(rawEndpointUrl?: string): string {
    const validated = validateOllamaBaseUrl(rawEndpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    if (validated !== this.endpointUrl) {
      this.endpointUrl = validated
      this.cachedProfile = null
    }
    return this.endpointUrl
  }

  public getCachedProfile(): HardwareProfileDto | null {
    if (!this.cachedProfile) return null
    if (this.nowFn() - this.cachedProfile.detectedAt > this.cacheTtlMs) {
      return null
    }
    return this.cachedProfile
  }

  public async detectHardware(options: DetectHardwareOptions = {}): Promise<HardwareProfileDto> {
    if (!options.forceRefresh) {
      const freshCached = this.getCachedProfile()
      if (freshCached && !options.runningModels) {
        return freshCached
      }
    }

    if (this.inflightPromise && !options.forceRefresh) {
      return this.inflightPromise
    }

    const run = this.executeDetection(options).finally(() => {
      this.inflightPromise = null
    })
    this.inflightPromise = run
    return run
  }

  private async executeDetection(options: DetectHardwareOptions): Promise<HardwareProfileDto> {
    const warnings: string[] = []
    let snapshot: RawHardwareProbeSnapshot

    const fallbackSnapshot: RawHardwareProbeSnapshot = {
      platform: this.platformProbe.platform,
      architecture: process.arch,
      cpu: {},
      gpu: {
        adapters: [],
        failed: true,
        warning: 'Hardware probe timed out before completing all system checks.'
      },
      storage: {
        modelStoragePathStatus: 'unknown',
        locationSummary: 'Model storage space unavailable',
        confidence: 'unknown',
        limitationNote: 'Hardware probe timed out before storage space could be checked.'
      },
      probeWarnings: ['Hardware detection timed out; showing conservative partial profile.']
    }

    try {
      if (typeof this.platformProbe.probeHardware === 'function') {
        snapshot = await this.runWithTimeout(this.platformProbe.probeHardware(), fallbackSnapshot)
      } else {
        snapshot = {
          ...fallbackSnapshot,
          gpu: { adapters: [] },
          probeWarnings: ['Platform probe does not expose hardware inspection.']
        }
      }
    } catch (err: unknown) {
      snapshot = {
        ...fallbackSnapshot,
        probeWarnings: [
          err instanceof Error
            ? `Hardware detection failed: ${err.message}`
            : 'Hardware detection failed unexpectedly.'
        ]
      }
    }

    for (const w of snapshot.probeWarnings) {
      if (w && !warnings.includes(w)) {
        warnings.push(w)
      }
    }

    const totalBytes = sanitizePositiveBytes(snapshot.totalMemoryBytes)
    let availableBytes = sanitizePositiveBytes(snapshot.availableMemoryBytes)
    if (totalBytes === undefined) {
      warnings.push('Total system RAM could not be determined.')
    }
    if (availableBytes === undefined) {
      warnings.push(
        'Currently available system RAM is unavailable; estimates cannot verify background app usage.'
      )
    } else if (totalBytes !== undefined && availableBytes > totalBytes) {
      availableBytes = totalBytes
      warnings.push(
        'Operating system reported available memory higher than total memory; clamped safely.'
      )
    }

    const memoryConfidence: HardwareConfidence =
      totalBytes !== undefined && availableBytes !== undefined
        ? 'high'
        : totalBytes !== undefined
          ? 'medium'
          : 'unknown'

    const memory: HardwareMemoryDto = {
      ...(totalBytes !== undefined ? { totalBytes } : {}),
      ...(availableBytes !== undefined ? { availableBytes } : {}),
      confidence: memoryConfidence,
      ...(totalBytes !== undefined && availableBytes === undefined
        ? { note: 'Total RAM is known, but free RAM is currently unavailable.' }
        : {})
    }

    const logicalCores = sanitizePositiveInt(snapshot.cpu.logicalCores)
    const physicalCores = sanitizePositiveInt(snapshot.cpu.physicalCores)
    if (!snapshot.cpu.model && logicalCores === undefined) {
      warnings.push('CPU model and core count could not be read reliably.')
    }

    // Optional live /api/ps verification for actual GPU VRAM acceleration evidence
    let runningModels = options.runningModels
    if (!runningModels && !options.skipRuntimeProbe && this.adapter) {
      try {
        runningModels = await this.adapter.listRunningModels(this.endpointUrl, options.signal)
      } catch {
        // Offline/stopped Ollama is completely normal during pre-connection hardware detection
      }
    }
    const hasRuntimeVramEvidence = Boolean(
      runningModels?.some((m) => typeof m.sizeVramBytes === 'number' && m.sizeVramBytes > 0)
    )

    const gpus: HardwareGpuDto[] = snapshot.gpu.adapters.map((rawGpu) =>
      normalizeGpuAdapter(rawGpu, hasRuntimeVramEvidence, totalBytes)
    )

    if (gpus.length === 0 && snapshot.gpu.failed) {
      warnings.push(
        'GPU inspection failed; Orbit cannot confirm whether a dedicated GPU is present and will recommend conservative models.'
      )
    } else if (gpus.length > 1) {
      warnings.push(
        'Multiple graphics adapters were detected. Dedicated memory is listed separately for each adapter and is not combined.'
      )
    }

    const storageFreeBytes = sanitizePositiveBytes(snapshot.storage.freeBytes)
    const storageTotalBytes = sanitizePositiveBytes(snapshot.storage.totalBytes)
    const storage: HardwareStorageDto = {
      modelStoragePathStatus: snapshot.storage.modelStoragePathStatus,
      locationSummary: snapshot.storage.locationSummary,
      ...(snapshot.storage.volumeLabel ? { volumeLabel: snapshot.storage.volumeLabel } : {}),
      ...(storageFreeBytes !== undefined ? { freeBytes: storageFreeBytes } : {}),
      ...(storageTotalBytes !== undefined ? { totalBytes: storageTotalBytes } : {}),
      detectionConfidence: storageFreeBytes !== undefined ? snapshot.storage.confidence : 'unknown',
      ...(snapshot.storage.limitationNote
        ? { limitationNote: snapshot.storage.limitationNote }
        : {})
    }

    const profile: HardwareProfileDto = {
      platform: snapshot.platform,
      architecture: snapshot.architecture,
      is64Bit: snapshot.architecture === 'x64' || snapshot.architecture === 'arm64',
      osName: formatOsDisplayName(snapshot.platform, snapshot.osVersion, snapshot.osRelease),
      ...(snapshot.osVersion || snapshot.osRelease
        ? { osVersion: snapshot.osVersion ?? snapshot.osRelease }
        : {}),
      cpu: {
        ...(snapshot.cpu.model ? { model: snapshot.cpu.model } : {}),
        ...(snapshot.cpu.manufacturer ? { manufacturer: snapshot.cpu.manufacturer } : {}),
        ...(physicalCores !== undefined ? { physicalCores } : {}),
        ...(logicalCores !== undefined ? { logicalCores } : {}),
        architecture: snapshot.architecture
      },
      memory,
      gpus,
      storage,
      compatibility: buildCompatibilitySummary(snapshot.platform, snapshot.architecture, gpus),
      detectionWarnings: warnings,
      detectedAt: this.nowFn()
    }

    this.cachedProfile = profile
    return profile
  }

  private async runWithTimeout<T>(promise: Promise<T>, fallbackValue: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallbackValue), this.probeTimeoutMs)
        })
      ])
    } finally {
      if (timer) {
        clearTimeout(timer)
      }
    }
  }
}
