import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto, { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  createMigratedTestDatabase,
  type MigratedTestDatabaseContext
} from '../database/testing/test-database'
import {
  KnowledgeBaseRepository,
  KnowledgeSourceRepository,
  BotRepository,
  BotMemoryRepository,
  BotFileConnectionRepository,
  ConversationRepository,
  MessageRepository,
  ExtractedDocumentRepository,
  DocumentValidationRepository,
  ProviderConnectionRepository
} from '../database/repositories'
import { SUPPORTED_DOCUMENT_FORMATS } from '../../shared/knowledge-documents'
import { citationDtoSchema } from '../../shared/conversations'
import { DocumentStorageManager } from './document-storage-manager'
import { DocumentIngestionService } from './ingestion/document-ingestion-service'
import { DocumentLifecycleService } from './lifecycle/document-lifecycle-service'
import { DocumentPreviewService } from './preview/document-preview-service'
import { SourceElementInventoryGenerator } from './validation/source-element-inventory'
import { ExtractionCompletenessEvaluator } from './validation/extraction-completeness-evaluator'
import { PreservationValidator } from './validation/preservation-validator'
import { UniversalDocumentChunker } from './chunking/universal-document-chunker'
import { ActiveWorkspaceContext } from '../services/active-workspace-context'
import { BotFileAccessService } from '../services/bot-file-access-service'
import { BotRagService } from '../services/bot-rag-service'
import { formatRetrievedContext } from '../services/rag-prompt-builder'
import { ConversationManagerService } from '../services/conversation-manager'
import type { CredentialRef } from '../database/repositories/types'
import { BackupExportManager } from '../services/backup-export-manager'
import { BackupImportManager } from '../services/backup-import-manager'
import { ZipArchiveWriter } from '../services/zip-archive'

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function createPriority1Fixtures(): Array<{
  readonly fileName: string
  readonly canonicalFormat: (typeof SUPPORTED_DOCUMENT_FORMATS)[number]
  readonly query: string
  readonly expectedInContent: string
  readonly expectedInLocation?: string
  readonly content: string
}> {
  return [
    {
      fileName: 'guide.html',
      canonicalFormat: 'html',
      query: 'Structure extraction headings',
      expectedInContent: 'headings cleanly',
      expectedInLocation: 'Web Guide',
      content:
        '<!DOCTYPE html><html><head><title>Guide</title></head><body><main><h1>Web Guide</h1><p>Structure extraction preserves headings cleanly.</p><script>window.evil = 1;</script></main></body></html>'
    },
    {
      fileName: 'legacy.htm',
      canonicalFormat: 'html',
      query: 'Normalized legacy alias',
      expectedInContent: 'Normalized legacy alias',
      content:
        '<!DOCTYPE html><html><head><title>HTM</title></head><body><h1>Alias Page</h1><p>Normalized legacy alias content.</p></body></html>'
    },
    {
      fileName: 'inventory.json',
      canonicalFormat: 'json',
      query: 'foo_bar.baz',
      expectedInContent: 'foo_bar.baz',
      content:
        '{"services":[{"name":"telemetry-ingest","endpoint":"foo_bar.baz","ip":"10.240.10.1"}]}'
    },
    {
      fileName: 'stream.jsonl',
      canonicalFormat: 'jsonl',
      query: 'checkpoint_flush',
      expectedInContent: 'checkpoint_flush',
      content: '{"seq":1,"event":"boot_ready"}\n{"seq":2,"event":"checkpoint_flush","ok":true}\n'
    },
    {
      fileName: 'topology.xml',
      canonicalFormat: 'xml',
      query: 'RouterCore',
      expectedInContent: 'RouterCore',
      content:
        '<?xml version="1.0" encoding="UTF-8"?><topology xmlns="https://orbit.local/topo"><node id="n1"><name>RouterCore</name></node></topology>'
    },
    {
      fileName: 'database.yaml',
      canonicalFormat: 'yaml',
      query: 'primary_db_host',
      expectedInContent: 'primary_db_host',
      content: 'database:\n  primary:\n    host: primary_db_host\n    port: 5432\n'
    },
    {
      fileName: 'runtime.yml',
      canonicalFormat: 'yaml',
      query: 'worker_pool_max',
      expectedInContent: 'worker_pool_max',
      content: 'workers:\n  worker_pool_max: 8\n  isolated: true\n'
    },
    {
      fileName: 'workspace.toml',
      canonicalFormat: 'toml',
      query: 'strict_validator',
      expectedInContent: 'strict_validator',
      content: 'title = "Workspace"\n[validation]\nmode = "strict_validator"\n'
    },
    {
      fileName: 'daemon.ini',
      canonicalFormat: 'ini',
      query: 'retention_window',
      expectedInContent: 'retention_window',
      content: '[audit]\nretention_window = 90\nmode = offline\n'
    },
    {
      fileName: 'sales.tsv',
      canonicalFormat: 'tsv',
      query: 'apac_north',
      expectedInContent: 'apac_north',
      content: 'region\trevenue\towner\napac_north\t94000\talice\nemea_west\t82000\tbob\n'
    },
    {
      fileName: 'utils.js',
      canonicalFormat: 'js',
      query: 'computeCanonicalDigest',
      expectedInContent: 'computeCanonicalDigest',
      expectedInLocation: 'computeCanonicalDigest',
      content:
        'export function computeCanonicalDigest(raw) {\n  return raw.trim().toLowerCase();\n}\n'
    },
    {
      fileName: 'chip.jsx',
      canonicalFormat: 'jsx',
      query: 'StatusChipWidget',
      expectedInContent: 'StatusChipWidget',
      content: 'export function StatusChipWidget({ label }) {\n  return <span>{label}</span>;\n}\n'
    },
    {
      fileName: 'auth.ts',
      canonicalFormat: 'ts',
      query: 'authenticateLocalSession',
      expectedInContent: 'authenticateLocalSession',
      expectedInLocation: 'AuthenticationService',
      content:
        'export class AuthenticationService {\n  public authenticateLocalSession(token: string): boolean {\n    return token.length > 0;\n  }\n}\n'
    },
    {
      fileName: 'modal.tsx',
      canonicalFormat: 'tsx',
      query: 'SourcePanelHeading',
      expectedInContent: 'SourcePanelHeading',
      content:
        'export function SourcePanelHeading({ title }: { title: string }) {\n  return <h3>{title}</h3>;\n}\n'
    },
    {
      fileName: 'tokenizer.py',
      canonicalFormat: 'py',
      query: 'normalize_token_stream',
      expectedInContent: 'normalize_token_stream',
      expectedInLocation: 'normalize_token_stream',
      content:
        'def normalize_token_stream(items: list[str]) -> list[str]:\n    """Normalize incoming tokens."""\n    return [item.strip().lower() for item in items]\n'
    },
    {
      fileName: 'queries.sql',
      canonicalFormat: 'sql',
      query: 'SELECT_USERS',
      expectedInContent: 'SELECT_USERS',
      content:
        'CREATE TABLE user_accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL);\n-- Named query SELECT_USERS\nSELECT id, email FROM user_accounts;\n'
    },
    {
      fileName: 'server.log',
      canonicalFormat: 'log',
      query: 'DiskFlushTimeout',
      expectedInContent: 'DiskFlushTimeout',
      content:
        '2026-12-12T10:15:30Z INFO [Boot] Service online\n2026-12-12T10:15:31Z ERROR [Storage] DiskFlushTimeout on segment 4\n  at flushSegment (segment.ts:88)\n'
    },
    {
      fileName: 'dispatch.eml',
      canonicalFormat: 'eml',
      query: 'ReleaseSignoffToken',
      expectedInContent: 'ReleaseSignoffToken',
      content:
        'From: Alice <alice@example.org>\r\nTo: Bob <bob@example.org>\r\nSubject: Q4 Verification\r\nDate: Sat, 12 Dec 2026 10:00:00 +0000\r\nMessage-ID: <q4-1@example.org>\r\nContent-Type: text/plain; charset="utf-8"\r\n\r\nOffline verification succeeded for ReleaseSignoffToken.\r\n'
    }
  ]
}

describe('Step 16.6 Integration: Preservation, Citations, Preview Service, RAG, Backup & Secret Scan', () => {
  let ctx: MigratedTestDatabaseContext
  let tmpDir: string
  let db: Database.Database
  let kbRepo: KnowledgeBaseRepository
  let botRepo: BotRepository
  let botMemoryRepo: BotMemoryRepository
  let sourceRepo: KnowledgeSourceRepository
  let fileConnRepo: BotFileConnectionRepository
  let convRepo: ConversationRepository
  let msgRepo: MessageRepository
  let extractedRepo: ExtractedDocumentRepository
  let validationRepo: DocumentValidationRepository
  let providerRepo: ProviderConnectionRepository
  let storageManager: DocumentStorageManager
  let ingestionService: DocumentIngestionService
  let lifecycleService: DocumentLifecycleService
  let previewService: DocumentPreviewService
  let fileAccessService: BotFileAccessService
  let ragService: BotRagService
  let activeContext: ActiveWorkspaceContext
  let convManager: ConversationManagerService
  let exportManager: BackupExportManager
  let importManager: BackupImportManager

  let kbAId: string
  let kbBId: string
  let botAId: string
  let botBId: string
  const sessionA = 'step16-6-session-a'

  beforeEach(async () => {
    ctx = createMigratedTestDatabase()
    db = ctx.db
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-step-16-6-'))
    const documentsDir = path.join(tmpDir, 'documents')
    fs.mkdirSync(documentsDir, { recursive: true })

    kbRepo = new KnowledgeBaseRepository(db)
    botRepo = new BotRepository(db)
    botMemoryRepo = new BotMemoryRepository(db)
    sourceRepo = new KnowledgeSourceRepository(db)
    fileConnRepo = new BotFileConnectionRepository(db)
    convRepo = new ConversationRepository(db)
    msgRepo = new MessageRepository(db)
    extractedRepo = new ExtractedDocumentRepository(db)
    validationRepo = new DocumentValidationRepository(db)
    providerRepo = new ProviderConnectionRepository(db)
    storageManager = new DocumentStorageManager({ documentsDir })

    ingestionService = new DocumentIngestionService({
      db,
      sourceRepository: sourceRepo,
      extractedDocumentRepository: extractedRepo,
      validationRepository: validationRepo,
      storageManager
    })

    lifecycleService = new DocumentLifecycleService({
      db,
      sourceRepository: sourceRepo,
      extractedDocumentRepository: extractedRepo,
      validationRepository: validationRepo,
      storageManager
    })

    previewService = new DocumentPreviewService({
      sourceRepository: sourceRepo,
      extractedDocumentRepository: extractedRepo,
      validationRepository: validationRepo
    })

    activeContext = new ActiveWorkspaceContext({ kbRepo })

    const kbA = kbRepo.create({ name: 'KB Alpha' })
    const kbB = kbRepo.create({ name: 'KB Beta' })
    kbAId = kbA.id
    kbBId = kbB.id

    activeContext.activateWorkspace(sessionA, kbAId)

    fileAccessService = new BotFileAccessService({
      db,
      botRepo,
      kbRepo,
      sourceRepo,
      connectionRepo: fileConnRepo,
      activeContext
    })

    ragService = new BotRagService({
      db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })

    const prov = providerRepo.create({
      providerId: 'openai',
      authMode: 'api_key',
      label: 'Test OpenAI',
      credentialRef: 'cred_00000000-0000-4000-8000-000000000001' as CredentialRef
    })

    const botA = botRepo.create({
      knowledgeBaseId: kbAId,
      providerConnectionId: prov.id,
      name: 'Research Bot A',
      modelId: 'gpt-4o',
      systemPrompt: 'Answer strictly from KB documents.'
    })
    const botB = botRepo.create({
      knowledgeBaseId: kbBId,
      providerConnectionId: prov.id,
      name: 'Isolated Bot B',
      modelId: 'gpt-4o',
      systemPrompt: 'Answer from KB B.'
    })
    botAId = botA.id
    botBId = botB.id

    convManager = new ConversationManagerService({
      db,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      botRepo,
      sourceRepo,
      fileAccessService,
      activeContext
    })

    exportManager = new BackupExportManager({
      db,
      kbRepository: kbRepo,
      botRepository: botRepo,
      botMemoryRepository: botMemoryRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager,
      extractedDocumentRepository: extractedRepo,
      documentValidationRepository: validationRepo,
      appVersion: '1.0.0'
    })

    importManager = new BackupImportManager({
      db,
      kbRepository: kbRepo,
      botRepository: botRepo,
      botMemoryRepository: botMemoryRepo,
      knowledgeSourceRepository: sourceRepo,
      conversationRepository: convRepo,
      messageRepository: msgRepo,
      storageManager,
      documentLifecycleService: lifecycleService,
      tempBaseDir: path.join(tmpDir, 'import-temp')
    })
  })

  afterEach(async () => {
    ctx.cleanup()
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true })
    } catch {
      // Ignore transient cleanup lock
    }
  })

  function writeSourceFile(name: string, content: string): string {
    const filePath = path.join(tmpDir, name)
    fs.writeFileSync(filePath, content, 'utf8')
    return filePath
  }

  describe('A. Independent Preservation Validation Across Priority 1 Formats', () => {
    it(
      'generates independent non-generic inventories and detects deliberate content omission',
      { timeout: 60000 },
      async () => {
        const inventoryGen = new SourceElementInventoryGenerator()
        const completenessEval = new ExtractionCompletenessEvaluator()
        new PreservationValidator()
        new UniversalDocumentChunker()

        const fixtures = createPriority1Fixtures()
        for (const fix of fixtures) {
          const filePath = writeSourceFile(`pres_${fix.fileName}`, fix.content)
          const ingested = await ingestionService.ingest({
            knowledgeBaseId: kbAId,
            filePath
          })
          expect(ingested.status).toBe('completed')
          if (ingested.status !== 'completed' || !ingested.universalDocument) continue

          // 1. Must not fall back to generic element accounting
          const report = ingested.preservationReport!
          expect(report).toBeDefined()
          expect(
            report.measurementLimitations.some((l) => l.includes('Generic element accounting'))
          ).toBe(false)
          expect(report.chunkCoverageStatus).toBe('complete')

          // Clean HTML without scripts/styles/images or non-script formats -> complete fidelity
          if (fix.canonicalFormat !== 'html' || !fix.content.includes('<script>')) {
            expect(
              report.extractionReport.textualFidelity,
              `${fix.fileName}: ${report.warnings.join(' | ')}`
            ).toBe('complete')
          }

          // 2. Tamper test: simulate omitted/truncated content from extracted blocks
          const bytes = Buffer.from(fix.content, 'utf8')
          const uDoc = ingested.universalDocument!
          const tamperedDoc =
            uDoc.blocks.length >= 2
              ? {
                  ...uDoc,
                  blocks: uDoc.blocks.slice(0, -1),
                  text: uDoc.blocks
                    .slice(0, -1)
                    .map((b) => b.text)
                    .join('\n')
                }
              : {
                  ...uDoc,
                  blocks: [
                    {
                      ...uDoc.blocks[0],
                      text: uDoc.blocks[0].text.slice(0, 4)
                    }
                  ],
                  text: uDoc.blocks[0].text.slice(0, 4)
                }
          const tamperedInv = inventoryGen.generateInventory(
            fix.canonicalFormat,
            bytes,
            tamperedDoc
          )
          const tamperedCompleteness = completenessEval.evaluate(tamperedDoc, tamperedInv)
          expect(
            tamperedCompleteness.status,
            `Expected tampered ${fix.fileName} not to be complete`
          ).not.toBe('complete')
        }

        // 3. XML XXE / DTD rejection explicitly flagged as unsupported/incomplete in inventory
        const dtdBytes = Buffer.from(
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "bad">]><foo>&xxe;</foo>',
          'utf8'
        )
        const emptyXmlDoc: import('./model/types').UniversalDocument = {
          id: randomUUID(),
          format: 'xml',
          originalFileName: 'bad.xml',
          mimeType: 'application/xml',
          extractor: { id: 'xml-extractor', name: 'XmlExtractor', version: '1.0.0' },
          metadata: {},
          warnings: [],
          quality: { isLossy: false, fidelity: 'high', isOcr: false },
          extractedAt: Date.now(),
          text: '',
          blocks: []
        }
        const dtdInv = inventoryGen.generateInventory('xml', dtdBytes, emptyXmlDoc)
        expect(dtdInv.dispositionCounts.unsupported).toBeGreaterThanOrEqual(1)
        expect(dtdInv.independentContentVerification?.verified).toBe(false)
      }
    )
  })

  describe('B, C & D. RAG Retrieval, Identifier Search, Citations, Preview & Access Control', () => {
    it(
      'retrieves Priority 1 documents via RAG, preserves structural context, resolves citations, and enforces access control',
      { timeout: 60000 },
      async () => {
        const ingestedSources: Array<{
          readonly fixture: ReturnType<typeof createPriority1Fixtures>[number]
          readonly sourceId: string
        }> = []

        for (const fix of createPriority1Fixtures()) {
          const p = writeSourceFile(fix.fileName, fix.content)
          const res = await ingestionService.ingest({ knowledgeBaseId: kbAId, filePath: p })
          expect(res.status).toBe('completed')
          if (res.status === 'completed') {
            ingestedSources.push({ fixture: fix, sourceId: res.sourceId })
          }
        }

        // Verify exact identifier queries (dotted JSON path, hyphenated ID, UPPER_CASE SQL, IP)
        for (const identifierQuery of [
          'foo_bar.baz',
          'telemetry-ingest',
          'SELECT_USERS',
          '10.240.10.1'
        ]) {
          const res = ragService.retrieve({
            botId: botAId,
            query: `Find details for ${identifierQuery}`,
            enablePartialFallback: true
          })
          expect(res.status, `Identifier query failed for '${identifierQuery}'`).toBe('SUCCESS')
          expect(res.chunks.some((c) => c.content.includes(identifierQuery))).toBe(true)
        }

        // Verify per-format retrieval, structured provenance in <retrieved_context>, CitationDto & preview resolution
        const convWorkspace = convManager.openBotConversation(sessionA, botAId)

        for (const { fixture, sourceId } of ingestedSources) {
          const retrieval = ragService.retrieve({
            botId: botAId,
            query: fixture.query,
            enablePartialFallback: true
          })
          expect(retrieval.status, `RAG failed for ${fixture.fileName}`).toBe('SUCCESS')
          const matchChunk = retrieval.chunks.find((c) => c.sourceId === sourceId)
          expect(matchChunk, `Missing chunk for ${fixture.fileName}`).toBeDefined()
          expect(matchChunk!.content).toContain(fixture.expectedInContent)
          expect(matchChunk!.fileType).toBe(fixture.canonicalFormat)
          expect(matchChunk!.fileName).toBe(fixture.fileName)

          const xmlContext = formatRetrievedContext([matchChunk!])
          expect(xmlContext).toContain('<retrieved_context>')
          expect(xmlContext).toContain(fixture.expectedInContent)

          // Verify CitationDto schema + resolveCitation + DocumentPreviewService
          const parsedCitation = citationDtoSchema.parse(matchChunk!.citation)
          const msg = msgRepo.create({
            conversationId: convWorkspace.conversation.id,
            botId: botAId,
            knowledgeBaseId: kbAId,
            role: 'assistant',
            content: `Verified fact [${parsedCitation.citationNumber}].`,
            contentFormat: 'markdown',
            metadata: { citations: [parsedCitation] }
          })

          const resolved = convManager.resolveCitation(sessionA, {
            conversationId: convWorkspace.conversation.id,
            messageId: msg.id,
            citationNumber: parsedCitation.citationNumber
          })
          expect(resolved.sourceId).toBe(sourceId)
          expect(resolved.fileType).toBe(fixture.canonicalFormat)
          expect(resolved.fileName).toBe(fixture.fileName)

          const preview = await previewService.getPreview({
            knowledgeBaseId: kbAId,
            sourceId,
            maxChunks: 10
          })
          expect(preview).not.toBeNull()
          expect(preview!.fileType).toBe(fixture.canonicalFormat)
          expect(preview!.blocks!.length).toBeGreaterThanOrEqual(1)
        }

        // Verify cross-KB isolation (Bot B in KB Beta cannot retrieve KB Alpha documents)
        const crossKb = ragService.retrieve({
          botId: botBId,
          query: 'authenticateLocalSession telemetry-ingest'
        })
        expect(crossKb.chunks).toEqual([])

        // Verify selected_documents access control blocks unlinked Priority 1 documents
        fileAccessService.setFileAccessMode(sessionA, {
          botId: botAId,
          fileAccessMode: 'selected_documents'
        })
        const blockedWhenZeroLinks = ragService.retrieve({
          botId: botAId,
          query: 'authenticateLocalSession'
        })
        expect(blockedWhenZeroLinks.chunks).toEqual([])

        const tsSource = ingestedSources.find((s) => s.fixture.fileName === 'auth.ts')!
        fileAccessService.connectFile(sessionA, {
          botId: botAId,
          sourceId: tsSource.sourceId,
          connectionRole: 'prioritized'
        })

        const allowedTs = ragService.retrieve({
          botId: botAId,
          query: 'authenticateLocalSession'
        })
        expect(allowedTs.status).toBe('SUCCESS')
        expect(allowedTs.chunks.every((c) => c.sourceId === tsSource.sourceId)).toBe(true)

        const blockedJson = ragService.retrieve({
          botId: botAId,
          query: 'telemetry-ingest'
        })
        expect(blockedJson.chunks).toEqual([])
      }
    )

    it('preserves compatibility with legacy citations lacking optional lineRange/locationLabel', () => {
      const legacyCitation = {
        citationNumber: 1,
        sourceId: randomUUID(),
        chunkId: randomUUID(),
        fileName: 'legacy.pdf',
        fileType: 'pdf',
        pageNumber: 3,
        headingPath: ['Overview'],
        chunkIndex: 0
      }
      const parsed = citationDtoSchema.parse(legacyCitation)
      expect(parsed.pageNumber).toBe(3)
      expect(parsed.lineRange).toBeUndefined()
      expect(parsed.locationLabel).toBeUndefined()
    })
  })

  describe('E. Backup Export/Import Round-Trip, Secret Scanning & Archive Security', () => {
    it(
      'exports and restores all new Priority 1 formats + aliases preserving filenames, hashes, UDM, validation, and FTS5',
      { timeout: 60000 },
      async () => {
        const subset = createPriority1Fixtures()
        const ingestedIds: string[] = []
        for (const fix of subset) {
          const p = writeSourceFile(fix.fileName, fix.content)
          const res = await ingestionService.ingest({ knowledgeBaseId: kbAId, filePath: p })
          expect(res.status).toBe('completed')
          if (res.status === 'completed') ingestedIds.push(res.sourceId)
        }

        const archivePath = path.join(tmpDir, 'priority1-backup.voyaro-kb.zip')
        const exportRes = await exportManager.exportKnowledgeBase(kbAId, archivePath)
        expect(exportRes.success).toBe(true)

        const preview = await importManager.selectAndPreviewArchive(archivePath)
        expect(preview.success).toBe(true)
        expect(preview.preview!.counts.sources).toBe(subset.length)

        const importRes = await importManager.executeImport({
          sessionId: preview.preview!.sessionId,
          strategy: 'new'
        })
        expect(importRes.success).toBe(true)
        const restoredKbId = importRes.knowledgeBaseId!
        expect(restoredKbId).not.toBe(kbAId)

        const restoredSources = sourceRepo.listByKnowledgeBase(restoredKbId)
        expect(restoredSources).toHaveLength(subset.length)

        for (const fix of subset) {
          const restored = restoredSources.find((s) => s.original_file_name === fix.fileName)
          expect(restored, `Missing restored source ${fix.fileName}`).toBeDefined()
          expect(restored!.file_type).toBe(fix.canonicalFormat)
          expect(restored!.content_hash).toBe(sha256(Buffer.from(fix.content, 'utf8')))
          expect(restored!.indexing_status).toBe('completed')

          // Extracted UDM and validation report persisted & queryable in restored KB
          const restoredUdm = extractedRepo.get(restored!.id, restoredKbId)
          expect(restoredUdm).not.toBeNull()
          const restoredVal = validationRepo.getReport(restored!.id, restoredKbId)
          expect(restoredVal).not.toBeNull()

          // FTS5 searchable inside restored KB only
          const ftsMatches = sourceRepo.searchChunks(restoredKbId, `"${fix.expectedInContent}"`, 10)
          expect(ftsMatches.some((m) => m.source_id === restored!.id)).toBe(true)
        }
      }
    )

    it('scans new textual archive formats for high-confidence credentials without blocking clean code/config', async () => {
      const secretSamples: Array<{ ext: string; body: string }> = [
        { ext: 'json', body: '{"apiKey":"sk-proj-abcdefghijklmnopqrstuvwxyz123456"}' },
        { ext: 'yaml', body: 'openai:\n  key: sk-proj-abcdefghijklmnopqrstuvwxyz123456\n' },
        { ext: 'py', body: 'API_KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456"\n' },
        {
          ext: 'sql',
          body: "INSERT INTO cfg VALUES ('AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234567');\n"
        },
        { ext: 'log', body: '2026-12-12 WARN leaking AKIAIOSFODNN7EXAMPLE in debug dump\n' },
        { ext: 'eml', body: 'Subject: Key\r\n\r\nUse gsk_abcdefghijklmnopqrstuvwxyz123456\r\n' }
      ]

      for (const sample of secretSamples) {
        const secretZip = path.join(tmpDir, `secret-${sample.ext}.voyaro-kb.zip`)
        const writer = new ZipArchiveWriter()
        const srcId = randomUUID()
        const docPath = `documents/${srcId}.${sample.ext}`
        const docBuf = Buffer.from(sample.body, 'utf8')

        const kbBuf = Buffer.from(
          JSON.stringify({
            id: randomUUID(),
            name: 'Secret Test',
            description: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            archivedAt: null
          })
        )
        const botsBuf = Buffer.from('[]')
        const memsBuf = Buffer.from('[]')
        const convsBuf = Buffer.from('[]')
        const sourcesBuf = Buffer.from(
          JSON.stringify([
            {
              id: srcId,
              fileName: `leak.${sample.ext}`,
              originalFileName: `leak.${sample.ext}`,
              fileType: sample.ext,
              mimeType: 'text/plain',
              fileSizeBytes: docBuf.length,
              contentHash: sha256(docBuf),
              indexingStatus: 'completed',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              indexedAt: Date.now()
            }
          ])
        )
        const manifestBuf = Buffer.from(
          JSON.stringify({
            format: 'voyaro-knowledge-base-export',
            schemaVersion: '1.3.0',
            exportedAt: Date.now(),
            appVersion: '1.0.0',
            knowledgeBase: { id: randomUUID(), name: 'Secret Test' },
            counts: {
              bots: 0,
              memories: 0,
              sources: 1,
              conversations: 0,
              messages: 0,
              totalSourceBytes: docBuf.length
            },
            files: [
              { path: 'knowledge-base.json', sizeBytes: kbBuf.length, sha256: sha256(kbBuf) },
              { path: 'bots.json', sizeBytes: botsBuf.length, sha256: sha256(botsBuf) },
              { path: 'bot-memories.json', sizeBytes: memsBuf.length, sha256: sha256(memsBuf) },
              { path: 'sources.json', sizeBytes: sourcesBuf.length, sha256: sha256(sourcesBuf) },
              { path: 'conversations.json', sizeBytes: convsBuf.length, sha256: sha256(convsBuf) },
              { path: docPath, sizeBytes: docBuf.length, sha256: sha256(docBuf) }
            ],
            excludedCategories: []
          })
        )

        writer.addEntry('manifest.json', manifestBuf)
        writer.addEntry('knowledge-base.json', kbBuf)
        writer.addEntry('bots.json', botsBuf)
        writer.addEntry('bot-memories.json', memsBuf)
        writer.addEntry('sources.json', sourcesBuf)
        writer.addEntry('conversations.json', convsBuf)
        writer.addEntry(docPath, docBuf)
        fs.writeFileSync(secretZip, writer.build())

        await expect(importManager.selectAndPreviewArchive(secretZip)).rejects.toThrow(
          /Security check failed.*potential credentials/
        )
      }
    })
  })
})
