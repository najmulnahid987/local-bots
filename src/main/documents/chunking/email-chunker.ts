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
  resolveValidatedChunkingParams
} from './structured-block-helpers'

interface EmailEnvelopeContext {
  readonly emailSubject?: string
  readonly emailFrom?: string
  readonly emailTo?: string
  readonly emailDate?: string
  readonly emailMessageId?: string
}

interface MimePartContext {
  readonly mimePartId?: string
  readonly mimeContentType?: string
  readonly emailHeaderField?: string
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function isHeaderBlock(block: UniversalDocumentBlock): boolean {
  const meta = block.metadata as Record<string, unknown> | undefined
  const loc = block.location
  return (
    meta?.isEmailHeader === true ||
    meta?.role === 'header' ||
    loc?.mimePartId === 'headers' ||
    loc?.emailHeaderField !== undefined
  )
}

function extractHeaderValue(text: string, fieldPattern: RegExp): string | undefined {
  const match = text.match(fieldPattern)
  return match && match[1] ? match[1].trim() : undefined
}

function collectEnvelopeContext(doc: UniversalDocument): EmailEnvelopeContext {
  const docMeta = doc.metadata as Record<string, unknown> | undefined
  let emailSubject =
    readOptionalString(docMeta?.emailSubject) ?? readOptionalString(docMeta?.subject)
  let emailFrom = readOptionalString(docMeta?.emailFrom) ?? readOptionalString(docMeta?.from)
  let emailTo = readOptionalString(docMeta?.emailTo) ?? readOptionalString(docMeta?.to)
  let emailDate = readOptionalString(docMeta?.emailDate) ?? readOptionalString(docMeta?.date)
  let emailMessageId =
    readOptionalString(docMeta?.emailMessageId) ?? readOptionalString(docMeta?.messageId)

  for (const block of doc.blocks) {
    const meta = block.metadata as Record<string, unknown> | undefined
    emailSubject ??= readOptionalString(meta?.emailSubject) ?? readOptionalString(meta?.subject)
    emailFrom ??= readOptionalString(meta?.emailFrom) ?? readOptionalString(meta?.from)
    emailTo ??= readOptionalString(meta?.emailTo) ?? readOptionalString(meta?.to)
    emailDate ??= readOptionalString(meta?.emailDate) ?? readOptionalString(meta?.date)
    emailMessageId ??=
      readOptionalString(meta?.emailMessageId) ?? readOptionalString(meta?.messageId)

    if (isHeaderBlock(block) && block.text.length > 0) {
      emailSubject ??= extractHeaderValue(block.text, /^Subject:\s*(.+)$/im)
      emailFrom ??= extractHeaderValue(block.text, /^From:\s*(.+)$/im)
      emailTo ??= extractHeaderValue(block.text, /^To:\s*(.+)$/im)
      emailDate ??= extractHeaderValue(block.text, /^Date:\s*(.+)$/im)
      emailMessageId ??= extractHeaderValue(block.text, /^Message-ID:\s*(.+)$/im)
    }
  }

  return { emailSubject, emailFrom, emailTo, emailDate, emailMessageId }
}

/**
 * EmailChunker implements MIME-part and envelope-aware chunking for pre-extracted
 * `.eml` UniversalDocuments without raw RFC2822/MIME parsing.
 *
 * Guarantees:
 * 1. Persistent envelope context: Preserves Subject, From, To, Date, and Message-ID across all chunks.
 * 2. MIME boundary isolation: Keeps distinct `mimePartId` and content types (`text/plain` vs `text/html`) separate.
 * 3. Safe attachment handling: Preserves textual attachment metadata while excluding binary payloads from body chunks.
 * 4. Oversized body splitting: Respects token budgets including envelope headers and preserves valid `sourceSpans`.
 */
export class EmailChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    const { chunkerVersion, chunkTargetTokens, chunkOverlapTokens } =
      resolveValidatedChunkingParams(doc, ['eml'], this.settingsProvider, options, 'EmailChunker')

    const envelope = collectEnvelopeContext(doc)
    const maxContextTokens = Math.max(24, Math.floor(chunkTargetTokens * 0.45))

    const chunks: DocumentChunk[] = []
    const nonSearchableBlocks: NonSearchableBlockDisposition[] = []
    let currentIndex = 0

    const headingTracker = new HeadingContextTracker()

    interface PendingEmailEntry {
      readonly block: UniversalDocumentBlock
      readonly text: string
      readonly mime: MimePartContext
      readonly contentRole: 'header' | 'body'
    }

    let pendingEntries: PendingEmailEntry[] = []
    let pendingBodyTokens = 0

    const extractMimeContext = (block: UniversalDocumentBlock): MimePartContext => {
      const meta = block.metadata as Record<string, unknown> | undefined
      const loc = block.location
      return {
        mimePartId: loc?.mimePartId ?? readOptionalString(meta?.mimePartId),
        mimeContentType: loc?.mimeContentType ?? readOptionalString(meta?.mimeContentType),
        emailHeaderField: loc?.emailHeaderField ?? readOptionalString(meta?.emailHeaderField)
      }
    }

    const buildEmailHeader = (mime: MimePartContext): string => {
      const path = headingTracker.getHeadingPath()
      return buildBoundedContextHeader(
        [
          envelope.emailSubject ? `Subject: ${envelope.emailSubject}` : undefined,
          envelope.emailFrom ? `From: ${envelope.emailFrom}` : undefined,
          envelope.emailDate ? `Date: ${envelope.emailDate}` : undefined,
          mime.mimePartId ? `Part: ${mime.mimePartId}` : undefined,
          mime.mimeContentType ? mime.mimeContentType : undefined,
          path.length > 0 ? path.join(' > ') : undefined
        ],
        maxContextTokens,
        'Email'
      )
    }

    const emailMetaFields = (mime: MimePartContext): EmailEnvelopeContext & MimePartContext => ({
      emailSubject: envelope.emailSubject,
      emailFrom: envelope.emailFrom,
      emailTo: envelope.emailTo,
      emailDate: envelope.emailDate,
      emailMessageId: envelope.emailMessageId,
      mimePartId: mime.mimePartId,
      mimeContentType: mime.mimeContentType,
      emailHeaderField: mime.emailHeaderField
    })

    const flushPending = (): void => {
      if (pendingEntries.length === 0) return

      const primaryMime = pendingEntries[0].mime
      const role = pendingEntries.every((e) => e.contentRole === 'header') ? 'header' : 'body'
      const prefix = buildEmailHeader(primaryMime)
      const bodyText = pendingEntries.map((e) => e.text).join('\n\n')
      const content = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const path = headingTracker.getHeadingPath()
        const sourceSpans: StructuredSourceSpan[] = pendingEntries.map((e) =>
          buildPrimarySourceSpan(e.block.id, e.block.text.length, 0, e.block.text.length, {
            mimePartId: e.mime.mimePartId
          })
        )

        chunks.push({
          chunkIndex: currentIndex++,
          content,
          tokenCount: estimateTokenCount(content),
          pageNumber: null,
          metadata: {
            format: 'eml',
            sourceBlockIds: pendingEntries.map((e) => e.block.id),
            primaryOrderIndexes: pendingEntries.map((e) => e.block.orderIndex),
            sourceSpans,
            contentRole: role,
            ...emailMetaFields(primaryMime),
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: path.length > 0 ? path : null,
            headingContext: path.length > 0 ? path.join(' > ') : null,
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

    const pushBodyBlock = (
      block: UniversalDocumentBlock,
      rawText: string,
      role: 'header' | 'body'
    ): void => {
      if (rawText.trim().length === 0) {
        nonSearchableBlocks.push({
          blockId: block.id,
          blockType: block.type,
          reason: 'empty email block',
          orderIndex: block.orderIndex,
          location: block.location
        })
        return
      }

      const mime = extractMimeContext(block)
      const prefix = buildEmailHeader(mime)
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(chunkTargetTokens, prefix, 24)
      const tokens = estimateTokenCount(rawText)

      if (tokens > effectiveTargetTokens) {
        flushPending()
        const overlap = Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
        const slices =
          role === 'header' || rawText.includes('\n')
            ? chunkCodeBlockLines(rawText, effectiveTargetTokens, overlap)
            : chunkTextSlice(rawText, effectiveTargetTokens, overlap)
        const path = headingTracker.getHeadingPath()

        for (const slice of slices) {
          const content = prefix ? `${prefix}${slice.content}` : slice.content
          chunks.push({
            chunkIndex: currentIndex++,
            content,
            tokenCount: estimateTokenCount(content),
            pageNumber: null,
            metadata: {
              format: 'eml',
              sourceBlockIds: [block.id],
              primaryOrderIndexes: [block.orderIndex],
              sourceSpans: [
                buildPrimarySourceSpan(
                  block.id,
                  block.text.length,
                  slice.startIndex,
                  slice.endIndex,
                  {
                    mimePartId: mime.mimePartId
                  }
                )
              ],
              contentRole: role,
              isOversized: slices.length > 1 || undefined,
              ...emailMetaFields(mime),
              heading: headingTracker.getCurrentHeading() ?? null,
              headingLevel: headingTracker.getCurrentLevel() ?? null,
              headingPath: path.length > 0 ? path : null,
              headingContext: path.length > 0 ? path.join(' > ') : null,
              contextPrefix: prefix || undefined,
              isContextual: prefix ? true : undefined,
              chunkingStrategy: 'format-aware-universal-v1',
              sourceLocation: block.location
            },
            chunkerVersion
          })
        }
        return
      }

      if (pendingEntries.length > 0) {
        const prev = pendingEntries[pendingEntries.length - 1]
        const partChanged =
          (mime.mimePartId !== undefined &&
            prev.mime.mimePartId !== undefined &&
            mime.mimePartId !== prev.mime.mimePartId) ||
          (mime.mimeContentType !== undefined &&
            prev.mime.mimeContentType !== undefined &&
            mime.mimeContentType !== prev.mime.mimeContentType)
        const roleChanged = role !== prev.contentRole

        if (partChanged || roleChanged || pendingBodyTokens + tokens + 1 > effectiveTargetTokens) {
          flushPending()
        }
      }

      pendingEntries.push({
        block,
        text: rawText,
        mime,
        contentRole: role
      })
      pendingBodyTokens += tokens + (pendingEntries.length > 1 ? 1 : 0)
    }

    for (const block of doc.blocks) {
      const blockMeta = block.metadata as Record<string, unknown> | undefined
      if (blockMeta?.isBinaryAttachment === true || blockMeta?.isBinary === true) {
        nonSearchableBlocks.push({
          blockId: block.id,
          blockType: block.type,
          reason: 'binary email attachment excluded from searchable body text',
          orderIndex: block.orderIndex,
          location: block.location
        })
        continue
      }

      matchUniversalBlock(block, {
        heading: (b) => {
          const trimmed = b.text.trim()
          if (trimmed.length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'heading',
              reason: 'empty heading in email part',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          flushPending()
          headingTracker.pushHeading(b.level, trimmed, b.headingPath)
          pushBodyBlock(b, b.text, 'body')
        },
        paragraph: (b) => {
          const role = isHeaderBlock(b) ? 'header' : 'body'
          pushBodyBlock(b, b.text, role)
        },
        list: (b) => {
          const mime = extractMimeContext(b)
          const formatted = formatUniversalListItems(b, false).join('\n')
          const listText = formatted.trim().length > 0 ? formatted : b.text
          if (listText.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'list',
              reason: 'empty list in email part',
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          const prefix = buildEmailHeader(mime)
          const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
            chunkTargetTokens,
            prefix,
            24
          )
          if (estimateTokenCount(listText) > effectiveTargetTokens) {
            flushPending()
            const path = headingTracker.getHeadingPath()
            const listRes = chunkOversizedListBlock({
              list: b,
              format: 'eml',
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
            for (const c of listRes.chunks) {
              chunks.push({
                ...c,
                metadata: { ...c.metadata, ...emailMetaFields(mime) }
              })
            }
            currentIndex = listRes.nextChunkIndex
            return
          }
          pushBodyBlock(b, listText, 'body')
        },
        table: (b) => {
          flushPending()
          const mime = extractMimeContext(b)
          const prefix = buildEmailHeader(mime)
          const path = headingTracker.getHeadingPath()
          const tableRes = chunkPipeTableBlock({
            table: b,
            format: 'eml',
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
              blockId: b.id,
              blockType: 'table',
              reason: tableRes.emptyReason,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          for (const c of tableRes.chunks) {
            chunks.push({
              ...c,
              metadata: { ...c.metadata, ...emailMetaFields(mime) }
            })
          }
          currentIndex = tableRes.nextChunkIndex
        },
        code: (b) => {
          flushPending()
          const mime = extractMimeContext(b)
          const prefix = buildEmailHeader(mime)
          const path = headingTracker.getHeadingPath()
          const codeRes = chunkStructuredCodeBlock({
            code: b,
            format: 'eml',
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
              blockId: b.id,
              blockType: 'code',
              reason: codeRes.emptyReason,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          for (const c of codeRes.chunks) {
            chunks.push({
              ...c,
              metadata: { ...c.metadata, ...emailMetaFields(mime) }
            })
          }
          currentIndex = codeRes.nextChunkIndex
        },
        image_reference: (b) => {
          const meta = b.metadata as Record<string, unknown> | undefined
          const attachmentDesc = readOptionalString(meta?.attachmentName) ?? b.caption ?? b.altText
          if (attachmentDesc && b.text.trim().length > 0 && meta?.isBinary !== true) {
            pushBodyBlock(b, b.text, 'body')
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'image_reference',
              reason: 'binary email attachment or inline media without searchable text',
              orderIndex: b.orderIndex,
              location: b.location
            })
          }
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: 'unexpected page boundary in email',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: 'unexpected sheet boundary in email',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: 'unexpected slide boundary in email',
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        unknown: (b) => {
          if (b.text && b.text.trim().length > 0) {
            pushBodyBlock(b, b.text, 'body')
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'unknown',
              reason: `unsupported MIME part or element: ${b.originalType}`,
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
        'The EML document contains no extractable textual email content to chunk.'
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
