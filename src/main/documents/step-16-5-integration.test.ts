import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto, { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'

const mockIpcHandlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      mockIpcHandlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      mockIpcHandlers.delete(channel)
    })
  },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: vi.fn()
}))
import {
  SUPPORTED_DOCUMENT_FORMATS,
  SUPPORTED_DOCUMENT_EXTENSIONS,
  DOCUMENT_EXTENSION_ALIASES,
  normalizeDocumentFormat,
  isSupportedDocumentFormat,
  isSupportedDocumentExtension
} from '../../shared/knowledge-documents'
import { KB_DOCS_IPC_CHANNELS } from '../../shared/ipc'
import { CITATION_FILE_TYPES, citationDtoSchema } from '../../shared/conversations'
import { runMigrations } from '../database/migrations/runner'
import { migrations } from '../database/migrations'
import {
  KnowledgeBaseRepository,
  KnowledgeSourceRepository,
  ExtractedDocumentRepository,
  DocumentValidationRepository,
  createKnowledgeSourceSchema
} from '../database/repositories'
import { DocumentFileValidator } from './document-file-validator'
import { DocumentStorageManager } from './document-storage-manager'
import { DocumentIngestionService } from './ingestion/document-ingestion-service'
import { DocumentLifecycleService } from './lifecycle/document-lifecycle-service'
import { DocumentQuarantineRecoveryService } from './lifecycle/document-quarantine-recovery'
import { FormatDetector } from './extraction/format-detector'
import { StaticDocumentSettingsProvider } from './document-settings'
import { registerDocumentIpcHandlers } from '../ipc/document-handlers'
import {
  buildSyntheticDocx,
  buildSyntheticXlsx,
  buildSyntheticPptx
} from './benchmarks/fixtures/office-generator'

function createMinimalValidPdf(text: string): Uint8Array {
  const escaped = text.replace(/[()\\]/g, '\\$&')
  const stream = `BT\n/F1 14 Tf\n72 720 Td\n(${escaped}) Tj\nET`
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj'
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += obj + '\n'
  }
  const startXref = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objs.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(body, 'latin1'))
}

function getAllIngestibleSamples(): ReadonlyArray<{
  readonly fileName: string
  readonly expectedFormat: (typeof SUPPORTED_DOCUMENT_FORMATS)[number]
  readonly searchToken: string
  readonly content: string | Uint8Array
}> {
  return [
    {
      fileName: 'notes.txt',
      expectedFormat: 'txt',
      searchToken: 'consensus',
      content:
        'Distributed consensus protocols rely on quorum replication and monotonic term numbers.'
    },
    {
      fileName: 'readme.text',
      expectedFormat: 'txt',
      searchToken: 'telemetry',
      content: 'Offline telemetry pipelines record structured timing events locally.'
    },
    {
      fileName: 'architecture.md',
      expectedFormat: 'md',
      searchToken: 'sandboxing',
      content: '# Security Model\n\nProcess sandboxing isolates all renderer windows from Node.\n'
    },
    {
      fileName: 'university_notes.markdown',
      expectedFormat: 'md',
      searchToken: 'Eigenvalues',
      content: '# Linear Algebra\n\nEigenvalues characterize invariant linear transformations.\n'
    },
    {
      fileName: 'brief.pdf',
      expectedFormat: 'pdf',
      searchToken: 'Quorum',
      content: createMinimalValidPdf('Quorum verification completed in local node.')
    },
    {
      fileName: 'spec.docx',
      expectedFormat: 'docx',
      searchToken: 'Modular',
      content: buildSyntheticDocx({
        title: 'System Specification',
        identifier: 'DOCX-16-5',
        headings: ['Architecture Overview'],
        tableRows: [['Modular', 'Pipeline']]
      })
    },
    {
      fileName: 'ledger.xlsx',
      expectedFormat: 'xlsx',
      searchToken: 'Operating',
      content: buildSyntheticXlsx({
        title: 'Ledger',
        identifier: 'XLSX-16-5',
        summaryRows: [
          ['Category', 'Amount'],
          ['Operating Budget', '42000']
        ],
        departmentRows: [
          ['Department', 'Headcount'],
          ['Engineering', '12']
        ]
      })
    },
    {
      fileName: 'roadmap.pptx',
      expectedFormat: 'pptx',
      searchToken: 'Milestone',
      content: buildSyntheticPptx({
        title: 'Roadmap',
        identifier: 'PPTX-16-5',
        slides: [
          { title: 'Milestone Review', paragraphs: ['Priority 1 formats integration complete.'] }
        ]
      })
    },
    {
      fileName: 'services.csv',
      expectedFormat: 'csv',
      searchToken: 'gateway',
      content: 'service,port,state\ngateway,8080,healthy\nindexer,9090,healthy\n'
    },
    {
      fileName: 'metrics.tsv',
      expectedFormat: 'tsv',
      searchToken: 'latency',
      content: 'metric\tunit\tvalue\nlatency\tms\t14\nthroughput\trps\t1200\n'
    },
    {
      fileName: 'portal.html',
      expectedFormat: 'html',
      searchToken: 'Semantic',
      content:
        '<!DOCTYPE html><html><head><title>Portal</title></head><body><main><h1>Semantic Markup</h1><p>Orbit extracts structured headings cleanly.</p></main></body></html>'
    },
    {
      fileName: 'legacy.htm',
      expectedFormat: 'html',
      searchToken: 'Canonical',
      content:
        '<!DOCTYPE html><html><head><title>Legacy</title></head><body><h1>Canonical Alias</h1><p>Imported htm files store under canonical html extension.</p></body></html>'
    },
    {
      fileName: 'manifest.json',
      expectedFormat: 'json',
      searchToken: 'sovereign',
      content: '{"workspace":{"mode":"sovereign","features":["offline","encrypted"]}}'
    },
    {
      fileName: 'events.jsonl',
      expectedFormat: 'jsonl',
      searchToken: 'snapshot',
      content:
        '{"seq":1,"event":"snapshot","status":"ok"}\n{"seq":2,"event":"flush","status":"ok"}\n'
    },
    {
      fileName: 'catalog.xml',
      expectedFormat: 'xml',
      searchToken: 'catalog',
      content:
        '<?xml version="1.0" encoding="UTF-8"?><catalog xmlns="https://orbit.local/xml"><entry id="e1"><label>Knowledge Index</label></entry></catalog>'
    },
    {
      fileName: 'settings.yaml',
      expectedFormat: 'yaml',
      searchToken: 'checkpoint',
      content: 'sqlite:\n  journal_mode: wal\n  checkpoint: 1000\n'
    },
    {
      fileName: 'deployment.yml',
      expectedFormat: 'yaml',
      searchToken: 'isolated',
      content: 'runtime:\n  worker: isolated\n  retries: 3\n'
    },
    {
      fileName: 'pyproject.toml',
      expectedFormat: 'toml',
      searchToken: 'validator',
      content: 'title = "Workspace"\n[modules]\nvalidator = "strict"\n'
    },
    {
      fileName: 'app.ini',
      expectedFormat: 'ini',
      searchToken: 'retention',
      content: '[audit]\nretention = 90\nmode = local\n'
    },
    {
      fileName: 'helper.js',
      expectedFormat: 'js',
      searchToken: 'formatSummary',
      content: 'export function formatSummary(title) {\n  return title.trim().toUpperCase();\n}\n'
    },
    {
      fileName: 'badge.jsx',
      expectedFormat: 'jsx',
      searchToken: 'BadgeWidget',
      content:
        'export function BadgeWidget({ label }) {\n  return <span className="pill">{label}</span>;\n}\n'
    },
    {
      fileName: 'planner.ts',
      expectedFormat: 'ts',
      searchToken: 'ExecutionPlan',
      content:
        'export interface ExecutionPlan {\n  readonly id: string;\n}\nexport function createExecutionPlan(id: string): ExecutionPlan {\n  return { id };\n}\n'
    },
    {
      fileName: 'panel.tsx',
      expectedFormat: 'tsx',
      searchToken: 'PanelHeader',
      content:
        'export function PanelHeader({ heading }: { heading: string }) {\n  return <header><h2>{heading}</h2></header>;\n}\n'
    },
    {
      fileName: 'pipeline.py',
      expectedFormat: 'py',
      searchToken: 'tokenize_batch',
      content:
        'def tokenize_batch(items: list[str]) -> list[str]:\n    """Split normalized batch."""\n    return [item.strip() for item in items]\n'
    },
    {
      fileName: 'schema.sql',
      expectedFormat: 'sql',
      searchToken: 'audit_ledger',
      content:
        'CREATE TABLE audit_ledger (\n  id INTEGER PRIMARY KEY,\n  actor TEXT NOT NULL\n);\nSELECT id, actor FROM audit_ledger;\n'
    },
    {
      fileName: 'runtime.log',
      expectedFormat: 'log',
      searchToken: 'Compaction',
      content:
        '2026-12-12T10:00:00Z INFO [Compaction] \x1b[32mCompleted segment merge\x1b[0m\n2026-12-12T10:00:01Z WARN [Compaction] Slow page flush\n'
    },
    {
      fileName: 'signoff.eml',
      expectedFormat: 'eml',
      searchToken: 'Verification',
      content:
        'From: Reviewer <reviewer@example.org>\r\nTo: Team <team@example.org>\r\nSubject: Offline Verification Complete\r\nDate: Sat, 12 Dec 2026 10:00:00 +0000\r\nMessage-ID: <signoff-1@example.org>\r\nContent-Type: text/plain; charset="utf-8"\r\n\r\nAll verification gates passed in local execution.\r\n'
    }
  ]
}

describe('Step 16.5 Integration: Validation, Storage, Migration, IPC, and End-to-End Ingestion', () => {
  let tempDir: string
  let documentsDir: string
  let db: Database.Database
  let kbRepo: KnowledgeBaseRepository
  let sourceRepo: KnowledgeSourceRepository
  let extractedRepo: ExtractedDocumentRepository
  let validationRepo: DocumentValidationRepository
  let validator: DocumentFileValidator
  let storageManager: DocumentStorageManager
  let ingestionService: DocumentIngestionService
  let lifecycleService: DocumentLifecycleService
  let defaultKbId: string
  let secondKbId: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-step-16-5-'))
    documentsDir = path.join(tempDir, 'documents')
    fs.mkdirSync(documentsDir, { recursive: true })

    db = new Database(path.join(tempDir, 'workspace.db'))
    db.pragma('foreign_keys = ON')
    runMigrations(db, migrations)

    kbRepo = new KnowledgeBaseRepository(db)
    sourceRepo = new KnowledgeSourceRepository(db)
    extractedRepo = new ExtractedDocumentRepository(db)
    validationRepo = new DocumentValidationRepository(db)

    defaultKbId = kbRepo.create({ name: 'Primary Research KB' }).id
    secondKbId = kbRepo.create({ name: 'Isolated Secondary KB' }).id

    const settings = new StaticDocumentSettingsProvider()
    validator = new DocumentFileValidator(settings)
    storageManager = new DocumentStorageManager({ documentsDir })

    ingestionService = new DocumentIngestionService({
      db,
      sourceRepository: sourceRepo,
      extractedDocumentRepository: extractedRepo,
      validationRepository: validationRepo,
      validator,
      storageManager,
      settingsProvider: settings
    })

    lifecycleService = new DocumentLifecycleService({
      db,
      sourceRepository: sourceRepo,
      extractedDocumentRepository: extractedRepo,
      validationRepository: validationRepo,
      storageManager,
      settingsProvider: settings
    })
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // Windows temp cleanup tolerance
    }
  })

  function writeFixture(fileName: string, content: string | Uint8Array): string {
    const filePath = path.join(tempDir, fileName)
    fs.writeFileSync(filePath, content)
    return filePath
  }

  describe('A. Unified Format Contracts & DocumentFileValidator', () => {
    it('defines 23 canonical formats, 27 extensions, and canonical alias normalization', () => {
      expect(SUPPORTED_DOCUMENT_FORMATS).toHaveLength(23)
      expect(SUPPORTED_DOCUMENT_EXTENSIONS).toHaveLength(27)
      expect(CITATION_FILE_TYPES).toEqual(SUPPORTED_DOCUMENT_FORMATS)

      expect(DOCUMENT_EXTENSION_ALIASES).toEqual({
        text: 'txt',
        markdown: 'md',
        htm: 'html',
        yml: 'yaml'
      })

      expect(normalizeDocumentFormat('.HTM')).toBe('html')
      expect(normalizeDocumentFormat('.YML')).toBe('yaml')
      expect(normalizeDocumentFormat('MARKDOWN')).toBe('md')
      expect(normalizeDocumentFormat('Text')).toBe('txt')
      expect(normalizeDocumentFormat('.exe')).toBeNull()
      expect(isSupportedDocumentFormat('html')).toBe(true)
      expect(isSupportedDocumentFormat('htm')).toBe(false)
      expect(isSupportedDocumentExtension('htm')).toBe(true)
    })

    it('validates all 27 accepted extensions and uppercase variations with canonical fileType', async () => {
      const samples = getAllIngestibleSamples()
      expect(samples).toHaveLength(27)

      for (const sample of samples) {
        const lowerPath = writeFixture(sample.fileName, sample.content)
        const lowerResult = await validator.validate(lowerPath)
        expect(lowerResult.fileType).toBe(sample.expectedFormat)
        expect(lowerResult.extension).toBe(sample.expectedFormat)
        expect(lowerResult.originalFileName).toBe(sample.fileName)

        const dotIdx = sample.fileName.lastIndexOf('.')
        const upperFileName =
          sample.fileName.slice(0, dotIdx) + sample.fileName.slice(dotIdx).toUpperCase()
        const upperPath = writeFixture(`UPPER_${upperFileName}`, sample.content)
        const upperResult = await validator.validate(upperPath)
        expect(upperResult.fileType).toBe(sample.expectedFormat)
        expect(upperResult.originalFileName).toBe(`UPPER_${upperFileName}`)
      }
    })

    it('rejects binary/signature spoofing and disallowed control characters across text formats', async () => {
      // PDF renamed to .json
      const fakeJsonPdf = writeFixture('masquerade.json', '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n')
      await expect(validator.validate(fakeJsonPdf)).rejects.toThrow(
        expect.objectContaining({ code: 'CONTENT_EXTENSION_MISMATCH' })
      )

      // ZIP renamed to .html
      const fakeHtmlZip = writeFixture(
        'masquerade.html',
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
      )
      await expect(validator.validate(fakeHtmlZip)).rejects.toThrow(
        expect.objectContaining({ code: 'CONTENT_EXTENSION_MISMATCH' })
      )

      // Executable / binary NUL bytes renamed to .txt, .html, .log
      for (const name of ['program.txt', 'binary.html', 'binary.log']) {
        const binPath = writeFixture(
          name,
          Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00])
        )
        await expect(validator.validate(binPath)).rejects.toThrow(
          expect.objectContaining({ code: 'INVALID_UTF8' })
        )
      }

      // ESC (0x1b) permitted ONLY in .log, rejected in .txt/.json/.py
      const ansiBytes = Buffer.from('2026-12-12 INFO \x1b[32mOK\x1b[0m\n', 'utf8')
      const logResult = await validator.validate(writeFixture('colored.log', ansiBytes))
      expect(logResult.fileType).toBe('log')

      for (const name of ['colored.txt', 'colored.json', 'colored.py']) {
        await expect(validator.validate(writeFixture(name, ansiBytes))).rejects.toThrow(
          expect.objectContaining({ code: 'INVALID_UTF8' })
        )
      }
    })

    it('handles UTF-8 BOM, UTF-16 LE/BE BOM, rejects invalid UTF-16 and AbortSignal cancellation', async () => {
      // UTF-16 LE BOM valid TSV
      const utf16LePayload = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from('col1\tcol2\nval1\tval2\n', 'utf16le')
      ])
      const tsvRes = await validator.validate(writeFixture('utf16le.tsv', utf16LePayload))
      expect(tsvRes.fileType).toBe('tsv')

      // UTF-16 BE BOM valid JSON
      const jsonText = '{"status":"ok"}'
      const leBuf = Buffer.from(jsonText, 'utf16le')
      const beSwapped = Buffer.allocUnsafe(leBuf.length)
      for (let i = 0; i < leBuf.length; i += 2) {
        beSwapped[i] = leBuf[i + 1]
        beSwapped[i + 1] = leBuf[i]
      }
      const utf16BePayload = Buffer.concat([Buffer.from([0xfe, 0xff]), beSwapped])
      const jsonRes = await validator.validate(writeFixture('utf16be.json', utf16BePayload))
      expect(jsonRes.fileType).toBe('json')

      // Corrupt odd-byte UTF-16 starting with FF FE
      const badUtf16 = Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42])
      await expect(validator.validate(writeFixture('corrupt.tsv', badUtf16))).rejects.toThrow(
        expect.objectContaining({ code: 'INVALID_UTF8' })
      )

      // Cancellation before validation
      const controller = new AbortController()
      controller.abort()
      await expect(
        validator.validate(writeFixture('cancel.json', '{"a":1}'), controller.signal)
      ).rejects.toThrow(expect.objectContaining({ code: 'IMPORT_CANCELLED' }))
    })
  })

  describe('B. DocumentStorageManager & Quarantine Canonicalization', () => {
    it('stores aliases under canonical extensions and deletes identically by alias or canonical format', async () => {
      const aliasCases: Array<{
        rawExt: string
        canonical: string
        fileName: string
        body: string
      }> = [
        { rawExt: 'htm', canonical: 'html', fileName: 'page.HTM', body: '<h1>Hi</h1>' },
        { rawExt: 'yml', canonical: 'yaml', fileName: 'app.YML', body: 'port: 8080\n' },
        { rawExt: 'markdown', canonical: 'md', fileName: 'guide.MARKDOWN', body: '# Guide\n' },
        { rawExt: 'text', canonical: 'txt', fileName: 'readme.TEXT', body: 'Plain text\n' }
      ]

      for (const item of aliasCases) {
        const sourceId = randomUUID()
        const srcPath = writeFixture(item.fileName, item.body)
        const stat = fs.statSync(srcPath)
        const hash = crypto.createHash('sha256').update(item.body).digest('hex')

        const stored = await storageManager.storeOriginal({
          knowledgeBaseId: defaultKbId,
          sourceId,
          extension: item.rawExt as (typeof SUPPORTED_DOCUMENT_EXTENSIONS)[number],
          sourcePath: srcPath,
          expectedSize: stat.size,
          expectedHash: hash
        })

        expect(stored.relativeFilePath).toBe(`originals/${sourceId}.${item.canonical}`)
        expect(storageManager.resolveOriginalPath(defaultKbId, sourceId, item.canonical)).toBe(
          stored.storagePath
        )
        expect(storageManager.resolveOriginalPath(defaultKbId, sourceId, item.rawExt)).toBe(
          stored.storagePath
        )

        const deleted = await storageManager.removeOriginal(defaultKbId, sourceId, item.rawExt)
        expect(deleted).toBe(true)
        expect(fs.existsSync(stored.storagePath)).toBe(false)
      }
    })

    it('recovers quarantined Priority 1 original files via DocumentQuarantineRecoveryService', async () => {
      const sourceId = randomUUID()
      const filePath = writeFixture('app.json', '{"service":"orbit"}')
      const ingested = await ingestionService.ingest({ knowledgeBaseId: defaultKbId, filePath })
      expect(ingested.status).toBe('completed')
      if (ingested.status !== 'completed') return

      const origPath = storageManager.resolveOriginalPath(defaultKbId, ingested.sourceId, 'json')
      const originalsDir = path.dirname(origPath)
      const qPath = path.join(originalsDir, `.quarantine_${ingested.sourceId}_${sourceId}.json`)
      fs.renameSync(origPath, qPath)

      const recovery = new DocumentQuarantineRecoveryService({
        storageManager,
        sourceRepository: sourceRepo
      })
      const report = await recovery.recover()
      expect(report.recoveredCount).toBe(1)
      expect(report.errors).toEqual([])
      expect(fs.existsSync(origPath)).toBe(true)
    })
  })

  describe('C. FormatDetector Ambiguous Content Disambiguation', () => {
    it('prevents # comments in .py, .yaml, .yml, .ini, .log, .sql from misclassifying as md', () => {
      const pyBytes = Buffer.from('# Python comment\ndef run():\n    return 1\n')
      const yamlBytes = Buffer.from('# YAML config\nkey: value\n')
      const iniBytes = Buffer.from('# INI config\n[core]\ndebug = false\n')
      const logBytes = Buffer.from('# Log banner\n2026-12-12T10:00:00Z INFO \x1b[32mok\x1b[0m\n')
      const sqlBytes = Buffer.from('# MySQL style comment\nSELECT 1;\n')

      expect(FormatDetector.detect(pyBytes, 'script.py', undefined, 'py')).toMatchObject({
        canonicalFormat: 'py',
        isBinary: false
      })
      expect(FormatDetector.detect(yamlBytes, 'cfg.yml', undefined, 'yml')).toMatchObject({
        canonicalFormat: 'yaml',
        isBinary: false
      })
      expect(FormatDetector.detect(iniBytes, 'opts.ini', undefined, 'ini')).toMatchObject({
        canonicalFormat: 'ini',
        isBinary: false
      })
      expect(FormatDetector.detect(logBytes, 'run.log', undefined, 'log')).toMatchObject({
        canonicalFormat: 'log',
        isBinary: false
      })
      expect(FormatDetector.detect(sqlBytes, 'q.sql', undefined, 'sql')).toMatchObject({
        canonicalFormat: 'sql',
        isBinary: false
      })
    })
  })

  describe('D. Repository, Citation Schema, and IPC Dialog Filters', () => {
    it('validates all 23 canonical formats in repository and citation Zod schemas', () => {
      const sampleKbId = randomUUID()
      const sampleSrcId = randomUUID()
      const sampleChunkId = randomUUID()
      const validHash = 'a'.repeat(64)

      for (const fmt of SUPPORTED_DOCUMENT_FORMATS) {
        const repoParse = createKnowledgeSourceSchema.safeParse({
          id: sampleSrcId,
          knowledge_base_id: sampleKbId,
          file_name: `doc.${fmt}`,
          original_file_name: `doc.${fmt}`,
          relative_file_path: `originals/${sampleSrcId}.${fmt}`,
          file_type: fmt,
          mime_type: 'application/octet-stream',
          file_size: 42,
          content_hash: validHash
        })
        expect(repoParse.success).toBe(true)

        const citeParse = citationDtoSchema.safeParse({
          citationNumber: 1,
          sourceId: sampleSrcId,
          chunkId: sampleChunkId,
          fileName: `doc.${fmt}`,
          fileType: fmt,
          pageNumber: null,
          headingPath: null,
          chunkIndex: 0
        })
        expect(citeParse.success).toBe(true)
      }

      // Aliases are uncanonical and rejected directly by persistence and citation DTOs
      expect(
        createKnowledgeSourceSchema.safeParse({
          id: sampleSrcId,
          knowledge_base_id: sampleKbId,
          file_name: 'legacy.htm',
          original_file_name: 'legacy.htm',
          relative_file_path: `originals/${sampleSrcId}.htm`,
          file_type: 'htm',
          mime_type: 'text/html',
          file_size: 42,
          content_hash: validHash
        }).success
      ).toBe(false)
    })

    it('exposes all 27 accepted extensions in document picker IPC dialog and handles end-to-end import', async () => {
      const jsonPath = writeFixture('ipc-import.JSON', '{"endpoint":"ipc_verified"}')
      let capturedDialogFilters: Electron.FileFilter[] | undefined

      const envMap = process.env as Record<string, string | undefined>
      const prevRendererUrl = envMap['ELECTRON_RENDERER_URL']
      envMap['ELECTRON_RENDERER_URL'] = 'http://localhost:5173'
      const mainFrame = { url: 'http://localhost:5173/index.html' }
      const mockWindow = {
        isDestroyed: () => false,
        webContents: { mainFrame }
      }
      mockIpcHandlers.clear()

      try {
        registerDocumentIpcHandlers({
          getMainWindow: () => mockWindow as unknown as Electron.BrowserWindow,
          ingestionService,
          sourceRepository: sourceRepo,
          dialogOps: {
            showOpenDialog: async (_win, opts) => {
              capturedDialogFilters = opts.filters
              return { canceled: false, filePaths: [jsonPath] }
            }
          }
        })

        const selectHandler = mockIpcHandlers.get(KB_DOCS_IPC_CHANNELS.SELECT_AND_IMPORT)
        expect(selectHandler).toBeDefined()

        const dto = (await selectHandler!(
          { sender: mockWindow.webContents, senderFrame: mainFrame },
          { knowledgeBaseId: defaultKbId }
        )) as { status: string; source: { fileType: string; originalFileName: string } }

        expect(dto.status).toBe('completed')
        expect(dto.source.fileType).toBe('json')
        expect(dto.source.originalFileName).toBe('ipc-import.JSON')

        const primaryFilter = capturedDialogFilters?.find((f) => f.name === 'Supported Documents')
        expect(primaryFilter).toBeDefined()
        for (const ext of SUPPORTED_DOCUMENT_EXTENSIONS) {
          expect(primaryFilter!.extensions).toContain(ext)
        }
      } finally {
        if (prevRendererUrl === undefined) {
          delete envMap['ELECTRON_RENDERER_URL']
        } else {
          envMap['ELECTRON_RENDERER_URL'] = prevRendererUrl
        }
      }
    })
  })

  describe('E & F. End-to-End Ingestion, FTS5 Search, Lifecycle, Isolation & Failure Rollback', () => {
    it(
      'ingests all 27 extension fixtures end-to-end with SQLite, UDM, validation, FTS5, and KB isolation',
      { timeout: 60000 },
      async () => {
        const samples = getAllIngestibleSamples()

        for (const sample of samples) {
          const filePath = writeFixture(`e2e_${sample.fileName}`, sample.content)
          const res = await ingestionService.ingest({
            knowledgeBaseId: defaultKbId,
            filePath
          })

          expect(res.status, `Expected completed ingestion for ${sample.fileName}`).toBe(
            'completed'
          )
          if (res.status !== 'completed') continue

          expect(res.source.file_type).toBe(sample.expectedFormat)
          expect(res.source.original_file_name).toBe(`e2e_${sample.fileName}`)
          expect(res.source.indexing_status).toBe('completed')
          expect(res.relativeFilePath).toBe(`originals/${res.sourceId}.${sample.expectedFormat}`)
          expect(res.universalDocument?.format).toBe(sample.expectedFormat)
          expect(res.totalChunks).toBeGreaterThanOrEqual(1)
          expect(res.totalTokens).toBeGreaterThan(0)
          expect(res.preservationReport?.chunkCoverageStatus).toBe('complete')

          const persistedDoc = extractedRepo.get(res.sourceId, defaultKbId)
          expect(persistedDoc).not.toBeNull()
          expect(persistedDoc!.format).toBe(sample.expectedFormat)

          const persistedReport = validationRepo.getReport(res.sourceId, defaultKbId)
          expect(persistedReport).not.toBeNull()
          expect(persistedReport!.chunkCoverageStatus).toBe('complete')

          // Verify FTS5 indexing finds searchable content only within defaultKbId
          const matchesPrimary = sourceRepo.searchChunks(defaultKbId, sample.searchToken, 20)
          expect(
            matchesPrimary.some((m) => m.source_id === res.sourceId),
            `Expected FTS5 match for '${sample.searchToken}' in ${sample.fileName}`
          ).toBe(true)

          const matchesOtherKb = sourceRepo.searchChunks(secondKbId, sample.searchToken, 20)
          expect(matchesOtherKb).toEqual([])
        }
      }
    )

    it(
      'supports duplicate detection, reindexing, deletion cleanup, and clean rollback on extraction failure',
      { timeout: 20000 },
      async () => {
        // 1. Ingest alias .yml
        const yamlPath = writeFixture('service.yml', 'service:\n  name: telemetry\n  port: 7070\n')
        const first = await ingestionService.ingest({
          knowledgeBaseId: defaultKbId,
          filePath: yamlPath
        })
        expect(first.status).toBe('completed')
        if (first.status !== 'completed') return

        // 2. Duplicate detection on identical bytes
        const dup = await ingestionService.ingest({
          knowledgeBaseId: defaultKbId,
          filePath: yamlPath
        })
        expect(dup.status).toBe('duplicate')

        // 3. Reindex via DocumentLifecycleService
        const reindexed = await lifecycleService.reindex({
          knowledgeBaseId: defaultKbId,
          sourceId: first.sourceId
        })
        expect(reindexed.status).toBe('completed')
        expect(reindexed.source.fileType).toBe('yaml')
        expect(reindexed.source.originalFileName).toBe('service.yml')

        // 4. Delete cleans SQLite, FTS5, and canonical stored file
        const storedPath = storageManager.resolveOriginalPath(defaultKbId, first.sourceId, 'yaml')
        expect(fs.existsSync(storedPath)).toBe(true)

        const deleted = await lifecycleService.delete({
          knowledgeBaseId: defaultKbId,
          sourceId: first.sourceId
        })
        expect(deleted.success).toBe(true)
        expect(deleted.fileCleaned).toBe(true)
        expect(fs.existsSync(storedPath)).toBe(false)
        expect(sourceRepo.getById(first.sourceId, defaultKbId)).toBeNull()
        expect(sourceRepo.searchChunks(defaultKbId, 'telemetry', 10)).toEqual([])

        // 5. Extraction failure (XXE DTD XML) rolls back partial persistence completely
        const xxePath = writeFixture(
          'xxe.xml',
          '<?xml version="1.0"?><!DOCTYPE root [<!ENTITY x SYSTEM "file:///etc/passwd">]><root>&x;</root>'
        )
        await expect(
          ingestionService.ingest({ knowledgeBaseId: defaultKbId, filePath: xxePath })
        ).rejects.toThrow()

        const failedSources = sourceRepo
          .listByKnowledgeBase(defaultKbId)
          .filter((s) => s.original_file_name === 'xxe.xml')
        expect(failedSources).toHaveLength(1)
        expect(failedSources[0].indexing_status).toBe('failed')
        expect(sourceRepo.getChunksBySourceId(failedSources[0].id, defaultKbId)).toEqual([])
        expect(extractedRepo.get(failedSources[0].id, defaultKbId)).toBeNull()
        expect(validationRepo.getReport(failedSources[0].id, defaultKbId)).toBeNull()
      }
    )
  })
})
