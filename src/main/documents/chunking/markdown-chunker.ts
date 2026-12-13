import { DocumentErrors } from '../document-errors'
import {
  type DocumentSettingsProvider,
  DOCUMENT_SETTING_BOUNDS,
  StaticDocumentSettingsProvider
} from '../document-settings'
import type {
  UniversalDocument,
  UniversalDocumentBlock,
  UniversalTableBlock,
  UniversalListBlock,
  UniversalCodeBlock
} from '../model/types'
import { matchUniversalBlock } from '../model/processor'
import type {
  ChunkingResult,
  DocumentChunk,
  NonSearchableBlockDisposition,
  UniversalChunkingOptions
} from './types'
import {
  estimateTokenCount,
  chunkTextSlice,
  buildPrimarySourceSpan,
  resolveEffectiveTokenBudget
} from './chunking-utils'
import { chunkPipeTableBlock } from './structured-table-chunker'
import {
  chunkOversizedListBlock,
  chunkStructuredCodeBlock,
  formatUniversalListItems,
  renderPendingBlockText
} from './structured-block-helpers'
import { HeadingContextTracker } from './chunk-context-tracker'

/**
 * MarkdownChunker implements format-aware structured chunking for Markdown (.md) documents
 * consuming the canonical UniversalDocument directly without regex-reparsing.
 *
 * Guarantees:
 * 1. Structural integrity: Preserves heading hierarchy, nested lists, code fences, and tables.
 * 2. Breadcrumbs context: Injects [Context: ...] heading paths on chunks without duplicating content.
 * 3. Table row preservation: Splits large tables at row boundaries, repeating headers as contextual metadata.
 * 4. List preservation: Splits oversized lists between complete items without detaching nested depth.
 * 5. Code preservation: Preserves exact syntax, indentation, and language tags verbatim.
 */
export class MarkdownChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    if (!doc || !Array.isArray(doc.blocks)) {
      throw DocumentErrors.chunkingInvalidInput('Expected valid UniversalDocument with blocks.')
    }

    if (doc.format !== 'md') {
      throw DocumentErrors.chunkingInvalidInput(
        `MarkdownChunker expected 'md' format, got '${doc.format}'`
      )
    }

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

    const headingTracker = new HeadingContextTracker()

    let pendingBlocks: UniversalDocumentBlock[] = []
    let pendingTokens = 0

    const getContextPrefixForBudget = (): string => {
      return headingTracker.getBoundedContextPrefix(
        Math.max(24, Math.floor(chunkTargetTokens * 0.5))
      )
    }

    const flushPendingBlocks = (): void => {
      if (pendingBlocks.length === 0) return

      const prefix = getContextPrefixForBudget()
      const bodyText = pendingBlocks.map((b) => renderPendingBlockText(b, true)).join('\n\n')
      const fullText = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const tokenCount = estimateTokenCount(fullText)
        const blockIds = pendingBlocks.map((b) => b.id)
        const orderIndexes = pendingBlocks.map((b) => b.orderIndex)
        const path = headingTracker.getHeadingPath()

        const sourceSpans = pendingBlocks.map((b) => buildPrimarySourceSpan(b.id, b.text.length))

        chunks.push({
          chunkIndex: currentIndex++,
          content: fullText,
          tokenCount,
          pageNumber: null,
          metadata: {
            format: 'md',
            sourceBlockIds: blockIds,
            primaryOrderIndexes: orderIndexes,
            sourceSpans,
            contentRole: 'body',
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headings: path.length > 0 ? path : undefined,
            headingPath: path.length > 0 ? path : null,
            headingContext: path.length > 0 ? path.join(' > ') : null,
            contextPrefix: prefix || undefined,
            chunkingStrategy: 'format-aware-universal-v1',
            sourceLocation: pendingBlocks[0].location
          },
          chunkerVersion
        })
      }

      pendingBlocks = []
      pendingTokens = 0
    }

    // Helper to format a table block using shared structured table chunker
    const chunkTableBlock = (table: UniversalTableBlock): void => {
      flushPendingBlocks()

      const prefix = getContextPrefixForBudget()
      const path = headingTracker.getHeadingPath()
      const tableRes = chunkPipeTableBlock({
        table,
        format: 'md',
        chunkTargetTokens,
        chunkOverlapTokens,
        startChunkIndex: currentIndex,
        chunkerVersion,
        contextPrefix: prefix,
        heading: headingTracker.getCurrentHeading() ?? null,
        headingLevel: headingTracker.getCurrentLevel() ?? null,
        headingPath: path.length > 0 ? path : null,
        headingContext: path.length > 0 ? path.join(' > ') : null
      })

      if (tableRes.emptyReason) {
        nonSearchableBlocks.push({
          blockId: table.id,
          blockType: 'table',
          reason: tableRes.emptyReason,
          orderIndex: table.orderIndex,
          location: table.location
        })
        return
      }

      chunks.push(...tableRes.chunks)
      currentIndex = tableRes.nextChunkIndex
    }

    // Helper to format a list block
    const chunkListBlock = (list: UniversalListBlock): void => {
      const formattedItems = formatUniversalListItems(list, true)
      const displayText = list.text.trim().length > 0 ? list.text : formattedItems.join('\n')
      const prefix = getContextPrefixForBudget()
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(chunkTargetTokens, prefix, 24)
      const listTokens = estimateTokenCount(displayText)

      if (displayText.trim().length === 0) {
        nonSearchableBlocks.push({
          blockId: list.id,
          blockType: 'list',
          reason: 'empty list block',
          orderIndex: list.orderIndex,
          location: list.location
        })
        return
      }

      if (listTokens <= effectiveTargetTokens) {
        const joinOverhead = pendingBlocks.length > 0 ? 1 : 0
        if (
          pendingBlocks.length > 0 &&
          pendingTokens + listTokens + joinOverhead > effectiveTargetTokens
        ) {
          flushPendingBlocks()
        }
        pendingBlocks.push(list)
        pendingTokens += listTokens + (pendingBlocks.length > 1 ? 1 : 0)
        return
      }

      // Oversized list: flush pending and slice cleanly by list items with valid sourceSpans
      flushPendingBlocks()
      const path = headingTracker.getHeadingPath()
      const listRes = chunkOversizedListBlock({
        list,
        format: 'md',
        chunkTargetTokens,
        chunkOverlapTokens,
        startChunkIndex: currentIndex,
        chunkerVersion,
        supportTaskCheckboxes: true,
        contextPrefix: prefix,
        heading: headingTracker.getCurrentHeading() ?? null,
        headingLevel: headingTracker.getCurrentLevel() ?? null,
        headingPath: path.length > 0 ? path : null,
        headingContext: path.length > 0 ? path.join(' > ') : null
      })
      if (listRes.emptyReason) {
        nonSearchableBlocks.push({
          blockId: list.id,
          blockType: 'list',
          reason: listRes.emptyReason,
          orderIndex: list.orderIndex,
          location: list.location
        })
        return
      }
      chunks.push(...listRes.chunks)
      currentIndex = listRes.nextChunkIndex
    }

    // Helper to format code block
    const chunkCodeBlock = (code: UniversalCodeBlock): void => {
      flushPendingBlocks()
      const prefix = getContextPrefixForBudget()
      const path = headingTracker.getHeadingPath()
      const codeRes = chunkStructuredCodeBlock({
        code,
        format: 'md',
        chunkTargetTokens,
        chunkOverlapTokens,
        startChunkIndex: currentIndex,
        chunkerVersion,
        wrapInFences: true,
        contextPrefix: prefix,
        heading: headingTracker.getCurrentHeading() ?? null,
        headingLevel: headingTracker.getCurrentLevel() ?? null,
        headingPath: path.length > 0 ? path : null,
        headingContext: path.length > 0 ? path.join(' > ') : null
      })
      if (codeRes.emptyReason) {
        nonSearchableBlocks.push({
          blockId: code.id,
          blockType: 'code',
          reason: codeRes.emptyReason,
          orderIndex: code.orderIndex,
          location: code.location
        })
        return
      }
      chunks.push(...codeRes.chunks)
      currentIndex = codeRes.nextChunkIndex
    }

    // Process all document blocks
    for (const block of doc.blocks) {
      matchUniversalBlock(block, {
        heading: (b) => {
          const trimmed = b.text.trim()
          if (trimmed.length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'heading',
              reason: 'empty heading text',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          // Flush pending body blocks under the previous heading
          flushPendingBlocks()
          // Update breadcrumbs
          headingTracker.pushHeading(b.level, b.text, b.headingPath)
          // Add heading block so its text and ID are preserved in the chunk
          pendingBlocks.push(b)
          pendingTokens += estimateTokenCount(b.text)
        },
        paragraph: (b) => {
          const trimmed = b.text.trim()
          if (trimmed.length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'paragraph',
              reason: 'empty paragraph text',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          const displayText =
            b.isQuote && !b.text.trimStart().startsWith('>') ? `> ${b.text}` : b.text
          const quotePrefixLen = displayText.length - b.text.length
          const blockTokens = estimateTokenCount(displayText)
          const prefix = getContextPrefixForBudget()
          const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
            chunkTargetTokens,
            prefix,
            24
          )

          // If single paragraph is oversized
          if (blockTokens > effectiveTargetTokens) {
            flushPendingBlocks()
            const rawSlices = chunkTextSlice(
              b.text,
              Math.max(16, effectiveTargetTokens - (quotePrefixLen > 0 ? 1 : 0)),
              Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
            )
            for (const slice of rawSlices) {
              const sliceDisplay =
                quotePrefixLen > 0 && !slice.content.trimStart().startsWith('>')
                  ? `> ${slice.content}`
                  : slice.content
              const fullContent = prefix ? `${prefix}${sliceDisplay}` : sliceDisplay
              const path = headingTracker.getHeadingPath()
              const hasOverlap = slice.startIndex > 0 && chunkOverlapTokens > 0
              const overlapTokens = hasOverlap ? chunkOverlapTokens : undefined

              chunks.push({
                chunkIndex: currentIndex++,
                content: fullContent,
                tokenCount: estimateTokenCount(fullContent),
                pageNumber: null,
                metadata: {
                  format: 'md',
                  sourceBlockIds: [b.id],
                  primaryOrderIndexes: [b.orderIndex],
                  sourceSpans: [
                    {
                      blockId: b.id,
                      startOffset: slice.startIndex,
                      endOffset: slice.endIndex,
                      offsetConvention: 'utf16_code_units' as const,
                      isPrimary: true,
                      isRepeatedOverlap: hasOverlap ? true : undefined
                    }
                  ],
                  hasOverlap: hasOverlap || undefined,
                  overlapTokens,
                  contentRole: 'body',
                  isOversized: true,
                  startIndex: slice.startIndex,
                  endIndex: slice.endIndex,
                  heading: headingTracker.getCurrentHeading() ?? null,
                  headingLevel: headingTracker.getCurrentLevel() ?? null,
                  headingPath: path.length > 0 ? path : null,
                  headingContext: path.length > 0 ? path.join(' > ') : null,
                  contextPrefix: prefix || undefined,
                  chunkingStrategy: 'format-aware-universal-v1',
                  sourceLocation: b.location
                },
                chunkerVersion
              })
            }
            return
          }

          if (pendingBlocks.length > 0 && pendingTokens + blockTokens + 1 > effectiveTargetTokens) {
            flushPendingBlocks()
          }

          pendingBlocks.push(b)
          pendingTokens += blockTokens + (pendingBlocks.length > 1 ? 1 : 0)
        },
        list: (b) => {
          chunkListBlock(b)
        },
        table: (b) => {
          chunkTableBlock(b)
        },
        code: (b) => {
          chunkCodeBlock(b)
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: 'structural page boundary',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: 'structural sheet boundary',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: 'structural slide boundary',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        image_reference: (b) => {
          if (b.altText || b.caption) {
            flushPendingBlocks()
            const prefix = getContextPrefixForBudget()
            const desc = `[Image: ${b.caption || b.altText}]`
            const fullContent = prefix ? `${prefix}${desc}` : desc
            const path = headingTracker.getHeadingPath()

            chunks.push({
              chunkIndex: currentIndex++,
              content: fullContent,
              tokenCount: estimateTokenCount(fullContent),
              pageNumber: null,
              metadata: {
                format: 'md',
                sourceBlockIds: [b.id],
                primaryOrderIndexes: [b.orderIndex],
                sourceSpans: [buildPrimarySourceSpan(b.id, b.text.length)],
                contentRole: 'image',
                heading: headingTracker.getCurrentHeading() ?? null,
                headingLevel: headingTracker.getCurrentLevel() ?? null,
                headingPath: path.length > 0 ? path : null,
                headingContext: path.length > 0 ? path.join(' > ') : null,
                contextPrefix: prefix || undefined,
                chunkingStrategy: 'format-aware-universal-v1',
                sourceLocation: b.location
              },
              chunkerVersion
            })
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'image_reference',
              reason: 'image reference without alt text or caption',
              orderIndex: b.orderIndex,
              location: b.location
            })
          }
        },
        unknown: (b) => {
          if (b.text && b.text.trim().length > 0) {
            flushPendingBlocks()
            const prefix = getContextPrefixForBudget()
            const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
              chunkTargetTokens,
              prefix,
              24
            )
            const path = headingTracker.getHeadingPath()
            const slices =
              estimateTokenCount(b.text) > effectiveTargetTokens
                ? chunkTextSlice(
                    b.text,
                    effectiveTargetTokens,
                    Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
                  )
                : [{ content: b.text, startIndex: 0, endIndex: b.text.length }]

            for (const slice of slices) {
              const fullContent = prefix ? `${prefix}${slice.content}` : slice.content
              chunks.push({
                chunkIndex: currentIndex++,
                content: fullContent,
                tokenCount: estimateTokenCount(fullContent),
                pageNumber: null,
                metadata: {
                  format: 'md',
                  sourceBlockIds: [b.id],
                  primaryOrderIndexes: [b.orderIndex],
                  sourceSpans: [
                    buildPrimarySourceSpan(b.id, b.text.length, slice.startIndex, slice.endIndex)
                  ],
                  contentRole: 'unknown',
                  ...(slices.length > 1 ? { isOversized: true } : {}),
                  heading: headingTracker.getCurrentHeading() ?? null,
                  headingLevel: headingTracker.getCurrentLevel() ?? null,
                  headingPath: path.length > 0 ? path : null,
                  headingContext: path.length > 0 ? path.join(' > ') : null,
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
              reason: 'empty or non-textual unknown element',
              orderIndex: b.orderIndex,
              location: b.location
            })
          }
        }
      })
    }

    flushPendingBlocks()

    if (chunks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        'The document contains no extractable text content to chunk.'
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
