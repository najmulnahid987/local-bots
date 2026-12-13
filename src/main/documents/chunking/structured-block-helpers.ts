import { DocumentErrors } from '../document-errors'
import {
  type DocumentProcessingSettings,
  type DocumentSettingsProvider,
  DOCUMENT_SETTING_BOUNDS
} from '../document-settings'
import type {
  UniversalCodeBlock,
  UniversalDocument,
  UniversalDocumentBlock,
  UniversalListBlock
} from '../model/types'
import type { DocumentChunk, StructuredSourceSpan, UniversalChunkingOptions } from './types'
import { estimateTokenCount } from './token-estimator'
import {
  buildPrimarySourceSpan,
  chunkCodeBlockLines,
  chunkTextSlice,
  partitionBlockTextOffsets,
  resolveEffectiveTokenBudget
} from './chunking-utils'

/**
 * Strips enclosing markdown code fences from raw block text when `code.code` is absent.
 */
export function extractCodeBody(code: UniversalCodeBlock): string {
  if (code.code !== undefined) {
    return code.code
  }
  return code.text
    .replace(/^[ ]{0,3}(?:`{3,}|~{3,})[^\n]*\n?/, '')
    .replace(/\n?[ ]{0,3}(?:`{3,}|~{3,})[ \t]*$/, '')
}

/**
 * Formats list items deterministically for display without altering original `list.text`.
 */
export function formatUniversalListItems(
  list: UniversalListBlock,
  supportTaskCheckboxes: boolean
): string[] {
  return list.items.map((it) => {
    const indent = '  '.repeat(it.depth)
    let bullet: string
    if (list.ordered) {
      bullet = `${it.itemNumber ?? it.orderIndex + 1}. `
    } else if (supportTaskCheckboxes && it.checked !== undefined) {
      bullet = `* [${it.checked ? 'x' : ' '}] `
    } else {
      bullet = '* '
    }
    return `${indent}${bullet}${it.text}`
  })
}

/**
 * Renders a UniversalDocumentBlock for inclusion in a multi-block pending body chunk.
 */
export function renderPendingBlockText(
  block: UniversalDocumentBlock,
  supportTaskCheckboxes = true
): string {
  if (block.type === 'paragraph' && block.isQuote && !block.text.trimStart().startsWith('>')) {
    return `> ${block.text}`
  }
  if (block.type === 'list') {
    if (block.text.trim().length > 0) {
      return block.text
    }
    return formatUniversalListItems(block, supportTaskCheckboxes).join('\n')
  }
  return block.text
}

export interface ChunkListBlockOptions {
  readonly list: UniversalListBlock
  readonly format: string
  readonly chunkTargetTokens: number
  readonly chunkOverlapTokens: number
  readonly startChunkIndex: number
  readonly chunkerVersion: string
  readonly supportTaskCheckboxes: boolean
  readonly contextPrefix?: string
  readonly heading?: string | null
  readonly headingLevel?: number | null
  readonly headingPath?: readonly string[] | null
  readonly headingContext?: string | null
}

/**
 * Chunks an oversized UniversalListBlock at item boundaries (and safely splits single
 * oversized items via `chunkTextSlice`) while keeping `sourceSpans` strictly within
 * `[0, list.text.length]`.
 */
export function chunkOversizedListBlock(options: ChunkListBlockOptions): {
  readonly chunks: readonly DocumentChunk[]
  readonly nextChunkIndex: number
  readonly emptyReason?: string
} {
  const {
    list,
    format,
    chunkTargetTokens,
    chunkOverlapTokens,
    startChunkIndex,
    chunkerVersion,
    supportTaskCheckboxes,
    contextPrefix = '',
    heading = null,
    headingLevel = null,
    headingPath = null,
    headingContext = null
  } = options

  const formattedItems = formatUniversalListItems(list, supportTaskCheckboxes)
  if (formattedItems.length === 0 && list.text.trim().length === 0) {
    return { chunks: [], nextChunkIndex: startChunkIndex, emptyReason: 'empty list block' }
  }

  // Fallback when synthetic/plain list only populated list.text
  if (formattedItems.length === 0) {
    const slices = chunkCodeBlockLines(list.text, chunkTargetTokens, chunkOverlapTokens)
    const chunks: DocumentChunk[] = slices.map((s, idx) => ({
      chunkIndex: startChunkIndex + idx,
      content: contextPrefix ? `${contextPrefix}${s.content}` : s.content,
      tokenCount: estimateTokenCount(contextPrefix ? `${contextPrefix}${s.content}` : s.content),
      pageNumber: null,
      metadata: {
        format,
        sourceBlockIds: [list.id],
        primaryOrderIndexes: [list.orderIndex],
        sourceSpans: [buildPrimarySourceSpan(list.id, list.text.length, s.startIndex, s.endIndex)],
        contentRole: 'list',
        ...(slices.length > 1 ? { isOversized: true } : {}),
        heading,
        headingLevel,
        headingPath: headingPath && headingPath.length > 0 ? [...headingPath] : null,
        headingContext,
        contextPrefix: contextPrefix || undefined,
        chunkingStrategy: 'format-aware-universal-v1',
        sourceLocation: list.location
      },
      chunkerVersion
    }))
    return { chunks, nextChunkIndex: startChunkIndex + chunks.length }
  }

  const { effectiveTargetTokens: availableTokens } = resolveEffectiveTokenBudget(
    chunkTargetTokens,
    contextPrefix,
    24
  )

  interface ListBatch {
    readonly text: string
    readonly itemStart: number
    readonly itemEnd: number
    readonly isOversized: boolean
    readonly weight: number
  }

  const batches: ListBatch[] = []
  let currentItemBatch: string[] = []
  let batchTokens = 0
  let batchStartIdx = 0

  const flushBatch = (endIdx: number): void => {
    if (currentItemBatch.length === 0) return
    const joined = currentItemBatch.join('\n')
    batches.push({
      text: joined,
      itemStart: batchStartIdx,
      itemEnd: endIdx,
      isOversized: false,
      weight: Math.max(1, joined.length)
    })
    currentItemBatch = []
    batchTokens = 0
  }

  for (let i = 0; i < formattedItems.length; i++) {
    const itemText = formattedItems[i]
    const itemTokens = estimateTokenCount(itemText)

    if (itemTokens > availableTokens) {
      flushBatch(i - 1)
      const itemSlices = chunkTextSlice(
        itemText,
        availableTokens,
        Math.min(chunkOverlapTokens, Math.floor(availableTokens / 3))
      )
      for (const slice of itemSlices) {
        batches.push({
          text: slice.content,
          itemStart: i,
          itemEnd: i,
          isOversized: true,
          weight: Math.max(1, slice.content.length)
        })
      }
      batchStartIdx = i + 1
      continue
    }

    if (currentItemBatch.length > 0 && batchTokens + itemTokens + 1 > availableTokens) {
      flushBatch(i - 1)
      currentItemBatch = [itemText]
      batchStartIdx = i
      batchTokens = itemTokens
    } else {
      if (currentItemBatch.length === 0) {
        batchStartIdx = i
      }
      currentItemBatch.push(itemText)
      batchTokens += itemTokens + (currentItemBatch.length > 1 ? 1 : 0)
    }
  }

  flushBatch(formattedItems.length - 1)

  const intervals = partitionBlockTextOffsets(
    list.text.length,
    batches.map((b) => b.weight)
  )

  const chunks: DocumentChunk[] = batches.map((batch, idx) => {
    const content = contextPrefix ? `${contextPrefix}${batch.text}` : batch.text
    const interval = intervals[idx]
    const span: StructuredSourceSpan = buildPrimarySourceSpan(
      list.id,
      list.text.length,
      interval.startOffset,
      interval.endOffset,
      { listItemIndex: batch.itemStart }
    )

    return {
      chunkIndex: startChunkIndex + idx,
      content,
      tokenCount: estimateTokenCount(content),
      pageNumber: null,
      metadata: {
        format,
        sourceBlockIds: [list.id],
        primaryOrderIndexes: [list.orderIndex],
        sourceSpans: [span],
        contentRole: 'list',
        itemStart: batch.itemStart,
        itemEnd: batch.itemEnd,
        ...(batch.isOversized || batches.length > 1 ? { isOversized: true } : {}),
        heading,
        headingLevel,
        headingPath: headingPath && headingPath.length > 0 ? [...headingPath] : null,
        headingContext,
        contextPrefix: contextPrefix || undefined,
        chunkingStrategy: 'format-aware-universal-v1',
        sourceLocation: list.location
      },
      chunkerVersion
    }
  })

  return {
    chunks,
    nextChunkIndex: startChunkIndex + chunks.length
  }
}

export interface ChunkCodeBlockOptions {
  readonly code: UniversalCodeBlock
  readonly format: string
  readonly chunkTargetTokens: number
  readonly chunkOverlapTokens: number
  readonly startChunkIndex: number
  readonly chunkerVersion: string
  readonly wrapInFences: boolean
  readonly contextPrefix?: string
  readonly heading?: string | null
  readonly headingLevel?: number | null
  readonly headingPath?: readonly string[] | null
  readonly headingContext?: string | null
}

/**
 * Chunks a UniversalCodeBlock at line boundaries (and splits single oversized lines safely),
 * optionally wrapping each slice in Markdown fences while guaranteeing `sourceSpans` stay
 * strictly within `[0, code.text.length]` and cover 100% of `code.text`.
 */
export function chunkStructuredCodeBlock(options: ChunkCodeBlockOptions): {
  readonly chunks: readonly DocumentChunk[]
  readonly nextChunkIndex: number
  readonly emptyReason?: string
} {
  const {
    code,
    format,
    chunkTargetTokens,
    chunkOverlapTokens,
    startChunkIndex,
    chunkerVersion,
    wrapInFences,
    contextPrefix = '',
    heading = null,
    headingLevel = null,
    headingPath = null,
    headingContext = null
  } = options

  const body = extractCodeBody(code)
  if (body.trim().length === 0 && code.text.trim().length === 0) {
    return { chunks: [], nextChunkIndex: startChunkIndex, emptyReason: 'empty code block' }
  }

  const effectiveBody = body.length > 0 ? body : code.text
  const lang = code.language || ''
  const fenceOpen = wrapInFences ? `\`\`\`${lang}\n` : ''
  const fenceClose = wrapInFences ? `\n\`\`\`` : ''
  const fenceTokens = wrapInFences ? estimateTokenCount(`${fenceOpen}${fenceClose}`) : 0

  const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
    chunkTargetTokens,
    contextPrefix,
    24
  )
  const bodyBudget = Math.max(16, effectiveTargetTokens - fenceTokens)

  const bodySlices = chunkCodeBlockLines(
    effectiveBody,
    bodyBudget,
    Math.min(chunkOverlapTokens, Math.floor(bodyBudget / 3))
  )

  // Map primary source spans back into [0, code.text.length]
  // If effectiveBody === code.text, we already have exact non-overlapping/contiguous offsets;
  // otherwise partition code.text monotonically by slice lengths.
  const canUseExactOffsets = effectiveBody === code.text && bodySlices.length === 1
  const partitionedIntervals = canUseExactOffsets
    ? [{ startOffset: 0, endOffset: code.text.length }]
    : partitionBlockTextOffsets(
        code.text.length,
        bodySlices.map((s) => Math.max(1, s.content.length))
      )

  const chunks: DocumentChunk[] = bodySlices.map((slice, idx) => {
    const trimmedSlice = slice.content.endsWith('\n') ? slice.content.slice(0, -1) : slice.content
    const formattedBody = wrapInFences ? `${fenceOpen}${trimmedSlice}${fenceClose}` : slice.content
    const fullContent = contextPrefix ? `${contextPrefix}${formattedBody}` : formattedBody
    const interval = partitionedIntervals[idx]

    return {
      chunkIndex: startChunkIndex + idx,
      content: fullContent,
      tokenCount: estimateTokenCount(fullContent),
      pageNumber: null,
      metadata: {
        format,
        sourceBlockIds: [code.id],
        primaryOrderIndexes: [code.orderIndex],
        sourceSpans: [
          buildPrimarySourceSpan(
            code.id,
            code.text.length,
            interval.startOffset,
            interval.endOffset
          )
        ],
        contentRole: 'code',
        language: lang || undefined,
        ...(bodySlices.length > 1 ? { isOversized: true } : {}),
        heading,
        headingLevel,
        headingPath: headingPath && headingPath.length > 0 ? [...headingPath] : null,
        headingContext,
        contextPrefix: contextPrefix || undefined,
        chunkingStrategy: 'format-aware-universal-v1',
        sourceLocation: code.location
      },
      chunkerVersion
    }
  })

  return {
    chunks,
    nextChunkIndex: startChunkIndex + chunks.length
  }
}

export interface ValidatedChunkingParams {
  readonly settings: DocumentProcessingSettings
  readonly chunkerVersion: string
  readonly chunkTargetTokens: number
  readonly chunkOverlapTokens: number
}

/**
 * Validates input UniversalDocument, format allowlist for the chunker, and token budget bounds.
 */
export function resolveValidatedChunkingParams(
  doc: UniversalDocument,
  expectedFormats: readonly string[],
  settingsProvider: DocumentSettingsProvider,
  options: UniversalChunkingOptions | undefined,
  chunkerName: string
): ValidatedChunkingParams {
  if (!doc || !Array.isArray(doc.blocks)) {
    throw DocumentErrors.chunkingInvalidInput('Expected valid UniversalDocument with blocks.')
  }

  if (!expectedFormats.includes(doc.format)) {
    throw DocumentErrors.chunkingInvalidInput(
      `${chunkerName} expected one of [${expectedFormats.join(', ')}], got '${doc.format}'`
    )
  }

  const settings = settingsProvider.getSettings()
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

  return {
    settings,
    chunkerVersion,
    chunkTargetTokens,
    chunkOverlapTokens
  }
}

/**
 * Joins non-empty header label parts and caps total header tokens to `maxContextTokens`,
 * dropping earlier/less-specific parts before slicing with surrogate safety if needed.
 */
export function buildBoundedContextHeader(
  parts: readonly (string | undefined | null)[],
  maxContextTokens: number,
  prefixTag = 'Context',
  suffix = '\n\n'
): string {
  const cleanParts = parts
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .map((p) => p.trim())
  if (cleanParts.length === 0) {
    return ''
  }

  const cap = Math.max(12, maxContextTokens)
  let active = [...cleanParts]
  while (active.length > 1) {
    const candidate = `[${prefixTag}: ${active.join(' | ')}]${suffix}`
    if (estimateTokenCount(candidate) <= cap) {
      return candidate
    }
    active = active.slice(1)
  }

  const single = `[${prefixTag}: ${active[0]}]${suffix}`
  if (estimateTokenCount(single) <= cap) {
    return single
  }

  const overheadTokens = estimateTokenCount(`[${prefixTag}: ...]${suffix}`)
  const textBudget = Math.max(4, cap - overheadTokens)
  const slices = chunkTextSlice(active[0], textBudget, 0)
  const clipped = slices[0]?.content ?? active[0].slice(0, 16)
  return `[${prefixTag}: ${clipped}...]${suffix}`
}
