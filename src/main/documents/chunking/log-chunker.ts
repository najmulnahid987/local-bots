import { DocumentErrors } from '../document-errors'
import { type DocumentSettingsProvider, StaticDocumentSettingsProvider } from '../document-settings'
import type { UniversalDocument, UniversalDocumentBlock } from '../model/types'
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
  estimateTokenCount,
  partitionBlockTextOffsets,
  resolveEffectiveTokenBudget
} from './chunking-utils'
import {
  buildBoundedContextHeader,
  extractCodeBody,
  resolveValidatedChunkingParams
} from './structured-block-helpers'

interface LogEventProvenance {
  readonly timestamp?: string
  readonly logLevel?: string
  readonly logger?: string
  readonly traceId?: string
  readonly correlationId?: string
  readonly eventIndex: number
  readonly lineStart?: number
  readonly lineEnd?: number
  readonly isStackTraceContinuation: boolean
  readonly hasStackTrace: boolean
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readOptionalInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

function detectStackTrace(text: string): boolean {
  return /\n\s*(?:at\s+[^\n]+|Caused by:|Traceback \(most recent call last\):|\.\.\.\s+\d+\s+more)/.test(
    text
  )
}

function isStandaloneStackFrame(text: string): boolean {
  const trimmed = text.trimStart()
  return (
    trimmed.startsWith('at ') ||
    trimmed.startsWith('Caused by:') ||
    trimmed.startsWith('Traceback ') ||
    /^\s+\.\.\.\s+\d+\s+more/.test(text)
  )
}

/**
 * LogChunker implements event- and stack-trace-aware chunking for `.log` UniversalDocuments.
 *
 * Guarantees:
 * 1. Zero Markdown misinterpretation: Never parses `#` or Markdown syntax inside log lines as headings.
 * 2. Event boundary & stack trace preservation: Groups related events within token budget
 *    and keeps multiline stack traces or continuation blocks attached to their originating event.
 * 3. Rich operational metadata: Preserves `timestamp`, `logLevel`, `logger`, `traceId`,
 *    `correlationId`, `eventIndex`, and original `lineStart`/`lineEnd`.
 * 4. Safe splitting of giant log payloads: Splits single oversized lines cleanly without losing offsets.
 */
export class LogChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    const { chunkerVersion, chunkTargetTokens, chunkOverlapTokens } =
      resolveValidatedChunkingParams(doc, ['log'], this.settingsProvider, options, 'LogChunker')

    const maxContextTokens = Math.max(24, Math.floor(chunkTargetTokens * 0.4))
    const chunks: DocumentChunk[] = []
    const nonSearchableBlocks: NonSearchableBlockDisposition[] = []
    let currentIndex = 0
    let nextFallbackEventIndex = 1

    interface PendingLogEntry {
      readonly block: UniversalDocumentBlock
      readonly text: string
      readonly prov: LogEventProvenance
    }

    let pendingEntries: PendingLogEntry[] = []
    let pendingBodyTokens = 0

    const extractLogProv = (block: UniversalDocumentBlock, rawText: string): LogEventProvenance => {
      const meta = block.metadata as Record<string, unknown> | undefined
      const loc = block.location
      const explicitEventIndex = loc?.eventIndex ?? readOptionalInt(meta?.eventIndex)
      const isStackContinuation =
        meta?.isStackTrace === true ||
        (explicitEventIndex === undefined && !loc?.timestamp && isStandaloneStackFrame(rawText))

      let eventIndex: number
      if (explicitEventIndex !== undefined) {
        eventIndex = explicitEventIndex
        nextFallbackEventIndex = Math.max(nextFallbackEventIndex, explicitEventIndex + 1)
      } else if (isStackContinuation && pendingEntries.length > 0) {
        eventIndex = pendingEntries[pendingEntries.length - 1].prov.eventIndex
      } else {
        eventIndex = nextFallbackEventIndex++
      }

      return {
        timestamp: loc?.timestamp ?? readOptionalString(meta?.timestamp),
        logLevel: loc?.logLevel ?? readOptionalString(meta?.logLevel),
        logger: loc?.logger ?? readOptionalString(meta?.logger),
        traceId: loc?.traceId ?? readOptionalString(meta?.traceId),
        correlationId: loc?.correlationId ?? readOptionalString(meta?.correlationId),
        eventIndex,
        lineStart: loc?.lineStart,
        lineEnd: loc?.lineEnd,
        isStackTraceContinuation: isStackContinuation,
        hasStackTrace:
          meta?.hasStackTrace === true || isStackContinuation || detectStackTrace(rawText)
      }
    }

    const buildLogHeader = (entries: readonly PendingLogEntry[]): string => {
      const first = entries[0].prov
      const last = entries[entries.length - 1].prov
      const uniqueLevels = Array.from(
        new Set(entries.map((e) => e.prov.logLevel).filter((v): v is string => Boolean(v)))
      )
      const eventLabel =
        first.eventIndex === last.eventIndex
          ? `Event ${first.eventIndex}`
          : `Events ${first.eventIndex}-${last.eventIndex}`
      const lineStarts = entries
        .map((e) => e.prov.lineStart)
        .filter((n): n is number => n !== undefined)
      const lineEnds = entries
        .map((e) => e.prov.lineEnd)
        .filter((n): n is number => n !== undefined)
      const lineRange =
        lineStarts.length > 0
          ? lineEnds.length > 0 && Math.max(...lineEnds) !== Math.min(...lineStarts)
            ? `L${Math.min(...lineStarts)}-${Math.max(...lineEnds)}`
            : `L${Math.min(...lineStarts)}`
          : undefined

      return buildBoundedContextHeader(
        [
          eventLabel,
          uniqueLevels.length > 0 ? `Level: ${uniqueLevels.join('/')}` : undefined,
          first.logger ? `Logger: ${first.logger}` : undefined,
          first.traceId ? `Trace: ${first.traceId}` : undefined,
          first.correlationId ? `Corr: ${first.correlationId}` : undefined,
          lineRange
        ],
        maxContextTokens,
        'Log'
      )
    }

    const flushPending = (): void => {
      if (pendingEntries.length === 0) return

      const prefix = buildLogHeader(pendingEntries)
      const bodyText = pendingEntries
        .map((e, i) => {
          if (i > 0 && e.prov.isStackTraceContinuation) {
            return e.text
          }
          return e.text
        })
        .join('\n')
      const content = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const first = pendingEntries[0].prov
        const lineStarts = pendingEntries
          .map((e) => e.prov.lineStart)
          .filter((n): n is number => n !== undefined)
        const lineEnds = pendingEntries
          .map((e) => e.prov.lineEnd)
          .filter((n): n is number => n !== undefined)
        const sourceSpans: StructuredSourceSpan[] = pendingEntries.map((e) =>
          buildPrimarySourceSpan(e.block.id, e.block.text.length, 0, e.block.text.length, {
            eventIndex: e.prov.eventIndex,
            lineStart: e.prov.lineStart,
            lineEnd: e.prov.lineEnd
          })
        )

        chunks.push({
          chunkIndex: currentIndex++,
          content,
          tokenCount: estimateTokenCount(content),
          pageNumber: null,
          metadata: {
            format: 'log',
            sourceBlockIds: pendingEntries.map((e) => e.block.id),
            primaryOrderIndexes: pendingEntries.map((e) => e.block.orderIndex),
            sourceSpans,
            contentRole: 'body',
            timestamp: first.timestamp,
            logLevel: first.logLevel,
            logger: first.logger,
            traceId: first.traceId,
            correlationId: first.correlationId,
            eventIndex: first.eventIndex,
            hasStackTrace: pendingEntries.some((e) => e.prov.hasStackTrace) || undefined,
            lineStart: lineStarts.length > 0 ? Math.min(...lineStarts) : undefined,
            lineEnd: lineEnds.length > 0 ? Math.max(...lineEnds) : undefined,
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

    const emitOversizedLogBlock = (
      block: UniversalDocumentBlock,
      rawText: string,
      prov: LogEventProvenance
    ): void => {
      flushPending()
      const stubEntry: PendingLogEntry = { block, text: rawText, prov }
      const prefix = buildLogHeader([stubEntry])
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(chunkTargetTokens, prefix, 24)
      const overlap = Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
      const slices = chunkCodeBlockLines(rawText, effectiveTargetTokens, overlap)

      const intervals =
        rawText === block.text && slices.length > 0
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
            format: 'log',
            sourceBlockIds: [block.id],
            primaryOrderIndexes: [block.orderIndex],
            sourceSpans: [
              buildPrimarySourceSpan(block.id, block.text.length, iv.startOffset, iv.endOffset, {
                eventIndex: prov.eventIndex,
                lineStart: prov.lineStart,
                lineEnd: prov.lineEnd
              })
            ],
            contentRole: 'body',
            timestamp: prov.timestamp,
            logLevel: prov.logLevel,
            logger: prov.logger,
            traceId: prov.traceId,
            correlationId: prov.correlationId,
            eventIndex: prov.eventIndex,
            hasStackTrace: prov.hasStackTrace || undefined,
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

    const processLogBlock = (block: UniversalDocumentBlock, rawText: string): void => {
      if (rawText.trim().length === 0) {
        nonSearchableBlocks.push({
          blockId: block.id,
          blockType: block.type,
          reason: 'empty log event block',
          orderIndex: block.orderIndex,
          location: block.location
        })
        return
      }

      const prov = extractLogProv(block, rawText)
      const singleHeader = buildLogHeader([{ block, text: rawText, prov }])
      const { effectiveTargetTokens: singleBudget } = resolveEffectiveTokenBudget(
        chunkTargetTokens,
        singleHeader,
        24
      )
      const tokens = estimateTokenCount(rawText)

      if (tokens > singleBudget) {
        emitOversizedLogBlock(block, rawText, prov)
        return
      }

      if (pendingEntries.length > 0) {
        const prev = pendingEntries[pendingEntries.length - 1].prov
        const traceChanged =
          prev.traceId !== undefined && prov.traceId !== undefined && prev.traceId !== prov.traceId
        const corrChanged =
          prev.correlationId !== undefined &&
          prov.correlationId !== undefined &&
          prev.correlationId !== prov.correlationId

        const candidateHeader = buildLogHeader([...pendingEntries, { block, text: rawText, prov }])
        const { effectiveTargetTokens: batchBudget } = resolveEffectiveTokenBudget(
          chunkTargetTokens,
          candidateHeader,
          24
        )

        const fitsBatch = pendingBodyTokens + tokens + 1 <= batchBudget
        if (!fitsBatch || (!prov.isStackTraceContinuation && (traceChanged || corrChanged))) {
          flushPending()
        }
      }

      pendingEntries.push({ block, text: rawText, prov })
      pendingBodyTokens += tokens + (pendingEntries.length > 1 ? 1 : 0)
    }

    for (const block of doc.blocks) {
      matchUniversalBlock(block, {
        // Treat all textual UDM blocks identically as log events; never apply Markdown heading parsing
        heading: (b) => processLogBlock(b, b.text),
        paragraph: (b) => processLogBlock(b, b.text),
        code: (b) => processLogBlock(b, extractCodeBody(b) || b.text),
        list: (b) => processLogBlock(b, b.text),
        table: (b) => processLogBlock(b, b.text),
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: 'unexpected page boundary in log',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: 'unexpected sheet boundary in log',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: 'unexpected slide boundary in log',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        image_reference: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'image_reference',
            reason: 'unexpected image reference in log',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        unknown: (b) => {
          if (b.text && b.text.trim().length > 0) {
            processLogBlock(b, b.text)
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'unknown',
              reason: 'empty unknown block in log',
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
        'The log document contains no extractable log events to chunk.'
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
