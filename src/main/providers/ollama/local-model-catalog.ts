import { z } from 'zod'
import {
  RECOMMENDATION_CATEGORIES,
  type LocalModelCatalogEntryDto
} from '../../../shared/ollama-recommendations'

const GIB = 1024 * 1024 * 1024
const MIB = 1024 * 1024

export const LOCAL_MODEL_CATALOG_VERIFIED_AT = '2026-12-07' as const

export const localModelCatalogEntrySchema = z.object({
  id: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  family: z.string().trim().min(1),
  category: z.enum(RECOMMENDATION_CATEGORIES),
  description: z.string().trim().min(1),
  intendedUse: z.string().trim().min(1),
  official: z.object({
    parameterSize: z.string().trim().min(1),
    parameterBillions: z.number().positive().finite(),
    quantizationLevel: z.string().trim().min(1),
    estimatedDownloadBytes: z.number().positive().finite(),
    maxContextTokens: z.number().int().positive().finite(),
    capabilities: z.object({
      text: z.boolean(),
      vision: z.boolean(),
      tools: z.boolean(),
      reasoning: z.boolean(),
      structuredOutput: z.boolean().optional()
    }),
    capabilityVerificationNote: z.string().trim().min(1)
  }),
  estimates: z.object({
    recommendedUsableContextTokens: z.number().int().positive().finite(),
    kvCachePer4kTokensBytes: z.number().positive().finite(),
    baseRuntimeRamBytes: z.number().positive().finite(),
    minimumSystemRamBytes: z.number().positive().finite(),
    recommendedSystemRamBytes: z.number().positive().finite(),
    minimumVramBytes: z.number().positive().finite().optional(),
    recommendedVramBytes: z.number().positive().finite().optional(),
    minimumFreeStorageBytes: z.number().positive().finite()
  }),
  source: z.object({
    provider: z.literal('ollama_library'),
    url: z.string().url(),
    verifiedAt: z.string().trim().min(1),
    license: z.string().trim().min(1)
  })
})

/**
 * Curated beginner-friendly Ollama model catalog verified against https://ollama.com/library.
 * Clearly separates official Ollama library model metadata from Orbit's runtime resource estimates.
 */
export const DEFAULT_CURATED_OLLAMA_MODELS: readonly LocalModelCatalogEntryDto[] = [
  // ======================== LIGHTWEIGHT ========================
  {
    id: 'qwen3.5:0.8b',
    displayName: 'Qwen 3.5 (0.8B)',
    family: 'qwen3.5',
    category: 'lightweight',
    description:
      'Ultra-compact multimodal model built for laptops with tight memory and quick everyday questions.',
    intendedUse: 'Fast everyday Q&A, short summaries, and low-memory computers.',
    official: {
      parameterSize: '0.8B',
      parameterBillions: 0.8,
      quantizationLevel: 'Q4_K_M / Q8_0',
      estimatedDownloadBytes: 1.0 * GIB,
      maxContextTokens: 262_144,
      capabilities: {
        text: true,
        vision: true,
        tools: true,
        reasoning: true
      },
      capabilityVerificationNote:
        'Listed on ollama.com/library/qwen3.5 as supporting vision, tools, and thinking; Orbit verifies actual capabilities via /api/show after download.'
    },
    estimates: {
      recommendedUsableContextTokens: 4_096,
      kvCachePer4kTokensBytes: 180 * MIB,
      baseRuntimeRamBytes: 2.2 * GIB,
      minimumSystemRamBytes: 4 * GIB,
      recommendedSystemRamBytes: 8 * GIB,
      minimumVramBytes: 1.8 * GIB,
      recommendedVramBytes: 2.5 * GIB,
      minimumFreeStorageBytes: 1.5 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/qwen3.5',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Apache License 2.0'
    }
  },
  {
    id: 'gemma3:1b',
    displayName: 'Gemma 3 (1B)',
    family: 'gemma3',
    category: 'lightweight',
    description:
      'Compact text-only model from Google tuned for fast local writing and explanations on constrained hardware.',
    intendedUse: 'Light text writing, concise notes, and entry-level laptops.',
    official: {
      parameterSize: '1B',
      parameterBillions: 1.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 815 * MIB,
      maxContextTokens: 32_768,
      capabilities: {
        text: true,
        vision: false,
        tools: false,
        reasoning: false
      },
      capabilityVerificationNote:
        'Note: Gemma 3 1B is text-only (vision in Gemma 3 applies to 4B and larger variants).'
    },
    estimates: {
      recommendedUsableContextTokens: 4_096,
      kvCachePer4kTokensBytes: 200 * MIB,
      baseRuntimeRamBytes: 2.0 * GIB,
      minimumSystemRamBytes: 4 * GIB,
      recommendedSystemRamBytes: 8 * GIB,
      minimumVramBytes: 1.6 * GIB,
      recommendedVramBytes: 2.5 * GIB,
      minimumFreeStorageBytes: 1.3 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/gemma3',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Gemma Terms of Use'
    }
  },
  {
    id: 'llama3.2:1b',
    displayName: 'Llama 3.2 (1B)',
    family: 'llama3.2',
    category: 'lightweight',
    description:
      'Efficient 1B model from Meta suited for lightweight offline chats and quick document drafting.',
    intendedUse: 'Lightweight general conversation and basic summaries.',
    official: {
      parameterSize: '1B',
      parameterBillions: 1.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 1.3 * GIB,
      maxContextTokens: 131_072,
      capabilities: {
        text: true,
        vision: false,
        tools: true,
        reasoning: false
      },
      capabilityVerificationNote:
        'Listed on ollama.com/library/llama3.2 with tools capability; exact support depends on the active tag.'
    },
    estimates: {
      recommendedUsableContextTokens: 4_096,
      kvCachePer4kTokensBytes: 220 * MIB,
      baseRuntimeRamBytes: 2.5 * GIB,
      minimumSystemRamBytes: 6 * GIB,
      recommendedSystemRamBytes: 8 * GIB,
      minimumVramBytes: 2.2 * GIB,
      recommendedVramBytes: 3.0 * GIB,
      minimumFreeStorageBytes: 1.8 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/llama3.2',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Llama 3.2 Community License Agreement'
    }
  },

  // ======================== BALANCED ========================
  {
    id: 'llama3.2:3b',
    displayName: 'Llama 3.2 (3B)',
    family: 'llama3.2',
    category: 'balanced',
    description:
      'Reliable everyday assistant balancing coherent writing, summarization, and low memory demands.',
    intendedUse: 'Everyday AI assistance, Knowledge Base Q&A, and drafting on standard PCs.',
    official: {
      parameterSize: '3B',
      parameterBillions: 3.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 2.0 * GIB,
      maxContextTokens: 131_072,
      capabilities: {
        text: true,
        vision: false,
        tools: true,
        reasoning: false
      },
      capabilityVerificationNote: 'Verified 3B text/tools variant on ollama.com/library/llama3.2.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 350 * MIB,
      baseRuntimeRamBytes: 3.6 * GIB,
      minimumSystemRamBytes: 8 * GIB,
      recommendedSystemRamBytes: 16 * GIB,
      minimumVramBytes: 3.2 * GIB,
      recommendedVramBytes: 4.5 * GIB,
      minimumFreeStorageBytes: 2.8 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/llama3.2',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Llama 3.2 Community License Agreement'
    }
  },
  {
    id: 'phi4-mini:3.8b',
    displayName: 'Phi-4 Mini (3.8B)',
    family: 'phi4-mini',
    category: 'balanced',
    description:
      'Microsoft reasoning-focused compact model well suited for structured analysis, math, and clear code explanations.',
    intendedUse: 'Logical reasoning, technical notes, and structured explanations.',
    official: {
      parameterSize: '3.8B',
      parameterBillions: 3.8,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 2.5 * GIB,
      maxContextTokens: 131_072,
      capabilities: {
        text: true,
        vision: false,
        tools: true,
        reasoning: false
      },
      capabilityVerificationNote: 'Listed on ollama.com/library/phi4-mini with tools support.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 420 * MIB,
      baseRuntimeRamBytes: 4.2 * GIB,
      minimumSystemRamBytes: 8 * GIB,
      recommendedSystemRamBytes: 16 * GIB,
      minimumVramBytes: 4.0 * GIB,
      recommendedVramBytes: 5.5 * GIB,
      minimumFreeStorageBytes: 3.4 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/phi4-mini',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'MIT License'
    }
  },
  {
    id: 'qwen3.5:4b',
    displayName: 'Qwen 3.5 (4B)',
    family: 'qwen3.5',
    category: 'balanced',
    description:
      'Versatile modern small model offering strong quality across general chat, coding help, and document research.',
    intendedUse:
      'General-purpose workspace assistant, Knowledge Base synthesis, and coding explanations.',
    official: {
      parameterSize: '4B',
      parameterBillions: 4.2,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 3.1 * GIB,
      maxContextTokens: 262_144,
      capabilities: {
        text: true,
        vision: true,
        tools: true,
        reasoning: true
      },
      capabilityVerificationNote:
        'Observed live Qwen 3.5 4B (~3.1 GiB / 3.32 GB) with completion, vision, tools, and thinking metadata.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 520 * MIB,
      baseRuntimeRamBytes: 5.0 * GIB,
      minimumSystemRamBytes: 12 * GIB,
      recommendedSystemRamBytes: 16 * GIB,
      minimumVramBytes: 4.8 * GIB,
      recommendedVramBytes: 6.5 * GIB,
      minimumFreeStorageBytes: 4.2 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/qwen3.5',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Apache License 2.0'
    }
  },
  {
    id: 'gemma3:4b',
    displayName: 'Gemma 3 (4B)',
    family: 'gemma3',
    category: 'balanced',
    description:
      'Balanced Google multimodal model for clear prose, summaries, and image understanding.',
    intendedUse: 'Writing, reading comprehension, and multimodal tasks on 16 GB laptops/desktops.',
    official: {
      parameterSize: '4B',
      parameterBillions: 4.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 3.4 * GIB,
      maxContextTokens: 131_072,
      capabilities: {
        text: true,
        vision: true,
        tools: false,
        reasoning: false
      },
      capabilityVerificationNote:
        'Gemma 3 4B supports text and vision input on ollama.com/library/gemma3.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 500 * MIB,
      baseRuntimeRamBytes: 5.2 * GIB,
      minimumSystemRamBytes: 12 * GIB,
      recommendedSystemRamBytes: 16 * GIB,
      minimumVramBytes: 5.0 * GIB,
      recommendedVramBytes: 6.5 * GIB,
      minimumFreeStorageBytes: 4.4 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/gemma3',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Gemma Terms of Use'
    }
  },

  // ======================== ADVANCED ========================
  {
    id: 'qwen3:8b',
    displayName: 'Qwen 3 (8B)',
    family: 'qwen3',
    category: 'advanced',
    description:
      'Higher-capacity general reasoning and coding model for desktops with 16–32 GB RAM or an 8 GB+ GPU.',
    intendedUse: 'Complex research, multi-document Knowledge Base synthesis, and detailed coding.',
    official: {
      parameterSize: '8B',
      parameterBillions: 8.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 5.2 * GIB,
      maxContextTokens: 32_768,
      capabilities: {
        text: true,
        vision: false,
        tools: true,
        reasoning: true
      },
      capabilityVerificationNote:
        'Listed on ollama.com/library/qwen3 with tools and thinking support.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 750 * MIB,
      baseRuntimeRamBytes: 7.4 * GIB,
      minimumSystemRamBytes: 16 * GIB,
      recommendedSystemRamBytes: 24 * GIB,
      minimumVramBytes: 7.5 * GIB,
      recommendedVramBytes: 10.0 * GIB,
      minimumFreeStorageBytes: 6.8 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/qwen3',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Apache License 2.0'
    }
  },
  {
    id: 'qwen3.5:9b',
    displayName: 'Qwen 3.5 (9B)',
    family: 'qwen3.5',
    category: 'advanced',
    description:
      'High-capability 9B multimodal model designed for demanding analysis, long threads, and dedicated GPU rigs.',
    intendedUse: 'Deep Knowledge Base analysis, agent reasoning, and vision-assisted tasks.',
    official: {
      parameterSize: '9B',
      parameterBillions: 9.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 6.6 * GIB,
      maxContextTokens: 262_144,
      capabilities: {
        text: true,
        vision: true,
        tools: true,
        reasoning: true
      },
      capabilityVerificationNote:
        'Listed on ollama.com/library/qwen3.5 (~6.6 GB default tag) with vision, tools, and thinking.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 850 * MIB,
      baseRuntimeRamBytes: 9.0 * GIB,
      minimumSystemRamBytes: 16 * GIB,
      recommendedSystemRamBytes: 32 * GIB,
      minimumVramBytes: 8.5 * GIB,
      recommendedVramBytes: 12.0 * GIB,
      minimumFreeStorageBytes: 8.2 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/qwen3.5',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Apache License 2.0'
    }
  },
  {
    id: 'gemma3:12b',
    displayName: 'Gemma 3 (12B)',
    family: 'gemma3',
    category: 'advanced',
    description:
      'Large Google multimodal model delivering strong nuance and visual comprehension on high-memory computers.',
    intendedUse: 'In-depth writing, detailed editing, and high-VRAM desktop systems.',
    official: {
      parameterSize: '12B',
      parameterBillions: 12.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 8.2 * GIB,
      maxContextTokens: 131_072,
      capabilities: {
        text: true,
        vision: true,
        tools: false,
        reasoning: false
      },
      capabilityVerificationNote:
        'Gemma 3 12B (~8.1–8.2 GB) supports text and vision input on ollama.com/library/gemma3.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 1.0 * GIB,
      baseRuntimeRamBytes: 11.2 * GIB,
      minimumSystemRamBytes: 24 * GIB,
      recommendedSystemRamBytes: 32 * GIB,
      minimumVramBytes: 11.0 * GIB,
      recommendedVramBytes: 16.0 * GIB,
      minimumFreeStorageBytes: 10.2 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/gemma3',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Gemma Terms of Use'
    }
  },
  {
    id: 'qwen3:14b',
    displayName: 'Qwen 3 (14B)',
    family: 'qwen3',
    category: 'advanced',
    description:
      'Desktop-class 14B model built for complex problem solving and heavy coding workflows on 32 GB+ or 12–16 GB VRAM hardware.',
    intendedUse:
      'Heavy technical reasoning, long-form drafting, and high-capacity local workstations.',
    official: {
      parameterSize: '14B',
      parameterBillions: 14.0,
      quantizationLevel: 'Q4_K_M',
      estimatedDownloadBytes: 9.3 * GIB,
      maxContextTokens: 32_768,
      capabilities: {
        text: true,
        vision: false,
        tools: true,
        reasoning: true
      },
      capabilityVerificationNote:
        'Listed on ollama.com/library/qwen3 (~9.0–9.3 GB default tag) with tools and thinking.'
    },
    estimates: {
      recommendedUsableContextTokens: 8_192,
      kvCachePer4kTokensBytes: 1.15 * GIB,
      baseRuntimeRamBytes: 12.6 * GIB,
      minimumSystemRamBytes: 24 * GIB,
      recommendedSystemRamBytes: 32 * GIB,
      minimumVramBytes: 12.0 * GIB,
      recommendedVramBytes: 16.0 * GIB,
      minimumFreeStorageBytes: 11.5 * GIB
    },
    source: {
      provider: 'ollama_library',
      url: 'https://ollama.com/library/qwen3',
      verifiedAt: LOCAL_MODEL_CATALOG_VERIFIED_AT,
      license: 'Apache License 2.0'
    }
  }
]

/**
 * Curated catalog accessor validating every entry strictly at load time so
 * malformed external/test overrides never crash recommendation evaluation.
 */
export class LocalModelCatalog {
  private readonly validEntries: readonly LocalModelCatalogEntryDto[]
  private readonly invalidCount: number

  constructor(rawEntries: readonly unknown[] = DEFAULT_CURATED_OLLAMA_MODELS) {
    const valid: LocalModelCatalogEntryDto[] = []
    let invalid = 0

    for (const item of rawEntries) {
      const parsed = localModelCatalogEntrySchema.safeParse(item)
      if (parsed.success) {
        valid.push(parsed.data)
      } else {
        invalid++
      }
    }

    this.validEntries = valid
    this.invalidCount = invalid
  }

  public getEntries(): readonly LocalModelCatalogEntryDto[] {
    return this.validEntries
  }

  public getInvalidEntryCount(): number {
    return this.invalidCount
  }

  public findById(id: string): LocalModelCatalogEntryDto | undefined {
    const normalized = id.trim().toLowerCase()
    return this.validEntries.find((e) => e.id.toLowerCase() === normalized)
  }
}
