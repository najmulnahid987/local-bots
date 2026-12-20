// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { generateText } from 'ai'
import { z } from 'zod'
import {
  mapToolsToAiSdk,
  mapAgentMessagesToChatMessages,
  mapAgentMessagesToModelMessages,
  toJsonSchemaParameters
} from './ai-sdk-tool-mapper'
import { BoundedAgentRuntime } from '../services/bounded-agent-runtime'
import type {
  AgentModelStepExecutor,
  AgentModelStepRequest,
  AgentModelStepResult
} from './agent-model-step-executor'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import { KnowledgeBaseRepository } from '../database/repositories/knowledge-base-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import { BotFileConnectionRepository } from '../database/repositories/bot-file-connection-repository'
import { BotRepository } from '../database/repositories/bot-repository'
import { AgentRunRepository } from '../database/repositories/agent-run-repository'
import { ToolEventRepository } from '../database/repositories/tool-event-repository'
import { ToolRegistry } from '../tools/tool-registry'
import { SearchKnowledgeBaseTool } from '../tools/knowledge-base/search-knowledge-base-tool'
import { ReadKnowledgeSourceTool } from '../tools/knowledge-base/read-knowledge-source-tool'
import { ListKnowledgeSourcesTool } from '../tools/knowledge-base/list-knowledge-sources-tool'
import { BotRagService } from '../services/bot-rag-service'
import { BotFileAccessService } from '../services/bot-file-access-service'
import { ApprovalController } from '../services/approval-controller'
import { WorkspaceFolderService } from '../services/workspace-folder-service'
import { KNOWLEDGE_BASE_ONLY_RESPONSES } from '../services/knowledge-base-only-policy'
import { OllamaAdapter } from '../providers/ollama/ollama-adapter'
import type { AgentTool } from '../tools/agent-tool'

describe('Agent Tool Execution Root-Cause Regressions (Step 4)', () => {
  let dbCtx: MigratedTestDatabaseContext
  let kbRepo: KnowledgeBaseRepository
  let botRepo: BotRepository
  let agentRunRepo: AgentRunRepository
  let toolEventRepo: ToolEventRepository
  let approvalController: ApprovalController
  let workspaceFolderService: WorkspaceFolderService

  beforeEach(() => {
    dbCtx = createMigratedTestDatabase()
    kbRepo = new KnowledgeBaseRepository(dbCtx.db)
    botRepo = new BotRepository(dbCtx.db)
    agentRunRepo = new AgentRunRepository(dbCtx.db)
    toolEventRepo = new ToolEventRepository(dbCtx.db)
    approvalController = new ApprovalController()
    workspaceFolderService = new WorkspaceFolderService()
  })

  afterEach(() => {
    dbCtx.cleanup()
  })

  it('1. AI SDK v7 mapToolsToAiSdk preserves full JSON Schema properties in generateText', async () => {
    const zodSchema = z.object({
      query: z.string().min(1).describe('Search query'),
      limit: z.number().int().optional()
    })

    const aiTools = mapToolsToAiSdk([
      {
        name: 'search_knowledge_base',
        description: 'Search authorized KB documents',
        parameters: zodSchema
      }
    ])

    let capturedTools: unknown[] = []
    const mockModel = {
      specificationVersion: 'v3' as const,
      provider: 'mock',
      modelId: 'mock-tool-model',
      supportedUrls: {},
      doGenerate: async (opts: { tools?: unknown[] }) => {
        capturedTools = opts.tools ?? []
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
          warnings: []
        }
      }
    }

    await generateText({
      model: mockModel as unknown as Parameters<typeof generateText>[0]['model'],
      prompt: 'Find project requirements',
      tools: aiTools
    })

    expect(capturedTools).toHaveLength(1)
    const sentTool = capturedTools[0] as {
      name: string
      inputSchema: { properties?: Record<string, unknown>; required?: string[] }
    }
    expect(sentTool.name).toBe('search_knowledge_base')
    expect(sentTool.inputSchema.properties).toHaveProperty('query')
    expect(sentTool.inputSchema.properties).toHaveProperty('limit')
    expect(sentTool.inputSchema.required).toContain('query')
  })

  it('2. toJsonSchemaParameters converts Zod schemas to valid JSON Schema for Ollama without _def leakage', () => {
    const zodSchema = z.object({
      query: z.string(),
      sourceId: z.string().uuid().optional()
    })

    const json = toJsonSchemaParameters(zodSchema)
    const serialized = JSON.stringify(json)

    expect(json.type).toBe('object')
    expect(json.properties).toBeDefined()
    expect((json.properties as Record<string, unknown>).query).toEqual({ type: 'string' })
    expect(serialized).not.toContain('"def"')
    expect(serialized).not.toContain('"_def"')
    expect(serialized).not.toContain('"$schema"')
  })

  it('3. message mappers preserve plural toolCalls and matching toolCallId results', () => {
    const history = [
      { role: 'user' as const, content: 'Compare doc A and doc B' },
      {
        role: 'assistant' as const,
        toolCalls: [
          { toolCallId: 'tc_1', toolName: 'search_knowledge_base', rawArguments: { query: 'A' } },
          { toolCallId: 'tc_2', toolName: 'read_knowledge_source', rawArguments: { sourceId: 's2' } }
        ]
      },
      { role: 'tool' as const, toolCallId: 'tc_1', toolName: 'search_knowledge_base', content: 'Doc A info' },
      { role: 'tool' as const, toolCallId: 'tc_2', toolName: 'read_knowledge_source', content: 'Doc B info' }
    ]

    const chatMapped = mapAgentMessagesToChatMessages(history)
    expect(chatMapped.messages[1].toolCalls).toHaveLength(2)
    expect(chatMapped.messages[1].toolCalls?.[0].id).toBe('tc_1')
    expect(chatMapped.messages[1].toolCalls?.[1].id).toBe('tc_2')

    const modelMapped = mapAgentMessagesToModelMessages(history)
    const assistantParts = modelMapped.messages[1].content as Array<{
      type: string
      toolCallId?: string
    }>
    expect(assistantParts.filter((p) => p.type === 'tool-call')).toHaveLength(2)
    expect(assistantParts.map((p) => p.toolCallId)).toEqual(['tc_1', 'tc_2'])
  })

  function createSearchTool(
    resultsByKb: Record<string, ReadonlyArray<{ text: string; fileName: string; citationNumber: number }>>,
    options?: { throwOnExecute?: boolean }
  ): AgentTool<{ query: string }> {
    return {
      name: 'search_knowledge_base',
      description: 'Search Knowledge Base documents',
      requiredPermission: 'search_knowledge_base',
      schema: z.object({ query: z.string().min(1) }),
      execute: async (_args, ctx) => {
        if (options?.throwOnExecute) {
          throw new Error('Vector/FTS index temporarily locked')
        }
        const rows = resultsByKb[ctx.knowledgeBaseId] ?? []
        const citations = rows.map((r) => ({
          citationNumber: r.citationNumber,
          sourceId: `src-${ctx.knowledgeBaseId}-${r.citationNumber}`,
          chunkId: `chk-${ctx.knowledgeBaseId}-${r.citationNumber}`,
          fileName: r.fileName,
          fileType: 'md',
          pageNumber: null,
          headingPath: ['Overview'],
          chunkIndex: 0
        }))
        return {
          toolName: 'search_knowledge_base',
          resultSummary: `Found ${rows.length} chunk(s)`,
          result: {
            status: rows.length > 0 ? 'SUCCESS' : 'NO_RESULTS',
            citations,
            chunks: rows.map((r) => ({
              citationNumber: r.citationNumber,
              fileName: r.fileName,
              content: r.text
            }))
          }
        }
      }
    }
  }

  function createReadTool(): AgentTool<{ sourceId: string }> {
    return {
      name: 'read_knowledge_source',
      description: 'Read a Knowledge Base source document',
      requiredPermission: 'read_knowledge_source',
      schema: z.object({ sourceId: z.string().min(1) }),
      execute: async (args, ctx) => ({
        toolName: 'read_knowledge_source',
        resultSummary: `Read ${args.sourceId}`,
        result: {
          sourceId: args.sourceId,
          fileName: 'architecture.md',
          fileType: 'md',
          chunks: [
            {
              chunkId: `chk-read-${ctx.knowledgeBaseId}`,
              chunkIndex: 1,
              heading: 'Security',
              content: 'Credentials use OS safeStorage.'
            }
          ]
        }
      })
    }
  }

  function makeRuntime(
    decisions: AgentModelStepResult[],
    toolRegistry: ToolRegistry,
    capturedRequests: AgentModelStepRequest[] = []
  ): BoundedAgentRuntime {
    const stepExecutor: AgentModelStepExecutor = {
      executeStep: async (req) => {
        capturedRequests.push(req)
        const next = decisions.shift()
        if (!next) {
          throw new Error('No more mock decisions queued')
        }
        return next
      }
    }
    const deps: ConstructorParameters<typeof BoundedAgentRuntime>[0] = {
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      agentRunRepository: agentRunRepo,
      toolEventRepository: toolEventRepo,
      toolRegistry,
      stepExecutor,
      approvalController,
      workspaceFolderService
    }
    return new BoundedAgentRuntime(deps)
  }

  it('4. strict_kb_only full lifecycle: injects tool guide, executes KB search, returns chunks to model, produces cited answer', async () => {
    const kb = kbRepo.create({ name: 'Orbit Docs', description: 'Docs' })
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Strict Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base', 'read_knowledge_base_document']
    })

    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(
      createSearchTool({
        [kb.id]: [
          {
            citationNumber: 1,
            fileName: 'security.md',
            text: 'Orbit encrypts API keys using Electron safeStorage.'
          }
        ]
      })
    )

    const requests: AgentModelStepRequest[] = []
    const runtime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_search_1',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'API key encryption' }
        },
        {
          type: 'final',
          content: 'Orbit protects API keys using Electron safeStorage [1].'
        }
      ],
      registry,
      requests
    )

    const res = await runtime.run({
      botId: bot.id,
      task: 'How does Orbit encrypt API keys?'
    })

    expect(res.status).toBe('completed')
    expect(res.iterationCount).toBe(2)
    expect(res.toolEvents).toHaveLength(1)
    expect(res.toolEvents[0].status).toBe('completed')
    expect(res.citations).toHaveLength(1)
    expect(res.finalResponse).toContain('safeStorage [1]')

    // Step 1 system prompt includes Agent Tool Retrieval Workflow
    const step1Sys = requests[0].history.find((m) => m.role === 'system')
    expect(step1Sys?.role === 'system' ? step1Sys.content : '').toContain(
      'Agent Tool Retrieval Workflow'
    )

    // Step 2 receives tool result content from search_knowledge_base
    const step2ToolMsg = requests[1].history.find((m) => m.role === 'tool')
    expect(step2ToolMsg?.role === 'tool' ? step2ToolMsg.content : '').toContain(
      'Orbit encrypts API keys using Electron safeStorage.'
    )
  })

  it('5. strict_kb_only empty retrieval returns legitimate KB refusal without fabricating evidence', async () => {
    const kb = kbRepo.create({ name: 'Empty KB', description: '' })
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Strict Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base']
    })

    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(createSearchTool({}))

    const runtime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_empty',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'nonexistent topic' }
        },
        {
          type: 'final',
          content: 'Attempted answer from general memory'
        }
      ],
      registry
    )

    const res = await runtime.run({
      botId: bot.id,
      task: 'Tell me about an unindexed topic'
    })

    expect(res.status).toBe('completed')
    expect(res.toolEvents).toHaveLength(1)
    expect(res.citations).toHaveLength(0)
    expect(res.finalResponse).toBe(KNOWLEDGE_BASE_ONLY_RESPONSES.NO_EVIDENCE)
  })

  it('6. supports multiple parallel tool calls in one turn and consecutive tool rounds', async () => {
    const kb = kbRepo.create({ name: 'Multi Tool KB', description: '' })
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Analyst Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base', 'read_knowledge_base_document']
    })

    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(
      createSearchTool({
        [kb.id]: [{ citationNumber: 1, fileName: 'architecture.md', text: 'Local-first Electron.' }]
      })
    )
    registry.register(createReadTool())

    const runtime = makeRuntime(
      [
        {
          type: 'tool_calls',
          calls: [
            {
              toolCallId: 'call_1',
              toolName: 'search_knowledge_base',
              rawArguments: { query: 'architecture' }
            },
            {
              toolCallId: 'call_2',
              toolName: 'read_knowledge_source',
              rawArguments: { sourceId: '11111111-1111-4111-8111-111111111111' }
            }
          ]
        },
        {
          type: 'tool_call',
          toolCallId: 'call_3',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'safeStorage' }
        },
        {
          type: 'final',
          content: 'Architecture uses Electron and safeStorage [1].'
        }
      ],
      registry
    )

    const res = await runtime.run({
      botId: bot.id,
      task: 'Summarize architecture and security'
    })

    expect(res.status).toBe('completed')
    expect(res.iterationCount).toBe(3)
    expect(res.toolEvents).toHaveLength(3)
    expect(res.toolEvents.every((e) => e.status === 'completed')).toBe(true)
  })

  it('7. handles tool execution failures cleanly and enforces cross-KB isolation', async () => {
    const kbA = kbRepo.create({ name: 'KB A', description: '' })
    const kbB = kbRepo.create({ name: 'KB B', description: '' })
    const botA = botRepo.create({
      knowledgeBaseId: kbA.id,
      name: 'Bot A',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base']
    })

    const failingRegistry = new ToolRegistry({
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo
    })
    failingRegistry.register(createSearchTool({}, { throwOnExecute: true }))

    const failingRuntime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_fail',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'test' }
        }
      ],
      failingRegistry
    )

    const failRes = await failingRuntime.run({
      botId: botA.id,
      task: 'Trigger tool failure'
    })
    expect(failRes.status).toBe('failed')
    expect(failRes.toolEvents[0]?.status).toBe('failed')

    // Cross-KB isolation: KB B data is never returned when running Bot A in KB A
    const isolatedRegistry = new ToolRegistry({
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo
    })
    isolatedRegistry.register(
      createSearchTool({
        [kbB.id]: [{ citationNumber: 1, fileName: 'secret-b.md', text: 'Confidential KB B secret' }]
      })
    )
    const isolatedRuntime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_iso',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'secret' }
        },
        {
          type: 'final',
          content: 'No answer'
        }
      ],
      isolatedRegistry
    )

    const isoRes = await isolatedRuntime.run({
      botId: botA.id,
      task: 'Search for KB B secret'
    })
    expect(isoRes.status).toBe('completed')
    expect(isoRes.citations).toHaveLength(0)
    expect(isoRes.finalResponse).toBe(KNOWLEDGE_BASE_ONLY_RESPONSES.NO_EVIDENCE)
  })

  it('8. respects general_ai_chat and balanced_kb_first response policies without forcing strict refusal', async () => {
    const kb = kbRepo.create({ name: 'Flexible KB', description: '' })
    const generalBot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'General Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'general_ai_chat',
      toolPermissions: ['search_knowledge_base']
    })
    const balancedBot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Balanced Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'balanced_kb_first',
      toolPermissions: ['search_knowledge_base']
    })

    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(createSearchTool({}))

    const generalRuntime = makeRuntime(
      [{ type: 'final', content: '2 + 2 equals 4.' }],
      registry
    )
    const generalRes = await generalRuntime.run({
      botId: generalBot.id,
      task: 'What is 2 + 2?'
    })
    expect(generalRes.status).toBe('completed')
    expect(generalRes.finalResponse).toBe('2 + 2 equals 4.')

    // balanced_kb_first preserves strict KB fallback when 0 KB evidence is found in agent mode
    const balancedRuntime = makeRuntime(
      [{ type: 'final', content: 'Fallback response' }],
      registry
    )
    const balancedRes = await balancedRuntime.run({
      botId: balancedBot.id,
      task: 'Answer without docs'
    })
    expect(balancedRes.status).toBe('completed')
    expect(balancedRes.finalResponse).toBe(KNOWLEDGE_BASE_ONLY_RESPONSES.NO_EVIDENCE)
  })

  it('9. provides real KnowledgeSource manifest + read_knowledge_source citations when keyword search misses connected docs', async () => {
    const kb = kbRepo.create({ name: 'Connected Docs KB', description: '' })
    const sourceRepo = new KnowledgeSourceRepository(dbCtx.db)
    const connRepo = new BotFileConnectionRepository(dbCtx.db)
    const fileAccessService = new BotFileAccessService({
      db: dbCtx.db,
      botRepo,
      kbRepo,
      sourceRepo,
      connectionRepo: connRepo
    })

    const connectedSrc = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kb.id,
      file_name: 'connected.json',
      original_file_name: 'airports.json',
      relative_file_path: 'airports.json',
      file_type: 'json',
      mime_type: 'application/json',
      file_size: 120,
      content_hash: 'a'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now() + 1000
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kb.id,
        source_id: connectedSrc.id,
        chunk_index: 0,
        content: '{"DAC":"Hazrat Shahjalal International Airport","city":"Dhaka"}',
        page_number: null,
        token_count: 15,
        metadata_json: '{}'
      }
    ])

    const unconnectedSrc = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kb.id,
      file_name: 'unconnected.txt',
      original_file_name: 'unrelated.txt',
      relative_file_path: 'unrelated.txt',
      file_type: 'txt',
      mime_type: 'text/plain',
      file_size: 50,
      content_hash: 'b'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now() + 1000
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kb.id,
        source_id: unconnectedSrc.id,
        chunk_index: 0,
        content: 'Private unconnected document.',
        page_number: null,
        token_count: 5,
        metadata_json: '{}'
      }
    ])

    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Selected Docs Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      fileAccessMode: 'selected_documents',
      toolPermissions: ['search_knowledge_base', 'read_knowledge_base_document']
    })
    connRepo.connect({
      botId: bot.id,
      sourceId: connectedSrc.id,
      knowledgeBaseId: kb.id,
      connectionRole: 'standard'
    })

    const ragService = new BotRagService({
      db: dbCtx.db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })
    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(new SearchKnowledgeBaseTool(ragService))
    registry.register(new ReadKnowledgeSourceTool(sourceRepo, fileAccessService))

    const requests: AgentModelStepRequest[] = []
    const runtime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_miss',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'zzznonexistentkeyword' }
        },
        {
          type: 'tool_call',
          toolCallId: 'call_read',
          toolName: 'read_knowledge_source',
          rawArguments: { sourceId: connectedSrc.id }
        },
        {
          type: 'final',
          content: 'DAC is Hazrat Shahjalal International Airport in Dhaka [1].'
        }
      ],
      registry,
      requests
    )

    const res = await runtime.run({
      botId: bot.id,
      task: 'Tell me about the connected airport data',
      accessibleDocuments: [
        {
          sourceId: connectedSrc.id,
          fileName: 'airports.json',
          fileType: 'json',
          status: 'completed',
          chunkCount: 1
        }
      ]
    })

    expect(res.status).toBe('completed')
    expect(res.citations).toHaveLength(1)
    expect(res.finalResponse).toContain('Dhaka [1]')

    // Step 1 manifest includes connected file + UUID, never unconnected file
    const sys1 = requests[0].history.find((m) => m.role === 'system')
    const sysText = sys1?.role === 'system' ? sys1.content : ''
    expect(sysText).toContain(`"airports.json" (sourceId: ${connectedSrc.id}`)
    expect(sysText).not.toContain('unrelated.txt')

    // Step 2 tool output after search miss exposes availableDocuments with sourceId
    const tool1 = requests[1].history.find((m) => m.role === 'tool')
    expect(tool1?.role === 'tool' ? tool1.content : '').toContain(connectedSrc.id)
    expect(tool1?.role === 'tool' ? tool1.content : '').not.toContain(unconnectedSrc.id)

    // Step 3 tool output from read_knowledge_source includes [1] citation prefix
    const tool2 = [...requests[2].history].reverse().find((m) => m.role === 'tool')
    expect(tool2?.role === 'tool' ? tool2.content : '').toContain('[1] Chunk 0:')
  })

  it('10. OllamaAdapter preserves assistant tool_calls and tool_name in /api/chat payload', async () => {
    const capturedBodies: Array<{ messages?: Array<Record<string, unknown>> }> = []
    const fakeFetch: typeof fetch = async (_url, init) => {
      if (typeof init?.body === 'string') {
        capturedBodies.push(JSON.parse(init.body))
      }
      return new Response(
        JSON.stringify({
          model: 'qwen3:8b',
          message: { role: 'assistant', content: 'Grounded answer [1].' },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 10,
          eval_count: 5
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const adapter = new OllamaAdapter({
      baseURL: 'http://127.0.0.1:11434',
      fetchFn: fakeFetch
    })

    await adapter.generateText('', {
      modelId: 'qwen3:8b',
      systemPrompt: 'You are a KB assistant.',
      messages: [
        { role: 'user', content: 'What is in my file?' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_1',
              name: 'search_knowledge_base',
              arguments: { query: 'overview' }
            }
          ]
        },
        {
          role: 'tool',
          name: 'search_knowledge_base',
          toolCallId: 'call_1',
          content: '[1] Chunk 0:\n<retrieved_context>\nImportant fact.\n</retrieved_context>'
        }
      ]
    })

    expect(capturedBodies).toHaveLength(1)
    const sentMessages = capturedBodies[0].messages ?? []
    expect(sentMessages[2]).toMatchObject({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          function: {
            name: 'search_knowledge_base',
            arguments: { query: 'overview' }
          }
        }
      ]
    })
    expect(sentMessages[3]).toMatchObject({
      role: 'tool',
      tool_name: 'search_knowledge_base'
    })
  })

  it('11. ReadKnowledgeSourceTool accepts legacy ready indexing_status', async () => {
    const kb = kbRepo.create({ name: 'Ready Status KB' })
    const sourceRepo = new KnowledgeSourceRepository(dbCtx.db)
    const fileAccessService = new BotFileAccessService({
      db: dbCtx.db,
      botRepo,
      kbRepo,
      sourceRepo
    })
    const readySrc = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kb.id,
      file_name: 'legacy.txt',
      original_file_name: 'legacy.txt',
      relative_file_path: 'docs/legacy.txt',
      file_type: 'txt',
      mime_type: 'text/plain',
      file_size: 40,
      content_hash: 'c'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now()
    })
    // Simulate legacy 'ready' status returned by repository (matching KnowledgeSourceRepository IN ('completed', 'ready'))
    const origGetById = sourceRepo.getById.bind(sourceRepo)
    const stubSourceRepo = {
      ...sourceRepo,
      getById: (id: string, kbId?: string) => {
        const row = origGetById(id, kbId)
        return row
          ? ({ ...row, indexing_status: 'ready' } as unknown as typeof row)
          : null
      },
      getChunksBySourceId: sourceRepo.getChunksBySourceId.bind(sourceRepo)
    } as unknown as KnowledgeSourceRepository
    const readyFileAccess = new BotFileAccessService({
      db: dbCtx.db,
      botRepo,
      kbRepo,
      sourceRepo: stubSourceRepo
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kb.id,
        source_id: readySrc.id,
        chunk_index: 0,
        content: 'Legacy ready chunk text.',
        page_number: null,
        token_count: 5,
        metadata_json: '{}'
      }
    ])
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Ready Reader Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['read_knowledge_source']
    })

    const tool = new ReadKnowledgeSourceTool(stubSourceRepo, readyFileAccess)
    const out = await tool.execute(
      { sourceId: readySrc.id },
      { botId: bot.id, knowledgeBaseId: kb.id }
    )
    expect(out.result.chunks).toHaveLength(1)
    expect(out.result.chunks[0].content).toBe('Legacy ready chunk text.')
  })

  it('12. list_knowledge_sources-only file listing answer succeeds without NO_EVIDENCE overwrite and rejects fake citations', async () => {
    const kb = kbRepo.create({ name: 'List Metadata KB' })
    const sourceRepo = new KnowledgeSourceRepository(dbCtx.db)
    const fileAccessService = new BotFileAccessService({
      db: dbCtx.db,
      botRepo,
      kbRepo,
      sourceRepo
    })
    const src = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kb.id,
      file_name: 'guide.md',
      original_file_name: 'guide.md',
      relative_file_path: 'docs/guide.md',
      file_type: 'md',
      mime_type: 'text/markdown',
      file_size: 80,
      content_hash: 'd'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now()
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kb.id,
        source_id: src.id,
        chunk_index: 0,
        content: 'Guide body content.',
        page_number: null,
        token_count: 4,
        metadata_json: '{}'
      }
    ])
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'List Only Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['list_knowledge_sources', 'search_knowledge_base', 'read_knowledge_source']
    })

    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(new ListKnowledgeSourcesTool(sourceRepo, fileAccessService))

    const okRuntime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_list_1',
          toolName: 'list_knowledge_sources',
          rawArguments: {}
        },
        {
          type: 'final',
          content: 'You have access to 1 document: guide.md.'
        }
      ],
      registry
    )
    const okRes = await okRuntime.run({
      botId: bot.id,
      task: 'Which files do you have access to?'
    })
    expect(okRes.status).toBe('completed')
    expect(okRes.finalResponse).toBe('You have access to 1 document: guide.md.')
    expect(okRes.listedSourceIds).toEqual([src.id])
    expect(okRes.citations).toEqual([])

    const fakeCitRuntime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_list_2',
          toolName: 'list_knowledge_sources',
          rawArguments: {}
        },
        {
          type: 'final',
          content: 'You have access to guide.md [1].'
        }
      ],
      registry
    )
    const fakeRes = await fakeCitRuntime.run({
      botId: bot.id,
      task: 'Which files do you have access to?'
    })
    expect(fakeRes.finalResponse).toBe(KNOWLEDGE_BASE_ONLY_RESPONSES.UNGROUNDED_RESPONSE)
  })

  it('13. strict_kb_only omits read_knowledge_source hints when bot lacks read_knowledge_source permission', async () => {
    const kb = kbRepo.create({ name: 'Search Only KB' })
    const sourceRepo = new KnowledgeSourceRepository(dbCtx.db)
    const fileAccessService = new BotFileAccessService({
      db: dbCtx.db,
      botRepo,
      kbRepo,
      sourceRepo
    })
    const src = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kb.id,
      file_name: 'notes.txt',
      original_file_name: 'notes.txt',
      relative_file_path: 'docs/notes.txt',
      file_type: 'txt',
      mime_type: 'text/plain',
      file_size: 40,
      content_hash: 'e'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now() + 1000
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kb.id,
        source_id: src.id,
        chunk_index: 0,
        content: 'Alpha beta notes.',
        page_number: null,
        token_count: 3,
        metadata_json: '{}'
      }
    ])
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Search Only Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base']
    })

    const ragService = new BotRagService({
      db: dbCtx.db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })
    const registry = new ToolRegistry({ botRepository: botRepo, knowledgeBaseRepository: kbRepo })
    registry.register(new SearchKnowledgeBaseTool(ragService))
    registry.register(new ReadKnowledgeSourceTool(sourceRepo, fileAccessService))

    const requests: AgentModelStepRequest[] = []
    const runtime = makeRuntime(
      [
        {
          type: 'tool_call',
          toolCallId: 'call_search_miss',
          toolName: 'search_knowledge_base',
          rawArguments: { query: 'zzznonexistent' }
        },
        {
          type: 'final',
          content: 'Nothing matched.'
        }
      ],
      registry,
      requests
    )

    const res = await runtime.run({
      botId: bot.id,
      task: 'Find zzznonexistent',
      accessibleDocuments: [
        {
          sourceId: src.id,
          fileName: 'notes.txt',
          fileType: 'txt',
          status: 'completed',
          chunkCount: 1
        }
      ]
    })
    const sysMsg = requests[0].history.find((m) => m.role === 'system')
    const sysText = sysMsg?.role === 'system' ? sysMsg.content : ''
    expect(sysText).not.toContain('read_knowledge_source')
    const toolMsg = requests[1].history.find((m) => m.role === 'tool')
    expect(toolMsg?.role === 'tool' ? toolMsg.content : '').not.toContain('read_knowledge_source')
    expect(res.finalResponse).toBe(KNOWLEDGE_BASE_ONLY_RESPONSES.NO_EVIDENCE)
    expect(res.refusalReason).toBe('tool_returned_no_results')
  })

  it('14. BotRagService retrieves authorized docs on summary/about meta queries and still refuses unrelated queries', () => {
    const kb = kbRepo.create({ name: 'Meta Query KB' })
    const kbOther = kbRepo.create({ name: 'Other KB' })
    const sourceRepo = new KnowledgeSourceRepository(dbCtx.db)
    const src = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kb.id,
      file_name: 'policy.txt',
      original_file_name: 'policy.txt',
      relative_file_path: 'docs/policy.txt',
      file_type: 'txt',
      mime_type: 'text/plain',
      file_size: 80,
      content_hash: 'f'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now() + 1000
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kb.id,
        source_id: src.id,
        chunk_index: 0,
        content: 'Employees receive 20 paid vacation days per calendar year.',
        page_number: null,
        token_count: 10,
        metadata_json: '{}'
      }
    ])
    const otherSrc = sourceRepo.create({
      id: randomUUID(),
      knowledge_base_id: kbOther.id,
      file_name: 'secret.txt',
      original_file_name: 'secret.txt',
      relative_file_path: 'docs/secret.txt',
      file_type: 'txt',
      mime_type: 'text/plain',
      file_size: 80,
      content_hash: '1'.repeat(64),
      indexing_status: 'completed',
      error_message: null,
      indexed_at: Date.now() + 1000
    })
    sourceRepo.insertChunks([
      {
        id: randomUUID(),
        knowledge_base_id: kbOther.id,
        source_id: otherSrc.id,
        chunk_index: 0,
        content: 'Top secret quantum teleportation blueprint.',
        page_number: null,
        token_count: 7,
        metadata_json: '{}'
      }
    ])
    const bot = botRepo.create({
      knowledgeBaseId: kb.id,
      name: 'Strict Policy Bot',
      modelId: 'gpt-5.4-mini',
      responsePolicy: 'strict_kb_only',
      toolPermissions: ['search_knowledge_base']
    })
    const ragService = new BotRagService({
      db: dbCtx.db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo
    })

    const summaryRes = ragService.retrieve({
      botId: bot.id,
      query: 'What is this file about? Please summarize my document.',
      enablePartialFallback: true
    })
    expect(summaryRes.status).toBe('SUCCESS')
    expect(summaryRes.chunks).toHaveLength(1)
    expect(summaryRes.chunks[0].sourceId).toBe(src.id)

    const unrelatedRes = ragService.retrieve({
      botId: bot.id,
      query: 'quantum teleportation blueprint',
      enablePartialFallback: true
    })
    expect(unrelatedRes.status).toBe('NO_RESULTS')
  })
})
