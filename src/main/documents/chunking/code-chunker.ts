import { DocumentErrors } from '../document-errors'
import { type DocumentSettingsProvider, StaticDocumentSettingsProvider } from '../document-settings'
import type { UniversalCodeBlock, UniversalDocument, UniversalDocumentBlock } from '../model/types'
import { matchUniversalBlock } from '../model/processor'
import type {
  ChunkingResult,
  DocumentChunk,
  NonSearchableBlockDisposition,
  StructuredSourceSpan,
  UniversalChunkingOptions
} from './types'
import {
  buildPrimarySourceSpan,
  chunkCodeBlockLines,
  chunkTextSlice,
  estimateTokenCount,
  partitionBlockTextOffsets,
  resolveEffectiveTokenBudget
} from './chunking-utils'
import { chunkPipeTableBlock } from './structured-table-chunker'
import {
  buildBoundedContextHeader,
  chunkOversizedListBlock,
  extractCodeBody,
  resolveValidatedChunkingParams
} from './structured-block-helpers'

const CODE_AND_SQL_FORMATS = ['js', 'jsx', 'ts', 'tsx', 'py', 'sql'] as const
const PREAMBLE_SYMBOL_KINDS = new Set(['import', 'comment', 'docstring', 'module', 'pragma'])

interface CodeProvenance {
  readonly language: string
  readonly symbolName?: string
  readonly symbolKind?: string
  readonly scopePath?: string
  readonly qualifiedName?: string
  readonly declarationLineStart?: number
  readonly declarationLineEnd?: number
  readonly lineStart?: number
  readonly lineEnd?: number
  readonly isPreamble: boolean
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readOptionalInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

function extractCodeProvenance(block: UniversalDocumentBlock, defaultLang: string): CodeProvenance {
  const meta = block.metadata as Record<string, unknown> | undefined
  const loc = block.location
  const rawLang =
    block.type === 'code'
      ? (block as UniversalCodeBlock).language
      : readOptionalString(meta?.language)
  const language = rawLang && rawLang.trim().length > 0 ? rawLang.trim() : defaultLang

  const symbolName = loc?.symbolName ?? readOptionalString(meta?.symbolName)
  const symbolKind = loc?.symbolKind ?? readOptionalString(meta?.symbolKind)
  const scopePath = loc?.scopePath ?? readOptionalString(meta?.scopePath)

  let qualifiedName = readOptionalString(meta?.qualifiedName)
  if (!qualifiedName) {
    if (scopePath && symbolName) {
      qualifiedName = scopePath.endsWith(symbolName) ? scopePath : `${scopePath}.${symbolName}`
    } else {
      qualifiedName = symbolName ?? scopePath
    }
  }

  const declarationLineStart =
    loc?.declarationLineStart ??
    readOptionalInt(meta?.declarationLineStart) ??
    loc?.lineStart ??
    readOptionalInt(meta?.lineStart)
  const declarationLineEnd =
    loc?.declarationLineEnd ??
    readOptionalInt(meta?.declarationLineEnd) ??
    loc?.lineEnd ??
    readOptionalInt(meta?.lineEnd)
  const isPreamble =
    meta?.isImport === true ||
    meta?.isComment === true ||
    meta?.isDocstring === true ||
    (symbolKind !== undefined && PREAMBLE_SYMBOL_KINDS.has(symbolKind.toLowerCase())) ||
    block.type === 'heading' ||
    block.type === 'paragraph'

  return {
    language,
    symbolName,
    symbolKind,
    scopePath,
    qualifiedName,
    declarationLineStart,
    declarationLineEnd,
    lineStart: loc?.lineStart ?? declarationLineStart,
    lineEnd: loc?.lineEnd ?? declarationLineEnd,
    isPreamble
  }
}

/**
 * CodeChunker implements declaration- and statement-aware chunking for pre-extracted
 * source code (`js`, `jsx`, `ts`, `tsx`, `py`) and SQL (`sql`) UniversalDocuments.
 *
 * Strictly static & non-executing:
 * - Never executes, evaluates, imports, or spawns user code.
 * - Never executes SQL against Orbit's SQLite database.
 * - Preserves symbol names, scope paths, declaration line ranges, attached imports/comments,
 *   and safely slices oversized or single-line minified declarations.
 */
export class CodeChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    const { chunkerVersion, chunkTargetTokens, chunkOverlapTokens } =
      resolveValidatedChunkingParams(
        doc,
        CODE_AND_SQL_FORMATS,
        this.settingsProvider,
        options,
        'CodeChunker'
      )

    const activeFormat = doc.format
    const headerTag = activeFormat === 'sql' ? 'SQL' : 'Code'
    const maxContextTokens = Math.max(24, Math.floor(chunkTargetTokens * 0.45))

    const chunks: DocumentChunk[] = []
    const nonSearchableBlocks: NonSearchableBlockDisposition[] = []
    let currentIndex = 0

    interface PendingCodeEntry {
      readonly block: UniversalDocumentBlock
      readonly bodyText: string
      readonly prov: CodeProvenance
    }

    let pendingEntries: PendingCodeEntry[] = []
    let pendingBodyTokens = 0

    const buildHeader = (prov: CodeProvenance, lineStart?: number, lineEnd?: number): string => {
      const lineRange =
        lineStart !== undefined
          ? lineEnd !== undefined && lineEnd !== lineStart
            ? `L${lineStart}-${lineEnd}`
            : `L${lineStart}`
          : undefined
      const symbolLabel = prov.symbolName
        ? prov.symbolKind
          ? `${prov.symbolName} (${prov.symbolKind})`
          : prov.symbolName
        : prov.symbolKind
      return buildBoundedContextHeader(
        [
          prov.language,
          prov.scopePath ? `Scope: ${prov.scopePath}` : undefined,
          symbolLabel,
          lineRange
        ],
        maxContextTokens,
        headerTag
      )
    }

    const selectRepresentativeProv = (entries: readonly PendingCodeEntry[]): CodeProvenance => {
      // Prefer the primary declaration provenance over leading imports/comments when paired together
      for (let i = entries.length - 1; i >= 0; i--) {
        if (
          !entries[i].prov.isPreamble &&
          (entries[i].prov.symbolName || entries[i].prov.symbolKind)
        ) {
          return entries[i].prov
        }
      }
      return entries[0].prov
    }

    const flushPending = (): void => {
      if (pendingEntries.length === 0) return

      const rep = selectRepresentativeProv(pendingEntries)
      const lineStarts = pendingEntries
        .map((e) => e.prov.lineStart)
        .filter((n): n is number => n !== undefined)
      const lineEnds = pendingEntries
        .map((e) => e.prov.lineEnd)
        .filter((n): n is number => n !== undefined)
      const combinedLineStart =
        lineStarts.length > 0 ? Math.min(...lineStarts) : rep.declarationLineStart
      const combinedLineEnd = lineEnds.length > 0 ? Math.max(...lineEnds) : rep.declarationLineEnd

      const prefix = buildHeader(rep, combinedLineStart, combinedLineEnd)
      const bodyText = pendingEntries.map((e) => e.bodyText).join('\n\n')
      const content = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const sourceSpans: StructuredSourceSpan[] = pendingEntries.map((e) =>
          buildPrimarySourceSpan(e.block.id, e.block.text.length, 0, e.block.text.length, {
            symbolName: e.prov.symbolName,
            symbolKind: e.prov.symbolKind,
            scopePath: e.prov.scopePath,
            lineStart: e.prov.lineStart,
            lineEnd: e.prov.lineEnd
          })
        )

        const hasCodeBlock = pendingEntries.some((e) => e.block.type === 'code')

        chunks.push({
          chunkIndex: currentIndex++,
          content,
          tokenCount: estimateTokenCount(content),
          pageNumber: null,
          metadata: {
            format: activeFormat,
            sourceBlockIds: pendingEntries.map((e) => e.block.id),
            primaryOrderIndexes: pendingEntries.map((e) => e.block.orderIndex),
            sourceSpans,
            contentRole: hasCodeBlock ? 'code' : 'body',
            language: rep.language,
            symbolName: rep.symbolName,
            symbolKind: rep.symbolKind,
            scopePath: rep.scopePath,
            qualifiedName: rep.qualifiedName,
            declarationLineStart: rep.declarationLineStart,
            declarationLineEnd: rep.declarationLineEnd,
            lineStart: combinedLineStart,
            lineEnd: combinedLineEnd,
            contextPrefix: prefix || undefined,
            isContextual: prefix ? true : undefined,
            chunkingStrategy: 'format-aware-universal-v1',
            sourceLocation: pendingEntries[0].block.location
          },
          chunkerVersion
        })
      }

      pendingEntries = []
      pendingBodyTokens = 0
    }

    const emitOversizedEntry = (
      block: UniversalDocumentBlock,
      bodyText: string,
      prov: CodeProvenance,
      contentRole: 'code' | 'body'
    ): void => {
      flushPending()
      const prefix = buildHeader(prov, prov.lineStart, prov.lineEnd)
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(chunkTargetTokens, prefix, 24)
      const overlap = Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
      const slices = chunkCodeBlockLines(bodyText, effectiveTargetTokens, overlap)

      const intervals =
        bodyText === block.text && slices.length > 0
          ? slices.map((s) => ({ startOffset: s.startIndex, endOffset: s.endIndex }))
          : partitionBlockTextOffsets(
              block.text.length,
              slices.map((s) => Math.max(1, s.content.length))
            )

      for (let i = 0; i < slices.length; i++) {
        const slice = slices[i]
        const iv = intervals[i]
        const content = prefix ? `${prefix}${slice.content}` : slice.content

        chunks.push({
          chunkIndex: currentIndex++,
          content,
          tokenCount: estimateTokenCount(content),
          pageNumber: null,
          metadata: {
            format: activeFormat,
            sourceBlockIds: [block.id],
            primaryOrderIndexes: [block.orderIndex],
            sourceSpans: [
              buildPrimarySourceSpan(block.id, block.text.length, iv.startOffset, iv.endOffset, {
                symbolName: prov.symbolName,
                symbolKind: prov.symbolKind,
                scopePath: prov.scopePath,
                lineStart: prov.lineStart,
                lineEnd: prov.lineEnd
              })
            ],
            contentRole,
            language: prov.language,
            symbolName: prov.symbolName,
            symbolKind: prov.symbolKind,
            scopePath: prov.scopePath,
            qualifiedName: prov.qualifiedName,
            declarationLineStart: prov.declarationLineStart,
            declarationLineEnd: prov.declarationLineEnd,
            lineStart: prov.lineStart,
            lineEnd: prov.lineEnd,
            isOversized: slices.length > 1 || undefined,
            contextPrefix: prefix || undefined,
            isContextual: prefix ? true : undefined,
            chunkingStrategy: 'format-aware-universal-v1',
            sourceLocation: block.location
          },
          chunkerVersion
        })
      }
    }

    const pushCodeOrProseBlock = (
      block: UniversalDocumentBlock,
      bodyText: string,
      contentRole: 'code' | 'body'
    ): void => {
      const prov = extractCodeProvenance(block, activeFormat)
      const header = buildHeader(prov, prov.lineStart, prov.lineEnd)
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(chunkTargetTokens, header, 24)
      const tokens = estimateTokenCount(bodyText)

      if (tokens > effectiveTargetTokens) {
        emitOversizedEntry(block, bodyText, prov, contentRole)
        return
      }

      if (pendingEntries.length > 0) {
        const hasOnlyPreamblePending = pendingEntries.every((e) => e.prov.isPreamble)
        const nextCombinedProv = !prov.isPreamble ? prov : selectRepresentativeProv(pendingEntries)
        const candidateHeader = buildHeader(
          nextCombinedProv,
          pendingEntries[0].prov.lineStart,
          prov.lineEnd
        )
        const { effectiveTargetTokens: combinedBudget } = resolveEffectiveTokenBudget(
          chunkTargetTokens,
          candidateHeader,
          24
        )

        const scopeChanged =
          pendingEntries[pendingEntries.length - 1].prov.scopePath !== undefined &&
          prov.scopePath !== undefined &&
          pendingEntries[pendingEntries.length - 1].prov.scopePath !== prov.scopePath

        // Keep preamble attached when the following declaration fits with it; flush across
        // distinct declarations or incompatible scopes unless fitting comfortably as one group.
        const shouldKeepTogether =
          (hasOnlyPreamblePending ||
            (!scopeChanged && prov.symbolKind === pendingEntries[0].prov.symbolKind)) &&
          pendingBodyTokens + tokens + 1 <= combinedBudget

        if (
          pendingBodyTokens + tokens + 1 > combinedBudget ||
          (!hasOnlyPreamblePending && scopeChanged) ||
          (!hasOnlyPreamblePending && !prov.isPreamble && !shouldKeepTogether)
        ) {
          flushPending()
        }
      }

      pendingEntries.push({
        block,
        bodyText,
        prov
      })
      pendingBodyTokens += tokens + (pendingEntries.length > 1 ? 1 : 0)
    }

    for (const block of doc.blocks) {
      matchUniversalBlock(block, {
        code: (b) => {
          const body = extractCodeBody(b)
          if (body.trim().length === 0 && b.text.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'code',
              reason: `empty ${activeFormat} code block`,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          pushCodeOrProseBlock(b, body.length > 0 ? body : b.text, 'code')
        },
        paragraph: (b) => {
          if (b.text.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'paragraph',
              reason: `empty comment/prose block in ${activeFormat}`,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          pushCodeOrProseBlock(b, b.text, 'body')
        },
        heading: (b) => {
          if (b.text.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'heading',
              reason: `empty section heading in ${activeFormat}`,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          flushPending()
          pushCodeOrProseBlock(b, b.text, 'body')
        },
        list: (b) => {
          flushPending()
          const prov = extractCodeProvenance(b, activeFormat)
          const prefix = buildHeader(prov, prov.lineStart, prov.lineEnd)
          const listRes = chunkOversizedListBlock({
            list: b,
            format: activeFormat,
            chunkTargetTokens,
            chunkOverlapTokens,
            startChunkIndex: currentIndex,
            chunkerVersion,
            supportTaskCheckboxes: false,
            contextPrefix: prefix
          })
          if (listRes.emptyReason) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'list',
              reason: listRes.emptyReason,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          chunks.push(...listRes.chunks)
          currentIndex = listRes.nextChunkIndex
        },
        table: (b) => {
          flushPending()
          const prov = extractCodeProvenance(b, activeFormat)
          const prefix = buildHeader(prov, prov.lineStart, prov.lineEnd)
          const tableRes = chunkPipeTableBlock({
            table: b,
            format: activeFormat,
            chunkTargetTokens,
            chunkOverlapTokens,
            startChunkIndex: currentIndex,
            chunkerVersion,
            contextPrefix: prefix
          })
          if (tableRes.emptyReason) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'table',
              reason: tableRes.emptyReason,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          chunks.push(...tableRes.chunks)
          currentIndex = tableRes.nextChunkIndex
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: `unexpected page boundary in ${activeFormat}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: `unexpected sheet boundary in ${activeFormat}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: `unexpected slide boundary in ${activeFormat}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        image_reference: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'image_reference',
            reason: `non-textual diagram reference in ${activeFormat}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        unknown: (b) => {
          if (b.text && b.text.trim().length > 0) {
            const prov = extractCodeProvenance(b, activeFormat)
            const prefix = buildHeader(prov, prov.lineStart, prov.lineEnd)
            const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
              chunkTargetTokens,
              prefix,
              24
            )
            const slices = chunkTextSlice(
              b.text,
              effectiveTargetTokens,
              Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
            )
            for (const slice of slices) {
              const content = prefix ? `${prefix}${slice.content}` : slice.content
              chunks.push({
                chunkIndex: currentIndex++,
                content,
                tokenCount: estimateTokenCount(content),
                pageNumber: null,
                metadata: {
                  format: activeFormat,
                  sourceBlockIds: [b.id],
                  primaryOrderIndexes: [b.orderIndex],
                  sourceSpans: [
                    buildPrimarySourceSpan(b.id, b.text.length, slice.startIndex, slice.endIndex)
                  ],
                  contentRole: 'body',
                  language: prov.language,
                  ...(slices.length > 1 ? { isOversized: true } : {}),
                  contextPrefix: prefix || undefined,
                  chunkingStrategy: 'format-aware-universal-v1',
                  sourceLocation: b.location
                },
                chunkerVersion
              })
            }
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'unknown',
              reason: `empty unsupported construct in ${activeFormat}`,
              orderIndex: b.orderIndex,
              location: b.location
            })
          }
        }
      })
    }

    flushPending()

    if (chunks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        `The ${activeFormat.toUpperCase()} document contains no extractable code or SQL blocks to chunk.`
      )
    }

    const totalTokens = chunks.reduce((acc, c) => acc + c.tokenCount, 0)

    return {
      chunks,
      totalChunks: chunks.length,
      totalTokens,
      chunkerVersion,
      nonSearchableBlocks
    }
  }
}
