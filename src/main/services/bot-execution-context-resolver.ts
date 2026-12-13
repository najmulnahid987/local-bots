import type Database from 'better-sqlite3'
import {
  DEFAULT_BOT_FILE_ACCESS_MODE,
  DEFAULT_BOT_RESPONSE_POLICY,
  type BotFileAccessMode,
  type BotResponsePolicy
} from '../../shared/bots'
import { CANONICAL_BOT_TOOLS, isBotToolEnabled, type CanonicalBotTool } from '../../shared/agents'
import type { ConversationBranchDto, ConversationDto, MessageDto } from '../../shared/conversations'
import type { Bot, KnowledgeBase, ToolPermission } from '../database/repositories/types'
import type { BotRepository } from '../database/repositories/bot-repository'
import type { KnowledgeBaseRepository } from '../database/repositories/knowledge-base-repository'
import type { ConversationRepository } from '../database/repositories/conversation-repository'
import { ConversationBranchRepository } from '../database/repositories/conversation-branch-repository'
import type { MessageRepository } from '../database/repositories/message-repository'
import { BotMemoryRepository } from '../database/repositories/bot-memory-repository'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import type { ActiveWorkspaceContext, SessionId } from './active-workspace-context'
import { BotFileAccessService, type BotFileAccessResolution } from './bot-file-access-service'
import {
  BotMemoryService,
  BotMemoryServiceError,
  type BotMemoryContextSelectionResult
} from './bot-memory-service'
import {
  ConversationTimelineError,
  ConversationTimelineResolver
} from './conversation-timeline-resolver'

// ============================================================================
// Error Contracts
// ============================================================================

export type BotExecutionContextErrorCode =
  | 'INVALID_INPUT'
  | 'NO_ACTIVE_WORKSPACE'
  | 'KB_NOT_FOUND'
  | 'KB_ARCHIVED'
  | 'BOT_NOT_FOUND'
  | 'BOT_ARCHIVED'
  | 'BOT_KB_MISMATCH'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONVERSATION_ARCHIVED'
  | 'CONVERSATION_MISMATCH'
  | 'BRANCH_NOT_FOUND'
  | 'BRANCH_INVALID'
  | 'RETRIEVAL_ERROR'

export class BotExecutionContextError extends Error {
  public readonly code: BotExecutionContextErrorCode

  constructor(message: string, code: BotExecutionContextErrorCode) {
    super(message)
    this.name = 'BotExecutionContextError'
    this.code = code
    Object.setPrototypeOf(this, BotExecutionContextError.prototype)
  }
}

// ============================================================================
// Resolution Input & Output Contracts
// ============================================================================

export interface BotExecutionContextDependencies {
  readonly db?: Database.Database
  readonly activeWorkspaceContext?: ActiveWorkspaceContext
  readonly kbRepo?: KnowledgeBaseRepository
  readonly botRepo: BotRepository
  readonly conversationRepo: ConversationRepository
  readonly branchRepo?: ConversationBranchRepository
  readonly messageRepo?: MessageRepository
  readonly timelineResolver?: ConversationTimelineResolver
  readonly botMemoryService?: BotMemoryService
  readonly fileAccessService?: BotFileAccessService
}

export interface ResolveBotExecutionContextRequest {
  readonly sessionId?: SessionId
  readonly requireActiveWorkspace?: boolean
  readonly botId: string
  readonly conversationId: string
  readonly branchId?: string | null
  readonly excludeTrailingMessageId?: string
  readonly includeHistory?: boolean
  readonly includeMemoryContext?: boolean
  readonly includeFileAccess?: boolean
}

export interface BotExecutionLineageSnapshot {
  readonly parentBotId: string | null
  readonly parentBotNameSnapshot: string | null
  readonly branchedAt: number | null
}

/**
 * Credential-free, deterministically ordered execution context resolved in the Main process
 * for both Normal Chat turns and Bounded Agent Mode tasks.
 *
 * Precedence layers:
 * 1. Security & Authoritative Identity (session -> active KB -> Bot -> canonical conversation -> branch)
 * 2. Bot-Owned Configuration Snapshot (NO live parent inheritance at runtime)
 * 3. Bot-Owned Memory (active Bot + authoritative KB only; never parent or sibling memory)
 * 4. Authorized Document Scope (`all_kb_documents` vs `selected_documents` + prioritization)
 * 5. Conversation History (Main Trunk or nested branch effective timeline, deduplicated)
 * 6. Response Policy & Grounding Guardrails (governed by caller/policy layer)
 * 7. Tool Permissions & Agent Execution (Bot's own tool permissions only)
 */
export interface ResolvedBotExecutionContext {
  // Layer 1: Security & Authoritative Identity
  readonly knowledgeBaseId: string
  readonly knowledgeBase?: KnowledgeBase
  readonly bot: Bot
  readonly conversation: ConversationDto
  readonly branchId: string | null
  readonly activeBranch: ConversationBranchDto | null

  // Layer 2: Bot-Owned Configuration Snapshot (never inherits parent live config)
  readonly lineage: BotExecutionLineageSnapshot
  readonly modelId: string
  readonly systemPrompt: string
  readonly responsePolicy: BotResponsePolicy
  readonly fileAccessMode: BotFileAccessMode
  readonly providerConnectionId: string | null

  // Layer 3: Bot-Owned Memory
  readonly memoryContext?: BotMemoryContextSelectionResult

  // Layer 4: Authorized Document Scope
  readonly fileAccess?: BotFileAccessResolution

  // Layer 5: Conversation History
  readonly history: readonly MessageDto[]

  // Layer 7: Tool Permissions
  readonly toolPermissions: readonly ToolPermission[]
  readonly enabledCanonicalTools: readonly CanonicalBotTool[]
}

// ============================================================================
// Resolver Implementation
// ============================================================================

/**
 * Unified Main-process context resolver shared across Normal Chat (`ConversationService`),
 * Agent Mode (`AgentTaskService` / `BoundedAgentRuntime`), RAG (`BotRagService`),
 * Knowledge Base tools, and memory resolution.
 */
export class BotExecutionContextResolver {
  private readonly activeWorkspaceContext?: ActiveWorkspaceContext
  private readonly kbRepo?: KnowledgeBaseRepository
  private readonly botRepo: BotRepository
  private readonly conversationRepo: ConversationRepository
  private readonly branchRepo?: ConversationBranchRepository
  private readonly messageRepo?: MessageRepository
  private readonly timelineResolver?: ConversationTimelineResolver
  private readonly botMemoryService?: BotMemoryService
  private readonly fileAccessService?: BotFileAccessService

  constructor(deps: BotExecutionContextDependencies) {
    if (!deps || !deps.botRepo || !deps.conversationRepo) {
      throw new BotExecutionContextError(
        'botRepo and conversationRepo are required for BotExecutionContextResolver.',
        'INVALID_INPUT'
      )
    }

    const inferredDb =
      deps.db ??
      (deps.conversationRepo as unknown as { db?: Database.Database })?.db ??
      (deps.botRepo as unknown as { db?: Database.Database })?.db

    this.activeWorkspaceContext = deps.activeWorkspaceContext
    this.kbRepo = deps.kbRepo
    this.botRepo = deps.botRepo
    this.conversationRepo = deps.conversationRepo

    this.branchRepo =
      deps.branchRepo ?? (inferredDb ? new ConversationBranchRepository(inferredDb) : undefined)
    this.messageRepo = deps.messageRepo
    this.timelineResolver =
      deps.timelineResolver ??
      (inferredDb ? new ConversationTimelineResolver(inferredDb) : undefined)

    this.botMemoryService =
      deps.botMemoryService ??
      (inferredDb
        ? new BotMemoryService({
            db: inferredDb,
            botRepo: deps.botRepo,
            botMemoryRepo: new BotMemoryRepository(inferredDb)
          })
        : undefined)

    this.fileAccessService =
      deps.fileAccessService ??
      (inferredDb
        ? new BotFileAccessService({
            botRepo: deps.botRepo,
            sourceRepo: new KnowledgeSourceRepository(inferredDb),
            connectionRepo: new BotFileConnectionRepository(inferredDb)
          })
        : undefined)
  }

  /**
   * Resolves all authoritative Phase 15 execution layers in strict precedence order.
   * Never reads, decrypts, caches, or exposes provider credentials or API secrets.
   */
  public resolve(request: ResolveBotExecutionContextRequest): ResolvedBotExecutionContext {
    // ------------------------------------------------------------------------
    // Layer 1: Security & Authoritative Identity
    // ------------------------------------------------------------------------
    let activeKbId: string | undefined
    let activeKb: KnowledgeBase | undefined

    if (request.requireActiveWorkspace) {
      if (!this.activeWorkspaceContext || request.sessionId === undefined) {
        throw new BotExecutionContextError(
          'No active Knowledge Base workspace found for this session.',
          'NO_ACTIVE_WORKSPACE'
        )
      }
    }

    if (this.activeWorkspaceContext && request.sessionId !== undefined) {
      try {
        activeKbId = this.activeWorkspaceContext.getActiveWorkspaceId(request.sessionId)
      } catch (err) {
        throw new BotExecutionContextError(
          `No active workspace for session: ${err instanceof Error ? err.message : String(err)}`,
          'NO_ACTIVE_WORKSPACE'
        )
      }

      if (this.kbRepo) {
        activeKb = this.kbRepo.getById(activeKbId) ?? undefined
        if (!activeKb) {
          throw new BotExecutionContextError(
            `Active Knowledge Base '${activeKbId}' not found.`,
            'KB_NOT_FOUND'
          )
        }
        if (activeKb.archived_at !== null) {
          throw new BotExecutionContextError(
            `Active Knowledge Base '${activeKb.name}' is archived.`,
            'KB_ARCHIVED'
          )
        }
      }
    }

    // Authoritative Bot lookup (never trust caller-supplied knowledgeBaseId)
    const bot =
      typeof this.botRepo.getByIdOnly === 'function'
        ? this.botRepo.getByIdOnly(request.botId)
        : activeKbId
          ? this.botRepo.getById(request.botId, activeKbId)
          : undefined

    if (!bot) {
      throw new BotExecutionContextError(
        `Bot with ID '${request.botId}' not found.`,
        'BOT_NOT_FOUND'
      )
    }

    if (bot.status === 'archived') {
      throw new BotExecutionContextError(
        `Bot '${bot.name}' is archived and cannot execute.`,
        'BOT_ARCHIVED'
      )
    }

    if (activeKbId && bot.knowledgeBaseId !== activeKbId) {
      throw new BotExecutionContextError(
        `Bot '${bot.id}' does not belong to the active Knowledge Base '${activeKbId}'.`,
        'BOT_KB_MISMATCH'
      )
    }

    // Verify Bot's authoritative parent Knowledge Base exists and is active
    let parentKb = activeKb
    if (!parentKb && this.kbRepo) {
      parentKb = this.kbRepo.getById(bot.knowledgeBaseId) ?? undefined
      if (!parentKb) {
        throw new BotExecutionContextError(
          `Parent Knowledge Base '${bot.knowledgeBaseId}' not found for Bot '${bot.name}'.`,
          'KB_NOT_FOUND'
        )
      }
      if (parentKb.archived_at !== null) {
        throw new BotExecutionContextError(
          `Parent Knowledge Base '${parentKb.name}' is archived.`,
          'KB_ARCHIVED'
        )
      }
    }

    // Resolve and validate canonical Conversation ownership
    const conversation =
      typeof this.conversationRepo.getByIdOnly === 'function'
        ? this.conversationRepo.getByIdOnly(request.conversationId)
        : this.conversationRepo.getById(request.conversationId, bot.id, bot.knowledgeBaseId)

    if (!conversation) {
      throw new BotExecutionContextError(
        `Conversation '${request.conversationId}' not found.`,
        'CONVERSATION_NOT_FOUND'
      )
    }

    if (conversation.archivedAt !== null) {
      throw new BotExecutionContextError(
        `Conversation '${conversation.title}' is archived and cannot receive tasks or messages.`,
        'CONVERSATION_ARCHIVED'
      )
    }

    if (conversation.botId !== bot.id) {
      throw new BotExecutionContextError(
        `Conversation '${conversation.id}' belongs to Bot '${conversation.botId}', not requested Bot '${bot.id}'.`,
        'CONVERSATION_MISMATCH'
      )
    }

    if (conversation.knowledgeBaseId !== bot.knowledgeBaseId) {
      throw new BotExecutionContextError(
        `Conversation '${conversation.id}' belongs to Knowledge Base '${conversation.knowledgeBaseId}', not Bot parent KB '${bot.knowledgeBaseId}'.`,
        'CONVERSATION_MISMATCH'
      )
    }

    // Validate optional branch ownership within the canonical conversation
    const branchId = request.branchId ?? null
    let activeBranch: ConversationBranchDto | null = null
    if (branchId !== null && this.branchRepo) {
      activeBranch = this.branchRepo.getById(branchId, conversation.id) ?? null
      if (!activeBranch) {
        throw new BotExecutionContextError(
          `Branch '${branchId}' does not exist in conversation '${conversation.id}'.`,
          'BRANCH_NOT_FOUND'
        )
      }
      if (activeBranch.botId !== bot.id || activeBranch.knowledgeBaseId !== bot.knowledgeBaseId) {
        throw new BotExecutionContextError(
          `Branch '${branchId}' does not match Bot '${bot.id}' or Knowledge Base '${bot.knowledgeBaseId}'.`,
          'BRANCH_INVALID'
        )
      }
    }

    // ------------------------------------------------------------------------
    // Layer 2: Bot-Owned Configuration Snapshot (no live parent inheritance)
    // ------------------------------------------------------------------------
    const responsePolicy: BotResponsePolicy = bot.responsePolicy ?? DEFAULT_BOT_RESPONSE_POLICY
    const fileAccessMode: BotFileAccessMode = bot.fileAccessMode ?? DEFAULT_BOT_FILE_ACCESS_MODE

    const lineage: BotExecutionLineageSnapshot = {
      parentBotId: bot.parentBotId ?? null,
      parentBotNameSnapshot: bot.parentBotNameSnapshot ?? null,
      branchedAt: bot.branchedAt ?? null
    }

    // ------------------------------------------------------------------------
    // Layer 3: Bot-Owned Memory (strictly scoped to active Bot + active KB)
    // ------------------------------------------------------------------------
    let memoryContext: BotMemoryContextSelectionResult | undefined
    if (request.includeMemoryContext !== false && this.botMemoryService) {
      try {
        memoryContext = this.botMemoryService.getMemoryContext(bot.id)
      } catch (err) {
        if (err instanceof BotMemoryServiceError) {
          if (err.code === 'BOT_NOT_FOUND') {
            throw new BotExecutionContextError(err.message, 'BOT_NOT_FOUND')
          }
          if (err.code === 'BOT_ARCHIVED') {
            throw new BotExecutionContextError(err.message, 'BOT_ARCHIVED')
          }
          throw new BotExecutionContextError(
            `Memory retrieval error: ${err.message}`,
            'RETRIEVAL_ERROR'
          )
        }
        throw new BotExecutionContextError(
          `Unexpected memory retrieval error: ${err instanceof Error ? err.message : String(err)}`,
          'RETRIEVAL_ERROR'
        )
      }
    }

    // ------------------------------------------------------------------------
    // Layer 4: Authorized Document Scope (BotFileAccessService enforcement)
    // ------------------------------------------------------------------------
    let fileAccess: BotFileAccessResolution | undefined
    if (request.includeFileAccess !== false && this.fileAccessService) {
      fileAccess = this.fileAccessService.resolveBotFileAccess(bot.id)
    }

    // ------------------------------------------------------------------------
    // Layer 5: Conversation History (effective branch timeline, deduplicated)
    // ------------------------------------------------------------------------
    let history: MessageDto[] = []
    if (request.includeHistory !== false) {
      if (this.timelineResolver) {
        try {
          history = this.timelineResolver.resolveEffectiveTimeline(conversation.id, branchId)
        } catch (err) {
          if (err instanceof ConversationTimelineError) {
            throw new BotExecutionContextError(
              err.message,
              err.code === 'BRANCH_NOT_FOUND' ? 'BRANCH_NOT_FOUND' : 'BRANCH_INVALID'
            )
          }
          throw err
        }
      } else if (this.messageRepo) {
        history = this.messageRepo.listByConversation(
          conversation.id,
          bot.id,
          bot.knowledgeBaseId,
          { branchId }
        )
      }

      if (request.excludeTrailingMessageId && history.length > 0) {
        const lastMsg = history[history.length - 1]
        if (lastMsg.id === request.excludeTrailingMessageId) {
          history = history.slice(0, -1)
        }
      }
    }

    // ------------------------------------------------------------------------
    // Layer 7: Tool Permissions (active Bot's own permissions only)
    // ------------------------------------------------------------------------
    const enabledCanonicalTools = CANONICAL_BOT_TOOLS.filter((tool) =>
      isBotToolEnabled(bot.toolPermissions, tool)
    )

    return {
      knowledgeBaseId: bot.knowledgeBaseId,
      knowledgeBase: parentKb,
      bot,
      conversation,
      branchId,
      activeBranch,
      lineage,
      modelId: bot.modelId,
      systemPrompt: bot.systemPrompt,
      responsePolicy,
      fileAccessMode,
      providerConnectionId: bot.providerConnectionId,
      memoryContext,
      fileAccess,
      history,
      toolPermissions: bot.toolPermissions,
      enabledCanonicalTools
    }
  }
}
