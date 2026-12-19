import { z } from 'zod'
import { knowledgeBaseIdSchema } from './knowledge-bases'

/**
 * Canonical indexing status for knowledge documents.
 */
export const KNOWLEDGE_DOCUMENT_STATUSES = [
  'queued',
  'processing',
  'completed',
  'failed',
  'needs_reindex'
] as const

export type KnowledgeDocumentStatus = (typeof KNOWLEDGE_DOCUMENT_STATUSES)[number]

/**
 * Existing Phase 11 canonical document formats.
 */
export const EXISTING_DOCUMENT_FORMATS = [
  'txt',
  'md',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'csv'
] as const

/**
 * Canonical Phase 16 Priority 1 document formats.
 */
export const PRIORITY_1_DOCUMENT_FORMATS = [
  'html',
  'json',
  'jsonl',
  'xml',
  'yaml',
  'toml',
  'ini',
  'tsv',
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'sql',
  'log',
  'eml'
] as const

/**
 * Approved canonical Knowledge Base document formats (23 canonical identifiers).
 */
export const SUPPORTED_DOCUMENT_FORMATS = [
  ...EXISTING_DOCUMENT_FORMATS,
  ...PRIORITY_1_DOCUMENT_FORMATS
] as const
export type SupportedDocumentFormat = (typeof SUPPORTED_DOCUMENT_FORMATS)[number]

/**
 * Extension alias normalization table mapping alternate spellings to canonical formats.
 */
export const DOCUMENT_EXTENSION_ALIASES = {
  text: 'txt',
  markdown: 'md',
  htm: 'html',
  yml: 'yaml'
} as const satisfies Record<string, SupportedDocumentFormat>

export type DocumentExtensionAlias = keyof typeof DOCUMENT_EXTENSION_ALIASES

/**
 * All accepted raw Knowledge Base file extension spellings (27 extensions, lowercase, no leading dot).
 */
export const SUPPORTED_DOCUMENT_EXTENSIONS = [
  'txt',
  'text',
  'md',
  'markdown',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'csv',
  'tsv',
  'html',
  'htm',
  'json',
  'jsonl',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'sql',
  'log',
  'eml'
] as const
export type SupportedDocumentExtension = (typeof SUPPORTED_DOCUMENT_EXTENSIONS)[number]

/**
 * Canonical MIME types for the 23 supported Knowledge Base document formats.
 */
export const DOCUMENT_FORMAT_MIME_TYPES: Record<SupportedDocumentFormat, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  html: 'text/html',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  xml: 'application/xml',
  yaml: 'application/yaml',
  toml: 'application/toml',
  ini: 'text/x-ini',
  js: 'text/javascript',
  jsx: 'text/jsx',
  ts: 'application/typescript',
  tsx: 'text/tsx',
  py: 'text/x-python',
  sql: 'application/sql',
  log: 'text/x-log',
  eml: 'message/rfc822'
} as const

export type SupportedDocumentMimeType = (typeof DOCUMENT_FORMAT_MIME_TYPES)[SupportedDocumentFormat]

const CANONICAL_FORMAT_SET = new Set<string>(SUPPORTED_DOCUMENT_FORMATS)
const SUPPORTED_EXTENSION_SET = new Set<string>(SUPPORTED_DOCUMENT_EXTENSIONS)

/**
 * Type guard checking whether a string is a canonical Knowledge Base document format.
 */
export function isSupportedDocumentFormat(value: string): value is SupportedDocumentFormat {
  return CANONICAL_FORMAT_SET.has(value)
}

/**
 * Type guard checking whether a string (without leading dot) is an accepted extension spelling.
 */
export function isSupportedDocumentExtension(value: string): value is SupportedDocumentExtension {
  return SUPPORTED_EXTENSION_SET.has(value)
}

/**
 * Normalizes any supported raw extension spelling (case-insensitive, optional leading dot)
 * to its canonical Knowledge Base format identifier, or null if unsupported.
 */
export function normalizeDocumentFormat(extensionOrFormat: string): SupportedDocumentFormat | null {
  if (!extensionOrFormat || typeof extensionOrFormat !== 'string') {
    return null
  }
  const cleaned = extensionOrFormat.trim().toLowerCase().replace(/^\.+/, '')
  if (!cleaned) {
    return null
  }
  if (Object.prototype.hasOwnProperty.call(DOCUMENT_EXTENSION_ALIASES, cleaned)) {
    return DOCUMENT_EXTENSION_ALIASES[cleaned as DocumentExtensionAlias]
  }
  if (CANONICAL_FORMAT_SET.has(cleaned)) {
    return cleaned as SupportedDocumentFormat
  }
  return null
}

/**
 * Public, renderer-safe Data Transfer Object representing a document in a Knowledge Base.
 * Excludes internal storage paths and database internals.
 */
export interface KnowledgeSourceDto {
  readonly id: string
  readonly knowledgeBaseId: string
  readonly originalFileName: string
  readonly fileType: SupportedDocumentFormat
  readonly mimeType: string
  readonly fileSizeBytes: number
  readonly fileSize: number
  readonly status: KnowledgeDocumentStatus
  readonly indexingStatus: KnowledgeDocumentStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly indexedAt: number | null
  readonly chunkCount: number
  readonly errorMessage: string | null
}

/**
 * Caller input for selecting and importing a document into a Knowledge Base.
 */
export interface SelectAndImportDocumentRequest {
  readonly knowledgeBaseId: string
  readonly allowDuplicate?: boolean
}

export interface ImportDocumentPathsRequest {
  readonly knowledgeBaseId: string
  readonly filePaths: readonly string[]
  readonly allowDuplicate?: boolean
}

/**
 * Caller input for listing documents in a Knowledge Base.
 */
export interface ListKnowledgeDocumentsRequest {
  readonly knowledgeBaseId: string
}

/**
 * Caller input for retrieving one document's metadata within its parent Knowledge Base.
 */
export interface GetKnowledgeDocumentRequest {
  readonly knowledgeBaseId: string
  readonly sourceId: string
}

/**
 * Result emitted when document import completes successfully.
 */
export interface DocumentImportSuccessResult {
  readonly status: 'completed'
  readonly duplicate: false
  readonly cancelled: false
  readonly source: KnowledgeSourceDto
  readonly totalChunks: number
  readonly totalTokens: number
}

/**
 * Result emitted when document import detects an intra-Knowledge Base duplicate.
 */
export interface DocumentImportDuplicateResult {
  readonly status: 'duplicate'
  readonly duplicate: true
  readonly cancelled: false
  readonly existingSource: {
    readonly id: string
    readonly originalFileName: string
    readonly fileSize: number
    readonly indexingStatus: string
    readonly createdAt: number
  }
}

/**
 * Result emitted when user cancels the native file selection dialog.
 */
export interface DocumentImportCancelledResult {
  readonly status: 'cancelled'
  readonly duplicate: false
  readonly cancelled: true
}

/**
 * Discriminated union of possible document import outcomes.
 */
export type DocumentImportResultDto =
  DocumentImportSuccessResult | DocumentImportDuplicateResult | DocumentImportCancelledResult

/**
 * Structured client-side bridge error thrown by window.api.knowledgeDocuments.
 */
export class KnowledgeDocumentBridgeError extends Error {
  readonly code: string

  constructor(message: string, code = 'DOCUMENT_OPERATION_FAILED') {
    super(message)
    this.name = 'KnowledgeDocumentBridgeError'
    this.code = code
    Object.setPrototypeOf(this, KnowledgeDocumentBridgeError.prototype)
  }
}

/**
 * Preload interface exposed to the React Renderer at window.api.knowledgeDocuments.
 */
export interface KnowledgeDocumentApi {
  selectAndImport(request: SelectAndImportDocumentRequest): Promise<DocumentImportResultDto>
  importPaths?(request: ImportDocumentPathsRequest): Promise<DocumentImportResultDto>
  getPathForFile?(file: File): string
  getPathsForFiles?(files: readonly File[]): readonly string[]
  list(
    knowledgeBaseIdOrRequest: string | ListKnowledgeDocumentsRequest
  ): Promise<readonly KnowledgeSourceDto[]>
  get(request: GetKnowledgeDocumentRequest): Promise<KnowledgeSourceDto | null>
  preview(request: GetDocumentPreviewRequest): Promise<DocumentPreviewDto | null>
  search(request: SearchKnowledgeDocumentsRequest): Promise<readonly DocumentSearchResultDto[]>
  reindex(request: ReindexDocumentRequest): Promise<ReindexDocumentResultDto>
  delete(request: DeleteDocumentRequest): Promise<DeleteDocumentResultDto>
  getDeletionPreview?(
    request: { id: string } | string
  ): Promise<import('./deletion').DeletionPreviewDto>
  getPreservationReport?(
    request: GetPreservationReportRequest
  ): Promise<PreviewPreservationSummaryDto | null>
}

/**
 * Caller input for searching documents within a Knowledge Base using FTS5.
 */
export interface SearchKnowledgeDocumentsRequest {
  readonly knowledgeBaseId: string
  readonly query: string
  readonly limit?: number
}

/**
 * Public, renderer-safe Data Transfer Object representing a ranked search match chunk.
 * Excludes internal storage paths, raw database handles, and provider secrets.
 */
export interface DocumentSearchResultDto {
  readonly sourceId: string
  readonly knowledgeBaseId: string
  readonly filename: string
  readonly chunkId: string
  readonly chunkIndex: number
  readonly content: string
  readonly snippet: string
  readonly score: number
  readonly pageNumber: number | null
  readonly heading: string | null
  readonly headingLevel: number | null
  readonly headingPath: readonly string[] | null
  readonly lineRange: { readonly start: number; readonly end: number } | null
  readonly chunkerVersion: string | null
}

export const DEFAULT_SEARCH_LIMIT = 10
export const MAX_SEARCH_LIMIT = 50
export const MAX_SEARCH_QUERY_LENGTH = 1000

// Zod schemas for input validation
export const sourceIdSchema = z
  .string()
  .uuid({ message: 'Invalid sourceId: must be a valid RFC 4122 UUIDv4.' })

export const selectAndImportDocumentRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    allowDuplicate: z.boolean().optional().default(false)
  })
  .strict()

export const importDocumentPathsRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    filePaths: z.array(z.string().trim().min(1)).min(1),
    allowDuplicate: z.boolean().optional().default(false)
  })
  .strict()

export const listKnowledgeDocumentsRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema
  })
  .strict()

export const getKnowledgeDocumentRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    sourceId: sourceIdSchema
  })
  .strict()

export const searchKnowledgeDocumentsRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    query: z
      .string()
      .trim()
      .min(1, { message: 'Search query cannot be empty.' })
      .max(MAX_SEARCH_QUERY_LENGTH, {
        message: `Search query cannot exceed ${MAX_SEARCH_QUERY_LENGTH} characters.`
      }),
    limit: z
      .number()
      .int()
      .min(1, { message: 'Limit must be at least 1.' })
      .max(MAX_SEARCH_LIMIT, { message: `Limit cannot exceed ${MAX_SEARCH_LIMIT}.` })
      .optional()
      .default(DEFAULT_SEARCH_LIMIT)
  })
  .strict()

/**
 * Caller input for reindexing an existing document.
 */
export interface ReindexDocumentRequest {
  readonly knowledgeBaseId: string
  readonly sourceId: string
}

export const reindexDocumentRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    sourceId: sourceIdSchema
  })
  .strict()

/**
 * Result emitted when document reindexing completes successfully.
 */
export interface ReindexDocumentResultDto {
  readonly status: 'completed'
  readonly source: KnowledgeSourceDto
  readonly totalChunks: number
  readonly totalTokens: number
  readonly chunkerVersion: string
  readonly preservationReport?: unknown
}

/**
 * Caller input for deleting an existing document.
 */
export interface DeleteDocumentRequest {
  readonly knowledgeBaseId: string
  readonly sourceId: string
}

export const deleteDocumentRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    sourceId: sourceIdSchema
  })
  .strict()

/**
 * Result emitted when document deletion completes.
 */
export interface DeleteDocumentResultDto {
  readonly success: boolean
  readonly sourceId: string
  readonly knowledgeBaseId: string
  readonly fileCleaned: boolean
  readonly cleanupPending: boolean
  readonly code?: string
  readonly error?: string
}

/**
 * Bounded document chunk preview item.
 */
export interface DocumentPreviewChunkDto {
  readonly chunkId: string
  readonly chunkIndex: number
  readonly content: string
  readonly tokenCount: number
  readonly pageNumber: number | null
  readonly heading: string | null
  readonly headingLevel: number | null
  readonly headingPath: readonly string[] | null
  readonly lineRange?: { readonly start: number; readonly end: number } | null
  readonly locationLabel?: string | null
}

/**
 * Public, renderer-safe Data Transfer Object representing a discrete extracted block.
 */
export interface PreviewBlockDto {
  readonly id: string
  readonly type: string
  readonly orderIndex: number
  readonly text: string
  readonly location?: {
    readonly lineStart?: number
    readonly lineEnd?: number
    readonly columnStart?: number
    readonly columnEnd?: number
    readonly pageNumber?: number
    readonly paragraphIndex?: number
    readonly headingContext?: string
    readonly sheetName?: string
    readonly sheetIndex?: number
    readonly rowNumber?: number
    readonly columnNumber?: number
    readonly cellCoordinate?: string
    readonly slideNumber?: number
    readonly shapeIndex?: number
    readonly slideTitle?: string
    readonly headingPath?: readonly string[]
    readonly documentTitle?: string
    readonly jsonPath?: string
    readonly recordIndex?: number
    readonly recordStart?: number
    readonly recordEnd?: number
    readonly xpath?: string
    readonly xmlTag?: string
    readonly xmlNamespace?: string
    readonly configPath?: string
    readonly sectionName?: string
    readonly keyPath?: string
    readonly tablePath?: string
    readonly language?: string
    readonly symbolName?: string
    readonly symbolKind?: string
    readonly scopePath?: string
    readonly qualifiedName?: string
    readonly declarationLineStart?: number
    readonly declarationLineEnd?: number
    readonly timestamp?: string
    readonly logLevel?: string
    readonly logger?: string
    readonly traceId?: string
    readonly correlationId?: string
    readonly eventIndex?: number
    readonly mimePartId?: string
    readonly mimeContentType?: string
    readonly emailHeaderField?: string
    readonly emailSubject?: string
    readonly emailFrom?: string
    readonly emailDate?: string
    readonly htmlTag?: string
    readonly htmlElementId?: string
    readonly semanticRole?: string
  }
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly level?: number
  readonly language?: string
  readonly headers?: readonly string[]
  readonly rows?: ReadonlyArray<readonly string[]>
  readonly items?: readonly string[]
  readonly ordered?: boolean
  readonly sheetName?: string
  readonly sheetIndex?: number
  readonly slideNumber?: number
  readonly slideTitle?: string
}

/**
 * Public, renderer-safe Data Transfer Object representing preservation summary.
 */
export interface PreviewPreservationSummaryDto {
  readonly status: 'complete' | 'partial' | 'unknown' | 'failed'
  readonly extractionStatus: 'complete' | 'partial' | 'unknown' | 'failed'
  readonly textualFidelity?: 'complete' | 'partial' | 'unknown' | 'failed'
  readonly structuralFidelity?: 'complete' | 'partial' | 'unknown' | 'failed'
  readonly chunkCoverageStatus: 'complete' | 'partial' | 'unknown' | 'failed'
  readonly totalElements: number
  readonly elementCountsByType: Readonly<Record<string, number>>
  readonly dispositionCounts: Readonly<Record<string, number>>
  readonly coveredBlocks: number
  readonly totalBlocks: number
  readonly coverageRatio: number
  readonly warnings: readonly string[]
  readonly errors: readonly string[]
  readonly measurementLimitations: readonly string[]
  readonly versions: {
    readonly extractorVersion?: string
    readonly chunkerVersion: string
    readonly validatorVersion: string
  }
  readonly timestamp: number
}

/**
 * Public, renderer-safe Data Transfer Object representing a bounded document preview.
 * Excludes internal storage paths, raw database handles, and provider secrets.
 */
export interface DocumentPreviewDto {
  readonly sourceId: string
  readonly knowledgeBaseId: string
  readonly originalFileName: string
  readonly fileType: SupportedDocumentFormat
  readonly fileSize: number
  readonly status: KnowledgeDocumentStatus
  readonly totalChunks: number
  readonly chunks: readonly DocumentPreviewChunkDto[]
  readonly totalBlocks?: number
  readonly blocks?: readonly PreviewBlockDto[]
  readonly preservationReport?: PreviewPreservationSummaryDto | null
  readonly warnings?: ReadonlyArray<{ readonly code: string; readonly message: string }>
  readonly isBounded?: boolean
  readonly offset?: number
  readonly limit?: number
}

/**
 * Caller input for retrieving a bounded preview of a document.
 */
export interface GetDocumentPreviewRequest {
  readonly knowledgeBaseId: string
  readonly sourceId: string
  readonly maxChunks?: number
  readonly offset?: number
  readonly limit?: number
}

export const getDocumentPreviewRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    sourceId: sourceIdSchema,
    maxChunks: z.number().int().min(1).max(50).optional().default(10),
    offset: z.number().int().min(0).optional().default(0),
    limit: z.number().int().min(1).max(500).optional().default(200)
  })
  .strict()

/**
 * Caller input for retrieving a preservation report for a document.
 */
export interface GetPreservationReportRequest {
  readonly knowledgeBaseId: string
  readonly sourceId: string
}

export const getPreservationReportRequestSchema = z
  .object({
    knowledgeBaseId: knowledgeBaseIdSchema,
    sourceId: sourceIdSchema
  })
  .strict()
