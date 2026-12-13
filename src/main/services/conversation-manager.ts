import type Database from 'better-sqlite3'
import {
  type ConversationDto,
  type ConversationSegmentDto,
  type BotConversationWorkspaceDto,
  type ClearConversationPreviewDto,
  type ClearConversationResultDto,
  type ConversationBranchDto,
  type ConversationBranchWorkspaceDto,
  type CreateBranchRequest,
  type DeleteBranchPreviewDto,
  type DeleteBranchRequest,
  type DeleteBranchResultDto,
  type MessageDto,
  type OpenBranchRequest,
  type RenameBranchRequest,
  type CreateConversationRequest,
  type ListConversationsRequest,
  type DeleteConversationResultDto,
  type ResolveCitationRequest,
  type ResolvedCitationTargetDto,
  branchIdSchema,
  createBranchRequestSchema,
  openBranchRequestSchema,
  renameBranchRequestSchema,
  getBranchDeletionPreviewRequestSchema,
  deleteBranchRequestSchema,
  createConversationRequestSchema,
  conversationTitleSchema,
  conversationIdSchema,
  orderMessagesRespectingSegments
} from '../../shared/conversations'
import { isSupportedDocumentFormat } from '../../shared/knowledge-documents'
import { extractChunkLocationMetadata } from '../../shared/citation-location'
import { botIdSchema } from '../../shared/bots'
import { idSchema, RepositoryError, ValidationError } from '../database/repositories/types'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { ConversationBranchRepository } from '../database/repositories/conversation-branch-repository'
import { MessageRepository } from '../database/repositories/message-repository'
import { BotRepository } from '../database/repositories/bot-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import {
  BotFileAccessService,
  createBotFileAccessServiceFromSourceRepo
} from './bot-file-access-service'
import {
  ConversationTimelineError,
  ConversationTimelineResolver
} from './conversation-timeline-resolver'
import { ActiveWorkspaceContext, type SessionId } from './active-workspace-context'

export type ConversationManagerErrorCode =
  | 'NO_ACTIVE_WORKSPACE'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONVERSATION_ARCHIVED'
  | 'BRANCH_NOT_FOUND'
  | 'BRANCH_CONVERSATION_MISMATCH'
  | 'FORK_MESSAGE_INVALID'
  | 'INVALID_LINEAGE'
  | 'BOT_NOT_FOUND'
  | 'BOT_MISMATCH'
  | 'BOT_ARCHIVED'
  | 'MESSAGE_NOT_FOUND'
  | 'CITATION_NOT_FOUND'
  | 'CITATION_SOURCE_UNAVAILABLE'
  | 'CITATION_CHUNK_UNAVAILABLE'
  | 'OPERATION_BLOCKED'
  | 'INVALID_INPUT'
  | 'PERSISTENCE_ERROR'
  | 'INTERNAL_ERROR'

export class ConversationManagerError extends Error {
  readonly code: ConversationManagerErrorCode

  constructor(message: string, code: ConversationManagerErrorCode = 'INTERNAL_ERROR') {
    super(message)
    this.name = 'ConversationManagerError'
    this.code = code
    Object.setPrototypeOf(this, ConversationManagerError.prototype)
  }
}

export interface ConversationManagerServiceOptions {
  readonly conversationRepo?: ConversationRepository
  readonly branchRepo?: ConversationBranchRepository
  readonly messageRepo?: MessageRepository
  readonly botRepo?: BotRepository
  readonly sourceRepo?: KnowledgeSourceRepository
  readonly fileAccessService?: BotFileAccessService
  readonly timelineResolver?: ConversationTimelineResolver
  readonly activeContext?: ActiveWorkspaceContext
  readonly db?: Database.Database
}

/**
 * Main-process service managing the lifecycle, retrieval, and access control
 * of conversations and messages within the active Knowledge Base and parent Bot boundary.
 *
 * Security Invariants:
 * 1. Derives authoritative Knowledge Base ID strictly from ActiveWorkspaceContext (never trusted from caller).
 * 2. Cross-KB conversation access or listing is blocked.
 * 3. Bot ownership within active KB is strictly verified before creating or listing threads.
 * 4. Archived parent Bots cannot have new conversations created.
 * 5. Archived conversations cannot be renamed.
 */
export class ConversationManagerService {
  private readonly conversationRepo: ConversationRepository
  private readonly branchRepo: ConversationBranchRepository | null
  private readonly messageRepo: MessageRepository
  private readonly botRepo: BotRepository
  private readonly sourceRepo?: KnowledgeSourceRepository
  private readonly fileAccessService: BotFileAccessService | null
  private readonly timelineResolver: ConversationTimelineResolver | null
  private readonly activeContext?: ActiveWorkspaceContext
  private readonly db?: Database.Database

  constructor(options: ConversationManagerServiceOptions) {
    if (!options || typeof options !== 'object') {
      throw new ConversationManagerError(
        'Options object is required for ConversationManagerService.',
        'INVALID_INPUT'
      )
    }

    this.db = options.db
    if (options.db) {
      this.conversationRepo = options.conversationRepo ?? new ConversationRepository(options.db)
      this.messageRepo = options.messageRepo ?? new MessageRepository(options.db)
      this.botRepo = options.botRepo ?? new BotRepository(options.db)
      this.sourceRepo = options.sourceRepo ?? new KnowledgeSourceRepository(options.db)
    } else {
      if (!options.conversationRepo) {
        throw new ConversationManagerError(
          'ConversationRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!options.messageRepo) {
        throw new ConversationManagerError(
          'MessageRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!options.botRepo) {
        throw new ConversationManagerError(
          'BotRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      this.conversationRepo = options.conversationRepo
      this.messageRepo = options.messageRepo
      this.botRepo = options.botRepo
      this.sourceRepo = options.sourceRepo
    }

    if (options.fileAccessService) {
      this.fileAccessService = options.fileAccessService
    } else if (options.db) {
      this.fileAccessService = new BotFileAccessService({
        db: options.db,
        botRepo: this.botRepo,
        sourceRepo: this.sourceRepo
      })
    } else if (this.sourceRepo) {
      this.fileAccessService = createBotFileAccessServiceFromSourceRepo(this.sourceRepo)
    } else {
      this.fileAccessService = null
    }

    this.activeContext = options.activeContext
    const inferredDb =
      options.db ??
      (this.conversationRepo as unknown as { db?: Database.Database })?.db ??
      (this.messageRepo as unknown as { db?: Database.Database })?.db
    this.branchRepo =
      options.branchRepo ?? (inferredDb ? new ConversationBranchRepository(inferredDb) : null)
    this.timelineResolver =
      options.timelineResolver ??
      (inferredDb ? new ConversationTimelineResolver(inferredDb) : null)
  }

  /**
   * Resolves the authoritative active Knowledge Base ID for the caller session.
   * Throws NO_ACTIVE_WORKSPACE if not active.
   */
  public getActiveKnowledgeBaseId(sessionId: SessionId): string {
    if (!this.activeContext) {
      throw new ConversationManagerError(
        'ActiveWorkspaceContext is required to resolve session workspace.',
        'NO_ACTIVE_WORKSPACE'
      )
    }
    try {
      return this.activeContext.getActiveWorkspaceId(sessionId)
    } catch {
      throw new ConversationManagerError(
        'No active Knowledge Base workspace found for this session.',
        'NO_ACTIVE_WORKSPACE'
      )
    }
  }

  /**
   * Creates a new conversation thread scoped to a Bot in the active Knowledge Base.
   */
  public createConversation(
    sessionId: SessionId,
    request: CreateConversationRequest
  ): ConversationDto {
    const parseResult = createConversationRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join('; ')
      throw new ConversationManagerError(
        `Invalid create conversation payload: ${msg}`,
        'INVALID_INPUT'
      )
    }
    const validated = parseResult.data

    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const bot = this.botRepo.getById(validated.botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Bot with ID '${validated.botId}' does not exist in the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    if (bot.status === 'archived') {
      throw new ConversationManagerError(
        `Cannot create conversation: Bot '${bot.name}' is archived.`,
        'BOT_ARCHIVED'
      )
    }

    try {
      return this.conversationRepo.getOrCreate({
        botId: validated.botId,
        knowledgeBaseId: activeKbId,
        title: validated.title
      })
    } catch (err) {
      if (err instanceof ValidationError) {
        throw new ConversationManagerError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationManagerError(
        `Failed to create conversation: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Retrieves the single canonical conversation for a Bot in the active Knowledge Base.
   * Returns null if no conversation exists for the Bot.
   */
  public getConversationForBot(sessionId: SessionId, botId: string): ConversationDto | null {
    const botIdParse = idSchema.safeParse(botId)
    if (!botIdParse.success) {
      throw new ConversationManagerError(
        `Invalid botId: ${botIdParse.error.issues[0].message}`,
        'INVALID_INPUT'
      )
    }
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)
    const bot = this.botRepo.getById(botIdParse.data, activeKbId)
    if (!bot) {
      return null
    }
    return this.conversationRepo.getByBotId(botIdParse.data, activeKbId)
  }

  /**
   * Opens the canonical conversation workspace (conversation, historical segments, and messages)
   * strictly scoped to the selected Bot within the caller session's active Knowledge Base.
   *
   * - Never accepts knowledgeBaseId or conversationId overrides from the client.
   * - Normal path: returns the existing canonical conversation without mutations.
   * - Controlled invariant recovery: if an active Bot unexpectedly lacks a conversation row,
   *   recovers atomically in Main process (archived Bots fail safely without mutation).
   */
  public openBotConversation(sessionId: SessionId, botId: string): BotConversationWorkspaceDto {
    const botIdParse = botIdSchema.safeParse(botId)
    if (!botIdParse.success) {
      throw new ConversationManagerError(
        `Invalid botId: ${botIdParse.error.issues[0].message}`,
        'INVALID_INPUT'
      )
    }
    const validatedBotId = botIdParse.data
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const bot = this.botRepo.getById(validatedBotId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Bot with ID '${validatedBotId}' was not found in the active Knowledge Base.`,
        'BOT_NOT_FOUND'
      )
    }

    let conversation = this.conversationRepo.getByBotId(bot.id, activeKbId)
    let recoveredFromMissingInvariant = false

    if (!conversation) {
      if (bot.status === 'archived') {
        throw new ConversationManagerError(
          `Canonical conversation for archived Bot '${bot.name}' is unavailable.`,
          'CONVERSATION_NOT_FOUND'
        )
      }

      console.warn(
        `[CONVERSATION_INVARIANT_RECOVERY] Restoring missing canonical conversation for active Bot '${bot.id}' in Main process.`
      )
      try {
        conversation = this.conversationRepo.getOrCreate({
          botId: bot.id,
          knowledgeBaseId: activeKbId,
          title: `${bot.name} Conversation`
        })
        recoveredFromMissingInvariant = true
      } catch (err) {
        throw new ConversationManagerError(
          `Failed to recover canonical conversation for Bot '${bot.id}': ${err instanceof Error ? err.message : String(err)}`,
          'PERSISTENCE_ERROR'
        )
      }
    }

    try {
      const segments = this.conversationRepo.getSegments(conversation.id)
      const rawMessages = this.messageRepo.listByConversation(conversation.id, bot.id, activeKbId, {
        limit: 10000
      })
      const messages = orderMessagesRespectingSegments(rawMessages, segments)
      const branches = this.branchRepo
        ? this.branchRepo.listByConversation(conversation.id, bot.id, activeKbId)
        : []

      return {
        conversation,
        segments,
        branches,
        messages,
        ...(recoveredFromMissingInvariant ? { recoveredFromMissingInvariant: true } : {})
      }
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      throw new ConversationManagerError(
        `Failed to load conversation workspace: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Computes non-destructive preview metrics before clearing a Bot's canonical conversation.
   */
  public getClearPreview(
    sessionId: SessionId,
    conversationId: string,
    activeLocks?: { readonly isGenerating?: boolean; readonly isDeleting?: boolean }
  ): ClearConversationPreviewDto {
    this.assertValidUuid(conversationId, 'Conversation')
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    const bot = this.botRepo.getById(conversation.botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Parent Bot of conversation '${conversationId}' does not belong to the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    const stats = this.conversationRepo.getClearPreviewStats(conversation.id, bot.id, activeKbId)
    if (!stats) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    let isBlocked = false
    let blockReason: string | undefined

    if (activeLocks?.isGenerating) {
      isBlocked = true
      blockReason = 'Stop active generation before clearing this conversation.'
    } else if (activeLocks?.isDeleting) {
      isBlocked = true
      blockReason = 'A conversation operation is already in progress.'
    } else if (stats.activeAgentRunCount > 0) {
      isBlocked = true
      blockReason = 'Stop the active Agent Task before clearing this conversation.'
    } else if (bot.status === 'archived') {
      isBlocked = true
      blockReason = 'Cannot clear conversation history while this Bot is archived.'
    } else if (conversation.archivedAt !== null) {
      isBlocked = true
      blockReason = 'Cannot clear an archived conversation.'
    }

    return {
      conversationId: conversation.id,
      conversationTitle: conversation.title,
      botId: bot.id,
      botName: bot.name,
      messageCount: stats.messageCount,
      segmentCount: stats.segmentCount,
      branchCount: stats.branchCount,
      branchMessageCount: stats.branchMessageCount,
      agentRunCount: stats.agentRunCount,
      toolEventCount: stats.toolEventCount,
      isBlocked,
      ...(blockReason ? { blockReason } : {})
    }
  }

  /**
   * Atomically clears all messages and resets historical segment metadata for a canonical
   * conversation while retaining the conversation identity and preserving Agent Task audit logs.
   */
  public clearConversation(
    sessionId: SessionId,
    conversationId: string
  ): ClearConversationResultDto {
    this.assertValidUuid(conversationId, 'Conversation')
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    const bot = this.botRepo.getById(conversation.botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Parent Bot of conversation '${conversationId}' does not belong to the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    if (bot.status === 'archived') {
      throw new ConversationManagerError(
        `Cannot clear conversation: Bot '${bot.name}' is archived.`,
        'BOT_ARCHIVED'
      )
    }

    if (conversation.archivedAt !== null) {
      throw new ConversationManagerError(
        `Cannot clear conversation '${conversation.title}': conversation is archived.`,
        'CONVERSATION_ARCHIVED'
      )
    }

    try {
      const result = this.conversationRepo.clearConversation(conversation.id, bot.id, activeKbId)
      if (!result) {
        throw new ConversationManagerError(
          `Conversation with ID '${conversationId}' was not found.`,
          'CONVERSATION_NOT_FOUND'
        )
      }
      return result
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      if (err instanceof RepositoryError && err.message.toLowerCase().includes('active')) {
        throw new ConversationManagerError(err.message, 'OPERATION_BLOCKED')
      }
      throw new ConversationManagerError(
        `Failed to clear conversation: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Retrieves all historical conversation segments for a conversation in the active Knowledge Base.
   */
  public getSegments(sessionId: SessionId, conversationId: string): ConversationSegmentDto[] {
    const convIdParse = idSchema.safeParse(conversationId)
    if (!convIdParse.success) {
      throw new ConversationManagerError(
        `Invalid conversationId: ${convIdParse.error.issues[0].message}`,
        'INVALID_INPUT'
      )
    }
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)
    const conv = this.conversationRepo.getByIdOnly(convIdParse.data)
    if (!conv || conv.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' does not exist in the active Knowledge Base.`,
        'CONVERSATION_NOT_FOUND'
      )
    }
    return this.conversationRepo.getSegments(convIdParse.data)
  }

  /**
   * Lists conversations belonging to a Bot in the active Knowledge Base.
   */
  public listConversations(
    sessionId: SessionId,
    request: ListConversationsRequest & { limit?: number; offset?: number }
  ): ConversationDto[] {
    if (!request?.botId) {
      throw new ConversationManagerError(
        'botId is required to list conversations.',
        'INVALID_INPUT'
      )
    }

    const botIdParse = idSchema.safeParse(request.botId)
    if (!botIdParse.success) {
      throw new ConversationManagerError(
        `Invalid botId: ${botIdParse.error.issues[0].message}`,
        'INVALID_INPUT'
      )
    }
    const botId = botIdParse.data

    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const bot = this.botRepo.getById(botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Bot with ID '${botId}' does not exist in the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    try {
      return this.conversationRepo.listByBot(botId, activeKbId, {
        includeArchived: request.includeArchived,
        limit: request.limit,
        offset: request.offset
      })
    } catch (err) {
      throw new ConversationManagerError(
        `Failed to list conversations: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Retrieves a single conversation by ID, strictly enforcing active Knowledge Base ownership.
   */
  public getConversation(sessionId: SessionId, conversationId: string): ConversationDto {
    this.assertValidUuid(conversationId, 'Conversation')
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    const bot = this.botRepo.getById(conversation.botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Parent Bot of conversation '${conversationId}' does not belong to the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    return conversation
  }

  /**
   * Loads message history for a conversation in chronological order.
   */
  public getMessages(
    sessionId: SessionId,
    conversationId: string,
    options?: { branchId?: string | null; limit?: number; offset?: number }
  ): MessageDto[] {
    this.assertValidUuid(conversationId, 'Conversation')
    if (options?.branchId !== undefined && options.branchId !== null) {
      const branchParse = branchIdSchema.safeParse(options.branchId)
      if (!branchParse.success) {
        throw new ConversationManagerError(
          `Invalid Branch ID: '${options.branchId}'.`,
          'INVALID_INPUT'
        )
      }
    }
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    const bot = this.botRepo.getById(conversation.botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Parent Bot of conversation '${conversationId}' does not belong to the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    try {
      if (this.timelineResolver && options?.branchId) {
        const timeline = this.timelineResolver.resolveEffectiveTimeline(
          conversationId,
          options.branchId
        )
        const offset = Math.max(0, options.offset ?? 0)
        const limit =
          options.limit !== undefined ? Math.max(1, Math.min(options.limit, 10000)) : 10000
        return timeline.slice(offset, offset + limit)
      }
      return this.messageRepo.listByConversation(conversationId, conversation.botId, activeKbId, options)
    } catch (err) {
      if (err instanceof ConversationTimelineError) {
        throw new ConversationManagerError(err.message, err.code)
      }
      if (err instanceof ValidationError) {
        throw new ConversationManagerError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationManagerError(
        `Failed to load conversation messages: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Lists all branches inside a Bot's canonical conversation in the active Knowledge Base.
   */
  public listBranches(sessionId: SessionId, conversationId: string): ConversationBranchDto[] {
    this.assertValidUuid(conversationId, 'Conversation')
    const { conversation, bot, activeKbId } = this.requireActiveOwnedConversation(
      sessionId,
      conversationId
    )
    if (!this.branchRepo) {
      return []
    }
    try {
      return this.branchRepo.listByConversation(conversation.id, bot.id, activeKbId)
    } catch (err) {
      if (err instanceof ValidationError) {
        throw new ConversationManagerError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationManagerError(
        `Failed to list conversation branches: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Creates an independent conversation branch from a persisted message in the active parent timeline.
   */
  public createBranch(
    sessionId: SessionId,
    request: CreateBranchRequest
  ): ConversationBranchDto {
    const parseResult = createBranchRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join('; ')
      throw new ConversationManagerError(`Invalid create branch payload: ${msg}`, 'INVALID_INPUT')
    }
    const validated = parseResult.data
    const { conversation, bot, activeKbId } = this.requireActiveOwnedConversation(
      sessionId,
      validated.conversationId
    )

    if (bot.status === 'archived') {
      throw new ConversationManagerError(
        `Cannot create branch: Bot '${bot.name}' is archived.`,
        'BOT_ARCHIVED'
      )
    }
    if (conversation.archivedAt !== null) {
      throw new ConversationManagerError(
        `Cannot create branch: conversation '${conversation.title}' is archived.`,
        'CONVERSATION_ARCHIVED'
      )
    }
    if (!this.branchRepo || !this.timelineResolver) {
      throw new ConversationManagerError(
        'Database connection is required to create conversation branches.',
        'INTERNAL_ERROR'
      )
    }

    try {
      const forkMessage = this.timelineResolver.assertValidBranchFork(
        conversation.id,
        validated.parentBranchId ?? null,
        validated.forkMessageId
      )

      return this.branchRepo.create({
        conversationId: conversation.id,
        botId: bot.id,
        knowledgeBaseId: activeKbId,
        parentBranchId: validated.parentBranchId ?? null,
        forkMessageId: forkMessage.id,
        forkMessageCreatedAt: forkMessage.createdAt,
        title: validated.title
      })
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      if (err instanceof ConversationTimelineError) {
        throw new ConversationManagerError(err.message, err.code)
      }
      if (err instanceof ValidationError) {
        throw new ConversationManagerError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationManagerError(
        `Failed to create conversation branch: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Opens either the canonical Main Trunk (branchId = null) or a branch,
   * returning its resolved effective timeline without duplicating shared message prefixes.
   */
  public openBranch(
    sessionId: SessionId,
    request: OpenBranchRequest
  ): ConversationBranchWorkspaceDto {
    const parseResult = openBranchRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join('; ')
      throw new ConversationManagerError(`Invalid open branch payload: ${msg}`, 'INVALID_INPUT')
    }
    const validated = parseResult.data
    const { conversation, bot, activeKbId } = this.requireActiveOwnedConversation(
      sessionId,
      validated.conversationId
    )
    if (!this.branchRepo || !this.timelineResolver) {
      throw new ConversationManagerError(
        'Database connection is required to open conversation branches.',
        'INTERNAL_ERROR'
      )
    }

    try {
      const targetBranchId = validated.branchId ?? null
      let activeBranch: ConversationBranchDto | null = null
      if (targetBranchId) {
        activeBranch = this.branchRepo.getById(targetBranchId, conversation.id)
        if (!activeBranch) {
          throw new ConversationManagerError(
            `Conversation branch '${targetBranchId}' was not found.`,
            'BRANCH_NOT_FOUND'
          )
        }
      }

      const segments = this.conversationRepo.getSegments(conversation.id)
      const branches = this.branchRepo.listByConversation(conversation.id, bot.id, activeKbId)
      const messages = this.timelineResolver.resolveEffectiveTimeline(
        conversation.id,
        targetBranchId
      )

      return {
        conversation,
        segments,
        branches,
        activeBranch,
        messages
      }
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      if (err instanceof ConversationTimelineError) {
        throw new ConversationManagerError(err.message, err.code)
      }
      throw new ConversationManagerError(
        `Failed to open conversation branch: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Renames a conversation branch without altering lineage or messages.
   */
  public renameBranch(sessionId: SessionId, request: RenameBranchRequest): ConversationBranchDto {
    const parseResult = renameBranchRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join('; ')
      throw new ConversationManagerError(`Invalid rename branch payload: ${msg}`, 'INVALID_INPUT')
    }
    const validated = parseResult.data
    const { conversation, bot } = this.requireActiveOwnedConversation(
      sessionId,
      validated.conversationId
    )
    if (bot.status === 'archived') {
      throw new ConversationManagerError(
        `Cannot rename branch: Bot '${bot.name}' is archived.`,
        'BOT_ARCHIVED'
      )
    }
    if (conversation.archivedAt !== null) {
      throw new ConversationManagerError(
        `Conversation '${conversation.title}' is archived.`,
        'CONVERSATION_ARCHIVED'
      )
    }
    if (!this.branchRepo) {
      throw new ConversationManagerError(
        'Database connection is required to rename conversation branches.',
        'INTERNAL_ERROR'
      )
    }

    try {
      const updated = this.branchRepo.rename(
        validated.branchId,
        conversation.id,
        validated.title
      )
      if (!updated) {
        throw new ConversationManagerError(
          `Conversation branch '${validated.branchId}' was not found.`,
          'BRANCH_NOT_FOUND'
        )
      }
      return updated
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      if (err instanceof ValidationError) {
        throw new ConversationManagerError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationManagerError(
        `Failed to rename conversation branch: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Computes a non-destructive preview of cascading branch subtree deletion.
   */
  public getBranchDeletionPreview(
    sessionId: SessionId,
    request: DeleteBranchRequest,
    activeLocks?: { readonly isGenerating?: boolean; readonly isDeleting?: boolean }
  ): DeleteBranchPreviewDto {
    const parseResult = getBranchDeletionPreviewRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join('; ')
      throw new ConversationManagerError(`Invalid branch preview payload: ${msg}`, 'INVALID_INPUT')
    }
    const validated = parseResult.data
    const { conversation, bot } = this.requireActiveOwnedConversation(
      sessionId,
      validated.conversationId
    )
    if (!this.branchRepo) {
      throw new ConversationManagerError(
        'Database connection is required to preview branch deletion.',
        'INTERNAL_ERROR'
      )
    }

    const stats = this.branchRepo.getDeletionPreviewStats(validated.branchId, conversation.id)
    if (!stats) {
      throw new ConversationManagerError(
        `Conversation branch '${validated.branchId}' was not found.`,
        'BRANCH_NOT_FOUND'
      )
    }

    let isBlocked = false
    let blockReason: string | undefined
    if (activeLocks?.isGenerating) {
      isBlocked = true
      blockReason = 'Stop active generation in this branch before deleting it.'
    } else if (activeLocks?.isDeleting) {
      isBlocked = true
      blockReason = 'Another deletion is currently in progress.'
    } else if (stats.activeAgentRunCount > 0) {
      isBlocked = true
      blockReason = 'Stop active Agent Tasks in this branch before deleting it.'
    } else if (bot.status === 'archived') {
      isBlocked = true
      blockReason = 'Cannot delete branches while this Bot is archived.'
    } else if (conversation.archivedAt !== null) {
      isBlocked = true
      blockReason = 'Cannot delete branches inside an archived conversation.'
    }

    return {
      branchId: stats.branchId,
      conversationId: stats.conversationId,
      branchTitle: stats.branchTitle,
      totalBranchCount: stats.totalBranchCount,
      descendantBranchCount: stats.descendantBranchCount,
      branchMessageCount: stats.branchMessageCount,
      agentRunCount: stats.agentRunCount,
      toolEventCount: stats.toolEventCount,
      isBlocked,
      ...(blockReason ? { blockReason } : {})
    }
  }

  /**
   * Resolves all branch IDs in the deletion subtree (used for pre-deletion active turn lock checks).
   */
  public getBranchDeletionSubtreeIds(
    sessionId: SessionId,
    conversationId: string,
    branchId: string
  ): string[] {
    this.assertValidUuid(conversationId, 'Conversation')
    this.assertValidUuid(branchId, 'Branch')
    const { conversation } = this.requireActiveOwnedConversation(sessionId, conversationId)
    if (!this.branchRepo) {
      return [branchId]
    }
    const ids = this.branchRepo.getSubtreeBranchIds(conversation.id, branchId)
    if (ids.length === 0) {
      throw new ConversationManagerError(
        `Conversation branch '${branchId}' was not found.`,
        'BRANCH_NOT_FOUND'
      )
    }
    return ids
  }

  /**
   * Atomically deletes a conversation branch subtree and its branch-owned messages.
   */
  public deleteBranch(sessionId: SessionId, request: DeleteBranchRequest): DeleteBranchResultDto {
    const parseResult = deleteBranchRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const msg = parseResult.error.issues.map((i) => i.message).join('; ')
      throw new ConversationManagerError(`Invalid delete branch payload: ${msg}`, 'INVALID_INPUT')
    }
    const validated = parseResult.data
    const { conversation, bot } = this.requireActiveOwnedConversation(
      sessionId,
      validated.conversationId
    )
    if (bot.status === 'archived') {
      throw new ConversationManagerError(
        `Cannot delete branch: Bot '${bot.name}' is archived.`,
        'BOT_ARCHIVED'
      )
    }
    if (conversation.archivedAt !== null) {
      throw new ConversationManagerError(
        `Cannot delete branch: conversation '${conversation.title}' is archived.`,
        'CONVERSATION_ARCHIVED'
      )
    }
    if (!this.branchRepo) {
      throw new ConversationManagerError(
        'Database connection is required to delete conversation branches.',
        'INTERNAL_ERROR'
      )
    }

    try {
      const deleted = this.branchRepo.deleteSubtree(validated.branchId, conversation.id)
      if (!deleted) {
        throw new ConversationManagerError(
          `Conversation branch '${validated.branchId}' was not found.`,
          'BRANCH_NOT_FOUND'
        )
      }
      return deleted
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      if (err instanceof RepositoryError && err.message.toLowerCase().includes('active')) {
        throw new ConversationManagerError(err.message, 'OPERATION_BLOCKED')
      }
      throw new ConversationManagerError(
        `Failed to delete conversation branch: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  private requireActiveOwnedConversation(
    sessionId: SessionId,
    conversationId: string
  ): {
    readonly activeKbId: string
    readonly conversation: ConversationDto
    readonly bot: NonNullable<ReturnType<BotRepository['getById']>>
  } {
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    const bot = this.botRepo.getById(conversation.botId, activeKbId)
    if (!bot) {
      throw new ConversationManagerError(
        `Parent Bot of conversation '${conversationId}' does not belong to the active Knowledge Base.`,
        'BOT_MISMATCH'
      )
    }

    return { activeKbId, conversation, bot }
  }

  /**
   * Renames an active conversation thread.
   */
  public renameConversation(
    sessionId: SessionId,
    conversationId: string,
    title: string
  ): ConversationDto {
    this.assertValidUuid(conversationId, 'Conversation')

    const titleParse = conversationTitleSchema.safeParse(title)
    if (!titleParse.success) {
      throw new ConversationManagerError(
        `Invalid conversation title: ${titleParse.error.issues[0].message}`,
        'INVALID_INPUT'
      )
    }
    const validatedTitle = titleParse.data

    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    if (conversation.archivedAt !== null) {
      throw new ConversationManagerError(
        `Conversation '${conversation.title}' is archived and cannot be renamed.`,
        'CONVERSATION_ARCHIVED'
      )
    }

    try {
      const updated = this.conversationRepo.rename(
        conversationId,
        conversation.botId,
        activeKbId,
        validatedTitle
      )
      if (!updated) {
        throw new ConversationManagerError(
          `Conversation with ID '${conversationId}' was not found.`,
          'CONVERSATION_NOT_FOUND'
        )
      }
      return updated
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      if (err instanceof ValidationError) {
        throw new ConversationManagerError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationManagerError(
        `Failed to rename conversation: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  /**
   * Deletes a conversation thread and cascades deletion to linked messages.
   */
  public deleteConversation(
    sessionId: SessionId,
    conversationId: string
  ): DeleteConversationResultDto {
    this.assertValidUuid(conversationId, 'Conversation')
    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    const conversation = this.conversationRepo.getByIdOnly(conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation with ID '${conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    try {
      const deleted = this.conversationRepo.delete(conversationId, conversation.botId, activeKbId)
      if (!deleted) {
        throw new ConversationManagerError(
          `Conversation with ID '${conversationId}' was not found.`,
          'CONVERSATION_NOT_FOUND'
        )
      }
      return {
        success: true,
        conversationId
      }
    } catch (err) {
      if (err instanceof ConversationManagerError) throw err
      throw new ConversationManagerError(
        `Failed to delete conversation: ${err instanceof Error ? err.message : String(err)}`,
        'PERSISTENCE_ERROR'
      )
    }
  }

  private assertValidUuid(value: string, label: string): void {
    const parseResult = conversationIdSchema.safeParse(value)
    if (!parseResult.success) {
      throw new ConversationManagerError(
        `Invalid ${label} ID: '${value}'. Must be a valid UUIDv4 string.`,
        'INVALID_INPUT'
      )
    }
  }

  /**
   * Resolves an authentic citation reference to a verified preview target.
   *
   * Security & Integrity Invariants (Phase 7 Step 7.10):
   * 1. Resolves authoritative active Knowledge Base ID strictly from ActiveWorkspaceContext.
   * 2. Verifies that the conversation belongs to the active Knowledge Base.
   * 3. Verifies that the message belongs to that conversation.
   * 4. Inspects persisted message metadata from SQLite to find matching citationNumber.
   * 5. Rejects if citationNumber was not saved in persisted metadata.
   * 6. Verifies that the cited source still exists and belongs to the active Knowledge Base.
   * 7. Verifies that the cited chunk belongs to the cited source and active Knowledge Base.
   * 8. Returns safe preview target with no filesystem paths, internal keys, or credentials.
   */
  public resolveCitation(
    sessionId: SessionId,
    request: ResolveCitationRequest
  ): ResolvedCitationTargetDto {
    this.assertValidUuid(request.conversationId, 'Conversation')
    this.assertValidUuid(request.messageId, 'Message')

    if (!Number.isInteger(request.citationNumber) || request.citationNumber < 1) {
      throw new ConversationManagerError(
        'citationNumber must be a positive integer.',
        'INVALID_INPUT'
      )
    }

    const activeKbId = this.getActiveKnowledgeBaseId(sessionId)

    // 1. Verify conversation belongs to active KB
    const conversation = this.conversationRepo.getByIdOnly(request.conversationId)
    if (!conversation || conversation.knowledgeBaseId !== activeKbId) {
      throw new ConversationManagerError(
        `Conversation '${request.conversationId}' not found in active Knowledge Base.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    // 2. Verify message belongs to this conversation and active KB
    const message = this.messageRepo.getById(
      request.messageId,
      request.conversationId,
      conversation.botId,
      activeKbId
    )
    if (!message) {
      throw new ConversationManagerError(
        `Message '${request.messageId}' not found in conversation '${request.conversationId}'.`,
        'MESSAGE_NOT_FOUND'
      )
    }

    // 3. Find citation in persisted message metadata
    const citations = message.metadata?.citations ?? []
    const citation = citations.find((c) => c.citationNumber === request.citationNumber)
    if (!citation) {
      throw new ConversationManagerError(
        `Citation #${request.citationNumber} not found in persisted message metadata.`,
        'CITATION_NOT_FOUND'
      )
    }

    // 3.5. Verify cited source is currently authorized for this Bot (enforces selected_documents policy)
    if (this.fileAccessService) {
      const auth = this.fileAccessService.assertSourceAuthorizedForBot(
        conversation.botId,
        citation.sourceId
      )
      if (!auth.authorized) {
        throw new ConversationManagerError(
          `Cited source '${citation.sourceId}' is not authorized for this Bot.`,
          'CITATION_SOURCE_UNAVAILABLE'
        )
      }
    }

    // 4. Verify cited source in database
    if (this.db) {
      const sourceStmt = this.db.prepare(`
        SELECT id, original_file_name, file_type, indexing_status
        FROM knowledge_sources
        WHERE id = ? AND knowledge_base_id = ?
      `)
      const sourceRow = sourceStmt.get(citation.sourceId, activeKbId) as
        | { id: string; original_file_name: string; file_type: string; indexing_status: string }
        | undefined

      if (!sourceRow) {
        throw new ConversationManagerError(
          `Cited source '${citation.sourceId}' does not exist or does not belong to active Knowledge Base.`,
          'CITATION_SOURCE_UNAVAILABLE'
        )
      }

      // 5. Verify cited chunk in database
      const chunkStmt = this.db.prepare(`
        SELECT id, chunk_index, page_number, metadata_json
        FROM knowledge_chunks
        WHERE id = ? AND source_id = ? AND knowledge_base_id = ?
      `)
      const chunkRow = chunkStmt.get(citation.chunkId, citation.sourceId, activeKbId) as
        | { id: string; chunk_index: number; page_number: number | null; metadata_json: string }
        | undefined

      if (!chunkRow) {
        throw new ConversationManagerError(
          `Cited chunk '${citation.chunkId}' does not exist or does not belong to cited source.`,
          'CITATION_CHUNK_UNAVAILABLE'
        )
      }

      let parsedHeadingPath: readonly string[] | null = null
      let parsedMeta: Record<string, unknown> = {}
      try {
        parsedMeta = JSON.parse(chunkRow.metadata_json) as Record<string, unknown>
        if (Array.isArray(parsedMeta.headingPath)) {
          parsedHeadingPath = parsedMeta.headingPath
        }
      } catch {
        // Use fallback from citation DTO
      }

      const resolvedFileType = isSupportedDocumentFormat(sourceRow.file_type)
        ? sourceRow.file_type
        : citation.fileType
      const effectivePageNumber = chunkRow.page_number ?? citation.pageNumber
      const effectiveHeadingPath = parsedHeadingPath ?? citation.headingPath
      const locMeta = extractChunkLocationMetadata(
        resolvedFileType,
        parsedMeta,
        effectivePageNumber,
        effectiveHeadingPath
      )
      const finalLineRange = locMeta.lineRange ?? citation.lineRange ?? null
      const finalLocationLabel = locMeta.locationLabel ?? citation.locationLabel ?? null

      return {
        citationNumber: citation.citationNumber,
        sourceId: citation.sourceId,
        chunkId: citation.chunkId,
        knowledgeBaseId: activeKbId,
        fileName: sourceRow.original_file_name,
        fileType: resolvedFileType,
        pageNumber: effectivePageNumber,
        headingPath: effectiveHeadingPath,
        chunkIndex: chunkRow.chunk_index ?? citation.chunkIndex,
        ...(finalLineRange ? { lineRange: finalLineRange } : {}),
        ...(finalLocationLabel ? { locationLabel: finalLocationLabel } : {})
      }
    } else if (this.sourceRepo) {
      const sourceRow = this.sourceRepo.getById(citation.sourceId, activeKbId)
      if (!sourceRow) {
        throw new ConversationManagerError(
          `Cited source '${citation.sourceId}' does not exist or does not belong to active Knowledge Base.`,
          'CITATION_SOURCE_UNAVAILABLE'
        )
      }
      const resolvedFileType = isSupportedDocumentFormat(sourceRow.file_type)
        ? sourceRow.file_type
        : citation.fileType
      return {
        citationNumber: citation.citationNumber,
        sourceId: citation.sourceId,
        chunkId: citation.chunkId,
        knowledgeBaseId: activeKbId,
        fileName: sourceRow.original_file_name,
        fileType: resolvedFileType,
        pageNumber: citation.pageNumber,
        headingPath: citation.headingPath,
        chunkIndex: citation.chunkIndex,
        ...(citation.lineRange ? { lineRange: citation.lineRange } : {}),
        ...(citation.locationLabel ? { locationLabel: citation.locationLabel } : {})
      }
    } else {
      throw new ConversationManagerError(
        'Database connection or KnowledgeSourceRepository is required for citation verification.',
        'INTERNAL_ERROR'
      )
    }
  }
}
