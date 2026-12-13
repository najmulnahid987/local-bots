import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  branchTitleSchema,
  toConversationBranchDto,
  type ConversationBranchDto,
  type DeleteBranchResultDto
} from '../../../shared/conversations'
import { idSchema, RepositoryError, ValidationError } from './types'

interface ConversationBranchRow {
  id: string
  conversation_id: string
  bot_id: string
  knowledge_base_id: string
  parent_branch_id: string | null
  fork_message_id: string
  fork_message_created_at: number
  title: string
  message_count?: number
  created_at: number
  updated_at: number
}

export interface CreateConversationBranchRepositoryInput {
  readonly conversationId: string
  readonly botId: string
  readonly knowledgeBaseId: string
  readonly parentBranchId: string | null
  readonly forkMessageId: string
  readonly forkMessageCreatedAt: number
  readonly title: string
}

export interface BranchDeletionPreviewStats {
  readonly branchId: string
  readonly conversationId: string
  readonly branchTitle: string
  readonly affectedBranchIds: readonly string[]
  readonly totalBranchCount: number
  readonly descendantBranchCount: number
  readonly branchMessageCount: number
  readonly agentRunCount: number
  readonly toolEventCount: number
  readonly activeAgentRunCount: number
}

const MAX_BRANCH_DEPTH = 100

/**
 * Main-process repository managing independent conversation branches inside a Bot's
 * canonical conversation (`conversation_branches`), enforcing strict conversation/Bot/KB containment.
 */
export class ConversationBranchRepository {
  private readonly db: Database.Database

  constructor(db: Database.Database) {
    if (!db) {
      throw new RepositoryError('Database instance is required for ConversationBranchRepository.')
    }
    this.db = db
  }

  public getDatabase(): Database.Database {
    return this.db
  }

  /**
   * Lists all branches inside a canonical conversation along with branch-owned message counts.
   */
  public listByConversation(
    conversationId: string,
    botId: string,
    knowledgeBaseId: string
  ): ConversationBranchDto[] {
    this.validateUuid(conversationId, 'Conversation')
    this.validateUuid(botId, 'Bot')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    try {
      const stmt = this.db.prepare(`
        SELECT
          b.id,
          b.conversation_id,
          b.bot_id,
          b.knowledge_base_id,
          b.parent_branch_id,
          b.fork_message_id,
          b.fork_message_created_at,
          b.title,
          b.created_at,
          b.updated_at,
          coalesce(mc.cnt, 0) AS message_count
        FROM conversation_branches b
        LEFT JOIN (
          SELECT branch_id, COUNT(*) AS cnt
          FROM messages
          WHERE conversation_id = ? AND branch_id IS NOT NULL
          GROUP BY branch_id
        ) mc ON mc.branch_id = b.id
        WHERE b.conversation_id = ? AND b.bot_id = ? AND b.knowledge_base_id = ?
        ORDER BY b.created_at ASC, b.id ASC
      `)
      const rows = stmt.all(
        conversationId,
        conversationId,
        botId,
        knowledgeBaseId
      ) as ConversationBranchRow[]
      return rows.map((row) => toConversationBranchDto(row))
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) throw err
      throw new RepositoryError(
        `Failed to list conversation branches: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Retrieves a single branch constrained strictly to its canonical conversation.
   */
  public getById(branchId: string, conversationId: string): ConversationBranchDto | null {
    this.validateUuid(branchId, 'Branch')
    this.validateUuid(conversationId, 'Conversation')

    try {
      const row = this.db
        .prepare(
          `SELECT
             b.id,
             b.conversation_id,
             b.bot_id,
             b.knowledge_base_id,
             b.parent_branch_id,
             b.fork_message_id,
             b.fork_message_created_at,
             b.title,
             b.created_at,
             b.updated_at,
             (
               SELECT COUNT(*)
               FROM messages m
               WHERE m.conversation_id = b.conversation_id AND m.branch_id = b.id
             ) AS message_count
           FROM conversation_branches b
           WHERE b.id = ? AND b.conversation_id = ?`
        )
        .get(branchId, conversationId) as ConversationBranchRow | undefined
      return row ? toConversationBranchDto(row) : null
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) throw err
      throw new RepositoryError(
        `Failed to retrieve conversation branch: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Collects branchId plus all descendant branch IDs inside the same conversation iteratively.
   * Enforces cycle and depth guards.
   */
  public getSubtreeBranchIds(conversationId: string, rootBranchId: string): string[] {
    this.validateUuid(conversationId, 'Conversation')
    this.validateUuid(rootBranchId, 'Branch')

    const allBranches = this.db
      .prepare('SELECT id, parent_branch_id FROM conversation_branches WHERE conversation_id = ?')
      .all(conversationId) as Array<{ id: string; parent_branch_id: string | null }>

    const childrenByParent = new Map<string, string[]>()
    const existsSet = new Set<string>()
    for (const row of allBranches) {
      existsSet.add(row.id)
      if (row.parent_branch_id) {
        const list = childrenByParent.get(row.parent_branch_id) ?? []
        list.push(row.id)
        childrenByParent.set(row.parent_branch_id, list)
      }
    }

    if (!existsSet.has(rootBranchId)) {
      return []
    }

    const subtree: string[] = []
    const visited = new Set<string>()
    const queue: Array<{ id: string; depth: number }> = [{ id: rootBranchId, depth: 0 }]

    while (queue.length > 0) {
      const current = queue.shift()!
      if (visited.has(current.id)) {
        throw new RepositoryError(
          `Circular branch lineage detected involving branch '${current.id}'.`
        )
      }
      if (current.depth > MAX_BRANCH_DEPTH) {
        throw new RepositoryError(
          `Maximum conversation branch depth (${MAX_BRANCH_DEPTH}) exceeded.`
        )
      }
      visited.add(current.id)
      subtree.push(current.id)

      const children = childrenByParent.get(current.id) ?? []
      for (const childId of children) {
        queue.push({ id: childId, depth: current.depth + 1 })
      }
    }

    return subtree
  }

  /**
   * Creates a new conversation branch record inside an atomic transaction.
   * Assumes caller or service layer has already validated fork message visibility against the resolved parent timeline.
   */
  public create(input: CreateConversationBranchRepositoryInput): ConversationBranchDto {
    this.validateUuid(input.conversationId, 'Conversation')
    this.validateUuid(input.botId, 'Bot')
    this.validateUuid(input.knowledgeBaseId, 'Knowledge Base')
    this.validateUuid(input.forkMessageId, 'Fork Message')
    if (input.parentBranchId !== null) {
      this.validateUuid(input.parentBranchId, 'Parent Branch')
    }

    const titleParse = branchTitleSchema.safeParse(input.title)
    if (!titleParse.success) {
      throw new ValidationError(`Invalid branch title: ${titleParse.error.issues[0].message}`)
    }
    const title = titleParse.data

    try {
      return this.db.transaction(() => {
        const convRow = this.db
          .prepare(
            `SELECT id, bot_id, knowledge_base_id, updated_at, created_at
             FROM conversations
             WHERE id = ? AND bot_id = ? AND knowledge_base_id = ?`
          )
          .get(input.conversationId, input.botId, input.knowledgeBaseId) as
          | {
              id: string
              bot_id: string
              knowledge_base_id: string
              updated_at: number
              created_at: number
            }
          | undefined

        if (!convRow) {
          throw new ValidationError(
            `Canonical conversation '${input.conversationId}' does not exist under Bot '${input.botId}'.`
          )
        }

        if (input.parentBranchId) {
          const parentExists = this.db
            .prepare('SELECT 1 FROM conversation_branches WHERE id = ? AND conversation_id = ?')
            .get(input.parentBranchId, input.conversationId)
          if (!parentExists) {
            throw new ValidationError(
              `Parent branch '${input.parentBranchId}' does not exist in conversation '${input.conversationId}'.`
            )
          }
        }

        const forkMsgRow = this.db
          .prepare('SELECT id, created_at FROM messages WHERE id = ? AND conversation_id = ?')
          .get(input.forkMessageId, input.conversationId) as
          { id: string; created_at: number } | undefined
        if (!forkMsgRow) {
          throw new ValidationError(
            `Fork message '${input.forkMessageId}' does not belong to conversation '${input.conversationId}'.`
          )
        }

        const id = randomUUID()
        const now = Math.max(Date.now(), forkMsgRow.created_at)

        this.db
          .prepare(
            `INSERT INTO conversation_branches (
               id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
               fork_message_id, fork_message_created_at, title, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            input.conversationId,
            input.botId,
            input.knowledgeBaseId,
            input.parentBranchId,
            input.forkMessageId,
            input.forkMessageCreatedAt,
            title,
            now,
            now
          )

        const nextConvUpdated = Math.max(now, convRow.updated_at, convRow.created_at)
        this.db
          .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
          .run(nextConvUpdated, input.conversationId)

        return toConversationBranchDto({
          id,
          conversation_id: input.conversationId,
          bot_id: input.botId,
          knowledge_base_id: input.knowledgeBaseId,
          parent_branch_id: input.parentBranchId,
          fork_message_id: input.forkMessageId,
          fork_message_created_at: input.forkMessageCreatedAt,
          title,
          message_count: 0,
          created_at: now,
          updated_at: now
        })
      })()
    } catch (err) {
      if (err instanceof ValidationError || err instanceof RepositoryError) throw err
      throw new RepositoryError(
        `Failed to create conversation branch: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Renames an existing branch without altering its lineage, fork point, or messages.
   */
  public rename(
    branchId: string,
    conversationId: string,
    title: string
  ): ConversationBranchDto | null {
    this.validateUuid(branchId, 'Branch')
    this.validateUuid(conversationId, 'Conversation')

    const titleParse = branchTitleSchema.safeParse(title)
    if (!titleParse.success) {
      throw new ValidationError(`Invalid branch title: ${titleParse.error.issues[0].message}`)
    }
    const sanitizedTitle = titleParse.data

    try {
      const existing = this.getById(branchId, conversationId)
      if (!existing) {
        return null
      }

      const now = Math.max(Date.now(), existing.updatedAt, existing.createdAt)
      this.db
        .prepare(
          'UPDATE conversation_branches SET title = ?, updated_at = ? WHERE id = ? AND conversation_id = ?'
        )
        .run(sanitizedTitle, now, branchId, conversationId)

      return this.getById(branchId, conversationId)
    } catch (err) {
      if (err instanceof ValidationError || err instanceof RepositoryError) throw err
      throw new RepositoryError(
        `Failed to rename conversation branch: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Computes non-destructive impact statistics for deleting a branch and all its descendants.
   */
  public getDeletionPreviewStats(
    branchId: string,
    conversationId: string
  ): BranchDeletionPreviewStats | null {
    this.validateUuid(branchId, 'Branch')
    this.validateUuid(conversationId, 'Conversation')

    const branch = this.getById(branchId, conversationId)
    if (!branch) {
      return null
    }

    const subtreeIds = this.getSubtreeBranchIds(conversationId, branchId)
    if (subtreeIds.length === 0) {
      return null
    }

    const placeholders = subtreeIds.map(() => '?').join(', ')

    const branchMessageCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM messages
           WHERE conversation_id = ? AND branch_id IN (${placeholders})`
        )
        .get(conversationId, ...subtreeIds) as { cnt: number }
    ).cnt

    const agentRunCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM agent_runs
           WHERE conversation_id = ? AND branch_id IN (${placeholders})`
        )
        .get(conversationId, ...subtreeIds) as { cnt: number }
    ).cnt

    const toolEventCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM tool_events te
           INNER JOIN agent_runs ar ON te.agent_run_id = ar.id
           WHERE ar.conversation_id = ? AND ar.branch_id IN (${placeholders})`
        )
        .get(conversationId, ...subtreeIds) as { cnt: number }
    ).cnt

    const activeAgentRunCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM agent_runs
           WHERE conversation_id = ?
             AND branch_id IN (${placeholders})
             AND status IN ('pending', 'running', 'awaiting_approval')`
        )
        .get(conversationId, ...subtreeIds) as { cnt: number }
    ).cnt

    return {
      branchId: branch.id,
      conversationId,
      branchTitle: branch.title,
      affectedBranchIds: subtreeIds,
      totalBranchCount: subtreeIds.length,
      descendantBranchCount: Math.max(0, subtreeIds.length - 1),
      branchMessageCount,
      agentRunCount,
      toolEventCount,
      activeAgentRunCount
    }
  }

  /**
   * Atomically deletes a branch subtree and all branch-owned messages,
   * while detaching historical Agent Runs (clearing BOTH conversation_id and branch_id)
   * and preserving the parent fork message, Main Trunk, and sibling branches.
   */
  public deleteSubtree(branchId: string, conversationId: string): DeleteBranchResultDto | null {
    this.validateUuid(branchId, 'Branch')
    this.validateUuid(conversationId, 'Conversation')

    try {
      return this.db.transaction((): DeleteBranchResultDto | null => {
        const subtreeIds = this.getSubtreeBranchIds(conversationId, branchId)
        if (subtreeIds.length === 0) {
          return null
        }

        const placeholders = subtreeIds.map(() => '?').join(', ')

        const activeRunRow = this.db
          .prepare(
            `SELECT COUNT(*) AS cnt
             FROM agent_runs
             WHERE conversation_id = ?
               AND branch_id IN (${placeholders})
               AND status IN ('pending', 'running', 'awaiting_approval')`
          )
          .get(conversationId, ...subtreeIds) as { cnt: number }

        if (activeRunRow.cnt > 0) {
          throw new RepositoryError(
            'Cannot delete branch while an Agent Task is active inside this branch or one of its descendants.'
          )
        }

        // Detach branch-owned Agent Runs cleanly: clear BOTH conversation_id and branch_id
        // so historical tool_events remain intact without promoting branch runs into Main Trunk.
        const detachRes = this.db
          .prepare(
            `UPDATE agent_runs
             SET conversation_id = NULL, branch_id = NULL
             WHERE conversation_id = ? AND branch_id IN (${placeholders})`
          )
          .run(conversationId, ...subtreeIds)

        // Update conversation_segments message_count before removing branch-owned messages
        const segCounts = this.db
          .prepare(
            `SELECT segment_id, COUNT(*) AS cnt
             FROM messages
             WHERE conversation_id = ? AND branch_id IN (${placeholders}) AND segment_id IS NOT NULL
             GROUP BY segment_id`
          )
          .all(conversationId, ...subtreeIds) as Array<{ segment_id: string; cnt: number }>

        const decStmt = this.db.prepare(
          'UPDATE conversation_segments SET message_count = MAX(0, message_count - ?) WHERE id = ?'
        )
        for (const sc of segCounts) {
          decStmt.run(sc.cnt, sc.segment_id)
        }

        const deletedMessagesCount = (
          this.db
            .prepare(
              `SELECT COUNT(*) AS cnt
               FROM messages
               WHERE conversation_id = ? AND branch_id IN (${placeholders})`
            )
            .get(conversationId, ...subtreeIds) as { cnt: number }
        ).cnt

        this.db
          .prepare(
            `DELETE FROM messages
             WHERE conversation_id = ? AND branch_id IN (${placeholders})`
          )
          .run(conversationId, ...subtreeIds)

        this.db
          .prepare('DELETE FROM conversation_branches WHERE id = ? AND conversation_id = ?')
          .run(branchId, conversationId)

        return {
          success: true,
          branchId,
          conversationId,
          deletedBranchIds: subtreeIds,
          deletedMessagesCount,
          detachedAgentRunsCount: detachRes.changes
        }
      })()
    } catch (err) {
      if (err instanceof ValidationError || err instanceof RepositoryError) throw err
      throw new RepositoryError(
        `Failed to delete conversation branch: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private validateUuid(value: string, label: string): void {
    const parsed = idSchema.safeParse(value)
    if (!parsed.success) {
      throw new ValidationError(
        `Invalid ${label} identifier: '${value}'. Must be a valid UUIDv4 string.`
      )
    }
  }
}
