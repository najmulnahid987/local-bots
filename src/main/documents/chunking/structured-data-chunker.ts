import { DocumentErrors } from '../document-errors'
import { type DocumentSettingsProvider, StaticDocumentSettingsProvider } from '../document-settings'
import type { UniversalCodeBlock, UniversalDocument, UniversalDocumentBlock } from '../model/types'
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
import { HeadingContextTracker } from './chunk-context-tracker'
import { chunkPipeTableBlock } from './structured-table-chunker'
import {
  buildBoundedContextHeader,
  chunkOversizedListBlock,
  extractCodeBody,
  resolveValidatedChunkingParams
} from './structured-block-helpers'

const STRUCTURED_DATA_FORMATS = ['json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'ini'] as const

interface BlockProvenance {
  readonly jsonPath?: string
  readonly recordIndex?: number
  readonly xpath?: string
  readonly xmlTag?: string
  readonly xmlNamespace?: string
  readonly configPath?: string
  readonly sectionName?: string
  readonly keyPath?: string
  readonly tablePath?: string
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readOptionalInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

function extractBlockProvenance(block: UniversalDocumentBlock): BlockProvenance {
  const meta = block.metadata as Record<string, unknown> | undefined
  const loc = block.location
  return {
    jsonPath: loc?.jsonPath ?? readOptionalString(meta?.jsonPath),
    recordIndex: loc?.recordIndex ?? readOptionalInt(meta?.recordIndex),
    xpath: loc?.xpath ?? readOptionalString(meta?.xpath),
    xmlTag: loc?.xmlTag ?? readOptionalString(meta?.xmlTag),
    xmlNamespace: loc?.xmlNamespace ?? readOptionalString(meta?.xmlNamespace),
    configPath: loc?.configPath ?? readOptionalString(meta?.configPath),
    sectionName: loc?.sectionName ?? readOptionalString(meta?.sectionName),
    keyPath: readOptionalString(meta?.keyPath),
    tablePath: readOptionalString(meta?.tablePath)
  }
}

function getBoundaryGroupKey(format: string, prov: BlockProvenance): string | undefined {
  if (format === 'yaml' || format === 'yml') {
    const rawPath = prov.sectionName ?? prov.configPath
    return rawPath ? rawPath.split('.')[0] : undefined
  }
  if (format === 'toml') {
    return prov.tablePath ?? prov.sectionName ?? prov.configPath?.split('.')[0]
  }
  if (format === 'ini') {
    return prov.sectionName ?? '__global__'
  }
  if (format === 'json') {
    if (!prov.jsonPath) return undefined
    const match = prov.jsonPath.match(/^(\$(?:\.[^.[\]]+|\[[^\]]+\])?)/)
    return match ? match[1] : prov.jsonPath
  }
  if (format === 'xml') {
    if (!prov.xpath) return undefined
    const segments = prov.xpath.split('/').filter(Boolean)
    return segments.slice(0, 2).join('/')
  }
  return undefined
}

/**
 * StructuredDataChunker implements format-aware chunking for pre-extracted
 * structured data (`json`, `jsonl`, `xml`) and configuration (`yaml`, `yml`, `toml`, `ini`)
 * UniversalDocuments without introducing parsing or runtime evaluation dependencies.
 *
 * Guarantees:
 * 1. Logical boundary preservation: Groups sibling items within sections/tables/XPath parents
 *    and flushes on container transitions.
 * 2. Record fidelity: Preserves JSONL `recordIndex` / `recordStart` / `recordEnd` ranges.
 * 3. Path & namespace context: Surfaces `jsonPath`, `xpath`/`xmlTag`/`xmlNamespace`,
 *    `configPath`, and `sectionName` in bounded context headers and metadata.
 * 4. Minified & oversized resilience: Splits huge values or single-line JSON at structural delimiters.
 */
export class StructuredDataChunker {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  public chunk(doc: UniversalDocument, options?: UniversalChunkingOptions): ChunkingResult {
    const { chunkerVersion, chunkTargetTokens, chunkOverlapTokens } =
      resolveValidatedChunkingParams(
        doc,
        STRUCTURED_DATA_FORMATS,
        this.settingsProvider,
        options,
        'StructuredDataChunker'
      )

    const activeFormat = doc.format
    const formatLabel = activeFormat.toUpperCase()
    const chunks: DocumentChunk[] = []
    const nonSearchableBlocks: NonSearchableBlockDisposition[] = []
    let currentIndex = 0
    let fallbackJsonlRecord = 1

    const headingTracker = new HeadingContextTracker()
    const maxContextTokens = Math.max(24, Math.floor(chunkTargetTokens * 0.45))

    interface PendingEntry {
      readonly block: UniversalDocumentBlock
      readonly bodyText: string
      readonly prov: BlockProvenance
      readonly groupKey?: string
    }

    let pendingEntries: PendingEntry[] = []
    let pendingBodyTokens = 0
    let activeGroupKey: string | undefined

    const buildHeaderForProvenance = (
      prov: BlockProvenance,
      recordRange?: { readonly start: number; readonly end: number }
    ): string => {
      const headingPath = headingTracker.getHeadingPath()
      const parts: Array<string | undefined> = [
        headingPath.length > 0 ? headingPath.join(' > ') : undefined
      ]

      if (activeFormat === 'jsonl' && recordRange) {
        parts.push(
          recordRange.start === recordRange.end
            ? `Record ${recordRange.start}`
            : `Records ${recordRange.start}-${recordRange.end}`
        )
      }
      if (prov.sectionName) parts.push(`Section: ${prov.sectionName}`)
      if (prov.tablePath && prov.tablePath !== prov.sectionName) {
        parts.push(`Table: ${prov.tablePath}`)
      }
      if (prov.configPath) parts.push(`Config: ${prov.configPath}`)
      if (prov.keyPath && prov.keyPath !== prov.configPath) {
        parts.push(`Key: ${prov.keyPath}`)
      }
      if (prov.jsonPath) parts.push(`Path: ${prov.jsonPath}`)
      if (prov.xpath) parts.push(`XPath: ${prov.xpath}`)
      if (prov.xmlTag) parts.push(`Tag: <${prov.xmlTag}>`)
      if (prov.xmlNamespace) parts.push(`NS: ${prov.xmlNamespace}`)

      return buildBoundedContextHeader(parts, maxContextTokens, formatLabel)
    }

    const flushPending = (): void => {
      if (pendingEntries.length === 0) return

      const firstProv = pendingEntries[0].prov
      const lastProv = pendingEntries[pendingEntries.length - 1].prov
      const recordNums = pendingEntries
        .map((e) => e.prov.recordIndex)
        .filter((n): n is number => n !== undefined)
      const recordRange =
        recordNums.length > 0
          ? { start: recordNums[0], end: recordNums[recordNums.length - 1] }
          : undefined

      const prefix = buildHeaderForProvenance(firstProv, recordRange)
      const bodyText = pendingEntries.map((e) => e.bodyText).join('\n\n')
      const content = prefix ? `${prefix}${bodyText}` : bodyText

      if (bodyText.trim().length > 0) {
        const headingPath = headingTracker.getHeadingPath()
        const sourceSpans: StructuredSourceSpan[] = pendingEntries.map((e) =>
          buildPrimarySourceSpan(e.block.id, e.block.text.length, 0, e.block.text.length, {
            jsonPath: e.prov.jsonPath,
            recordIndex: e.prov.recordIndex,
            xpath: e.prov.xpath,
            configPath: e.prov.configPath,
            sectionName: e.prov.sectionName
          })
        )

        const allCode = pendingEntries.every((e) => e.block.type === 'code')

        chunks.push({
          chunkIndex: currentIndex++,
          content,
          tokenCount: estimateTokenCount(content),
          pageNumber: null,
          metadata: {
            format: activeFormat,
            sourceBlockIds: pendingEntries.map((e) => e.block.id),
            primaryOrderIndexes: pendingEntries.map((e) => e.block.orderIndex),
            sourceSpans,
            contentRole: allCode ? 'code' : 'body',
            jsonPath: firstProv.jsonPath,
            recordIndex: recordNums.length === 1 ? recordNums[0] : firstProv.recordIndex,
            recordStart: recordRange?.start,
            recordEnd: recordRange?.end ?? lastProv.recordIndex,
            xpath: firstProv.xpath,
            xmlTag: firstProv.xmlTag,
            xmlNamespace: firstProv.xmlNamespace,
            configPath: firstProv.configPath,
            sectionName: firstProv.sectionName,
            keyPath: firstProv.keyPath,
            tablePath: firstProv.tablePath,
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: headingPath.length > 0 ? headingPath : null,
            headingContext: headingPath.length > 0 ? headingPath.join(' > ') : null,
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

    const emitSingleOversizedBlock = (
      block: UniversalDocumentBlock,
      rawBody: string,
      prov: BlockProvenance,
      contentRole: 'code' | 'body'
    ): void => {
      flushPending()
      const recordRange =
        prov.recordIndex !== undefined
          ? { start: prov.recordIndex, end: prov.recordIndex }
          : undefined
      const prefix = buildHeaderForProvenance(prov, recordRange)
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(chunkTargetTokens, prefix, 24)
      const overlap = Math.min(chunkOverlapTokens, Math.floor(effectiveTargetTokens / 3))
      const slices = chunkCodeBlockLines(rawBody, effectiveTargetTokens, overlap)

      const useExactOffsets = rawBody === block.text && slices.length > 0
      const intervals = useExactOffsets
        ? slices.map((s) => ({ startOffset: s.startIndex, endOffset: s.endIndex }))
        : partitionBlockTextOffsets(
            block.text.length,
            slices.map((s) => Math.max(1, s.content.length))
          )

      const headingPath = headingTracker.getHeadingPath()
      const language =
        block.type === 'code' ? (block as UniversalCodeBlock).language || activeFormat : undefined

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
            format: activeFormat,
            sourceBlockIds: [block.id],
            primaryOrderIndexes: [block.orderIndex],
            sourceSpans: [
              buildPrimarySourceSpan(block.id, block.text.length, iv.startOffset, iv.endOffset, {
                jsonPath: prov.jsonPath,
                recordIndex: prov.recordIndex,
                xpath: prov.xpath,
                configPath: prov.configPath,
                sectionName: prov.sectionName
              })
            ],
            contentRole,
            language,
            isOversized: slices.length > 1 || undefined,
            jsonPath: prov.jsonPath,
            recordIndex: prov.recordIndex,
            recordStart: recordRange?.start,
            recordEnd: recordRange?.end,
            xpath: prov.xpath,
            xmlTag: prov.xmlTag,
            xmlNamespace: prov.xmlNamespace,
            configPath: prov.configPath,
            sectionName: prov.sectionName,
            keyPath: prov.keyPath,
            tablePath: prov.tablePath,
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: headingPath.length > 0 ? headingPath : null,
            headingContext: headingPath.length > 0 ? headingPath.join(' > ') : null,
            contextPrefix: prefix || undefined,
            isContextual: prefix ? true : undefined,
            chunkingStrategy: 'format-aware-universal-v1',
            sourceLocation: block.location
          },
          chunkerVersion
        })
      }
    }

    const handleStructuredBlock = (
      block: UniversalDocumentBlock,
      rawBody: string,
      contentRole: 'code' | 'body'
    ): void => {
      let prov = extractBlockProvenance(block)
      if (activeFormat === 'jsonl' && prov.recordIndex === undefined) {
        prov = { ...prov, recordIndex: fallbackJsonlRecord++ }
      } else if (activeFormat === 'jsonl' && prov.recordIndex !== undefined) {
        fallbackJsonlRecord = Math.max(fallbackJsonlRecord, prov.recordIndex + 1)
      }

      const groupKey = getBoundaryGroupKey(activeFormat, prov)
      const recordRange =
        prov.recordIndex !== undefined
          ? { start: prov.recordIndex, end: prov.recordIndex }
          : undefined
      const tentativePrefix = buildHeaderForProvenance(prov, recordRange)
      const { effectiveTargetTokens } = resolveEffectiveTokenBudget(
        chunkTargetTokens,
        tentativePrefix,
        24
      )

      const bodyTokens = estimateTokenCount(rawBody)
      if (bodyTokens > effectiveTargetTokens) {
        emitSingleOversizedBlock(block, rawBody, prov, contentRole)
        activeGroupKey = groupKey
        return
      }

      if (
        pendingEntries.length > 0 &&
        groupKey !== undefined &&
        activeGroupKey !== undefined &&
        groupKey !== activeGroupKey
      ) {
        flushPending()
      }

      if (pendingEntries.length > 0) {
        const activePrefix = buildHeaderForProvenance(pendingEntries[0].prov, {
          start: pendingEntries[0].prov.recordIndex ?? 1,
          end: prov.recordIndex ?? pendingEntries[0].prov.recordIndex ?? 1
        })
        const { effectiveTargetTokens: activeBudget } = resolveEffectiveTokenBudget(
          chunkTargetTokens,
          activePrefix,
          24
        )
        if (pendingBodyTokens + bodyTokens + 1 > activeBudget) {
          flushPending()
        }
      }

      pendingEntries.push({
        block,
        bodyText: rawBody,
        prov,
        groupKey
      })
      pendingBodyTokens += bodyTokens + (pendingEntries.length > 1 ? 1 : 0)
      activeGroupKey = groupKey
    }

    for (const block of doc.blocks) {
      matchUniversalBlock(block, {
        heading: (b) => {
          const trimmed = b.text.trim()
          if (trimmed.length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'heading',
              reason: `empty heading in ${formatLabel}`,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          flushPending()
          headingTracker.pushHeading(b.level, trimmed, b.headingPath)
          const prov = extractBlockProvenance(b)
          pendingEntries.push({
            block: b,
            bodyText: b.text,
            prov,
            groupKey: getBoundaryGroupKey(activeFormat, prov)
          })
          pendingBodyTokens += estimateTokenCount(b.text)
        },
        paragraph: (b) => {
          if (b.text.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'paragraph',
              reason: `empty paragraph in ${formatLabel}`,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          handleStructuredBlock(b, b.text, 'body')
        },
        code: (b) => {
          const body = extractCodeBody(b)
          if (body.trim().length === 0 && b.text.trim().length === 0) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'code',
              reason: `empty ${formatLabel} block`,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          handleStructuredBlock(b, body.length > 0 ? body : b.text, 'code')
        },
        table: (b) => {
          flushPending()
          const prov = extractBlockProvenance(b)
          const prefix = buildHeaderForProvenance(prov)
          const headingPath = headingTracker.getHeadingPath()
          const tableRes = chunkPipeTableBlock({
            table: b,
            format: activeFormat,
            chunkTargetTokens,
            chunkOverlapTokens,
            startChunkIndex: currentIndex,
            chunkerVersion,
            contextPrefix: prefix,
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: headingPath.length > 0 ? headingPath : null,
            headingContext: headingPath.length > 0 ? headingPath.join(' > ') : null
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
          for (const tChunk of tableRes.chunks) {
            chunks.push({
              ...tChunk,
              metadata: {
                ...tChunk.metadata,
                ...(prov.jsonPath !== undefined ? { jsonPath: prov.jsonPath } : {}),
                ...(prov.recordIndex !== undefined ? { recordIndex: prov.recordIndex } : {}),
                ...(prov.xpath !== undefined ? { xpath: prov.xpath } : {}),
                ...(prov.xmlTag !== undefined ? { xmlTag: prov.xmlTag } : {}),
                ...(prov.xmlNamespace !== undefined ? { xmlNamespace: prov.xmlNamespace } : {}),
                ...(prov.configPath !== undefined ? { configPath: prov.configPath } : {}),
                ...(prov.sectionName !== undefined ? { sectionName: prov.sectionName } : {}),
                ...(prov.keyPath !== undefined ? { keyPath: prov.keyPath } : {}),
                ...(prov.tablePath !== undefined ? { tablePath: prov.tablePath } : {}),
                ...(b.location !== undefined ? { sourceLocation: b.location } : {})
              }
            })
          }
          currentIndex = tableRes.nextChunkIndex
        },
        list: (b) => {
          flushPending()
          const prov = extractBlockProvenance(b)
          const prefix = buildHeaderForProvenance(prov)
          const headingPath = headingTracker.getHeadingPath()
          const listRes = chunkOversizedListBlock({
            list: b,
            format: activeFormat,
            chunkTargetTokens,
            chunkOverlapTokens,
            startChunkIndex: currentIndex,
            chunkerVersion,
            supportTaskCheckboxes: false,
            contextPrefix: prefix,
            heading: headingTracker.getCurrentHeading() ?? null,
            headingLevel: headingTracker.getCurrentLevel() ?? null,
            headingPath: headingPath.length > 0 ? headingPath : null,
            headingContext: headingPath.length > 0 ? pathOrNull(headingPath) : null
          })
          if (listRes.emptyReason) {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'list',
              reason: listRes.emptyReason,
              orderIndex: b.orderIndex,
              location: b.location
            })
            return
          }
          chunks.push(...listRes.chunks)
          currentIndex = listRes.nextChunkIndex
        },
        page_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'page_boundary',
            reason: `unexpected page boundary in ${formatLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        sheet_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'sheet_boundary',
            reason: `unexpected sheet boundary in ${formatLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        slide_boundary: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'slide_boundary',
            reason: `unexpected slide boundary in ${formatLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        image_reference: (b) => {
          nonSearchableBlocks.push({
            blockId: b.id,
            blockType: 'image_reference',
            reason: `non-textual reference in ${formatLabel}`,
            orderIndex: b.orderIndex,
            location: b.location
          })
        },
        unknown: (b) => {
          if (b.text && b.text.trim().length > 0) {
            handleStructuredBlock(b, b.text, 'body')
          } else {
            nonSearchableBlocks.push({
              blockId: b.id,
              blockType: 'unknown',
              reason: `empty unsupported element in ${formatLabel}`,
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
        `The ${formatLabel} document contains no extractable structured content to chunk.`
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

function pathOrNull(path: string[]): string | null {
  return path.length > 0 ? path.join(' > ') : null
}
