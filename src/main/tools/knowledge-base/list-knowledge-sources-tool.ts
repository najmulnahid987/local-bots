import { z } from 'zod'
import type { AgentTool, ToolExecutionContext, ToolExecutionOutput } from '../agent-tool'
import type { KnowledgeSourceRepository } from '../../database/repositories/knowledge-source-repository'
import {
  BotFileAccessService,
  createBotFileAccessServiceFromSourceRepo
} from '../../services/bot-file-access-service'

// ============================================================================
// Constants & Limits
// ============================================================================

export const MAX_LISTED_KNOWLEDGE_SOURCES = 100

// ============================================================================
// Input Schema
// ============================================================================

export const listKnowledgeSourcesInputSchema = z.object({}).strict()

export type ListKnowledgeSourcesInput = z.infer<typeof listKnowledgeSourcesInputSchema>

// ============================================================================
// Result Contracts
// ============================================================================

export interface KnowledgeSourceSummary {
  readonly sourceId: string
  readonly documentName: string
  readonly fileType: string
  readonly indexingStatus: string
  readonly chunkCount: number
  readonly fileSize: number
  readonly createdAt: number
  readonly indexedAt: number | null
}

export interface ListKnowledgeSourcesResult {
  readonly totalSources: number
  readonly returnedSources: number
  readonly isTruncated: boolean
  readonly sources: readonly KnowledgeSourceSummary[]
}

// ============================================================================
// Tool Implementation
// ============================================================================

export class ListKnowledgeSourcesTool implements AgentTool<
  ListKnowledgeSourcesInput,
  ListKnowledgeSourcesResult
> {
  public readonly name = 'list_knowledge_sources' as const
  public readonly description =
    'List documents available in the bot parent Knowledge Base with indexing status and chunk counts.'
  public readonly schema = listKnowledgeSourcesInputSchema
  public readonly requiredPermission = 'list_knowledge_sources' as const

  private readonly sourceRepo: KnowledgeSourceRepository
  private readonly fileAccessService: BotFileAccessService | null

  constructor(sourceRepo: KnowledgeSourceRepository, fileAccessService?: BotFileAccessService) {
    if (!sourceRepo) {
      throw new Error('KnowledgeSourceRepository is required for ListKnowledgeSourcesTool.')
    }
    this.sourceRepo = sourceRepo
    this.fileAccessService =
      fileAccessService ?? createBotFileAccessServiceFromSourceRepo(sourceRepo)
  }

  public async execute(
    _args: ListKnowledgeSourcesInput,
    context: ToolExecutionContext
  ): Promise<ToolExecutionOutput<ListKnowledgeSourcesResult>> {
    // 1. Resolve authorized source filter and query sources scoped strictly to authoritative Bot & Knowledge Base
    const allowedSourceIds = this.fileAccessService
      ? this.fileAccessService.resolveBotFileAccess(context.botId).allowedSourceIds
      : null
    const allSources = this.sourceRepo.listWithChunkCounts(
      context.knowledgeBaseId,
      allowedSourceIds
    )

    // 2. Bound result count
    const isTruncated = allSources.length > MAX_LISTED_KNOWLEDGE_SOURCES
    const candidateSources = allSources.slice(0, MAX_LISTED_KNOWLEDGE_SOURCES)

    const sources: KnowledgeSourceSummary[] = candidateSources.map((source) => ({
      sourceId: source.id,
      documentName: source.original_file_name,
      fileType: source.file_type,
      indexingStatus: source.indexing_status,
      chunkCount: source.chunk_count,
      fileSize: source.file_size,
      createdAt: source.created_at,
      indexedAt: source.indexed_at
    }))

    const result: ListKnowledgeSourcesResult = {
      totalSources: allSources.length,
      returnedSources: sources.length,
      isTruncated,
      sources
    }

    const truncatedNote = isTruncated ? ` (capped at ${MAX_LISTED_KNOWLEDGE_SOURCES})` : ''
    return {
      result,
      resultSummary: `Found ${allSources.length} document(s) in Knowledge Base${truncatedNote}`
    }
  }
}
