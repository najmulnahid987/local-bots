import { DocumentErrors } from '../../document-errors'
import type {
  IDocumentExtractor,
  ExtractorMetadata,
  DocumentExtractionRequest,
  DocumentExtractionContext,
  DocumentExtractionResult,
  DocumentExtractionWarning,
  ExtractedDocumentBlock
} from '../types'
import {
  checkExtractionAbort,
  decodeTextDocumentBytes,
  STRUCTURED_EXTRACTION_LIMITS
} from '../structured/text-decoding'

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_REGEX = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

const TIMESTAMP_PREFIX_REGEX =
  /^(?:\[?(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?)?)\]?|((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}))(?=\s|$|\])/i

const SEVERITY_REGEX = /\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\b/i
const TRACE_ID_REGEX = /\b(?:trace[_-]?id|traceId)\s*[=:]\s*([a-zA-Z0-9._-]+)/i
const CORR_ID_REGEX =
  /\b(?:correlation[_-]?id|correlationId|request[_-]?id|req[_-]?id)\s*[=:]\s*([a-zA-Z0-9._-]+)/i
const LOGGER_BRACKET_REGEX = /\[([a-zA-Z_][a-zA-Z0-9_.-]{1,64})\]/
const LOGGER_KV_REGEX = /\b(?:logger|service|component)\s*[=:]\s*([a-zA-Z0-9_.-]+)/i

function isContinuationOrStackLine(line: string, hasExplicitTimestamp: boolean): boolean {
  if (hasExplicitTimestamp) return false
  return (
    /^\s+at\s+/.test(line) ||
    /^\s*\.\.\.\s+\d+\s+more\b/.test(line) ||
    /^\s*Caused by:\s*/.test(line) ||
    /^\s*Traceback \(most recent call last\):/i.test(line) ||
    /^\s+File ".*", line \d+/.test(line) ||
    /^(?:\t| {2,})\S/.test(line)
  )
}

function detectStackFrameContent(text: string): boolean {
  return (
    /\n\s+at\s+/.test(text) ||
    /(?:Caused by:|Traceback \(most recent call last\):|\n\s+\.\.\.\s+\d+\s+more)/.test(text)
  )
}

/**
 * Tolerant, event- and stack-trace-aware extractor for `.log` files.
 *
 * Guarantees:
 * 1. Never treats `#` or Markdown syntax in log lines as headings (all events remain literal `paragraph` blocks).
 * 2. Preserves timestamps, severity levels, logger/service names, trace/correlation IDs, and 1-based `eventIndex`.
 * 3. Bonds multiline stack traces and indented continuation lines to their originating event.
 * 4. Explicitly warns via `ANSI_SEQUENCES_NORMALIZED` if ANSI CSI escape sequences are normalized,
 *    and enforces line length and maximum line limits safely.
 */
export class LogExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'log-extractor',
    name: 'Structured & Unstructured Log Extractor',
    version: '1.0.0',
    supportedFormats: ['log'],
    supportedMimeTypes: ['text/x-log', 'text/plain'],
    isHeavy: false,
    requiresUtilityProcess: false
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'log'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text: rawDecoded, encoding } = decodeTextDocumentBytes(request.bytes, 'LOG', context, {
      allowEscByte: true
    })

    const warnings: DocumentExtractionWarning[] = []
    let ansiCount = 0
    const normalizedText = rawDecoded.replace(ANSI_ESCAPE_REGEX, () => {
      ansiCount++
      return ''
    })

    if (ansiCount > 0) {
      warnings.push({
        code: 'ANSI_SEQUENCES_NORMALIZED',
        message: `Normalized ${ansiCount} ANSI terminal escape sequence(s) during log extraction.`
      })
    }

    const rawLines = normalizedText.split('\n')
    const blocks: ExtractedDocumentBlock[] = []

    interface ActiveLogEvent {
      readonly lines: string[]
      readonly lineStart: number
      lineEnd: number
      readonly offsetStart: number
      offsetEnd: number
      readonly eventIndex: number
      readonly timestamp?: string
      readonly logLevel?: string
      readonly logger?: string
      readonly traceId?: string
      readonly correlationId?: string
    }

    let activeEvent: ActiveLogEvent | null = null
    let nextEventIndex = 1
    let cursor = 0
    let truncatedLinesCount = 0
    let truncatedFile = false

    const flushEvent = (): void => {
      if (!activeEvent) return
      const joined = activeEvent.lines.join('\n')
      if (joined.trim().length > 0) {
        const hasStackTrace = detectStackFrameContent(joined)
        blocks.push({
          type: 'paragraph',
          text: joined,
          lineStart: activeEvent.lineStart,
          lineEnd: activeEvent.lineEnd,
          location: {
            lineStart: activeEvent.lineStart,
            lineEnd: activeEvent.lineEnd,
            eventIndex: activeEvent.eventIndex,
            ...(activeEvent.timestamp ? { timestamp: activeEvent.timestamp } : {}),
            ...(activeEvent.logLevel ? { logLevel: activeEvent.logLevel } : {}),
            ...(activeEvent.logger ? { logger: activeEvent.logger } : {}),
            ...(activeEvent.traceId ? { traceId: activeEvent.traceId } : {}),
            ...(activeEvent.correlationId ? { correlationId: activeEvent.correlationId } : {})
          },
          metadata: {
            eventIndex: activeEvent.eventIndex,
            offsetStart: activeEvent.offsetStart,
            offsetEnd: activeEvent.offsetEnd,
            ...(activeEvent.timestamp ? { timestamp: activeEvent.timestamp } : {}),
            ...(activeEvent.logLevel ? { logLevel: activeEvent.logLevel } : {}),
            ...(activeEvent.logger ? { logger: activeEvent.logger } : {}),
            ...(activeEvent.traceId ? { traceId: activeEvent.traceId } : {}),
            ...(activeEvent.correlationId ? { correlationId: activeEvent.correlationId } : {}),
            ...(hasStackTrace ? { hasStackTrace: true } : {})
          }
        })
      }
      activeEvent = null
    }

    for (let i = 0; i < rawLines.length; i++) {
      if (i >= STRUCTURED_EXTRACTION_LIMITS.MAX_LOG_LINES) {
        truncatedFile = true
        warnings.push({
          code: 'LOG_LINE_LIMIT_REACHED',
          message: `Log extraction reached maximum line limit (${STRUCTURED_EXTRACTION_LIMITS.MAX_LOG_LINES}); trailing lines omitted.`
        })
        break
      }
      if (i % 1000 === 0) checkExtractionAbort(context)

      const lineNum = i + 1
      let line = rawLines[i]
      const startOffset = cursor
      const endOffset = cursor + line.length
      cursor = endOffset + 1

      if (line.length > STRUCTURED_EXTRACTION_LIMITS.MAX_LOG_LINE_LENGTH) {
        truncatedLinesCount++
        line = `${line.slice(0, STRUCTURED_EXTRACTION_LIMITS.MAX_LOG_LINE_LENGTH)}... [truncated]`
      }

      if (line.trim().length === 0) {
        continue
      }

      const tsMatch = line.match(TIMESTAMP_PREFIX_REGEX)
      const timestamp = tsMatch ? (tsMatch[1] ?? tsMatch[2])?.trim() : undefined

      if (activeEvent && isContinuationOrStackLine(line, Boolean(timestamp))) {
        activeEvent.lines.push(line)
        activeEvent.lineEnd = lineNum
        activeEvent.offsetEnd = endOffset
        continue
      }

      flushEvent()

      const sevMatch = line.match(SEVERITY_REGEX)
      const traceMatch = line.match(TRACE_ID_REGEX)
      const corrMatch = line.match(CORR_ID_REGEX)
      const loggerKv = line.match(LOGGER_KV_REGEX)
      const loggerBrk = line.match(LOGGER_BRACKET_REGEX)

      let logLevel = sevMatch ? sevMatch[1].toUpperCase() : undefined
      if (logLevel === 'WARNING') logLevel = 'WARN'

      let logger = loggerKv ? loggerKv[1] : undefined
      if (!logger && loggerBrk && loggerBrk[1].toUpperCase() !== logLevel) {
        logger = loggerBrk[1]
      }

      activeEvent = {
        lines: [line],
        lineStart: lineNum,
        lineEnd: lineNum,
        offsetStart: startOffset,
        offsetEnd: endOffset,
        eventIndex: nextEventIndex++,
        timestamp,
        logLevel,
        logger,
        traceId: traceMatch ? traceMatch[1] : undefined,
        correlationId: corrMatch ? corrMatch[1] : undefined
      }
    }

    flushEvent()

    if (truncatedLinesCount > 0) {
      warnings.push({
        code: 'LOG_OVERSIZED_LINE_TRUNCATED',
        message: `Truncated ${truncatedLinesCount} oversized log line(s) exceeding ${STRUCTURED_EXTRACTION_LIMITS.MAX_LOG_LINE_LENGTH} characters.`
      })
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent('The log file contains no extractable events.')
    }

    return {
      format: 'log',
      text: normalizedText,
      blocks,
      metadata: {
        encoding,
        eventCount: blocks.length,
        lineCount: rawLines.length,
        ansiSequencesNormalized: ansiCount
      },
      warnings,
      quality: {
        fidelity: ansiCount > 0 || truncatedLinesCount > 0 || truncatedFile ? 'medium' : 'high',
        isLossy: truncatedLinesCount > 0 || truncatedFile,
        isOcr: false,
        hasUnparsedElements: truncatedLinesCount > 0 || truncatedFile
      },
      extractor: this.metadata
    }
  }
}
