import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { DocumentExtractionService } from './extraction-service'
import { FormatDetector, normalizeFormatExtension } from './format-detector'
import { UtilityProcessExecutionBoundary } from './execution-boundary'
import { HtmlExtractor } from './html/html-extractor'
import { JsonExtractor } from './structured/json-extractor'
import { JsonlExtractor } from './structured/jsonl-extractor'
import { XmlExtractor } from './structured/xml-extractor'
import { YamlExtractor } from './structured/yaml-extractor'
import { TomlExtractor } from './structured/toml-extractor'
import { IniExtractor } from './structured/ini-extractor'
import { TsvExtractor } from './csv/tsv-extractor'
import { JsTsExtractor } from './code/js-ts-extractor'
import { PythonExtractor } from './code/python-extractor'
import { SqlExtractor } from './code/sql-extractor'
import { LogExtractor } from './log/log-extractor'
import { EmailExtractor } from './email/email-extractor'
import { documentExtractionResultToUniversalDocument } from '../model'
import { UniversalDocumentChunker } from '../chunking'
import { ChunkCoverageEvaluator } from '../validation'

function toBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'utf-8'))
}

describe('Phase 16 Step 16.4 — Priority 1 Format Extractors', () => {
  const htmlExtractor = new HtmlExtractor()
  const jsonExtractor = new JsonExtractor()
  const jsonlExtractor = new JsonlExtractor()
  const xmlExtractor = new XmlExtractor()
  const yamlExtractor = new YamlExtractor()
  const tomlExtractor = new TomlExtractor()
  const iniExtractor = new IniExtractor()
  const tsvExtractor = new TsvExtractor()
  const jsTsExtractor = new JsTsExtractor()
  const pythonExtractor = new PythonExtractor()
  const sqlExtractor = new SqlExtractor()
  const logExtractor = new LogExtractor()
  const emailExtractor = new EmailExtractor()

  describe('1. Format Aliases & Detector', () => {
    it('normalizes Priority 1 aliases (.htm -> html, .yml -> yaml) alongside .text and .markdown', () => {
      expect(normalizeFormatExtension('.htm')).toBe('html')
      expect(normalizeFormatExtension('.HTM')).toBe('html')
      expect(normalizeFormatExtension('.yml')).toBe('yaml')
      expect(normalizeFormatExtension('.text')).toBe('txt')
      expect(normalizeFormatExtension('.markdown')).toBe('md')
    })

    it('preserves explicit .py, .yaml, .log, .ini, .sql hints even when text contains # headings', () => {
      const hashText = toBytes('# Configuration comment header\nkey = value\n')
      expect(FormatDetector.detect(hashText, 'script.py').canonicalFormat).toBe('py')
      expect(FormatDetector.detect(hashText, 'cfg.yml').canonicalFormat).toBe('yaml')
      expect(FormatDetector.detect(hashText, 'app.log').canonicalFormat).toBe('log')
      expect(FormatDetector.detect(hashText, 'app.ini').canonicalFormat).toBe('ini')
      expect(FormatDetector.detect(hashText, 'init.sql').canonicalFormat).toBe('sql')
    })
  })

  describe('2. HtmlExtractor (html, htm)', () => {
    it('extracts title, headings, landmarks, nested lists, tables, pre/code, safe alt text, and strips scripts/styles/unsafe URLs', async () => {
      const html = `<!DOCTYPE html>
<html>
<head>
  <title>Security Guide</title>
  <meta name="author" content="Orbit Team">
  <style>body { color: red; }</style>
  <script>alert('xss')</script>
</head>
<body>
  <nav id="top-nav"><a href="/docs" onclick="evil()">Docs</a> | <a href="javascript:alert(1)">BadLink</a></nav>
  <main id="content">
    <h1>Architecture</h1>
    <p>Paragraph text with <strong>bold</strong> and <img src="https://evil.example/img.png" alt="Topology Diagram">.</p>
    <h2>Steps</h2>
    <ol>
      <li>Step One<ul><li>Nested Substep</li></ul></li>
      <li>Step Two</li>
    </ol>
    <table>
      <thead><tr><th>Module</th><th>Status</th></tr></thead>
      <tbody><tr><td>HTML</td><td>Safe</td></tr></tbody>
    </table>
    <pre><code class="language-typescript">const x = 1;</code></pre>
  </main>
</body>
</html>`

      const res = await htmlExtractor.extract({ bytes: toBytes(html), filenameHint: 'guide.htm' })
      expect(res.format).toBe('html')
      expect(res.metadata.documentTitle).toBe('Security Guide')
      expect(res.text).not.toContain('alert(')
      expect(res.text).not.toContain('color: red')
      expect(res.text).toContain('Docs')
      expect(res.text).toContain('BadLink')
      expect(res.text).toContain('[Image: Topology Diagram]')

      const links = res.metadata.links as Array<{ text: string; href?: string; safe: boolean }>
      expect(links.find((l) => l.text === 'Docs')?.safe).toBe(true)
      expect(links.find((l) => l.text === 'BadLink')?.href).toBeUndefined()
      expect(res.warnings.some((w) => w.code === 'EXCLUDED_EXECUTABLE_ELEMENTS')).toBe(true)
      expect(res.warnings.some((w) => w.code === 'UNSAFE_URL_NEUTRALIZED')).toBe(true)

      const h1 = res.blocks.find((b) => b.type === 'heading' && b.text === 'Architecture')
      expect(h1?.location?.semanticRole).toBe('main')
      expect(h1?.location?.htmlTag).toBe('h1')
      expect(res.blocks.some((b) => b.type === 'table' && b.table?.headers[0] === 'Module')).toBe(
        true
      )
      expect(res.blocks.some((b) => b.type === 'list' && b.list?.itemDetails?.length === 3)).toBe(
        true
      )
      expect(res.blocks.some((b) => b.type === 'code' && b.code?.language === 'typescript')).toBe(
        true
      )
    })

    it('handles malformed HTML fragments deterministically', async () => {
      const broken = '<div><h2>Unclosed heading<p>Paragraph without closing tag<ul><li>Item A'
      const res = await htmlExtractor.extract({ bytes: toBytes(broken) })
      expect(res.blocks.length).toBeGreaterThanOrEqual(2)
      expect(res.text).toContain('Unclosed heading')
      expect(res.text).toContain('Item A')
    })
  })

  describe('3. JsonExtractor & JsonlExtractor (json, jsonl)', () => {
    it('extracts nested objects, tabular arrays, minified JSON with offsets, and warns on duplicate keys', async () => {
      const json = `{
  "service": { "name": "orbit", "port": 8080 },
  "endpoints": [
    { "path": "/v1/kb", "method": "GET" },
    { "path": "/v1/bots", "method": "POST" }
  ],
  "dupKey": "first",
  "dupKey": "second"
}`
      const res = await jsonExtractor.extract({ bytes: toBytes(json) })
      expect(res.format).toBe('json')
      expect(res.warnings.some((w) => w.code === 'DUPLICATE_JSON_KEY')).toBe(true)
      expect(res.blocks.some((b) => b.location?.jsonPath === '$.service')).toBe(true)
      expect(
        res.blocks.some(
          (b) =>
            b.type === 'table' &&
            b.location?.jsonPath === '$.endpoints' &&
            b.table?.rows.length === 2
        )
      ).toBe(true)
      expect(res.text).toContain('"second"')
    })

    it('handles minified single-line JSON and rejects invalid JSON or excessive nesting', async () => {
      const min = '{"a":1,"b":{"c":[1,2,3]}}'
      const res = await jsonExtractor.extract({ bytes: toBytes(min) })
      expect(res.blocks.length).toBeGreaterThanOrEqual(1)
      expect(res.blocks[0].lineStart).toBe(1)

      await expect(jsonExtractor.extract({ bytes: toBytes('{bad json:') })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )

      const deepJson = `${'{"k":'.repeat(70)}1${'}'.repeat(70)}`
      await expect(jsonExtractor.extract({ bytes: toBytes(deepJson) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )
    })

    it('extracts JSONL incrementally, skips blank lines, and recovers malformed lines with warnings', async () => {
      const jsonl = [
        '{"event":"boot","ok":true}',
        '',
        '{broken_record',
        '{"event":"ready","ok":true}'
      ].join('\n')

      const res = await jsonlExtractor.extract({ bytes: toBytes(jsonl) })
      expect(res.format).toBe('jsonl')
      expect(res.blocks).toHaveLength(3)
      expect(res.blocks[0].location?.recordIndex).toBe(1)
      expect(res.blocks[0].location?.lineStart).toBe(1)
      expect(res.blocks[1].type).toBe('unknown')
      expect(res.blocks[1].location?.lineStart).toBe(3)
      expect(res.blocks[2].location?.recordIndex).toBe(3)
      expect(res.warnings.some((w) => w.code === 'MALFORMED_JSONL_RECORD')).toBe(true)
      expect(res.quality.fidelity).toBe('medium')
    })
  })

  describe('4. XmlExtractor (xml)', () => {
    it('preserves element hierarchy, attributes, namespaces, XPath, and line numbers', async () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<cfg:root xmlns:cfg="urn:orbit:config">
  <cfg:node id="n1">Alpha</cfg:node>
  <cfg:node id="n2">Beta</cfg:node>
</cfg:root>`
      const res = await xmlExtractor.extract({ bytes: toBytes(xml) })
      expect(res.format).toBe('xml')
      const n1 = res.blocks.find((b) => b.text.includes('Alpha'))
      expect(n1?.location?.xmlTag).toBe('cfg:node')
      expect(n1?.location?.xmlNamespace).toBe('urn:orbit:config')
      expect(n1?.location?.xpath).toBe('/cfg:root[1]/cfg:node[1]')
      expect(n1?.lineStart).toBe(3)
    })

    it('rejects DTD, ENTITY / billion-laughs, custom entity refs, and excessive nesting', async () => {
      const xxe = '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><root>&xxe;</root>'
      await expect(xmlExtractor.extract({ bytes: toBytes(xxe) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )

      const customEnt = '<root><x>&lol9;</x></root>'
      await expect(xmlExtractor.extract({ bytes: toBytes(customEnt) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )

      const deepXml = `${'<a>'.repeat(70)}ok${'</a>'.repeat(70)}`
      await expect(xmlExtractor.extract({ bytes: toBytes(deepXml) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )
    })
  })

  describe('5. Configuration Extractors (yaml, toml, ini)', () => {
    it('extracts multi-doc YAML with comments, paths, .yml alias, and rejects custom tags & alias bombs', async () => {
      const yamlDoc = `# Global settings
---
server:
  host: 127.0.0.1
  port: 8080 # HTTP port
---
worker:
  concurrency: 4
`
      const res = await yamlExtractor.extract({ bytes: toBytes(yamlDoc), filenameHint: 'cfg.yml' })
      expect(res.format).toBe('yaml')
      expect(res.blocks.some((b) => b.location?.configPath === 'server.port')).toBe(true)
      expect(res.text).toContain('# Global settings')
      expect(res.text).toContain('# HTTP port')

      const unsafeYaml = 'fn: !!js/function "function() { return 1 }"'
      await expect(yamlExtractor.extract({ bytes: toBytes(unsafeYaml) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )

      const aliases = Array.from({ length: 55 }, (_, i) => `k${i}: *base`).join('\n')
      const aliasBomb = `base: &base\n  x: 1\n${aliases}\n`
      await expect(yamlExtractor.extract({ bytes: toBytes(aliasBomb) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )
    })

    it('extracts TOML tables, nested tables, arrays of tables, dotted keys, comments, and rejects duplicates', async () => {
      const toml = `# Root header
app_name = "Orbit"
[server]
host = "localhost"
tls.enabled = true
[[routes]]
path = "/health"
`
      const res = await tomlExtractor.extract({ bytes: toBytes(toml) })
      expect(res.format).toBe('toml')
      expect(res.blocks.some((b) => b.location?.sectionName === 'server')).toBe(true)
      expect(
        res.blocks.some(
          (b) => b.location?.sectionName === 'routes' && b.metadata?.isArrayTable === true
        )
      ).toBe(true)

      const dupToml = '[s]\na = 1\na = 2\n'
      await expect(tomlExtractor.extract({ bytes: toBytes(dupToml) })).rejects.toThrowError(
        expect.objectContaining({ code: 'EXTRACTION_MALFORMED_INPUT' })
      )
    })

    it('extracts INI root, sections, empty values, comments, duplicate keys without overwriting, and malformed lines', async () => {
      const ini = `; leading comment
rootKey = yes
[db]
host = localhost
host = replica
emptyVal =
bad line without equals
[db]
port = 5432
`
      const res = await iniExtractor.extract({ bytes: toBytes(ini) })
      expect(res.format).toBe('ini')
      expect(res.warnings.some((w) => w.code === 'DUPLICATE_INI_KEY')).toBe(true)
      expect(res.warnings.some((w) => w.code === 'REPEATED_INI_SECTION')).toBe(true)
      expect(res.warnings.some((w) => w.code === 'MALFORMED_INI_LINE')).toBe(true)
      expect(res.text).toContain('host = localhost')
      expect(res.text).toContain('host = replica')
    })
  })

  describe('6. TSV Extractor (tsv)', () => {
    it('handles explicit headers, ragged rows, empty cells, quoted tabs/newlines, and UTF-8 BOM', async () => {
      const tsv = '\uFEFFid\tname\tnote\n1\tAlice\t"line1\nline2"\n2\t\n'
      const res = await tsvExtractor.extract({ bytes: toBytes(tsv), options: { hasHeader: true } })
      expect(res.format).toBe('tsv')
      expect(res.metadata.delimiter).toBe('\t')
      expect(res.metadata.encoding).toBe('utf-8-bom')
      expect(res.metadata.headerState).toBe('known')
      expect(res.warnings.some((w) => w.code === 'RAGGED_ROWS_DETECTED')).toBe(true)
      const tbl = res.blocks.find((b) => b.type === 'table')
      expect(tbl?.table?.headers).toEqual(['id', 'name', 'note'])
      expect(tbl?.table?.rows[0][2]).toBe('line1\nline2')
    })
  })

  describe('7. Source Code & SQL Extractors (js, jsx, ts, tsx, py, sql)', () => {
    it('extracts TS/TSX symbols, scopes, JSDoc, line ranges, JSX flags, and syntax diagnostics without execution', async () => {
      const tsx = `import React from 'react'

/** Renders status card */
export interface CardProps { readonly title: string }

export class Widget {
  private id = 'w1'
  constructor() {}
  public render(): React.ReactElement {
    return <div>{this.id}</div>
  }
  public helper(): string { return '${'x'.repeat(620)}'; }
}
`
      const res = await jsTsExtractor.extract({
        bytes: toBytes(tsx),
        filenameHint: 'Widget.tsx'
      })
      expect(res.format).toBe('tsx')
      expect(res.metadata.hasJsx).toBe(true)
      expect(
        res.blocks.some(
          (b) => b.location?.symbolName === 'CardProps' && b.location?.symbolKind === 'interface'
        )
      ).toBe(true)
      expect(
        res.blocks.some(
          (b) =>
            b.location?.symbolName === 'render' &&
            b.location?.scopePath === 'module.Widget' &&
            b.location?.declarationLineStart !== undefined
        )
      ).toBe(true)

      const brokenJs = 'function oops( { return 1;'
      const brokenRes = await jsTsExtractor.extract({ bytes: toBytes(brokenJs), formatHint: 'js' })
      expect(brokenRes.warnings.some((w) => w.code === 'SYNTAX_PARSE_DIAGNOSTIC')).toBe(true)
      expect(brokenRes.quality.fidelity).toBe('medium')
    })

    it('extracts Python imports, decorators, classes, functions, docstrings, and warns on unclosed strings', async () => {
      const py = `import os

@staticmethod
def compute(value: int) -> int:
    """Doubles value."""
    return value * 2

class Engine:
    def run(self):
        return True
`
      const res = await pythonExtractor.extract({ bytes: toBytes(py), filenameHint: 'engine.py' })
      expect(res.format).toBe('py')
      expect(res.blocks.some((b) => b.location?.symbolKind === 'import')).toBe(true)
      const fn = res.blocks.find((b) => b.location?.symbolName === 'compute')
      expect(fn?.text).toContain('@staticmethod')
      expect(fn?.metadata?.docstring).toBe('Doubles value.')
      expect(
        res.blocks.some(
          (b) => b.location?.symbolName === 'Engine' && b.location?.symbolKind === 'class'
        )
      ).toBe(true)

      const brokenPy = 'def bad():\n    s = """unclosed docstring\n'
      const brokenRes = await pythonExtractor.extract({ bytes: toBytes(brokenPy) })
      expect(brokenRes.warnings.some((w) => w.code === 'PARTIAL_PYTHON_SYNTAX')).toBe(true)
      expect(brokenRes.blocks[0].metadata?.partialSyntaxFallback).toBe(true)
    })

    it('scans SQL statements including dollar-quoting, compound BEGIN/END, comments, and schemas without executing SQL', async () => {
      const sql = `-- Schema initialization
CREATE TABLE public.users (
  id INTEGER PRIMARY KEY,
  note TEXT DEFAULT 'semi;colon inside string'
);
CREATE TRIGGER audit_trig AFTER INSERT ON public.users
BEGIN
  INSERT INTO public.audit_log(msg) VALUES ('ok;inner');
END;
CREATE FUNCTION echo_msg() RETURNS text AS $body$SELECT 'hi;there';$body$;
`
      const res = await sqlExtractor.extract({ bytes: toBytes(sql) })
      expect(res.format).toBe('sql')
      const codeBlocks = res.blocks.filter((b) => b.type === 'code')
      expect(codeBlocks).toHaveLength(3)
      expect(codeBlocks[0].location?.symbolName).toBe('users')
      expect(codeBlocks[0].location?.scopePath).toBe('public')
      expect(codeBlocks[1].location?.symbolName).toBe('audit_trig')
      expect(codeBlocks[1].text).toContain("VALUES ('ok;inner')")
      expect(codeBlocks[2].location?.symbolName).toBe('echo_msg')
    })
  })

  describe('8. LogExtractor & EmailExtractor (log, eml)', () => {
    it('extracts structured logs with stack traces, literal # lines, and explicit ANSI warning', async () => {
      const log = `\u001b[32m2026-12-01T10:00:00Z INFO [AuthSvc] traceId=tr-1 Boot ok\u001b[0m
# Not a Markdown Heading
2026-12-01T10:00:02Z ERROR [DbSvc] correlationId=req-7 Query failed
    at query (db.ts:12:4)
Caused by: timeout
unstructured log line without timestamp
`
      const res = await logExtractor.extract({ bytes: toBytes(log) })
      expect(res.format).toBe('log')
      expect(res.warnings.some((w) => w.code === 'ANSI_SEQUENCES_NORMALIZED')).toBe(true)
      expect(res.blocks.every((b) => b.type === 'paragraph')).toBe(true)
      const errBlock = res.blocks.find((b) => b.location?.logLevel === 'ERROR')
      expect(errBlock?.metadata?.hasStackTrace).toBe(true)
      expect(errBlock?.text).toContain('Caused by: timeout')
      expect(errBlock?.location?.correlationId).toBe('req-7')
    })

    it('extracts EML headers, RFC 2047 subject, multipart text/html inertly, and excludes binary attachment payloads', async () => {
      const eml = [
        'From: Alice <alice@example.test>',
        'To: Bob <bob@example.test>',
        'Subject: =?UTF-8?B?T3JiaXQgUmVwb3J0?=',
        'Date: Tue, 01 Dec 2026 09:00:00 +0000',
        'Message-ID: <msg-1@example.test>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="BOUND"',
        '',
        '--BOUND',
        'Content-Type: multipart/alternative; boundary="ALT"',
        '',
        '--ALT',
        'Content-Type: text/plain; charset="utf-8"',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Hello=20plain text body.',
        '--ALT',
        'Content-Type: text/html; charset="utf-8"',
        '',
        '<html><body><h1>HTML Body</h1><script>evil()</script><p>Safe HTML text.</p></body></html>',
        '--ALT--',
        '--BOUND',
        'Content-Type: image/png; name="diagram.png"',
        'Content-Disposition: attachment; filename="diagram.png"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('fake-png-binary-bytes').toString('base64'),
        '--BOUND--',
        ''
      ].join('\r\n')

      const res = await emailExtractor.extract({ bytes: toBytes(eml) })
      expect(res.format).toBe('eml')
      expect(res.metadata.emailSubject).toBe('Orbit Report')
      expect(res.text).not.toContain('evil()')
      expect(res.text).toContain('Hello plain text body.')
      expect(res.text).toContain('Safe HTML text.')
      expect(res.text).toContain('Attachment: diagram.png')
      expect(res.warnings.some((w) => w.code === 'EXCLUDED_EXECUTABLE_ELEMENTS')).toBe(true)
      expect(res.warnings.some((w) => w.code === 'ATTACHMENT_PAYLOAD_EXCLUDED')).toBe(true)
    })
  })

  describe('9. End-to-End Pipeline Integration (ExtractionService -> UDM -> Chunker -> ChunkCoverageEvaluator)', () => {
    const workerPath = path.resolve(process.cwd(), 'out/main/docx-parser-worker.js')
    const service = new DocumentExtractionService({
      boundary: new UtilityProcessExecutionBoundary(workerPath)
    })
    const chunker = new UniversalDocumentChunker()
    const evaluator = new ChunkCoverageEvaluator()

    const endToEndCases: Array<{
      readonly filename: string
      readonly expectedFormat: string
      readonly content: string
      readonly hasHeader?: boolean
    }> = [
      {
        filename: 'page.html',
        expectedFormat: 'html',
        content:
          '<!doctype html><html><head><title>Doc</title></head><body><h1>H1</h1><p>Body paragraph.</p></body></html>'
      },
      {
        filename: 'alias.htm',
        expectedFormat: 'html',
        content: '<html><body><p>HTM alias body.</p></body></html>'
      },
      {
        filename: 'data.json',
        expectedFormat: 'json',
        content: '{"project":"orbit","features":["local","byok"]}'
      },
      {
        filename: 'events.jsonl',
        expectedFormat: 'jsonl',
        content: '{"id":1,"status":"ok"}\n{"id":2,"status":"ok"}\n'
      },
      {
        filename: 'doc.xml',
        expectedFormat: 'xml',
        content: '<root xmlns="urn:test"><item code="A">Value</item></root>'
      },
      {
        filename: 'config.yaml',
        expectedFormat: 'yaml',
        content: 'database:\n  mode: wal\n  timeout: 30\n'
      },
      {
        filename: 'alias.yml',
        expectedFormat: 'yaml',
        content: 'service:\n  enabled: true\n'
      },
      {
        filename: 'settings.toml',
        expectedFormat: 'toml',
        content: '[app]\nname = "orbit"\n'
      },
      {
        filename: 'prefs.ini',
        expectedFormat: 'ini',
        content: '[general]\nmode = local\n'
      },
      {
        filename: 'table.tsv',
        expectedFormat: 'tsv',
        content: 'col1\tcol2\nalpha\tbeta\n',
        hasHeader: true
      },
      {
        filename: 'mod.js',
        expectedFormat: 'js',
        content: 'export function greet(n) { return "hi " + n; }'
      },
      {
        filename: 'comp.jsx',
        expectedFormat: 'jsx',
        content: 'export function Tag() { return <span>ok</span>; }'
      },
      {
        filename: 'typed.ts',
        expectedFormat: 'ts',
        content: 'export interface Cfg { ok: boolean }\nexport const run = (): boolean => true;'
      },
      {
        filename: 'view.tsx',
        expectedFormat: 'tsx',
        content: 'export const View = (): JSX.Element => <main>Ready</main>;'
      },
      {
        filename: 'script.py',
        expectedFormat: 'py',
        content: 'def add(a: int, b: int) -> int:\n    return a + b\n'
      },
      {
        filename: 'schema.sql',
        expectedFormat: 'sql',
        content: 'CREATE TABLE docs (id TEXT PRIMARY KEY);'
      },
      {
        filename: 'app.log',
        expectedFormat: 'log',
        content: '2026-12-01T08:00:00Z INFO [Main] Started'
      },
      {
        filename: 'mail.eml',
        expectedFormat: 'eml',
        content: 'From: a@example.test\r\nSubject: Hi\r\n\r\nEmail text content.\r\n'
      }
    ]

    it.each(endToEndCases)(
      'processes $filename end-to-end through DocumentExtractionService, UDM converter, UniversalDocumentChunker, and ChunkCoverageEvaluator',
      async ({ filename, expectedFormat, content, hasHeader }) => {
        const extracted = await service.extract({
          bytes: toBytes(content),
          filenameHint: filename,
          ...(hasHeader !== undefined ? { options: { hasHeader } } : {})
        })

        expect(extracted.format).toBe(expectedFormat)

        const universalDoc = documentExtractionResultToUniversalDocument(extracted, {
          originalFileName: filename
        })
        const chunked = chunker.chunk(universalDoc)
        const coverage = evaluator.evaluate(universalDoc, chunked)

        expect(chunked.chunks.length).toBeGreaterThan(0)
        expect(coverage.status).toBe('complete')
        expect(coverage.invalidSpanCount).toBe(0)
        expect(coverage.outOfBoundsSpanCount).toBe(0)
      }
    )
  })

  describe('10. UtilityProcess Execution Boundary, Cancellation, & Fail-Closed Behavior', () => {
    it('fails closed when isolated worker bundle path is missing for requiresUtilityProcess Priority 1 extractors', async () => {
      const missingBoundary = new UtilityProcessExecutionBoundary('/non-existent/worker.js')
      await expect(
        missingBoundary.execute(
          htmlExtractor,
          { bytes: toBytes('<p>hello</p>'), filenameHint: 'page.html' },
          {
            limits: {
              timeoutMs: 5000,
              maxInputSizeBytes: 1024 * 1024,
              maxOutputSizeBytes: 5 * 1024 * 1024,
              maxPages: 200
            }
          }
        )
      ).rejects.toThrowError(expect.objectContaining({ code: 'EXTRACTION_WORKER_UNAVAILABLE' }))
    })

    it('cancels EXTRACT_STRUCTURED worker execution cleanly on pre-aborted AbortSignal', async () => {
      const workerPath = path.resolve(process.cwd(), 'out/main/docx-parser-worker.js')
      const service = new DocumentExtractionService({
        boundary: new UtilityProcessExecutionBoundary(workerPath)
      })
      const ac = new AbortController()
      ac.abort()

      await expect(
        service.extract({
          bytes: toBytes('<root><a>hello</a></root>'),
          filenameHint: 'data.xml',
          signal: ac.signal
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'EXTRACTION_CANCELLED' }))
    })
  })
})
