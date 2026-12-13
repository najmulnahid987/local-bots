import type Database from 'better-sqlite3'
import {
  toConversationBranchDto,
  toMessageDto,
  type ConversationBranchDto,
  type MessageDto
} from '../../shared/conversations'
import { idSchema, RepositoryError } from '../database/repositories/types'

export type ConversationTimelineErrorCode =
  | 'INVALID_INPUT'
  | 'BRANCH_NOT_FOUND'
  | 'INVALID_LINEAGE'
  | 'FORK_MESSAGE_INVALID'
  | 'PERSISTENCE_ERROR'

export class ConversationTimelineError extends Error {
  readonly code: ConversationTimelineErrorCode

  constructor(message: string, code: ConversationTimelineErrorCode = 'INVALID_INPUT') {
    super(message)
    this.name = 'ConversationTimelineError'
    this.code = code
    Object.setPrototypeOf(this, ConversationTimelineError.prototype)
  }
}

interface BranchRow {
  id: string
  conversation_id: string
  bot_id: string
  knowledge_base_id: string
  parent_branch_id: string | null
  fork_message_id: string
  fork_message_created_at: number
  title: string
  created_at: number
  updated_at: number
}

interface MessageRow {
  id: string
  conversation_id: string
  segment_id: string | null
  branch_id: string | null
  role: string
  content: string
  content_format: string
  metadata_json: string
  token_usage_json: string
  created_at: number
}

const MAX_BRANCH_LINEAGE_DEPTH = 100

/**
 * Centralized Main-process resolver reconstructing effective message timelines for
 * Orbit's Main Trunk and arbitrarily nested conversation branches without duplicating prefixes.
 *
 * Security & Consistency Invariants:
 * 1. Scopes every query strictly by authoritative canonical conversationId.
 * 2. Preserves Main Trunk segment_order -> created_at -> id deterministic ordering.
 * 3. Never includes sibling branch messages or parent messages created after a fork point.
 * 4. Validates fork messages against the active parent's resolved effective timeline.
 */
export class ConversationTimelineResolver {
  private readonly db: Database.Database

  constructor(db: Database.Database) {
    if (!db) {
      throw new RepositoryError('Database instance is required for ConversationTimelineResolver.')
    }
    this.db = db
  }

  /**
   * Resolves the chronological effective message timeline for either the Main Trunk
   * (branchId = null/undefined) or any branch within the canonical conversation.
   */
  public resolveEffectiveTimeline(conversationId: string, branchId?: string | null): MessageDto[] {
    this.assertValidUuid(conversationId, 'Conversation')
    if (branchId === undefined || branchId === null) {
      return this.loadMainTrunkMessages(conversationId)
    }

    this.assertValidUuid(branchId, 'Branch')

    const branchRows = this.db
      .prepare(
        `SELECT id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
                fork_message_id, fork_message_created_at, title, created_at, updated_at
         FROM conversation_branches
         WHERE conversation_id = ?`
      )
      .all(conversationId) as BranchRow[]

    const branchMap = new Map<string, ConversationBranchDto>()
    for (const row of branchRows) {
      branchMap.set(row.id, toConversationBranchDto(row))
    }

    // Build root-to-leaf ancestor chain [rootBranch, ..., requestedBranch]
    const chain: ConversationBranchDto[] = []
    const visited = new Set<string>()
    let cursorId: string | null = branchId
    let depth = 0

    while (cursorId !== null) {
      if (visited.has(cursorId)) {
        throw new ConversationTimelineError(
          `Circular branch lineage detected involving branch '${cursorId}'.`,
          'INVALID_LINEAGE'
        )
      }
      if (depth >= MAX_BRANCH_LINEAGE_DEPTH) {
        throw new ConversationTimelineError(
          `Branch nesting exceeded maximum depth (${MAX_BRANCH_LINEAGE_DEPTH}).`,
          'INVALID_LINEAGE'
        )
      }

      const branch = branchMap.get(cursorId)
      if (!branch) {
        const message =
          cursorId === branchId
            ? `Branch '${branchId}' does not exist in conversation '${conversationId}'.`
            : `Ancestor branch '${cursorId}' does not exist in conversation '${conversationId}'.`
        throw new ConversationTimelineError(message, 'BRANCH_NOT_FOUND')
      }

      visited.add(cursorId)
      chain.unshift(branch)
      cursorId = branch.parentBranchId
      depth++
    }

    const ancestorIds = chain.map((b) => b.id)
    const placeholders = ancestorIds.map(() => '?').join(', ')

    const rawRows = this.db
      .prepare(
        `SELECT m.id, m.conversation_id, m.segment_id, m.branch_id, m.role, m.content,
                m.content_format, m.metadata_json, m.token_usage_json, m.created_at
         FROM messages m
         LEFT JOIN conversation_segments cs ON cs.id = m.segment_id
         WHERE m.conversation_id = ?
           AND (m.branch_id IS NULL OR m.branch_id IN (${placeholders}))
         ORDER BY COALESCE(cs.segment_order, 2147483647) ASC, m.created_at ASC, m.id ASC`
      )
      .all(conversationId, ...ancestorIds) as MessageRow[]

    const mainBucket: MessageDto[] = []
    const branchBuckets = new Map<string, MessageDto[]>()
    for (const row of rawRows) {
      const dto = toMessageDto(row)
      if (!dto.branchId) {
        mainBucket.push(dto)
      } else {
        const bucket = branchBuckets.get(dto.branchId) ?? []
        bucket.push(dto)
        branchBuckets.set(dto.branchId, bucket)
      }
    }

    let timeline: MessageDto[] = mainBucket
    for (const ancestorBranch of chain) {
      const forkIndex = timeline.findIndex((m) => m.id === ancestorBranch.forkMessageId)
      if (forkIndex === -1) {
        throw new ConversationTimelineError(
          `Fork message '${ancestorBranch.forkMessageId}' for branch '${ancestorBranch.id}' is not present in its parent timeline.`,
          'INVALID_LINEAGE'
        )
      }
      const prefix = timeline.slice(0, forkIndex + 1)
      const ownMessages = branchBuckets.get(ancestorBranch.id) ?? []
      timeline = [...prefix, ...ownMessages]
    }

    return timeline
  }

  /**
   * Validates that a branch fork targets a persisted user/assistant message visible
   * within the selected parent's effective timeline inside the canonical conversation.
   */
  public assertValidBranchFork(
    conversationId: string,
    parentBranchId: string | null,
    forkMessageId: string
  ): MessageDto {
    this.assertValidUuid(conversationId, 'Conversation')
    this.assertValidUuid(forkMessageId, 'Message')
    if (parentBranchId !== null) {
      this.assertValidUuid(parentBranchId, 'Parent Branch')
    }

    const parentTimeline = this.resolveEffectiveTimeline(conversationId, parentBranchId)
    const forkMessage = parentTimeline.find((m) => m.id === forkMessageId)

    if (!forkMessage) {
      throw new ConversationTimelineError(
        `Fork message '${forkMessageId}' does not exist in the selected parent timeline of conversation '${conversationId}'.`,
        'FORK_MESSAGE_INVALID'
      )
    }

    if (forkMessage.role !== 'user' && forkMessage.role !== 'assistant') {
      throw new ConversationTimelineError(
        `Only persisted user or assistant messages can start a branch (received role '${forkMessage.role}').`,
        'FORK_MESSAGE_INVALID'
      )
    }

    return forkMessage
  }

  private loadMainTrunkMessages(conversationId: string): MessageDto[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.conversation_id, m.segment_id, m.branch_id, m.role, m.content,
                m.content_format, m.metadata_json, m.token_usage_json, m.created_at
         FROM messages m
         LEFT JOIN conversation_segments cs ON cs.id = m.segment_id
         WHERE m.conversation_id = ? AND m.branch_id IS NULL
         ORDER BY COALESCE(cs.segment_order, 2147483647) ASC, m.created_at ASC, m.id ASC`
      )
      .all(conversationId) as MessageRow[]
    return rows.map(toMessageDto)
  }

  private assertValidUuid(value: string, label: string): void {
    const parsed = idSchema.safeParse(value)
    if (!parsed.success) {
      throw new ConversationTimelineError(
        `Invalid ${label} identifier: '${value}'. Must be a valid UUIDv4 string.`,
        'INVALID_INPUT'
      )
    }
  }
}
