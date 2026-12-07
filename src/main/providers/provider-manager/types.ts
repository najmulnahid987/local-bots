import { z } from 'zod'
import {
  type ProviderId,
  type ProviderAuthMode,
  type ProviderDescriptor,
  type ModelDescriptor,
  type ConnectionTestResult,
  type GenerateTextOptions,
  type GenerateTextResult,
  type StreamTextChunk,
  type ProviderAdapter,
  SUPPORTED_PROVIDER_IDS
} from '../types'
import { OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from '../ollama/endpoint-security'
import { type ProviderConnectionStatus } from '../../database/repositories/types'
import { CredentialVault } from '../../security/credential-vault/credential-vault'
import { ProviderConnectionRepository } from '../../database/repositories/provider-connection-repository'
import { ProviderRegistry } from '../provider-registry'

/**
 * Safe, public summary representation of a provider connection.
 * Guarantees zero leakage of plaintext API keys, encrypted ciphertexts,
 * credential references (credential_ref), or internal filesystem paths.
 */
export interface ProviderConnectionSummary {
  readonly id: string
  readonly providerId: ProviderId
  readonly label: string
  readonly status: ProviderConnectionStatus
  readonly authMode?: ProviderAuthMode
  readonly endpointUrl?: string
  readonly hasCredential: boolean
  readonly createdAt: number
  readonly updatedAt: number
  readonly availableModels?: readonly string[]
}

/**
 * Public catalog payload containing supported providers and models.
 */
export interface ProviderCatalogDTO {
  readonly providers: readonly ProviderDescriptor[]
  readonly models: readonly ModelDescriptor[]
}

export type CloudProviderId = Exclude<ProviderId, 'ollama'>

/**
 * Input for testing a draft (unsaved) provider connection.
 */
export type TestDraftConnectionInput =
  | {
      readonly providerId: CloudProviderId
      readonly apiKey: string
      readonly modelId?: string
      readonly signal?: AbortSignal
    }
  | {
      readonly providerId: 'ollama'
      readonly apiKey?: undefined
      readonly endpointUrl?: string
      readonly modelId?: string
      readonly signal?: AbortSignal
    }

/**
 * Input for creating a new provider connection.
 */
export type CreateConnectionInput =
  | {
      readonly providerId: CloudProviderId
      readonly label: string
      readonly apiKey: string
      readonly modelId?: string
    }
  | {
      readonly providerId: 'ollama'
      readonly label: string
      readonly apiKey?: undefined
      readonly endpointUrl?: string
      readonly modelId?: string
    }

/**
 * Result of removing a provider connection.
 */
export interface RemoveConnectionResult {
  readonly success: boolean
  readonly connectionId: string
  readonly credentialCleaned: boolean
}

/**
 * Summary statistics returned after startup credential reconciliation.
 */
export interface ReconciliationSummary {
  readonly orphanCredentialsRemoved: number
  readonly missingCredentialConnectionsMarkedError: number
  readonly staleTempFilesCleaned: number
}

/**
 * Dependency injection configuration for ProviderManagerService.
 */
export interface ProviderManagerServiceOptions {
  readonly credentialVault: CredentialVault
  readonly connectionRepo: ProviderConnectionRepository
  readonly registry?: ProviderRegistry
  readonly adapters?: Partial<Record<ProviderId, ProviderAdapter>>
}

// --- Validation Schemas ---

const safeOptionalEndpointSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    try {
      validateOllamaBaseUrl(val)
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : 'Invalid Ollama endpoint URL.'
      })
    }
  })
  .transform((val) => validateOllamaBaseUrl(val))

export const testDraftConnectionSchema = z
  .object({
    providerId: z.enum(SUPPORTED_PROVIDER_IDS, {
      message: `Invalid provider ID. Must be one of: ${SUPPORTED_PROVIDER_IDS.join(', ')}`
    }),
    apiKey: z.string().trim().optional(),
    endpointUrl: z.string().trim().optional(),
    modelId: z.string().trim().min(1, 'Model ID cannot be empty').optional()
  })
  .superRefine((data, ctx) => {
    if (data.providerId === 'ollama') {
      if (data.apiKey !== undefined && data.apiKey.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiKey'],
          message: 'Local Ollama connections must not include an API key.'
        })
      }
      if (data.endpointUrl !== undefined) {
        const res = safeOptionalEndpointSchema.safeParse(data.endpointUrl)
        if (!res.success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['endpointUrl'],
            message: res.error.issues[0]?.message ?? 'Invalid Ollama endpoint URL.'
          })
        }
      }
    } else {
      if (!data.apiKey || data.apiKey.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiKey'],
          message: 'API key cannot be empty'
        })
      }
      if (data.endpointUrl !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['endpointUrl'],
          message: 'Cloud providers cannot specify a custom endpointUrl.'
        })
      }
    }
  })
  .transform((data) => {
    if (data.providerId === 'ollama') {
      return {
        providerId: 'ollama' as const,
        apiKey: undefined,
        endpointUrl:
          data.endpointUrl !== undefined
            ? validateOllamaBaseUrl(data.endpointUrl)
            : OLLAMA_DEFAULT_BASE_URL,
        modelId: data.modelId
      }
    }
    return {
      providerId: data.providerId as CloudProviderId,
      apiKey: data.apiKey as string,
      endpointUrl: undefined,
      modelId: data.modelId
    }
  })

export const createConnectionSchema = z
  .object({
    providerId: z.enum(SUPPORTED_PROVIDER_IDS, {
      message: `Invalid provider ID. Must be one of: ${SUPPORTED_PROVIDER_IDS.join(', ')}`
    }),
    label: z
      .string()
      .trim()
      .min(1, 'Connection label cannot be empty')
      .max(100, 'Connection label cannot exceed 100 characters'),
    apiKey: z.string().trim().optional(),
    endpointUrl: z.string().trim().optional(),
    modelId: z.string().trim().min(1, 'Model ID cannot be empty').optional()
  })
  .superRefine((data, ctx) => {
    if (data.providerId === 'ollama') {
      if (data.apiKey !== undefined && data.apiKey.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiKey'],
          message: 'Local Ollama connections must not include an API key.'
        })
      }
      if (data.endpointUrl !== undefined) {
        const res = safeOptionalEndpointSchema.safeParse(data.endpointUrl)
        if (!res.success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['endpointUrl'],
            message: res.error.issues[0]?.message ?? 'Invalid Ollama endpoint URL.'
          })
        }
      }
    } else {
      if (!data.apiKey || data.apiKey.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiKey'],
          message: 'API key cannot be empty'
        })
      }
      if (data.endpointUrl !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['endpointUrl'],
          message: 'Cloud providers cannot specify a custom endpointUrl.'
        })
      }
    }
  })
  .transform((data) => {
    if (data.providerId === 'ollama') {
      return {
        providerId: 'ollama' as const,
        label: data.label,
        apiKey: undefined,
        endpointUrl:
          data.endpointUrl !== undefined
            ? validateOllamaBaseUrl(data.endpointUrl)
            : OLLAMA_DEFAULT_BASE_URL,
        modelId: data.modelId
      }
    }
    return {
      providerId: data.providerId as CloudProviderId,
      label: data.label,
      apiKey: data.apiKey as string,
      endpointUrl: undefined,
      modelId: data.modelId
    }
  })

export const updateConnectionLabelSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, 'Connection label cannot be empty')
    .max(100, 'Connection label cannot exceed 100 characters')
})

export const replaceCredentialSchema = z.object({
  newApiKey: z.string().trim().min(1, 'Replacement API key cannot be empty'),
  modelId: z.string().trim().min(1, 'Model ID cannot be empty').optional()
})

export type {
  ProviderId,
  ProviderDescriptor,
  ModelDescriptor,
  ConnectionTestResult,
  GenerateTextOptions,
  GenerateTextResult,
  StreamTextChunk,
  ProviderAdapter
}
