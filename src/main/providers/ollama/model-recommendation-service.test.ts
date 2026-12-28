import { describe, it, expect, vi } from 'vitest'
import { HardwareDetectionService } from './hardware-detection-service'
import { LocalModelCatalog, DEFAULT_CURATED_OLLAMA_MODELS } from './local-model-catalog'
import { ModelRecommendationService } from './model-recommendation-service'
import { OllamaAdapter } from './ollama-adapter'
import type { OllamaRuntimeService } from './ollama-runtime-service'
import type { HardwareProfileDto } from '../../../shared/ollama-recommendations'
import type { OllamaRuntimeStatusDto } from '../../../shared/ollama-runtime'
import type { ModelDescriptorDto } from '../../../shared/providers'

const GIB = 1024 * 1024 * 1024

function makeHardware(overrides: Partial<HardwareProfileDto> = {}): HardwareProfileDto {
  return {
    platform: 'win32',
    architecture: 'x64',
    is64Bit: true,
    osName: 'Windows 11',
    cpu: {
      model: 'AMD Ryzen 5 5625U',
      manufacturer: 'AMD',
      logicalCores: 12,
      architecture: 'x64'
    },
    memory: {
      totalBytes: 16 * GIB,
      availableBytes: 10 * GIB,
      confidence: 'high'
    },
    gpus: [
      {
        name: 'AMD Radeon (TM) Graphics',
        vendor: 'amd',
        deviceType: 'integrated',
        dedicatedMemoryBytes: 0.5 * GIB,
        sharedMemoryBytes: 8 * GIB,
        driverVersion: '31.0.21924.12002',
        accelerationStatus: 'supported_by_ollama_docs',
        detectionConfidence: 'high'
      }
    ],
    storage: {
      modelStoragePathStatus: 'default_location',
      locationSummary: 'Default Ollama model storage (Drive C:)',
      freeBytes: 80 * GIB,
      totalBytes: 500 * GIB,
      detectionConfidence: 'high'
    },
    compatibility: {
      osCompatible: true,
      osCompatibilityNote: '64-bit Windows detected',
      accelerationSummary: 'Integrated graphics sharing RAM',
      highestAccelerationStatus: 'supported_by_ollama_docs'
    },
    detectionWarnings: [],
    detectedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeRuntimeStatus(
  overrides: Partial<OllamaRuntimeStatusDto> = {}
): OllamaRuntimeStatusDto {
  return {
    classification: 'running',
    phase: 'connected',
    platform: 'win32',
    platformSupported: true,
    canManageRuntime: false,
    providerAvailable: true,
    serverHealth: {
      reachable: true,
      state: 'healthy',
      endpointUrl: 'http://127.0.0.1:11434',
      version: '0.40.21',
      latencyMs: 4
    },
    installation: {
      detected: true,
      launchable: true,
      installKind: 'windows_desktop_app',
      discoverySource: 'standard_dir',
      detail: 'Detected'
    },
    message: 'Ollama running',
    troubleshootingSteps: [],
    checkedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeService(catalog?: LocalModelCatalog): ModelRecommendationService {
  return new ModelRecommendationService({
    hardwareService: {} as HardwareDetectionService,
    runtimeService: {} as OllamaRuntimeService,
    catalog
  })
}

function makeInstalledModel(overrides: Partial<ModelDescriptorDto> = {}): ModelDescriptorDto {
  return {
    id: 'qwen3.5:4b',
    providerId: 'ollama',
    displayName: 'qwen3.5:4b',
    description: 'Local Ollama model (4.2B, Q4_K_M)',
    availability: 'stable',
    sizeBytes: 3.1 * GIB,
    parameterSize: '4.2B',
    quantizationLevel: 'Q4_K_M',
    contextWindow: { inputTokens: 262_144, outputTokens: 4_096 },
    capabilities: { streaming: true, tools: false, imageInput: false, structuredOutput: false },
    providerCapabilities: {
      streaming: true,
      tools: true,
      imageInput: true,
      structuredOutput: false,
      reasoning: true
    },
    docUrl: 'https://docs.ollama.com/api',
    ...overrides
  }
}

describe('ModelRecommendationService, LocalModelCatalog & /api/ps (Phase 14 Step 14.3)', () => {
  it('1. recommends lightweight models cleanly on a low-memory laptop (8 GB RAM)', () => {
    const svc = makeService()
    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 8 * GIB, availableBytes: 4.5 * GIB, confidence: 'high' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })

    const top = res.recommendations.find((r) => r.entry.id === res.topRecommendationId)
    expect(top?.entry.category).toBe('lightweight')
    const qwen14b = res.recommendations.find((r) => r.entry.id === 'qwen3:14b')
    expect(qwen14b?.suitability).toBe('not_recommended')
  })

  it('2. mid-range desktop (16 GB) recommends balanced models and 3. high-memory desktop (32 GB) unlocks 8B/9B', () => {
    const svc = makeService()
    const mid = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 16 * GIB, availableBytes: 11 * GIB, confidence: 'high' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    const qwen4b = mid.recommendations.find((r) => r.entry.id === 'qwen3.5:4b')
    expect(qwen4b?.suitability === 'recommended' || qwen4b?.suitability === 'suitable_slower').toBe(
      true
    )

    const high = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 32 * GIB, availableBytes: 24 * GIB, confidence: 'high' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    const qwen8b = high.recommendations.find((r) => r.entry.id === 'qwen3:8b')
    expect(qwen8b?.suitability).toBe('suitable_slower')
  })

  it('4. powerful discrete GPU system (RTX 4080 16 GB) enables gpu_accelerated advanced models', () => {
    const svc = makeService()
    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 32 * GIB, availableBytes: 26 * GIB, confidence: 'high' },
        gpus: [
          {
            name: 'NVIDIA GeForce RTX 4080',
            vendor: 'nvidia',
            deviceType: 'discrete',
            dedicatedMemoryBytes: 16 * GIB,
            driverVersion: '552.22',
            accelerationStatus: 'supported_by_ollama_docs',
            detectionConfidence: 'high'
          }
        ]
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })

    const qwen9b = res.recommendations.find((r) => r.entry.id === 'qwen3.5:9b')
    expect(qwen9b?.suitability).toBe('recommended')
    expect(qwen9b?.executionModeEstimate).toBe('gpu_accelerated')
    expect(qwen9b?.reason).toContain('NVIDIA GeForce RTX 4080')
  })

  it('5. integrated-GPU system and 6. CPU-only system handle CPU fallback honestly', () => {
    const svc = makeService()
    const igpuRes = svc.evaluateRecommendations({
      hardware: makeHardware(),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    const qwen9b = igpuRes.recommendations.find((r) => r.entry.id === 'qwen3.5:9b')
    expect(qwen9b?.executionModeEstimate).toBe('cpu_fallback')
    expect(qwen9b?.suitability).toBe('suitable_slower')

    const cpuOnly = svc.evaluateRecommendations({
      hardware: makeHardware({ gpus: [] }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    const gemma4b = cpuOnly.recommendations.find((r) => r.entry.id === 'gemma3:4b')
    expect(gemma4b?.executionModeEstimate).toBe('cpu_fallback')
    expect(gemma4b?.confidence).toBe('medium')
  })

  it('7. rejects new downloadable models when free storage is insufficient', () => {
    const svc = makeService()
    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        storage: {
          modelStoragePathStatus: 'default_location',
          locationSummary: 'Default Ollama model storage (Drive C:)',
          freeBytes: 2.0 * GIB,
          detectionConfidence: 'high'
        }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })

    const qwen4b = res.recommendations.find((r) => r.entry.id === 'qwen3.5:4b')
    expect(qwen4b?.suitability).toBe('not_recommended')
    expect(qwen4b?.reason.toLowerCase()).toContain('storage')
  })

  it('8. downgrades models when currently available RAM is low despite high total RAM', () => {
    const svc = makeService()
    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 32 * GIB, availableBytes: 3.0 * GIB, confidence: 'high' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })

    const qwen4b = res.recommendations.find((r) => r.entry.id === 'qwen3.5:4b')
    expect(qwen4b?.suitability).toBe('possible_with_limitations')
    expect(qwen4b?.reason.toLowerCase()).toContain('currently available ram')
  })

  it('9. caps suggested context conservatively on large-context models & 10. considers quantization', () => {
    const svc = makeService()
    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 16 * GIB, availableBytes: 11 * GIB, confidence: 'high' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: [
        makeInstalledModel({ id: 'custom:f16', sizeBytes: 7 * GIB, quantizationLevel: 'F16' })
      ]
    })

    const qwen4b = res.recommendations.find((r) => r.entry.id === 'qwen3.5:4b')
    expect(qwen4b?.entry.official.maxContextTokens).toBe(262_144)
    expect(qwen4b?.suggestedContextTokens).toBe(8_192)
    expect(res.knowledgeBaseContextNote).toContain('Knowledge Base')
    expect(res.existingModels[0].suitability).not.toBe('recommended')
  })

  it('11. never combines VRAM of multiple GPUs', () => {
    const svc = makeService()
    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: 32 * GIB, availableBytes: 24 * GIB, confidence: 'high' },
        gpus: [
          {
            name: 'NVIDIA GeForce RTX 4060 #1',
            vendor: 'nvidia',
            deviceType: 'discrete',
            dedicatedMemoryBytes: 8 * GIB,
            driverVersion: '551.61',
            accelerationStatus: 'supported_by_ollama_docs',
            detectionConfidence: 'high'
          },
          {
            name: 'NVIDIA GeForce RTX 4060 #2',
            vendor: 'nvidia',
            deviceType: 'discrete',
            dedicatedMemoryBytes: 8 * GIB,
            driverVersion: '551.61',
            accelerationStatus: 'supported_by_ollama_docs',
            detectionConfidence: 'high'
          }
        ]
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })

    const qwen14b = res.recommendations.find((r) => r.entry.id === 'qwen3:14b')
    // Must not pretend two 8GB cards equal 16GB unified VRAM!
    expect(qwen14b?.executionModeEstimate).not.toBe('gpu_accelerated')
    expect(qwen14b?.warnings.some((w) => w.includes('not combined'))).toBe(true)
  })

  it('12. reduces confidence on missing GPU info and 13. unsupported GPU falls back cleanly', () => {
    const svc = makeService()
    const missingGpu = svc.evaluateRecommendations({
      hardware: makeHardware({
        gpus: [],
        memory: { totalBytes: 16 * GIB, availableBytes: undefined, confidence: 'medium' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    expect(missingGpu.overallConfidence).toBe('low')

    const unsupportedGpu = svc.evaluateRecommendations({
      hardware: makeHardware({
        gpus: [
          {
            name: 'NVIDIA GTX 970 (Old Driver)',
            vendor: 'nvidia',
            deviceType: 'discrete',
            dedicatedMemoryBytes: 4 * GIB,
            driverVersion: '472.12',
            accelerationStatus: 'unsupported',
            detectionConfidence: 'high'
          }
        ]
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    const qwen4b = unsupportedGpu.recommendations.find((r) => r.entry.id === 'qwen3.5:4b')
    expect(qwen4b?.executionModeEstimate).toBe('cpu_fallback')
  })

  it('14–17. prioritizes existing installed models even when disk is full or idle in /api/ps, and surfaces verification failures', () => {
    const svc = makeService()
    const installed = [
      makeInstalledModel({ id: 'qwen3.5:4b' }),
      makeInstalledModel({ id: 'broken-local:latest', displayName: 'broken-local:latest' })
    ]

    const res = svc.evaluateRecommendations({
      hardware: makeHardware({
        storage: {
          modelStoragePathStatus: 'default_location',
          locationSummary: 'Drive C:',
          freeBytes: 0.5 * GIB, // low disk does NOT block already-installed model!
          detectionConfidence: 'high'
        }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: installed,
      runningModels: [], // empty /api/ps must NOT hide installed models
      verificationByModelId: {
        'broken-local:latest': { usable: false, note: 'Model file checksum mismatch' }
      }
    })

    expect(res.existingModels).toHaveLength(2)
    expect(res.existingModels[0].isCurrentlyLoaded).toBe(false)
    expect(res.existingModels[0].verificationNote).toContain('without downloading again')
    expect(res.summaryHeadline).toContain('1 local AI model ready')

    const qwenCatalog = res.recommendations.find((r) => r.entry.id === 'qwen3.5:4b')
    expect(qwenCatalog?.isAlreadyInstalled).toBe(true)
    expect(qwenCatalog?.suitability).not.toBe('not_recommended')

    const brokenExisting = res.existingModels.find((e) => e.model.id === 'broken-local:latest')
    expect(brokenExisting?.verifiedUsable).toBe(false)
    expect(brokenExisting?.suitability).toBe('not_recommended')
  })

  it('18–20. handles empty catalog, invalid catalog entries, and unknown total RAM safely', () => {
    const emptySvc = makeService(new LocalModelCatalog([]))
    const emptyRes = emptySvc.evaluateRecommendations({
      hardware: makeHardware(),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    expect(emptyRes.recommendations).toEqual([])
    expect(emptyRes.topRecommendationId).toBeUndefined()

    const mixedCatalog = new LocalModelCatalog([
      { id: '', broken: true },
      DEFAULT_CURATED_OLLAMA_MODELS[0]
    ])
    expect(mixedCatalog.getEntries()).toHaveLength(1)
    expect(mixedCatalog.getInvalidEntryCount()).toBe(1)

    const unknownRamRes = makeService(mixedCatalog).evaluateRecommendations({
      hardware: makeHardware({
        memory: { totalBytes: undefined, availableBytes: undefined, confidence: 'unknown' }
      }),
      runtimeStatus: makeRuntimeStatus(),
      installedModels: []
    })
    expect(unknownRamRes.overallConfidence).toBe('unknown')
    expect(unknownRamRes.recommendations[0].suitability).toBe('insufficient_information')
  })

  it('integrates end-to-end with HardwareDetectionService, OllamaRuntimeService, and /api/ps adapter', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/api/ps')) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'qwen3.5:4b',
                model: 'qwen3.5:4b',
                size: 3324173934,
                size_vram: 2147483648,
                context_length: 8192
              }
            ]
          }),
          { status: 200 }
        )
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch

    const adapter = new OllamaAdapter({ fetchFn: mockFetch })
    const running = await adapter.listRunningModels()
    expect(running).toHaveLength(1)
    expect(running[0].sizeVramBytes).toBe(2147483648)

    const mockRuntimeService = {
      detectRuntime: vi.fn().mockResolvedValue(makeRuntimeStatus()),
      connectAndDiscoverModels: vi.fn().mockResolvedValue({
        status: 'ready',
        endpointUrl: 'http://127.0.0.1:11434',
        serverVersion: '0.40.21',
        models: [makeInstalledModel()]
      })
    } as unknown as OllamaRuntimeService

    const hwService = new HardwareDetectionService({
      platformProbe: {
        platform: 'win32',
        detectInstallation: vi.fn(),
        isProcessRunning: vi.fn(),
        launchInstallation: vi.fn(),
        probeHardware: async () => ({
          platform: 'win32',
          architecture: 'x64',
          totalMemoryBytes: 16 * GIB,
          availableMemoryBytes: 10 * GIB,
          cpu: { model: 'Test CPU', logicalCores: 8 },
          gpu: { adapters: [] },
          storage: {
            modelStoragePathStatus: 'default_location',
            locationSummary: 'Default (Drive C:)',
            freeBytes: 60 * GIB,
            confidence: 'high'
          },
          probeWarnings: []
        })
      }
    })

    const recSvc = new ModelRecommendationService({
      hardwareService: hwService,
      runtimeService: mockRuntimeService,
      adapter
    })

    const result = await recSvc.getRecommendations()
    expect(result.runningModels).toHaveLength(1)
    expect(result.existingModels[0].isCurrentlyLoaded).toBe(true)
    expect(result.existingModels[0].loadedSizeVramBytes).toBe(2147483648)
  })

  it('21. recommends safely for Apple Silicon unified memory while still blocking oversized models on 8 GB Macs (Step 18.5)', () => {
    const svc = makeService()

    const mac24 = svc.evaluateRecommendations({
      hardware: makeHardware({
        platform: 'darwin',
        architecture: 'arm64',
        osName: 'macOS',
        memory: {
          totalBytes: 24 * GIB,
          availableBytes: 17 * GIB,
          isUnifiedMemory: true,
          confidence: 'high'
        },
        gpus: [
          {
            name: 'Apple M4 Pro GPU',
            vendor: 'apple',
            deviceType: 'integrated',
            unifiedMemory: true,
            sharedMemoryBytes: 24 * GIB,
            accelerationStatus: 'unknown',
            detectionConfidence: 'medium'
          }
        ]
      }),
      runtimeStatus: makeRuntimeStatus({ platform: 'darwin', architecture: 'arm64' }),
      installedModels: []
    })

    const qwen8b = mac24.recommendations.find((r) => r.entry.id === 'qwen3:8b')
    expect(qwen8b?.suitability).toBe('recommended')
    expect(qwen8b?.reason).toContain('unified system memory')

    const mac8 = svc.evaluateRecommendations({
      hardware: makeHardware({
        platform: 'darwin',
        architecture: 'arm64',
        osName: 'macOS',
        memory: {
          totalBytes: 8 * GIB,
          availableBytes: 4.5 * GIB,
          isUnifiedMemory: true,
          confidence: 'high'
        },
        gpus: [
          {
            name: 'Apple M2 GPU',
            vendor: 'apple',
            deviceType: 'integrated',
            unifiedMemory: true,
            sharedMemoryBytes: 8 * GIB,
            accelerationStatus: 'unknown',
            detectionConfidence: 'medium'
          }
        ]
      }),
      runtimeStatus: makeRuntimeStatus({ platform: 'darwin', architecture: 'arm64' }),
      installedModels: []
    })
    const qwen14b = mac8.recommendations.find((r) => r.entry.id === 'qwen3:14b')
    expect(qwen14b?.suitability).toBe('not_recommended')
    expect(qwen14b?.reason).not.toContain('Windows')
  })
})
