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
  UniversalListBlock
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
  partitionBlockTextOffsets,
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
 * DocxChunker implements format-aware, structured chunking for Microsoft Word (.docx) documents
 * consuming the canonical UniversalDocument directly.
 *
 * Guarantees:
 * 1. Ancillary content isolation: Headers, footers, footnotes, endnotes, and comments are tagged
 *    with distinct contentRole values and kept separate from body paragraphs.
 * 2. Breadcrumbs context: Injects [Context: ...] heading breadcrumbs on body chunks.
 * 3. Table row preservation: Slices large Word tables at row boundaries without cell merge corruption.
 * 4. List hierarchy: Preserves multilevel list nesting depths and numbering schemes.
 * 5. Bounded chunk sizes: Subdivides oversized blocks at safe semantic boundaries without truncation.
 */
export class DocxChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    if (!doc || !Array.isArray(doc.blocks)) {
      throw DocumentErrors.chunkingInvalidInput('Expected valid UniversalDocument with blocks.')
    }

    if (doc.format !== 'docx') {
      throw DocumentErrors.chunkingInvalidInput(
        `DocxChunker expected 'docx' format, got '${doc.format}'`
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

    let pendingBodyBlocks: UniversalDocumentBlock[] = []
    let pendingBodyTokens = 0

    const getContextPrefixForBudget = (): string => {
      return headingTracker.getBoundedContextPrefix(
        Math.max(24, Math.floor(chunkTargetTokens * 0.5))
      )
    }

    const flushBodyBlocks = (): void => {
      if (pendingBodyBlocks.length === 0) return

      const prefix = getContextPrefixForBudget()
      const bodyText = pendingBodyBlocks.map((b) => renderPendingBlockText(b, false)).join('\n\n')
      const fullText = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const tokenCount = estimateTokenCount(fullText)
        const blockIds = pendingBodyBlocks.map((b) => b.id)
        const orderIndexes = pendingBodyBlocks.map((b) => b.orderIndex)
        const path = headingTracker.getHeadingPath()

        const sourceSpans = pendingBodyBlocks.map((b) =>
          buildPrimarySourceSpan(b.id, b.text.length)
        )

        chunks.push({
          chunkIndex: currentIndex++,
          content: fullText,
          tokenCount,
          pageNumber: null,
          metadata: {
            format: 'docx',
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
            sourceLocation: pendingBodyBlocks[0].location
          },
          chunkerVersion
        })
      }

      pendingBodyBlocks = []
      pendingBodyTokens = 0
    }

    // Helper for ancillary content (headers, footers, footnotes, endnotes, comments)
    const emitAncillaryBlock = (
      block: UniversalDocumentBlock,
      role: 'header' | 'footer' | 'footnote' | 'endnote' | 'comment'
    ): void => {
      flushBodyBlocks()

      const text = block.text.trim()
      if (text.length === 0) {
        nonSearchableBlocks.push({
          blockId: block.id,
          blockType: block.type,
          reason: `empty ${role} text`,
          orderIndex: block.orderIndex,
          location: block.location
        })
        return
      }

      const rawMeta = block.metadata as Record<string, unknown> | undefined
      const noteId =
        block.metadata?.noteId ??
        (typeof rawMeta?.footnoteId === 'string' || typeof rawMeta?.footnoteId === 'number'
          ? rawMeta.footnoteId
          : typeof rawMeta?.endnoteId === 'string' || typeof rawMeta?.endnoteId === 'number'
            ? rawMeta.endnoteId
            : undefined)
      let labelPrefix = ''
      if (role === 'footnote' && noteId && !text.startsWith('[Footnote')) {
        labelPrefix = `[Footnote ${noteId}] `
      } else if (role === 'endnote' && noteId && !text.startsWith('[Endnote')) {
        labelPrefix = `[Endnote ${noteId}] `
      } else if (role === 'comment' && block.metadata?.commentId && !text.startsWith('[Comment')) {
        labelPrefix = `[Comment ${block.metadata.commentId}] `
      }

      const stringNoteId =
        typeof noteId === 'string'
          ? noteId
          : typeof noteId === 'number'
            ? String(noteId)
            : undefined
      const stringCommentId =
        typeof block.metadata?.commentId === 'string'
          ? block.metadata.commentId
          : typeof block.metadata?.commentId === 'number'
            ? String(block.metadata.commentId)
            : undefined

      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
        chunkTargetTokens,
        labelPrefix,
        24
      )
      const slices =
        estimateTokenCount(text) > effectiveTargetTokens
          ? chunkTextSlice(
              text,
              effectiveTargetTokens,
              Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
            )
          : [{ content: text, startIndex: 0, endIndex: text.length }]

      const intervals = partitionBlockTextOffsets(
        block.text.length,
        slices.map((s) => Math.max(1, s.content.length))
      )

      for (let i = 0; i < slices.length; i++) {
        const formattedText = `${labelPrefix}${slices[i].content}`
        const interval = intervals[i]
        chunks.push({
          chunkIndex: currentIndex++,
          content: formattedText,
          tokenCount: estimateTokenCount(formattedText),
          pageNumber: null,
          metadata: {
            format: 'docx',
            sourceBlockIds: [block.id],
            primaryOrderIndexes: [block.orderIndex],
            sourceSpans: [
              buildPrimarySourceSpan(
                block.id,
                block.text.length,
                interval.startOffset,
                interval.endOffset,
                {
                  noteId: stringNoteId,
                  commentId: stringCommentId
                }
              )
            ],
            contentRole: role,
            isAncillary: true,
            ...(slices.length > 1 ? { isOversized: true } : {}),
            noteId: stringNoteId,
            author: typeof block.metadata?.author === 'string' ? block.metadata.author : undefined,
            date: typeof block.metadata?.date === 'string' ? block.metadata.date : undefined,
            anchorText:
              typeof block.metadata?.anchorText === 'string'
                ? block.metadata.anchorText
                : undefined,
            headerType:
              typeof block.metadata?.headerType === 'string'
                ? block.metadata.headerType
                : undefined,
            chunkingStrategy: 'format-aware-universal-v1',
            sourceLocation: block.location
          },
          chunkerVersion
        })
      }
    }

    const chunkTableBlock = (table: UniversalTableBlock): void => {
      flushBodyBlocks()

      const prefix = getContextPrefixForBudget()
      const path = headingTracker.getHeadingPath()
      const tableRes = chunkPipeTableBlock({
        table,
        format: 'docx',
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

    const chunkListBlock = (list: UniversalListBlock): void => {
      const formattedItems = formatUniversalListItems(list, false)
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
        const joinOverhead = pendingBodyBlocks.length > 0 ? 1 : 0
        if (
          pendingBodyBlocks.length > 0 &&
          pendingBodyTokens + listTokens + joinOverhead > effectiveTargetTokens
        ) {
          flushBodyBlocks()
        }
        pendingBodyBlocks.push(list)
        pendingBodyTokens += listTokens + (pendingBodyBlocks.length > 1 ? 1 : 0)
        return
      }

      flushBodyBlocks()
      const path = headingTracker.getHeadingPath()
      const listRes = chunkOversizedListBlock({
        list,
        format: 'docx',
        chunkTargetTokens,
        chunkOverlapTokens,
        startChunkIndex: currentIndex,
        chunkerVersion,
        supportTaskCheckboxes: false,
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
          flushBodyBlocks()
          headingTracker.pushHeading(b.level, b.text, b.headingPath)
          pendingBodyBlocks.push(b)
          pendingBodyTokens += estimateTokenCount(b.text)
        },
        paragraph: (b) => {
          // Check for ancillary content flags in metadata
          const isHeader = b.metadata?.isHeader === true || b.metadata?.role === 'header'
          const isFooter = b.metadata?.isFooter === true || b.metadata?.role === 'footer'
          const isFootnote = b.metadata?.isFootnote === true || b.metadata?.role === 'footnote'
          const isEndnote = b.metadata?.isEndnote === true || b.metadata?.role === 'endnote'
          const isComment = b.metadata?.isComment === true || b.metadata?.role === 'comment'

          if (isHeader) {
            emitAncillaryBlock(b, 'header')
            return
          }
          if (isFooter) {
            emitAncillaryBlock(b, 'footer')
            return
          }
          if (isFootnote) {
            emitAncillaryBlock(b, 'footnote')
            return
          }
          if (isEndnote) {
            emitAncillaryBlock(b, 'endnote')
            return
          }
          if (isComment) {
            emitAncillaryBlock(b, 'comment')
            return
          }

          // Ordinary body paragraph
          const text = b.text.trim()
          if (text.length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'paragraph',
              reason: 'empty paragraph text',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }

          const blockTokens = estimateTokenCount(b.text)
          const prefix = getContextPrefixForBudget()
          const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
            chunkTargetTokens,
            prefix,
            24
          )

          if (blockTokens > effectiveTargetTokens) {
            flushBodyBlocks()
            const slices = chunkTextSlice(
              b.text,
              effectiveTargetTokens,
              Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
            )
            for (const slice of slices) {
              const fullContent = prefix ? `${prefix}${slice.content}` : slice.content
              const path = headingTracker.getHeadingPath()
              const hasOverlap = slice.startIndex > 0 && chunkOverlapTokens > 0
              const overlapTokens = hasOverlap ? chunkOverlapTokens : undefined

              chunks.push({
                chunkIndex: currentIndex++,
                content: fullContent,
                tokenCount: estimateTokenCount(fullContent),
                pageNumber: null,
                metadata: {
                  format: 'docx',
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

          if (
            pendingBodyBlocks.length > 0 &&
            pendingBodyTokens + blockTokens + 1 > effectiveTargetTokens
          ) {
            flushBodyBlocks()
          }

          pendingBodyBlocks.push(b)
          pendingBodyTokens += blockTokens + (pendingBodyBlocks.length > 1 ? 1 : 0)
        },
        list: (b) => {
          chunkListBlock(b)
        },
        table: (b) => {
          chunkTableBlock(b)
        },
        code: (b) => {
          flushBodyBlocks()
          const prefix = getContextPrefixForBudget()
          const path = headingTracker.getHeadingPath()
          const codeRes = chunkStructuredCodeBlock({
            code: b,
            format: 'docx',
            chunkTargetTokens,
            chunkOverlapTokens,
            startChunkIndex: currentIndex,
            chunkerVersion,
            wrapInFences: false,
            contextPrefix: prefix,
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: path.length > 0 ? path : null,
            headingContext: path.length > 0 ? path.join(' > ') : null
          })
          if (codeRes.emptyReason) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'code',
              reason: codeRes.emptyReason,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          chunks.push(...codeRes.chunks)
          currentIndex = codeRes.nextChunkIndex
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: 'explicit page break in Word document',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: 'unexpected sheet boundary in DOCX',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: 'unexpected slide boundary in DOCX',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        image_reference: (b) => {
          if (b.altText || b.caption) {
            flushBodyBlocks()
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
                format: 'docx',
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
            flushBodyBlocks()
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
                  format: 'docx',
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

    flushBodyBlocks()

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
