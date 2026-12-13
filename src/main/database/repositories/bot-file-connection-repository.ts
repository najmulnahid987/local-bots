import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  BOT_FILE_CONNECTION_ROLES,
  DEFAULT_BOT_FILE_CONNECTION_ROLE,
  type BotFileConnection,
  type BotFileConnectionRole,
  type BotFileConnectionWithSource,
  type CreateBotFileConnectionInput,
  createBotFileConnectionSchema,
  idSchema,
  RepositoryError,
  ValidationError
} from './types'

interface BotFileConnectionJoinedRow {
  id: string
  bot_id: string
  knowledge_base_id: string
  source_id: string
  connection_role: BotFileConnectionRole
  created_at: number
  source_original_file_name?: string
  source_file_type?: string
  source_indexing_status?: string
  source_chunk_count?: number
}

const CONNECTION_BASE_COLUMNS = `
  c.id,
  c.bot_id,
  c.knowledge_base_id,
  c.source_id,
  c.connection_role,
  c.created_at
`

/**
 * Main-process repository managing explicit Bot-to-Document connections
 * inside SQLite (`bot_file_connections`) without duplicating underlying documents.
 */
export class BotFileConnectionRepository {
  private readonly db: Database.Database

  constructor(db: Database.Database) {
    if (!db) {
      throw new RepositoryError('Database instance is required for BotFileConnectionRepository.')
    }
    this.db = db
  }

  public getDatabase(): Database.Database {
    return this.db
  }

  /**
   * Connects a Knowledge Source to a Bot inside the same Knowledge Base.
   * Idempotent: if (botId, sourceId) already exists within that Knowledge Base:
   * - when connectionRole is omitted, preserves the existing role and returns { created: false, updated: false }
   * - when connectionRole is specified and differs, updates the role cleanly inside the transaction
   */
  public connect(input: CreateBotFileConnectionInput): {
    readonly connection: BotFileConnectionWithSource
    readonly created: boolean
    readonly updated: boolean
  } {
    const parseResult = createBotFileConnectionSchema.safeParse(input)
    if (!parseResult.success) {
      const messages = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new ValidationError(`Failed to connect file to Bot: ${messages}`)
    }

    const { botId, knowledgeBaseId, sourceId } = parseResult.data
    const explicitRole = input.connectionRole
    const role = explicitRole ?? DEFAULT_BOT_FILE_CONNECTION_ROLE

    const tx = this.db.transaction(() => {
      const botRow = this.db
        .prepare('SELECT id, knowledge_base_id FROM bots WHERE id = ?')
        .get(botId) as { id: string; knowledge_base_id: string } | undefined

      if (!botRow) {
        throw new ValidationError(`Bot with ID '${botId}' does not exist.`)
      }
      if (botRow.knowledge_base_id !== knowledgeBaseId) {
        throw new ValidationError(
          `Bot '${botId}' does not belong to Knowledge Base '${knowledgeBaseId}'.`
        )
      }

      const sourceRow = this.db
        .prepare('SELECT id, knowledge_base_id FROM knowledge_sources WHERE id = ?')
        .get(sourceId) as { id: string; knowledge_base_id: string } | undefined

      if (!sourceRow) {
        throw new ValidationError(`Knowledge source with ID '${sourceId}' does not exist.`)
      }
      if (sourceRow.knowledge_base_id !== knowledgeBaseId) {
        throw new ValidationError(
          `Knowledge source '${sourceId}' belongs to a different Knowledge Base.`
        )
      }

      const existing = this.getByBotAndSource(botId, sourceId, knowledgeBaseId)
      if (existing) {
        if (explicitRole !== undefined && explicitRole !== existing.connectionRole) {
          this.db
            .prepare(
              `UPDATE bot_file_connections
               SET connection_role = ?
               WHERE bot_id = ? AND source_id = ? AND knowledge_base_id = ?`
            )
            .run(explicitRole, botId, sourceId, knowledgeBaseId)
          const updatedConn = this.getByBotAndSource(botId, sourceId, knowledgeBaseId)
          if (!updatedConn) {
            throw new RepositoryError('Failed to reload updated Bot-File connection.')
          }
          return { connection: updatedConn, created: false, updated: true }
        }
        return { connection: existing, created: false, updated: false }
      }

      const id = randomUUID()
      const now = Date.now()
      this.db
        .prepare(
          `INSERT INTO bot_file_connections (
             id, bot_id, knowledge_base_id, source_id, connection_role, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, botId, knowledgeBaseId, sourceId, role, now)

      const createdConn = this.getByBotAndSource(botId, sourceId, knowledgeBaseId)
      if (!createdConn) {
        throw new RepositoryError('Failed to reload created Bot-File connection.')
      }
      return { connection: createdConn, created: true, updated: false }
    })

    try {
      return tx()
    } catch (err) {
      if (err instanceof ValidationError || err instanceof RepositoryError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to connect file to Bot: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Lists all Bot-File connections belonging to a single Bot within its Knowledge Base.
   */
  public listByBot(botId: string, knowledgeBaseId: string): BotFileConnectionWithSource[] {
    this.validateUuid(botId, 'Bot')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    try {
      const stmt = this.db.prepare(`
        SELECT
          ${CONNECTION_BASE_COLUMNS},
          s.original_file_name AS source_original_file_name,
          s.file_type AS source_file_type,
          s.indexing_status AS source_indexing_status,
          coalesce(ch.chunk_count, 0) AS source_chunk_count
        FROM bot_file_connections c
        INNER JOIN knowledge_sources s
          ON s.id = c.source_id
         AND s.knowledge_base_id = c.knowledge_base_id
        LEFT JOIN (
          SELECT source_id, count(*) AS chunk_count
          FROM knowledge_chunks
          WHERE knowledge_base_id = ?
          GROUP BY source_id
        ) ch ON ch.source_id = c.source_id
        WHERE c.bot_id = ? AND c.knowledge_base_id = ?
        ORDER BY
          CASE WHEN c.connection_role = 'prioritized' THEN 0 ELSE 1 END ASC,
          c.created_at ASC,
          c.id ASC
      `)

      const rows = stmt.all(knowledgeBaseId, botId, knowledgeBaseId) as BotFileConnectionJoinedRow[]
      return rows.map((row) => this.mapRowWithSource(row))
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to list Bot-File connections: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Lists raw connection records for a Bot (minimal columns, useful in hot RAG/auth checks).
   */
  public listRawByBot(botId: string, knowledgeBaseId: string): BotFileConnection[] {
    this.validateUuid(botId, 'Bot')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    try {
      const stmt = this.db.prepare(`
        SELECT id, bot_id, knowledge_base_id, source_id, connection_role, created_at
        FROM bot_file_connections
        WHERE bot_id = ? AND knowledge_base_id = ?
        ORDER BY created_at ASC, id ASC
      `)

      const rows = stmt.all(botId, knowledgeBaseId) as BotFileConnectionJoinedRow[]
      return rows.map((row) => this.mapBaseRow(row))
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to read Bot-File connections: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Lists all Bot-File connections within a Knowledge Base.
   */
  public listByKnowledgeBase(knowledgeBaseId: string): BotFileConnectionWithSource[] {
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    try {
      const stmt = this.db.prepare(`
        SELECT
          ${CONNECTION_BASE_COLUMNS},
          s.original_file_name AS source_original_file_name,
          s.file_type AS source_file_type,
          s.indexing_status AS source_indexing_status,
          coalesce(ch.chunk_count, 0) AS source_chunk_count
        FROM bot_file_connections c
        INNER JOIN knowledge_sources s
          ON s.id = c.source_id
         AND s.knowledge_base_id = c.knowledge_base_id
        LEFT JOIN (
          SELECT source_id, count(*) AS chunk_count
          FROM knowledge_chunks
          WHERE knowledge_base_id = ?
          GROUP BY source_id
        ) ch ON ch.source_id = c.source_id
        WHERE c.knowledge_base_id = ?
        ORDER BY c.created_at ASC, c.id ASC
      `)

      const rows = stmt.all(knowledgeBaseId, knowledgeBaseId) as BotFileConnectionJoinedRow[]
      return rows.map((row) => this.mapRowWithSource(row))
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to list Knowledge Base Bot-File connections: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Retrieves a single Bot-File connection by (botId, sourceId, knowledgeBaseId).
   */
  public getByBotAndSource(
    botId: string,
    sourceId: string,
    knowledgeBaseId: string
  ): BotFileConnectionWithSource | null {
    this.validateUuid(botId, 'Bot')
    this.validateUuid(sourceId, 'Knowledge Source')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    try {
      const stmt = this.db.prepare(`
        SELECT
          ${CONNECTION_BASE_COLUMNS},
          s.original_file_name AS source_original_file_name,
          s.file_type AS source_file_type,
          s.indexing_status AS source_indexing_status,
          coalesce(ch.chunk_count, 0) AS source_chunk_count
        FROM bot_file_connections c
        INNER JOIN knowledge_sources s
          ON s.id = c.source_id
         AND s.knowledge_base_id = c.knowledge_base_id
        LEFT JOIN (
          SELECT source_id, count(*) AS chunk_count
          FROM knowledge_chunks
          WHERE knowledge_base_id = ?
          GROUP BY source_id
        ) ch ON ch.source_id = c.source_id
        WHERE c.bot_id = ? AND c.source_id = ? AND c.knowledge_base_id = ?
      `)

      const row = stmt.get(knowledgeBaseId, botId, sourceId, knowledgeBaseId) as
        BotFileConnectionJoinedRow | undefined
      return row ? this.mapRowWithSource(row) : null
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to retrieve Bot-File connection: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Disconnects a Knowledge Source from a Bot without touching the underlying document.
   * Returns true if a connection record was removed, false if it did not exist.
   */
  public disconnect(botId: string, sourceId: string, knowledgeBaseId: string): boolean {
    this.validateUuid(botId, 'Bot')
    this.validateUuid(sourceId, 'Knowledge Source')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    try {
      const result = this.db
        .prepare(
          `DELETE FROM bot_file_connections
           WHERE bot_id = ? AND source_id = ? AND knowledge_base_id = ?`
        )
        .run(botId, sourceId, knowledgeBaseId)
      return result.changes > 0
    } catch (err) {
      throw new RepositoryError(
        `Failed to disconnect file from Bot: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Updates the role of an existing Bot-File connection ('standard' | 'prioritized').
   * Returns the updated connection or null if the connection does not exist.
   */
  public updateRole(
    botId: string,
    sourceId: string,
    knowledgeBaseId: string,
    connectionRole: BotFileConnectionRole
  ): BotFileConnectionWithSource | null {
    this.validateUuid(botId, 'Bot')
    this.validateUuid(sourceId, 'Knowledge Source')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    if (!(BOT_FILE_CONNECTION_ROLES as readonly string[]).includes(connectionRole)) {
      throw new ValidationError(`Invalid connection role '${String(connectionRole)}'.`)
    }

    try {
      const result = this.db
        .prepare(
          `UPDATE bot_file_connections
           SET connection_role = ?
           WHERE bot_id = ? AND source_id = ? AND knowledge_base_id = ?`
        )
        .run(connectionRole, botId, sourceId, knowledgeBaseId)

      if (result.changes === 0) {
        return null
      }

      return this.getByBotAndSource(botId, sourceId, knowledgeBaseId)
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to update Bot-File connection role: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Copies all Bot-File connections (including connection_role) from sourceBotId to targetBotId
   * within the same Knowledge Base. Intended to execute inside a caller-managed SQLite transaction.
   */
  public copyConnectionsForBot(
    sourceBotId: string,
    targetBotId: string,
    knowledgeBaseId: string
  ): number {
    this.validateUuid(sourceBotId, 'Source Bot')
    this.validateUuid(targetBotId, 'Target Bot')
    this.validateUuid(knowledgeBaseId, 'Knowledge Base')

    if (sourceBotId === targetBotId) {
      throw new ValidationError('Cannot copy file connections onto the same Bot.')
    }

    try {
      const rows = this.listRawByBot(sourceBotId, knowledgeBaseId)
      if (rows.length === 0) {
        return 0
      }

      const insertStmt = this.db.prepare(`
        INSERT INTO bot_file_connections (
          id, bot_id, knowledge_base_id, source_id, connection_role, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `)
      const now = Date.now()
      let copied = 0

      for (const conn of rows) {
        insertStmt.run(
          randomUUID(),
          targetBotId,
          knowledgeBaseId,
          conn.sourceId,
          conn.connectionRole,
          now
        )
        copied++
      }

      return copied
    } catch (err) {
      if (err instanceof RepositoryError || err instanceof ValidationError) {
        throw err
      }
      throw new RepositoryError(
        `Failed to copy Bot-File connections: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private validateUuid(value: string, label: string): void {
    const parseResult = idSchema.safeParse(value)
    if (!parseResult.success) {
      throw new ValidationError(
        `Invalid ${label} identifier: '${value}'. Must be a valid UUIDv4 string.`
      )
    }
  }

  private mapBaseRow(row: BotFileConnectionJoinedRow): BotFileConnection {
    if (!(BOT_FILE_CONNECTION_ROLES as readonly string[]).includes(row.connection_role)) {
      throw new RepositoryError(
        `Data integrity violation: Invalid connection_role '${String(row.connection_role)}' for connection '${row.id}'.`
      )
    }
    return {
      id: row.id,
      botId: row.bot_id,
      knowledgeBaseId: row.knowledge_base_id,
      sourceId: row.source_id,
      connectionRole: row.connection_role,
      createdAt: row.created_at
    }
  }

  private mapRowWithSource(row: BotFileConnectionJoinedRow): BotFileConnectionWithSource {
    const base = this.mapBaseRow(row)
    return {
      ...base,
      source: {
        id: row.source_id,
        originalFileName: row.source_original_file_name ?? '',
        fileType: row.source_file_type ?? 'txt',
        indexingStatus: row.source_indexing_status ?? 'pending',
        chunkCount: Number(row.source_chunk_count ?? 0)
      }
    }
  }
}
