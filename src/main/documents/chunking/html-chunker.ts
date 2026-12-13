import { DocumentErrors } from '../document-errors'
import { type DocumentSettingsProvider, StaticDocumentSettingsProvider } from '../document-settings'
import type {
  UniversalCodeBlock,
  UniversalDocument,
  UniversalDocumentBlock,
  UniversalListBlock,
  UniversalTableBlock
} from '../model/types'
import { matchUniversalBlock } from '../model/processor'
import type {
  ChunkingResult,
  DocumentChunk,
  NonSearchableBlockDisposition,
  UniversalChunkingOptions
} from './types'
import {
  buildPrimarySourceSpan,
  chunkTextSlice,
  estimateTokenCount,
  resolveEffectiveTokenBudget
} from './chunking-utils'
import { HeadingContextTracker } from './chunk-context-tracker'
import { chunkPipeTableBlock } from './structured-table-chunker'
import {
  buildBoundedContextHeader,
  chunkOversizedListBlock,
  chunkStructuredCodeBlock,
  formatUniversalListItems,
  renderPendingBlockText,
  resolveValidatedChunkingParams
} from './structured-block-helpers'

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/**
 * HtmlChunker implements structure-aware chunking for pre-extracted HTML (.html, .htm)
 * UniversalDocuments without parsing, interpreting, executing, or rendering raw HTML.
 *
 * Guarantees:
 * 1. Semantic region isolation: Flushes batches across heading and landmark (`main`, `article`, `nav`, etc.) transitions.
 * 2. Context preservation: Injects bounded document title, heading breadcrumb, and landmark metadata.
 * 3. Related grouping: Keeps cohesive paragraphs and short lists together within token budget.
 * 4. Structural delegation: Uses shared table, list, and code chunkers with accurate `sourceSpans`.
 */
export class HtmlChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    const { chunkerVersion, chunkTargetTokens, chunkOverlapTokens } =
      resolveValidatedChunkingParams(
        doc,
        ['html', 'htm'],
        this.settingsProvider,
        options,
        'HtmlChunker'
      )

    const activeFormat = doc.format
    const documentTitle =
      readOptionalString(doc.metadata?.documentTitle) ??
      readOptionalString(doc.metadata?.title) ??
      readOptionalString(doc.originalFileName)

    const chunks: DocumentChunk[] = []
    const nonSearchableBlocks: NonSearchableBlockDisposition[] = []
    let currentIndex = 0

    const headingTracker = new HeadingContextTracker()
    let pendingBlocks: UniversalDocumentBlock[] = []
    let pendingTokens = 0
    let activeSemanticRole: string | undefined
    let activeHtmlTag: string | undefined
    let activeHtmlElementId: string | undefined

    const buildContextPrefix = (): string => {
      const path = headingTracker.getHeadingPath()
      const maxContextTokens = Math.max(24, Math.floor(chunkTargetTokens * 0.45))
      return buildBoundedContextHeader(
        [
          documentTitle ? `Title: ${documentTitle}` : undefined,
          path.length > 0 ? path.join(' > ') : undefined,
          activeSemanticRole ? `Role: ${activeSemanticRole}` : undefined,
          activeHtmlElementId ? `#${activeHtmlElementId}` : undefined
        ],
        maxContextTokens,
        'HTML'
      )
    }

    const extractHtmlMeta = (
      b: UniversalDocumentBlock
    ): {
      readonly semanticRole?: string
      readonly htmlTag?: string
      readonly htmlElementId?: string
    } => ({
      semanticRole: b.location?.semanticRole ?? readOptionalString(b.metadata?.semanticRole),
      htmlTag: b.location?.htmlTag ?? readOptionalString(b.metadata?.htmlTag),
      htmlElementId: b.location?.htmlElementId ?? readOptionalString(b.metadata?.htmlElementId)
    })

    const flushPendingBlocks = (): void => {
      if (pendingBlocks.length === 0) return

      const prefix = buildContextPrefix()
      const bodyText = pendingBlocks.map((b) => renderPendingBlockText(b, false)).join('\n\n')
      const fullText = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const path = headingTracker.getHeadingPath()
        const blockIds = pendingBlocks.map((b) => b.id)
        const orderIndexes = pendingBlocks.map((b) => b.orderIndex)
        const hasList = pendingBlocks.some((b) => b.type === 'list')

        chunks.push({
          chunkIndex: currentIndex++,
          content: fullText,
          tokenCount: estimateTokenCount(fullText),
          pageNumber: null,
          metadata: {
            format: activeFormat,
            sourceBlockIds: blockIds,
            primaryOrderIndexes: orderIndexes,
            sourceSpans: pendingBlocks.map((b) => buildPrimarySourceSpan(b.id, b.text.length)),
            contentRole: hasList && pendingBlocks.every((b) => b.type === 'list') ? 'list' : 'body',
            documentTitle,
            htmlTag: activeHtmlTag,
            htmlElementId: activeHtmlElementId,
            semanticRole: activeSemanticRole,
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: path.length > 0 ? path : null,
            headingContext: path.length > 0 ? path.join(' > ') : null,
            contextPrefix: prefix || undefined,
            isContextual: prefix ? true : undefined,
            chunkingStrategy: 'format-aware-universal-v1',
            sourceLocation: pendingBlocks[0].location
          },
          chunkerVersion
        })
      }

      pendingBlocks = []
      pendingTokens = 0
    }

    const updateActiveRegion = (b: UniversalDocumentBlock): void => {
      const meta = extractHtmlMeta(b)
      const nextRole = meta.semanticRole ?? activeSemanticRole
      const roleChanged =
        meta.semanticRole !== undefined &&
        activeSemanticRole !== undefined &&
        meta.semanticRole !== activeSemanticRole

      if (roleChanged) {
        flushPendingBlocks()
      }

      if (meta.semanticRole !== undefined) {
        activeSemanticRole = nextRole
      }
      if (meta.htmlTag !== undefined) {
        activeHtmlTag = meta.htmlTag
      }
      if (meta.htmlElementId !== undefined) {
        activeHtmlElementId = meta.htmlElementId
      }
    }

    const chunkTableBlock = (table: UniversalTableBlock): void => {
      flushPendingBlocks()
      updateActiveRegion(table)

      const prefix = buildContextPrefix()
      const path = headingTracker.getHeadingPath()
      const tableResult = chunkPipeTableBlock({
        table,
        format: activeFormat,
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

      if (tableResult.emptyReason) {
        nonSearchableBlocks.push({
          blockId: table.id,
          blockType: 'table',
          reason: tableResult.emptyReason,
          orderIndex: table.orderIndex,
          location: table.location
        })
        return
      }

      for (const chunk of tableResult.chunks) {
        chunks.push({
          ...chunk,
          metadata: {
            ...chunk.metadata,
            documentTitle,
            htmlTag: table.location?.htmlTag ?? activeHtmlTag ?? 'table',
            htmlElementId: table.location?.htmlElementId ?? activeHtmlElementId,
            semanticRole: table.location?.semanticRole ?? activeSemanticRole
          }
        })
      }
      currentIndex = tableResult.nextChunkIndex
    }

    const chunkListBlock = (list: UniversalListBlock): void => {
      flushPendingBlocks()
      updateActiveRegion(list)

      const prefix = buildContextPrefix()
      const path = headingTracker.getHeadingPath()
      const listResult = chunkOversizedListBlock({
        list,
        format: activeFormat,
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

      if (listResult.emptyReason) {
        nonSearchableBlocks.push({
          blockId: list.id,
          blockType: 'list',
          reason: listResult.emptyReason,
          orderIndex: list.orderIndex,
          location: list.location
        })
        return
      }

      for (const chunk of listResult.chunks) {
        chunks.push({
          ...chunk,
          metadata: {
            ...chunk.metadata,
            documentTitle,
            htmlTag: list.location?.htmlTag ?? (list.ordered ? 'ol' : 'ul'),
            htmlElementId: list.location?.htmlElementId ?? activeHtmlElementId,
            semanticRole: list.location?.semanticRole ?? activeSemanticRole
          }
        })
      }
      currentIndex = listResult.nextChunkIndex
    }

    const chunkCodeBlock = (code: UniversalCodeBlock): void => {
      flushPendingBlocks()
      updateActiveRegion(code)

      const prefix = buildContextPrefix()
      const path = headingTracker.getHeadingPath()
      const codeResult = chunkStructuredCodeBlock({
        code,
        format: activeFormat,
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

      if (codeResult.emptyReason) {
        nonSearchableBlocks.push({
          blockId: code.id,
          blockType: 'code',
          reason: codeResult.emptyReason,
          orderIndex: code.orderIndex,
          location: code.location
        })
        return
      }

      for (const chunk of codeResult.chunks) {
        chunks.push({
          ...chunk,
          metadata: {
            ...chunk.metadata,
            documentTitle,
            htmlTag: code.location?.htmlTag ?? 'pre',
            htmlElementId: code.location?.htmlElementId ?? activeHtmlElementId,
            semanticRole: code.location?.semanticRole ?? activeSemanticRole
          }
        })
      }
      currentIndex = codeResult.nextChunkIndex
    }

    for (const block of doc.blocks) {
      matchUniversalBlock(block, {
        heading: (b) => {
          const trimmed = b.text.trim()
          if (trimmed.length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'heading',
              reason: 'empty HTML heading element',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }

          flushPendingBlocks()
          updateActiveRegion(b)
          headingTracker.pushHeading(b.level, trimmed, b.headingPath)
          pendingBlocks.push(b)
          pendingTokens += estimateTokenCount(b.text)
        },
        paragraph: (b) => {
          if (b.text.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'paragraph',
              reason: 'empty HTML paragraph block',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }

          updateActiveRegion(b)
          const formatted = renderPendingBlockText(b, false)
          const blockTokens = estimateTokenCount(formatted)
          const prefix = buildContextPrefix()
          const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
            chunkTargetTokens,
            prefix,
            24
          )

          if (blockTokens > effectiveTargetTokens) {
            flushPendingBlocks()
            const slices = chunkTextSlice(
              b.text,
              effectiveTargetTokens,
              Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
            )
            const path = headingTracker.getHeadingPath()
            const meta = extractHtmlMeta(b)

            for (const slice of slices) {
              const sliceText = b.isQuote ? `> ${slice.content}` : slice.content
              const content = prefix ? `${prefix}${sliceText}` : sliceText
              chunks.push({
                chunkIndex: currentIndex++,
                content,
                tokenCount: estimateTokenCount(content),
                pageNumber: null,
                metadata: {
                  format: activeFormat,
                  sourceBlockIds: [b.id],
                  primaryOrderIndexes: [b.orderIndex],
                  sourceSpans: [
                    buildPrimarySourceSpan(b.id, b.text.length, slice.startIndex, slice.endIndex)
                  ],
                  contentRole: 'body',
                  isOversized: true,
                  documentTitle,
                  htmlTag: meta.htmlTag ?? activeHtmlTag,
                  htmlElementId: meta.htmlElementId ?? activeHtmlElementId,
                  semanticRole: meta.semanticRole ?? activeSemanticRole,
                  heading: headingTracker.getCurrentHeading() ?? null,
                  headingLevel: headingTracker.getCurrentLevel() ?? null,
                  headingPath: path.length > 0 ? path : null,
                  headingContext: path.length > 0 ? path.join(' > ') : null,
                  contextPrefix: prefix || undefined,
                  isContextual: prefix ? true : undefined,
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
          updateActiveRegion(b)
          const formatted = formatUniversalListItems(b, false).join('\n')
          const listBody = formatted.trim().length > 0 ? formatted : b.text
          if (listBody.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'list',
              reason: 'empty HTML list block',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }

          const listTokens = estimateTokenCount(listBody)
          const prefix = buildContextPrefix()
          const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
            chunkTargetTokens,
            prefix,
            24
          )

          if (listTokens > effectiveTargetTokens) {
            chunkListBlock(b)
            return
          }

          if (pendingBlocks.length > 0 && pendingTokens + listTokens + 1 > effectiveTargetTokens) {
            flushPendingBlocks()
          }
          pendingBlocks.push(b)
          pendingTokens += listTokens + (pendingBlocks.length > 1 ? 1 : 0)
        },
        table: (b) => {
          chunkTableBlock(b)
        },
        code: (b) => {
          chunkCodeBlock(b)
        },
        image_reference: (b) => {
          if (b.altText || b.caption) {
            flushPendingBlocks()
            updateActiveRegion(b)
            const prefix = buildContextPrefix()
            const imgDesc = `[Image: ${b.caption || b.altText}]`
            const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
              chunkTargetTokens,
              prefix,
              24
            )
            const sourceStr = b.text.length > 0 ? b.text : imgDesc
            const slices =
              estimateTokenCount(imgDesc) > effectiveTargetTokens
                ? chunkTextSlice(sourceStr, effectiveTargetTokens, 0)
                : [{ content: imgDesc, startIndex: 0, endIndex: b.text.length }]
            const path = headingTracker.getHeadingPath()

            for (const slice of slices) {
              const content = prefix ? `${prefix}${slice.content}` : slice.content
              chunks.push({
                chunkIndex: currentIndex++,
                content,
                tokenCount: estimateTokenCount(content),
                pageNumber: null,
                metadata: {
                  format: activeFormat,
                  sourceBlockIds: [b.id],
                  primaryOrderIndexes: [b.orderIndex],
                  sourceSpans: [
                    buildPrimarySourceSpan(b.id, b.text.length, slice.startIndex, slice.endIndex)
                  ],
                  contentRole: 'image',
                  documentTitle,
                  htmlTag: b.location?.htmlTag ?? 'img',
                  htmlElementId: b.location?.htmlElementId ?? activeHtmlElementId,
                  semanticRole: b.location?.semanticRole ?? activeSemanticRole,
                  heading: headingTracker.getCurrentHeading() ?? null,
                  headingLevel: headingTracker.getCurrentLevel() ?? null,
                  headingPath: path.length > 0 ? path : null,
                  headingContext: path.length > 0 ? path.join(' > ') : null,
                  contextPrefix: prefix || undefined,
                  isContextual: prefix ? true : undefined,
                  chunkingStrategy: 'format-aware-universal-v1',
                  sourceLocation: b.location
                },
                chunkerVersion
              })
            }
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'image_reference',
              reason: 'HTML image element without alt text or caption',
              orderIndex: b.orderIndex,
              location: b.location
            })
          }
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: 'unexpected page boundary in HTML document',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: 'unexpected sheet boundary in HTML document',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: 'unexpected slide boundary in HTML document',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        unknown: (b) => {
          if (b.text && b.text.trim().length > 0) {
            updateActiveRegion(b)
            const textTokens = estimateTokenCount(b.text)
            const prefix = buildContextPrefix()
            const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
              chunkTargetTokens,
              prefix,
              24
            )
            if (textTokens > effectiveTargetTokens) {
              flushPendingBlocks()
              const slices = chunkTextSlice(
                b.text,
                effectiveTargetTokens,
                Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
              )
              const path = headingTracker.getHeadingPath()
              for (const slice of slices) {
                const content = prefix ? `${prefix}${slice.content}` : slice.content
                chunks.push({
                  chunkIndex: currentIndex++,
                  content,
                  tokenCount: estimateTokenCount(content),
                  pageNumber: null,
                  metadata: {
                    format: activeFormat,
                    sourceBlockIds: [b.id],
                    primaryOrderIndexes: [b.orderIndex],
                    sourceSpans: [
                      buildPrimarySourceSpan(b.id, b.text.length, slice.startIndex, slice.endIndex)
                    ],
                    contentRole: 'body',
                    isOversized: true,
                    documentTitle,
                    semanticRole: activeSemanticRole,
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
              if (
                pendingBlocks.length > 0 &&
                pendingTokens + textTokens + 1 > effectiveTargetTokens
              ) {
                flushPendingBlocks()
              }
              pendingBlocks.push(b)
              pendingTokens += textTokens + (pendingBlocks.length > 1 ? 1 : 0)
            }
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'unknown',
              reason: `unsupported HTML construct: ${b.originalType}`,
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
        'The HTML document contains no extractable textual content to chunk.'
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
