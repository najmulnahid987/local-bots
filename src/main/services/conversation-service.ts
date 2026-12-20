import { z } from 'zod'
import type Database from 'better-sqlite3'
import { type BotResponsePolicy } from '../../shared/bots'
import { idSchema, type ProviderConnection, type Bot } from '../database/repositories/types'
import { BotRepository } from '../database/repositories/bot-repository'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { MessageRepository } from '../database/repositories/message-repository'
import { ProviderConnectionRepository } from '../database/repositories/provider-connection-repository'
import { KnowledgeBaseRepository } from '../database/repositories/knowledge-base-repository'
import { ProviderRegistry, providerRegistry } from '../providers/provider-registry'
import { validateBotModelCompatibility } from '../providers/capability-validator'
import type { ProviderId, ModelDescriptor } from '../providers/types'
import { ActiveWorkspaceContext, type SessionId } from './active-workspace-context'
import {
  BotRagService,
  type BotRagEvidenceAssessment,
  type BotRagRetrievalResult,
  type BotRagRetrievalStatus,
  type RetrievedChunk,
  BotRagServiceError
} from './bot-rag-service'
import {
  ConversationContextManager,
  ConversationContextManagerError,
  DEFAULT_RESERVED_OUTPUT_TOKENS,
  type ConversationContextResult
} from './conversation-context-manager'
import { BotMemoryService, type BotMemoryContextSelectionResult } from './bot-memory-service'
import { BotMemoryRepository } from '../database/repositories/bot-memory-repository'
import type { PromptTokenEstimates } from './rag-prompt-builder'
import {
  branchIdSchema,
  type CitationDto,
  type MessageDto,
  type MessageGroundingMode
} from '../../shared/conversations'
import type { ChatMessageDto } from '../../shared/providers'
import { ConversationTimelineResolver } from './conversation-timeline-resolver'
import {
  BotExecutionContextError,
  BotExecutionContextResolver
} from './bot-execution-context-resolver'
import type { BotFileAccessResolution } from './bot-file-access-service'

// ============================================================================
// Error Contracts
// ============================================================================

export type ConversationServiceErrorCode =
  | 'NO_ACTIVE_WORKSPACE'
  | 'BOT_NOT_FOUND'
  | 'BOT_ARCHIVED'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONVERSATION_ARCHIVED'
  | 'PROVIDER_CONNECTION_REQUIRED'
  | 'CONNECTION_NOT_FOUND'
  | 'CONNECTION_UNAVAILABLE'
  | 'CROSS_PROVIDER_MODEL_MISMATCH'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_CONTEXT_METADATA_UNAVAILABLE'
  | 'RETRIEVAL_ERROR'
  | 'CONTEXT_LENGTH_EXCEEDED'
  | 'INVALID_INPUT'
  | 'DATABASE_ERROR'

export class ConversationServiceError extends Error {
  public readonly code: ConversationServiceErrorCode

  constructor(message: string, code: ConversationServiceErrorCode) {
    super(message)
    this.name = 'ConversationServiceError'
    this.code = code
    Object.setPrototypeOf(this, ConversationServiceError.prototype)
  }
}

// ============================================================================
// Request and Result Contracts
// ============================================================================

export interface PrepareTurnRequest {
  readonly botId: string
  readonly conversationId: string
  readonly branchId?: string | null
  readonly question: string
  readonly topK?: number
  readonly maxContextTokens?: number
  readonly reservedOutputTokens?: number
  readonly excludeTrailingMessageId?: string
}

export const prepareTurnRequestSchema = z.object({
  botId: idSchema,
  conversationId: idSchema,
  branchId: branchIdSchema.nullable().optional(),
  question: z.string().trim().min(1, 'Question must be a non-empty string.'),
  topK: z.number().int().min(1).max(50).optional(),
  maxContextTokens: z.number().int().min(1).optional(),
  reservedOutputTokens: z.number().int().min(1).max(128000).optional(),
  excludeTrailingMessageId: idSchema.optional()
})

export interface ContextWindowLimits {
  readonly inputTokens: number
  readonly outputTokens: number
}

export type BotRagStatus = BotRagRetrievalStatus

/**
 * Authoritative Main-process-only prepared conversation turn.
 * Ready for Step 7.6B execution via ProviderManagerService.
 *
 * Invariants:
 * 1. Contains zero credentials, credential references, or filesystem paths.
 * 2. Citation map and candidate citations are derived exclusively from authentic database records.
 * 3. Never exposed in this raw form directly to the Renderer.
 */
export interface PreparedConversationTurn {
  readonly botId: string
  readonly knowledgeBaseId?: string
  readonly conversationId: string
  readonly branchId?: string | null
  readonly providerConnectionId: string
  readonly providerId: ProviderId
  readonly modelId: string
  readonly responsePolicy: BotResponsePolicy
  readonly systemInstruction: string
  readonly messages: readonly ChatMessageDto[]
  readonly conversationMessages: readonly ChatMessageDto[]
  readonly retrievalStatus: BotRagStatus
  readonly retrievalAssessment?: BotRagEvidenceAssessment
  readonly groundingMode?: MessageGroundingMode
  readonly citationCandidates: readonly CitationDto[]
  readonly citationMap: ReadonlyMap<number, CitationDto>
  readonly retrievedChunks?: readonly RetrievedChunk[]
  readonly contextWindowLimits: ContextWindowLimits
  readonly reservedOutputTokens: number
  readonly tokenEstimates: PromptTokenEstimates
  readonly includedMessageCount: number
  readonly excludedMessageCount: number
  readonly historyTrimmingOccurred: boolean
  readonly memoryContext?: BotMemoryContextSelectionResult
  readonly timings?: {
    readonly prepareMs: number
    readonly retrievalMs: number
    readonly contextSelectionMs: number
  }
}

// ============================================================================
// Service Dependencies
// ============================================================================

export interface ConversationServiceDependencies {
  readonly activeWorkspaceContext?: ActiveWorkspaceContext
  readonly botRepo?: BotRepository
  readonly conversationRepo?: ConversationRepository
  readonly messageRepo?: MessageRepository
  readonly providerConnectionRepo?: ProviderConnectionRepository
  readonly kbRepo?: KnowledgeBaseRepository
  readonly registry?: ProviderRegistry
  readonly botRagService?: BotRagService
  readonly botMemoryService?: BotMemoryService
  readonly botMemoryRepo?: BotMemoryRepository
  readonly timelineResolver?: ConversationTimelineResolver
  readonly contextResolver?: BotExecutionContextResolver
  readonly db?: Database.Database
}

// ============================================================================
// ConversationService Implementation
// ============================================================================

/**
 * Main-process centralized service for conversation orchestration and request preparation.
 * Coordinates session validation, Bot & conversation ownership, provider/model resolution,
 * Bot-scoped RAG retrieval, prompt assembly, and context window token budgeting.
 */
export class ConversationService {
  private readonly activeWorkspaceContext: ActiveWorkspaceContext
  private readonly botRepo: BotRepository
  private readonly conversationRepo: ConversationRepository
  private readonly messageRepo: MessageRepository
  private readonly providerConnectionRepo: ProviderConnectionRepository
  private readonly registry: ProviderRegistry
  private readonly botRagService: BotRagService
  private readonly botMemoryService?: BotMemoryService
  private readonly timelineResolver?: ConversationTimelineResolver
  private readonly contextResolver: BotExecutionContextResolver

  constructor(deps: ConversationServiceDependencies) {
    if (!deps || typeof deps !== 'object') {
      throw new ConversationServiceError(
        'Dependencies object is required for ConversationService.',
        'INVALID_INPUT'
      )
    }

    if (deps.db) {
      const kbRepo = deps.kbRepo ?? new KnowledgeBaseRepository(deps.db)
      this.activeWorkspaceContext =
        deps.activeWorkspaceContext ?? new ActiveWorkspaceContext({ kbRepo })
      this.botRepo = deps.botRepo ?? new BotRepository(deps.db)
      this.conversationRepo = deps.conversationRepo ?? new ConversationRepository(deps.db)
      this.messageRepo = deps.messageRepo ?? new MessageRepository(deps.db)
      this.providerConnectionRepo =
        deps.providerConnectionRepo ?? new ProviderConnectionRepository(deps.db)
      this.registry = deps.registry ?? providerRegistry
      this.botRagService = deps.botRagService ?? new BotRagService({ db: deps.db })
      this.botMemoryService =
        deps.botMemoryService ??
        new BotMemoryService({
          db: deps.db,
          botRepo: this.botRepo,
          botMemoryRepo: deps.botMemoryRepo ?? new BotMemoryRepository(deps.db)
        })
      this.timelineResolver = deps.timelineResolver ?? new ConversationTimelineResolver(deps.db)
      this.contextResolver =
        deps.contextResolver ??
        new BotExecutionContextResolver({
          db: deps.db,
          activeWorkspaceContext: this.activeWorkspaceContext,
          botRepo: this.botRepo,
          conversationRepo: this.conversationRepo,
          messageRepo: this.messageRepo,
          timelineResolver: this.timelineResolver,
          botMemoryService: this.botMemoryService
        })
    } else {
      if (!deps.activeWorkspaceContext) {
        throw new ConversationServiceError(
          'ActiveWorkspaceContext is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.botRepo) {
        throw new ConversationServiceError(
          'BotRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.conversationRepo) {
        throw new ConversationServiceError(
          'ConversationRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.messageRepo) {
        throw new ConversationServiceError(
          'MessageRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.providerConnectionRepo) {
        throw new ConversationServiceError(
          'ProviderConnectionRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.botRagService) {
        throw new ConversationServiceError(
          'BotRagService is required when db is not provided.',
          'INVALID_INPUT'
        )
      }

      this.activeWorkspaceContext = deps.activeWorkspaceContext
      this.botRepo = deps.botRepo
      this.conversationRepo = deps.conversationRepo
      this.messageRepo = deps.messageRepo
      this.providerConnectionRepo = deps.providerConnectionRepo
      this.registry = deps.registry ?? providerRegistry
      this.botRagService = deps.botRagService
      this.botMemoryService =
        deps.botMemoryService ??
        (deps.botMemoryRepo && deps.botRepo
          ? new BotMemoryService({ botMemoryRepo: deps.botMemoryRepo, botRepo: deps.botRepo })
          : undefined)
      const inferredDb = (this.messageRepo as unknown as { db?: Database.Database })?.db
      this.timelineResolver =
        deps.timelineResolver ??
        (inferredDb ? new ConversationTimelineResolver(inferredDb) : undefined)
      this.contextResolver =
        deps.contextResolver ??
        new BotExecutionContextResolver({
          db: inferredDb,
          activeWorkspaceContext: this.activeWorkspaceContext,
          botRepo: this.botRepo,
          conversationRepo: this.conversationRepo,
          messageRepo: this.messageRepo,
          timelineResolver: this.timelineResolver,
          botMemoryService: this.botMemoryService
        })
    }
  }

  /**
   * Prepares a complete, validated conversation turn for model execution.
   *
   * Responsibilities:
   * 1. Validates session ID and derives the active Knowledge Base ID authoritatively.
   * 2. Verifies Bot existence, active KB ownership, and active (non-archived) status.
   * 3. Verifies conversation existence, Bot ownership, active KB ownership, and non-archived status.
   * 4. Resolves the Bot's assigned provider connection and model, verifying catalog compatibility.
   * 5. Validates model context-window metadata and output capacity reservation.
   * 6. Loads chronological conversation history from SQLite.
   * 7. Executes Bot-scoped RAG retrieval from the parent Knowledge Base (without caller KB input).
   * 8. Assembles the RAG prompt and applies ConversationContextManager turn-based token budgeting.
   * 9. Produces a typed PreparedConversationTurn without side effects (no DB writes, no provider calls).
   */
  public prepareTurn(sessionId: SessionId, request: PrepareTurnRequest): PreparedConversationTurn {
    const prepareStartMs = performance.now()
    // 1. Session and input validation
    if (
      sessionId === undefined ||
      sessionId === null ||
      (typeof sessionId === 'string' && sessionId.trim().length === 0)
    ) {
      throw new ConversationServiceError('Session ID is required.', 'INVALID_INPUT')
    }

    const parseResult = prepareTurnRequestSchema.safeParse(request)
    if (!parseResult.success) {
      const messages = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new ConversationServiceError(
        `Invalid prepare turn request: ${messages}`,
        'INVALID_INPUT'
      )
    }
    const validatedRequest = parseResult.data
    const requestedBranchId = validatedRequest.branchId ?? null

    // 2. Resolve unified execution context (Layers 1, 2, 3, 4, 5, 7)
    let resolvedContext
    try {
      resolvedContext = this.contextResolver.resolve({
        sessionId,
        requireActiveWorkspace: true,
        botId: validatedRequest.botId,
        conversationId: validatedRequest.conversationId,
        branchId: requestedBranchId,
        excludeTrailingMessageId: validatedRequest.excludeTrailingMessageId,
        includeHistory: true,
        includeMemoryContext: true,
        includeFileAccess: true
      })
    } catch (err) {
      if (err instanceof BotExecutionContextError) {
        throw mapContextErrorToConversationError(err)
      }
      throw err
    }

    const activeKbId = resolvedContext.knowledgeBaseId
    const bot = resolvedContext.bot
    const conversation = resolvedContext.conversation
    const branchId = resolvedContext.branchId
    const history = resolvedContext.history
    const memoryContext = resolvedContext.memoryContext

    // 3. Resolve and validate Provider Connection and Model
    const { connection, model } = this.resolveProviderAndModel(bot)

    // 4. Validate context window metadata and output reservation
    const contextLimits = this.resolveContextWindowLimits(model)
    const reservedOutputTokens = this.resolveReservedOutputTokens(
      validatedRequest.reservedOutputTokens,
      contextLimits.outputTokens
    )

    // 5. Execute Bot-scoped RAG retrieval using authorized document scope (Layer 4)
    const responsePolicy = resolvedContext.responsePolicy
    const retrievalStartMs = performance.now()
    const retrievalResult = this.executeBotRagRetrieval(
      bot.id,
      validatedRequest,
      responsePolicy,
      resolvedContext.fileAccess
    )
    const retrievalMs = Math.max(0, Math.round(performance.now() - retrievalStartMs))
    const groundingMode = resolvePreparedGroundingMode(responsePolicy, retrievalResult)

    // 6. Assemble prompt and budget context window (Layer 6)
    const contextStartMs = performance.now()
    const contextResult = this.budgetConversationContext(
      bot,
      history,
      validatedRequest.question,
      retrievalResult,
      contextLimits.inputTokens,
      reservedOutputTokens,
      memoryContext
    )
    const contextSelectionMs = Math.max(0, Math.round(performance.now() - contextStartMs))
    const prepareMs = Math.max(0, Math.round(performance.now() - prepareStartMs))

    // 10. Construct immutable PreparedConversationTurn
    return Object.freeze({
      botId: bot.id,
      knowledgeBaseId: activeKbId,
      conversationId: conversation.id,
      branchId,
      providerConnectionId: connection.id,
      providerId: connection.providerId as ProviderId,
      modelId: model.id,
      responsePolicy,
      systemInstruction: contextResult.promptResult.systemInstruction,
      messages: contextResult.promptResult.messages,
      conversationMessages: contextResult.promptResult.conversationMessages,
      retrievalStatus: retrievalResult.status,
      ...(retrievalResult.assessment ? { retrievalAssessment: retrievalResult.assessment } : {}),
      ...(groundingMode ? { groundingMode } : {}),
      citationCandidates: contextResult.promptResult.citationCandidates,
      citationMap: contextResult.promptResult.citationMap,
      retrievedChunks: retrievalResult.chunks,
      contextWindowLimits: Object.freeze(contextLimits),
      reservedOutputTokens,
      tokenEstimates: contextResult.promptResult.tokenEstimates,
      includedMessageCount: contextResult.includedMessageCount,
      excludedMessageCount: contextResult.excludedMessageCount,
      historyTrimmingOccurred: contextResult.historyTrimmingOccurred,
      memoryContext,
      timings: Object.freeze({
        prepareMs,
        retrievalMs,
        contextSelectionMs
      })
    })
  }

  // ==========================================================================
  // Private Helper Methods
  // ==========================================================================

  private resolveProviderAndModel(bot: Bot): {
    readonly connection: ProviderConnection
    readonly model: ModelDescriptor
  } {
    if (!bot.providerConnectionId) {
      throw new ConversationServiceError(
        `Bot '${bot.name}' does not have an assigned provider connection.`,
        'PROVIDER_CONNECTION_REQUIRED'
      )
    }

    const connection = this.providerConnectionRepo.getById(bot.providerConnectionId)
    if (!connection) {
      throw new ConversationServiceError(
        `Referenced provider connection with ID '${bot.providerConnectionId}' does not exist.`,
        'CONNECTION_NOT_FOUND'
      )
    }

    if (connection.status !== 'active') {
      throw new ConversationServiceError(
        `Provider connection '${connection.label}' is not active (status: ${connection.status}).`,
        'CONNECTION_UNAVAILABLE'
      )
    }

    const compatibility = validateBotModelCompatibility({
      providerConnectionId: bot.providerConnectionId,
      modelId: bot.modelId,
      connectionRepo: this.providerConnectionRepo,
      preloadedConnection: connection,
      registry: this.registry
    })

    if (!compatibility.valid) {
      const code = compatibility.error?.code
      if (code === 'CROSS_PROVIDER_MODEL_MISMATCH') {
        throw new ConversationServiceError(
          compatibility.error!.message,
          'CROSS_PROVIDER_MODEL_MISMATCH'
        )
      }
      if (code === 'MODEL_NOT_FOUND') {
        throw new ConversationServiceError(compatibility.error!.message, 'MODEL_NOT_FOUND')
      }
      if (code === 'CONNECTION_NOT_FOUND') {
        throw new ConversationServiceError(compatibility.error!.message, 'CONNECTION_NOT_FOUND')
      }
      throw new ConversationServiceError(
        compatibility.error?.message ?? `Model '${bot.modelId}' is not compatible.`,
        'MODEL_NOT_FOUND'
      )
    }

    const model = compatibility.model ?? this.registry.getModel(connection.providerId, bot.modelId)
    if (!model) {
      throw new ConversationServiceError(
        `Model '${bot.modelId}' was not found in the catalog for provider '${connection.providerId}'.`,
        'MODEL_NOT_FOUND'
      )
    }

    return { connection, model }
  }

  private resolveContextWindowLimits(model: ModelDescriptor): ContextWindowLimits {
    if (
      !model.contextWindow ||
      typeof model.contextWindow.inputTokens !== 'number' ||
      !Number.isInteger(model.contextWindow.inputTokens) ||
      model.contextWindow.inputTokens <= 0 ||
      typeof model.contextWindow.outputTokens !== 'number' ||
      !Number.isInteger(model.contextWindow.outputTokens) ||
      model.contextWindow.outputTokens <= 0
    ) {
      throw new ConversationServiceError(
        `Model '${model.id}' does not have valid context-window metadata.`,
        'MODEL_CONTEXT_METADATA_UNAVAILABLE'
      )
    }

    return {
      inputTokens: model.contextWindow.inputTokens,
      outputTokens: model.contextWindow.outputTokens
    }
  }

  private resolveReservedOutputTokens(
    requested: number | undefined,
    modelOutputLimit: number
  ): number {
    if (requested !== undefined) {
      if (requested > modelOutputLimit) {
        throw new ConversationServiceError(
          `Requested reserved output tokens (${requested}) exceeds model maximum output capacity (${modelOutputLimit}).`,
          'INVALID_INPUT'
        )
      }
      return requested
    }

    return Math.min(DEFAULT_RESERVED_OUTPUT_TOKENS, modelOutputLimit)
  }

  private executeBotRagRetrieval(
    botId: string,
    request: z.infer<typeof prepareTurnRequestSchema>,
    responsePolicy: BotResponsePolicy,
    preResolvedFileAccess?: BotFileAccessResolution
  ): BotRagRetrievalResult {
    try {
      const result = this.botRagService.retrieve({
        botId,
        query: request.question,
        topK: request.topK ?? 12,
        maxContextTokens: request.maxContextTokens,
        enablePartialFallback:
          responsePolicy === 'balanced_kb_first' || responsePolicy === 'strict_kb_only',
        preResolvedFileAccess
      })
      if (
        !result ||
        typeof result !== 'object' ||
        !result.status ||
        !Array.isArray(result.chunks) ||
        !Array.isArray(result.citations)
      ) {
        throw new ConversationServiceError(
          'Knowledge base retrieval returned an invalid payload.',
          'RETRIEVAL_ERROR'
        )
      }
      return result
    } catch (err) {
      if (err instanceof ConversationServiceError) {
        throw err
      }
      if (err instanceof BotRagServiceError) {
        throw new ConversationServiceError(`RAG retrieval error: ${err.message}`, 'RETRIEVAL_ERROR')
      }
      throw new ConversationServiceError(
        `Unexpected retrieval error: ${err instanceof Error ? err.message : String(err)}`,
        'RETRIEVAL_ERROR'
      )
    }
  }

  private budgetConversationContext(
    bot: Bot,
    history: readonly MessageDto[],
    question: string,
    retrievalResult: BotRagRetrievalResult,
    modelInputTokens: number,
    reservedOutputTokens: number,
    memoryContext?: BotMemoryContextSelectionResult
  ): ConversationContextResult {
    try {
      return ConversationContextManager.selectContext({
        bot: {
          name: bot.name,
          systemPrompt: bot.systemPrompt,
          responsePolicy: bot.responsePolicy
        },
        history,
        question,
        retrievalResult,
        modelContextLimit: modelInputTokens,
        reservedOutputTokens,
        memoryContext
      })
    } catch (err) {
      if (err instanceof ConversationContextManagerError) {
        if (err.code === 'CONTEXT_LENGTH_EXCEEDED') {
          throw new ConversationServiceError(err.message, 'CONTEXT_LENGTH_EXCEEDED')
        }
        if (err.code === 'RETRIEVAL_ERROR') {
          throw new ConversationServiceError(err.message, 'RETRIEVAL_ERROR')
        }
        throw new ConversationServiceError(err.message, 'INVALID_INPUT')
      }
      throw new ConversationServiceError(
        `Failed to prepare conversation context: ${err instanceof Error ? err.message : String(err)}`,
        'INVALID_INPUT'
      )
    }
  }
}

function mapContextErrorToConversationError(
  err: BotExecutionContextError
): ConversationServiceError {
  switch (err.code) {
    case 'NO_ACTIVE_WORKSPACE':
    case 'KB_NOT_FOUND':
    case 'KB_ARCHIVED':
      return new ConversationServiceError(err.message, 'NO_ACTIVE_WORKSPACE')
    case 'BOT_NOT_FOUND':
    case 'BOT_KB_MISMATCH':
      return new ConversationServiceError(err.message, 'BOT_NOT_FOUND')
    case 'BOT_ARCHIVED':
      return new ConversationServiceError(err.message, 'BOT_ARCHIVED')
    case 'CONVERSATION_NOT_FOUND':
    case 'CONVERSATION_MISMATCH':
      return new ConversationServiceError(err.message, 'CONVERSATION_NOT_FOUND')
    case 'CONVERSATION_ARCHIVED':
      return new ConversationServiceError(err.message, 'CONVERSATION_ARCHIVED')
    case 'RETRIEVAL_ERROR':
      return new ConversationServiceError(err.message, 'RETRIEVAL_ERROR')
    default:
      return new ConversationServiceError(err.message, 'INVALID_INPUT')
  }
}

function resolvePreparedGroundingMode(
  responsePolicy: BotResponsePolicy,
  retrievalResult: BotRagRetrievalResult
): MessageGroundingMode | undefined {
  const outcome = retrievalResult.assessment?.outcome

  if (responsePolicy === 'strict_kb_only') {
    return retrievalResult.status === 'SUCCESS' ? 'kb_grounded' : undefined
  }

  if (responsePolicy === 'general_ai_chat') {
    return retrievalResult.status === 'SUCCESS' && retrievalResult.chunks.length > 0
      ? 'kb_grounded'
      : 'general_chat'
  }

  if (outcome === 'partial_evidence') {
    return 'kb_partial_with_general_fallback'
  }
  if (outcome === 'relevant_evidence') {
    return 'kb_grounded'
  }
  if (outcome === 'no_usable_kb') {
    return 'general_fallback_no_usable_kb'
  }
  if (outcome === 'no_relevant_evidence') {
    return 'general_fallback_no_kb_evidence'
  }

  if (retrievalResult.status === 'SUCCESS' && retrievalResult.chunks.length > 0) {
    return 'kb_grounded'
  }
  return 'general_fallback_no_kb_evidence'
}
