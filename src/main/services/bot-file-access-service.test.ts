import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import { ActiveWorkspaceContext } from './active-workspace-context'
import { BotFileAccessError, BotFileAccessService } from './bot-file-access-service'

describe('BotFileAccessService (Phase 15.3)', () => {
  let ctx: MigratedTestDatabaseContext
  let sourceRepo: KnowledgeSourceRepository
  let connectionRepo: BotFileConnectionRepository
  let activeContext: ActiveWorkspaceContext
  let service: BotFileAccessService

  const sessionA = 'session-a'
  const sessionB = 'session-b'

  let kbAId: string
  let kbBId: string
  let botAId: string
  let botBId: string
  let archivedBotId: string
  let sourceA1Id: string
  let sourceA2Id: string
  let sourceB1Id: string

  const seedSource = (kbId: string, name: string): string => {
    const id = randomUUID()
    sourceRepo.create({
      id,
      knowledge_base_id: kbId,
      file_name: `${id}.md`,
      original_file_name: name,
      relative_file_path: `originals/${id}.md`,
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 512,
      content_hash: createHash('sha256').update(name).digest('hex'),
      indexing_status: 'completed'
    })
    return id
  }

  beforeEach(() => {
    ctx = createMigratedTestDatabase()
    sourceRepo = new KnowledgeSourceRepository(ctx.db)
    connectionRepo = new BotFileConnectionRepository(ctx.db)
    activeContext = new ActiveWorkspaceContext({ kbRepo: ctx.kbRepo })

    service = new BotFileAccessService({
      db: ctx.db,
      botRepo: ctx.botRepo,
      kbRepo: ctx.kbRepo,
      sourceRepo,
      connectionRepo,
      activeContext
    })

    kbAId = ctx.kbRepo.create({ name: 'Workspace Alpha' }).id
    kbBId = ctx.kbRepo.create({ name: 'Workspace Beta' }).id

    activeContext.activateWorkspace(sessionA, kbAId)
    activeContext.activateWorkspace(sessionB, kbBId)

    botAId = ctx.botRepo.create({ knowledgeBaseId: kbAId, name: 'Bot Alpha', modelId: 'gpt-4o' }).id
    archivedBotId = ctx.botRepo.create({
      knowledgeBaseId: kbAId,
      name: 'Archived Bot',
      modelId: 'gpt-4o',
      status: 'archived'
    }).id
    botBId = ctx.botRepo.create({ knowledgeBaseId: kbBId, name: 'Bot Beta', modelId: 'gpt-4o' }).id

    sourceA1Id = seedSource(kbAId, 'Spec.md')
    sourceA2Id = seedSource(kbAId, 'Notes.md')
    sourceB1Id = seedSource(kbBId, 'SecretBeta.md')
  })

  afterEach(() => {
    ctx.cleanup()
  })

  it('1. connects, updates role, changes access mode, lists by bot/kb, and disconnects cleanly', () => {
    const conn1 = service.connectFile(sessionA, {
      botId: botAId,
      sourceId: sourceA1Id,
      connectionRole: 'standard'
    })
    expect(conn1.connectionRole).toBe('standard')
    expect(conn1.source?.originalFileName).toBe('Spec.md')

    const roleUpdated = service.updateConnectionRole(sessionA, {
      botId: botAId,
      sourceId: sourceA1Id,
      connectionRole: 'prioritized'
    })
    expect(roleUpdated.connectionRole).toBe('prioritized')

    service.connectFile(sessionA, {
      botId: botAId,
      sourceId: sourceA2Id
    })

    expect(service.listConnectionsForBot(sessionA, botAId)).toHaveLength(2)
    expect(service.listConnectionsByKnowledgeBase(sessionA)).toHaveLength(2)

    const modeRes = service.setFileAccessMode(sessionA, {
      botId: botAId,
      fileAccessMode: 'selected_documents'
    })
    expect(modeRes.bot.fileAccessMode).toBe('selected_documents')

    // Access resolution reflects mode & prioritized sources
    const access = service.resolveBotFileAccess(botAId)
    expect(access.fileAccessMode).toBe('selected_documents')
    expect(access.allowedSourceIds?.slice().sort()).toEqual([sourceA1Id, sourceA2Id].sort())
    expect(access.prioritizedSourceIds.has(sourceA1Id)).toBe(true)
    expect(access.prioritizedSourceIds.has(sourceA2Id)).toBe(false)

    // Disconnect removes only relationship, keeping source intact
    const disc = service.disconnectFile(sessionA, { botId: botAId, sourceId: sourceA2Id })
    expect(disc.disconnected).toBe(true)
    expect(sourceRepo.getById(sourceA2Id, kbAId)).not.toBeNull()

    const authUnconnected = service.assertSourceAuthorizedForBot(botAId, sourceA2Id)
    expect(authUnconnected).toEqual({
      authorized: false,
      bot: expect.objectContaining({ id: botAId }),
      reason: 'NOT_CONNECTED'
    })
  })

  it('2. distinguishes all_kb_documents vs selected_documents with zero connections accurately', () => {
    // Initially all_kb_documents => allowedSourceIds === null (all KB docs authorized)
    const initialAccess = service.resolveBotFileAccess(botAId)
    expect(initialAccess.allowedSourceIds).toBeNull()
    expect(service.assertSourceAuthorizedForBot(botAId, sourceA1Id).authorized).toBe(true)
    expect(service.assertSourceAuthorizedForBot(botAId, sourceB1Id)).toEqual({
      authorized: false,
      bot: expect.objectContaining({ id: botAId }),
      reason: 'CROSS_KB_DENIED'
    })

    // Switching to selected_documents with 0 connections yields [] (NOT null)
    service.setFileAccessMode(sessionA, {
      botId: botAId,
      fileAccessMode: 'selected_documents'
    })
    const emptySelected = service.resolveBotFileAccess(botAId)
    expect(emptySelected.allowedSourceIds).toEqual([])
    expect(service.assertSourceAuthorizedForBot(botAId, sourceA1Id)).toEqual({
      authorized: false,
      bot: expect.objectContaining({ id: botAId }),
      reason: 'NOT_CONNECTED'
    })
  })

  it('3. enforces session workspace, cross-KB isolation, and archived lifecycle boundaries', () => {
    expect(() => service.listConnectionsByKnowledgeBase('uninitialized-session')).toThrowError(
      BotFileAccessError
    )

    // Cross-KB Bot or Source rejected
    expect(() =>
      service.connectFile(sessionA, { botId: botBId, sourceId: sourceA1Id })
    ).toThrowError(expect.objectContaining({ code: 'BOT_KB_MISMATCH' }))

    expect(() =>
      service.connectFile(sessionA, { botId: botAId, sourceId: sourceB1Id })
    ).toThrowError(expect.objectContaining({ code: 'SOURCE_KB_MISMATCH' }))

    // Archived Bot cannot mutate connections or access mode
    expect(() =>
      service.connectFile(sessionA, { botId: archivedBotId, sourceId: sourceA1Id })
    ).toThrowError(expect.objectContaining({ code: 'BOT_ARCHIVED' }))

    expect(() =>
      service.setFileAccessMode(sessionA, {
        botId: archivedBotId,
        fileAccessMode: 'selected_documents'
      })
    ).toThrowError(expect.objectContaining({ code: 'BOT_ARCHIVED' }))

    // Archived KB blocks mutations
    ctx.kbRepo.archive(kbAId)
    expect(() =>
      service.connectFile(sessionA, { botId: botAId, sourceId: sourceA1Id })
    ).toThrowError(expect.objectContaining({ code: 'KB_ARCHIVED' }))
  })
})
