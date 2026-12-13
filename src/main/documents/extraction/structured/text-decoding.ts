import { DocumentErrors } from '../../document-errors'
import { isDisallowedControlCharacter } from '../../document-file-validator'
import { decodeCsvBytes } from '../csv/csv-extractor'
import type { DocumentExtractionContext } from '../types'

export const STRUCTURED_EXTRACTION_LIMITS = {
  MAX_AST_DEPTH: 64,
  MAX_DOM_NODES: 100_000,
  MAX_YAML_ALIASES: 50,
  MAX_JSONL_RECORDS: 250_000,
  MAX_LOG_LINES: 250_000,
  MAX_LOG_LINE_LENGTH: 65_536,
  MAX_EMAIL_MIME_PARTS: 100,
  MAX_EMAIL_MIME_DEPTH: 10,
  MAX_EMAIL_ATTACHMENT_BYTES: 20 * 1024 * 1024
} as const

/**
 * Checks extraction cancellation signal and throws EXTRACTION_CANCELLED when aborted.
 */
export function checkExtractionAbort(context?: DocumentExtractionContext): void {
  if (context?.signal?.aborted) {
    throw DocumentErrors.extractionCancelled()
  }
}

/**
 * Validates input byte payload for text-based structured extractors and enforces
 * input size limit and fatal UTF-8 / UTF-16 BOM decoding.
 */
export function decodeTextDocumentBytes(
  bytes: Uint8Array | Buffer,
  formatLabel: string,
  context?: DocumentExtractionContext,
  options?: { readonly allowEscByte?: boolean }
): { readonly text: string; readonly encoding: string } {
  if (!bytes || !(bytes instanceof Uint8Array || Buffer.isBuffer(bytes))) {
    throw DocumentErrors.extractionMalformedInput(
      `${formatLabel} extractor expected Uint8Array or Buffer input.`
    )
  }

  checkExtractionAbort(context)

  const maxInputBytes = context?.limits?.maxInputSizeBytes
  if (maxInputBytes !== undefined && bytes.byteLength > maxInputBytes) {
    throw DocumentErrors.fileTooLarge(maxInputBytes)
  }

  if (bytes.byteLength === 0) {
    throw DocumentErrors.extractionEmptyContent(`The ${formatLabel} document is empty (0 bytes).`)
  }

  // Reject binary control bytes (NUL, etc.) outside valid UTF-16 BOM streams
  const hasUtf16Bom =
    bytes.byteLength >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  if (!hasUtf16Bom) {
    const sampleLen = Math.min(bytes.byteLength, 8192)
    for (let i = 0; i < sampleLen; i++) {
      const b = bytes[i]
      if (options?.allowEscByte && b === 0x1b) {
        continue
      }
      if (isDisallowedControlCharacter(b)) {
        throw DocumentErrors.extractionMalformedInput(
          `${formatLabel} input contains disallowed binary control characters and cannot be parsed safely.`
        )
      }
    }
  }

  const decoded = decodeCsvBytes(bytes)
  const normalizedText = decoded.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (normalizedText.trim().length === 0) {
    throw DocumentErrors.extractionEmptyContent(
      `The ${formatLabel} document contains only whitespace.`
    )
  }

  return { text: normalizedText, encoding: decoded.encoding }
}

/**
 * Precomputed line-start offset index enabling O(log N) lookup of 1-based line numbers
 * from UTF-16 character offsets.
 */
export class LineOffsetIndex {
  private readonly lineStarts: number[]

  constructor(text: string) {
    this.lineStarts = [0]
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        this.lineStarts.push(i + 1)
      }
    }
  }

  public getLineNumber(offset: number): number {
    const safeOffset = Math.max(0, offset)
    let low = 0
    let high = this.lineStarts.length - 1
    while (low <= high) {
      const mid = (low + high) >> 1
      if (this.lineStarts[mid] <= safeOffset) {
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return Math.max(1, high + 1)
  }

  public getLineRange(
    startOffset: number,
    endOffset: number
  ): {
    readonly lineStart: number
    readonly lineEnd: number
  } {
    const startLine = this.getLineNumber(startOffset)
    const endProbe = endOffset > startOffset ? endOffset - 1 : startOffset
    const endLine = Math.max(startLine, this.getLineNumber(endProbe))
    return { lineStart: startLine, lineEnd: endLine }
  }
}

/**
 * Validates href / URL attributes cleanly against an allowlist of safe non-executing schemes.
 * Blocks `javascript:`, `vbscript:`, `data:`, `file:`, and ambiguous control characters.
 */
export function inspectHrefSafety(rawHref: string | undefined): {
  readonly safe: boolean
  readonly normalizedHref?: string
} {
  if (!rawHref) {
    return { safe: false }
  }
  // eslint-disable-next-line no-control-regex
  const cleaned = rawHref.replace(/[\u0000-\u0020]+/g, '').trim()
  if (cleaned.length === 0) {
    return { safe: false }
  }

  const lower = cleaned.toLowerCase()
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:')
  ) {
    return { safe: false }
  }

  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('#') ||
    lower.startsWith('/') ||
    !/^[a-z][a-z0-9+.-]*:/i.test(lower)
  ) {
    return { safe: true, normalizedHref: rawHref.trim() }
  }

  return { safe: false }
}
