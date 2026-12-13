import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../testing/test-database'
import { BotFileConnectionRepository } from './bot-file-connection-repository'
import { KnowledgeSourceRepository } from './knowledge-source-repository'
import { ValidationError } from './types'

describe('BotFileConnectionRepository (Phase 15.3)', () => {
  let ctx: MigratedTestDatabaseContext
  let sourceRepo: KnowledgeSourceRepository
  let connRepo: BotFileConnectionRepository

  let kb1Id: string
  let kb2Id: string
  let bot1Id: string
  let bot2Id: string
  let botKb2Id: string
  let source1Id: string
  let source2Id: string
  let sourceKb2Id: string

  const seedSource = (kbId: string, originalFileName: string): string => {
    const id = randomUUID()
    sourceRepo.create({
      id,
      knowledge_base_id: kbId,
      file_name: `${id}.md`,
      original_file_name: originalFileName,
      relative_file_path: `originals/${id}.md`,
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 1024,
      content_hash: createHash('sha256').update(originalFileName).digest('hex'),
      indexing_status: 'completed'
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kbId,
        source_id: id,
        chunk_index: 0,
        content: `Content of ${originalFileName}`,
        page_number: null,
        token_count: 10,
        metadata_json: '{}'
      }
    ])
    return id
  }

  beforeEach(() => {
    ctx = createMigratedTestDatabase()
    sourceRepo = new KnowledgeSourceRepository(ctx.db)
    connRepo = new BotFileConnectionRepository(ctx.db)

    kb1Id = ctx.kbRepo.create({ name: 'KB Alpha' }).id
    kb2Id = ctx.kbRepo.create({ name: 'KB Beta' }).id

    bot1Id = ctx.botRepo.create({ knowledgeBaseId: kb1Id, name: 'Bot One', modelId: 'gpt-4o' }).id
    bot2Id = ctx.botRepo.create({ knowledgeBaseId: kb1Id, name: 'Bot Two', modelId: 'gpt-4o' }).id
    botKb2Id = ctx.botRepo.create({
      knowledgeBaseId: kb2Id,
      name: 'Foreign Bot',
      modelId: 'gpt-4o'
    }).id

    source1Id = seedSource(kb1Id, 'Architecture.md')
    source2Id = seedSource(kb1Id, 'Runbook.md')
    sourceKb2Id = seedSource(kb2Id, 'ForeignSecret.md')
  })

  afterEach(() => {
    ctx.cleanup()
  })

  it('1. connects sources to Bots, supports multiple Bots sharing one source without duplication, and handles duplicates idempotently', () => {
    const first = connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id,
      connectionRole: 'standard'
    })
    expect(first.created).toBe(true)
    expect(first.updated).toBe(false)
    expect(first.connection.connectionRole).toBe('standard')
    expect(first.connection.source.originalFileName).toBe('Architecture.md')
    expect(first.connection.source.chunkCount).toBe(1)

    // Repeat with no explicit role preserves existing connection
    const dupOmittedRole = connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id
    })
    expect(dupOmittedRole.created).toBe(false)
    expect(dupOmittedRole.updated).toBe(false)
    expect(dupOmittedRole.connection.id).toBe(first.connection.id)

    // Repeat with explicit role updates role safely
    const dupPrioritized = connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id,
      connectionRole: 'prioritized'
    })
    expect(dupPrioritized.created).toBe(false)
    expect(dupPrioritized.updated).toBe(true)
    expect(dupPrioritized.connection.connectionRole).toBe('prioritized')

    // Second Bot connects to same original source without duplicating knowledge_sources
    connRepo.connect({
      botId: bot2Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id,
      connectionRole: 'standard'
    })
    connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source2Id,
      connectionRole: 'standard'
    })

    expect(sourceRepo.listByKnowledgeBase(kb1Id)).toHaveLength(2)
    expect(connRepo.listByBot(bot1Id, kb1Id)).toHaveLength(2)
    // Prioritized orders ahead of standard
    expect(connRepo.listByBot(bot1Id, kb1Id)[0].sourceId).toBe(source1Id)
    expect(connRepo.listByKnowledgeBase(kb1Id)).toHaveLength(3)
  })

  it('2. disconnects without deleting source or chunks and updates connection_role safely', () => {
    connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id,
      connectionRole: 'standard'
    })
    connRepo.connect({
      botId: bot2Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id,
      connectionRole: 'prioritized'
    })

    const updated = connRepo.updateRole(bot1Id, source1Id, kb1Id, 'prioritized')
    expect(updated?.connectionRole).toBe('prioritized')

    const removed = connRepo.disconnect(bot1Id, source1Id, kb1Id)
    expect(removed).toBe(true)
    expect(connRepo.disconnect(bot1Id, source1Id, kb1Id)).toBe(false)

    // Underlying source, chunks, and Bot 2's connection remain intact
    expect(sourceRepo.getById(source1Id, kb1Id)).not.toBeNull()
    expect(sourceRepo.getChunksBySourceId(source1Id, kb1Id)).toHaveLength(1)
    expect(connRepo.listByBot(bot2Id, kb1Id)).toHaveLength(1)
  })

  it('3. rejects cross-KB connections and preserves atomicity when transaction fails', () => {
    expect(() =>
      connRepo.connect({
        botId: bot1Id,
        knowledgeBaseId: kb1Id,
        sourceId: sourceKb2Id
      })
    ).toThrow(ValidationError)

    expect(() =>
      connRepo.connect({
        botId: botKb2Id,
        knowledgeBaseId: kb1Id,
        sourceId: source1Id
      })
    ).toThrow(ValidationError)

    const rolledBackTx = ctx.db.transaction(() => {
      connRepo.connect({
        botId: bot1Id,
        knowledgeBaseId: kb1Id,
        sourceId: source1Id,
        connectionRole: 'prioritized'
      })
      throw new Error('Simulated connection tx failure')
    })

    expect(() => rolledBackTx()).toThrow('Simulated connection tx failure')
    expect(connRepo.listByBot(bot1Id, kb1Id)).toHaveLength(0)
  })

  it('4. copies connections with preserved roles inside a Bot branching transaction', () => {
    connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source1Id,
      connectionRole: 'prioritized'
    })
    connRepo.connect({
      botId: bot1Id,
      knowledgeBaseId: kb1Id,
      sourceId: source2Id,
      connectionRole: 'standard'
    })

    const copiedCount = connRepo.copyConnectionsForBot(bot1Id, bot2Id, kb1Id)
    expect(copiedCount).toBe(2)

    const bot2Conns = connRepo.listByBot(bot2Id, kb1Id)
    expect(bot2Conns).toHaveLength(2)
    expect(bot2Conns.find((c) => c.sourceId === source1Id)?.connectionRole).toBe('prioritized')
    expect(bot2Conns.find((c) => c.sourceId === source2Id)?.connectionRole).toBe('standard')
  })
})
