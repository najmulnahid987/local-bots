import { z } from 'zod'

export const OLLAMA_DOCS_API_URL = 'https://docs.ollama.com/api'

export const DEFAULT_OLLAMA_CONNECTION_TEST_TIMEOUT_MS = 5_000
export const DEFAULT_OLLAMA_DISCOVERY_TIMEOUT_MS = 10_000
export const DEFAULT_OLLAMA_SHOW_TIMEOUT_MS = 5_000
export const DEFAULT_OLLAMA_GENERATION_TIMEOUT_MS = 180_000
export const DEFAULT_OLLAMA_TOTAL_GENERATION_TIMEOUT_MS = 600_000
export const DEFAULT_OLLAMA_PULL_TIMEOUT_MS = 1_800_000

const SAFE_OLLAMA_MODEL_ID_REGEX = /^[a-zA-Z0-9._:/-]+$/

export const ollamaModelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((val) => SAFE_OLLAMA_MODEL_ID_REGEX.test(val) && !val.includes('..'), {
    message: 'Invalid Ollama model identifier.'
  })

export const ollamaVersionResponseSchema = z
  .object({
    version: z.string().trim().min(1, 'Ollama version must be a non-empty string.')
  })
  .passthrough()

export type OllamaVersionResponse = z.infer<typeof ollamaVersionResponseSchema>

export const ollamaModelDetailsSchema = z
  .object({
    parent_model: z.string().optional(),
    format: z.string().optional(),
    family: z.string().optional(),
    families: z.array(z.string()).nullable().optional(),
    parameter_size: z.string().optional(),
    quantization_level: z.string().optional()
  })
  .passthrough()

export type OllamaModelDetails = z.infer<typeof ollamaModelDetailsSchema>

export const ollamaTagEntrySchema = z
  .object({
    name: z.string().trim().optional(),
    model: z.string().trim().optional(),
    modified_at: z.string().optional(),
    size: z.number().nonnegative().finite().optional(),
    digest: z.string().optional(),
    details: ollamaModelDetailsSchema.optional()
  })
  .passthrough()
  .refine(
    (entry) => {
      const id = entry.name || entry.model || ''
      return ollamaModelIdSchema.safeParse(id).success
    },
    { message: 'Ollama tag entry must include a valid model name.' }
  )

export type OllamaTagEntry = z.infer<typeof ollamaTagEntrySchema>

export const ollamaTagsResponseSchema = z
  .object({
    models: z.array(z.unknown())
  })
  .passthrough()

export const ollamaPsModelSchema = z
  .object({
    name: z.string().trim().optional(),
    model: z.string().trim().optional(),
    size: z.number().nonnegative().finite().optional(),
    size_vram: z.number().nonnegative().finite().optional(),
    context_length: z.number().int().positive().finite().optional(),
    digest: z.string().optional(),
    expires_at: z.string().optional()
  })
  .passthrough()

export type OllamaPsModel = z.infer<typeof ollamaPsModelSchema>

export const ollamaPsResponseSchema = z
  .object({
    models: z.array(ollamaPsModelSchema)
  })
  .passthrough()

export const ollamaPullStreamEventSchema = z
  .object({
    status: z.string().optional(),
    digest: z.string().optional(),
    total: z.number().finite().optional(),
    completed: z.number().finite().optional(),
    error: z.string().optional()
  })
  .passthrough()

export type OllamaPullStreamEvent = z.infer<typeof ollamaPullStreamEventSchema>

export const ollamaShowResponseSchema = z
  .object({
    modelfile: z.string().optional(),
    parameters: z.string().optional(),
    template: z.string().optional(),
    details: ollamaModelDetailsSchema.optional(),
    model_info: z.record(z.string(), z.unknown()).optional(),
    capabilities: z.array(z.string()).optional()
  })
  .passthrough()

export type OllamaShowResponse = z.infer<typeof ollamaShowResponseSchema>

export const ollamaToolCallSchema = z
  .object({
    function: z
      .object({
        name: z.string().trim().min(1),
        arguments: z.record(z.string(), z.unknown()).optional()
      })
      .passthrough()
  })
  .passthrough()

export const ollamaChatMessageResponseSchema = z
  .object({
    role: z.string().optional(),
    content: z.string().optional(),
    thinking: z.string().optional(),
    tool_calls: z.array(ollamaToolCallSchema).optional()
  })
  .passthrough()

export const ollamaChatResponseSchema = z
  .object({
    model: z.string().optional(),
    created_at: z.string().optional(),
    message: ollamaChatMessageResponseSchema.optional(),
    done: z.boolean().optional(),
    done_reason: z.string().optional(),
    error: z.string().optional(),
    total_duration: z.number().optional(),
    load_duration: z.number().optional(),
    prompt_eval_count: z.number().nonnegative().finite().optional(),
    prompt_eval_duration: z.number().optional(),
    eval_count: z.number().nonnegative().finite().optional(),
    eval_duration: z.number().optional()
  })
  .passthrough()

export type OllamaChatResponse = z.infer<typeof ollamaChatResponseSchema>

export interface OllamaAdapterOptions {
  /** Validated local loopback base URL (defaults to http://127.0.0.1:11434). */
  readonly baseURL?: string
  readonly fetchFn?: typeof fetch
  readonly connectionTestTimeoutMs?: number
  readonly discoveryTimeoutMs?: number
  readonly showTimeoutMs?: number
  readonly generationTimeoutMs?: number
  readonly generationTotalTimeoutMs?: number
  readonly pullTimeoutMs?: number
}
