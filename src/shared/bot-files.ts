import { z } from 'zod'
import {
  botIdSchema,
  botFileAccessModeSchema,
  botFileConnectionRoleSchema,
  DEFAULT_BOT_FILE_CONNECTION_ROLE,
  type BotDto,
  type BotFileAccessMode,
  type BotFileConnectionRole
} from './bots'
import { sourceIdSchema } from './knowledge-documents'

/**
 * Shared IPC channels for Bot-File connection and access mode management.
 */
export const BOT_FILE_IPC_CHANNELS = {
  LIST_BY_KB: 'bot-file:list-by-kb',
  LIST_BY_BOT: 'bot-file:list-by-bot',
  CONNECT: 'bot-file:connect',
  DISCONNECT: 'bot-file:disconnect',
  UPDATE_ROLE: 'bot-file:update-role',
  SET_ACCESS_MODE: 'bot-file:set-access-mode'
} as const

export type BotFileIpcChannel = (typeof BOT_FILE_IPC_CHANNELS)[keyof typeof BOT_FILE_IPC_CHANNELS]

/**
 * Renderer-safe source summary nested within a BotFileConnectionDto.
 * Explicitly excludes local filesystem paths and internal hash/error metadata.
 */
export interface BotFileSourceSummaryDto {
  readonly id: string
  readonly originalFileName: string
  readonly fileType: string
  readonly indexingStatus: string
  readonly chunkCount: number
}

/**
 * Renderer-safe Data Transfer Object representing a single Bot-File relationship.
 */
export interface BotFileConnectionDto {
  readonly id: string
  readonly botId: string
  readonly knowledgeBaseId: string
  readonly sourceId: string
  readonly connectionRole: BotFileConnectionRole
  readonly createdAt: number
  readonly source?: BotFileSourceSummaryDto
}

export interface ListBotFileConnectionsByBotRequest {
  readonly botId: string
}

export interface ConnectBotFileRequest {
  readonly botId: string
  readonly sourceId: string
  readonly connectionRole?: BotFileConnectionRole
}

export interface DisconnectBotFileRequest {
  readonly botId: string
  readonly sourceId: string
}

export interface UpdateBotFileConnectionRoleRequest {
  readonly botId: string
  readonly sourceId: string
  readonly connectionRole: BotFileConnectionRole
}

export interface SetBotFileAccessModeRequest {
  readonly botId: string
  readonly fileAccessMode: BotFileAccessMode
}

export interface DisconnectBotFileResultDto {
  readonly success: boolean
  readonly botId: string
  readonly sourceId: string
  readonly disconnected: boolean
}

export interface SetBotFileAccessModeResultDto {
  readonly bot: BotDto
}

export const listBotFileConnectionsByBotRequestSchema = z
  .object({
    botId: botIdSchema
  })
  .strict()

export const connectBotFileRequestSchema = z
  .object({
    botId: botIdSchema,
    sourceId: sourceIdSchema,
    connectionRole: botFileConnectionRoleSchema.optional()
  })
  .strict()

export const disconnectBotFileRequestSchema = z
  .object({
    botId: botIdSchema,
    sourceId: sourceIdSchema
  })
  .strict()

export const updateBotFileConnectionRoleRequestSchema = z
  .object({
    botId: botIdSchema,
    sourceId: sourceIdSchema,
    connectionRole: botFileConnectionRoleSchema
  })
  .strict()

export const setBotFileAccessModeRequestSchema = z
  .object({
    botId: botIdSchema,
    fileAccessMode: botFileAccessModeSchema
  })
  .strict()

/**
 * Pure mapper constructing a sanitized BotFileConnectionDto from repository/database fields.
 */
export function toBotFileConnectionDto(input: {
  id: string
  botId?: string
  bot_id?: string
  knowledgeBaseId?: string
  knowledge_base_id?: string
  sourceId?: string
  source_id?: string
  connectionRole?: string
  connection_role?: string
  createdAt?: number
  created_at?: number
  source?: {
    id: string
    originalFileName?: string
    original_file_name?: string
    fileType?: string
    file_type?: string
    indexingStatus?: string
    indexing_status?: string
    chunkCount?: number
    chunk_count?: number
  }
}): BotFileConnectionDto {
  const botId = input.botId ?? input.bot_id
  const knowledgeBaseId = input.knowledgeBaseId ?? input.knowledge_base_id
  const sourceId = input.sourceId ?? input.source_id

  if (!botId || !knowledgeBaseId || !sourceId) {
    throw new Error('botId, knowledgeBaseId, and sourceId are required for BotFileConnectionDto.')
  }

  const rawRole = input.connectionRole ?? input.connection_role
  const connectionRole: BotFileConnectionRole =
    rawRole === 'prioritized' ? 'prioritized' : DEFAULT_BOT_FILE_CONNECTION_ROLE

  const dto: BotFileConnectionDto = {
    id: input.id,
    botId,
    knowledgeBaseId,
    sourceId,
    connectionRole,
    createdAt: input.createdAt ?? input.created_at ?? 0,
    ...(input.source
      ? {
          source: {
            id: input.source.id,
            originalFileName:
              input.source.originalFileName ?? input.source.original_file_name ?? '',
            fileType: input.source.fileType ?? input.source.file_type ?? 'txt',
            indexingStatus:
              input.source.indexingStatus ?? input.source.indexing_status ?? 'pending',
            chunkCount: Number(input.source.chunkCount ?? input.source.chunk_count ?? 0)
          }
        }
      : {})
  }

  return dto
}

/**
 * Normalized error class thrown by the Bot Files Preload bridge.
 */
export class BotFileBridgeError extends Error {
  readonly code: string

  constructor(message: string, code = 'BOT_FILE_ERROR') {
    super(message)
    this.name = 'BotFileBridgeError'
    this.code = code
    Object.setPrototypeOf(this, BotFileBridgeError.prototype)
  }
}

/**
 * Typed Preload bridge interface exposed at window.api.botFiles.
 */
export interface BotFileApi {
  listByKnowledgeBase(): Promise<readonly BotFileConnectionDto[]>
  listByBot(botId: string): Promise<readonly BotFileConnectionDto[]>
  connect(request: ConnectBotFileRequest): Promise<BotFileConnectionDto>
  disconnect(request: DisconnectBotFileRequest): Promise<DisconnectBotFileResultDto>
  updateRole(request: UpdateBotFileConnectionRoleRequest): Promise<BotFileConnectionDto>
  setAccessMode(request: SetBotFileAccessModeRequest): Promise<SetBotFileAccessModeResultDto>
}
