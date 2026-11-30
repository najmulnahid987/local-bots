import { z } from 'zod'

/**
 * Authoritative xAI API base URL (official direct HTTPS endpoint only).
 */
export const XAI_OFFICIAL_BASE_URL = 'https://api.x.ai/v1'
export const XAI_DOCS_MODELS_URL =
  'https://docs.x.ai/developers/rest-api-reference/inference/models'
export const XAI_DEFAULT_TEST_MODEL = 'grok-4'

export const DEFAULT_CONNECTION_TEST_TIMEOUT_MS = 10_000
export const DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS = 10_000
export const DEFAULT_GENERATION_TIMEOUT_MS = 120_000

const SAFE_XAI_MODEL_ID_REGEX = /^[a-zA-Z0-9._:/-]+$/

export const xaiLanguageModelEntrySchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((id) => SAFE_XAI_MODEL_ID_REGEX.test(id) && !id.includes('..'), {
        message: 'Invalid xAI model identifier.'
      }),
    object: z.string().optional(),
    created: z.number().optional(),
    owned_by: z.string().optional(),
    version: z.string().optional(),
    fingerprint: z.string().optional(),
    aliases: z.array(z.string()).optional(),
    context_length: z.number().finite().positive().optional(),
    max_prompt_length: z.number().finite().positive().optional(),
    max_output_tokens: z.number().finite().positive().optional(),
    input_modalities: z.array(z.string()).optional(),
    output_modalities: z.array(z.string()).optional(),
    prompt_text_token_price: z.union([z.number(), z.string()]).optional(),
    cached_prompt_text_token_price: z.union([z.number(), z.string()]).optional(),
    prompt_image_token_price: z.union([z.number(), z.string()]).optional(),
    completion_text_token_price: z.union([z.number(), z.string()]).optional(),
    supported_parameters: z.array(z.string()).optional(),
    capabilities: z
      .object({
        reasoning_effort: z.array(z.string()).optional(),
        default_reasoning_effort: z.string().optional(),
        tools: z.boolean().optional(),
        structured_output: z.boolean().optional()
      })
      .passthrough()
      .optional()
  })
  .passthrough()

export type XaiLanguageModelEntry = z.infer<typeof xaiLanguageModelEntrySchema>

export const xaiLanguageModelsEnvelopeSchema = z.union([
  z.object({ models: z.array(z.unknown()) }).passthrough(),
  z.object({ data: z.array(z.unknown()) }).passthrough()
])

export interface XaiAdapterOptions {
  /** Overrides official base URL strictly for verified local test servers; must be HTTPS. */
  readonly baseURL?: string
  readonly fetchFn?: typeof fetch
  readonly connectionTestTimeoutMs?: number
  readonly discoveryTimeoutMs?: number
  readonly generationTimeoutMs?: number
}
