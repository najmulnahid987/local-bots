import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import {
  createKnowledgeBaseFixture,
  createProviderConnectionFixture
} from '../database/testing/fixtures'
import { ProviderConnectionRepository } from '../database/repositories/provider-connection-repository'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { BotMemoryRepository } from '../database/repositories/bot-memory-repository'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import { ProviderRegistry } from '../providers/provider-registry'
import { BotManagerService } from './bot-manager'
import { ActiveWorkspaceContext } from './active-workspace-context'
import {
  NoActiveWorkspaceError,
  BotNotFoundError,
  BotValidationError,
  BotManagerError
} from './bot-errors'
import type { CreateBotRequest, UpdateBotRequest } from '../../shared/bots'

describe('BotManagerService (Step 6.2)', () => {
  let testCtx: MigratedTestDatabaseContext
  let connectionRepo: ProviderConnectionRepository
  let registry: ProviderRegistry
  let activeContext: ActiveWorkspaceContext
  let botManager: BotManagerService

  let openAiConnId: string
  let anthropicConnId: string

  const sessionA = 'session-window-a'
  const sessionB = 'session-window-b'

  beforeEach(() => {
    testCtx = createMigratedTestDatabase()
    connectionRepo = new ProviderConnectionRepository(testCtx.db)
    registry = new ProviderRegistry()
    activeContext = new ActiveWorkspaceContext({ kbRepo: testCtx.kbRepo })

    botManager = new BotManagerService({
      botRepo: testCtx.botRepo,
      kbRepo: testCtx.kbRepo,
      connectionRepo,
      registry,
      activeContext
    })

    // Create synthetic provider connections in SQLite
    const openAiConn = createProviderConnectionFixture(testCtx.db, {
      providerId: 'openai',
      label: 'Main OpenAI'
    })
    openAiConnId = openAiConn.id

    const anthropicConn = createProviderConnectionFixture(testCtx.db, {
      providerId: 'anthropic',
      label: 'Main Anthropic'
    })
    anthropicConnId = anthropicConn.id
  })

  afterEach(() => {
    activeContext.clearAll()
    testCtx.cleanup()
  })

  // ==========================================================================
  // 1. Creation Tests
  // ==========================================================================

  describe('1. Bot Creation & Context Binding', () => {
    it('1.1 creates a Bot in active KB A with authoritative ownership', () => {
      const kbA = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Engineering KB' })
      botManager.activateWorkspace(sessionA, kbA.id)

      const request: CreateBotRequest = {
        name: 'Architecture Reviewer',
        modelId: 'gpt-6-luna',
        description: 'Analyzes system trade-offs',
        systemPrompt: 'Be thorough and pragmatic.',
        providerConnectionId: openAiConnId,
        enabledTools: ['search_knowledge_base', 'read_project_file']
      }

      const bot = botManager.createBot(sessionA, request)

      expect(bot.id).toBeDefined()
      expect(bot.knowledgeBaseId).toBe(kbA.id)
      expect(bot.name).toBe('Architecture Reviewer')
      expect(bot.modelId).toBe('gpt-6-luna')
      expect(bot.providerConnectionId).toBe(openAiConnId)
      expect(bot.enabledTools).toEqual(['search_knowledge_base', 'read_project_file'])
      expect(bot.status).toBe('active')

      // Verify row in SQLite DB
      const dbRow = testCtx.botRepo.getById(bot.id, kbA.id)
      expect(dbRow).not.toBeNull()
      expect(dbRow?.knowledgeBaseId).toBe(kbA.id)
    })

    it('1.2 creates multiple Bots in the same Knowledge Base', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Multi-Bot KB' })
      botManager.activateWorkspace(sessionA, kb.id)

      const bot1 = botManager.createBot(sessionA, {
        name: 'Bot 1',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      const bot2 = botManager.createBot(sessionA, {
        name: 'Bot 2',
        modelId: 'claude-sonnet-5-5',
        providerConnectionId: anthropicConnId
      })

      const list = botManager.listBots(sessionA)
      expect(list).toHaveLength(2)
      expect(list.map((b) => b.id)).toContain(bot1.id)
      expect(list.map((b) => b.id)).toContain(bot2.id)
    })

    it('1.3 creating without an active KB fails with NoActiveWorkspaceError', () => {
      expect(() =>
        botManager.createBot('unregistered-session', {
          name: 'Orphan Bot',
          modelId: 'gpt-6-luna',
          providerConnectionId: openAiConnId
        })
      ).toThrow(NoActiveWorkspaceError)
    })

    it('1.4 creating under an archived KB fails with ARCHIVED_WORKSPACE', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Old KB' })
      botManager.activateWorkspace(sessionA, kb.id)

      // Archive the KB
      testCtx.kbRepo.archive(kb.id)

      try {
        botManager.createBot(sessionA, {
          name: 'Forbidden Bot',
          modelId: 'gpt-6-luna',
          providerConnectionId: openAiConnId
        })
        expect.fail('Should have thrown BotManagerError')
      } catch (err) {
        expect((err as BotManagerError).code).toBe('ARCHIVED_WORKSPACE')
      }
    })

    it('1.5 strict schema rejects attempts to inject knowledgeBaseId in CreateBotRequest', () => {
      const kbA = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Legitimate KB' })
      const fakeKbId = '99999999-9999-4999-8999-999999999999'
      botManager.activateWorkspace(sessionA, kbA.id)

      const maliciousPayload = {
        name: 'Injected Bot',
        modelId: 'gpt-6-luna',
        knowledgeBaseId: fakeKbId
      }

      expect(() =>
        botManager.createBot(sessionA, maliciousPayload as unknown as CreateBotRequest)
      ).toThrow(BotValidationError)
    })

    it('1.6 rejects creation when model belongs to another provider (mismatch rejected before insertion)', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      // Pair OpenAI connection with Anthropic model claude-sonnet-5-5
      expect(() =>
        botManager.createBot(sessionA, {
          name: 'Mismatched Bot',
          modelId: 'claude-sonnet-5-5',
          providerConnectionId: openAiConnId
        })
      ).toThrow(BotManagerError)

      try {
        botManager.createBot(sessionA, {
          name: 'Mismatched Bot',
          modelId: 'claude-sonnet-5-5',
          providerConnectionId: openAiConnId
        })
      } catch (err) {
        expect((err as BotManagerError).code).toBe('CROSS_PROVIDER_MODEL_MISMATCH')
      }

      // Verify zero rows were inserted
      expect(botManager.listBots(sessionA)).toHaveLength(0)
    })

    it('1.7 supports creating a draft Bot without a provider connection', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      const draftBot = botManager.createBot(sessionA, {
        name: 'Draft Assistant',
        modelId: 'gpt-6-luna',
        providerConnectionId: null
      })

      expect(draftBot.id).toBeDefined()
      expect(draftBot.providerConnectionId).toBeNull()
      expect(draftBot.modelId).toBe('gpt-6-luna')
    })
  })

  // ==========================================================================
  // 2. Ownership & Isolation Tests
  // ==========================================================================

  describe('2. Knowledge Base Ownership Enforcement', () => {
    it('2.1 verifies strict cross-KB isolation between Session A and Session B', () => {
      const kbA = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Alpha Container' })
      const kbB = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Beta Container' })

      botManager.activateWorkspace(sessionA, kbA.id)
      botManager.activateWorkspace(sessionB, kbB.id)

      const botA = botManager.createBot(sessionA, {
        name: 'Bot in Alpha',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      const botB = botManager.createBot(sessionB, {
        name: 'Bot in Beta',
        modelId: 'claude-sonnet-5-5',
        providerConnectionId: anthropicConnId
      })

      // 1. Session A can list Bot A, but not Bot B
      const listA = botManager.listBots(sessionA)
      expect(listA.map((b) => b.id)).toContain(botA.id)
      expect(listA.map((b) => b.id)).not.toContain(botB.id)

      // 2. Session A cannot retrieve Bot B (returns null via getBot, throws via getBotOrThrow)
      expect(botManager.getBot(sessionA, botB.id)).toBeNull()
      expect(() => botManager.getBotOrThrow(sessionA, botB.id)).toThrow(BotNotFoundError)

      // 3. Session A cannot update Bot B
      expect(() => botManager.updateBot(sessionA, botB.id, { name: 'Hacked Name' })).toThrow(
        BotNotFoundError
      )

      // 4. Session A cannot archive or unarchive Bot B
      expect(() => botManager.archiveBot(sessionA, botB.id)).toThrow(BotNotFoundError)
      expect(() => botManager.unarchiveBot(sessionA, botB.id)).toThrow(BotNotFoundError)

      // 5. Session A cannot delete Bot B
      expect(() => botManager.deleteBot(sessionA, botB.id)).toThrow(BotNotFoundError)

      // 6. Session B can access Bot B
      const retrievedB = botManager.getBot(sessionB, botB.id)
      expect(retrievedB).not.toBeNull()
      expect(retrievedB?.name).toBe('Bot in Beta')

      // 7. Verify Bot B remained completely unmodified
      expect(retrievedB?.name).toBe('Bot in Beta')
      expect(retrievedB?.status).toBe('active')
    })
  })

  // ==========================================================================
  // 3. Update Tests & Effective Pair Validation
  // ==========================================================================

  describe('3. Bot Updates & Effective Configuration Validation', () => {
    it('3.1 updates name, description, system prompt, and tool permissions', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      const bot = botManager.createBot(sessionA, {
        name: 'Initial Name',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      const updateInput: UpdateBotRequest = {
        name: 'Updated Bot Name',
        description: 'New Description',
        systemPrompt: 'Updated instructions.',
        enabledTools: ['prepare_report', 'list_knowledge_base_documents']
      }

      const updated = botManager.updateBot(sessionA, bot.id, updateInput)

      expect(updated.id).toBe(bot.id)
      expect(updated.knowledgeBaseId).toBe(kb.id)
      expect(updated.name).toBe('Updated Bot Name')
      expect(updated.description).toBe('New Description')
      expect(updated.systemPrompt).toBe('Updated instructions.')
      expect(updated.enabledTools).toEqual(['prepare_report', 'list_knowledge_base_documents'])
      expect(updated.updatedAt).toBeGreaterThanOrEqual(bot.updatedAt)
    })

    it('3.2 updates model and provider connection together to a compatible pair', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      const bot = botManager.createBot(sessionA, {
        name: 'Swappable Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      // Switch to Anthropic with claude-sonnet-5-5
      const updated = botManager.updateBot(sessionA, bot.id, {
        providerConnectionId: anthropicConnId,
        modelId: 'claude-sonnet-5-5'
      })

      expect(updated.providerConnectionId).toBe(anthropicConnId)
      expect(updated.modelId).toBe('claude-sonnet-5-5')
    })

    it('3.3 validates changing ONLY the provider connection against existing saved model', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      // Existing bot has OpenAI connection with gpt-6-luna
      const bot = botManager.createBot(sessionA, {
        name: 'OpenAI Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      // Attempt to change ONLY the connection to Anthropic without changing model (gpt-6-luna)
      // Must calculate effective pair (Anthropic + gpt-6-luna) and reject!
      expect(() =>
        botManager.updateBot(sessionA, bot.id, {
          providerConnectionId: anthropicConnId
        })
      ).toThrow(BotManagerError)

      try {
        botManager.updateBot(sessionA, bot.id, {
          providerConnectionId: anthropicConnId
        })
      } catch (err) {
        expect((err as BotManagerError).code).toBe('CROSS_PROVIDER_MODEL_MISMATCH')
      }

      // Existing bot remains unchanged
      const current = botManager.getBotOrThrow(sessionA, bot.id)
      expect(current.providerConnectionId).toBe(openAiConnId)
    })

    it('3.4 validates changing ONLY the model against existing saved provider connection', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      // Existing bot has OpenAI connection with gpt-6-luna
      const bot = botManager.createBot(sessionA, {
        name: 'OpenAI Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      // Attempt to change ONLY the model to Anthropic model without changing connection
      // Must calculate effective pair (OpenAI + claude-sonnet-5-5) and reject!
      expect(() =>
        botManager.updateBot(sessionA, bot.id, {
          modelId: 'claude-sonnet-5-5'
        })
      ).toThrow(BotManagerError)

      try {
        botManager.updateBot(sessionA, bot.id, {
          modelId: 'claude-sonnet-5-5'
        })
      } catch (err) {
        expect((err as BotManagerError).code).toBe('CROSS_PROVIDER_MODEL_MISMATCH')
      }

      // Existing bot remains unchanged
      const current = botManager.getBotOrThrow(sessionA, bot.id)
      expect(current.modelId).toBe('gpt-6-luna')
    })

    it('3.5 preserves conversation history and immutable keys when updating Bot', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      const bot = botManager.createBot(sessionA, {
        name: 'Chat Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      // Insert conversation and message rows into SQLite for this bot
      const convId = '44444444-4444-4444-8444-444444444444'
      const msgId = '55555555-5555-4555-8555-555555555555'
      const now = Date.now()

      testCtx.db
        .prepare(
          'INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(convId, bot.id, kb.id, 'Initial Thread', now, now)

      testCtx.db
        .prepare(
          'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run(msgId, convId, 'user', 'Hello Bot', now)

      // Update bot name and switch model to gpt-6.1-sol (within same provider)
      const updated = botManager.updateBot(sessionA, bot.id, {
        name: 'Renamed Chat Bot',
        modelId: 'gpt-6.1-sol'
      })

      expect(updated.id).toBe(bot.id)
      expect(updated.knowledgeBaseId).toBe(kb.id)
      expect(updated.createdAt).toBe(bot.createdAt)

      // Verify conversation and message remain 100% intact
      const convRow = testCtx.db
        .prepare('SELECT id, title, bot_id FROM conversations WHERE id = ?')
        .get(convId) as { id: string; title: string; bot_id: string }

      expect(convRow).toBeDefined()
      expect(convRow.bot_id).toBe(bot.id)
      expect(convRow.title).toBe('Initial Thread')

      const msgRow = testCtx.db
        .prepare('SELECT id, content FROM messages WHERE id = ?')
        .get(msgId) as { id: string; content: string }

      expect(msgRow).toBeDefined()
      expect(msgRow.content).toBe('Hello Bot')
    })
  })

  // ==========================================================================
  // 4. Lifecycle & Deletion Tests
  // ==========================================================================

  describe('4. Bot Lifecycle (Archive, Unarchive, Deletion)', () => {
    it('4.1 archives a Bot, preserves in SQLite, and unarchive restores active status', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      const bot = botManager.createBot(sessionA, {
        name: 'Archivable Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      // Archive bot
      const archived = botManager.archiveBot(sessionA, bot.id)
      expect(archived.status).toBe('archived')

      // Query database directly
      const dbRow = testCtx.botRepo.getById(bot.id, kb.id)
      expect(dbRow?.status).toBe('archived')

      // Listing active bots excludes archived
      const activeList = botManager.listBots(sessionA, { status: 'active' })
      expect(activeList.map((b) => b.id)).not.toContain(bot.id)

      // Listing archived bots includes it
      const archivedList = botManager.listBots(sessionA, { status: 'archived' })
      expect(archivedList.map((b) => b.id)).toContain(bot.id)

      // Unarchive bot
      const restored = botManager.unarchiveBot(sessionA, bot.id)
      expect(restored.status).toBe('active')

      const restoredDbRow = testCtx.botRepo.getById(bot.id, kb.id)
      expect(restoredDbRow?.status).toBe('active')
    })

    it('4.2 deletes a Bot, cascade-cleans conversations, and leaves parent KB and docs intact', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo)
      botManager.activateWorkspace(sessionA, kb.id)

      const bot1 = botManager.createBot(sessionA, {
        name: 'Bot To Delete',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      const bot2 = botManager.createBot(sessionA, {
        name: 'Sibling Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      // Add conversation for bot1
      const convId = '66666666-6666-4666-8666-666666666666'
      const now = Date.now()
      testCtx.db
        .prepare(
          'INSERT INTO conversations (id, bot_id, knowledge_base_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(convId, bot1.id, kb.id, 'Ephemeral Thread', now, now)

      // Add synthetic document in KB
      const docId = '77777777-7777-4777-8777-777777777777'
      testCtx.db
        .prepare(
          `INSERT INTO knowledge_sources (
            id, knowledge_base_id, file_name, original_file_name, relative_file_path,
            file_type, mime_type, file_size, content_hash, indexing_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          docId,
          kb.id,
          'notes.md',
          'notes.md',
          'notes.md',
          'md',
          'text/markdown',
          120,
          'a'.repeat(64),
          'completed',
          now,
          now
        )

      // Delete bot1
      const delResult = botManager.deleteBot(sessionA, bot1.id)
      expect(delResult.success).toBe(true)
      expect(delResult.botId).toBe(bot1.id)

      // Bot 1 is deleted from DB
      expect(botManager.getBot(sessionA, bot1.id)).toBeNull()

      // Bot 1's conversation was cascade-deleted
      const convCount = testCtx.db
        .prepare('SELECT count(*) as c FROM conversations WHERE id = ?')
        .get(convId) as { c: number }
      expect(convCount.c).toBe(0)

      // Sibling Bot 2 remains intact
      expect(botManager.getBot(sessionA, bot2.id)).not.toBeNull()

      // Parent Knowledge Base remains intact
      const kbRecord = testCtx.kbRepo.getById(kb.id)
      expect(kbRecord).not.toBeNull()

      // Knowledge Base documents remain intact
      const docCount = testCtx.db
        .prepare('SELECT count(*) as c FROM knowledge_sources WHERE id = ?')
        .get(docId) as { c: number }
      expect(docCount.c).toBe(1)
    })
  })

  describe('Step 12.3: Configurable Bot Response Policies', () => {
    it('creates newly added Bots with default balanced_kb_first policy when omitted', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Policy Default KB' })
      activeContext.activateWorkspace(sessionA, kb.id)

      const created = botManager.createBot(sessionA, {
        name: 'Default Balanced Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      expect(created.responsePolicy).toBe('balanced_kb_first')
      expect(botManager.getBot(sessionA, created.id)?.responsePolicy).toBe('balanced_kb_first')
    })

    it('preserves explicit responsePolicy on creation across all three supported policies', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Policy Creation KB' })
      activeContext.activateWorkspace(sessionA, kb.id)

      const strictBot = botManager.createBot(sessionA, {
        name: 'Strict Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        responsePolicy: 'strict_kb_only'
      })
      const balancedBot = botManager.createBot(sessionA, {
        name: 'Balanced Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        responsePolicy: 'balanced_kb_first'
      })
      const generalBot = botManager.createBot(sessionA, {
        name: 'General Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        responsePolicy: 'general_ai_chat'
      })

      expect(strictBot.responsePolicy).toBe('strict_kb_only')
      expect(balancedBot.responsePolicy).toBe('balanced_kb_first')
      expect(generalBot.responsePolicy).toBe('general_ai_chat')
      expect(botManager.listBots(sessionA).find((b) => b.id === strictBot.id)?.responsePolicy).toBe(
        'strict_kb_only'
      )
    })

    it('updates responsePolicy independently of tool permissions and vice versa', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Policy Independence KB' })
      activeContext.activateWorkspace(sessionA, kb.id)

      const bot = botManager.createBot(sessionA, {
        name: 'Evolving Policy Bot',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        responsePolicy: 'strict_kb_only',
        enabledTools: ['search_knowledge_base', 'prepare_report']
      })

      const policyUpdated = botManager.updateBot(sessionA, bot.id, {
        responsePolicy: 'general_ai_chat'
      })
      expect(policyUpdated.responsePolicy).toBe('general_ai_chat')
      expect(policyUpdated.enabledTools).toEqual(['search_knowledge_base', 'prepare_report'])

      const toolsUpdated = botManager.updateBot(sessionA, bot.id, {
        enabledTools: ['read_project_file']
      })
      expect(toolsUpdated.responsePolicy).toBe('general_ai_chat')
      expect(toolsUpdated.enabledTools).toEqual(['read_project_file'])
    })

    it('rejects unsupported responsePolicy values via strict Zod validation', () => {
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Policy Rejection KB' })
      activeContext.activateWorkspace(sessionA, kb.id)

      expect(() =>
        botManager.createBot(sessionA, {
          name: 'Invalid Bot',
          modelId: 'gpt-6-luna',
          responsePolicy: 'invalid_policy' as never
        })
      ).toThrow(BotValidationError)
    })
  })

  // ==========================================================================
  // 8. Phase 15.2: Bot Branching & Lineage
  // ==========================================================================

  describe('8. Bot Branching & Lineage (Phase 15.2)', () => {
    it('branches an independent child Bot with copied config, canonical conversation + segment, and zero memories', () => {
      const convRepo = new ConversationRepository(testCtx.db)
      const memRepo = new BotMemoryRepository(testCtx.db)
      const managerWithConv = new BotManagerService({
        botRepo: testCtx.botRepo,
        kbRepo: testCtx.kbRepo,
        connectionRepo,
        conversationRepo: convRepo,
        db: testCtx.db,
        registry,
        activeContext
      })

      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Lineage KB' })
      managerWithConv.activateWorkspace(sessionA, kb.id)

      const parent = managerWithConv.createBot(sessionA, {
        name: 'Lead Architect',
        modelId: 'gpt-6-luna',
        description: 'Reviews architecture docs',
        systemPrompt: 'Always identify trade-offs.',
        providerConnectionId: openAiConnId,
        responsePolicy: 'strict_kb_only',
        enabledTools: ['search_knowledge_base', 'prepare_report']
      })

      // Seed parent conversation message, memory, and agent run (must NOT be copied to child)
      const parentConv = convRepo.getByBotId(parent.id, kb.id)!
      testCtx.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, segment_id, role, content, created_at)
           VALUES ('msg-parent-1', ?, ?, 'user', 'Parent secret prompt', ?)`
        )
        .run(parentConv.id, parentConv.id, Date.now())

      memRepo.create({
        botId: parent.id,
        knowledgeBaseId: kb.id,
        memoryType: 'pinned_instruction',
        content: 'Parent private memory'
      })

      testCtx.db
        .prepare(
          `INSERT INTO agent_runs (id, bot_id, conversation_id, knowledge_base_id, status, selected_model, started_at)
           VALUES ('run-parent-1', ?, ?, ?, 'completed', 'gpt-6-luna', ?)`
        )
        .run(parent.id, parentConv.id, kb.id, Date.now())

      const child = managerWithConv.branchBot(sessionA, {
        parentBotId: parent.id,
        name: 'Security Architect Branch'
      })

      expect(child.id).not.toBe(parent.id)
      expect(child.knowledgeBaseId).toBe(kb.id)
      expect(child.name).toBe('Security Architect Branch')
      expect(child.parentBotId).toBe(parent.id)
      expect(child.parentBotNameSnapshot).toBe('Lead Architect')
      expect(child.branchedAt).toBeTypeOf('number')
      expect(child.providerConnectionId).toBe(openAiConnId)
      expect(child.modelId).toBe('gpt-6-luna')
      expect(child.description).toBe('Reviews architecture docs')
      expect(child.systemPrompt).toBe('Always identify trade-offs.')
      expect(child.responsePolicy).toBe('strict_kb_only')
      expect(child.enabledTools).toEqual(['search_knowledge_base', 'prepare_report'])

      // Child has its own canonical conversation and initial segment, with 0 messages and 0 runs
      const childConv = convRepo.getByBotId(child.id, kb.id)
      expect(childConv).not.toBeNull()
      expect(childConv?.id).not.toBe(parentConv.id)
      const childSegments = convRepo.getSegments(childConv!.id)
      expect(childSegments).toHaveLength(1)
      expect(childSegments[0].segmentOrder).toBe(0)

      const childMsgCount = testCtx.db
        .prepare('SELECT COUNT(*) as c FROM messages WHERE conversation_id = ?')
        .get(childConv!.id) as { c: number }
      expect(childMsgCount.c).toBe(0)

      const childRunCount = testCtx.db
        .prepare('SELECT COUNT(*) as c FROM agent_runs WHERE bot_id = ?')
        .get(child.id) as { c: number }
      expect(childRunCount.c).toBe(0)

      // Child starts with 0 memories
      expect(memRepo.listByBot(child.id, kb.id)).toHaveLength(0)

      // Editing parent does not mutate child, and editing child does not mutate parent
      const updatedParent = managerWithConv.updateBot(sessionA, parent.id, {
        name: 'Lead Architect v2',
        systemPrompt: 'Parent changed instructions',
        providerConnectionId: anthropicConnId,
        modelId: 'claude-sonnet-5-5',
        responsePolicy: 'general_ai_chat',
        enabledTools: []
      })
      expect(updatedParent.name).toBe('Lead Architect v2')

      const childAfterParentEdit = managerWithConv.getBotOrThrow(sessionA, child.id)
      expect(childAfterParentEdit.systemPrompt).toBe('Always identify trade-offs.')
      expect(childAfterParentEdit.modelId).toBe('gpt-6-luna')
      expect(childAfterParentEdit.providerConnectionId).toBe(openAiConnId)
      expect(childAfterParentEdit.responsePolicy).toBe('strict_kb_only')
      expect(childAfterParentEdit.enabledTools).toEqual(['search_knowledge_base', 'prepare_report'])
      expect(childAfterParentEdit.parentBotNameSnapshot).toBe('Lead Architect')

      managerWithConv.updateBot(sessionA, child.id, {
        systemPrompt: 'Focus purely on threat modeling',
        responsePolicy: 'balanced_kb_first'
      })
      const parentAfterChildEdit = managerWithConv.getBotOrThrow(sessionA, parent.id)
      expect(parentAfterChildEdit.systemPrompt).toBe('Parent changed instructions')
      expect(parentAfterChildEdit.responsePolicy).toBe('general_ai_chat')
    })

    it('rejects cross-KB parent branching and missing parent IDs', () => {
      const kb1 = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'KB Alpha' })
      const kb2 = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'KB Beta' })

      botManager.activateWorkspace(sessionA, kb1.id)
      const parentKb1 = botManager.createBot(sessionA, {
        name: 'Alpha Parent',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      botManager.activateWorkspace(sessionB, kb2.id)
      expect(() =>
        botManager.branchBot(sessionB, {
          parentBotId: parentKb1.id,
          name: 'Cross-KB Hijack'
        })
      ).toThrow(BotNotFoundError)

      expect(() =>
        botManager.branchBot(sessionB, {
          parentBotId: '99999999-9999-4999-8999-999999999999',
          name: 'Missing Parent'
        })
      ).toThrow(BotNotFoundError)
    })

    it('rolls back entire child Bot creation if canonical conversation initialization fails', () => {
      const failingConvRepo = {
        getOrCreate: () => {
          throw new Error('Simulated conversation creation failure')
        }
      } as unknown as ConversationRepository

      const txManager = new BotManagerService({
        botRepo: testCtx.botRepo,
        kbRepo: testCtx.kbRepo,
        connectionRepo,
        conversationRepo: failingConvRepo,
        db: testCtx.db,
        registry,
        activeContext
      })

      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Tx Rollback KB' })
      txManager.activateWorkspace(sessionA, kb.id)
      const parent = botManager.createBot(sessionA, {
        name: 'Parent Tx',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId
      })

      expect(() =>
        txManager.branchBot(sessionA, {
          parentBotId: parent.id,
          name: 'Rolled Back Child'
        })
      ).toThrow(/Simulated conversation creation failure/)

      const botsInKb = testCtx.botRepo.listByKnowledgeBase(kb.id)
      expect(botsInKb).toHaveLength(1)
      expect(botsInKb[0].id).toBe(parent.id)
    })

    it('copies fileAccessMode and respects default and explicit copyFileConnections behavior during branching', () => {
      const sourceRepo = new KnowledgeSourceRepository(testCtx.db)
      const fileConnRepo = new BotFileConnectionRepository(testCtx.db)
      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Branch File Access KB' })

      const s1Id = '11111111-1111-4111-8111-aaaaaaaaaaa1'
      const s2Id = '11111111-1111-4111-8111-aaaaaaaaaaa2'
      const now = Date.now()
      sourceRepo.create({
        id: s1Id,
        knowledge_base_id: kb.id,
        file_name: 's1.md',
        original_file_name: 'Primary Spec.md',
        relative_file_path: 'originals/s1.md',
        file_type: 'md',
        mime_type: 'text/markdown',
        file_size: 256,
        content_hash: 'hash1'.padEnd(64, '0'),
        indexing_status: 'completed',
        created_at: now,
        updated_at: now
      })
      sourceRepo.create({
        id: s2Id,
        knowledge_base_id: kb.id,
        file_name: 's2.md',
        original_file_name: 'Secondary Guide.md',
        relative_file_path: 'originals/s2.md',
        file_type: 'md',
        mime_type: 'text/markdown',
        file_size: 256,
        content_hash: 'hash2'.padEnd(64, '0'),
        indexing_status: 'completed',
        created_at: now,
        updated_at: now
      })

      botManager.activateWorkspace(sessionA, kb.id)

      // 1. Parent with selected_documents: legacy { parentBotId, name } copies connections + roles by default
      const selectedParent = botManager.createBot(sessionA, {
        name: 'Selected Parent',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        fileAccessMode: 'selected_documents'
      })
      fileConnRepo.connect({
        botId: selectedParent.id,
        knowledgeBaseId: kb.id,
        sourceId: s1Id,
        connectionRole: 'prioritized'
      })
      fileConnRepo.connect({
        botId: selectedParent.id,
        knowledgeBaseId: kb.id,
        sourceId: s2Id,
        connectionRole: 'standard'
      })

      const childSelectedDefault = botManager.branchBot(sessionA, {
        parentBotId: selectedParent.id,
        name: 'Child Default Copy'
      })
      expect(childSelectedDefault.fileAccessMode).toBe('selected_documents')
      const copiedConns = fileConnRepo.listByBot(childSelectedDefault.id, kb.id)
      expect(copiedConns).toHaveLength(2)
      expect(copiedConns.find((c) => c.sourceId === s1Id)?.connectionRole).toBe('prioritized')
      expect(copiedConns.find((c) => c.sourceId === s2Id)?.connectionRole).toBe('standard')

      // Editing child's connections does not affect parent
      fileConnRepo.disconnect(childSelectedDefault.id, s1Id, kb.id)
      expect(fileConnRepo.listByBot(selectedParent.id, kb.id)).toHaveLength(2)

      // 2. Explicit copyFileConnections: false skips copying even in selected_documents mode
      const childNoCopy = botManager.branchBot(sessionA, {
        parentBotId: selectedParent.id,
        name: 'Child Opt Out',
        copyFileConnections: false
      })
      expect(childNoCopy.fileAccessMode).toBe('selected_documents')
      expect(fileConnRepo.listByBot(childNoCopy.id, kb.id)).toHaveLength(0)

      // 3. Parent in all_kb_documents does not copy connections by default unless copyFileConnections: true
      const allKbParent = botManager.createBot(sessionA, {
        name: 'All KB Parent',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        fileAccessMode: 'all_kb_documents'
      })
      fileConnRepo.connect({
        botId: allKbParent.id,
        knowledgeBaseId: kb.id,
        sourceId: s1Id,
        connectionRole: 'prioritized'
      })

      const childAllDefault = botManager.branchBot(sessionA, {
        parentBotId: allKbParent.id,
        name: 'All KB Child Default'
      })
      expect(childAllDefault.fileAccessMode).toBe('all_kb_documents')
      expect(fileConnRepo.listByBot(childAllDefault.id, kb.id)).toHaveLength(0)

      const childAllOptIn = botManager.branchBot(sessionA, {
        parentBotId: allKbParent.id,
        name: 'All KB Child Opt In',
        copyFileConnections: true
      })
      expect(fileConnRepo.listByBot(childAllOptIn.id, kb.id)).toHaveLength(1)
      expect(fileConnRepo.listByBot(childAllOptIn.id, kb.id)[0].connectionRole).toBe('prioritized')
    })

    it('rolls back entire child Bot creation when copying file connections fails', () => {
      const failingConnRepo = {
        copyConnectionsForBot: () => {
          throw new Error('Simulated file connection copy failure')
        }
      } as unknown as BotFileConnectionRepository

      const rollbackManager = new BotManagerService({
        botRepo: testCtx.botRepo,
        kbRepo: testCtx.kbRepo,
        connectionRepo,
        botFileConnectionRepo: failingConnRepo,
        conversationRepo: new ConversationRepository(testCtx.db),
        db: testCtx.db,
        registry,
        activeContext
      })

      const kb = createKnowledgeBaseFixture(testCtx.kbRepo, { name: 'Conn Rollback KB' })
      rollbackManager.activateWorkspace(sessionA, kb.id)
      const parent = rollbackManager.createBot(sessionA, {
        name: 'Parent Conn Rollback',
        modelId: 'gpt-6-luna',
        providerConnectionId: openAiConnId,
        fileAccessMode: 'selected_documents'
      })

      expect(() =>
        rollbackManager.branchBot(sessionA, {
          parentBotId: parent.id,
          name: 'Rolled Back File Child'
        })
      ).toThrow(/Simulated file connection copy failure/)

      expect(testCtx.botRepo.listByKnowledgeBase(kb.id).map((b) => b.id)).toEqual([parent.id])
    })
  })
})
