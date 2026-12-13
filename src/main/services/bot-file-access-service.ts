import type Database from 'better-sqlite3'
import {
  botIdSchema,
  toBotDto,
  type BotFileAccessMode,
  type BotFileConnectionRole
} from '../../shared/bots'
import {
  connectBotFileRequestSchema,
  disconnectBotFileRequestSchema,
  setBotFileAccessModeRequestSchema,
  toBotFileConnectionDto,
  updateBotFileConnectionRoleRequestSchema,
  type BotFileConnectionDto,
  type ConnectBotFileRequest,
  type DisconnectBotFileRequest,
  type DisconnectBotFileResultDto,
  type SetBotFileAccessModeRequest,
  type SetBotFileAccessModeResultDto,
  type UpdateBotFileConnectionRoleRequest
} from '../../shared/bot-files'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import { BotRepository } from '../database/repositories/bot-repository'
import { KnowledgeBaseRepository } from '../database/repositories/knowledge-base-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import {
  RepositoryError,
  ValidationError,
  type Bot,
  type KnowledgeBase,
  type KnowledgeSource
} from '../database/repositories/types'
import { ActiveWorkspaceContext, type SessionId } from './active-workspace-context'

export type BotFileAccessErrorCode =
  | 'NO_ACTIVE_WORKSPACE'
  | 'INVALID_INPUT'
  | 'BOT_NOT_FOUND'
  | 'BOT_ARCHIVED'
  | 'BOT_KB_MISMATCH'
  | 'KB_NOT_FOUND'
  | 'KB_ARCHIVED'
  | 'SOURCE_NOT_FOUND'
  | 'SOURCE_KB_MISMATCH'
  | 'CONNECTION_NOT_FOUND'
  | 'ACCESS_DENIED'
  | 'PERSISTENCE_ERROR'

export class BotFileAccessError extends Error {
  readonly code: BotFileAccessErrorCode

  constructor(message: string, code: BotFileAccessErrorCode = 'PERSISTENCE_ERROR') {
    super(message)
    this.name = 'BotFileAccessError'
    this.code = code
    Object.setPrototypeOf(this, BotFileAccessError.prototype)
  }
}

export interface BotFileAccessResolution {
  readonly bot: Bot
  readonly knowledgeBase: KnowledgeBase
  readonly knowledgeBaseId: string
  readonly fileAccessMode: BotFileAccessMode
  readonly connectedSourceIds: ReadonlySet<string>
  readonly prioritizedSourceIds: ReadonlySet<string>
  /**
   * null => 'all_kb_documents' (every eligible document in bot.knowledgeBaseId is permitted).
   * string[] => 'selected_documents' (strictly constrained to connectedSourceIds; empty array permits zero docs).
   */
  readonly allowedSourceIds: readonly string[] | null
}

export type BotSourceAuthorizationResult =
  | {
      readonly authorized: true
      readonly bot: Bot
      readonly source: KnowledgeSource
      readonly isPrioritized: boolean
    }
  | {
      readonly authorized: false
      readonly bot: Bot
      readonly reason: 'SOURCE_NOT_FOUND' | 'CROSS_KB_DENIED' | 'NOT_CONNECTED'
    }

export interface BotFileAccessServiceDependencies {
  readonly db?: Database.Database
  readonly botRepo?: BotRepository
  readonly kbRepo?: KnowledgeBaseRepository
  readonly sourceRepo?: KnowledgeSourceRepository
  readonly connectionRepo?: BotFileConnectionRepository
  readonly activeContext?: ActiveWorkspaceContext
}

/**
 * Shared Main-process policy engine and management service for Bot-File connections
 * and document access authorization.
 *
 * Security invariants:
 * 1. Never accepts knowledgeBaseId from IPC callers or model tool arguments.
 * 2. Authorizes management operations against ActiveWorkspaceContext + SQLite ownership.
 * 3. Resolves retrieval/read/list/citation authorization strictly from Main-process Bot & connection state.
 */
export class BotFileAccessService {
  private readonly botRepo: BotRepository
  private readonly kbRepo: KnowledgeBaseRepository
  private readonly sourceRepo: KnowledgeSourceRepository
  private readonly connectionRepo: BotFileConnectionRepository
  private readonly activeContext?: ActiveWorkspaceContext
  private readonly db: Database.Database

  constructor(deps: BotFileAccessServiceDependencies) {
    if (!deps || typeof deps !== 'object') {
      throw new BotFileAccessError(
        'Dependencies object is required for BotFileAccessService.',
        'INVALID_INPUT'
      )
    }

    const inferredDb =
      deps.db ??
      (typeof (deps.sourceRepo as { getDatabase?: () => Database.Database } | undefined)
        ?.getDatabase === 'function'
        ? deps.sourceRepo!.getDatabase()
        : undefined) ??
      (typeof (deps.connectionRepo as { getDatabase?: () => Database.Database } | undefined)
        ?.getDatabase === 'function'
        ? deps.connectionRepo!.getDatabase()
        : undefined)

    if (!inferredDb) {
      throw new BotFileAccessError(
        'Database instance is required for BotFileAccessService.',
        'INVALID_INPUT'
      )
    }

    this.db = inferredDb
    this.botRepo = deps.botRepo ?? new BotRepository(inferredDb)
    this.kbRepo = deps.kbRepo ?? new KnowledgeBaseRepository(inferredDb)
    this.sourceRepo = deps.sourceRepo ?? new KnowledgeSourceRepository(inferredDb)
    this.connectionRepo = deps.connectionRepo ?? new BotFileConnectionRepository(inferredDb)
    this.activeContext = deps.activeContext
  }

  /**
   * Authoritatively resolves a Bot's Knowledge Base, file access mode,
   * connected sources, and prioritized sources for RAG and Agent Tools.
   */
  public resolveBotFileAccess(botId: string): BotFileAccessResolution {
    const botParse = botIdSchema.safeParse(botId)
    if (!botParse.success) {
      throw new BotFileAccessError(
        `Invalid Bot ID: '${botId}'. Must be a valid RFC 4122 UUIDv4.`,
        'INVALID_INPUT'
      )
    }

    const bot = this.botRepo.getByIdOnly(botParse.data)
    if (!bot) {
      throw new BotFileAccessError(`Bot with ID '${botId}' not found.`, 'BOT_NOT_FOUND')
    }

    const kb = this.kbRepo.getById(bot.knowledgeBaseId)
    if (!kb) {
      throw new BotFileAccessError(
        `Parent Knowledge Base '${bot.knowledgeBaseId}' for Bot '${bot.id}' was not found.`,
        'KB_NOT_FOUND'
      )
    }

    const connections = this.connectionRepo.listRawByBot(bot.id, bot.knowledgeBaseId)
    const connectedSourceIds = new Set<string>()
    const prioritizedSourceIds = new Set<string>()

    for (const conn of connections) {
      connectedSourceIds.add(conn.sourceId)
      if (conn.connectionRole === 'prioritized') {
        prioritizedSourceIds.add(conn.sourceId)
      }
    }

    const allowedSourceIds =
      bot.fileAccessMode === 'selected_documents' ? Array.from(connectedSourceIds) : null

    return {
      bot,
      knowledgeBase: kb,
      knowledgeBaseId: bot.knowledgeBaseId,
      fileAccessMode: bot.fileAccessMode,
      connectedSourceIds,
      prioritizedSourceIds,
      allowedSourceIds
    }
  }

  /**
   * Authoritatively checks whether a single source is accessible to a specific Bot.
   * Enforces:
   * - Same-KB boundary (never exposes foreign KB documents)
   * - 'selected_documents' explicit connection requirement (never bypassed by direct read or citation)
   */
  public assertSourceAuthorizedForBot(
    botId: string,
    sourceId: string
  ): BotSourceAuthorizationResult {
    const access = this.resolveBotFileAccess(botId)
    const sameKbSource = this.sourceRepo.getById(sourceId, access.knowledgeBaseId)

    if (!sameKbSource) {
      const elsewhere = this.sourceRepo.getById(sourceId)
      if (elsewhere) {
        return {
          authorized: false,
          bot: access.bot,
          reason: 'CROSS_KB_DENIED'
        }
      }
      return {
        authorized: false,
        bot: access.bot,
        reason: 'SOURCE_NOT_FOUND'
      }
    }

    if (access.allowedSourceIds !== null && !access.connectedSourceIds.has(sameKbSource.id)) {
      return {
        authorized: false,
        bot: access.bot,
        reason: 'NOT_CONNECTED'
      }
    }

    return {
      authorized: true,
      bot: access.bot,
      source: sameKbSource,
      isPrioritized: access.prioritizedSourceIds.has(sameKbSource.id)
    }
  }

  /**
   * Lists all Bot-File connections inside the active Knowledge Base resolved in Main.
   */
  public listConnectionsByKnowledgeBase(sessionId: SessionId): BotFileConnectionDto[] {
    const { knowledgeBaseId } = this.requireActiveWorkspace(sessionId, false)

    try {
      return this.connectionRepo
        .listByKnowledgeBase(knowledgeBaseId)
        .map((row) => toBotFileConnectionDto(row))
    } catch (err) {
      throw this.mapRepositoryError(err, 'Failed to list Knowledge Base Bot-File connections.')
    }
  }

  /**
   * Lists all Bot-File connections for a specific Bot inside the active Knowledge Base.
   */
  public listConnectionsForBot(sessionId: SessionId, botId: string): BotFileConnectionDto[] {
    const botParse = botIdSchema.safeParse(botId)
    if (!botParse.success) {
      throw new BotFileAccessError(
        `Invalid Bot ID: ${botParse.error.issues[0].message}`,
        'INVALID_INPUT'
      )
    }

    const { knowledgeBaseId } = this.requireActiveWorkspace(sessionId, false)
    this.requireBotInKnowledgeBase(botParse.data, knowledgeBaseId, false)

    try {
      return this.connectionRepo
        .listByBot(botParse.data, knowledgeBaseId)
        .map((row) => toBotFileConnectionDto(row))
    } catch (err) {
      throw this.mapRepositoryError(err, 'Failed to list Bot-File connections.')
    }
  }

  /**
   * Connects an existing Knowledge Source to a Bot inside the authoritative active Knowledge Base.
   * Rejects missing or cross-KB entities and handles duplicate requests idempotently.
   */
  public connectFile(sessionId: SessionId, request: ConnectBotFileRequest): BotFileConnectionDto {
    const parseResult = connectBotFileRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new BotFileAccessError(`Invalid connect file request: ${msg}`, 'INVALID_INPUT')
    }

    const { botId, sourceId, connectionRole } = parseResult.data
    const { knowledgeBaseId } = this.requireActiveWorkspace(sessionId, true)
    this.requireBotInKnowledgeBase(botId, knowledgeBaseId, true)
    this.requireSourceInKnowledgeBase(sourceId, knowledgeBaseId)

    try {
      const { connection } = this.connectionRepo.connect({
        botId,
        knowledgeBaseId,
        sourceId,
        connectionRole
      })
      return toBotFileConnectionDto(connection)
    } catch (err) {
      throw this.mapRepositoryError(err, 'Failed to connect file to Bot.')
    }
  }

  /**
   * Removes an explicit Bot-File connection inside the active Knowledge Base.
   * Never deletes the underlying Knowledge Source, file, or chunks.
   */
  public disconnectFile(
    sessionId: SessionId,
    request: DisconnectBotFileRequest
  ): DisconnectBotFileResultDto {
    const parseResult = disconnectBotFileRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new BotFileAccessError(`Invalid disconnect file request: ${msg}`, 'INVALID_INPUT')
    }

    const { botId, sourceId } = parseResult.data
    const { knowledgeBaseId } = this.requireActiveWorkspace(sessionId, true)
    this.requireBotInKnowledgeBase(botId, knowledgeBaseId, true)
    this.requireSourceInKnowledgeBase(sourceId, knowledgeBaseId)

    try {
      const disconnected = this.connectionRepo.disconnect(botId, sourceId, knowledgeBaseId)
      return {
        success: true,
        botId,
        sourceId,
        disconnected
      }
    } catch (err) {
      throw this.mapRepositoryError(err, 'Failed to disconnect file from Bot.')
    }
  }

  /**
   * Changes the role ('standard' | 'prioritized') of an existing Bot-File connection.
   */
  public updateConnectionRole(
    sessionId: SessionId,
    request: UpdateBotFileConnectionRoleRequest
  ): BotFileConnectionDto {
    const parseResult = updateBotFileConnectionRoleRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new BotFileAccessError(`Invalid update role request: ${msg}`, 'INVALID_INPUT')
    }

    const { botId, sourceId, connectionRole } = parseResult.data
    const { knowledgeBaseId } = this.requireActiveWorkspace(sessionId, true)
    this.requireBotInKnowledgeBase(botId, knowledgeBaseId, true)
    this.requireSourceInKnowledgeBase(sourceId, knowledgeBaseId)

    try {
      const updated = this.connectionRepo.updateRole(
        botId,
        sourceId,
        knowledgeBaseId,
        connectionRole as BotFileConnectionRole
      )
      if (!updated) {
        throw new BotFileAccessError(
          `Bot '${botId}' is not connected to knowledge source '${sourceId}'.`,
          'CONNECTION_NOT_FOUND'
        )
      }
      return toBotFileConnectionDto(updated)
    } catch (err) {
      throw this.mapRepositoryError(err, 'Failed to update Bot-File connection role.')
    }
  }

  /**
   * Updates a Bot's file_access_mode ('all_kb_documents' | 'selected_documents').
   */
  public setFileAccessMode(
    sessionId: SessionId,
    request: SetBotFileAccessModeRequest
  ): SetBotFileAccessModeResultDto {
    const parseResult = setBotFileAccessModeRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new BotFileAccessError(`Invalid access mode request: ${msg}`, 'INVALID_INPUT')
    }

    const { botId, fileAccessMode } = parseResult.data
    const { knowledgeBaseId } = this.requireActiveWorkspace(sessionId, true)
    this.requireBotInKnowledgeBase(botId, knowledgeBaseId, true)

    try {
      const updated = this.db.transaction(() =>
        this.botRepo.update(botId, knowledgeBaseId, { fileAccessMode })
      )()
      if (!updated) {
        throw new BotFileAccessError(`Bot with ID '${botId}' not found.`, 'BOT_NOT_FOUND')
      }
      return {
        bot: toBotDto(updated)
      }
    } catch (err) {
      throw this.mapRepositoryError(err, 'Failed to update Bot file access mode.')
    }
  }

  private requireActiveWorkspace(
    sessionId: SessionId,
    rejectArchivedKb: boolean
  ): { readonly knowledgeBaseId: string; readonly kb: KnowledgeBase } {
    if (!this.activeContext) {
      throw new BotFileAccessError(
        'ActiveWorkspaceContext is required for workspace-scoped operations.',
        'NO_ACTIVE_WORKSPACE'
      )
    }

    let kbId: string
    try {
      kbId = this.activeContext.getActiveWorkspaceId(sessionId)
    } catch (err) {
      const code = (err as { code?: string })?.code
      if (code === 'ARCHIVED_WORKSPACE') {
        throw new BotFileAccessError(
          err instanceof Error ? err.message : 'Active Knowledge Base is archived.',
          'KB_ARCHIVED'
        )
      }
      if (code === 'KB_NOT_FOUND') {
        throw new BotFileAccessError(
          err instanceof Error ? err.message : 'Active Knowledge Base not found.',
          'KB_NOT_FOUND'
        )
      }
      throw new BotFileAccessError(
        err instanceof Error ? err.message : 'No active Knowledge Base selected.',
        'NO_ACTIVE_WORKSPACE'
      )
    }

    const kb = this.kbRepo.getById(kbId)
    if (!kb) {
      throw new BotFileAccessError(`Knowledge Base '${kbId}' does not exist.`, 'KB_NOT_FOUND')
    }
    if (rejectArchivedKb && kb.archived_at !== null) {
      throw new BotFileAccessError(
        `Knowledge Base '${kb.name}' is archived and read-only.`,
        'KB_ARCHIVED'
      )
    }

    return { knowledgeBaseId: kb.id, kb }
  }

  private requireBotInKnowledgeBase(
    botId: string,
    knowledgeBaseId: string,
    rejectArchivedBot: boolean
  ): Bot {
    const bot = this.botRepo.getById(botId, knowledgeBaseId)
    if (!bot) {
      const elsewhere = this.botRepo.getByIdOnly(botId)
      if (elsewhere) {
        throw new BotFileAccessError(
          `Bot '${botId}' belongs to a different Knowledge Base.`,
          'BOT_KB_MISMATCH'
        )
      }
      throw new BotFileAccessError(`Bot with ID '${botId}' not found.`, 'BOT_NOT_FOUND')
    }

    if (rejectArchivedBot && bot.status === 'archived') {
      throw new BotFileAccessError(
        `Bot '${bot.name}' is archived and cannot modify file access configuration.`,
        'BOT_ARCHIVED'
      )
    }

    return bot
  }

  private requireSourceInKnowledgeBase(sourceId: string, knowledgeBaseId: string): KnowledgeSource {
    const source = this.sourceRepo.getById(sourceId, knowledgeBaseId)
    if (!source) {
      const elsewhere = this.sourceRepo.getById(sourceId)
      if (elsewhere) {
        throw new BotFileAccessError(
          `Knowledge source '${sourceId}' belongs to a different Knowledge Base.`,
          'SOURCE_KB_MISMATCH'
        )
      }
      throw new BotFileAccessError(
        `Knowledge source '${sourceId}' was not found in the active Knowledge Base.`,
        'SOURCE_NOT_FOUND'
      )
    }
    return source
  }

  private mapRepositoryError(err: unknown, fallbackMessage: string): BotFileAccessError {
    if (err instanceof BotFileAccessError) {
      return err
    }
    if (err instanceof ValidationError) {
      return new BotFileAccessError(err.message, 'INVALID_INPUT')
    }
    if (err instanceof RepositoryError) {
      return new BotFileAccessError(err.message, 'PERSISTENCE_ERROR')
    }
    return new BotFileAccessError(
      err instanceof Error ? err.message : fallbackMessage,
      'PERSISTENCE_ERROR'
    )
  }
}

export function createBotFileAccessServiceFromSourceRepo(
  sourceRepo: KnowledgeSourceRepository
): BotFileAccessService | null {
  const db =
    typeof (sourceRepo as { getDatabase?: () => Database.Database }).getDatabase === 'function'
      ? sourceRepo.getDatabase()
      : null
  return db ? new BotFileAccessService({ db, sourceRepo }) : null
}
