import { z } from 'zod'
import type Database from 'better-sqlite3'
import {
  branchIdSchema,
  sendMessageRequestSchema,
  type SendMessageRequest,
  type MessageDto
} from '../../shared/conversations'
import { ConversationTimelineResolver } from './conversation-timeline-resolver'
import { idSchema } from '../database/repositories/types'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { MessageRepository } from '../database/repositories/message-repository'
import { ActiveWorkspaceContext, type SessionId } from './active-workspace-context'
import {
  ConversationService,
  ConversationServiceError,
  type PreparedConversationTurn
} from './conversation-service'
import type { BotMemoryService } from './bot-memory-service'
import { DEFAULT_BOT_RESPONSE_POLICY } from '../../shared/bots'
import {
  ConversationExecutionService,
  ConversationExecutionError,
  type TextDeltaEvent,
  type ConversationExecutionResult
} from './conversation-execution-service'
import {
  ConversationPersistenceService,
  ConversationPersistenceError
} from './conversation-persistence-service'
import { KnowledgeBaseOnlyPolicy } from './knowledge-base-only-policy'
import { GroundingValidator, type ClaimVerifier } from './grounding-validator'
import type { TokenUsage } from '../providers/types'

// ============================================================================
// Error Contracts
// ============================================================================

export type ConversationTurnErrorCode =
  | 'INVALID_INPUT'
  | 'OPERATION_ABORTED'
  | 'CONCURRENT_TURN_ACTIVE'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONVERSATION_ARCHIVED'
  | 'BOT_MISMATCH'
  | 'NO_ACTIVE_WORKSPACE'
  | 'NO_RETRYABLE_MESSAGE'
  | 'RETRIEVAL_ERROR'
  | 'PERSISTENCE_ERROR'
  | 'EXECUTION_ERROR'
  | 'TIMEOUT'
  | 'CONTEXT_LENGTH_EXCEEDED'
  | 'AUTHENTICATION_FAILED'
  | 'RATE_LIMIT_EXCEEDED'
  | 'SERVICE_UNAVAILABLE'

export class ConversationTurnError extends Error {
  public readonly code: ConversationTurnErrorCode
  public readonly retryable: boolean

  constructor(message: string, code: ConversationTurnErrorCode, retryable = false) {
    super(message)
    this.name = 'ConversationTurnError'
    this.code = code
    this.retryable = retryable
    Object.setPrototypeOf(this, ConversationTurnError.prototype)
  }
}

// ============================================================================
// Turn Event & Result Contracts
// ============================================================================

export interface TurnFinishEvent {
  readonly type: 'finish'
  readonly finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'abort' | 'other'
  readonly usage?: TokenUsage
  readonly totalTextLength: number
  readonly durationMs: number
  readonly message: MessageDto
}

export interface TurnErrorEvent {
  readonly type: 'error'
  readonly error: {
    readonly code: ConversationTurnErrorCode
    readonly message: string
    readonly retryable: boolean
  }
  readonly partialMessage?: MessageDto
}

export type ConversationTurnEvent = TextDeltaEvent | TurnFinishEvent | TurnErrorEvent

export interface ConversationTurnResult {
  readonly userMessage: MessageDto
  readonly assistantMessage: MessageDto
  readonly finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'abort' | 'other'
  readonly durationMs: number
  readonly usage?: TokenUsage
}

export interface ConversationTurnStream extends AsyncIterable<ConversationTurnEvent> {
  getResult(): Promise<ConversationTurnResult>
}

// ============================================================================
// Helper Wrapper
// ============================================================================

class TurnStreamWrapper implements ConversationTurnStream {
  private readonly generator: AsyncGenerator<ConversationTurnEvent>
  private readonly resultPromise: Promise<ConversationTurnResult>

  constructor(
    generator: AsyncGenerator<ConversationTurnEvent>,
    resultPromise: Promise<ConversationTurnResult>
  ) {
    this.generator = generator
    this.resultPromise = resultPromise
  }

  [Symbol.asyncIterator](): AsyncGenerator<ConversationTurnEvent> {
    return this.generator
  }

  public getResult(): Promise<ConversationTurnResult> {
    return this.resultPromise
  }
}

// ============================================================================
// Options and Request Contracts
// ============================================================================

export interface TurnExecutionOptions {
  readonly abortSignal?: AbortSignal
  readonly temperature?: number
  readonly topK?: number
  readonly maxContextTokens?: number
  readonly reservedOutputTokens?: number
}

export interface RetryTurnRequest {
  readonly conversationId: string
  readonly branchId?: string | null
  readonly messageId?: string
}

export const retryTurnRequestSchema = z
  .object({
    conversationId: idSchema,
    branchId: branchIdSchema.nullable().optional(),
    messageId: idSchema.optional()
  })
  .strict()

// ============================================================================
// Service Dependencies
// ============================================================================

export interface ConversationTurnServiceDependencies {
  readonly conversationService?: ConversationService
  readonly executionService?: ConversationExecutionService
  readonly persistenceService?: ConversationPersistenceService
  readonly conversationRepo?: ConversationRepository
  readonly messageRepo?: MessageRepository
  readonly activeWorkspaceContext?: ActiveWorkspaceContext
  readonly botMemoryService?: BotMemoryService
  readonly timelineResolver?: ConversationTimelineResolver
  readonly claimVerifier?: ClaimVerifier
  readonly db?: Database.Database
}

export function toTurnLockKey(conversationId: string, branchId?: string | null): string {
  return branchId ? `${conversationId}::${branchId}` : `${conversationId}::main`
}

// ============================================================================
// ConversationTurnService Implementation
// ============================================================================

/**
 * Main-process orchestrator managing the complete lifecycle of conversation turns:
 * pre-flight validation, turn preparation, user persistence, streaming provider execution,
 * assistant persistence with authentic citations, cancellation, timeout recovery,
 * explicit retry, and concurrent-turn protection.
 */
export class ConversationTurnService {
  private readonly conversationService: ConversationService
  private readonly executionService: ConversationExecutionService
  private readonly persistenceService: ConversationPersistenceService
  private readonly conversationRepo: ConversationRepository
  private readonly messageRepo: MessageRepository
  private readonly timelineResolver?: ConversationTimelineResolver
  private readonly activeWorkspaceContext?: ActiveWorkspaceContext
  private readonly claimVerifier?: ClaimVerifier

  /**
   * Tracks in-memory active turn locks keyed by `conversationId::branchId` (or `::main`).
   * Allows independent generation across different branches while preventing simultaneous
   * generation within the same branch or Main Trunk.
   */
  private readonly activeTurns = new Set<string>()

  /**
   * Tracks in-memory conversation IDs currently undergoing full clear or deletion.
   */
  private readonly deletingConversations = new Set<string>()

  /**
   * Tracks branch lock keys (`conversationId::branchId`) currently undergoing branch deletion.
   */
  private readonly deletingBranches = new Set<string>()

  constructor(deps: ConversationTurnServiceDependencies) {
    if (!deps || typeof deps !== 'object') {
      throw new ConversationTurnError(
        'Dependencies object is required for ConversationTurnService.',
        'INVALID_INPUT'
      )
    }

    if (deps.db) {
      this.conversationRepo = deps.conversationRepo ?? new ConversationRepository(deps.db)
      this.messageRepo = deps.messageRepo ?? new MessageRepository(deps.db)
      this.activeWorkspaceContext = deps.activeWorkspaceContext
      this.persistenceService =
        deps.persistenceService ??
        new ConversationPersistenceService({
          db: deps.db,
          conversationRepo: this.conversationRepo,
          messageRepo: this.messageRepo
        })
      this.conversationService =
        deps.conversationService ??
        new ConversationService({
          db: deps.db,
          conversationRepo: this.conversationRepo,
          messageRepo: this.messageRepo,
          activeWorkspaceContext: this.activeWorkspaceContext,
          botMemoryService: deps.botMemoryService
        })
    } else {
      if (!deps.conversationRepo) {
        throw new ConversationTurnError(
          'ConversationRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.messageRepo) {
        throw new ConversationTurnError(
          'MessageRepository is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.persistenceService) {
        throw new ConversationTurnError(
          'ConversationPersistenceService is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      if (!deps.conversationService) {
        throw new ConversationTurnError(
          'ConversationService is required when db is not provided.',
          'INVALID_INPUT'
        )
      }
      this.conversationRepo = deps.conversationRepo
      this.messageRepo = deps.messageRepo
      this.persistenceService = deps.persistenceService
      this.conversationService = deps.conversationService
      this.activeWorkspaceContext = deps.activeWorkspaceContext
    }

    if (!deps.executionService) {
      throw new ConversationTurnError(
        'ConversationExecutionService is required for ConversationTurnService.',
        'INVALID_INPUT'
      )
    }
    this.executionService = deps.executionService
    this.claimVerifier = deps.claimVerifier
    const inferredDb =
      deps.db ?? (this.messageRepo as unknown as { db?: Database.Database })?.db
    this.timelineResolver =
      deps.timelineResolver ??
      (inferredDb ? new ConversationTimelineResolver(inferredDb) : undefined)
  }

  /**
   * Returns whether a conversation (or specific branch when branchId is provided)
   * currently has an active turn or agent task in progress.
   */
  public isGenerating(conversationId: string, branchId?: string | null): boolean {
    if (branchId !== undefined) {
      return this.activeTurns.has(toTurnLockKey(conversationId, branchId))
    }
    const prefix = `${conversationId}::`
    for (const key of this.activeTurns) {
      if (key.startsWith(prefix)) {
        return true
      }
    }
    return false
  }

  /**
   * Returns whether a conversation is currently undergoing deletion.
   */
  public isDeleting(conversationId: string): boolean {
    return this.deletingConversations.has(conversationId)
  }

  /**
   * Returns whether any branch inside the supplied subtree list is actively generating or deleting.
   */
  public isBranchSubtreeBusy(conversationId: string, branchIds: readonly string[]): boolean {
    if (this.deletingConversations.has(conversationId)) {
      return true
    }
    for (const bid of branchIds) {
      const key = toTurnLockKey(conversationId, bid)
      if (this.activeTurns.has(key) || this.deletingBranches.has(key)) {
        return true
      }
    }
    return false
  }

  /**
   * Acquires an in-memory deletion lock on an entire canonical conversation.
   * Rejects if generation is active on Main Trunk or ANY branch.
   */
  public acquireDeletionLock(conversationId: string): void {
    if (this.isGenerating(conversationId)) {
      throw new ConversationTurnError(
        'Cannot delete conversation while generation is in progress. Please stop generation first.',
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    if (this.deletingConversations.has(conversationId)) {
      throw new ConversationTurnError(
        'Conversation deletion is already in progress.',
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    this.deletingConversations.add(conversationId)
  }

  /**
   * Releases an in-memory deletion lock on a conversation.
   */
  public releaseDeletionLock(conversationId: string): void {
    this.deletingConversations.delete(conversationId)
  }

  /**
   * Acquires deletion locks across a branch and all of its descendants atomically.
   */
  public acquireBranchDeletionLock(conversationId: string, branchIds: readonly string[]): void {
    if (this.deletingConversations.has(conversationId)) {
      throw new ConversationTurnError(
        'Conversation deletion is already in progress.',
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    for (const bid of branchIds) {
      const key = toTurnLockKey(conversationId, bid)
      if (this.activeTurns.has(key)) {
        throw new ConversationTurnError(
          'Cannot delete branch while generation is in progress. Please stop generation first.',
          'CONCURRENT_TURN_ACTIVE'
        )
      }
      if (this.deletingBranches.has(key)) {
        throw new ConversationTurnError(
          'Branch deletion is already in progress.',
          'CONCURRENT_TURN_ACTIVE'
        )
      }
    }
    for (const bid of branchIds) {
      this.deletingBranches.add(toTurnLockKey(conversationId, bid))
    }
  }

  /**
   * Releases branch deletion locks acquired via acquireBranchDeletionLock.
   */
  public releaseBranchDeletionLock(conversationId: string, branchIds: readonly string[]): void {
    for (const bid of branchIds) {
      this.deletingBranches.delete(toTurnLockKey(conversationId, bid))
    }
  }

  /**
   * Acquires an in-memory lock for an agent task scoped to a conversation or branch.
   */
  public acquireAgentTaskLock(conversationId: string, branchId?: string | null): void {
    const lockKey = toTurnLockKey(conversationId, branchId ?? null)
    if (this.activeTurns.has(lockKey)) {
      throw new ConversationTurnError(
        `A generation is already in progress for conversation '${conversationId}'.`,
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    if (this.deletingConversations.has(conversationId) || this.deletingBranches.has(lockKey)) {
      throw new ConversationTurnError(
        `Conversation '${conversationId}' is currently undergoing deletion.`,
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    this.activeTurns.add(lockKey)
  }

  /**
   * Releases an in-memory lock for an agent task.
   */
  public releaseAgentTaskLock(conversationId: string, branchId?: string | null): void {
    this.activeTurns.delete(toTurnLockKey(conversationId, branchId ?? null))
  }

  /**
   * Returns the number of currently active generation operations across all conversations.
   */
  public getActiveTurnCount(): number {
    return this.activeTurns.size
  }

  /**
   * Initiates a new conversation turn:
   * 1. Pre-flight validation & abort check.
   * 2. Turn preparation via ConversationService.
   * 3. User message persistence into SQLite.
   * 4. Streaming execution via ConversationExecutionService.
   * 5. Assistant message persistence with authentic citations.
   * 6. Turn completion.
   */
  public sendMessage(
    sessionId: SessionId,
    request: SendMessageRequest,
    options?: TurnExecutionOptions
  ): ConversationTurnStream {
    // 1. Check early cancellation before any action
    if (options?.abortSignal?.aborted) {
      throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
    }

    // 2. Validate request
    const parsedRequest = sendMessageRequestSchema.safeParse(request)
    if (!parsedRequest.success) {
      const msg = parsedRequest.error.issues.map((i) => i.message).join('; ')
      throw new ConversationTurnError(`Invalid send message request: ${msg}`, 'INVALID_INPUT')
    }
    const validatedRequest = parsedRequest.data

    // Enforce strictly conversational interaction in chat mode
    if (validatedRequest.executionMode !== 'chat') {
      throw new ConversationTurnError('Chat mode does not permit agent execution.', 'INVALID_INPUT')
    }

    const targetBranchId = validatedRequest.branchId ?? null
    const lockKey = toTurnLockKey(validatedRequest.conversationId, targetBranchId)

    // 3. Acquire branch-scoped concurrent turn lock
    if (
      this.activeTurns.has(lockKey) ||
      this.deletingConversations.has(validatedRequest.conversationId) ||
      this.deletingBranches.has(lockKey)
    ) {
      throw new ConversationTurnError(
        `A generation is already in progress for conversation '${validatedRequest.conversationId}'.`,
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    this.activeTurns.add(lockKey)

    // 4. Resolve authoritative conversation record
    const conversation = this.conversationRepo.getByIdOnly(validatedRequest.conversationId)
    if (!conversation) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `Conversation with ID '${validatedRequest.conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }
    if (conversation.archivedAt !== null) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `Conversation '${conversation.title}' is archived and cannot receive new messages.`,
        'CONVERSATION_ARCHIVED'
      )
    }

    // 5. Setup result promise & cancellation controller
    let resolveResult!: (result: ConversationTurnResult) => void
    let rejectResult!: (err: Error) => void
    const resultPromise = new Promise<ConversationTurnResult>((resolve, reject) => {
      resolveResult = resolve
      rejectResult = reject
    })
    resultPromise.catch(() => {})

    const internalController = new AbortController()
    const onCallerAbort = (): void => {
      internalController.abort()
    }
    if (options?.abortSignal) {
      options.abortSignal.addEventListener('abort', onCallerAbort)
    }

    // 6. Return stream wrapper with asynchronous generator
    const generator = this.executeSendTurn(
      sessionId,
      conversation,
      validatedRequest,
      options,
      internalController,
      onCallerAbort,
      resolveResult,
      rejectResult
    )

    return new TurnStreamWrapper(generator, resultPromise)
  }

  /**
   * Retries the latest unanswered user message in a conversation.
   * Reuses the stored user message without duplication, prepares a fresh turn,
   * executes generation, and persists only the resulting assistant response.
   */
  public retryLastUserMessage(
    sessionId: SessionId,
    request: RetryTurnRequest,
    options?: TurnExecutionOptions
  ): ConversationTurnStream {
    // 1. Check early cancellation
    if (options?.abortSignal?.aborted) {
      throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
    }

    // 2. Validate request
    const parsedRequest = retryTurnRequestSchema.safeParse(request)
    if (!parsedRequest.success) {
      const msg = parsedRequest.error.issues.map((i) => i.message).join('; ')
      throw new ConversationTurnError(`Invalid retry turn request: ${msg}`, 'INVALID_INPUT')
    }
    const validatedRequest = parsedRequest.data

    const targetBranchId = validatedRequest.branchId ?? null
    const lockKey = toTurnLockKey(validatedRequest.conversationId, targetBranchId)

    // 3. Acquire branch-scoped concurrent turn lock
    if (
      this.activeTurns.has(lockKey) ||
      this.deletingConversations.has(validatedRequest.conversationId) ||
      this.deletingBranches.has(lockKey)
    ) {
      throw new ConversationTurnError(
        `A generation is already in progress for conversation '${validatedRequest.conversationId}'.`,
        'CONCURRENT_TURN_ACTIVE'
      )
    }
    this.activeTurns.add(lockKey)

    // 4. Resolve authoritative conversation record
    const conversation = this.conversationRepo.getByIdOnly(validatedRequest.conversationId)
    if (!conversation) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `Conversation with ID '${validatedRequest.conversationId}' was not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }
    if (conversation.archivedAt !== null) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `Conversation '${conversation.title}' is archived and cannot receive new messages.`,
        'CONVERSATION_ARCHIVED'
      )
    }

    // 5. Verify message history eligibility on target branch effective timeline
    let history: MessageDto[]
    try {
      history = this.timelineResolver
        ? this.timelineResolver.resolveEffectiveTimeline(conversation.id, targetBranchId)
        : this.messageRepo.listByConversation(
            conversation.id,
            conversation.botId,
            conversation.knowledgeBaseId,
            { branchId: targetBranchId }
          )
    } catch (err) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `Failed to load conversation branch history: ${err instanceof Error ? err.message : String(err)}`,
        'INVALID_INPUT'
      )
    }
    if (history.length === 0) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        'No messages found in conversation to retry.',
        'NO_RETRYABLE_MESSAGE'
      )
    }

    let targetUserMessage: MessageDto | undefined
    let partialAssistantMessageToDelete: MessageDto | undefined

    const latestMessage = history[history.length - 1]
    if (latestMessage.role === 'user') {
      targetUserMessage = latestMessage
    } else if (
      latestMessage.role === 'assistant' &&
      (latestMessage.metadata?.isPartial === true ||
        latestMessage.metadata?.status === 'cancelled' ||
        latestMessage.metadata?.status === 'failed' ||
        latestMessage.metadata?.status === 'interrupted')
    ) {
      const prevMessage = history.length >= 2 ? history[history.length - 2] : null
      if (prevMessage && prevMessage.role === 'user') {
        targetUserMessage = prevMessage
        partialAssistantMessageToDelete = latestMessage
      }
    }

    if (!targetUserMessage) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `The latest message in the conversation has role '${latestMessage.role}' and cannot be retried. An assistant response may already exist.`,
        'NO_RETRYABLE_MESSAGE'
      )
    }

    if (validatedRequest.messageId && targetUserMessage.id !== validatedRequest.messageId) {
      this.activeTurns.delete(lockKey)
      throw new ConversationTurnError(
        `Message '${validatedRequest.messageId}' is not the latest message in this conversation.`,
        'NO_RETRYABLE_MESSAGE'
      )
    }

    // Clean up partial assistant message (only when owned by this branch/trunk)
    if (
      partialAssistantMessageToDelete &&
      (partialAssistantMessageToDelete.branchId ?? null) === targetBranchId
    ) {
      this.messageRepo.delete(partialAssistantMessageToDelete.id)
    }

    // 6. Setup result promise & cancellation controller
    let resolveResult!: (result: ConversationTurnResult) => void
    let rejectResult!: (err: Error) => void
    const resultPromise = new Promise<ConversationTurnResult>((resolve, reject) => {
      resolveResult = resolve
      rejectResult = reject
    })
    resultPromise.catch(() => {})

    const internalController = new AbortController()
    const onCallerAbort = (): void => {
      internalController.abort()
    }
    if (options?.abortSignal) {
      options.abortSignal.addEventListener('abort', onCallerAbort)
    }

    // 7. Return stream wrapper with asynchronous generator
    const generator = this.executeRetryTurn(
      sessionId,
      conversation,
      targetBranchId,
      targetUserMessage,
      options,
      internalController,
      onCallerAbort,
      resolveResult,
      rejectResult
    )

    return new TurnStreamWrapper(generator, resultPromise)
  }

  // ==========================================================================
  // Internal Execution Generators
  // ==========================================================================

  private async *executeSendTurn(
    sessionId: SessionId,
    conversation: { id: string; botId: string; knowledgeBaseId: string; title: string },
    request: SendMessageRequest,
    options: TurnExecutionOptions | undefined,
    internalController: AbortController,
    onCallerAbort: () => void,
    resolveResult: (result: ConversationTurnResult) => void,
    rejectResult: (err: Error) => void
  ): AsyncGenerator<ConversationTurnEvent> {
    let userMessage: MessageDto | undefined
    let assistantMessage: MessageDto | undefined
    let completedSuccessfully = false
    let preparedTurn: PreparedConversationTurn | undefined
    let accumulatedText = ''

    try {
      if (internalController.signal.aborted) {
        throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
      }

      // Step 2: Prepare turn
      preparedTurn = this.conversationService.prepareTurn(sessionId, {
        botId: conversation.botId,
        conversationId: conversation.id,
        branchId: request.branchId ?? null,
        question: request.content,
        topK: options?.topK,
        maxContextTokens: options?.maxContextTokens,
        reservedOutputTokens: options?.reservedOutputTokens
      })

      if (internalController.signal.aborted) {
        throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
      }

      // Step 3: Persist user message before contacting provider
      userMessage = this.persistenceService.persistUserMessage(preparedTurn, request)

      if (internalController.signal.aborted) {
        throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
      }

      // Step 3.5: Knowledge Base Only Pre-Flight Guard (strict_kb_only policy):
      // If retrieval produces NO_RESULTS, RETRIEVAL_DISABLED, or EMPTY_QUERY under strict_kb_only,
      // DO NOT call the AI provider. Produce a deterministic application-owned refusal.
      const preFlightRefusalText = this.getPreFlightRefusalText(preparedTurn)
      if (preFlightRefusalText !== null) {
        const refusalText = preFlightRefusalText

        yield {
          type: 'text_delta',
          textDelta: refusalText
        }

        const syntheticResult: ConversationExecutionResult = {
          assistantText: refusalText,
          finishReason: 'stop',
          durationMs: 0,
          providerId: preparedTurn.providerId,
          modelId: preparedTurn.modelId,
          botId: preparedTurn.botId,
          conversationId: preparedTurn.conversationId,
          citationCandidates: [],
          citationMap: new Map()
        }

        assistantMessage = this.persistenceService.persistAssistantMessage(
          preparedTurn,
          syntheticResult
        )

        completedSuccessfully = true
        const finalResult: ConversationTurnResult = {
          userMessage,
          assistantMessage,
          finishReason: 'stop',
          durationMs: 0
        }

        resolveResult(finalResult)

        yield {
          type: 'finish',
          finishReason: 'stop',
          usage: undefined,
          totalTextLength: refusalText.length,
          durationMs: 0,
          message: assistantMessage
        }
        return
      }

      // Step 4: Execute provider generation (race each step with AbortSignal so hung streams abort immediately)
      const execStream = this.executionService.streamPreparedTurn(preparedTurn, {
        abortSignal: internalController.signal,
        temperature: options?.temperature
      })

      for await (const event of this.iterateWithAbort(execStream, internalController.signal)) {
        if (event.type === 'text_delta') {
          accumulatedText += event.textDelta
          yield event
        } else if (event.type === 'error') {
          const isAbort =
            internalController.signal.aborted || event.error.code === 'OPERATION_ABORTED'
          const turnError = new ConversationTurnError(
            event.error.message,
            isAbort
              ? 'OPERATION_ABORTED'
              : ((event.error.code as ConversationTurnErrorCode) ?? 'EXECUTION_ERROR'),
            event.error.retryable
          )
          let partialMsg: MessageDto | undefined
          if (preparedTurn && accumulatedText.trim().length > 0) {
            try {
              partialMsg = this.persistenceService.persistPartialAssistantMessage(
                preparedTurn,
                accumulatedText,
                {
                  status: isAbort ? 'cancelled' : 'failed',
                  finishReason: isAbort ? 'abort' : 'error',
                  interruptedReason: turnError.message
                }
              )
            } catch {
              // Best effort partial persistence
            }
          }
          rejectResult(turnError)
          yield {
            type: 'error',
            error: {
              code: turnError.code,
              message: turnError.message,
              retryable: turnError.retryable
            },
            partialMessage: partialMsg
          }
          return
        }
      }

      // Step 5: Obtain execution result and validate grounding
      const executionResult = await execStream.getResult()

      const effectiveResult = await this.applyPostFlightResponsePolicy(
        preparedTurn,
        executionResult,
        internalController.signal
      )

      try {
        assistantMessage = this.persistenceService.persistAssistantMessage(
          preparedTurn,
          effectiveResult
        )
      } catch (persistErr) {
        const turnError = new ConversationTurnError(
          persistErr instanceof Error ? persistErr.message : String(persistErr),
          'PERSISTENCE_ERROR',
          false
        )
        rejectResult(turnError)
        yield {
          type: 'error',
          error: {
            code: 'PERSISTENCE_ERROR',
            message: turnError.message,
            retryable: false
          }
        }
        return
      }

      // Step 6: Complete the turn
      completedSuccessfully = true
      const finalResult: ConversationTurnResult = {
        userMessage,
        assistantMessage,
        finishReason: effectiveResult.finishReason,
        durationMs: effectiveResult.durationMs,
        usage: effectiveResult.usage
      }

      resolveResult(finalResult)

      yield {
        type: 'finish',
        finishReason: effectiveResult.finishReason,
        usage: effectiveResult.usage,
        totalTextLength: effectiveResult.assistantText.length,
        durationMs: effectiveResult.durationMs,
        message: assistantMessage
      }
    } catch (err) {
      const normalized = this.normalizeTurnError(err, internalController.signal.aborted)
      let partialMsg: MessageDto | undefined
      if (
        !completedSuccessfully &&
        preparedTurn &&
        accumulatedText.trim().length > 0 &&
        !assistantMessage
      ) {
        try {
          partialMsg = this.persistenceService.persistPartialAssistantMessage(
            preparedTurn,
            accumulatedText,
            {
              status: internalController.signal.aborted ? 'cancelled' : 'failed',
              finishReason: internalController.signal.aborted ? 'abort' : 'error',
              interruptedReason: internalController.signal.aborted
                ? 'Cancelled by user'
                : normalized.message
            }
          )
        } catch {
          // Best effort
        }
      }
      rejectResult(normalized)
      yield {
        type: 'error',
        error: {
          code: normalized.code,
          message: normalized.message,
          retryable: normalized.retryable
        },
        partialMessage: partialMsg
      }
    } finally {
      if (options?.abortSignal) {
        options.abortSignal.removeEventListener('abort', onCallerAbort)
      }
      if (!completedSuccessfully) {
        internalController.abort()
      }
      this.activeTurns.delete(toTurnLockKey(request.conversationId, request.branchId ?? null))
    }
  }

  private async *executeRetryTurn(
    sessionId: SessionId,
    conversation: { id: string; botId: string; knowledgeBaseId: string; title: string },
    branchId: string | null,
    userMessage: MessageDto,
    options: TurnExecutionOptions | undefined,
    internalController: AbortController,
    onCallerAbort: () => void,
    resolveResult: (result: ConversationTurnResult) => void,
    rejectResult: (err: Error) => void
  ): AsyncGenerator<ConversationTurnEvent> {
    let assistantMessage: MessageDto | undefined
    let completedSuccessfully = false
    let preparedTurn: PreparedConversationTurn | undefined
    let accumulatedText = ''

    try {
      if (internalController.signal.aborted) {
        throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
      }

      // Step 1: Rebuild fresh turn without duplicating trailing user message
      preparedTurn = this.conversationService.prepareTurn(sessionId, {
        botId: conversation.botId,
        conversationId: conversation.id,
        branchId,
        question: userMessage.content,
        topK: options?.topK,
        maxContextTokens: options?.maxContextTokens,
        reservedOutputTokens: options?.reservedOutputTokens,
        excludeTrailingMessageId: userMessage.id
      })

      if (internalController.signal.aborted) {
        throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
      }

      // Step 1.5: Knowledge Base Only Pre-Flight Guard (strict_kb_only policy):
      // If retrieval produces NO_RESULTS, RETRIEVAL_DISABLED, or EMPTY_QUERY under strict_kb_only,
      // DO NOT call the AI provider. Produce a deterministic application-owned refusal.
      const preFlightRefusalText = this.getPreFlightRefusalText(preparedTurn)
      if (preFlightRefusalText !== null) {
        const refusalText = preFlightRefusalText

        yield {
          type: 'text_delta',
          textDelta: refusalText
        }

        const syntheticResult: ConversationExecutionResult = {
          assistantText: refusalText,
          finishReason: 'stop',
          durationMs: 0,
          providerId: preparedTurn.providerId,
          modelId: preparedTurn.modelId,
          botId: preparedTurn.botId,
          conversationId: preparedTurn.conversationId,
          citationCandidates: [],
          citationMap: new Map()
        }

        assistantMessage = this.persistenceService.persistAssistantMessage(
          preparedTurn,
          syntheticResult
        )

        completedSuccessfully = true
        const finalResult: ConversationTurnResult = {
          userMessage,
          assistantMessage,
          finishReason: 'stop',
          durationMs: 0
        }

        resolveResult(finalResult)

        yield {
          type: 'finish',
          finishReason: 'stop',
          usage: undefined,
          totalTextLength: refusalText.length,
          durationMs: 0,
          message: assistantMessage
        }
        return
      }

      // Step 2: Execute provider generation (user message is already persisted)
      const execStream = this.executionService.streamPreparedTurn(preparedTurn, {
        abortSignal: internalController.signal,
        temperature: options?.temperature
      })

      for await (const event of this.iterateWithAbort(execStream, internalController.signal)) {
        if (event.type === 'text_delta') {
          accumulatedText += event.textDelta
          yield event
        } else if (event.type === 'error') {
          const isAbort =
            internalController.signal.aborted || event.error.code === 'OPERATION_ABORTED'
          const turnError = new ConversationTurnError(
            event.error.message,
            isAbort
              ? 'OPERATION_ABORTED'
              : ((event.error.code as ConversationTurnErrorCode) ?? 'EXECUTION_ERROR'),
            event.error.retryable
          )
          let partialMsg: MessageDto | undefined
          if (preparedTurn && accumulatedText.trim().length > 0) {
            try {
              partialMsg = this.persistenceService.persistPartialAssistantMessage(
                preparedTurn,
                accumulatedText,
                {
                  status: isAbort ? 'cancelled' : 'failed',
                  finishReason: isAbort ? 'abort' : 'error',
                  interruptedReason: turnError.message
                }
              )
            } catch {
              // Best effort partial persistence
            }
          }
          rejectResult(turnError)
          yield {
            type: 'error',
            error: {
              code: turnError.code,
              message: turnError.message,
              retryable: turnError.retryable
            },
            partialMessage: partialMsg
          }
          return
        }
      }

      // Step 3: Obtain execution result and validate grounding
      const executionResult = await execStream.getResult()

      const effectiveResult = await this.applyPostFlightResponsePolicy(
        preparedTurn,
        executionResult,
        internalController.signal
      )

      try {
        assistantMessage = this.persistenceService.persistAssistantMessage(
          preparedTurn,
          effectiveResult
        )
      } catch (persistErr) {
        const turnError = new ConversationTurnError(
          persistErr instanceof Error ? persistErr.message : String(persistErr),
          'PERSISTENCE_ERROR',
          false
        )
        rejectResult(turnError)
        yield {
          type: 'error',
          error: {
            code: 'PERSISTENCE_ERROR',
            message: turnError.message,
            retryable: false
          }
        }
        return
      }

      // Step 4: Complete the turn
      completedSuccessfully = true
      const finalResult: ConversationTurnResult = {
        userMessage,
        assistantMessage,
        finishReason: effectiveResult.finishReason,
        durationMs: effectiveResult.durationMs,
        usage: effectiveResult.usage
      }

      resolveResult(finalResult)

      yield {
        type: 'finish',
        finishReason: effectiveResult.finishReason,
        usage: effectiveResult.usage,
        totalTextLength: effectiveResult.assistantText.length,
        durationMs: effectiveResult.durationMs,
        message: assistantMessage
      }
    } catch (err) {
      const normalized = this.normalizeTurnError(err, internalController.signal.aborted)
      let partialMsg: MessageDto | undefined
      if (
        !completedSuccessfully &&
        preparedTurn &&
        accumulatedText.trim().length > 0 &&
        !assistantMessage
      ) {
        try {
          partialMsg = this.persistenceService.persistPartialAssistantMessage(
            preparedTurn,
            accumulatedText,
            {
              status: internalController.signal.aborted ? 'cancelled' : 'failed',
              finishReason: internalController.signal.aborted ? 'abort' : 'error',
              interruptedReason: internalController.signal.aborted
                ? 'Cancelled by user'
                : normalized.message
            }
          )
        } catch {
          // Best effort
        }
      }
      rejectResult(normalized)
      yield {
        type: 'error',
        error: {
          code: normalized.code,
          message: normalized.message,
          retryable: normalized.retryable
        },
        partialMessage: partialMsg
      }
    } finally {
      if (options?.abortSignal) {
        options.abortSignal.removeEventListener('abort', onCallerAbort)
      }
      if (!completedSuccessfully) {
        internalController.abort()
      }
      this.activeTurns.delete(conversation.id)
    }
  }

  // ==========================================================================
  // Private Response Policy Helpers
  // ==========================================================================

  private async *iterateWithAbort<T>(
    iterable: AsyncIterable<T>,
    signal: AbortSignal
  ): AsyncGenerator<T> {
    const iterator = iterable[Symbol.asyncIterator]()
    let abortedWhileWaiting = false
    let onAbort: (() => void) | undefined

    const abortPromise = new Promise<{ done: true; value: undefined }>((resolve) => {
      if (signal.aborted) {
        abortedWhileWaiting = true
        resolve({ done: true, value: undefined })
        return
      }
      onAbort = () => {
        abortedWhileWaiting = true
        resolve({ done: true, value: undefined })
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })

    try {
      while (true) {
        const nextPromise = iterator.next()
        // Prevent unhandled rejection if iterator rejects after we raced away on abort
        nextPromise.catch(() => {})

        if (signal.aborted) {
          // Allow synchronous/microtask abort checks inside the stream to execute without hanging
          await Promise.race([nextPromise, Promise.resolve()])
          throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
        }

        const step = await Promise.race([nextPromise, abortPromise])
        if (abortedWhileWaiting || signal.aborted) {
          throw new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
        }
        if (step.done) {
          return
        }
        yield step.value
      }
    } finally {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
      if (typeof iterator.return === 'function') {
        void iterator.return().catch(() => {})
      }
    }
  }

  private getPreFlightRefusalText(preparedTurn: PreparedConversationTurn): string | null {
    const responsePolicy = preparedTurn.responsePolicy ?? DEFAULT_BOT_RESPONSE_POLICY
    if (responsePolicy !== 'strict_kb_only') {
      return null
    }

    const assessment = preparedTurn.retrievalAssessment
    if (preparedTurn.retrievalStatus === 'NO_RESULTS') {
      const reason =
        assessment?.outcome === 'no_usable_kb'
          ? assessment.kbReadySourceCount > 0
            ? 'sources_not_ready'
            : 'no_indexed_chunks'
          : 'fts_no_match'
      console.warn(
        '[KB_ONLY_REFUSAL]',
        JSON.stringify({
          surface: 'chat_turn',
          botId: preparedTurn.botId,
          knowledgeBaseId: preparedTurn.knowledgeBaseId ?? 'unknown',
          reason,
          kbReadySourceCount: assessment?.kbReadySourceCount ?? 0,
          kbChunkCount: assessment?.kbChunkCount ?? 0
        })
      )
      return KnowledgeBaseOnlyPolicy.getNoResultsResponse()
    }
    if (preparedTurn.retrievalStatus === 'RETRIEVAL_DISABLED') {
      console.warn(
        '[KB_ONLY_REFUSAL]',
        JSON.stringify({
          surface: 'chat_turn',
          botId: preparedTurn.botId,
          knowledgeBaseId: preparedTurn.knowledgeBaseId ?? 'unknown',
          reason: 'retrieval_disabled'
        })
      )
      return KnowledgeBaseOnlyPolicy.getRetrievalDisabledResponse()
    }
    if (preparedTurn.retrievalStatus === 'EMPTY_QUERY') {
      console.warn(
        '[KB_ONLY_REFUSAL]',
        JSON.stringify({
          surface: 'chat_turn',
          botId: preparedTurn.botId,
          knowledgeBaseId: preparedTurn.knowledgeBaseId ?? 'unknown',
          reason: 'empty_query',
          kbReadySourceCount: assessment?.kbReadySourceCount ?? 0,
          kbChunkCount: assessment?.kbChunkCount ?? 0
        })
      )
      return KnowledgeBaseOnlyPolicy.getEmptyQueryResponse()
    }

    return null
  }

  private async applyPostFlightResponsePolicy(
    preparedTurn: PreparedConversationTurn,
    executionResult: ConversationExecutionResult,
    abortSignal?: AbortSignal
  ): Promise<ConversationExecutionResult> {
    const finalizationStartMs = performance.now()
    const responsePolicy = preparedTurn.responsePolicy ?? DEFAULT_BOT_RESPONSE_POLICY
    const validation = await GroundingValidator.validateResponse({
      assistantText: executionResult.assistantText,
      responsePolicy,
      retrievalStatus: preparedTurn.retrievalStatus,
      retrievalAssessment: preparedTurn.retrievalAssessment,
      citationMap: preparedTurn.citationMap,
      retrievedChunks: preparedTurn.retrievedChunks,
      authoritativeKnowledgeBaseId: preparedTurn.knowledgeBaseId,
      claimVerifier: this.claimVerifier,
      abortSignal
    })
    const finalizationMs = Math.max(0, Math.round(performance.now() - finalizationStartMs))

    if (responsePolicy === 'strict_kb_only' && !validation.isValid) {
      return {
        ...executionResult,
        assistantText: validation.sanitizedContent,
        validatedClaims: [],
        webSources: undefined,
        finalizationMs
      }
    }

    return {
      ...executionResult,
      validatedClaims: validation.claims,
      finalizationMs
    }
  }

  // ==========================================================================
  // Private Error Normalization
  // ==========================================================================

  private normalizeTurnError(err: unknown, wasAborted: boolean): ConversationTurnError {
    if (wasAborted) {
      return new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
    }

    if (err instanceof ConversationTurnError) {
      return err
    }

    if (err instanceof ConversationExecutionError) {
      return new ConversationTurnError(
        err.message,
        (err.code as ConversationTurnErrorCode) ?? 'EXECUTION_ERROR',
        err.retryable
      )
    }

    if (err instanceof ConversationServiceError) {
      return new ConversationTurnError(
        err.message,
        (err.code as ConversationTurnErrorCode) ?? 'INVALID_INPUT',
        false
      )
    }

    if (err instanceof ConversationPersistenceError) {
      return new ConversationTurnError(
        err.message,
        (err.code as ConversationTurnErrorCode) ?? 'PERSISTENCE_ERROR',
        false
      )
    }

    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('abort') || message.includes('Abort')) {
      return new ConversationTurnError('Operation was aborted by client.', 'OPERATION_ABORTED')
    }

    return new ConversationTurnError(message, 'EXECUTION_ERROR', false)
  }
}
