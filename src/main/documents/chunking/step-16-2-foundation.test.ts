import { describe, it, expect } from 'vitest'
import { UniversalDocumentChunker } from './universal-document-chunker'
import { ChunkCoverageEvaluator } from '../validation/chunk-coverage-evaluator'
import { estimateTokenCount } from './token-estimator'
import {
  chunkCodeBlockLines,
  chunkTextSlice,
  partitionBlockTextOffsets,
  resolveEffectiveTokenBudget
} from './chunking-utils'
import { HeadingContextTracker } from './chunk-context-tracker'
import { chunkPipeTableBlock } from './structured-table-chunker'
import { DEFAULT_DOCUMENT_SETTINGS, StaticDocumentSettingsProvider } from '../document-settings'
import {
  deserializeUniversalDocument,
  serializeUniversalDocument,
  validateUniversalDocument
} from '../model'
import type { UniversalDocument, UniversalDocumentBlock } from '../model/types'
import type { StructuredSourceSpan } from './types'

function asBlockIds(meta: Record<string, unknown> | undefined): string[] {
  return Array.isArray(meta?.sourceBlockIds) ? (meta.sourceBlockIds as string[]) : []
}

function asSpans(meta: Record<string, unknown> | undefined): StructuredSourceSpan[] {
  return Array.isArray(meta?.sourceSpans) ? (meta.sourceSpans as StructuredSourceSpan[]) : []
}

function buildBaseDoc(
  format: UniversalDocument['format'],
  blocks: UniversalDocumentBlock[],
  originalFileName = `synthetic.${format}`
): UniversalDocument {
  return {
    id: `doc-${format}-16-2`,
    format,
    originalFileName,
    extractedAt: 1700000000000,
    text: blocks.map((b) => b.text).join('\n\n'),
    blocks,
    warnings: [],
    extractor: {
      id: 'step-16-2-synthetic',
      name: 'Step16_2Synthetic',
      version: '1.0.0'
    },
    quality: {
      fidelity: 'high',
      isLossy: false,
      isOcr: false
    },
    metadata: {}
  }
}

describe('Phase 16 Step 16.2 — Universal Document & Chunking Foundation', () => {
  const coverageEvaluator = new ChunkCoverageEvaluator()

  describe('1. Source-Span & ChunkCoverageEvaluator Invariants Across Existing 7 Formats', () => {
    it('maintains valid spans and 100% primary coverage for TXT with tables, oversized code, and long lists', () => {
      const longCode = Array.from(
        { length: 28 },
        (_, i) => `function computeItem_${i}(value: number): number { return value * ${i + 1}; }`
      ).join('\n')
      const tableText = [
        '| Endpoint | Method | LatencyMs |',
        '| --- | --- | --- |',
        ...Array.from({ length: 14 }, (_, i) => `| /api/v1/resource/${i} | GET | ${10 + i} |`)
      ].join('\n')

      const doc = buildBaseDoc('txt', [
        {
          id: 'txt-p1',
          type: 'paragraph',
          orderIndex: 0,
          text: 'Plain prose paragraph introducing system diagnostics.',
          location: { lineStart: 1, lineEnd: 1 }
        },
        {
          id: 'txt-tbl',
          type: 'table',
          orderIndex: 1,
          text: tableText,
          headers: ['Endpoint', 'Method', 'LatencyMs'],
          rows: Array.from({ length: 14 }, (_, i) => [
            `/api/v1/resource/${i}`,
            'GET',
            String(10 + i)
          ]),
          rowCount: 14,
          columnCount: 3,
          location: { lineStart: 3, lineEnd: 18 }
        },
        {
          id: 'txt-code',
          type: 'code',
          orderIndex: 2,
          text: longCode,
          code: longCode,
          language: 'typescript',
          location: { lineStart: 20, lineEnd: 48 }
        },
        {
          id: 'txt-list',
          type: 'list',
          orderIndex: 3,
          ordered: true,
          text: 'Check logs\nVerify permissions\nInspect database indexes',
          items: [
            { text: 'Check logs', depth: 0, orderIndex: 0, itemNumber: 1 },
            { text: 'Verify permissions', depth: 0, orderIndex: 1, itemNumber: 2 },
            { text: 'Inspect database indexes', depth: 0, orderIndex: 2, itemNumber: 3 }
          ],
          location: { lineStart: 50, lineEnd: 52 }
        },
        {
          id: 'txt-img',
          type: 'image_reference',
          orderIndex: 4,
          elementType: 'image',
          extractionStatus: 'skipped',
          text: 'Architecture flowchart diagram',
          altText: 'Architecture flowchart diagram',
          caption: 'Architecture flowchart diagram',
          location: { lineStart: 54, lineEnd: 54 }
        },
        {
          id: 'txt-unk',
          type: 'unknown',
          orderIndex: 5,
          originalType: 'custom-note',
          text: 'Supplemental text inside custom block.',
          location: { lineStart: 56, lineEnd: 56 }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 120, chunkOverlapTokens: 16 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)
    })

    it('maintains valid spans and 100% coverage for Markdown including quotes, oversized code, long lists, tables, and image captions', () => {
      const longSingleLineMinified = `{"payload":[${Array.from({ length: 30 }, (_, i) => `"item_${i}_value_with_data"`).join(',')}]}`
      const doc = buildBaseDoc('md', [
        {
          id: 'md-h1',
          type: 'heading',
          orderIndex: 0,
          text: 'Service Specification',
          level: 1,
          headingPath: ['Service Specification'],
          location: { lineStart: 1, lineEnd: 1 }
        },
        {
          id: 'md-quote',
          type: 'paragraph',
          orderIndex: 1,
          text: 'Important callout explaining strict isolation boundaries.',
          isQuote: true,
          location: { lineStart: 3, lineEnd: 3 }
        },
        {
          id: 'md-list',
          type: 'list',
          orderIndex: 2,
          ordered: false,
          text: Array.from(
            { length: 18 },
            (_, i) => `Requirement step number ${i + 1} with validation rule`
          ).join('\n'),
          items: Array.from({ length: 18 }, (_, i) => ({
            text: `Requirement step number ${i + 1} with validation rule`,
            depth: 0,
            orderIndex: i
          })),
          location: { lineStart: 5, lineEnd: 22 }
        },
        {
          id: 'md-code',
          type: 'code',
          orderIndex: 3,
          text: longSingleLineMinified,
          code: longSingleLineMinified,
          language: 'json',
          location: { lineStart: 24, lineEnd: 24 }
        },
        {
          id: 'md-tbl',
          type: 'table',
          orderIndex: 4,
          text: '| Component | Owner | Status |\n| --- | --- | --- |\n| Chunker | Core | Ready |\n| Validator | Core | Ready |',
          headers: ['Component', 'Owner', 'Status'],
          rows: [
            ['Chunker', 'Core', 'Ready'],
            ['Validator', 'Core', 'Ready']
          ],
          rowCount: 2,
          columnCount: 3,
          location: { lineStart: 26, lineEnd: 29 }
        },
        {
          id: 'md-img',
          type: 'image_reference',
          orderIndex: 5,
          elementType: 'diagram',
          extractionStatus: 'skipped',
          text: 'Sequence flow diagram',
          altText: 'Sequence flow diagram',
          caption: 'Sequence flow diagram',
          location: { lineStart: 31, lineEnd: 31 }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 100, chunkOverlapTokens: 12 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)

      const quoteChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('md-quote'))
      expect(quoteChunk?.content).toContain(
        '> Important callout explaining strict isolation boundaries.'
      )
      const codeChunks = result.chunks.filter((c) => asBlockIds(c.metadata).includes('md-code'))
      expect(codeChunks.length).toBeGreaterThan(1)
    })

    it('maintains valid spans and 100% coverage for PDF tables, code blocks, images, and paragraphs', () => {
      const sqlText = 'SELECT quarter, SUM(amount) FROM ledger GROUP BY quarter;'
      const doc = buildBaseDoc('pdf', [
        {
          id: 'pdf-pg1',
          type: 'page_boundary',
          orderIndex: 0,
          text: 'Page 1',
          pageNumber: 1,
          location: { pageNumber: 1 }
        },
        {
          id: 'pdf-p1',
          type: 'paragraph',
          orderIndex: 1,
          text: 'Quarterly revenue increased by eighteen percent across domestic subscriptions.',
          location: { pageNumber: 1, lineStart: 2, lineEnd: 3 }
        },
        {
          id: 'pdf-tbl',
          type: 'table',
          orderIndex: 2,
          text: '| Quarter | Revenue |\n| --- | --- |\n| Q1 | $1.1M |\n| Q2 | $1.3M |\n| Q3 | $1.5M |',
          headers: ['Quarter', 'Revenue'],
          rows: [
            ['Q1', '$1.1M'],
            ['Q2', '$1.3M'],
            ['Q3', '$1.5M']
          ],
          rowCount: 3,
          columnCount: 2,
          location: { pageNumber: 1, lineStart: 5, lineEnd: 9 }
        },
        {
          id: 'pdf-code',
          type: 'code',
          orderIndex: 3,
          text: sqlText,
          code: sqlText,
          language: 'sql',
          location: { pageNumber: 1, lineStart: 11, lineEnd: 11 }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 100, chunkOverlapTokens: 12 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)
    })

    it('maintains valid spans and 100% coverage for DOCX including ancillary footnotes, code, oversized lists, and tables', () => {
      const codeBody = Array.from(
        { length: 14 },
        (_, i) => `const rule${i} = "${i}_enforced";`
      ).join('\n')
      const doc = buildBaseDoc('docx', [
        {
          id: 'docx-h1',
          type: 'heading',
          orderIndex: 0,
          text: 'Policy Handbook',
          level: 1,
          headingPath: ['Policy Handbook'],
          location: { lineStart: 1, lineEnd: 1 }
        },
        {
          id: 'docx-fn',
          type: 'paragraph',
          orderIndex: 1,
          text: 'Retention period is seven years.',
          metadata: { isFootnote: true, footnoteId: '1', noteId: '1' },
          location: { lineStart: 2, lineEnd: 2 }
        },
        {
          id: 'docx-list',
          type: 'list',
          orderIndex: 2,
          ordered: true,
          text: Array.from(
            { length: 16 },
            (_, i) => `Compliance clause ${i + 1} applies globally`
          ).join('\n'),
          items: Array.from({ length: 16 }, (_, i) => ({
            text: `Compliance clause ${i + 1} applies globally`,
            depth: 0,
            orderIndex: i,
            itemNumber: i + 1
          })),
          location: { lineStart: 4, lineEnd: 19 }
        },
        {
          id: 'docx-code',
          type: 'code',
          orderIndex: 3,
          text: codeBody,
          code: codeBody,
          language: 'typescript',
          location: { lineStart: 21, lineEnd: 34 }
        },
        {
          id: 'docx-tbl',
          type: 'table',
          orderIndex: 4,
          text: '| Control | Frequency |\n| --- | --- |\n| Audit | Annual |\n| Review | Quarterly |',
          headers: ['Control', 'Frequency'],
          rows: [
            ['Audit', 'Annual'],
            ['Review', 'Quarterly']
          ],
          rowCount: 2,
          columnCount: 2,
          location: { lineStart: 36, lineEnd: 39 }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 100, chunkOverlapTokens: 12 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)

      const fnChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('docx-fn'))
      expect(fnChunk?.content).toContain('[Footnote 1]')
      expect(asSpans(fnChunk?.metadata)[0]?.endOffset).toBe(
        'Retention period is seven years.'.length
      )
    })

    it('maintains valid spans and 100% coverage for CSV (with known headerState and wide rows)', () => {
      const longCell = 'x_'.repeat(160)
      const csvRows = [
        ['Alice', 'Engineering', 'Active'],
        ['Bob', longCell, 'Pending'],
        ...Array.from({ length: 10 }, (_, i) => [`User_${i}`, `Dept_${i}`, 'Active'])
      ]
      const rawText = ['Name,Department,Status', ...csvRows.map((r) => r.join(','))].join('\n')

      const doc = buildBaseDoc('csv', [
        {
          id: 'csv-tbl',
          type: 'table',
          orderIndex: 0,
          text: rawText,
          headers: ['Name', 'Department', 'Status'],
          rows: csvRows,
          rowCount: csvRows.length,
          columnCount: 3,
          metadata: { headerState: 'known', hasHeader: true },
          location: { lineStart: 1, lineEnd: csvRows.length + 1 }
        },
        {
          id: 'csv-note',
          type: 'paragraph',
          orderIndex: 1,
          text: 'Trailing summary note after CSV table.',
          location: { lineStart: csvRows.length + 3, lineEnd: csvRows.length + 3 }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 110, chunkOverlapTokens: 12 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)
      expect(result.chunks.some((c) => c.content.includes('Headers | Col 1: Name'))).toBe(true)
      expect(result.chunks.some((c) => c.metadata?.isWideRowPart === true)).toBe(true)
    })

    it('maintains valid spans and 100% coverage for XLSX with wide rows and paragraph blocks', () => {
      const wideCellValue = 'metric_entry_'.repeat(35)
      const rows = Array.from({ length: 12 }, (_, r) =>
        r === 2 ? [`Row_${r}`, wideCellValue, 'OK'] : [`Row_${r}`, `Val_${r}`, 'OK']
      )
      const doc = buildBaseDoc('xlsx', [
        {
          id: 'xlsx-sheet1',
          type: 'sheet_boundary',
          orderIndex: 0,
          text: 'Sheet: Metrics',
          sheetName: 'Metrics',
          sheetIndex: 0,
          location: { sheetName: 'Metrics' }
        },
        {
          id: 'xlsx-tbl',
          type: 'table',
          orderIndex: 1,
          text: rows.map((r) => r.join('\t')).join('\n'),
          sheetName: 'Metrics',
          sheetIndex: 0,
          headers: ['Key', 'Details', 'Status'],
          rows,
          rowCount: rows.length,
          columnCount: 3,
          location: { sheetName: 'Metrics' }
        },
        {
          id: 'xlsx-note',
          type: 'paragraph',
          orderIndex: 2,
          text: 'Worksheet annotation text for audit log.',
          location: { sheetName: 'Metrics' }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 110, chunkOverlapTokens: 12 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)
      expect(result.chunks.some((c) => c.metadata?.isWideRowPart === true)).toBe(true)
    })

    it('maintains valid spans and 100% coverage for PPTX oversized slides with non-repeated primary spans', () => {
      const longPara1 = Array.from(
        { length: 16 },
        (_, i) => `Slide bullet insight #${i + 1} with quarterly detail.`
      ).join(' ')
      const longPara2 = Array.from(
        { length: 16 },
        (_, i) => `Action plan item #${i + 1} with owner milestone.`
      ).join(' ')

      const doc = buildBaseDoc('pptx', [
        {
          id: 'pptx-s1',
          type: 'slide_boundary',
          orderIndex: 0,
          text: 'Slide 1: Strategy',
          slideNumber: 1,
          slideTitle: 'Strategy',
          location: { slideNumber: 1, slideTitle: 'Strategy' }
        },
        {
          id: 'pptx-p1',
          type: 'paragraph',
          orderIndex: 1,
          text: longPara1,
          location: { slideNumber: 1 }
        },
        {
          id: 'pptx-p2',
          type: 'paragraph',
          orderIndex: 2,
          text: longPara2,
          location: { slideNumber: 1 }
        }
      ])

      const chunker = new UniversalDocumentChunker()
      const result = chunker.chunk(doc, { chunkTargetTokens: 100, chunkOverlapTokens: 10 })
      const coverage = coverageEvaluator.evaluate(doc, result)

      expect(result.chunks.length).toBeGreaterThan(1)
      expect(coverage.status).toBe('complete')
      expect(coverage.invalidSpanCount).toBe(0)
      expect(coverage.outOfBoundsSpanCount).toBe(0)
      expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)

      for (const chunk of result.chunks) {
        const primarySpans = asSpans(chunk.metadata).filter((s) => s.isPrimary !== false)
        expect(primarySpans.some((s) => s.isRepeatedOverlap === true)).toBe(false)
      }
    })
  })

  describe('2. Shared Chunking Utilities (Single-Line, Context Budget, Structured Tables, Surrogate Safety)', () => {
    it('splits single-line minified JSON/log strings without infinite loops and enforces token budget', () => {
      const minified = Array.from({ length: 120 }, (_, i) => `"k${i}":${i}`).join(',')
      const slices = chunkTextSlice(`{${minified}}`, 64, 8)

      expect(slices.length).toBeGreaterThan(3)
      for (const slice of slices) {
        expect(estimateTokenCount(slice.content)).toBeLessThanOrEqual(64)
        expect(slice.endIndex).toBeGreaterThan(slice.startIndex)
      }
      expect(slices[0].startIndex).toBe(0)
      expect(slices[slices.length - 1].endIndex).toBe(`{${minified}}`.length)
    })

    it('never splits UTF-16 surrogate pairs in emoji or non-ASCII dense text', () => {
      const emojis = '🚀🔥💻🧪📄'.repeat(40)
      const slices = chunkTextSlice(emojis, 32, 4)

      expect(slices.length).toBeGreaterThan(1)
      for (const slice of slices) {
        expect(estimateTokenCount(slice.content)).toBeLessThanOrEqual(32)
        expect(() => encodeURIComponent(slice.content)).not.toThrow()
      }
    })

    it('bounds long single-line code statements in chunkCodeBlockLines', () => {
      const singleHugeStatement = `const bigMap = { ${Array.from({ length: 80 }, (_, i) => `prop_${i}: "val_${i}"`).join(', ')} };`
      const slices = chunkCodeBlockLines(singleHugeStatement, 48, 0)

      expect(slices.length).toBeGreaterThan(2)
      expect(slices.map((s) => s.content).join('')).toContain('prop_79')
      expect(slices[0].startIndex).toBe(0)
      expect(slices[slices.length - 1].endIndex).toBe(singleHugeStatement.length)
      for (const slice of slices) {
        expect(estimateTokenCount(slice.content)).toBeLessThanOrEqual(48)
      }
    })

    it('deducts context prefix tokens via resolveEffectiveTokenBudget & HeadingContextTracker.getBoundedContextPrefix', () => {
      const tracker = new HeadingContextTracker()
      tracker.pushHeading(1, 'Enterprise Architecture Documentation Volume One')
      tracker.pushHeading(2, 'Distributed Storage Subsystem Design and Failover')
      tracker.pushHeading(3, 'Write-Ahead Log Checkpointing')

      const bounded = tracker.getBoundedContextPrefix(18)
      expect(bounded.length).toBeGreaterThan(0)
      expect(bounded).toContain('Write-Ahead Log Checkpointing')
      expect(estimateTokenCount(bounded)).toBeLessThanOrEqual(18)

      const resolved = resolveEffectiveTokenBudget(80, bounded, 24)
      expect(resolved.effectiveTargetTokens).toBeLessThanOrEqual(80)
      expect(resolved.effectiveTargetTokens).toBeGreaterThanOrEqual(24)
    })

    it('chunks pipe tables via chunkPipeTableBlock with repeated headers, wide cells, and exact sourceSpans', () => {
      const block = {
        id: 'tbl-shared-1',
        type: 'table' as const,
        orderIndex: 0,
        text:
          '| ColumnA | ColumnB |\n| --- | --- |\n| Alpha | ' +
          'long_cell_value_'.repeat(30) +
          ' |\n| Beta | short |',
        headers: ['ColumnA', 'ColumnB'],
        rows: [
          ['Alpha', 'long_cell_value_'.repeat(30)],
          ['Beta', 'short']
        ],
        rowCount: 2,
        columnCount: 2
      }

      const { chunks } = chunkPipeTableBlock({
        table: block,
        format: 'md',
        chunkTargetTokens: 65,
        chunkOverlapTokens: 0,
        chunkerVersion: '1.0.0',
        startChunkIndex: 0,
        contextPrefix: '[Section: Data Dictionary]'
      })

      expect(chunks.length).toBeGreaterThanOrEqual(2)
      for (const c of chunks) {
        expect(asSpans(c.metadata).length).toBeGreaterThan(0)
        expect(asBlockIds(c.metadata)).toEqual(['tbl-shared-1'])
      }
      const primarySpans = chunks.flatMap((c) =>
        asSpans(c.metadata).filter((s) => s.isPrimary !== false)
      )
      expect(primarySpans[0].startOffset).toBe(0)
      expect(primarySpans[primarySpans.length - 1].endOffset).toBe(block.text.length)
    })

    it('partitions block offsets deterministically without gaps', () => {
      const parts = partitionBlockTextOffsets(103, [1, 3, 2])
      expect(parts).toHaveLength(3)
      expect(parts[0].startOffset).toBe(0)
      expect(parts[0].endOffset).toBe(parts[1].startOffset)
      expect(parts[1].endOffset).toBe(parts[2].startOffset)
      expect(parts[2].endOffset).toBe(103)
    })
  })

  describe('3. Chunker Version Configuration Propagation', () => {
    it('honors configured settings.chunkerVersion across all 7 existing format chunkers', () => {
      const customVersion = '16.2.0-custom'
      const settingsProvider = new StaticDocumentSettingsProvider({
        ...DEFAULT_DOCUMENT_SETTINGS,
        chunkerVersion: customVersion
      })
      const chunker = new UniversalDocumentChunker(settingsProvider)

      const formatSamples: Array<{
        format: UniversalDocument['format']
        blocks: UniversalDocumentBlock[]
      }> = [
        {
          format: 'txt',
          blocks: [{ id: 'b1', type: 'paragraph', orderIndex: 0, text: 'Plain text content.' }]
        },
        {
          format: 'md',
          blocks: [{ id: 'b1', type: 'paragraph', orderIndex: 0, text: 'Markdown paragraph.' }]
        },
        {
          format: 'pdf',
          blocks: [{ id: 'b1', type: 'paragraph', orderIndex: 0, text: 'PDF page paragraph.' }]
        },
        {
          format: 'docx',
          blocks: [{ id: 'b1', type: 'paragraph', orderIndex: 0, text: 'DOCX document paragraph.' }]
        },
        {
          format: 'csv',
          blocks: [
            {
              id: 'b1',
              type: 'table',
              orderIndex: 0,
              text: 'A,B\n1,2',
              headers: ['A', 'B'],
              rows: [['1', '2']],
              rowCount: 1,
              columnCount: 2,
              metadata: { headerState: 'known', hasHeader: true }
            }
          ]
        },
        {
          format: 'xlsx',
          blocks: [
            {
              id: 'b1',
              type: 'table',
              orderIndex: 0,
              text: '1\t2',
              sheetName: 'Sheet1',
              sheetIndex: 0,
              headers: ['A', 'B'],
              rows: [['1', '2']],
              rowCount: 1,
              columnCount: 2
            }
          ]
        },
        {
          format: 'pptx',
          blocks: [
            {
              id: 'b0',
              type: 'slide_boundary',
              orderIndex: 0,
              text: 'Slide 1',
              slideNumber: 1,
              slideTitle: 'Intro'
            },
            { id: 'b1', type: 'paragraph', orderIndex: 1, text: 'Slide body text.' }
          ]
        }
      ]

      for (const sample of formatSamples) {
        const doc = buildBaseDoc(sample.format, sample.blocks)
        const result = chunker.chunk(doc)
        expect(result.chunkerVersion).toBe(customVersion)
        for (const chunk of result.chunks) {
          expect(chunk.chunkerVersion).toBe(customVersion)
        }
      }
    })
  })

  describe('4. Synthetic Model-Level Contract Fixtures for Priority 1 Categories', () => {
    const priority1ModelFixtures: Array<{ label: string; doc: UniversalDocument }> = [
      {
        label: 'HTML semantic structure',
        doc: buildBaseDoc(
          'md',
          [
            {
              id: 'html-h1',
              type: 'heading',
              orderIndex: 0,
              text: 'Service Portal',
              level: 1,
              headingPath: ['Service Portal'],
              location: { htmlTag: 'h1', htmlElementId: 'portal-title', semanticRole: 'banner' }
            },
            {
              id: 'html-list',
              type: 'list',
              orderIndex: 1,
              ordered: false,
              text: 'Auth\nBilling',
              items: [
                { text: 'Auth', depth: 0, orderIndex: 0 },
                { text: 'Billing', depth: 0, orderIndex: 1 }
              ],
              location: { htmlTag: 'ul', semanticRole: 'navigation' }
            },
            {
              id: 'html-tbl',
              type: 'table',
              orderIndex: 2,
              text: '| Route | SLA |\n| /health | 99.9% |',
              headers: ['Route', 'SLA'],
              rows: [['/health', '99.9%']],
              rowCount: 1,
              columnCount: 2,
              location: { htmlTag: 'table', htmlElementId: 'sla-table' }
            }
          ],
          'Service Portal.html'
        )
      },
      {
        label: 'JSON & JSONL structured records',
        doc: buildBaseDoc(
          'txt',
          [
            {
              id: 'json-rec1',
              type: 'code',
              orderIndex: 0,
              text: '{"id":1,"nested":{"enabled":true,"tags":["local","byok"]}}',
              code: '{"id":1,"nested":{"enabled":true,"tags":["local","byok"]}}',
              language: 'json',
              location: { jsonPath: '$[0]', recordIndex: 1 }
            },
            {
              id: 'json-rec2',
              type: 'code',
              orderIndex: 1,
              text: '{"id":2,"nested":{"enabled":false,"tags":[]}}',
              code: '{"id":2,"nested":{"enabled":false,"tags":[]}}',
              language: 'json',
              location: { jsonPath: '$[1]', recordIndex: 2 }
            }
          ],
          'events.jsonl'
        )
      },
      {
        label: 'XML namespaced elements & attributes',
        doc: buildBaseDoc(
          'txt',
          [
            {
              id: 'xml-el1',
              type: 'code',
              orderIndex: 0,
              text: '<cfg:service name="orbit" retries="3"/>',
              code: '<cfg:service name="orbit" retries="3"/>',
              language: 'xml',
              location: {
                xpath: '/cfg:root/cfg:service[1]',
                xmlTag: 'cfg:service',
                xmlNamespace: 'urn:orbit:config'
              }
            }
          ],
          'manifest.xml'
        )
      },
      {
        label: 'YAML / TOML / INI configuration paths',
        doc: buildBaseDoc(
          'txt',
          [
            {
              id: 'yaml-1',
              type: 'code',
              orderIndex: 0,
              text: 'storage:\n  wal: true',
              code: 'storage:\n  wal: true',
              language: 'yaml',
              location: { configPath: 'storage.wal' }
            },
            {
              id: 'toml-1',
              type: 'code',
              orderIndex: 1,
              text: '[worker]\ntimeout_ms = 30000',
              code: '[worker]\ntimeout_ms = 30000',
              language: 'toml',
              location: { sectionName: 'worker', configPath: 'worker.timeout_ms' }
            },
            {
              id: 'ini-1',
              type: 'code',
              orderIndex: 2,
              text: '[logging]\nlevel=info',
              code: '[logging]\nlevel=info',
              language: 'ini',
              location: { sectionName: 'logging', configPath: 'logging.level' }
            }
          ],
          'settings.yaml'
        )
      },
      {
        label: 'TSV tabular data',
        doc: buildBaseDoc(
          'csv',
          [
            {
              id: 'tsv-1',
              type: 'table',
              orderIndex: 0,
              text: 'id\tname\tnotes\n1\tAlpha\tReady\n2\tBeta\t',
              headers: ['id', 'name', 'notes'],
              rows: [
                ['1', 'Alpha', 'Ready'],
                ['2', 'Beta', '']
              ],
              rowCount: 2,
              columnCount: 3,
              metadata: { delimiter: '\t', headerState: 'known', hasHeader: true }
            }
          ],
          'dataset.tsv'
        )
      },
      {
        label: 'Source code & SQL symbols',
        doc: buildBaseDoc(
          'txt',
          [
            {
              id: 'code-fn',
              type: 'code',
              orderIndex: 0,
              text: 'class Indexer { async rebuild(): Promise<void> {} }',
              code: 'class Indexer { async rebuild(): Promise<void> {} }',
              language: 'typescript',
              location: {
                symbolName: 'rebuild',
                symbolKind: 'method',
                scopePath: 'Indexer.rebuild',
                declarationLineStart: 12,
                declarationLineEnd: 28
              }
            },
            {
              id: 'sql-stmt',
              type: 'code',
              orderIndex: 1,
              text: 'CREATE TABLE IF NOT EXISTS chunks (id TEXT PRIMARY KEY);',
              code: 'CREATE TABLE IF NOT EXISTS chunks (id TEXT PRIMARY KEY);',
              language: 'sql',
              location: {
                symbolName: 'chunks',
                symbolKind: 'table',
                declarationLineStart: 1,
                declarationLineEnd: 1
              }
            }
          ],
          'schema.sql'
        )
      },
      {
        label: 'Structured logs with stack traces',
        doc: buildBaseDoc(
          'txt',
          [
            {
              id: 'log-ev1',
              type: 'paragraph',
              orderIndex: 0,
              text: '2026-12-01T14:22:10Z ERROR WorkerPool Task failed\n  at runTask (worker.ts:45:9)',
              location: {
                timestamp: '2026-12-01T14:22:10Z',
                logLevel: 'ERROR',
                logger: 'WorkerPool',
                traceId: 'tr-998',
                correlationId: 'req-44',
                eventIndex: 1
              }
            }
          ],
          'runtime.log'
        )
      },
      {
        label: 'EML message headers & MIME parts',
        doc: buildBaseDoc(
          'txt',
          [
            {
              id: 'eml-hdr',
              type: 'paragraph',
              orderIndex: 0,
              text: 'From: sender@example.test\nTo: receiver@example.test\nSubject: Q4 Summary',
              location: {
                mimePartId: 'headers',
                emailHeaderField: 'Subject'
              }
            },
            {
              id: 'eml-body',
              type: 'paragraph',
              orderIndex: 1,
              text: 'Plain-text quarterly update message body.',
              location: {
                mimePartId: '1.1',
                mimeContentType: 'text/plain'
              }
            }
          ],
          'update.eml'
        )
      }
    ]

    it.each(priority1ModelFixtures)(
      'validates and round-trips synthetic Priority 1 fixture: $label',
      ({ doc }) => {
        const validated = validateUniversalDocument(doc)
        const serialized = serializeUniversalDocument(validated)
        const restored = deserializeUniversalDocument(serialized)
        expect(restored.blocks).toHaveLength(doc.blocks.length)
        expect(restored.blocks.map((b) => b.location)).toEqual(doc.blocks.map((b) => b.location))
      }
    )
  })
})
