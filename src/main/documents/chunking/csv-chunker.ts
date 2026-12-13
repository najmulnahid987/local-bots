import { DocumentErrors } from '../document-errors'
import {
  type DocumentSettingsProvider,
  DOCUMENT_SETTING_BOUNDS,
  StaticDocumentSettingsProvider
} from '../document-settings'
import type { UniversalDocument, UniversalTableBlock } from '../model/types'
import { matchUniversalBlock } from '../model/processor'
import type {
  ChunkingResult,
  DocumentChunk,
  NonSearchableBlockDisposition,
  StructuredSourceSpan,
  UniversalChunkingOptions
} from './types'
import {
  estimateTokenCount,
  chunkTextSlice,
  buildPrimarySourceSpan,
  buildRepeatedOverlapSourceSpan,
  partitionBlockTextOffsets
} from './chunking-utils'

/**
 * CsvChunker implements format-aware, record-preserving chunking for CSV (.csv) documents
 * consuming the canonical UniversalDocument directly.
 *
 * Guarantees:
 * 1. Zero information loss: Preserves every record, field, empty value, and trailing comma.
 * 2. Header fidelity: First record is treated as DATA unless headerState is explicitly 'explicit_header'.
 * 3. Never invents headers: When headerState is unknown, first row is never omitted or repeated.
 * 4. Coordinate slicing: Wide records exceeding chunkTargetTokens are split into parts without dropping fields.
 * 5. Deterministic boundaries: Splits between complete records wherever possible.
 */
export class CsvChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    if (!doc || !Array.isArray(doc.blocks)) {
      throw DocumentErrors.chunkingInvalidInput('Expected valid UniversalDocument with blocks.')
    }

    if (doc.format !== 'csv' && doc.format !== 'tsv') {
      throw DocumentErrors.chunkingInvalidInput(
        `CsvChunker expected 'csv' or 'tsv' format, got '${doc.format}'`
      )
    }

    const activeFormat = doc.format
    const tabularLabel = activeFormat.toUpperCase()

    const settings = this.settingsProvider.getSettings()
    const chunkerVersion = settings.chunkerVersion
    const chunkTargetTokens = options?.chunkTargetTokens ?? settings.chunkTargetTokens
    const chunkOverlapTokens = options?.chunkOverlapTokens ?? settings.chunkOverlapTokens

    if (
      chunkTargetTokens < DOCUMENT_SETTING_BOUNDS.CHUNK_TARGET_TOKENS.min ||
      chunkTargetTokens > DOCUMENT_SETTING_BOUNDS.CHUNK_TARGET_TOKENS.max
    ) {
      throw DocumentErrors.configurationError(
        `chunkTargetTokens (${chunkTargetTokens}) must be between ${DOCUMENT_SETTING_BOUNDS.CHUNK_TARGET_TOKENS.min} and ${DOCUMENT_SETTING_BOUNDS.CHUNK_TARGET_TOKENS.max}.`
      )
    }

    if (
      chunkOverlapTokens < DOCUMENT_SETTING_BOUNDS.CHUNK_OVERLAP_TOKENS.min ||
      chunkOverlapTokens > DOCUMENT_SETTING_BOUNDS.CHUNK_OVERLAP_TOKENS.max
    ) {
      throw DocumentErrors.configurationError(
        `chunkOverlapTokens (${chunkOverlapTokens}) must be between ${DOCUMENT_SETTING_BOUNDS.CHUNK_OVERLAP_TOKENS.min} and ${DOCUMENT_SETTING_BOUNDS.CHUNK_OVERLAP_TOKENS.max}.`
      )
    }

    if (chunkOverlapTokens >= chunkTargetTokens) {
      throw DocumentErrors.configurationError(
        `chunkOverlapTokens (${chunkOverlapTokens}) must be strictly less than chunkTargetTokens (${chunkTargetTokens}).`
      )
    }

    const chunks: DocumentChunk[] = []
    const nonSearchableBlocks: NonSearchableBlockDisposition[] = []
    let currentIndex = 0

    // Find table blocks
    for (const block of doc.blocks) {
      matchUniversalBlock(block, {
        table: (t: UniversalTableBlock) => {
          const headerState =
            (t.metadata?.headerState as string) ??
            (t.metadata?.hasExplicitHeader === true ||
            t.metadata?.hasHeader === true ||
            t.headers.length > 0
              ? 'explicit_header'
              : 'no_header')
          const hasExplicitHeader =
            (headerState === 'explicit_header' ||
              headerState === 'known' ||
              t.metadata?.hasExplicitHeader === true ||
              t.metadata?.hasHeader === true) &&
            t.headers.length > 0
          const rows = t.rows

          if (rows.length === 0 && (!hasExplicitHeader || t.headers.length === 0)) {
            nonSearchableBlocks.push({
              blockId: t.id,
              blockType: 'table',
              reason: `empty ${tabularLabel} without records or headers`,
              orderIndex: t.orderIndex,
              location: t.location
            })
            return
          }

          const delimiter =
            typeof t.metadata?.delimiter === 'string'
              ? t.metadata.delimiter
              : activeFormat === 'tsv'
                ? '\t'
                : ','

          // Format header line if explicit
          let headerLine = ''
          if (hasExplicitHeader) {
            headerLine = `Headers | ${t.headers.map((h, i) => `Col ${i + 1}: ${h}`).join(' | ')}`
          }

          const headerTokens = headerLine ? estimateTokenCount(headerLine) : 0
          const includeHeaderOnChunks =
            hasExplicitHeader && headerTokens <= Math.floor(chunkTargetTokens * 0.5)
          const effectiveHeaderLine = includeHeaderOnChunks ? headerLine : ''
          const effectiveHeaderTokens = includeHeaderOnChunks ? headerTokens : 0

          interface PendingCsvBatch {
            readonly kind: 'batch'
            readonly chunkContent: string
            readonly hasOverlap: boolean
            readonly rowStart: number
            readonly rowEnd: number
            readonly rowsMeta: readonly { readonly rowNumber: number; readonly weight: number }[]
          }

          interface PendingCsvWidePart {
            readonly kind: 'wide_part'
            readonly chunkContent: string
            readonly rowNumber: number
            readonly weight: number
          }

          type PendingCsvChunk = PendingCsvBatch | PendingCsvWidePart
          const pendingChunks: PendingCsvChunk[] = []

          let currentBatch: string[] = []
          let currentBatchRowsMeta: Array<{ rowNumber: number; weight: number }> = []
          let batchStartRecord = hasExplicitHeader ? 2 : 1
          let batchTokens = effectiveHeaderTokens

          const flushBatch = (endRecordInclusive: number): void => {
            if (currentBatch.length === 0) return
            const chunkLines = effectiveHeaderLine
              ? [effectiveHeaderLine, ...currentBatch]
              : currentBatch
            const chunkContent = chunkLines.join('\n')
            const firstRecordNumber = hasExplicitHeader ? 2 : 1
            const hasOverlap = Boolean(effectiveHeaderLine && batchStartRecord > firstRecordNumber)
            pendingChunks.push({
              kind: 'batch',
              chunkContent,
              hasOverlap,
              rowStart: batchStartRecord,
              rowEnd: endRecordInclusive,
              rowsMeta: [...currentBatchRowsMeta]
            })
            currentBatch = []
            currentBatchRowsMeta = []
            batchTokens = effectiveHeaderTokens
          }

          for (let rIdx = 0; rIdx < rows.length; rIdx++) {
            const row = rows[rIdx]
            const recordNum = hasExplicitHeader ? rIdx + 2 : rIdx + 1
            const fieldParts = row.map((val, cIdx) => {
              const label =
                hasExplicitHeader && t.headers && t.headers[cIdx]
                  ? t.headers[cIdx]
                  : `Col ${cIdx + 1}`
              return `${label}: ${val}`
            })
            const recordLine = `Record ${recordNum} | ${fieldParts.join(' | ')}`
            const recordTokens = estimateTokenCount(recordLine)

            // Oversized single record exceeding available budget
            if (effectiveHeaderTokens + recordTokens > chunkTargetTokens) {
              flushBatch(recordNum - 1)

              const partOverhead = estimateTokenCount(`Record ${recordNum} (Part 1) | `)
              const fieldBudget = Math.max(16, chunkTargetTokens - partOverhead)
              let currentPartFields: string[] = []
              let partTokens = 0
              let partNum = 1

              const flushWidePart = (): void => {
                if (currentPartFields.length === 0) return
                const partText = `Record ${recordNum} (Part ${partNum}) | ${currentPartFields.join(' | ')}`
                pendingChunks.push({
                  kind: 'wide_part',
                  chunkContent: partText,
                  rowNumber: recordNum,
                  weight: Math.max(1, currentPartFields.join(' ').length)
                })
                partNum++
                currentPartFields = []
                partTokens = 0
              }

              for (const f of fieldParts) {
                const fTokens = estimateTokenCount(f) + 1
                if (fTokens > fieldBudget) {
                  flushWidePart()
                  const fieldSlices = chunkTextSlice(
                    f,
                    fieldBudget,
                    Math.min(chunkOverlapTokens, Math.floor(fieldBudget / 3))
                  )
                  for (const slice of fieldSlices) {
                    const partText = `Record ${recordNum} (Part ${partNum}) | ${slice.content}`
                    pendingChunks.push({
                      kind: 'wide_part',
                      chunkContent: partText,
                      rowNumber: recordNum,
                      weight: Math.max(1, slice.content.length)
                    })
                    partNum++
                  }
                  continue
                }

                if (currentPartFields.length > 0 && partTokens + fTokens > fieldBudget) {
                  flushWidePart()
                }
                currentPartFields.push(f)
                partTokens += fTokens
              }

              flushWidePart()
              batchStartRecord = recordNum + 1
              continue
            }

            if (currentBatch.length > 0 && batchTokens + recordTokens + 1 > chunkTargetTokens) {
              flushBatch(recordNum - 1)
              currentBatch = [recordLine]
              currentBatchRowsMeta = [
                { rowNumber: recordNum, weight: Math.max(1, recordLine.length) }
              ]
              batchStartRecord = recordNum
              batchTokens = effectiveHeaderTokens + recordTokens
            } else {
              if (currentBatch.length === 0) {
                batchStartRecord = recordNum
              }
              currentBatch.push(recordLine)
              currentBatchRowsMeta.push({
                rowNumber: recordNum,
                weight: Math.max(1, recordLine.length)
              })
              batchTokens += recordTokens + (currentBatch.length > 1 ? 1 : 0)
            }
          }

          flushBatch(hasExplicitHeader ? rows.length + 1 : rows.length)

          if (pendingChunks.length === 0 && effectiveHeaderLine) {
            pendingChunks.push({
              kind: 'batch',
              chunkContent: effectiveHeaderLine,
              hasOverlap: false,
              rowStart: 1,
              rowEnd: 1,
              rowsMeta: [{ rowNumber: 1, weight: Math.max(1, effectiveHeaderLine.length) }]
            })
          }

          // Partition t.text monotonically across every row / wide-part item
          const allItemWeights: number[] = []
          for (const pc of pendingChunks) {
            if (pc.kind === 'batch') {
              for (const rm of pc.rowsMeta) {
                allItemWeights.push(rm.weight)
              }
            } else {
              allItemWeights.push(pc.weight)
            }
          }

          const intervals = partitionBlockTextOffsets(t.text.length, allItemWeights)
          let intervalCursor = 0

          for (const pc of pendingChunks) {
            if (pc.kind === 'batch') {
              const sourceSpans: StructuredSourceSpan[] = pc.rowsMeta.map((rm) => {
                const iv = intervals[intervalCursor++]
                return buildPrimarySourceSpan(t.id, t.text.length, iv.startOffset, iv.endOffset, {
                  rowIndex: rm.rowNumber
                })
              })

              if (pc.hasOverlap && effectiveHeaderLine) {
                sourceSpans.unshift(
                  buildRepeatedOverlapSourceSpan(t.id, t.text.length, effectiveHeaderLine.length, {
                    rowIndex: 0
                  })
                )
              }

              chunks.push({
                chunkIndex: currentIndex++,
                content: pc.chunkContent,
                tokenCount: estimateTokenCount(pc.chunkContent),
                pageNumber: null,
                metadata: {
                  format: activeFormat,
                  sourceBlockIds: [t.id],
                  primaryOrderIndexes: [t.orderIndex],
                  sourceSpans,
                  hasOverlap: pc.hasOverlap || undefined,
                  overlapTokens: pc.hasOverlap ? effectiveHeaderTokens : undefined,
                  contentRole: 'table',
                  hasTable: true,
                  headerState,
                  delimiter,
                  rowStart: pc.rowStart,
                  rowEnd: pc.rowEnd,
                  isContextual: pc.hasOverlap ? true : undefined,
                  chunkingStrategy: 'format-aware-universal-v1',
                  sourceLocation: t.location
                },
                chunkerVersion
              })
            } else {
              const iv = intervals[intervalCursor++]
              chunks.push({
                chunkIndex: currentIndex++,
                content: pc.chunkContent,
                tokenCount: estimateTokenCount(pc.chunkContent),
                pageNumber: null,
                metadata: {
                  format: activeFormat,
                  sourceBlockIds: [t.id],
                  primaryOrderIndexes: [t.orderIndex],
                  sourceSpans: [
                    buildPrimarySourceSpan(t.id, t.text.length, iv.startOffset, iv.endOffset, {
                      rowIndex: pc.rowNumber
                    })
                  ],
                  contentRole: 'table',
                  hasTable: true,
                  headerState,
                  delimiter,
                  rowStart: pc.rowNumber,
                  rowEnd: pc.rowNumber,
                  isOversized: true,
                  isWideRowPart: true,
                  chunkingStrategy: 'format-aware-universal-v1',
                  sourceLocation: t.location
                },
                chunkerVersion
              })
            }
          }
        },
        paragraph: (p) => {
          if (p.text.trim().length > 0) {
            const slices =
              estimateTokenCount(p.text) > chunkTargetTokens
                ? chunkTextSlice(p.text, chunkTargetTokens, chunkOverlapTokens)
                : [{ content: p.text, startIndex: 0, endIndex: p.text.length }]
            for (const slice of slices) {
              chunks.push({
                chunkIndex: currentIndex++,
                content: slice.content,
                tokenCount: estimateTokenCount(slice.content),
                pageNumber: null,
                metadata: {
                  format: activeFormat,
                  sourceBlockIds: [p.id],
                  primaryOrderIndexes: [p.orderIndex],
                  sourceSpans: [
                    buildPrimarySourceSpan(p.id, p.text.length, slice.startIndex, slice.endIndex)
                  ],
                  contentRole: 'body',
                  ...(slices.length > 1 ? { isOversized: true } : {}),
                  chunkingStrategy: 'format-aware-universal-v1',
                  sourceLocation: p.location
                },
                chunkerVersion
              })
            }
          } else {
            nonSearchableBlocks.push({
              blockId: p.id,
              blockType: 'paragraph',
              reason: `empty paragraph in ${tabularLabel}`,
              orderIndex: p.orderIndex,
              location: p.location
            })
          }
        },
        heading: (h) => {
          nonSearchableBlocks.push({
            blockId: h.id,
            blockType: 'heading',
            reason: `heading metadata in ${tabularLabel}`,
            orderIndex: h.orderIndex,
            location: h.location
          })
        },
        list: (l) => {
          nonSearchableBlocks.push({
            blockId: l.id,
            blockType: 'list',
            reason: `unexpected list in ${tabularLabel}`,
            orderIndex: l.orderIndex,
            location: l.location
          })
        },
        code: (c) => {
          nonSearchableBlocks.push({
            blockId: c.id,
            blockType: 'code',
            reason: `unexpected code in ${tabularLabel}`,
            orderIndex: c.orderIndex,
            location: c.location
          })
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: `unexpected page boundary in ${tabularLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: `unexpected sheet boundary in ${tabularLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: `unexpected slide boundary in ${tabularLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        image_reference: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'image_reference',
            reason: `unexpected image reference in ${tabularLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        unknown: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'unknown',
            reason: `unsupported element in ${tabularLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        }
      })
    }

    if (chunks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        `The ${tabularLabel} document contains no extractable data records to chunk.`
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
