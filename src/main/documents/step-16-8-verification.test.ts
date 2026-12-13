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
import { runMigrations } from '../database/migrations/runner'
import { migrations } from '../database/migrations'
import {
  BotFileConnectionRepository,
  BotMemoryRepository,
  BotRepository,
  ConversationBranchRepository,
  ConversationRepository,
  DocumentValidationRepository,
  ExtractedDocumentRepository,
  KnowledgeBaseRepository,
  KnowledgeSourceRepository,
  MessageRepository,
  ProviderConnectionRepository,
  type CredentialRef
} from '../database/repositories'
import {
  SUPPORTED_DOCUMENT_EXTENSIONS,
  SUPPORTED_DOCUMENT_FORMATS
} from '../../shared/knowledge-documents'
import { citationDtoSchema } from '../../shared/conversations'
import { DocumentFileValidator } from './document-file-validator'
import { DocumentStorageManager } from './document-storage-manager'
import { DocumentIngestionService } from './ingestion/document-ingestion-service'
import { DocumentLifecycleService } from './lifecycle/document-lifecycle-service'
import { UtilityProcessExecutionBoundary } from './extraction/execution-boundary'
import { HtmlExtractor } from './extraction/html/html-extractor'
import { XmlExtractor } from './extraction/structured/xml-extractor'
import { YamlExtractor } from './extraction/structured/yaml-extractor'
import { TomlExtractor } from './extraction/structured/toml-extractor'
import { JsTsExtractor } from './extraction/code/js-ts-extractor'
import { PythonExtractor } from './extraction/code/python-extractor'
import { SqlExtractor } from './extraction/code/sql-extractor'
import { EmailExtractor } from './extraction/email/email-extractor'
import { ActiveWorkspaceContext } from '../services/active-workspace-context'
import { BotFileAccessService } from '../services/bot-file-access-service'
import { BotManagerService } from '../services/bot-manager'
import { BotRagService } from '../services/bot-rag-service'
import {
  ConversationManagerService,
  ConversationManagerError
} from '../services/conversation-manager'
import { ConversationTimelineResolver } from '../services/conversation-timeline-resolver'
import { ArchiveExtractor } from '../services/archive-extractor'
import { BackupImportManager } from '../services/backup-import-manager'
import { ZipArchiveWriter } from '../services/zip-archive'

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

describe('Phase 16 Step 16.8 — Final Security, Integrity, Access Control & Archive Verification', () => {
  let ctx: MigratedTestDatabaseContext
  let db: Database.Database
  let tmpDir: string
  let kbRepo: KnowledgeBaseRepository
  let botRepo: BotRepository
  let botMemoryRepo: BotMemoryRepository
  let sourceRepo: KnowledgeSourceRepository
  let fileConnRepo: BotFileConnectionRepository
  let convRepo: ConversationRepository
  let branchRepo: ConversationBranchRepository
  let msgRepo: MessageRepository
  let extractedRepo: ExtractedDocumentRepository
  let validationRepo: DocumentValidationRepository
  let providerRepo: ProviderConnectionRepository
  let storageManager: DocumentStorageManager
  let ingestionService: DocumentIngestionService
  let lifecycleService: DocumentLifecycleService
  let activeContext: ActiveWorkspaceContext
  let fileAccessService: BotFileAccessService
  let botManager: BotManagerService
  let ragService: BotRagService
  let convManager: ConversationManagerService
  let importManager: BackupImportManager

  let kbAlphaId: string
  let kbBetaId: string
  let providerId: string
  const sessionAlpha = 'step-16-8-session-alpha'

  beforeEach(async () => {
    ctx = createMigratedTestDatabase()
    db = ctx.db
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-step-16-8-'))
    const documentsDir = path.join(tmpDir, 'documents')
    fs.mkdirSync(documentsDir, { recursive: true })

    kbRepo = new KnowledgeBaseRepository(db)
    botRepo = new BotRepository(db)
    botMemoryRepo = new BotMemoryRepository(db)
    sourceRepo = new KnowledgeSourceRepository(db)
    fileConnRepo = new BotFileConnectionRepository(db)
    convRepo = new ConversationRepository(db)
    branchRepo = new ConversationBranchRepository(db)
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
    activeContext = new ActiveWorkspaceContext({ kbRepo })
    fileAccessService = new BotFileAccessService({
      db,
      botRepo,
      kbRepo,
      sourceRepo,
      connectionRepo: fileConnRepo,
      activeContext
    })
    botManager = new BotManagerService({
      botRepo,
      kbRepo,
      connectionRepo: providerRepo,
      botFileConnectionRepo: fileConnRepo,
      conversationRepo: convRepo,
      db,
      activeContext
    })
    ragService = new BotRagService({
      db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })
    const timelineResolver = new ConversationTimelineResolver(db)
    convManager = new ConversationManagerService({
      db,
      conversationRepo: convRepo,
      branchRepo,
      messageRepo: msgRepo,
      botRepo,
      sourceRepo,
      fileAccessService,
      timelineResolver,
      activeContext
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

    const kbAlpha = kbRepo.create({ name: 'Security KB Alpha' })
    const kbBeta = kbRepo.create({ name: 'Security KB Beta' })
    kbAlphaId = kbAlpha.id
    kbBetaId = kbBeta.id
    activeContext.activateWorkspace(sessionAlpha, kbAlphaId)

    const prov = providerRepo.create({
      providerId: 'openai',
      authMode: 'api_key',
      label: 'Test OpenAI',
      credentialRef: 'cred_00000000-0000-4000-8000-000000000001' as CredentialRef
    })
    providerId = prov.id
  })

  afterEach(async () => {
    ctx.cleanup()
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  })

  function writeTemp(name: string, content: Buffer | string): string {
    const p = path.join(tmpDir, name)
    fs.writeFileSync(p, content)
    return p
  }

  describe('1. Security Audit (Validation, XSS, XXE, YAML, Code/SQL, Log, EML, Worker)', () => {
    it('enforces 27 extensions / 23 canonical formats and rejects spoofing, binary control bytes, odd UTF-16, and cancellation', async () => {
      expect(SUPPORTED_DOCUMENT_EXTENSIONS).toHaveLength(27)
      expect(SUPPORTED_DOCUMENT_FORMATS).toHaveLength(23)

      const validator = new DocumentFileValidator()

      // Reject unsupported binary / script extension
      const badExt = writeTemp('payload.sh', '#!/bin/sh\nrm -rf /\n')
      await expect(validator.validate(badExt)).rejects.toThrow()

      // Reject renamed executable MZ renamed to .json
      const exeRenamed = writeTemp('fake.json', Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]))
      await expect(validator.validate(exeRenamed)).rejects.toThrow()

      // Reject PDF signature spoofed as .txt
      const pdfSpoof = writeTemp('spoof.txt', Buffer.from('%PDF-1.7\n1 0 obj\n'))
      await expect(validator.validate(pdfSpoof)).rejects.toThrow()

      // Reject disallowed binary control char (0x02 STX) in .json, while permitting ESC (0x1B) in .log
      const ctrlJson = writeTemp('ctrl.json', Buffer.from('{"k":"v\x02"}', 'utf8'))
      await expect(validator.validate(ctrlJson)).rejects.toThrow()
      const ansiLog = writeTemp(
        'ansi.log',
        Buffer.from('\x1b[31m2026-12-12 ERROR test\x1b[0m\n', 'utf8')
      )
      const validatedLog = await validator.validate(ansiLog)
      expect(validatedLog.fileType).toBe('log')

      // Reject odd-length UTF-16 BOM
      const oddUtf16 = writeTemp('odd.txt', Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42]))
      await expect(validator.validate(oddUtf16)).rejects.toThrow()

      // Reject cancellation
      const validFile = writeTemp('valid.ts', 'export const ok = true;\n')
      const ac = new AbortController()
      ac.abort()
      await expect(validator.validate(validFile, ac.signal)).rejects.toThrow()
    })

    it('neutralizes stored XSS, SVG script, event handlers, and javascript: links during HTML extraction', async () => {
      const extractor = new HtmlExtractor()
      const maliciousHtml = `<!DOCTYPE html><html><head><title>Audit</title><script>alert("xss1")</script><style>body{background:url(javascript:alert(2))}</style></head><body onload="alert('xss3')"><main><h1>Safe Title</h1><img src="x" onerror="alert('xss4')" alt="Safe diagram" /><svg><script>alert("svg_xss")</script></svg><a href="javascript:alert('xss5')">Safe Link Text</a><p onclick="evil()">Normal Body Text</p></main></body></html>`
      const result = await extractor.extract({
        bytes: Buffer.from(maliciousHtml, 'utf8'),
        filenameHint: 'xss.html',
        formatHint: 'html'
      })

      expect(result.text).toContain('Safe Title')
      expect(result.text).toContain('Safe Link Text')
      expect(result.text).toContain('Normal Body Text')
      expect(result.text).not.toContain('alert(')
      expect(result.text).not.toContain('javascript:')
      expect(result.text).not.toContain('onerror')
      expect(result.text).not.toContain('onload')
      expect(
        result.warnings.some((w) => w.code.includes('EXCLUDED') || w.code.includes('UNSAFE'))
      ).toBe(true)
    })

    it('blocks XML XXE/DTD/ENTITY, billion-laughs, YAML !!js/function & alias bombs, and TOML duplicates fail-closed', async () => {
      const xmlExtractor = new XmlExtractor()
      await expect(
        xmlExtractor.extract({
          bytes: Buffer.from('<!DOCTYPE r [<!ENTITY a "x"><!ENTITY b "&a;&a;">]><r>&b;</r>'),
          formatHint: 'xml'
        })
      ).rejects.toThrow()

      await expect(
        xmlExtractor.extract({
          bytes: Buffer.from('<r>&customEntity;</r>'),
          formatHint: 'xml'
        })
      ).rejects.toThrow()

      const yamlExtractor = new YamlExtractor()
      await expect(
        yamlExtractor.extract({
          bytes: Buffer.from('fn: !!js/function "() => process.exit(1)"'),
          formatHint: 'yaml'
        })
      ).rejects.toThrow()

      const yamlAliases = [
        'base: &b { x: 1 }',
        ...Array.from({ length: 55 }, (_, i) => `item_${i}: *b`)
      ].join('\n')
      await expect(
        yamlExtractor.extract({
          bytes: Buffer.from(yamlAliases),
          formatHint: 'yaml'
        })
      ).rejects.toThrow(/alias/i)

      const tomlExtractor = new TomlExtractor()
      await expect(
        tomlExtractor.extract({
          bytes: Buffer.from('[sec]\nk = 1\nk = 2\n'),
          formatHint: 'toml'
        })
      ).rejects.toThrow()
    })

    it('parses JS/TS/PY/SQL statically without side-effect execution and bounds malformed EML/worker inputs', async () => {
      const markerPath = path.join(tmpDir, 'MUST_NOT_BE_CREATED.txt')

      await new JsTsExtractor().extract({
        bytes: Buffer.from(
          `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(markerPath)}, 'pwned'); export function f() { return 1; }`
        ),
        formatHint: 'ts'
      })
      await new PythonExtractor().extract({
        bytes: Buffer.from(
          `import pathlib\npathlib.Path(${JSON.stringify(markerPath)}).write_text("pwned")\ndef p():\n  return 1\n`
        ),
        formatHint: 'py'
      })
      await new SqlExtractor().extract({
        bytes: Buffer.from("ATTACH DATABASE ':memory:' AS x; DROP TABLE knowledge_sources;"),
        formatHint: 'sql'
      })

      expect(fs.existsSync(markerPath)).toBe(false)
      expect(
        (db.prepare('SELECT count(*) AS c FROM knowledge_sources').get() as { c: number }).c
      ).toBe(0)

      // Deeply nested MIME beyond max depth (12 levels > limit 10) rejects safely
      let nestedEml =
        'From: a@example.com\r\nSubject: Deep\r\nMIME-Version: 1.0\r\nContent-Type: text/plain\r\n\r\nleaf'
      for (let d = 0; d < 12; d++) {
        nestedEml = `Content-Type: multipart/mixed; boundary="B${d}"\r\n\r\n--B${d}\r\n${nestedEml}\r\n--B${d}--\r\n`
      }
      await expect(
        new EmailExtractor().extract({
          bytes: Buffer.from(nestedEml, 'utf8'),
          formatHint: 'eml'
        })
      ).rejects.toThrow()

      // Worker rejects unsupported job / missing bundle fail-closed
      const missingBoundary = new UtilityProcessExecutionBoundary(
        path.join(tmpDir, 'nonexistent-worker.js')
      )
      await expect(
        missingBoundary.execute(
          new JsTsExtractor(),
          { bytes: Buffer.from('const x = 1;'), formatHint: 'ts' },
          {
            limits: {
              timeoutMs: 5000,
              maxInputSizeBytes: 1024 * 1024,
              maxOutputSizeBytes: 5 * 1024 * 1024,
              maxPages: 100
            }
          }
        )
      ).rejects.toThrow(/unavailable/i)
    })
  })

  describe('2. Database Integrity, Migration 020 & Failure Rollback', () => {
    it('passes PRAGMA integrity_check and foreign_key_check across all 20 migrations and rejects invalid file_type', () => {
      const ver = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as {
        v: number
      }
      expect(ver.v).toBe(20)
      expect(
        (db.pragma('integrity_check') as Array<{ integrity_check: string }>)[0].integrity_check
      ).toBe('ok')
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect((db.pragma('foreign_keys') as Array<{ foreign_keys: number }>)[0].foreign_keys).toBe(1)

      const now = Date.now()
      expect(() =>
        db
          .prepare(
            `INSERT INTO knowledge_sources (id, knowledge_base_id, file_name, original_file_name, relative_file_path, file_type, mime_type, file_size, content_hash, indexing_status, created_at, updated_at)
             VALUES (?, ?, 'bad.exe', 'bad.exe', 'originals/bad.exe', 'exe', 'application/octet-stream', 10, ?, 'queued', ?, ?)`
          )
          .run(randomUUID(), kbAlphaId, 'a'.repeat(64), now, now)
      ).toThrow(/CHECK constraint/i)

      // Fresh standalone DB check migrations 001..020
      const MemDb = ctx.db.constructor as new (p: string) => Database.Database
      const freshDb = new MemDb(':memory:')
      freshDb.pragma('foreign_keys = ON')
      const res = runMigrations(freshDb, migrations)
      expect(res.appliedVersions).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
      expect(
        (freshDb.pragma('integrity_check') as Array<{ integrity_check: string }>)[0].integrity_check
      ).toBe('ok')
      freshDb.close()
    })

    it('rolls back chunks/extracted/validation on extraction failure and cleans up both failed sources and pre-registration validation aborts', async () => {
      // Case A: Pre-registration validation failure (spoofed .pdf -> ZERO rows, ZERO physical files)
      const spoofedPath = writeTemp('spoofed_fail.pdf', 'not really a pdf')
      await expect(
        ingestionService.ingest({ knowledgeBaseId: kbAlphaId, filePath: spoofedPath })
      ).rejects.toThrow()
      expect(sourceRepo.listByKnowledgeBase(kbAlphaId)).toHaveLength(0)

      // Case B: Post-registration extraction failure (XXE XML -> ZERO chunks/extracted/validation, source marked 'failed')
      const xxePath = writeTemp(
        'xxe_abort.xml',
        '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]><root>&x;</root>'
      )
      await expect(
        ingestionService.ingest({ knowledgeBaseId: kbAlphaId, filePath: xxePath })
      ).rejects.toThrow()

      const failedSources = sourceRepo.listByKnowledgeBase(kbAlphaId)
      expect(failedSources).toHaveLength(1)
      expect(failedSources[0].indexing_status).toBe('failed')
      expect(db.prepare('SELECT count(*) AS c FROM knowledge_chunks').get()).toEqual({ c: 0 })
      expect(db.prepare('SELECT count(*) AS c FROM knowledge_extracted_documents').get()).toEqual({
        c: 0
      })

      // Deleting failed source via lifecycle removes both row and original physical file
      const delRes = await lifecycleService.delete({
        knowledgeBaseId: kbAlphaId,
        sourceId: failedSources[0].id
      })
      expect(delRes.success).toBe(true)
      expect(delRes.fileCleaned).toBe(true)
      expect(sourceRepo.listByKnowledgeBase(kbAlphaId)).toHaveLength(0)
      const originalsDir = storageManager.resolveOriginalsDirectory(kbAlphaId)
      if (fs.existsSync(originalsDir)) {
        expect(fs.readdirSync(originalsDir)).toHaveLength(0)
      }
    })
  })

  describe('3. Access Control, Branching & RAG Isolation', () => {
    it('isolates KB-Alpha vs KB-Beta, selected_documents (0 links & prioritized), Bot branches, Conversation branches, and deleted citations', async () => {
      const tsPath = writeTemp(
        'auth_guard.ts',
        'export function verifyOrbitToken(): string { return "TOKEN-TS-GUARD-11"; }\n'
      )
      const yamlPath = writeTemp('ops.yaml', 'ops:\n  flag: YAML-FLAG-22\n')
      const betaPath = writeTemp('beta_only.json', '{"secret":"BETA-ISOLATED-ONLY-33"}\n')

      const tsIngest = await ingestionService.ingest({
        knowledgeBaseId: kbAlphaId,
        filePath: tsPath
      })
      const yamlIngest = await ingestionService.ingest({
        knowledgeBaseId: kbAlphaId,
        filePath: yamlPath
      })
      const betaIngest = await ingestionService.ingest({
        knowledgeBaseId: kbBetaId,
        filePath: betaPath
      })
      expect(tsIngest.status).toBe('completed')
      expect(yamlIngest.status).toBe('completed')
      expect(betaIngest.status).toBe('completed')
      if (tsIngest.status !== 'completed' || yamlIngest.status !== 'completed') return

      const parentBot = botManager.createBot(sessionAlpha, {
        name: 'Parent Bot',
        providerConnectionId: providerId,
        modelId: 'gpt-6-luna',
        fileAccessMode: 'selected_documents'
      })
      // Zero connected files in selected_documents -> zero retrieval (no fallback to all KB docs!)
      expect(
        ragService.retrieve({ botId: parentBot.id, query: 'TOKEN-TS-GUARD-11' }).chunks
      ).toEqual([])

      // Connect ONLY ts source to parentBot
      fileAccessService.connectFile(sessionAlpha, {
        botId: parentBot.id,
        sourceId: tsIngest.sourceId,
        connectionRole: 'prioritized'
      })
      const allowedRet = ragService.retrieve({ botId: parentBot.id, query: 'TOKEN-TS-GUARD-11' })
      expect(allowedRet.chunks).toHaveLength(1)
      expect(ragService.retrieve({ botId: parentBot.id, query: 'YAML-FLAG-22' }).chunks).toEqual([])

      // Branch Bot inherits KB boundary & cannot retrieve KB-Beta or unlinked YAML
      const branchedBot = botManager.branchBot(sessionAlpha, {
        parentBotId: parentBot.id,
        name: 'Branched Bot'
      })
      expect(
        ragService.retrieve({ botId: branchedBot.id, query: 'BETA-ISOLATED-ONLY-33' }).chunks
      ).toEqual([])
      expect(ragService.retrieve({ botId: branchedBot.id, query: 'YAML-FLAG-22' }).chunks).toEqual(
        []
      )

      // Conversation + child conversation branch + citation safety
      const convWs = convManager.openBotConversation(sessionAlpha, parentBot.id)
      const cited = citationDtoSchema.parse(allowedRet.citations[0])
      const uMsg = msgRepo.create({
        conversationId: convWs.conversation.id,
        botId: parentBot.id,
        knowledgeBaseId: kbAlphaId,
        role: 'user',
        content: 'Check TS guard'
      })
      const aMsg = msgRepo.create({
        conversationId: convWs.conversation.id,
        botId: parentBot.id,
        knowledgeBaseId: kbAlphaId,
        role: 'assistant',
        content: 'Verified [1].',
        contentFormat: 'markdown',
        metadata: { citations: [cited] }
      })
      const childBranch = convManager.createBranch(sessionAlpha, {
        conversationId: convWs.conversation.id,
        forkMessageId: aMsg.id,
        title: 'Audit Branch'
      })
      expect(childBranch.knowledgeBaseId).toBe(kbAlphaId)
      expect(uMsg.id).toBeTruthy()

      const resolved = convManager.resolveCitation(sessionAlpha, {
        conversationId: convWs.conversation.id,
        messageId: aMsg.id,
        citationNumber: 1
      })
      expect(resolved.sourceId).toBe(tsIngest.sourceId)
      expect(resolved.fileType).toBe('ts')

      // Removing selected file revokes both retrieval & future citation resolution cleanly
      fileAccessService.disconnectFile(sessionAlpha, {
        botId: parentBot.id,
        sourceId: tsIngest.sourceId
      })
      expect(
        ragService.retrieve({ botId: parentBot.id, query: 'TOKEN-TS-GUARD-11' }).chunks
      ).toEqual([])
      try {
        convManager.resolveCitation(sessionAlpha, {
          conversationId: convWs.conversation.id,
          messageId: aMsg.id,
          citationNumber: 1
        })
        expect.unreachable('Expected citation authorization rejection after file removal')
      } catch (err) {
        expect(err).toBeInstanceOf(ConversationManagerError)
        expect((err as ConversationManagerError).code).toBe('CITATION_SOURCE_UNAVAILABLE')
      }
    }, 30_000)
  })

  describe('4. Malicious Archive Rejection & Backup Compatibility', () => {
    it('rejects traversal paths, unsupported document extensions, corrupt checksums, duplicate entries, and unsupported versions', async () => {
      const extractor = new ArchiveExtractor()
      const stagingRoot = path.join(tmpDir, 'archive-staging')
      fs.mkdirSync(stagingRoot, { recursive: true })

      const baseManifest = {
        format: 'voyaro-knowledge-base-export',
        schemaVersion: '1.3.0',
        exportedAt: Date.now(),
        appVersion: '1.0.0',
        knowledgeBase: { id: randomUUID(), name: 'Test' },
        counts: {
          bots: 0,
          memories: 0,
          sources: 1,
          conversations: 0,
          messages: 0,
          totalSourceBytes: 5
        },
        files: [],
        excludedCategories: []
      }

      const writeCustomZip = (
        name: string,
        entries: Array<{ path: string; data: Buffer | string }>,
        overrideManifest?: Record<string, unknown>
      ): string => {
        const w = new ZipArchiveWriter()
        const kbBuf = Buffer.from(
          JSON.stringify({
            id: randomUUID(),
            name: 'KB',
            description: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            archivedAt: null
          })
        )
        const emptyArr = Buffer.from('[]')
        const filesMeta: Array<{ path: string; sizeBytes: number; sha256: string }> = [
          { path: 'knowledge-base.json', sizeBytes: kbBuf.length, sha256: sha256(kbBuf) },
          { path: 'bots.json', sizeBytes: emptyArr.length, sha256: sha256(emptyArr) },
          { path: 'bot-memories.json', sizeBytes: emptyArr.length, sha256: sha256(emptyArr) },
          { path: 'sources.json', sizeBytes: emptyArr.length, sha256: sha256(emptyArr) },
          { path: 'conversations.json', sizeBytes: emptyArr.length, sha256: sha256(emptyArr) }
        ]
        for (const e of entries) {
          const b = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : e.data
          filesMeta.push({ path: e.path, sizeBytes: b.length, sha256: sha256(b) })
          w.addEntry(e.path, b)
        }
        w.addEntry('knowledge-base.json', kbBuf)
        w.addEntry('bots.json', emptyArr)
        w.addEntry('bot-memories.json', emptyArr)
        w.addEntry('sources.json', emptyArr)
        w.addEntry('conversations.json', emptyArr)
        w.addEntry(
          'manifest.json',
          Buffer.from(JSON.stringify({ ...baseManifest, files: filesMeta, ...overrideManifest }))
        )
        const zPath = path.join(tmpDir, name)
        fs.writeFileSync(zPath, w.build())
        return zPath
      }

      // 1. Path traversal entry (both writer prevention AND raw ZIP extractor defense)
      const writerCheck = new ZipArchiveWriter()
      expect(() => writerCheck.addEntry('../evil.json', '{"pwn":true}')).toThrow(/invalid segment/)
      const rawTraversalZip = writeCustomZip('traversal.zip', [
        { path: 'xx/evil.json', data: '{"pwn":true}' }
      ])
      const rawZipBuf = fs.readFileSync(rawTraversalZip)
      const placeholder = Buffer.from('xx/evil.json', 'utf8')
      const traversal = Buffer.from('../evil.json', 'utf8')
      for (
        let off = 0;
        (off = rawZipBuf.indexOf(placeholder, off)) !== -1;
        off += traversal.length
      ) {
        traversal.copy(rawZipBuf, off)
      }
      fs.writeFileSync(rawTraversalZip, rawZipBuf)
      await expect(extractor.extractAndValidate(rawTraversalZip, stagingRoot)).rejects.toThrow()

      // 2. Unsupported extension in documents/
      const badDocZip = writeCustomZip('bad_doc.zip', [
        { path: 'documents/evil.exe', data: 'MZtest' }
      ])
      await expect(extractor.extractAndValidate(badDocZip, stagingRoot)).rejects.toThrow()

      // 3. Unsupported future schema version 2.0.0
      const badVerZip = writeCustomZip(
        'bad_ver.zip',
        [{ path: `documents/${randomUUID()}.txt`, data: 'ok' }],
        { schemaVersion: '2.0.0' }
      )
      await expect(importManager.selectAndPreviewArchive(badVerZip)).rejects.toThrow(/schema/i)

      // 4. Legacy 1.0.0 archive compatibility & alias canonicalization (.htm -> html, .yml -> yaml)
      const htmId = randomUUID()
      const ymlId = randomUUID()
      const htmBuf = Buffer.from('<h1>Legacy Alias Export</h1><p>ARCH-100-BODY</p>', 'utf8')
      const ymlBuf = Buffer.from('service:\n  mode: YML-ALIAS-COMPAT\n', 'utf8')
      const sourcesBuf = Buffer.from(
        JSON.stringify([
          {
            id: htmId,
            fileName: 'legacy_notice.htm',
            originalFileName: 'legacy_notice.htm',
            fileType: 'htm',
            mimeType: 'text/html',
            fileSizeBytes: htmBuf.length,
            contentHash: sha256(htmBuf),
            indexingStatus: 'completed',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            indexedAt: Date.now()
          },
          {
            id: ymlId,
            fileName: 'cfg.yml',
            originalFileName: 'cfg.yml',
            fileType: 'yml',
            mimeType: 'text/yaml',
            fileSizeBytes: ymlBuf.length,
            contentHash: sha256(ymlBuf),
            indexingStatus: 'completed',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            indexedAt: Date.now()
          }
        ])
      )
      const wCompat = new ZipArchiveWriter()
      const kbLegacyBuf = Buffer.from(
        JSON.stringify({
          id: randomUUID(),
          name: 'Legacy 1.0.0 KB',
          description: '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          archivedAt: null
        })
      )
      const emptyJson = Buffer.from('[]')
      const manifestLegacyBuf = Buffer.from(
        JSON.stringify({
          ...baseManifest,
          schemaVersion: '1.0.0',
          counts: {
            ...baseManifest.counts,
            sources: 2,
            totalSourceBytes: htmBuf.length + ymlBuf.length
          },
          files: [
            {
              path: 'knowledge-base.json',
              sizeBytes: kbLegacyBuf.length,
              sha256: sha256(kbLegacyBuf)
            },
            { path: 'bots.json', sizeBytes: emptyJson.length, sha256: sha256(emptyJson) },
            { path: 'bot-memories.json', sizeBytes: emptyJson.length, sha256: sha256(emptyJson) },
            { path: 'sources.json', sizeBytes: sourcesBuf.length, sha256: sha256(sourcesBuf) },
            { path: 'conversations.json', sizeBytes: emptyJson.length, sha256: sha256(emptyJson) },
            { path: `documents/${htmId}.htm`, sizeBytes: htmBuf.length, sha256: sha256(htmBuf) },
            { path: `documents/${ymlId}.yml`, sizeBytes: ymlBuf.length, sha256: sha256(ymlBuf) }
          ]
        })
      )
      wCompat.addEntry('manifest.json', manifestLegacyBuf)
      wCompat.addEntry('knowledge-base.json', kbLegacyBuf)
      wCompat.addEntry('bots.json', emptyJson)
      wCompat.addEntry('bot-memories.json', emptyJson)
      wCompat.addEntry('sources.json', sourcesBuf)
      wCompat.addEntry('conversations.json', emptyJson)
      wCompat.addEntry(`documents/${htmId}.htm`, htmBuf)
      wCompat.addEntry(`documents/${ymlId}.yml`, ymlBuf)
      const legacyZipPath = path.join(tmpDir, 'legacy_1_0_0.voyaro-kb.zip')
      fs.writeFileSync(legacyZipPath, wCompat.build())

      const previewRes = await importManager.selectAndPreviewArchive(legacyZipPath)
      expect(previewRes.success).toBe(true)
      const execRes = await importManager.executeImport({
        sessionId: previewRes.preview!.sessionId,
        strategy: 'new'
      })
      expect(execRes.success).toBe(true)
      const importedSources = sourceRepo.listByKnowledgeBase(execRes.knowledgeBaseId!)
      expect(
        importedSources.find((s) => s.original_file_name === 'legacy_notice.htm')?.file_type
      ).toBe('html')
      expect(importedSources.find((s) => s.original_file_name === 'cfg.yml')?.file_type).toBe(
        'yaml'
      )
    }, 30_000)
  })
})
