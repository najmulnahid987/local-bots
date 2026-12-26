import { describe, it, expect, vi } from 'vitest'
import { HardwareDetectionService } from './hardware-detection-service'
import type { OllamaPlatformProbe, RawHardwareProbeSnapshot } from './platform-runtime'
import type { OllamaAdapter } from './ollama-adapter'
import type { OllamaInstallationDto, OllamaServerHealthDto } from '../../../shared/ollama-runtime'

const GIB = 1024 * 1024 * 1024

function makeProbe(
  overrides: Partial<RawHardwareProbeSnapshot> = {},
  options: { delayMs?: number; throwError?: Error } = {}
): OllamaPlatformProbe {
  const baseSnapshot: RawHardwareProbeSnapshot = {
    platform: 'win32',
    architecture: 'x64',
    osVersion: 'Windows 11 Home',
    osRelease: '10.0.22631',
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 8 * GIB,
    cpu: {
      model: 'AMD Ryzen 5 5625U with Radeon Graphics',
      manufacturer: 'AMD',
      logicalCores: 12
    },
    gpu: {
      adapters: [
        {
          name: 'AMD Radeon (TM) Graphics',
          providerName: 'Advanced Micro Devices, Inc.',
          driverVersion: '31.0.21924.12002',
          matchingDeviceId: 'PCI\\VEN_1002&DEV_15E7',
          dedicatedMemoryBytes: 0.5 * GIB
        }
      ]
    },
    storage: {
      modelStoragePathStatus: 'default_location',
      locationSummary: 'Default Ollama model storage (Drive C:)',
      volumeLabel: 'Drive C:',
      freeBytes: 80 * GIB,
      totalBytes: 476 * GIB,
      confidence: 'high'
    },
    probeWarnings: [],
    ...overrides
  }

  return {
    platform: baseSnapshot.platform,
    detectInstallation: async (): Promise<OllamaInstallationDto> => ({
      detected: false,
      launchable: false,
      installKind: 'unknown',
      discoverySource: 'none',
      detail: 'Stub'
    }),
    isProcessRunning: async () => false,
    launchInstallation: async () => ({ spawned: false }),
    probeHardware: async () => {
      if (options.throwError) {
        throw options.throwError
      }
      if (options.delayMs) {
        await new Promise((r) => setTimeout(r, options.delayMs))
      }
      return baseSnapshot
    }
  }
}

describe('HardwareDetectionService (Phase 14 Step 14.3)', () => {
  it('1. detects Windows x64 system profile accurately without leaking usernames', async () => {
    const service = new HardwareDetectionService({ platformProbe: makeProbe() })
    const profile = await service.detectHardware()

    expect(profile.platform).toBe('win32')
    expect(profile.architecture).toBe('x64')
    expect(profile.is64Bit).toBe(true)
    expect(profile.compatibility.osCompatible).toBe(true)
    expect(JSON.stringify(profile)).not.toMatch(/C:\\Users\\/i)
  })

  it('2. reports limited RAM accurately', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({ totalMemoryBytes: 4 * GIB, availableMemoryBytes: 1.5 * GIB })
    })
    const profile = await service.detectHardware()

    expect(profile.memory.totalBytes).toBe(4 * GIB)
    expect(profile.memory.availableBytes).toBe(1.5 * GIB)
    expect(profile.memory.confidence).toBe('high')
  })

  it('3. reports moderate RAM (16 GB) accurately', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({ totalMemoryBytes: 16 * GIB, availableMemoryBytes: 9 * GIB })
    })
    const profile = await service.detectHardware()

    expect(profile.memory.totalBytes).toBe(16 * GIB)
    expect(profile.memory.availableBytes).toBe(9 * GIB)
  })

  it('4. reports high RAM (64 GB) accurately', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({ totalMemoryBytes: 64 * GIB, availableMemoryBytes: 48 * GIB })
    })
    const profile = await service.detectHardware()

    expect(profile.memory.totalBytes).toBe(64 * GIB)
    expect(profile.memory.availableBytes).toBe(48 * GIB)
  })

  it('5. detects single NVIDIA GPU, checks Windows 551.61 driver minimum, and upgrades when verified by /api/ps', async () => {
    const mockAdapter = {
      listRunningModels: vi.fn().mockResolvedValue([
        {
          name: 'qwen3.5:9b',
          model: 'qwen3.5:9b',
          sizeBytes: 6.6 * GIB,
          sizeVramBytes: 6.2 * GIB
        }
      ]),
      checkServerHealth: vi.fn<() => Promise<OllamaServerHealthDto>>()
    } as unknown as OllamaAdapter

    const nvidiaProbe = makeProbe({
      gpu: {
        adapters: [
          {
            name: 'NVIDIA GeForce RTX 4070',
            providerName: 'NVIDIA',
            driverVersion: '31.0.15.5161',
            nvidiaSmiDriverVersion: '551.61',
            matchingDeviceId: 'PCI\\VEN_10DE&DEV_2786',
            nvidiaSmiMemoryTotalBytes: 12 * GIB
          }
        ]
      }
    })

    const docsOnlyService = new HardwareDetectionService({ platformProbe: nvidiaProbe })
    const docsProfile = await docsOnlyService.detectHardware()
    expect(docsProfile.gpus[0].vendor).toBe('nvidia')
    expect(docsProfile.gpus[0].deviceType).toBe('discrete')
    expect(docsProfile.gpus[0].dedicatedMemoryBytes).toBe(12 * GIB)
    expect(docsProfile.gpus[0].accelerationStatus).toBe('supported_by_ollama_docs')

    const runtimeVerifiedService = new HardwareDetectionService({
      platformProbe: nvidiaProbe,
      adapter: mockAdapter
    })
    const verifiedProfile = await runtimeVerifiedService.detectHardware({ forceRefresh: true })
    expect(verifiedProfile.gpus[0].accelerationStatus).toBe('verified_by_runtime')

    const outdatedService = new HardwareDetectionService({
      platformProbe: makeProbe({
        gpu: {
          adapters: [
            {
              name: 'NVIDIA GeForce RTX 3060',
              driverVersion: '31.0.15.3623',
              nvidiaSmiDriverVersion: '536.23',
              matchingDeviceId: 'PCI\\VEN_10DE&DEV_2504',
              nvidiaSmiMemoryTotalBytes: 12 * GIB
            }
          ]
        }
      })
    })
    const outdatedProfile = await outdatedService.detectHardware()
    expect(outdatedProfile.gpus[0].accelerationStatus).toBe('unsupported')
  })

  it('6. differentiates discrete AMD Radeon GPU vs 7. integrated AMD APU', async () => {
    const discreteService = new HardwareDetectionService({
      platformProbe: makeProbe({
        gpu: {
          adapters: [
            {
              name: 'AMD Radeon RX 7800 XT',
              providerName: 'Advanced Micro Devices, Inc.',
              driverVersion: '31.0.24002.92',
              matchingDeviceId: 'PCI\\VEN_1002&DEV_747E',
              dedicatedMemoryBytes: 16 * GIB
            }
          ]
        }
      })
    })
    const discreteProfile = await discreteService.detectHardware()
    expect(discreteProfile.gpus[0].vendor).toBe('amd')
    expect(discreteProfile.gpus[0].deviceType).toBe('discrete')
    expect(discreteProfile.gpus[0].dedicatedMemoryBytes).toBe(16 * GIB)

    const integratedService = new HardwareDetectionService({ platformProbe: makeProbe() })
    const integratedProfile = await integratedService.detectHardware()
    expect(integratedProfile.gpus[0].vendor).toBe('amd')
    expect(integratedProfile.gpus[0].deviceType).toBe('integrated')
    expect(integratedProfile.gpus[0].sharedMemoryBytes).toBe(8 * GIB)
  })

  it('8. detects Intel integrated UHD/Iris and Intel Arc discrete GPUs cleanly', async () => {
    const intelService = new HardwareDetectionService({
      platformProbe: makeProbe({
        gpu: {
          adapters: [
            {
              name: 'Intel(R) UHD Graphics 770',
              providerName: 'Intel Corporation',
              driverVersion: '31.0.101.5186',
              matchingDeviceId: 'PCI\\VEN_8086&DEV_4680',
              dedicatedMemoryBytes: 128 * 1024 * 1024
            },
            {
              name: 'Intel(R) Arc(TM) A770 Graphics',
              providerName: 'Intel Corporation',
              driverVersion: '31.0.101.5333',
              matchingDeviceId: 'PCI\\VEN_8086&DEV_56A0',
              dedicatedMemoryBytes: 16 * GIB
            }
          ]
        }
      })
    })
    const profile = await intelService.detectHardware()
    expect(profile.gpus[0].vendor).toBe('intel')
    expect(profile.gpus[0].deviceType).toBe('integrated')
    expect(profile.gpus[1].vendor).toBe('intel')
    expect(profile.gpus[1].deviceType).toBe('discrete')
  })

  it('9. lists multiple GPUs separately without combining VRAM', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({
        gpu: {
          adapters: [
            {
              name: 'AMD Radeon (TM) Graphics',
              matchingDeviceId: 'PCI\\VEN_1002&DEV_1638',
              driverVersion: '31.0.21924.1',
              dedicatedMemoryBytes: 0.5 * GIB
            },
            {
              name: 'NVIDIA GeForce RTX 4060',
              matchingDeviceId: 'PCI\\VEN_10DE&DEV_2882',
              nvidiaSmiDriverVersion: '552.22',
              nvidiaSmiMemoryTotalBytes: 8 * GIB
            }
          ]
        }
      })
    })

    const profile = await service.detectHardware()
    expect(profile.gpus).toHaveLength(2)
    expect(profile.gpus[0].dedicatedMemoryBytes).toBe(0.5 * GIB)
    expect(profile.gpus[1].dedicatedMemoryBytes).toBe(8 * GIB)
    expect(profile.detectionWarnings.some((w) => w.includes('not combined'))).toBe(true)
  })

  it('10. handles GPU with unknown VRAM safely with lowered confidence', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({
        gpu: {
          adapters: [
            {
              name: 'NVIDIA GeForce GPU',
              matchingDeviceId: 'PCI\\VEN_10DE&DEV_0001'
            }
          ]
        }
      })
    })

    const profile = await service.detectHardware()
    expect(profile.gpus[0].dedicatedMemoryBytes).toBeUndefined()
    expect(profile.gpus[0].detectionConfidence).toBe('low')
    expect(profile.gpus[0].notes).toContain('could not be read automatically')
  })

  it('11. handles GPU detection failure and 12. CPU detection failure without crashing', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({
        cpu: { warning: 'CPU detection failed: registry denied' },
        gpu: { adapters: [], failed: true, warning: 'GPU detection failed: timeout' }
      })
    })

    const profile = await service.detectHardware()
    expect(profile.gpus).toEqual([])
    expect(profile.cpu.model).toBeUndefined()
    expect(profile.detectionWarnings.some((w) => w.includes('GPU inspection failed'))).toBe(true)
    expect(profile.detectionWarnings.some((w) => w.includes('CPU model and core count'))).toBe(true)
  })

  it('13. keeps available memory separate and handles missing availableBytes gracefully', async () => {
    const service = new HardwareDetectionService({
      platformProbe: makeProbe({
        totalMemoryBytes: 16 * GIB,
        availableMemoryBytes: undefined
      })
    })

    const profile = await service.detectHardware()
    expect(profile.memory.totalBytes).toBe(16 * GIB)
    expect(profile.memory.availableBytes).toBeUndefined()
    expect(profile.memory.confidence).toBe('medium')
    expect(profile.detectionWarnings.some((w) => w.includes('available system RAM'))).toBe(true)
  })

  it('14. reports custom OLLAMA_MODELS disk space and 15. unknown storage accurately', async () => {
    const knownService = new HardwareDetectionService({
      platformProbe: makeProbe({
        storage: {
          modelStoragePathStatus: 'configured_env',
          locationSummary: 'Custom OLLAMA_MODELS volume (Drive D:)',
          volumeLabel: 'Drive D:',
          freeBytes: 150 * GIB,
          totalBytes: 1000 * GIB,
          confidence: 'high'
        }
      })
    })
    const known = await knownService.detectHardware()
    expect(known.storage.modelStoragePathStatus).toBe('configured_env')
    expect(known.storage.freeBytes).toBe(150 * GIB)

    const unknownService = new HardwareDetectionService({
      platformProbe: makeProbe({
        storage: {
          modelStoragePathStatus: 'unknown',
          locationSummary: 'Model storage location unknown',
          confidence: 'unknown',
          limitationNote: 'Could not determine OLLAMA_MODELS directory.'
        }
      })
    })
    const unknown = await unknownService.detectHardware()
    expect(unknown.storage.modelStoragePathStatus).toBe('unknown')
    expect(unknown.storage.freeBytes).toBeUndefined()
    expect(unknown.storage.detectionConfidence).toBe('unknown')
  })

  it('16. handles unsupported OS / 32-bit x86 and 17. malformed metrics cleanly', async () => {
    const win32BitService = new HardwareDetectionService({
      platformProbe: makeProbe({
        platform: 'win32',
        architecture: 'ia32',
        totalMemoryBytes: 8 * GIB,
        availableMemoryBytes: 16 * GIB, // malformed > total
        cpu: { logicalCores: -4 }
      })
    })

    const profile = await win32BitService.detectHardware()
    expect(profile.is64Bit).toBe(false)
    expect(profile.compatibility.osCompatible).toBe(false)
    expect(profile.memory.availableBytes).toBe(8 * GIB)
    expect(profile.cpu.logicalCores).toBeUndefined()

    const posixService = new HardwareDetectionService({
      platformProbe: makeProbe({
        platform: 'linux',
        architecture: 'x64'
      })
    })
    const posixProfile = await posixService.detectHardware()
    expect(posixProfile.osName).toBe('Linux')
    expect(posixProfile.compatibility.osCompatible).toBe(true)
  })

  it('18. handles probe timeout and 19. permission errors safely without hanging or crashing', async () => {
    const slowService = new HardwareDetectionService({
      platformProbe: makeProbe({}, { delayMs: 200 }),
      probeTimeoutMs: 20
    })
    const timedOut = await slowService.detectHardware()
    expect(timedOut.detectionWarnings.some((w) => w.toLowerCase().includes('timed out'))).toBe(true)
    expect(timedOut.storage.modelStoragePathStatus).toBe('unknown')

    const permService = new HardwareDetectionService({
      platformProbe: makeProbe({}, { throwError: new Error('EACCES: permission denied') })
    })
    const permProfile = await permService.detectHardware()
    expect(permProfile.detectionWarnings.some((w) => w.includes('EACCES'))).toBe(true)
  })

  it('20. caches hardware profile within TTL and supports forceRefresh', async () => {
    let probeCalls = 0
    let fakeNow = 1_000_000

    const countingProbe = makeProbe()
    const origProbe = countingProbe.probeHardware!
    countingProbe.probeHardware = async () => {
      probeCalls++
      return origProbe()
    }

    const service = new HardwareDetectionService({
      platformProbe: countingProbe,
      cacheTtlMs: 30_000,
      nowFn: () => fakeNow
    })

    await service.detectHardware()
    await service.detectHardware()
    expect(probeCalls).toBe(1)

    await service.detectHardware({ forceRefresh: true })
    expect(probeCalls).toBe(2)

    fakeNow += 40_000
    await service.detectHardware()
    expect(probeCalls).toBe(3)
  })

  it('21. handles Apple Silicon unified memory (without overclaiming Metal or discrete VRAM) and Linux GPU/CPU-only parity (Step 18.5)', async () => {
    const macProbe = makeProbe({
      platform: 'darwin',
      architecture: 'arm64',
      osVersion: undefined,
      osRelease: '24.1.0',
      totalMemoryBytes: 24 * GIB,
      availableMemoryBytes: 16 * GIB,
      cpu: { model: 'Apple M4 Pro', manufacturer: 'Apple', logicalCores: 12 },
      gpu: {
        adapters: [
          {
            name: 'Apple M4 Pro GPU',
            vendorHint: 'apple',
            providerName: 'Apple',
            unifiedMemory: true
          }
        ]
      }
    })

    // Without active runtime /api/ps evidence, Apple Silicon GPU status remains 'unknown' and has no fake discrete VRAM
    const noRuntimeSvc = new HardwareDetectionService({ platformProbe: macProbe })
    const macProfile = await noRuntimeSvc.detectHardware()
    expect(macProfile.osName).toBe('macOS')
    expect(macProfile.compatibility.osCompatible).toBe(true)
    expect(macProfile.memory.isUnifiedMemory).toBe(true)
    expect(macProfile.gpus[0].vendor).toBe('apple')
    expect(macProfile.gpus[0].unifiedMemory).toBe(true)
    expect(macProfile.gpus[0].dedicatedMemoryBytes).toBeUndefined()
    expect(macProfile.gpus[0].accelerationStatus).toBe('unknown')

    // With /api/ps runtime evidence, Apple Silicon status upgrades to verified_by_runtime
    const macAdapter = {
      listRunningModels: vi.fn().mockResolvedValue([
        {
          name: 'qwen3.5:4b',
          model: 'qwen3.5:4b',
          sizeBytes: 3.1 * GIB,
          sizeVramBytes: 2.8 * GIB
        }
      ])
    } as unknown as OllamaAdapter
    const verifiedMacProfile = await new HardwareDetectionService({
      platformProbe: macProbe,
      adapter: macAdapter
    }).detectHardware()
    expect(verifiedMacProfile.gpus[0].accelerationStatus).toBe('verified_by_runtime')

    // Linux CPU-only missing GPU tools still preserves CPU + RAM and unsupported architectures flag osCompatible=false
    const linuxCpuProfile = await new HardwareDetectionService({
      platformProbe: makeProbe({
        platform: 'linux',
        architecture: 'x64',
        gpu: { adapters: [], warning: 'No Linux GPU detected.' }
      })
    }).detectHardware()
    expect(linuxCpuProfile.compatibility.osCompatible).toBe(true)
    expect(linuxCpuProfile.gpus).toEqual([])
    expect(linuxCpuProfile.memory.totalBytes).toBe(16 * GIB)

    const unsupportedArch = await new HardwareDetectionService({
      platformProbe: makeProbe({ platform: 'linux', architecture: 'arm64' })
    }).detectHardware()
    expect(unsupportedArch.compatibility.osCompatible).toBe(false)
  })
})
