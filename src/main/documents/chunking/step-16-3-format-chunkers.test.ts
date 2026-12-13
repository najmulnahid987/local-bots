import { describe, it, expect } from 'vitest'
import { SUPPORTED_CHUNK_FORMATS, UniversalDocumentChunker } from './universal-document-chunker'
import { ChunkCoverageEvaluator } from '../validation/chunk-coverage-evaluator'
import { DEFAULT_DOCUMENT_SETTINGS, StaticDocumentSettingsProvider } from '../document-settings'
import { DocumentError } from '../document-errors'
import type { StructuredSourceSpan } from './types'
import type { UniversalDocument, UniversalDocumentBlock } from '../model/types'

function asBlockIds(meta: Record<string, unknown> | undefined): string[] {
  return Array.isArray(meta?.sourceBlockIds) ? (meta.sourceBlockIds as string[]) : []
}

function asSpans(meta: Record<string, unknown> | undefined): StructuredSourceSpan[] {
  return Array.isArray(meta?.sourceSpans) ? (meta.sourceSpans as StructuredSourceSpan[]) : []
}

function buildDoc(
  format: UniversalDocument['format'],
  blocks: UniversalDocumentBlock[],
  metadata: Record<string, unknown> = {},
  originalFileName = `fixture.${format}`
): UniversalDocument {
  return {
    id: `doc-${format}-16-3`,
    format,
    originalFileName,
    extractedAt: 1700000000000,
    text: blocks.map((b) => b.text).join('\n\n'),
    blocks,
    warnings: [],
    extractor: {
      id: 'step-16-3-fixture',
      name: 'Step16_3Fixture',
      version: '1.0.0'
    },
    quality: {
      fidelity: 'high',
      isLossy: false,
      isOcr: false
    },
    metadata
  }
}

function assertValidChunkContract(
  doc: UniversalDocument,
  chunker: UniversalDocumentChunker,
  chunkTargetTokens = 140,
  chunkOverlapTokens = 16
): {
  readonly result: ReturnType<UniversalDocumentChunker['chunk']>
  readonly coverage: ReturnType<ChunkCoverageEvaluator['evaluate']>
} {
  const evaluator = new ChunkCoverageEvaluator()
  const result = chunker.chunk(doc, { chunkTargetTokens, chunkOverlapTokens })
  const coverage = evaluator.evaluate(doc, result)

  expect(result.chunks.length).toBeGreaterThan(0)
  expect(coverage.status).toBe('complete')
  expect(coverage.invalidSpanCount).toBe(0)
  expect(coverage.outOfBoundsSpanCount).toBe(0)
  expect(coverage.primaryCharacterCoverage.coverageRatio).toBe(1)

  for (let i = 0; i < result.chunks.length; i++) {
    expect(result.chunks[i].chunkIndex).toBe(i)
    expect(result.chunks[i].tokenCount).toBeLessThanOrEqual(chunkTargetTokens + 4)
  }

  return { result, coverage }
}

describe('Phase 16 Step 16.3 — Format-Aware Chunker Implementation', () => {
  const chunker = new UniversalDocumentChunker()

  describe('1. HtmlChunker (html, htm)', () => {
    it('preserves document title, headings, semantic landmarks, lists, tables, code, and splits oversized elements cleanly', () => {
      const tableRows = Array.from({ length: 14 }, (_, i) => [
        `/v1/items/${i}`,
        i % 2 === 0 ? 'GET' : 'POST',
        `${20 + i}ms`
      ])
      const longPara = Array.from(
        { length: 24 },
        (_, i) =>
          `Paragraph sentence #${i + 1} describing isolated local workspace processing guarantees.`
      ).join(' ')

      const doc = buildDoc(
        'html',
        [
          {
            id: 'html-nav-list',
            type: 'list',
            orderIndex: 0,
            ordered: false,
            text: 'Overview\nSecurity\nAPI Reference',
            items: [
              { text: 'Overview', depth: 0, orderIndex: 0 },
              { text: 'Security', depth: 0, orderIndex: 1 },
              { text: 'API Reference', depth: 0, orderIndex: 2 }
            ],
            location: { htmlTag: 'ul', htmlElementId: 'top-nav', semanticRole: 'nav' }
          },
          {
            id: 'html-h1',
            type: 'heading',
            orderIndex: 1,
            level: 1,
            text: 'Platform Architecture',
            headingPath: ['Platform Architecture'],
            location: { htmlTag: 'h1', htmlElementId: 'arch', semanticRole: 'main' }
          },
          {
            id: 'html-p-short',
            type: 'paragraph',
            orderIndex: 2,
            text: 'Orbit executes offline pipelines safely.',
            location: { htmlTag: 'p', semanticRole: 'article' }
          },
          {
            id: 'html-list-short',
            type: 'list',
            orderIndex: 3,
            ordered: true,
            text: 'Zero external telemetry\nEncrypted credentials',
            items: [
              { text: 'Zero external telemetry', depth: 0, orderIndex: 0, itemNumber: 1 },
              { text: 'Encrypted credentials', depth: 0, orderIndex: 1, itemNumber: 2 }
            ],
            location: { htmlTag: 'ol', semanticRole: 'article' }
          },
          {
            id: 'html-h2',
            type: 'heading',
            orderIndex: 4,
            level: 2,
            text: 'Endpoint SLA',
            headingPath: ['Platform Architecture', 'Endpoint SLA'],
            location: { htmlTag: 'h2', semanticRole: 'main' }
          },
          {
            id: 'html-tbl',
            type: 'table',
            orderIndex: 5,
            text: [
              '| Route | Method | P95 |',
              '| --- | --- | --- |',
              ...tableRows.map((r) => `| ${r.join(' | ')} |`)
            ].join('\n'),
            headers: ['Route', 'Method', 'P95'],
            rows: tableRows,
            rowCount: tableRows.length,
            columnCount: 3,
            location: { htmlTag: 'table', htmlElementId: 'sla-table', semanticRole: 'main' }
          },
          {
            id: 'html-code',
            type: 'code',
            orderIndex: 6,
            language: 'html',
            text: '<script>alert("never-executed")</script>',
            code: '<script>alert("never-executed")</script>',
            location: { htmlTag: 'pre', semanticRole: 'main' }
          },
          {
            id: 'html-p-long',
            type: 'paragraph',
            orderIndex: 7,
            text: longPara,
            location: { htmlTag: 'p', semanticRole: 'article' }
          },
          {
            id: 'html-img-dec',
            type: 'image_reference',
            orderIndex: 8,
            elementType: 'image',
            extractionStatus: 'skipped',
            text: '',
            location: { htmlTag: 'img', semanticRole: 'main' }
          }
        ],
        { documentTitle: 'Orbit Docs' },
        'guide.html'
      )

      const { result } = assertValidChunkContract(doc, chunker, 130, 16)

      // Semantic nav region stays isolated from main/article body
      const navChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('html-nav-list'))
      expect(navChunk?.metadata.semanticRole).toBe('nav')
      expect(navChunk?.metadata.documentTitle).toBe('Orbit Docs')
      expect(asBlockIds(navChunk?.metadata)).not.toContain('html-p-short')

      // Cohesive short paragraph + list in same article region are grouped together
      const articleGroup = result.chunks.find((c) =>
        asBlockIds(c.metadata).includes('html-p-short')
      )
      expect(asBlockIds(articleGroup?.metadata)).toContain('html-list-short')

      // Table splits with repeated headers
      const tableChunks = result.chunks.filter((c) => asBlockIds(c.metadata).includes('html-tbl'))
      expect(tableChunks.length).toBeGreaterThan(1)
      expect(tableChunks[1].metadata.repeatedHeader).toBe(true)

      // Long paragraph splits across multiple chunks cleanly
      const longParaChunks = result.chunks.filter((c) =>
        asBlockIds(c.metadata).includes('html-p-long')
      )
      expect(longParaChunks.length).toBeGreaterThan(1)

      // Decorative image recorded in nonSearchableBlocks
      expect(result.nonSearchableBlocks?.some((b) => b.blockId === 'html-img-dec')).toBe(true)
    })

    it('also supports .htm format extension seamlessly', () => {
      const doc = buildDoc('htm', [
        {
          id: 'htm-p1',
          type: 'paragraph',
          orderIndex: 0,
          text: 'Legacy HTM landing page summary.',
          location: { htmlTag: 'p', semanticRole: 'main' }
        }
      ])
      const { result } = assertValidChunkContract(doc, chunker)
      expect(result.chunks[0].metadata.format).toBe('htm')
    })
  })

  describe('2. StructuredDataChunker (json, jsonl, xml, yaml, yml, toml, ini)', () => {
    it('chunks deeply nested and minified JSON preserving JSON paths without arbitrary breaks inside small blocks', () => {
      const minifiedArray = `[${Array.from({ length: 65 }, (_, i) => `{"id":${i},"key":"val_${i}"}`).join(',')}]`
      const doc = buildDoc('json', [
        {
          id: 'json-cfg-1',
          type: 'code',
          orderIndex: 0,
          language: 'json',
          text: '{"tls":{"enabled":true,"minVersion":"TLSv1.3"}}',
          code: '{"tls":{"enabled":true,"minVersion":"TLSv1.3"}}',
          location: { jsonPath: '$.security.tls' }
        },
        {
          id: 'json-cfg-2',
          type: 'code',
          orderIndex: 1,
          language: 'json',
          text: '{"cipherSuites":["TLS_AES_256_GCM_SHA384"]}',
          code: '{"cipherSuites":["TLS_AES_256_GCM_SHA384"]}',
          location: { jsonPath: '$.security.ciphers' }
        },
        {
          id: 'json-min',
          type: 'code',
          orderIndex: 2,
          language: 'json',
          text: minifiedArray,
          code: minifiedArray,
          location: { jsonPath: '$.records[*]' }
        }
      ])

      const { result } = assertValidChunkContract(doc, chunker, 120, 12)
      const secChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('json-cfg-1'))
      expect(asBlockIds(secChunk?.metadata)).toContain('json-cfg-2')
      expect(secChunk?.metadata.jsonPath).toBe('$.security.tls')

      const minChunks = result.chunks.filter((c) => asBlockIds(c.metadata).includes('json-min'))
      expect(minChunks.length).toBeGreaterThan(2)
      expect(minChunks[0].metadata.jsonPath).toBe('$.records[*]')
    })

    it('preserves JSONL record boundaries, ranges, and splits oversized records', () => {
      const oversizedEvent = `{"event":"bulk_audit","entries":[${Array.from({ length: 60 }, (_, i) => `"entry_${i}"`).join(',')}]}`
      const doc = buildDoc('jsonl', [
        {
          id: 'jsonl-1',
          type: 'code',
          orderIndex: 0,
          language: 'json',
          text: '{"id":1,"action":"login"}',
          code: '{"id":1,"action":"login"}',
          location: { recordIndex: 1, jsonPath: '$[0]' }
        },
        {
          id: 'jsonl-2',
          type: 'code',
          orderIndex: 1,
          language: 'json',
          text: '{"id":2,"action":"query"}',
          code: '{"id":2,"action":"query"}',
          location: { recordIndex: 2, jsonPath: '$[1]' }
        },
        {
          id: 'jsonl-3',
          type: 'code',
          orderIndex: 2,
          language: 'json',
          text: oversizedEvent,
          code: oversizedEvent,
          location: { recordIndex: 3, jsonPath: '$[2]' }
        }
      ])

      const { result } = assertValidChunkContract(doc, chunker, 110, 10)
      const batchChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('jsonl-1'))
      expect(batchChunk?.metadata.recordStart).toBe(1)
      expect(batchChunk?.metadata.recordEnd).toBe(2)

      const giantChunks = result.chunks.filter((c) => asBlockIds(c.metadata).includes('jsonl-3'))
      expect(giantChunks.length).toBeGreaterThan(1)
      for (const gc of giantChunks) {
        expect(gc.metadata.recordIndex).toBe(3)
        expect(asSpans(gc.metadata)[0].recordIndex).toBe(3)
      }
    })

    it('preserves XML namespaces, tags, XPath hierarchy, and handles long elements', () => {
      const longBody = `<cfg:rules>${Array.from({ length: 45 }, (_, i) => `<cfg:rule id="r${i}" allow="true"/>`).join('\n')}</cfg:rules>`
      const doc = buildDoc('xml', [
        {
          id: 'xml-1',
          type: 'code',
          orderIndex: 0,
          language: 'xml',
          text: '<cfg:endpoint host="127.0.0.1" port="9443"/>',
          code: '<cfg:endpoint host="127.0.0.1" port="9443"/>',
          location: {
            xpath: '/cfg:root/cfg:endpoint[1]',
            xmlTag: 'cfg:endpoint',
            xmlNamespace: 'urn:orbit:network'
          }
        },
        {
          id: 'xml-2',
          type: 'code',
          orderIndex: 1,
          language: 'xml',
          text: longBody,
          code: longBody,
          location: {
            xpath: '/cfg:other/cfg:rules[1]',
            xmlTag: 'cfg:rules',
            xmlNamespace: 'urn:orbit:policy'
          }
        }
      ])

      const { result } = assertValidChunkContract(doc, chunker, 120, 12)
      const first = result.chunks.find((c) => asBlockIds(c.metadata).includes('xml-1'))
      expect(first?.metadata.xpath).toBe('/cfg:root/cfg:endpoint[1]')
      expect(first?.metadata.xmlTag).toBe('cfg:endpoint')
      expect(first?.metadata.xmlNamespace).toBe('urn:orbit:network')

      const longChunks = result.chunks.filter((c) => asBlockIds(c.metadata).includes('xml-2'))
      expect(longChunks.length).toBeGreaterThan(1)
    })

    it.each(['yaml', 'yml', 'toml', 'ini'] as const)(
      'preserves configuration sections, nested paths, and splits oversized values for %s',
      (cfgFormat) => {
        const longCfgValue = Array.from(
          { length: 32 },
          (_, i) => `key_${i} = "setting_value_${i}_enabled"`
        ).join('\n')
        const doc = buildDoc(cfgFormat, [
          {
            id: `${cfgFormat}-s1`,
            type: 'code',
            orderIndex: 0,
            language: cfgFormat === 'yml' ? 'yaml' : cfgFormat,
            text: 'wal = true\nsync = "full"',
            code: 'wal = true\nsync = "full"',
            location: { sectionName: 'database', configPath: 'database.wal' }
          },
          {
            id: `${cfgFormat}-s2`,
            type: 'code',
            orderIndex: 1,
            language: cfgFormat === 'yml' ? 'yaml' : cfgFormat,
            text: longCfgValue,
            code: longCfgValue,
            location: { sectionName: 'telemetry', configPath: 'telemetry.rules' }
          }
        ])

        const { result } = assertValidChunkContract(doc, chunker, 110, 10)
        const dbChunk = result.chunks.find((c) =>
          asBlockIds(c.metadata).includes(`${cfgFormat}-s1`)
        )
        expect(dbChunk?.metadata.sectionName).toBe('database')
        expect(dbChunk?.metadata.configPath).toBe('database.wal')
        expect(asBlockIds(dbChunk?.metadata)).not.toContain(`${cfgFormat}-s2`)

        const telChunks = result.chunks.filter((c) =>
          asBlockIds(c.metadata).includes(`${cfgFormat}-s2`)
        )
        expect(telChunks.length).toBeGreaterThan(1)
      }
    )
  })

  describe('3. TSV Support via CsvChunker (tsv)', () => {
    it('supports explicit headers, empty cells, ragged rows, wide rows, and headerless TSV', () => {
      const longCell = 'tsv_value_'.repeat(35)
      const explicitRows = [
        ['u1', 'Alice', 'active'],
        ['u2', '', 'pending'], // empty cell
        ['u3', 'RaggedOnly'], // ragged shorter row
        ['u4', longCell, 'active'], // oversized wide cell
        ...Array.from({ length: 8 }, (_, i) => [`u${i + 5}`, `User_${i}`, 'active'])
      ]

      const explicitTsvDoc = buildDoc('tsv', [
        {
          id: 'tsv-exp',
          type: 'table',
          orderIndex: 0,
          text: ['id\tname\tstate', ...explicitRows.map((r) => r.join('\t'))].join('\n'),
          headers: ['id', 'name', 'state'],
          rows: explicitRows,
          rowCount: explicitRows.length,
          columnCount: 3,
          metadata: { headerState: 'known', hasHeader: true, delimiter: '\t' }
        }
      ])

      const { result: expRes } = assertValidChunkContract(explicitTsvDoc, chunker, 110, 12)
      expect(expRes.chunks[0].metadata.format).toBe('tsv')
      expect(expRes.chunks[0].metadata.delimiter).toBe('\t')
      expect(expRes.chunks.some((c) => c.content.includes('Headers | Col 1: id'))).toBe(true)
      expect(expRes.chunks.some((c) => c.metadata.isWideRowPart === true)).toBe(true)
      expect(expRes.chunks.some((c) => c.metadata.hasOverlap === true)).toBe(true)

      const headerlessTsvDoc = buildDoc('tsv', [
        {
          id: 'tsv-nohdr',
          type: 'table',
          orderIndex: 0,
          text: '100\talpha\n200\tbeta',
          headers: [],
          rows: [
            ['100', 'alpha'],
            ['200', 'beta']
          ],
          rowCount: 2,
          columnCount: 2,
          metadata: { headerState: 'no_header', delimiter: '\t' }
        }
      ])

      const { result: noHdrRes } = assertValidChunkContract(headerlessTsvDoc, chunker, 110, 12)
      expect(noHdrRes.chunks[0].content).toContain('Record 1 | Col 1: 100 | Col 2: alpha')
      expect(noHdrRes.chunks[0].content).not.toContain('Headers |')
    })
  })

  describe('4. CodeChunker (js, jsx, ts, tsx, py, sql)', () => {
    it('attaches leading imports/comments to declarations, preserves symbols/scopes/lines, and splits oversized code', () => {
      const oversizedMethod = [
        'async executeBatch(items: readonly string[]): Promise<number> {',
        ...Array.from(
          { length: 24 },
          (_, i) => `  const step_${i} = items[${i}] ?? "default_${i}";`
        ),
        '  return items.length;',
        '}'
      ].join('\n')

      const doc = buildDoc('ts', [
        {
          id: 'ts-import',
          type: 'code',
          orderIndex: 0,
          language: 'typescript',
          text: "import { z } from 'zod'",
          code: "import { z } from 'zod'",
          location: { symbolKind: 'import', lineStart: 1, lineEnd: 1 }
        },
        {
          id: 'ts-interface',
          type: 'code',
          orderIndex: 1,
          language: 'typescript',
          text: 'export interface TaskConfig {\n  readonly timeoutMs: number;\n}',
          code: 'export interface TaskConfig {\n  readonly timeoutMs: number;\n}',
          location: {
            symbolName: 'TaskConfig',
            symbolKind: 'interface',
            scopePath: 'module',
            declarationLineStart: 3,
            declarationLineEnd: 5
          }
        },
        {
          id: 'ts-class-method',
          type: 'code',
          orderIndex: 2,
          language: 'typescript',
          text: oversizedMethod,
          code: oversizedMethod,
          location: {
            symbolName: 'executeBatch',
            symbolKind: 'method',
            scopePath: 'Runner',
            declarationLineStart: 7,
            declarationLineEnd: 33
          }
        },
        {
          id: 'ts-minified',
          type: 'code',
          orderIndex: 3,
          language: 'typescript',
          text: `export const table={${Array.from({ length: 65 }, (_, i) => `k${i}:'v${i}'`).join(',')}};`,
          code: `export const table={${Array.from({ length: 65 }, (_, i) => `k${i}:'v${i}'`).join(',')}};`,
          location: {
            symbolName: 'table',
            symbolKind: 'const',
            scopePath: 'module',
            declarationLineStart: 35,
            declarationLineEnd: 35
          }
        }
      ])

      const { result } = assertValidChunkContract(doc, chunker, 120, 12)

      // Import stays attached to immediately following TaskConfig declaration
      const first = result.chunks.find((c) => asBlockIds(c.metadata).includes('ts-import'))
      expect(asBlockIds(first?.metadata)).toContain('ts-interface')
      expect(first?.metadata.symbolName).toBe('TaskConfig')
      expect(first?.metadata.qualifiedName).toBe('module.TaskConfig')

      // Oversized method keeps class scope and declaration line bounds
      const methodChunks = result.chunks.filter((c) =>
        asBlockIds(c.metadata).includes('ts-class-method')
      )
      expect(methodChunks.length).toBeGreaterThan(1)
      expect(methodChunks[0].metadata.scopePath).toBe('Runner')
      expect(methodChunks[0].metadata.qualifiedName).toBe('Runner.executeBatch')
      expect(methodChunks[0].metadata.declarationLineStart).toBe(7)
      expect(methodChunks[0].metadata.declarationLineEnd).toBe(33)

      // Single-line minified export splits safely
      const minChunks = result.chunks.filter((c) => asBlockIds(c.metadata).includes('ts-minified'))
      expect(minChunks.length).toBeGreaterThan(1)
    })

    it.each(['js', 'jsx', 'tsx', 'py', 'sql'] as const)(
      'chunks %s documents preserving declaration/statement metadata without executing code',
      (codeFmt) => {
        const doc = buildDoc(codeFmt, [
          {
            id: `${codeFmt}-doc`,
            type: 'paragraph',
            orderIndex: 0,
            text: codeFmt === 'sql' ? '-- Create audit index' : '/* Helper documentation */',
            location: { lineStart: 1, lineEnd: 1 },
            metadata: { isComment: true }
          },
          {
            id: `${codeFmt}-stmt`,
            type: 'code',
            orderIndex: 1,
            language: codeFmt,
            text:
              codeFmt === 'sql'
                ? 'CREATE INDEX idx_chunks_kb ON document_chunks(knowledge_base_id);'
                : codeFmt === 'py'
                  ? 'def compute_score(x: float) -> float:\n    return x * 2.0'
                  : 'export function Panel() { return "ui"; }',
            code:
              codeFmt === 'sql'
                ? 'CREATE INDEX idx_chunks_kb ON document_chunks(knowledge_base_id);'
                : codeFmt === 'py'
                  ? 'def compute_score(x: float) -> float:\n    return x * 2.0'
                  : 'export function Panel() { return "ui"; }',
            location: {
              symbolName:
                codeFmt === 'sql' ? 'idx_chunks_kb' : codeFmt === 'py' ? 'compute_score' : 'Panel',
              symbolKind: codeFmt === 'sql' ? 'index' : 'function',
              scopePath: 'main',
              declarationLineStart: 2,
              declarationLineEnd: 3
            }
          }
        ])

        const { result } = assertValidChunkContract(doc, chunker, 120, 12)
        expect(result.chunks[0].metadata.format).toBe(codeFmt)
        expect(result.chunks[0].metadata.symbolName).toBeDefined()
        expect(asBlockIds(result.chunks[0].metadata)).toEqual([`${codeFmt}-doc`, `${codeFmt}-stmt`])
      }
    )
  })

  describe('5. LogChunker (log)', () => {
    it('preserves event boundaries, stack traces, severity/correlation metadata, and avoids Markdown heading bugs', () => {
      const giantLogPayload = `2026-12-01T12:00:05Z WARN IngestionWorker payload=${'A1B2C3D4_'.repeat(120)}`
      const doc = buildDoc('log', [
        {
          id: 'log-1',
          type: 'paragraph',
          orderIndex: 0,
          text: '# Service startup marker (must stay literal log line)',
          location: {
            timestamp: '2026-12-01T12:00:00Z',
            logLevel: 'INFO',
            logger: 'Bootstrap',
            correlationId: 'boot-1',
            eventIndex: 1,
            lineStart: 1,
            lineEnd: 1
          }
        },
        {
          id: 'log-2',
          type: 'paragraph',
          orderIndex: 1,
          text: '2026-12-01T12:00:01Z ERROR DatabasePool Query timed out\n  at runQuery (db.ts:88:12)\n  at handleTurn (turn.ts:41:5)',
          location: {
            timestamp: '2026-12-01T12:00:01Z',
            logLevel: 'ERROR',
            logger: 'DatabasePool',
            traceId: 'trace-xyz',
            correlationId: 'req-99',
            eventIndex: 2,
            lineStart: 2,
            lineEnd: 4
          }
        },
        {
          id: 'log-2-stack-cont',
          type: 'paragraph',
          orderIndex: 2,
          text: 'Caused by: SQLITE_BUSY: database is locked',
          metadata: { isStackTrace: true },
          location: {
            correlationId: 'req-99',
            lineStart: 5,
            lineEnd: 5
          }
        },
        {
          id: 'log-3-giant',
          type: 'paragraph',
          orderIndex: 3,
          text: giantLogPayload,
          location: {
            timestamp: '2026-12-01T12:00:05Z',
            logLevel: 'WARN',
            logger: 'IngestionWorker',
            correlationId: 'req-100',
            eventIndex: 3,
            lineStart: 6,
            lineEnd: 6
          }
        }
      ])

      const { result } = assertValidChunkContract(doc, chunker, 130, 12)
      // Literal # line preserved in content and never turned into heading metadata
      const bootChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('log-1'))
      expect(bootChunk?.content).toContain('# Service startup marker')
      expect(bootChunk?.metadata.heading).toBeUndefined()

      // Error event & continuation stack trace stay together cleanly within req-99
      const errChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('log-2'))
      expect(asBlockIds(errChunk?.metadata)).toContain('log-2-stack-cont')
      expect(errChunk?.metadata.hasStackTrace).toBe(true)
      expect(errChunk?.metadata.traceId).toBe('trace-xyz')
      expect(errChunk?.metadata.logLevel).toBe('ERROR')

      // Giant single-line log payload splits safely
      const giantChunks = result.chunks.filter((c) =>
        asBlockIds(c.metadata).includes('log-3-giant')
      )
      expect(giantChunks.length).toBeGreaterThan(2)
    })
  })

  describe('6. EmailChunker (eml)', () => {
    it('preserves envelope headers across MIME parts, splits oversized bodies, indexes attachment metadata, and excludes binary payloads', () => {
      const longPlainBody = Array.from(
        { length: 24 },
        (_, i) =>
          `Quarterly security review paragraph #${i + 1} covering encryption and audit findings.`
      ).join(' ')

      const doc = buildDoc('eml', [
        {
          id: 'eml-hdr',
          type: 'paragraph',
          orderIndex: 0,
          text: 'From: security@orbit.local\nTo: team@orbit.local\nSubject: Q4 Audit Digest\nDate: Tue, 01 Dec 2026 09:00:00 +0000\nMessage-ID: <audit-1@orbit.local>',
          location: {
            mimePartId: 'headers',
            emailHeaderField: 'Subject'
          }
        },
        {
          id: 'eml-text-part',
          type: 'paragraph',
          orderIndex: 1,
          text: longPlainBody,
          location: {
            mimePartId: '1.1',
            mimeContentType: 'text/plain'
          }
        },
        {
          id: 'eml-html-part',
          type: 'paragraph',
          orderIndex: 2,
          text: 'Quarterly audit HTML summary section.',
          location: {
            mimePartId: '1.2',
            mimeContentType: 'text/html'
          }
        },
        {
          id: 'eml-att-meta',
          type: 'image_reference',
          orderIndex: 3,
          elementType: 'unknown',
          extractionStatus: 'partial',
          text: 'Attachment: audit-checklist.csv (text/csv, 12 KB)',
          altText: 'audit-checklist.csv',
          metadata: { attachmentName: 'audit-checklist.csv', isBinary: false },
          location: { mimePartId: '2', mimeContentType: 'text/csv' }
        },
        {
          id: 'eml-att-bin',
          type: 'image_reference',
          orderIndex: 4,
          elementType: 'image',
          extractionStatus: 'skipped',
          text: 'JVBERi0xLjQK...binary-payload...',
          metadata: { attachmentName: 'scan.png', isBinaryAttachment: true },
          location: { mimePartId: '3', mimeContentType: 'image/png' }
        }
      ])

      const { result } = assertValidChunkContract(doc, chunker, 130, 12)

      // Oversized plain-text body splits while preserving Subject/From context on every chunk
      const plainChunks = result.chunks.filter((c) =>
        asBlockIds(c.metadata).includes('eml-text-part')
      )
      expect(plainChunks.length).toBeGreaterThan(1)
      for (const pc of plainChunks) {
        expect(pc.content).toContain('Subject: Q4 Audit Digest')
        expect(pc.metadata.mimePartId).toBe('1.1')
        expect(pc.metadata.mimeContentType).toBe('text/plain')
        expect(pc.metadata.emailFrom).toBe('security@orbit.local')
      }

      // HTML body stays isolated in separate chunk with text/html MIME type
      const htmlChunk = result.chunks.find((c) => asBlockIds(c.metadata).includes('eml-html-part'))
      expect(htmlChunk?.metadata.mimePartId).toBe('1.2')
      expect(htmlChunk?.metadata.mimeContentType).toBe('text/html')

      // Readable attachment metadata is indexed; binary attachment is excluded in nonSearchableBlocks
      const attMetaChunk = result.chunks.find((c) =>
        asBlockIds(c.metadata).includes('eml-att-meta')
      )
      expect(attMetaChunk?.content).toContain('audit-checklist.csv')
      expect(result.nonSearchableBlocks?.some((b) => b.blockId === 'eml-att-bin')).toBe(true)
    })
  })

  describe('7. Orchestration, Fail-Closed Guards, Versioning, and Determinism', () => {
    it('supports all 25 format keys (7 existing + 18 Priority 1 additions) and fails closed on unknown formats', () => {
      expect(SUPPORTED_CHUNK_FORMATS).toHaveLength(25)
      const badDoc = buildDoc('exe' as UniversalDocument['format'], [
        { id: 'b1', type: 'paragraph', orderIndex: 0, text: 'MZ binary' }
      ])
      expect(() => chunker.chunk(badDoc)).toThrow(DocumentError)
    })

    it('honors configured settings.chunkerVersion and produces deterministic output across new formats', () => {
      const customProvider = new StaticDocumentSettingsProvider({
        ...DEFAULT_DOCUMENT_SETTINGS,
        chunkerVersion: '16.3.0-test'
      })
      const versionedChunker = new UniversalDocumentChunker(customProvider)

      const samples: Array<{
        format: UniversalDocument['format']
        blocks: UniversalDocumentBlock[]
      }> = [
        {
          format: 'html',
          blocks: [{ id: 'b1', type: 'paragraph', orderIndex: 0, text: 'HTML body paragraph.' }]
        },
        {
          format: 'json',
          blocks: [
            {
              id: 'b1',
              type: 'code',
              orderIndex: 0,
              language: 'json',
              text: '{"a":1}',
              code: '{"a":1}'
            }
          ]
        },
        {
          format: 'tsv',
          blocks: [
            {
              id: 'b1',
              type: 'table',
              orderIndex: 0,
              text: 'c1\tc2\n1\t2',
              headers: ['c1', 'c2'],
              rows: [['1', '2']],
              rowCount: 1,
              columnCount: 2,
              metadata: { headerState: 'known', hasHeader: true }
            }
          ]
        },
        {
          format: 'ts',
          blocks: [
            {
              id: 'b1',
              type: 'code',
              orderIndex: 0,
              language: 'typescript',
              text: 'export const x = 1;',
              code: 'export const x = 1;'
            }
          ]
        },
        {
          format: 'log',
          blocks: [{ id: 'b1', type: 'paragraph', orderIndex: 0, text: '2026 INFO Ready' }]
        },
        {
          format: 'eml',
          blocks: [
            {
              id: 'b1',
              type: 'paragraph',
              orderIndex: 0,
              text: 'Hello recipient.',
              location: { mimePartId: '1', mimeContentType: 'text/plain' }
            }
          ]
        }
      ]

      for (const s of samples) {
        const doc = buildDoc(s.format, s.blocks)
        const r1 = versionedChunker.chunk(doc)
        const r2 = versionedChunker.chunk(doc)
        expect(r1.chunkerVersion).toBe('16.3.0-test')
        expect(r1.chunks.map((c) => c.content)).toEqual(r2.chunks.map((c) => c.content))
        expect(r1.chunks.every((c) => c.chunkerVersion === '16.3.0-test')).toBe(true)
      }
    })
  })
})
