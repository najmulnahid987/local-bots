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
import { parseJsonAst } from './json-extractor'

/**
 * Incremental line-by-line JSON Lines (.jsonl / .ndjson) extractor.
 *
 * Guarantees:
 * 1. Independent record isolation: Parses each non-empty line independently via `parseJsonAst`
 *    retaining `recordIndex`, `recordStart`, `recordEnd`, `lineStart`, `lineEnd`, `offsetStart`, `offsetEnd`.
 * 2. Graceful partial recovery: Malformed JSONL lines emit explicit `MALFORMED_JSONL_RECORD` warnings
 *    and preserve their raw text without dropping surrounding valid records.
 * 3. Bounded resource consumption: Enforces max record counts and incremental abort checks.
 */
export class JsonlExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'jsonl-extractor',
    name: 'Incremental JSONL Record Extractor',
    version: '1.0.0',
    supportedFormats: ['jsonl'],
    supportedMimeTypes: ['application/x-ndjson', 'application/jsonl', 'application/jsonlines'],
    isHeavy: false,
    requiresUtilityProcess: false
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'jsonl'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'JSONL', context)

    const blocks: ExtractedDocumentBlock[] = []
    const warnings: DocumentExtractionWarning[] = []
    let cursor = 0
    let lineNumber = 1
    let recordIndex = 1
    let malformedCount = 0
    let duplicateKeyRecords = 0
    let truncated = false

    while (cursor < text.length) {
      if (recordIndex > STRUCTURED_EXTRACTION_LIMITS.MAX_JSONL_RECORDS) {
        truncated = true
        warnings.push({
          code: 'JSONL_RECORD_LIMIT_EXCEEDED',
          message: `JSONL record count exceeded maximum safety limit (${STRUCTURED_EXTRACTION_LIMITS.MAX_JSONL_RECORDS}); trailing records were omitted.`
        })
        break
      }

      if (lineNumber % 1000 === 0) {
        checkExtractionAbort(context)
      }

      const nlIdx = text.indexOf('\n', cursor)
      const rawLineEnd = nlIdx === -1 ? text.length : nlIdx
      const rawLine = text.slice(cursor, rawLineEnd)
      const trimmed = rawLine.trim()

      if (trimmed.length > 0) {
        const leadingTrimDelta = rawLine.indexOf(trimmed[0])
        const recStartOffset = cursor + Math.max(0, leadingTrimDelta)
        const recEndOffset = recStartOffset + trimmed.length
        const currentRecIndex = recordIndex++
        const jsonPath = `$[${currentRecIndex - 1}]`

        try {
          const parsed = parseJsonAst(trimmed, { context })
          if (parsed.duplicatePaths.length > 0) {
            duplicateKeyRecords++
            warnings.push({
              code: 'DUPLICATE_JSON_KEY',
              message: `JSONL record ${currentRecIndex} (line ${lineNumber}) contains duplicate object key(s).`
            })
          }

          blocks.push({
            type: 'code',
            text: trimmed,
            code: { code: trimmed, language: 'json' },
            lineStart: lineNumber,
            lineEnd: lineNumber,
            location: {
              lineStart: lineNumber,
              lineEnd: lineNumber,
              jsonPath,
              recordIndex: currentRecIndex
            },
            metadata: {
              jsonPath,
              recordIndex: currentRecIndex,
              recordStart: currentRecIndex,
              recordEnd: currentRecIndex,
              offsetStart: recStartOffset,
              offsetEnd: recEndOffset
            }
          })
        } catch (err: unknown) {
          malformedCount++
          warnings.push({
            code: 'MALFORMED_JSONL_RECORD',
            message: `JSONL record ${currentRecIndex} at line ${lineNumber} failed JSON parsing (${err instanceof Error ? err.message : String(err)}); raw line preserved.`,
            details: { lineNumber, recordIndex: currentRecIndex }
          })

          blocks.push({
            type: 'unknown',
            text: trimmed,
            lineStart: lineNumber,
            lineEnd: lineNumber,
            location: {
              lineStart: lineNumber,
              lineEnd: lineNumber,
              recordIndex: currentRecIndex
            },
            metadata: {
              originalType: 'malformed_jsonl_record',
              recordIndex: currentRecIndex,
              recordStart: currentRecIndex,
              recordEnd: currentRecIndex,
              offsetStart: recStartOffset,
              offsetEnd: recEndOffset,
              malformed: true
            }
          })
        }
      }

      if (nlIdx === -1) break
      cursor = nlIdx + 1
      lineNumber++
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        'The JSONL file contains no non-empty records to extract.'
      )
    }

    return {
      format: 'jsonl',
      text,
      blocks,
      metadata: {
        encoding,
        recordCount: blocks.length,
        validRecordCount: blocks.length - malformedCount,
        malformedRecordCount: malformedCount,
        duplicateKeyRecords
      },
      warnings,
      quality: {
        fidelity: malformedCount > 0 || duplicateKeyRecords > 0 || truncated ? 'medium' : 'high',
        isLossy: truncated,
        isOcr: false,
        hasUnparsedElements: malformedCount > 0 || truncated
      },
      extractor: this.metadata
    }
  }
}
