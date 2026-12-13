/**
 * Shared Chunking Utilities & Token Estimation
 *
 * Implements approved model-agnostic token estimation and deterministic text slicing.
 * These primitives are shared across all format-aware chunkers.
 */

import {
  TokenEstimator,
  type TokenEstimate,
  type TokenEstimateBreakdown,
  type TokenEstimatorOptions,
  estimateTokenCount,
  estimateTokenCountConservative
} from './token-estimator'
import type { StructuredSourceSpan } from './types'

export {
  TokenEstimator,
  type TokenEstimate,
  type TokenEstimateBreakdown,
  type TokenEstimatorOptions,
  estimateTokenCount,
  estimateTokenCountConservative
}

/**
 * Scans a text window slice for the highest available semantic boundary in the hierarchy:
 * 1. Paragraph boundary (\n\n)
 * 2. Sentence boundary ([.!?] followed by whitespace or line end)
 * 3. Line break (\n)
 * 4. Word boundary (\s+)
 * 5. Structural delimiter boundary (comma, semicolon, closing brace/bracket/paren, pipe, ampersand)
 * 6. -1 if no boundary found (character fallback)
 */
export function findSemanticBreakPoint(slice: string, minAdvance: number): number {
  // 1. Paragraph boundary (\n\n)
  const lastPara = slice.lastIndexOf('\n\n')
  if (lastPara >= minAdvance) {
    return lastPara + 2
  }

  // 2. Sentence boundary (. or ! or ? followed by whitespace or line end)
  const sentenceRegex = /[.!?](?:\s|$)/g
  let lastSentenceEnd = -1
  let match: RegExpExecArray | null
  while ((match = sentenceRegex.exec(slice)) !== null) {
    const endPos = match.index + match[0].length
    if (endPos >= minAdvance) {
      lastSentenceEnd = endPos
    }
  }
  if (lastSentenceEnd !== -1) {
    return lastSentenceEnd
  }

  // 3. Line break (\n)
  const lastLine = slice.lastIndexOf('\n')
  if (lastLine >= minAdvance) {
    return lastLine + 1
  }

  // 4. Word boundary (whitespace)
  const wordRegex = /\s+/g
  let lastWordEnd = -1
  while ((match = wordRegex.exec(slice)) !== null) {
    const endPos = match.index + match[0].length
    if (endPos >= minAdvance) {
      lastWordEnd = endPos
    }
  }
  if (lastWordEnd !== -1) {
    return lastWordEnd
  }

  // 5. Structural delimiter boundary (for single-line minified JSON, code, SQL, or logs)
  const structuralRegex = /[,;}\])|&]/g
  let lastStructEnd = -1
  while ((match = structuralRegex.exec(slice)) !== null) {
    const endPos = match.index + match[0].length
    if (endPos >= minAdvance) {
      lastStructEnd = endPos
    }
  }
  if (lastStructEnd !== -1) {
    return lastStructEnd
  }

  return -1
}

/**
 * Adjusts an offset backwards by 1 UTF-16 code unit if it lands between a high and low surrogate.
 */
function alignToSurrogateSafeEnd(text: string, start: number, candidateEnd: number): number {
  let end = Math.min(text.length, candidateEnd)
  if (
    end > start + 1 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff
  ) {
    end--
  }
  return end
}

/**
 * Adjusts a starting offset forward if it lands on a trailing UTF-16 low surrogate.
 */
function alignToSurrogateSafeStart(text: string, candidateStart: number, end: number): number {
  let start = Math.max(0, candidateStart)
  if (
    start > 0 &&
    start < end &&
    text.charCodeAt(start) >= 0xdc00 &&
    text.charCodeAt(start) <= 0xdfff &&
    text.charCodeAt(start - 1) >= 0xd800 &&
    text.charCodeAt(start - 1) <= 0xdbff
  ) {
    start++
  }
  return start
}

/**
 * Computes effective body token budget after deducting optional context prefix tokens.
 */
export function resolveEffectiveTokenBudget(
  targetTokens: number,
  contextPrefix?: string,
  minBodyBudget = 24
): { readonly prefixTokens: number; readonly effectiveTargetTokens: number } {
  const prefixTokens =
    contextPrefix && contextPrefix.length > 0 ? estimateTokenCount(contextPrefix) : 0
  const floor = Math.min(targetTokens, Math.max(1, minBodyBudget))
  return {
    prefixTokens,
    effectiveTargetTokens: Math.max(floor, targetTokens - prefixTokens)
  }
}

/**
 * Snaps a desired overlap starting position forward to the nearest clean word or sentence boundary.
 */
export function findOverlapStartBoundary(overlapSlice: string): number {
  // 1. Sentence break in overlap
  const sentenceMatch = /[.!?]\s+/.exec(overlapSlice)
  if (sentenceMatch && sentenceMatch.index + sentenceMatch[0].length < overlapSlice.length) {
    return sentenceMatch.index + sentenceMatch[0].length
  }
  // 2. Word boundary (first whitespace)
  const spaceIdx = overlapSlice.search(/\s+/)
  if (spaceIdx !== -1 && spaceIdx < Math.floor(overlapSlice.length / 2)) {
    const match = /\s+/.exec(overlapSlice.slice(spaceIdx))
    if (match) {
      return spaceIdx + match[0].length
    }
  }
  // 3. Structural delimiter boundary for single-line code/JSON/logs
  const structMatch = /[,;}\])|&]/.exec(overlapSlice)
  if (structMatch && structMatch.index + 1 < overlapSlice.length) {
    return structMatch.index + 1
  }
  return 0
}

export interface TextSlice {
  readonly content: string
  readonly startIndex: number
  readonly endIndex: number
}

/**
 * Deterministic sliding-window text chunker.
 * Slices continuous text into overlapping intervals based on target and overlap token limits.
 * Guarantees token-budget compliance (when targetTokens >= 3), surrogate-pair safety,
 * and strict forward progress even on single-line dense scripts or minified content.
 */
export function chunkTextSlice(
  text: string,
  targetTokens: number,
  overlapTokens: number
): TextSlice[] {
  if (!text || text.length === 0) {
    return []
  }

  const safeTargetTokens = Math.max(1, targetTokens)
  const safeOverlapTokens = Math.max(0, Math.min(overlapTokens, safeTargetTokens - 1))

  const estimate = TokenEstimator.estimate(text)
  const charsPerToken = estimate.estimatedTokens > 0 ? text.length / estimate.estimatedTokens : 4
  const defaultTargetChars = Math.max(4, Math.floor(safeTargetTokens * charsPerToken))
  const overlapChars = Math.floor(safeOverlapTokens * charsPerToken)
  const slices: TextSlice[] = []
  let start = 0
  const length = text.length

  while (start < length) {
    // If remainder fits within token budget, take the rest
    const remainder = text.slice(start)
    if (length - start <= defaultTargetChars && estimateTokenCount(remainder) <= safeTargetTokens) {
      slices.push({
        content: remainder,
        startIndex: start,
        endIndex: length
      })
      break
    }

    // Refine window upper bound so high-density segments (CJK, emoji, code symbols) stay within safeTargetTokens
    let windowEnd = Math.min(length, start + defaultTargetChars)
    windowEnd = alignToSurrogateSafeEnd(text, start, windowEnd)

    while (
      windowEnd > start + 1 &&
      estimateTokenCount(text.slice(start, windowEnd)) > safeTargetTokens
    ) {
      const currentTokens = estimateTokenCount(text.slice(start, windowEnd))
      const ratio = safeTargetTokens / Math.max(1, currentTokens)
      const shrunk = start + Math.max(1, Math.floor((windowEnd - start) * ratio * 0.95))
      const nextEnd = alignToSurrogateSafeEnd(
        text,
        start,
        shrunk < windowEnd ? shrunk : windowEnd - 1
      )
      if (nextEnd <= start) {
        break
      }
      windowEnd = nextEnd
    }

    // If single grapheme/surrogate pair still exceeds tiny target (e.g., emoji=3 tokens with target=1), advance one code point
    if (windowEnd <= start) {
      windowEnd = Math.min(length, start + 1)
      if (
        windowEnd < length &&
        text.charCodeAt(windowEnd - 1) >= 0xd800 &&
        text.charCodeAt(windowEnd - 1) <= 0xdbff
      ) {
        windowEnd++
      }
    }

    let end = windowEnd
    if (end < length) {
      const windowSpan = windowEnd - start
      const minAdvance = Math.max(1, Math.min(overlapChars + 1, Math.floor(windowSpan / 2)))
      const searchSlice = text.slice(start, windowEnd)
      const bp = findSemanticBreakPoint(searchSlice, minAdvance)
      if (bp !== -1) {
        const candidateEnd = alignToSurrogateSafeEnd(text, start, start + bp)
        if (
          candidateEnd > start &&
          estimateTokenCount(text.slice(start, candidateEnd)) <= safeTargetTokens
        ) {
          end = candidateEnd
        }
      }
    }

    slices.push({
      content: text.slice(start, end),
      startIndex: start,
      endIndex: end
    })

    if (end >= length) {
      break
    }

    if (overlapChars === 0 || safeOverlapTokens === 0) {
      start = end
    } else {
      let desiredOverlapStart = end - overlapChars
      if (desiredOverlapStart <= start) {
        desiredOverlapStart = start + Math.max(1, Math.floor((end - start) / 2))
      }

      const overlapSlice = text.slice(desiredOverlapStart, end)
      const snapOffset = findOverlapStartBoundary(overlapSlice)
      let nextStart = alignToSurrogateSafeStart(text, desiredOverlapStart + snapOffset, end)

      // Strict monotonicity guarantees: avoid zero advance or overshoot
      if (nextStart <= start) {
        nextStart = alignToSurrogateSafeStart(text, start + 1, end)
      }
      if (nextStart >= end) {
        nextStart = end
      }

      start = nextStart
    }
  }

  return slices
}

/**
 * Line-preserving text slicer for code, SQL, configuration, and log blocks.
 * Preserves exact line boundaries whenever individual lines fit within `targetTokens`,
 * and delegates oversized single lines (e.g., minified code/JSON) to `chunkTextSlice`
 * while maintaining exact UTF-16 character offsets in the source `text`.
 */
export function chunkCodeBlockLines(
  text: string,
  targetTokens: number,
  overlapTokens = 0
): TextSlice[] {
  if (!text || text.length === 0) {
    return []
  }

  const safeTargetTokens = Math.max(1, targetTokens)
  if (estimateTokenCount(text) <= safeTargetTokens) {
    return [{ content: text, startIndex: 0, endIndex: text.length }]
  }

  // Build line descriptors with exact UTF-16 ranges in `text` (including trailing '\n' on non-final lines)
  const lineEntries: Array<{
    readonly rawLine: string
    readonly start: number
    readonly end: number
    readonly tokens: number
  }> = []

  let cursor = 0
  while (cursor < text.length) {
    const nlIdx = text.indexOf('\n', cursor)
    const end = nlIdx === -1 ? text.length : nlIdx + 1
    const rawLine = text.slice(cursor, end)
    lineEntries.push({
      rawLine,
      start: cursor,
      end,
      tokens: estimateTokenCount(rawLine)
    })
    cursor = end
  }

  const slices: TextSlice[] = []
  let batchStartOffset = lineEntries[0].start
  let batchEndOffset = lineEntries[0].start
  let hasPendingLines = false

  const flushBatch = (): void => {
    if (!hasPendingLines) return
    const content = text.slice(batchStartOffset, batchEndOffset)
    slices.push({
      content,
      startIndex: batchStartOffset,
      endIndex: batchEndOffset
    })
    hasPendingLines = false
  }

  for (const entry of lineEntries) {
    if (entry.tokens > safeTargetTokens) {
      flushBatch()
      const subSlices = chunkTextSlice(entry.rawLine, safeTargetTokens, overlapTokens)
      for (const sub of subSlices) {
        slices.push({
          content: sub.content,
          startIndex: entry.start + sub.startIndex,
          endIndex: entry.start + sub.endIndex
        })
      }
      batchStartOffset = entry.end
      batchEndOffset = entry.end
      continue
    }

    if (hasPendingLines) {
      const candidateContent = text.slice(batchStartOffset, entry.end)
      if (estimateTokenCount(candidateContent) > safeTargetTokens) {
        flushBatch()
        batchStartOffset = entry.start
        batchEndOffset = entry.end
        hasPendingLines = true
      } else {
        batchEndOffset = entry.end
      }
    } else {
      batchStartOffset = entry.start
      batchEndOffset = entry.end
      hasPendingLines = true
    }
  }

  flushBatch()
  return slices
}

/**
 * Partitions `[0, blockTextLength)` monotonically across `partWeights.length` parts
 * so every primary source span obeys `0 <= startOffset <= endOffset <= blockTextLength`
 * and their union covers `[0, blockTextLength)` completely with zero gaps or overruns.
 */
export function partitionBlockTextOffsets(
  blockTextLength: number,
  partWeights: readonly number[]
): Array<{ readonly startOffset: number; readonly endOffset: number }> {
  const count = partWeights.length
  if (count === 0) {
    return []
  }

  if (blockTextLength <= 0) {
    return partWeights.map(() => ({ startOffset: 0, endOffset: 0 }))
  }

  if (count === 1) {
    return [{ startOffset: 0, endOffset: blockTextLength }]
  }

  const sanitizedWeights = partWeights.map((w) => (Number.isFinite(w) && w > 0 ? w : 1))
  const totalWeight = sanitizedWeights.reduce((acc, w) => acc + w, 0)

  const intervals: Array<{ readonly startOffset: number; readonly endOffset: number }> = []
  let prevEnd = 0
  let cumulative = 0

  for (let i = 0; i < count; i++) {
    cumulative += sanitizedWeights[i]
    const endOffset =
      i === count - 1
        ? blockTextLength
        : Math.max(
            prevEnd,
            Math.min(blockTextLength, Math.round((cumulative / totalWeight) * blockTextLength))
          )
    intervals.push({ startOffset: prevEnd, endOffset })
    prevEnd = endOffset
  }

  return intervals
}

/**
 * Constructs a primary StructuredSourceSpan bounded safely within `[0, blockTextLength]`.
 */
export function buildPrimarySourceSpan(
  blockId: string,
  blockTextLength: number,
  startOffset = 0,
  endOffset = blockTextLength,
  extras?: Omit<
    StructuredSourceSpan,
    'blockId' | 'startOffset' | 'endOffset' | 'offsetConvention' | 'isPrimary'
  >
): StructuredSourceSpan {
  const safeLen = Math.max(0, blockTextLength)
  const safeStart = Math.max(0, Math.min(startOffset, safeLen))
  const safeEnd = Math.max(safeStart, Math.min(endOffset, safeLen))

  return {
    blockId,
    startOffset: safeStart,
    endOffset: safeEnd,
    offsetConvention: 'utf16_code_units',
    isPrimary: true,
    ...extras
  }
}

/**
 * Constructs a non-primary repeated-overlap StructuredSourceSpan (e.g. repeated table headers)
 * bounded safely within `[0, blockTextLength]`.
 */
export function buildRepeatedOverlapSourceSpan(
  blockId: string,
  blockTextLength: number,
  sampleLength: number,
  extras?: Omit<
    StructuredSourceSpan,
    'blockId' | 'startOffset' | 'endOffset' | 'offsetConvention' | 'isPrimary' | 'isRepeatedOverlap'
  >
): StructuredSourceSpan {
  const safeLen = Math.max(0, blockTextLength)
  const safeEnd = Math.max(0, Math.min(sampleLength, safeLen))

  return {
    blockId,
    startOffset: 0,
    endOffset: safeEnd,
    offsetConvention: 'utf16_code_units',
    isPrimary: false,
    isRepeatedOverlap: true,
    ...extras
  }
}
