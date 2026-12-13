import type { UniversalTableBlock } from '../model/types'
import type { DocumentChunk, StructuredSourceSpan } from './types'
import { estimateTokenCount } from './token-estimator'
import {
  buildPrimarySourceSpan,
  buildRepeatedOverlapSourceSpan,
  chunkTextSlice,
  partitionBlockTextOffsets,
  resolveEffectiveTokenBudget
} from './chunking-utils'

export interface ChunkPipeTableOptions {
  readonly table: UniversalTableBlock
  readonly format: string
  readonly chunkTargetTokens: number
  readonly chunkOverlapTokens: number
  readonly startChunkIndex: number
  readonly chunkerVersion: string
  readonly contextPrefix?: string
  readonly heading?: string | null
  readonly headingLevel?: number | null
  readonly headingPath?: readonly string[] | null
  readonly headingContext?: string | null
  readonly pageNumber?: number | null
}

export interface ChunkPipeTableResult {
  readonly chunks: readonly DocumentChunk[]
  readonly nextChunkIndex: number
  readonly emptyReason?: string
}

interface PendingTablePart {
  readonly bodyText: string
  readonly rowStart: number
  readonly rowEnd: number
  readonly isRepeatedHeader: boolean
  readonly isOversized: boolean
  readonly isWideRowPart: boolean
  readonly weight: number
}

/**
 * Formats a row slice with column headers (when available) or raw cells,
 * splitting wide rows or oversized single cell values across parts without dropping data.
 */
function splitOversizedTableRow(
  headers: readonly string[],
  row: readonly string[],
  rowIdx: number,
  tableHeaderPrefix: string,
  availableTokens: number,
  overlapTokens: number
): PendingTablePart[] {
  const rowLabelPrefix = `Row ${rowIdx + 1}`
  const hasHeaders = headers.length > 0
  const cells = row.map((val, cIdx) => {
    const colName = hasHeaders && headers[cIdx] ? headers[cIdx] : `Col ${cIdx + 1}`
    return `${colName}: ${val}`
  })

  // If table has headers, repeat them only when small enough to leave room for cells
  const tableHeaderTokens = tableHeaderPrefix ? estimateTokenCount(tableHeaderPrefix) : 0
  const includeTableHeader = Boolean(
    tableHeaderPrefix && tableHeaderTokens <= Math.floor(availableTokens * 0.45)
  )
  const baseOverheadTokens =
    (includeTableHeader ? tableHeaderTokens : 0) +
    estimateTokenCount(`${rowLabelPrefix} (Part 1) | `)
  const cellBudget = Math.max(16, availableTokens - baseOverheadTokens)

  const parts: PendingTablePart[] = []
  let currentCells: string[] = []
  let currentCellsTokens = 0
  let partNum = 1

  const flushCells = (): void => {
    if (currentCells.length === 0) return
    const line = `${rowLabelPrefix} (Part ${partNum}) | ${currentCells.join(' | ')}`
    const bodyText = includeTableHeader ? `${tableHeaderPrefix}\n${line}` : line
    parts.push({
      bodyText,
      rowStart: rowIdx,
      rowEnd: rowIdx,
      isRepeatedHeader: includeTableHeader && (rowIdx > 0 || partNum > 1),
      isOversized: true,
      isWideRowPart: true,
      weight: currentCells.join(' ').length + 1
    })
    partNum++
    currentCells = []
    currentCellsTokens = 0
  }

  for (const cellStr of cells) {
    const cTokens = estimateTokenCount(cellStr) + 1
    if (cTokens > cellBudget) {
      flushCells()
      const cellSlices = chunkTextSlice(
        cellStr,
        cellBudget,
        Math.min(overlapTokens, Math.floor(cellBudget / 3))
      )
      for (const slice of cellSlices) {
        const line = `${rowLabelPrefix} (Part ${partNum}) | ${slice.content}`
        const bodyText = includeTableHeader ? `${tableHeaderPrefix}\n${line}` : line
        parts.push({
          bodyText,
          rowStart: rowIdx,
          rowEnd: rowIdx,
          isRepeatedHeader: includeTableHeader && (rowIdx > 0 || partNum > 1),
          isOversized: true,
          isWideRowPart: true,
          weight: slice.content.length + 1
        })
        partNum++
      }
      continue
    }

    if (currentCells.length > 0 && currentCellsTokens + cTokens > cellBudget) {
      flushCells()
    }
    currentCells.push(cellStr)
    currentCellsTokens += cTokens
  }

  flushCells()

  if (parts.length === 0) {
    const fallbackLine = `| ${row.join(' | ')} |`
    parts.push({
      bodyText: tableHeaderPrefix ? `${tableHeaderPrefix}\n${fallbackLine}` : fallbackLine,
      rowStart: rowIdx,
      rowEnd: rowIdx,
      isRepeatedHeader: Boolean(tableHeaderPrefix && rowIdx > 0),
      isOversized: true,
      isWideRowPart: true,
      weight: Math.max(1, fallbackLine.length)
    })
  }

  return parts
}

/**
 * Shared structured table chunker for Markdown, DOCX, PDF, TXT, and future HTML tables.
 *
 * Guarantees:
 * 1. Includes headers whenever present (never drops `table.headers`).
 * 2. Splits oversized tables cleanly at row boundaries and repeats headers as contextual overlap.
 * 3. Splits wide or oversized single rows across cell boundaries without truncating data.
 * 4. Deducts `contextPrefix` tokens from the chunk budget before batching rows.
 * 5. Emits `sourceSpans` strictly within `[0, table.text.length]`, placing repeated-overlap spans
 *    at `isPrimary: false, isRepeatedOverlap: true` and covering 100% of `table.text`.
 */
export function chunkPipeTableBlock(options: ChunkPipeTableOptions): ChunkPipeTableResult {
  const {
    table,
    format,
    chunkTargetTokens,
    chunkOverlapTokens,
    startChunkIndex,
    chunkerVersion,
    contextPrefix = '',
    heading = null,
    headingLevel = null,
    headingPath = null,
    headingContext = null,
    pageNumber = null
  } = options

  const headers = table.headers ?? []
  const rows = table.rows ?? []

  if (rows.length === 0 && headers.length === 0) {
    return {
      chunks: [],
      nextChunkIndex: startChunkIndex,
      emptyReason: 'empty table without headers or rows'
    }
  }

  const { effectiveTargetTokens: availableTokens } = resolveEffectiveTokenBudget(
    chunkTargetTokens,
    contextPrefix,
    32
  )

  const headerLine = headers.length > 0 ? `| ${headers.join(' | ')} |` : ''
  const delimiterLine = headers.length > 0 ? `| ${headers.map(() => '---').join(' | ')} |` : ''
  const tableHeaderPrefix = headerLine && delimiterLine ? `${headerLine}\n${delimiterLine}` : ''
  const tableHeaderTokens = tableHeaderPrefix ? estimateTokenCount(tableHeaderPrefix) : 0

  const fullTableText = [tableHeaderPrefix, ...rows.map((r) => `| ${r.join(' | ')} |`)]
    .filter(Boolean)
    .join('\n')

  const fullChunkText = contextPrefix ? `${contextPrefix}${fullTableText}` : fullTableText
  const fullTokens = estimateTokenCount(fullChunkText)

  const pendingParts: PendingTablePart[] = []

  if (fullTokens <= chunkTargetTokens) {
    pendingParts.push({
      bodyText: fullTableText,
      rowStart: 0,
      rowEnd: rows.length > 0 ? rows.length - 1 : 0,
      isRepeatedHeader: false,
      isOversized: false,
      isWideRowPart: false,
      weight: Math.max(1, fullTableText.length)
    })
  } else if (rows.length === 0 && tableHeaderPrefix) {
    // Header-only oversized table
    const headerSlices = chunkTextSlice(tableHeaderPrefix, availableTokens, chunkOverlapTokens)
    for (let i = 0; i < headerSlices.length; i++) {
      pendingParts.push({
        bodyText: headerSlices[i].content,
        rowStart: 0,
        rowEnd: 0,
        isRepeatedHeader: false,
        isOversized: true,
        isWideRowPart: true,
        weight: Math.max(1, headerSlices[i].content.length)
      })
    }
  } else {
    let currentRowBatch: string[] = []
    let batchStartRow = 0
    let batchTokens = tableHeaderTokens

    const flushRowBatch = (endRowInclusive: number): void => {
      if (currentRowBatch.length === 0) return
      const batchTableText = [tableHeaderPrefix, ...currentRowBatch].filter(Boolean).join('\n')
      pendingParts.push({
        bodyText: batchTableText,
        rowStart: batchStartRow,
        rowEnd: endRowInclusive,
        isRepeatedHeader: batchStartRow > 0 && tableHeaderTokens > 0,
        isOversized: false,
        isWideRowPart: false,
        weight: currentRowBatch.reduce((acc, l) => acc + l.length + 1, 0)
      })
      currentRowBatch = []
      batchTokens = tableHeaderTokens
    }

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx]
      const rowLine = `| ${row.join(' | ')} |`
      const rowTokens = estimateTokenCount(rowLine)

      // Single row exceeds available budget even with header
      if (tableHeaderTokens + rowTokens > availableTokens) {
        flushRowBatch(rIdx - 1)
        const wideParts = splitOversizedTableRow(
          headers,
          row,
          rIdx,
          tableHeaderPrefix,
          availableTokens,
          chunkOverlapTokens
        )
        pendingParts.push(...wideParts)
        batchStartRow = rIdx + 1
        continue
      }

      if (currentRowBatch.length > 0 && batchTokens + rowTokens > availableTokens) {
        flushRowBatch(rIdx - 1)
        currentRowBatch = [rowLine]
        batchStartRow = rIdx
        batchTokens = tableHeaderTokens + rowTokens
      } else {
        if (currentRowBatch.length === 0) {
          batchStartRow = rIdx
        }
        currentRowBatch.push(rowLine)
        batchTokens += rowTokens
      }
    }

    if (currentRowBatch.length > 0) {
      flushRowBatch(rows.length - 1)
    }
  }

  // Partition table.text monotonically across emitted parts so sourceSpans strictly stay within [0, table.text.length]
  const blockTextLen = table.text.length
  const primaryIntervals = partitionBlockTextOffsets(
    blockTextLen,
    pendingParts.map((p) => p.weight)
  )

  const chunks: DocumentChunk[] = []
  let nextIdx = startChunkIndex

  for (let i = 0; i < pendingParts.length; i++) {
    const part = pendingParts[i]
    const interval = primaryIntervals[i]
    const chunkContent = contextPrefix ? `${contextPrefix}${part.bodyText}` : part.bodyText
    const hasOverlap = part.isRepeatedHeader && tableHeaderTokens > 0

    const spans: StructuredSourceSpan[] = []
    if (hasOverlap) {
      spans.push(
        buildRepeatedOverlapSourceSpan(table.id, blockTextLen, tableHeaderPrefix.length, {
          rowIndex: 0,
          ...(pageNumber !== null ? { pageNumber } : {}),
          ...(table.sheetName ? { sheetName: table.sheetName } : {})
        })
      )
    }
    spans.push(
      buildPrimarySourceSpan(table.id, blockTextLen, interval.startOffset, interval.endOffset, {
        rowIndex: part.rowStart,
        ...(pageNumber !== null ? { pageNumber } : {}),
        ...(table.sheetName ? { sheetName: table.sheetName } : {})
      })
    )

    chunks.push({
      chunkIndex: nextIdx++,
      content: chunkContent,
      tokenCount: estimateTokenCount(chunkContent),
      pageNumber,
      metadata: {
        format,
        sourceBlockIds: [table.id],
        primaryOrderIndexes: [table.orderIndex],
        sourceSpans: spans,
        hasOverlap: hasOverlap || undefined,
        overlapTokens: hasOverlap ? tableHeaderTokens : undefined,
        contentRole: 'table',
        hasTable: true,
        rowStart: part.rowStart,
        rowEnd: part.rowEnd,
        ...(part.isRepeatedHeader ? { isContextual: true, repeatedHeader: true } : {}),
        ...(part.isOversized ? { isOversized: true } : {}),
        ...(part.isWideRowPart ? { isWideRowPart: true } : {}),
        ...(pageNumber !== null ? { pageNumber } : {}),
        heading,
        headingLevel,
        headingPath: headingPath && headingPath.length > 0 ? [...headingPath] : null,
        headingContext,
        contextPrefix: contextPrefix || undefined,
        chunkingStrategy: 'format-aware-universal-v1',
        sourceLocation: table.location
      },
      chunkerVersion
    })
  }

  return {
    chunks,
    nextChunkIndex: nextIdx
  }
}
