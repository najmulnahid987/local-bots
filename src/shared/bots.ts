import { z } from 'zod'
import type { KnowledgeBaseDto } from './knowledge-bases'

/**
 * Shared IPC channel definitions for Bot management and workspace context.
 */
export const BOT_IPC_CHANNELS = {
  LIST: 'bot:list',
  GET: 'bot:get',
  CREATE: 'bot:create',
  BRANCH: 'bot:branch',
  UPDATE: 'bot:update',
  ARCHIVE: 'bot:archive',
  UNARCHIVE: 'bot:unarchive',
  DELETE: 'bot:delete',
  GET_DELETION_PREVIEW: 'bot:get-deletion-preview',
  ACTIVATE_WORKSPACE: 'bot:activate-workspace',
  DEACTIVATE_WORKSPACE: 'bot:deactivate-workspace'
} as const

export type BotIpcChannel = (typeof BOT_IPC_CHANNELS)[keyof typeof BOT_IPC_CHANNELS]

/**
 * Approved read-only and analytical tools for Bots.
 * Includes canonical Phase 8 tools and historical legacy aliases for compatibility.
 */
export const APPROVED_BOT_TOOLS = [
  'search_knowledge_base',
  'read_knowledge_source',
  'list_knowledge_sources',
  'search_workspace_files',
  'read_workspace_file',
  'save_report',
  'read_knowledge_base_document',
  'list_knowledge_base_documents',
  'search_project_files',
  'read_project_file',
  'prepare_report'
] as const

export type ApprovedBotTool = (typeof APPROVED_BOT_TOOLS)[number]
export type ToolPermission = ApprovedBotTool
export const APPROVED_TOOL_PERMISSIONS = APPROVED_BOT_TOOLS

/**
 * Valid lifecycle statuses for Bots.
 */
export const BOT_STATUSES = ['active', 'archived'] as const
export type BotStatus = (typeof BOT_STATUSES)[number]

/**
 * Configurable per-Bot response policy governing Knowledge Base usage and general AI behavior.
 */
export const BOT_RESPONSE_POLICIES = [
  'strict_kb_only',
  'balanced_kb_first',
  'general_ai_chat'
] as const
export type BotResponsePolicy = (typeof BOT_RESPONSE_POLICIES)[number]

/**
 * Default response policy applied to newly created and migrated Bots.
 */
export const DEFAULT_BOT_RESPONSE_POLICY: BotResponsePolicy = 'balanced_kb_first'

export interface BotResponsePolicyMetadata {
  readonly id: BotResponsePolicy
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly recommended?: boolean
}

export const BOT_RESPONSE_POLICY_METADATA: Readonly<
  Record<BotResponsePolicy, BotResponsePolicyMetadata>
> = {
  strict_kb_only: {
    id: 'strict_kb_only',
    label: 'Strict Knowledge Base Only',
    shortLabel: 'Strict KB Only',
    description:
      'Answers strictly from retrieved documents in this Knowledge Base and refuses unsupported claims.'
  },
  balanced_kb_first: {
    id: 'balanced_kb_first',
    label: 'Knowledge Base First (Balanced)',
    shortLabel: 'KB First (Balanced)',
    description:
      'Prioritizes Knowledge Base documents first and clearly separates helpful general AI knowledge when needed.',
    recommended: true
  },
  general_ai_chat: {
    id: 'general_ai_chat',
    label: 'General AI Chat',
    shortLabel: 'General AI Chat',
    description:
      'Responds freely as a general assistant while still referencing relevant Knowledge Base documents when helpful.'
  }
}

export const botResponsePolicySchema = z.enum(BOT_RESPONSE_POLICIES, {
  message: 'Response policy must be strict_kb_only, balanced_kb_first, or general_ai_chat.'
})

export function isBotResponsePolicy(value: unknown): value is BotResponsePolicy {
  return typeof value === 'string' && (BOT_RESPONSE_POLICIES as readonly string[]).includes(value)
}

export function resolveBotResponsePolicy(value: unknown): BotResponsePolicy {
  return isBotResponsePolicy(value) ? value : DEFAULT_BOT_RESPONSE_POLICY
}

export function getBotResponsePolicyMeta(policy: BotResponsePolicy): BotResponsePolicyMetadata {
  return BOT_RESPONSE_POLICY_METADATA[policy]
}

// ============================================================================
// Bot-File Access Modes & Connection Roles
// ============================================================================

export const BOT_FILE_ACCESS_MODES = ['all_kb_documents', 'selected_documents'] as const
export type BotFileAccessMode = (typeof BOT_FILE_ACCESS_MODES)[number]
export const DEFAULT_BOT_FILE_ACCESS_MODE: BotFileAccessMode = 'all_kb_documents'

export const botFileAccessModeSchema = z.enum(BOT_FILE_ACCESS_MODES, {
  message: 'File access mode must be all_kb_documents or selected_documents.'
})

export function isBotFileAccessMode(value: unknown): value is BotFileAccessMode {
  return typeof value === 'string' && (BOT_FILE_ACCESS_MODES as readonly string[]).includes(value)
}

export function resolveBotFileAccessMode(value: unknown): BotFileAccessMode {
  return isBotFileAccessMode(value) ? value : DEFAULT_BOT_FILE_ACCESS_MODE
}

export const BOT_FILE_CONNECTION_ROLES = ['standard', 'prioritized'] as const
export type BotFileConnectionRole = (typeof BOT_FILE_CONNECTION_ROLES)[number]
export const DEFAULT_BOT_FILE_CONNECTION_ROLE: BotFileConnectionRole = 'standard'

export const botFileConnectionRoleSchema = z.enum(BOT_FILE_CONNECTION_ROLES, {
  message: 'Connection role must be standard or prioritized.'
})

/**
 * Public, renderer-safe Data Transfer Object representing an AI Bot.
 * Excludes internal database internals, credential references, or vault paths.
 */
export interface BotDto {
  readonly id: string
  readonly knowledgeBaseId: string
  readonly providerConnectionId: string | null
  readonly parentBotId?: string | null
  readonly parentBotNameSnapshot?: string | null
  readonly branchedAt?: number | null
  readonly name: string
  readonly description: string
  readonly systemPrompt: string
  readonly modelId: string
  readonly status: BotStatus
  readonly responsePolicy: BotResponsePolicy
  readonly fileAccessMode?: BotFileAccessMode
  readonly enabledTools: readonly ToolPermission[]
  readonly createdAt: number
  readonly updatedAt: number
}

/**
 * Caller input for creating a new Bot.
 * Note: knowledgeBaseId is deliberately omitted because the authoritative
 * Knowledge Base context is established by the Main process.
 */
export interface CreateBotRequest {
  readonly name: string
  readonly modelId: string
  readonly description?: string
  readonly systemPrompt?: string
  readonly responsePolicy?: BotResponsePolicy
  readonly fileAccessMode?: BotFileAccessMode
  readonly providerConnectionId?: string | null
  readonly enabledTools?: readonly ToolPermission[]
}

/**
 * Caller input for creating an independent child Bot branched from an existing Bot.
 * Note: knowledgeBaseId is deliberately omitted; the Main process resolves it
 * authoritatively from ActiveWorkspaceContext and verifies parentBotId ownership.
 */
export interface BranchBotRequest {
  readonly parentBotId: string
  readonly name: string
  readonly copyFileConnections?: boolean
  readonly modelId?: string
  readonly providerConnectionId?: string | null
}

/**
 * Caller input for updating mutable Bot configuration.
 * Immutable fields (id, knowledgeBaseId, createdAt, status) cannot be altered here.
 * Status transitions (archive / unarchive) are managed as separate operations.
 */
export interface UpdateBotRequest {
  readonly name?: string
  readonly description?: string
  readonly systemPrompt?: string
  readonly responsePolicy?: BotResponsePolicy
  readonly fileAccessMode?: BotFileAccessMode
  readonly providerConnectionId?: string | null
  readonly modelId?: string
  readonly enabledTools?: readonly ToolPermission[]
}

/**
 * Query filter options for listing Bots within a Knowledge Base.
 */
export interface ListBotsRequest {
  readonly status?: BotStatus
}

/**
 * Structured result of a Bot deletion operation.
 */
export interface DeleteBotResultDto {
  readonly success: boolean
  readonly botId: string
}

/**
 * Structured result of a Bot archive / unarchive operation.
 */
export interface ArchiveBotResultDto {
  readonly success: boolean
  readonly bot: BotDto
}

/**
 * Typed Preload bridge interface exposed at window.api.bots.
 */
export interface BotApi {
  list(options?: ListBotsRequest): Promise<readonly BotDto[]>
  get(botId: string): Promise<BotDto | null>
  create(request: CreateBotRequest): Promise<BotDto>
  branch?(request: BranchBotRequest): Promise<BotDto>
  update(botId: string, request: UpdateBotRequest): Promise<BotDto>
  archive(botId: string): Promise<BotDto>
  unarchive(botId: string): Promise<BotDto>
  delete(botId: string): Promise<DeleteBotResultDto>
  getDeletionPreview?(botId: string): Promise<import('./deletion').DeletionPreviewDto>
  activateWorkspace(knowledgeBaseId: string): Promise<KnowledgeBaseDto>
  deactivateWorkspace(): Promise<{ success: boolean }>
}

// ============================================================================
// Zod Validation Schemas
// ============================================================================

/**
 * Validates a canonical RFC 4122 UUIDv4 string.
 */
export const botIdSchema = z
  .string()
  .uuid({ message: 'Invalid Bot ID: must be a valid RFC 4122 UUIDv4.' })

/**
 * Validates enabled tool permissions:
 * - Each tool must be in the approved list.
 * - Duplicate tool entries are strictly rejected.
 */
export const enabledToolsSchema = z
  .array(z.enum(APPROVED_BOT_TOOLS, { message: 'Invalid tool identifier.' }))
  .refine((items) => new Set(items).size === items.length, {
    message: 'Duplicate tool identifiers are not allowed.'
  })

/**
 * Validates Bot creation requests.
 * Enforces strict property rules:
 * - Non-empty trimmed name (1-100 characters).
 * - Non-empty trimmed model ID (1-100 characters).
 * - Max description length of 2000 characters.
 * - Max system prompt length of 10000 characters.
 * - Nullable UUIDv4 provider connection ID.
 * - Prohibits unrecognized fields (e.g. knowledgeBaseId, id, createdAt, status).
 */
export const createBotRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, { message: 'Bot name cannot be blank.' })
      .max(100, { message: 'Bot name cannot exceed 100 characters.' }),
    modelId: z
      .string()
      .trim()
      .min(1, { message: 'Model ID cannot be blank.' })
      .max(200, { message: 'Model ID cannot exceed 200 characters.' })
      .refine((val) => /^[a-zA-Z0-9._:/-]+$/.test(val) && !val.includes('..'), {
        message: 'Model ID contains invalid characters.'
      }),
    description: z
      .string()
      .max(2000, { message: 'Description cannot exceed 2000 characters.' })
      .optional()
      .default(''),
    systemPrompt: z
      .string()
      .max(10000, { message: 'System prompt cannot exceed 10000 characters.' })
      .optional()
      .default(''),
    providerConnectionId: z
      .string()
      .uuid({ message: 'providerConnectionId must be a valid UUIDv4 string.' })
      .nullable()
      .optional()
      .default(null),
    responsePolicy: botResponsePolicySchema.optional().default(DEFAULT_BOT_RESPONSE_POLICY),
    fileAccessMode: botFileAccessModeSchema.optional().default(DEFAULT_BOT_FILE_ACCESS_MODE),
    enabledTools: enabledToolsSchema.optional().default([])
  })
  .strict()

/**
 * Validates Bot branching requests.
 * Requires a valid UUIDv4 parentBotId and valid trimmed child name (1-100 characters).
 * Strictly rejects unrecognized properties (e.g. knowledgeBaseId, id, parentBotNameSnapshot, branchedAt).
 */
export const branchBotRequestSchema = z
  .object({
    parentBotId: botIdSchema,
    name: z
      .string()
      .trim()
      .min(1, { message: 'Bot name cannot be blank.' })
      .max(100, { message: 'Bot name cannot exceed 100 characters.' }),
    copyFileConnections: z.boolean().optional(),
    modelId: z
      .string()
      .trim()
      .min(1, { message: 'Model ID cannot be blank.' })
      .max(200, { message: 'Model ID cannot exceed 200 characters.' })
      .optional(),
    providerConnectionId: z.string().uuid().nullable().optional()
  })
  .strict()

/**
 * Validates Bot update requests.
 * Prohibits mutating immutable identity or lifecycle fields.
 * Requires at least one mutable field to be provided.
 */
export const updateBotRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, { message: 'Bot name cannot be blank.' })
      .max(100, { message: 'Bot name cannot exceed 100 characters.' })
      .optional(),
    description: z
      .string()
      .max(2000, { message: 'Description cannot exceed 2000 characters.' })
      .optional(),
    systemPrompt: z
      .string()
      .max(10000, { message: 'System prompt cannot exceed 10000 characters.' })
      .optional(),
    modelId: z
      .string()
      .trim()
      .min(1, { message: 'Model ID cannot be blank.' })
      .max(200, { message: 'Model ID cannot exceed 200 characters.' })
      .refine((val) => /^[a-zA-Z0-9._:/-]+$/.test(val) && !val.includes('..'), {
        message: 'Model ID contains invalid characters.'
      })
      .optional(),
    providerConnectionId: z
      .string()
      .uuid({ message: 'providerConnectionId must be a valid UUIDv4 string.' })
      .nullable()
      .optional(),
    responsePolicy: botResponsePolicySchema.optional(),
    fileAccessMode: botFileAccessModeSchema.optional(),
    enabledTools: enabledToolsSchema.optional()
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.systemPrompt !== undefined ||
      data.modelId !== undefined ||
      data.providerConnectionId !== undefined ||
      data.responsePolicy !== undefined ||
      data.fileAccessMode !== undefined ||
      data.enabledTools !== undefined,
    { message: 'At least one editable Bot field must be provided for update.' }
  )

/**
 * Validates Bot list filter options.
 */
export const listBotsRequestSchema = z
  .object({
    status: z.enum(BOT_STATUSES).optional()
  })
  .strict()
  .optional()

// ============================================================================
// DTO Conversion & Error Handling
// ============================================================================

/**
 * Pure converter mapping database records or internal Bot entities into public BotDto objects.
 */
export function toBotDto(input: {
  id: string
  knowledgeBaseId?: string
  knowledge_base_id?: string
  providerConnectionId?: string | null
  provider_connection_id?: string | null
  parentBotId?: string | null
  parent_bot_id?: string | null
  parentBotNameSnapshot?: string | null
  parent_bot_name_snapshot?: string | null
  branchedAt?: number | null
  branched_at?: number | null
  name: string
  description?: string
  systemPrompt?: string
  system_prompt?: string
  modelId?: string
  model_id?: string
  status?: string
  responsePolicy?: string
  response_policy?: string
  fileAccessMode?: string
  file_access_mode?: string
  toolPermissions?: readonly string[]
  enabledTools?: readonly string[]
  tool_permissions_json?: string
  createdAt?: number
  created_at?: number
  updatedAt?: number
  updated_at?: number
}): BotDto {
  const kbId = input.knowledgeBaseId ?? input.knowledge_base_id
  if (!kbId) {
    throw new Error('Knowledge Base ID is required to construct BotDto.')
  }

  let tools: ToolPermission[] = []
  if (Array.isArray(input.enabledTools)) {
    tools = [...input.enabledTools] as ToolPermission[]
  } else if (Array.isArray(input.toolPermissions)) {
    tools = [...input.toolPermissions] as ToolPermission[]
  } else if (typeof input.tool_permissions_json === 'string') {
    try {
      const parsed = JSON.parse(input.tool_permissions_json)
      if (Array.isArray(parsed)) {
        tools = parsed as ToolPermission[]
      }
    } catch {
      tools = []
    }
  }

  const status: BotStatus = input.status === 'archived' ? 'archived' : 'active'
  const responsePolicy = resolveBotResponsePolicy(input.responsePolicy ?? input.response_policy)
  const fileAccessMode = resolveBotFileAccessMode(input.fileAccessMode ?? input.file_access_mode)

  return {
    id: input.id,
    knowledgeBaseId: kbId,
    providerConnectionId: input.providerConnectionId ?? input.provider_connection_id ?? null,
    parentBotId: input.parentBotId ?? input.parent_bot_id ?? null,
    parentBotNameSnapshot: input.parentBotNameSnapshot ?? input.parent_bot_name_snapshot ?? null,
    branchedAt: input.branchedAt ?? input.branched_at ?? null,
    name: input.name,
    description: input.description ?? '',
    systemPrompt: input.systemPrompt ?? input.system_prompt ?? '',
    modelId: input.modelId ?? input.model_id ?? '',
    status,
    responsePolicy,
    fileAccessMode,
    enabledTools: Object.freeze(tools),
    createdAt: input.createdAt ?? input.created_at ?? 0,
    updatedAt: input.updatedAt ?? input.updated_at ?? input.createdAt ?? input.created_at ?? 0
  }
}

/**
 * Normalized error class instantiated in Renderer/Preload when Bot bridge calls reject.
 */
export class BotBridgeError extends Error {
  readonly code: string

  constructor(message: string, code = 'BOT_ERROR') {
    super(message)
    this.name = 'BotBridgeError'
    this.code = code
    Object.setPrototypeOf(this, BotBridgeError.prototype)
  }
}
