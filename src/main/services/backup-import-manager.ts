import fs from 'node:fs'
import path from 'node:path'
import crypto, { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  EXPORT_ARCHIVE_FORMAT,
  SUPPORTED_EXPORT_SCHEMA_VERSIONS,
  type ExportManifestDto,
  type ExportKnowledgeBaseDto,
  type ExportBotDto,
  type ExportBotFileConnectionDto,
  type ExportBotMemoryDto,
  type ExportKnowledgeSourceDto,
  type ExportMessageDto,
  type ExportConversationBundleDto,
  type ExportConversationBranchDto,
  type ImportPreviewDto,
  type ImportPreviewResultDto,
  type ExecuteImportRequest,
  type ExecuteImportResultDto,
  type CancelImportRequest,
  type CancelImportResultDto,
  exportManifestDtoSchema,
  exportKnowledgeBaseDtoSchema,
  exportBotDtoSchema,
  exportBotFileConnectionsFileSchema,
  exportBotMemoryDtoSchema,
  exportKnowledgeSourceDtoSchema,
  exportConversationBundleDtoSchema,
  exportConversationBranchesFileSchema,
  exportAgentRunsFileSchema,
  exportToolEventsFileSchema,
  type ExportAgentRunDto,
  type ExportToolEventDto,
  executeImportRequestSchema,
  cancelImportRequestSchema
} from '../../shared/export-archive'
import { toDbAgentRunStatus } from '../../shared/agents'
import { z } from 'zod'
import { resolveBotFileAccessMode, resolveBotResponsePolicy } from '../../shared/bots'
import {
  SUPPORTED_DOCUMENT_EXTENSIONS,
  normalizeDocumentFormat
} from '../../shared/knowledge-documents'
import { decodeCsvBytes } from '../documents/extraction/csv/csv-extractor'
import { KnowledgeBaseRepository } from '../database/repositories/knowledge-base-repository'
import { BotRepository } from '../database/repositories/bot-repository'
import { BotMemoryRepository } from '../database/repositories/bot-memory-repository'
import { KnowledgeSourceRepository } from '../database/repositories/knowledge-source-repository'
import { ConversationRepository } from '../database/repositories/conversation-repository'
import { MessageRepository } from '../database/repositories/message-repository'
import { DocumentStorageManager } from '../documents/document-storage-manager'
import type { DocumentLifecycleService } from '../documents/lifecycle/document-lifecycle-service'
import { universalDocumentSchema } from '../documents/model/schema'
import { documentPreservationReportSchema } from '../documents/validation/types'
import { ArchiveExtractor, type StagedDocumentFile } from './archive-extractor'
import { SecretScanner, defaultSecretScanner } from './secret-scanner'
import type { ImportRecoveryService } from './import-recovery-service'

export interface OpenDialogOptionsLike {
  title?: string
  defaultPath?: string
  filters?: Array<{ name: string; extensions: string[] }>
  properties?: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles'>
}

export interface OpenDialogReturnValueLike {
  canceled: boolean
  filePaths: string[]
}

export interface BackupImportManagerOptions {
  readonly db: Database.Database
  readonly kbRepository: KnowledgeBaseRepository
  readonly botRepository: BotRepository
  readonly botMemoryRepository: BotMemoryRepository
  readonly knowledgeSourceRepository: KnowledgeSourceRepository
  readonly conversationRepository: ConversationRepository
  readonly messageRepository: MessageRepository
  readonly storageManager: DocumentStorageManager
  readonly documentLifecycleService?: DocumentLifecycleService
  readonly importRecoveryService?: ImportRecoveryService
  readonly archiveExtractor?: ArchiveExtractor
  readonly secretScanner?: SecretScanner
  readonly showOpenDialog?: (options: OpenDialogOptionsLike) => Promise<OpenDialogReturnValueLike>
  readonly tempBaseDir?: string
  readonly sessionTtlMs?: number
}

interface StagedImportSession {
  readonly sessionId: string
  readonly archivePath: string
  readonly archiveMtimeMs: number
  readonly archiveSizeBytes: number
  readonly stagingDir: string
  readonly manifest: ExportManifestDto
  readonly kbData: ExportKnowledgeBaseDto
  readonly botsData: ExportBotDto[]
  readonly botFileConnectionsData: ExportBotFileConnectionDto[]
  readonly memoriesData: ExportBotMemoryDto[]
  readonly sourcesData: ExportKnowledgeSourceDto[]
  readonly conversationBundles: ExportConversationBundleDto[]
  readonly conversationBranchesData: ExportConversationBranchDto[]
  readonly stagedDocuments: Map<string, StagedDocumentFile>
  readonly stagedExtractedDocuments?: Map<string, string>
  readonly stagedPreservationReports?: Map<string, string>
  readonly agentRunsData: ExportAgentRunDto[]
  readonly toolEventsData: ExportToolEventDto[]
  readonly createdAt: number
}

function remapCitationEntry(
  entry: unknown,
  sourceIdMap: ReadonlyMap<string, string>,
  finalKnowledgeBaseId: string
): unknown {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return entry
  }
  const obj = { ...(entry as Record<string, unknown>) }
  if (typeof obj.sourceId === 'string' && sourceIdMap.has(obj.sourceId)) {
    obj.sourceId = sourceIdMap.get(obj.sourceId)
  }
  if (typeof obj.knowledgeBaseId === 'string') {
    obj.knowledgeBaseId = finalKnowledgeBaseId
  }
  return obj
}

function remapMessageMetadata(
  metadata: Record<string, unknown> | null | undefined,
  sourceIdMap: ReadonlyMap<string, string>,
  finalKnowledgeBaseId: string,
  agentRunIdMap: ReadonlyMap<string, string>
): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {}
  }

  const cloned: Record<string, unknown> = { ...metadata }

  if (typeof cloned.agentRunId === 'string' && agentRunIdMap.has(cloned.agentRunId)) {
    cloned.agentRunId = agentRunIdMap.get(cloned.agentRunId)
  }

  if (Array.isArray(cloned.citations)) {
    cloned.citations = cloned.citations.map((c) =>
      remapCitationEntry(c, sourceIdMap, finalKnowledgeBaseId)
    )
  }

  if (Array.isArray(cloned.claims)) {
    cloned.claims = cloned.claims.map((claim) => {
      if (!claim || typeof claim !== 'object' || Array.isArray(claim)) {
        return claim
      }
      const nextClaim = { ...(claim as Record<string, unknown>) }
      if (Array.isArray(nextClaim.sourceIds)) {
        nextClaim.sourceIds = nextClaim.sourceIds.map((sid) =>
          typeof sid === 'string' && sourceIdMap.has(sid) ? sourceIdMap.get(sid) : sid
        )
      }
      if (Array.isArray(nextClaim.citations)) {
        nextClaim.citations = nextClaim.citations.map((c) =>
          remapCitationEntry(c, sourceIdMap, finalKnowledgeBaseId)
        )
      }
      if (Array.isArray(nextClaim.evidenceReferences)) {
        nextClaim.evidenceReferences = nextClaim.evidenceReferences.map((ev) =>
          remapCitationEntry(ev, sourceIdMap, finalKnowledgeBaseId)
        )
      }
      if (Array.isArray(nextClaim.supportingEvidence)) {
        nextClaim.supportingEvidence = nextClaim.supportingEvidence.map((ev) =>
          remapCitationEntry(ev, sourceIdMap, finalKnowledgeBaseId)
        )
      }
      return nextClaim
    })
  }

  return cloned
}

const MAX_ARCHIVE_FILE_SIZE = 500 * 1024 * 1024 // 500 MB

function sha256File(filePath: string): string {
  const content = fs.readFileSync(filePath)
  return crypto.createHash('sha256').update(content).digest('hex')
}

/**
 * Main-process service responsible for importing and restoring Knowledge Bases
 * from versioned ZIP archives.
 */
export class BackupImportManager {
  private readonly db: Database.Database
  private readonly kbRepository: KnowledgeBaseRepository
  protected readonly botRepository: BotRepository
  protected readonly botMemoryRepository: BotMemoryRepository
  protected readonly knowledgeSourceRepository: KnowledgeSourceRepository
  protected readonly conversationRepository: ConversationRepository
  protected readonly messageRepository: MessageRepository
  private readonly storageManager: DocumentStorageManager
  private readonly documentLifecycleService?: DocumentLifecycleService
  private readonly importRecoveryService?: ImportRecoveryService
  private readonly archiveExtractor: ArchiveExtractor
  private readonly secretScanner: SecretScanner
  private readonly showOpenDialog: (
    options: OpenDialogOptionsLike
  ) => Promise<OpenDialogReturnValueLike>
  private readonly tempBaseDir: string
  private readonly sessionTtlMs: number

  private readonly sessions = new Map<string, StagedImportSession>()

  constructor(options: BackupImportManagerOptions) {
    this.db = options.db
    this.kbRepository = options.kbRepository
    this.botRepository = options.botRepository
    this.botMemoryRepository = options.botMemoryRepository
    this.knowledgeSourceRepository = options.knowledgeSourceRepository
    this.conversationRepository = options.conversationRepository
    this.messageRepository = options.messageRepository
    this.storageManager = options.storageManager
    this.documentLifecycleService = options.documentLifecycleService
    this.importRecoveryService = options.importRecoveryService
    this.archiveExtractor = options.archiveExtractor ?? new ArchiveExtractor()
    this.secretScanner = options.secretScanner ?? defaultSecretScanner
    this.sessionTtlMs = options.sessionTtlMs ?? 30 * 60 * 1000 // 30 minutes default

    this.showOpenDialog =
      options.showOpenDialog ??
      (async (opts) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { dialog } = require('electron')
        return await dialog.showOpenDialog(opts)
      })

    if (options.tempBaseDir) {
      this.tempBaseDir = path.resolve(options.tempBaseDir)
    } else {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { app } = require('electron')
        if (app && typeof app.getPath === 'function') {
          this.tempBaseDir = path.resolve(app.getPath('temp'))
        } else {
          this.tempBaseDir = path.resolve(process.cwd(), 'temp')
        }
      } catch {
        this.tempBaseDir = path.resolve(process.cwd(), 'temp')
      }
    }
  }

  /**
   * Prompts the user to select a .voyaro-kb.zip archive, extracts it into
   * isolated temporary staging, validates manifest and integrity, and returns
   * a high-level preview.
   */
  public async selectAndPreviewArchive(
    customArchivePath?: string
  ): Promise<ImportPreviewResultDto> {
    this.pruneStaleSessions()

    let archivePath = customArchivePath
    if (!archivePath) {
      const dialogResult = await this.showOpenDialog({
        title: 'Select Knowledge Base Archive',
        filters: [
          {
            name: 'Voyaro Knowledge Base Archive (*.voyaro-kb.zip, *.zip)',
            extensions: ['voyaro-kb.zip', 'zip']
          },
          { name: 'All Files (*.*)', extensions: ['*'] }
        ],
        properties: ['openFile']
      })

      if (dialogResult.canceled || !dialogResult.filePaths || dialogResult.filePaths.length === 0) {
        return {
          success: false,
          cancelled: true
        }
      }

      archivePath = dialogResult.filePaths[0]
    }

    // 1. Verify archive file existence and size limits
    let stat: fs.Stats
    try {
      stat = fs.statSync(archivePath)
    } catch {
      const err = new Error('The selected archive file could not be read or does not exist.')
      ;(err as unknown as { code: string }).code = 'ARCHIVE_NOT_FOUND'
      throw err
    }

    if (!stat.isFile()) {
      const err = new Error('The selected archive path is not a valid regular file.')
      ;(err as unknown as { code: string }).code = 'INVALID_ARCHIVE_FILE'
      throw err
    }

    if (stat.size > MAX_ARCHIVE_FILE_SIZE) {
      const err = new Error(
        `Archive file size (${Math.round(stat.size / 1024 / 1024)} MB) exceeds maximum allowed limit of ${MAX_ARCHIVE_FILE_SIZE / 1024 / 1024} MB.`
      )
      ;(err as unknown as { code: string }).code = 'ARCHIVE_TOO_LARGE'
      throw err
    }

    // 2. Extract and structurally validate ZIP entries into isolated staging
    const bundle = await this.archiveExtractor.extractAndValidate(archivePath, this.tempBaseDir)
    const { stagingDir, stagedDocuments } = bundle

    try {
      // 3. Parse manifest
      const manifestRaw = JSON.parse(bundle.manifestRaw)
      const manifestParsed = exportManifestDtoSchema.safeParse(manifestRaw)
      if (!manifestParsed.success) {
        const issueMsg = manifestParsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')
        throw new Error(`Archive manifest validation failed: ${issueMsg}`)
      }
      const manifest = manifestParsed.data

      if (manifest.format !== EXPORT_ARCHIVE_FORMAT) {
        throw new Error(
          `Unsupported archive format: '${manifest.format}'. Expected '${EXPORT_ARCHIVE_FORMAT}'.`
        )
      }

      if (
        !(SUPPORTED_EXPORT_SCHEMA_VERSIONS as readonly string[]).includes(manifest.schemaVersion)
      ) {
        throw new Error(
          `Unsupported archive schema version: '${manifest.schemaVersion}'. Supported versions: ${SUPPORTED_EXPORT_SCHEMA_VERSIONS.join(', ')}.`
        )
      }

      // 4. Parse and validate metadata JSON files
      const kbData = exportKnowledgeBaseDtoSchema.parse(JSON.parse(bundle.knowledgeBaseRaw))
      const botsData = z.array(exportBotDtoSchema).parse(JSON.parse(bundle.botsRaw))
      const botFileConnectionsData = bundle.botFileConnectionsRaw
        ? exportBotFileConnectionsFileSchema.parse(JSON.parse(bundle.botFileConnectionsRaw))
            .botFileConnections
        : []
      const memoriesData = z
        .array(exportBotMemoryDtoSchema)
        .parse(JSON.parse(bundle.botMemoriesRaw))
      const sourcesData = z
        .array(exportKnowledgeSourceDtoSchema)
        .parse(JSON.parse(bundle.sourcesRaw))
      const conversationBundles = z
        .array(exportConversationBundleDtoSchema)
        .parse(JSON.parse(bundle.conversationsRaw))
      const conversationBranchesData = bundle.conversationBranchesRaw
        ? exportConversationBranchesFileSchema.parse(JSON.parse(bundle.conversationBranchesRaw))
            .branches
        : []

      const agentRunsData = bundle.agentRunsRaw
        ? exportAgentRunsFileSchema.parse(JSON.parse(bundle.agentRunsRaw)).agentRuns
        : []
      const toolEventsData = bundle.toolEventsRaw
        ? exportToolEventsFileSchema.parse(JSON.parse(bundle.toolEventsRaw)).toolEvents
        : []

      // 5. Verify checksums of all declared files in manifest
      for (const declaredFile of manifest.files) {
        const entryPath = path.join(stagingDir, declaredFile.path)
        if (!fs.existsSync(entryPath)) {
          throw new Error(
            `Archive integrity check failed: missing declared file '${declaredFile.path}'.`
          )
        }

        const entryStat = fs.statSync(entryPath)
        if (entryStat.size !== declaredFile.sizeBytes) {
          throw new Error(
            `Archive integrity check failed for '${declaredFile.path}': size mismatch (expected ${declaredFile.sizeBytes}, got ${entryStat.size}).`
          )
        }

        const calculatedSha256 = sha256File(entryPath)
        if (calculatedSha256.toLowerCase() !== declaredFile.sha256.toLowerCase()) {
          throw new Error(
            `Archive integrity check failed for '${declaredFile.path}': SHA-256 hash mismatch.`
          )
        }
      }

      // 6. Security Scan: Ensure no API keys or private keys are in metadata or documents
      const metadataToScan = [
        manifest,
        kbData,
        botsData,
        botFileConnectionsData,
        memoriesData,
        sourcesData,
        conversationBundles,
        conversationBranchesData,
        agentRunsData,
        toolEventsData
      ]

      for (const obj of metadataToScan) {
        const scanResult = this.secretScanner.scanObject(obj)
        if (scanResult.hasSecret) {
          throw new Error(
            `Security check failed: Archive metadata contains potential credentials (${scanResult.patternName}). Import rejected.`
          )
        }
      }

      // Scan all textual documents in staging (including structured data, config, code, SQL, logs, email)
      const binaryDocumentFormats = new Set(['pdf', 'docx', 'xlsx', 'pptx'])
      const scannableTextExtensions = new Set<string>(
        SUPPORTED_DOCUMENT_EXTENSIONS.filter((ext) => {
          const canonical = normalizeDocumentFormat(ext)
          return canonical !== null && !binaryDocumentFormats.has(canonical)
        })
      )
      for (const doc of stagedDocuments.values()) {
        const lower = doc.fileType.toLowerCase()
        if (scannableTextExtensions.has(lower)) {
          const rawBytes = fs.readFileSync(doc.stagedPath)
          let content: string
          try {
            content = decodeCsvBytes(rawBytes).text
          } catch {
            content = rawBytes.toString('utf8')
          }
          const scanResult = this.secretScanner.scanText(content)
          if (scanResult.hasSecret) {
            throw new Error(
              `Security check failed: Document '${doc.sourceId}.${doc.fileType}' contains potential credentials (${scanResult.patternName}). Import rejected.`
            )
          }
        }
      }

      // 7. Cache session
      const sessionId = path.basename(stagingDir).replace(/^import-staging-/, '')
      const session: StagedImportSession = {
        sessionId,
        archivePath,
        archiveMtimeMs: stat.mtimeMs,
        archiveSizeBytes: stat.size,
        stagingDir,
        manifest,
        kbData,
        botsData,
        botFileConnectionsData,
        memoriesData,
        sourcesData,
        conversationBundles,
        conversationBranchesData,
        stagedDocuments,
        stagedExtractedDocuments: bundle.stagedExtractedDocuments,
        stagedPreservationReports: bundle.stagedPreservationReports,
        agentRunsData,
        toolEventsData,
        createdAt: Date.now()
      }
      this.sessions.set(sessionId, session)

      if (this.importRecoveryService) {
        this.importRecoveryService.recordOperationStart({
          id: sessionId,
          strategy: 'new',
          targetKnowledgeBaseName: kbData.name,
          archiveSha256: sha256File(archivePath),
          archiveName: path.basename(archivePath),
          state: 'validated',
          stagingDirName: path.basename(stagingDir)
        })
      }

      // 8. Build Preview DTO
      const preview: ImportPreviewDto = {
        sessionId,
        archiveName: path.basename(archivePath),
        archiveSizeBytes: stat.size,
        format: manifest.format,
        schemaVersion: manifest.schemaVersion,
        exportedAt: manifest.exportedAt,
        appVersion: manifest.appVersion,
        knowledgeBase: {
          id: kbData.id,
          name: kbData.name,
          description: kbData.description
        },
        counts: manifest.counts,
        documentFiles: sourcesData.map((s) => ({
          id: s.id,
          originalFileName: s.originalFileName,
          fileType: s.fileType,
          sizeBytes: s.fileSizeBytes
        })),
        securityNotice:
          'All bot provider connections will be reset to disconnected state. API keys and credential references are never imported.'
      }

      return {
        success: true,
        cancelled: false,
        preview
      }
    } catch (err) {
      // Clean up staging directory on any failure
      await this.archiveExtractor.cleanStagingDirectory(stagingDir)
      throw err
    }
  }

  /**
   * Executes the staged import after user strategy selection and confirmation.
   */
  public async executeImport(rawRequest: ExecuteImportRequest): Promise<ExecuteImportResultDto> {
    const parseResult = executeImportRequestSchema.safeParse(rawRequest)
    if (!parseResult.success) {
      const issueMsg = parseResult.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')
      const err = new Error(`Invalid import execution request: ${issueMsg}`)
      ;(err as unknown as { code: string }).code = 'VALIDATION_ERROR'
      throw err
    }

    const request = parseResult.data
    const session = this.sessions.get(request.sessionId)
    if (!session) {
      const err = new Error('Import session expired or not found. Please select the archive again.')
      ;(err as unknown as { code: string }).code = 'IMPORT_SESSION_EXPIRED'
      throw err
    }

    // TOCTOU check: verify archive file still exists and has not been modified
    try {
      const currentStat = fs.statSync(session.archivePath)
      if (Math.abs(currentStat.mtimeMs - session.archiveMtimeMs) > 10) {
        throw new Error(
          'Archive file was modified on disk after preview. Please reselect the file.'
        )
      }
    } catch (err: unknown) {
      await this.cancelImportInternal(session.sessionId)
      const errorMsg = err instanceof Error ? err.message : 'Archive file verification failed.'
      const e = new Error(errorMsg)
      ;(e as unknown as { code: string }).code = 'ARCHIVE_MODIFIED'
      throw e
    }

    const { strategy, targetKnowledgeBaseId, confirmationName } = request

    // Validate strategy requirements
    let finalKnowledgeBaseId: string
    let finalKnowledgeBaseName: string

    if (strategy === 'new') {
      finalKnowledgeBaseId = randomUUID()
      finalKnowledgeBaseName = session.kbData.name
    } else {
      if (!targetKnowledgeBaseId) {
        const err = new Error(`Target Knowledge Base ID is required for '${strategy}' strategy.`)
        ;(err as unknown as { code: string }).code = 'TARGET_KB_REQUIRED'
        throw err
      }

      const existingKb = this.kbRepository.getById(targetKnowledgeBaseId)
      if (!existingKb) {
        const err = new Error(`Target Knowledge Base '${targetKnowledgeBaseId}' not found.`)
        ;(err as unknown as { code: string }).code = 'TARGET_KB_NOT_FOUND'
        throw err
      }
      finalKnowledgeBaseId = targetKnowledgeBaseId

      if (strategy === 'replace') {
        if (!confirmationName || confirmationName.trim() !== existingKb.name.trim()) {
          const err = new Error(
            `Confirmation name does not match target Knowledge Base name '${existingKb.name}'. Replacement aborted.`
          )
          ;(err as unknown as { code: string }).code = 'CONFIRMATION_MISMATCH'
          throw err
        }
        finalKnowledgeBaseName = session.kbData.name
      } else {
        // merge keeps existing name
        finalKnowledgeBaseName = existingKb.name
      }
    }

    // Prepare destination originals storage
    const targetOriginalsDir =
      await this.storageManager.ensureOriginalsDirectory(finalKnowledgeBaseId)

    // For replace strategy: quarantine existing target originals directory so we can rollback on failure
    let quarantineDir: string | null = null
    if (strategy === 'replace') {
      try {
        const existingFiles = fs.readdirSync(targetOriginalsDir)
        if (existingFiles.length > 0) {
          const parentDir = path.dirname(targetOriginalsDir)
          quarantineDir = path.join(parentDir, `.quarantine_originals_${Date.now()}`)
          fs.renameSync(targetOriginalsDir, quarantineDir)
          await this.storageManager.ensureOriginalsDirectory(finalKnowledgeBaseId)
          this.importRecoveryService?.transition(session.sessionId, 'quarantining', {
            strategy,
            targetKnowledgeBaseId: finalKnowledgeBaseId,
            quarantineDirName: path.basename(quarantineDir)
          })
        }
      } catch (err: unknown) {
        // If quarantine fails, abort before touching DB
        throw new Error(
          `Failed to create originals quarantine: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        )
      }
    }

    // Build ID remapping tables
    const botIdMap = new Map<string, string>() // oldBotId -> newBotId
    const sourceIdMap = new Map<string, string>() // oldSourceId -> newSourceId
    const conversationIdMap = new Map<string, string>() // oldConvId -> newConvId

    for (const bot of session.botsData) {
      botIdMap.set(bot.id, randomUUID())
    }

    for (const source of session.sourcesData) {
      sourceIdMap.set(source.id, randomUUID())
    }

    // Group conversation bundles by oldBotId to consolidate multi-conversation legacy backups
    const bundlesByBot = new Map<string, typeof session.conversationBundles>()
    for (const bundle of session.conversationBundles) {
      const list = bundlesByBot.get(bundle.conversation.botId) ?? []
      list.push(bundle)
      bundlesByBot.set(bundle.conversation.botId, list)
    }

    // Assign a single canonical conversation UUID per bot, mapping all legacy conversation IDs for that bot to it
    for (const [, bundles] of bundlesByBot.entries()) {
      bundles.sort((a, b) => {
        const timeDiff = (a.conversation.createdAt || 0) - (b.conversation.createdAt || 0)
        if (timeDiff !== 0) return timeDiff
        return a.conversation.id.localeCompare(b.conversation.id)
      })
      const canonicalConvId = randomUUID()
      for (const bundle of bundles) {
        conversationIdMap.set(bundle.conversation.id, canonicalConvId)
      }
    }

    // Ensure bots without conversation bundles also receive a designated canonical conversation ID
    for (const bot of session.botsData) {
      if (!bundlesByBot.has(bot.id)) {
        conversationIdMap.set(`bot-conv-${bot.id}`, randomUUID())
      }
    }

    const messageIdMap = new Map<string, string>()
    for (const bundle of session.conversationBundles) {
      for (const msg of bundle.messages) {
        messageIdMap.set(msg.id, randomUUID())
      }
    }

    const branchIdMap = new Map<string, string>()
    for (const branch of session.conversationBranchesData) {
      branchIdMap.set(branch.id, randomUUID())
    }

    // Filesystem promotion: copy original source documents into managed storage
    const copiedFiles: string[] = []
    let isDbCommitted = false
    try {
      // Pre-promotion relational integrity verification for Phase 15 entities
      validatePhase15ArchiveGraph(session, conversationIdMap)

      this.importRecoveryService?.transition(session.sessionId, 'files_promoting', {
        strategy,
        targetKnowledgeBaseId: finalKnowledgeBaseId,
        remapping: {
          bots: Object.fromEntries(botIdMap),
          sources: Object.fromEntries(sourceIdMap),
          conversations: Object.fromEntries(conversationIdMap)
        }
      })
      for (const source of session.sourcesData) {
        const newSourceId = sourceIdMap.get(source.id)!
        const stagedDoc = session.stagedDocuments.get(source.id)

        if (!stagedDoc || !fs.existsSync(stagedDoc.stagedPath)) {
          throw new Error(`Source file '${source.fileName}' not found in staged archive.`)
        }

        const canonicalType = normalizeDocumentFormat(source.fileType) ?? source.fileType
        const destPath = this.storageManager.resolveOriginalPath(
          finalKnowledgeBaseId,
          newSourceId,
          canonicalType
        )

        fs.copyFileSync(stagedDoc.stagedPath, destPath)
        copiedFiles.push(destPath)

        // Verify copy integrity
        const destStat = fs.statSync(destPath)
        if (destStat.size !== source.fileSizeBytes) {
          throw new Error(`Integrity check failed while copying '${source.fileName}'.`)
        }
        const copiedHash = sha256File(destPath)
        if (copiedHash.toLowerCase() !== source.contentHash.toLowerCase()) {
          throw new Error(`SHA-256 hash mismatch after copying '${source.fileName}'.`)
        }
      }

      this.importRecoveryService?.transition(session.sessionId, 'database_committing', {
        promotedFiles: copiedFiles
      })

      // Execute atomic database mutations
      const now = Date.now()
      const dbTx = this.db.transaction(() => {
        if (strategy === 'new') {
          // 1. Insert new Knowledge Base row
          const insertKbStmt = this.db.prepare(`
            INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at, archived_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
          `)
          insertKbStmt.run(
            finalKnowledgeBaseId,
            finalKnowledgeBaseName,
            session.kbData.description,
            `documents/${finalKnowledgeBaseId}`,
            now,
            now
          )
        } else if (strategy === 'replace') {
          // 1. Detach parent-child bot lineage before bulk deletion (ON DELETE RESTRICT on parent_bot_id)
          this.db
            .prepare(
              'UPDATE bots SET parent_bot_id = NULL WHERE knowledge_base_id = ? AND parent_bot_id IS NOT NULL'
            )
            .run(finalKnowledgeBaseId)

          // Cascade delete existing bots and knowledge_sources in target KB
          // SQLite PRAGMA foreign_keys = ON cascades deletion to:
          // bots -> bot_memories, conversations, messages, agent_runs, tool_events
          // knowledge_sources -> knowledge_chunks (triggers delete knowledge_fts)
          this.db.prepare('DELETE FROM bots WHERE knowledge_base_id = ?').run(finalKnowledgeBaseId)
          this.db
            .prepare('DELETE FROM knowledge_sources WHERE knowledge_base_id = ?')
            .run(finalKnowledgeBaseId)

          // Update Knowledge Base row
          this.db
            .prepare(
              `
            UPDATE knowledge_bases
            SET name = ?, description = ?, updated_at = ?
            WHERE id = ?
          `
            )
            .run(finalKnowledgeBaseName, session.kbData.description, now, finalKnowledgeBaseId)
        } else {
          // merge: update KB updated_at
          this.db
            .prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?')
            .run(now, finalKnowledgeBaseId)
        }

        // 2. Insert Bots in two passes so parent_bot_id FK succeeds regardless of row order
        // (MANDATORY SECURITY INVARIANT: provider_connection_id is ALWAYS NULL)
        const insertBotStmt = this.db.prepare(`
          INSERT INTO bots (
            id, knowledge_base_id, provider_connection_id, parent_bot_id,
            parent_bot_name_snapshot, branched_at, name, description,
            system_prompt, model_id, status, response_policy, file_access_mode,
            tool_permissions_json, created_at, updated_at
          ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)

        for (const bot of session.botsData) {
          const newBotId = botIdMap.get(bot.id)!
          insertBotStmt.run(
            newBotId,
            finalKnowledgeBaseId,
            bot.parentBotNameSnapshot ?? null,
            bot.branchedAt ?? null,
            bot.name,
            bot.description ?? '',
            bot.systemPrompt ?? '',
            bot.modelId,
            bot.status ?? 'active',
            resolveBotResponsePolicy(bot.responsePolicy),
            resolveBotFileAccessMode(bot.fileAccessMode),
            JSON.stringify(bot.toolPermissions ?? []),
            now,
            now
          )
        }

        const updateBotParentStmt = this.db.prepare(`
          UPDATE bots
          SET parent_bot_id = ?
          WHERE id = ? AND knowledge_base_id = ?
        `)

        for (const bot of session.botsData) {
          if (!bot.parentBotId) continue
          const newBotId = botIdMap.get(bot.id)!
          const newParentId = botIdMap.get(bot.parentBotId)
          if (newParentId && newParentId !== newBotId) {
            updateBotParentStmt.run(newParentId, newBotId, finalKnowledgeBaseId)
          }
        }

        // 3. Insert Bot Memories
        const insertMemoryStmt = this.db.prepare(`
          INSERT INTO bot_memories (
            id, bot_id, knowledge_base_id, memory_type, content, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `)

        for (const memory of session.memoriesData) {
          const newBotId = botIdMap.get(memory.botId)
          if (newBotId) {
            insertMemoryStmt.run(
              randomUUID(),
              newBotId,
              finalKnowledgeBaseId,
              memory.memoryType,
              memory.content,
              memory.createdAt || now,
              memory.updatedAt || now
            )
          }
        }

        // 4. Insert Knowledge Sources (preserve failed status; queue non-failed for reindexing)
        const insertSourceStmt = this.db.prepare(`
          INSERT INTO knowledge_sources (
            id, knowledge_base_id, file_name, original_file_name, relative_file_path,
            file_type, mime_type, file_size, content_hash, indexing_status,
            error_message, created_at, updated_at, indexed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)

        const insertExtractedDocStmt = this.db.prepare(`
          INSERT INTO knowledge_extracted_documents (
            source_id, schema_version, document_json, document_hash, document_size_bytes, block_count, created_at, updated_at
          ) VALUES (?, 1, ?, ?, ?, ?, ?, ?)
        `)

        const insertValidationReportStmt = this.db.prepare(`
          INSERT INTO knowledge_document_validation (
            source_id, schema_version, status, extraction_status, chunk_coverage_status, report_json, report_hash, created_at, updated_at
          ) VALUES (?, '1.0.0', ?, ?, ?, ?, ?, ?, ?)
        `)

        for (const source of session.sourcesData) {
          const newSourceId = sourceIdMap.get(source.id)!
          const isFailedSource = source.indexingStatus === 'failed'
          const canonicalType = normalizeDocumentFormat(source.fileType) ?? source.fileType
          insertSourceStmt.run(
            newSourceId,
            finalKnowledgeBaseId,
            source.fileName,
            source.originalFileName,
            `originals/${newSourceId}.${canonicalType}`,
            canonicalType,
            source.mimeType,
            source.fileSizeBytes,
            source.contentHash,
            isFailedSource ? 'failed' : 'queued',
            isFailedSource ? (source.errorMessage ?? 'Indexing failed prior to backup') : null,
            now,
            now,
            isFailedSource ? (source.indexedAt ?? null) : null
          )

          // Restore extracted document if bundled
          const stagedDocPath = session.stagedExtractedDocuments?.get(source.id)
          if (stagedDocPath && fs.existsSync(stagedDocPath)) {
            try {
              const rawJson = fs.readFileSync(stagedDocPath, 'utf8')
              const parsedDoc = universalDocumentSchema.parse(JSON.parse(rawJson))
              const updatedDoc = {
                ...parsedDoc,
                id: newSourceId,
                sourceInfo: {
                  ...parsedDoc.sourceInfo,
                  sourceId: newSourceId,
                  knowledgeBaseId: finalKnowledgeBaseId
                }
              }
              const serializedJson = JSON.stringify(updatedDoc)
              const hash = crypto.createHash('sha256').update(serializedJson).digest('hex')
              insertExtractedDocStmt.run(
                newSourceId,
                serializedJson,
                hash,
                Buffer.byteLength(serializedJson, 'utf8'),
                updatedDoc.blocks.length,
                now,
                now
              )
            } catch (docErr) {
              console.warn(`Failed to restore extracted document for source ${source.id}:`, docErr)
            }
          }

          // Restore preservation report if bundled
          const stagedReportPath = session.stagedPreservationReports?.get(source.id)
          if (stagedReportPath && fs.existsSync(stagedReportPath)) {
            try {
              const rawJson = fs.readFileSync(stagedReportPath, 'utf8')
              const parsedReport = documentPreservationReportSchema.parse(JSON.parse(rawJson))
              const updatedReport = {
                ...parsedReport,
                sourceId: newSourceId
              }
              const serializedJson = JSON.stringify(updatedReport)
              const hash = crypto.createHash('sha256').update(serializedJson).digest('hex')
              insertValidationReportStmt.run(
                newSourceId,
                updatedReport.status,
                updatedReport.extractionStatus,
                updatedReport.chunkCoverageStatus,
                serializedJson,
                hash,
                now,
                now
              )
            } catch (repErr) {
              console.warn(`Failed to restore preservation report for source ${source.id}:`, repErr)
            }
          }
        }

        // 4.5. Insert Bot-File Connections after both Bots and Knowledge Sources exist
        if (session.botFileConnectionsData.length > 0) {
          const insertConnStmt = this.db.prepare(`
            INSERT INTO bot_file_connections (
              id, bot_id, knowledge_base_id, source_id, connection_role, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)
          `)
          for (const conn of session.botFileConnectionsData) {
            const newBotId = botIdMap.get(conn.botId)!
            const newSourceId = sourceIdMap.get(conn.sourceId)!
            insertConnStmt.run(
              randomUUID(),
              newBotId,
              finalKnowledgeBaseId,
              newSourceId,
              conn.connectionRole,
              conn.createdAt || now
            )
          }
        }

        // 5. Insert Conversations, Segments, Topological Branches, and Messages
        const insertConvStmt = this.db.prepare(`
          INSERT INTO conversations (
            id, bot_id, knowledge_base_id, title, created_at, updated_at, archived_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `)

        const insertSegmentStmt = this.db.prepare(`
          INSERT INTO conversation_segments (
            id, conversation_id, original_conversation_id, title, segment_order,
            first_message_created_at, last_message_created_at, message_count,
            created_at, archived_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)

        const insertMsgStmt = this.db.prepare(`
          INSERT INTO messages (
            id, conversation_id, segment_id, branch_id, role, content, content_format,
            metadata_json, token_usage_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)

        const insertBranchStmt = this.db.prepare(`
          INSERT INTO conversation_branches (
            id, conversation_id, bot_id, knowledge_base_id, parent_branch_id,
            fork_message_id, fork_message_created_at, title, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)

        const agentRunIdMap = new Map<string, string>()
        for (const run of session.agentRunsData) {
          agentRunIdMap.set(run.id, randomUUID())
        }

        const branchesByBot = new Map<string, ExportConversationBranchDto[]>()
        for (const branch of session.conversationBranchesData) {
          const list = branchesByBot.get(branch.botId) ?? []
          list.push(branch)
          branchesByBot.set(branch.botId, list)
        }

        // Insert consolidated conversations for bots with conversation bundles
        for (const [oldBotId, bundles] of bundlesByBot.entries()) {
          const newBotId = botIdMap.get(oldBotId)
          if (!newBotId) continue

          const canonicalConvId = conversationIdMap.get(canonicalBundleConvId(bundles))!
          const canonicalBundle = bundles[0]
          const maxUpdatedAt = bundles.reduce(
            (max, b) => Math.max(max, b.conversation.updatedAt || b.conversation.createdAt || now),
            canonicalBundle.conversation.createdAt || now
          )

          insertConvStmt.run(
            canonicalConvId,
            newBotId,
            finalKnowledgeBaseId,
            canonicalBundle.conversation.title || 'Conversation',
            canonicalBundle.conversation.createdAt || now,
            maxUpdatedAt,
            canonicalBundle.conversation.archivedAt ?? null
          )

          // Restore preserved segments if present, or synthesize one segment per legacy bundle
          const pendingMessages: Array<{
            readonly msg: ExportMessageDto
            readonly resolvedSegmentId: string
          }> = []
          let nextSegmentOrder = 0
          for (const bundle of bundles) {
            const segmentIdMap = new Map<string, string>()
            let fallbackSegmentId: string

            if (bundle.segments && bundle.segments.length > 0) {
              const sortedSegments = [...bundle.segments].sort(
                (a, b) => a.segmentOrder - b.segmentOrder || a.createdAt - b.createdAt
              )
              for (const seg of sortedSegments) {
                const newSegId = randomUUID()
                segmentIdMap.set(seg.id, newSegId)
                insertSegmentStmt.run(
                  newSegId,
                  canonicalConvId,
                  seg.originalConversationId,
                  seg.title || 'Conversation Segment',
                  nextSegmentOrder++,
                  seg.firstMessageCreatedAt,
                  seg.lastMessageCreatedAt,
                  seg.messageCount,
                  seg.createdAt || now,
                  seg.archivedAt ?? null
                )
              }
              fallbackSegmentId = segmentIdMap.get(sortedSegments[0].id)!
            } else {
              fallbackSegmentId = randomUUID()
              const msgTimestamps = bundle.messages
                .map((m) => m.createdAt)
                .filter((t): t is number => typeof t === 'number' && t > 0)
              const firstMsgAt = msgTimestamps.length > 0 ? Math.min(...msgTimestamps) : null
              const lastMsgAt = msgTimestamps.length > 0 ? Math.max(...msgTimestamps) : null

              insertSegmentStmt.run(
                fallbackSegmentId,
                canonicalConvId,
                bundle.conversation.id,
                bundle.conversation.title || 'Conversation Segment',
                nextSegmentOrder++,
                firstMsgAt,
                lastMsgAt,
                bundle.messages.length,
                bundle.conversation.createdAt || now,
                bundle.conversation.archivedAt ?? null
              )
            }

            for (const msg of bundle.messages) {
              const resolvedSegmentId =
                (msg.segmentId && segmentIdMap.get(msg.segmentId)) || fallbackSegmentId
              pendingMessages.push({ msg, resolvedSegmentId })
            }
          }

          // Pass 1: Insert Main Trunk messages (branch_id IS NULL) so root branch fork targets exist
          for (const { msg, resolvedSegmentId } of pendingMessages) {
            if (msg.branchId) continue
            const remappedMetadata = remapMessageMetadata(
              msg.metadata,
              sourceIdMap,
              finalKnowledgeBaseId,
              agentRunIdMap
            )
            insertMsgStmt.run(
              messageIdMap.get(msg.id) ?? randomUUID(),
              canonicalConvId,
              resolvedSegmentId,
              null,
              msg.role,
              msg.content,
              msg.contentFormat ?? 'markdown',
              JSON.stringify(remappedMetadata),
              JSON.stringify(msg.tokenUsage ?? {}),
              msg.createdAt || now
            )
          }

          // Pass 2: Topological branch + branch-message insertion (respects mutual FKs without disabling FK checks)
          const botBranches = branchesByBot.get(oldBotId) ?? []
          const sortedBranches = sortBranchesTopologically(botBranches)
          const messagesByBranch = new Map<
            string,
            Array<{ readonly msg: ExportMessageDto; readonly resolvedSegmentId: string }>
          >()
          for (const entry of pendingMessages) {
            if (!entry.msg.branchId) continue
            const list = messagesByBranch.get(entry.msg.branchId) ?? []
            list.push(entry)
            messagesByBranch.set(entry.msg.branchId, list)
          }

          for (const branch of sortedBranches) {
            const newBranchId = branchIdMap.get(branch.id)!
            const newParentBranchId = branch.parentBranchId
              ? (branchIdMap.get(branch.parentBranchId) ?? null)
              : null
            const newForkMsgId = messageIdMap.get(branch.forkMessageId)!

            insertBranchStmt.run(
              newBranchId,
              canonicalConvId,
              newBotId,
              finalKnowledgeBaseId,
              newParentBranchId,
              newForkMsgId,
              branch.forkMessageCreatedAt,
              branch.title,
              branch.createdAt || now,
              branch.updatedAt || now
            )

            const ownedMessages = messagesByBranch.get(branch.id) ?? []
            for (const { msg, resolvedSegmentId } of ownedMessages) {
              const remappedMetadata = remapMessageMetadata(
                msg.metadata,
                sourceIdMap,
                finalKnowledgeBaseId,
                agentRunIdMap
              )
              insertMsgStmt.run(
                messageIdMap.get(msg.id) ?? randomUUID(),
                canonicalConvId,
                resolvedSegmentId,
                newBranchId,
                msg.role,
                msg.content,
                msg.contentFormat ?? 'markdown',
                JSON.stringify(remappedMetadata),
                JSON.stringify(msg.tokenUsage ?? {}),
                msg.createdAt || now
              )
            }
          }
        }

        // Insert canonical conversation and initial segment for bots with 0 conversation bundles
        for (const bot of session.botsData) {
          if (!bundlesByBot.has(bot.id)) {
            const newBotId = botIdMap.get(bot.id)
            if (!newBotId) continue
            const canonicalConvId = conversationIdMap.get(`bot-conv-${bot.id}`) ?? randomUUID()
            const convCreatedAt = bot.createdAt || now
            insertConvStmt.run(
              canonicalConvId,
              newBotId,
              finalKnowledgeBaseId,
              `${bot.name} Conversation`,
              convCreatedAt,
              convCreatedAt,
              null
            )
            insertSegmentStmt.run(
              canonicalConvId,
              canonicalConvId,
              canonicalConvId,
              `${bot.name} Conversation`,
              0,
              null,
              null,
              0,
              convCreatedAt,
              null
            )
          }
        }

        // 7. Restore historical Agent Runs and Tool Events (audit history only; never re-executed)
        if (session.agentRunsData.length > 0) {
          const insertAgentRunStmt = this.db.prepare(`
            INSERT INTO agent_runs (
              id, bot_id, conversation_id, branch_id, knowledge_base_id, status, selected_model,
              iteration_count, error_summary, started_at, completed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)

          for (const run of session.agentRunsData) {
            const newBotId = botIdMap.get(run.botId)
            if (!newBotId) continue
            const newRunId = agentRunIdMap.get(run.id)!
            const newConvId = run.conversationId
              ? (conversationIdMap.get(run.conversationId) ?? null)
              : null
            const newBranchId =
              newConvId && run.branchId ? (branchIdMap.get(run.branchId) ?? null) : null
            insertAgentRunStmt.run(
              newRunId,
              newBotId,
              newConvId,
              newBranchId,
              finalKnowledgeBaseId,
              toDbAgentRunStatus(run.status),
              run.selectedModel,
              run.iterationCount,
              run.errorSummary,
              run.startedAt,
              run.completedAt
            )
          }
        }

        if (session.toolEventsData.length > 0) {
          const insertToolEventStmt = this.db.prepare(`
            INSERT INTO tool_events (
              id, agent_run_id, sequence_number, tool_name, status, approval_status,
              arguments_summary, result_summary, error_message, started_at, completed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)

          for (const ev of session.toolEventsData) {
            const newRunId = agentRunIdMap.get(ev.agentRunId)
            if (!newRunId) continue
            insertToolEventStmt.run(
              randomUUID(),
              newRunId,
              ev.sequenceNumber,
              ev.toolName,
              ev.status,
              ev.approvalStatus,
              ev.argumentsSummary,
              ev.resultSummary,
              ev.errorMessage,
              ev.startedAt,
              ev.completedAt
            )
          }
        }
      })

      dbTx()
      isDbCommitted = true
      this.importRecoveryService?.transition(session.sessionId, 'database_committed')

      // 8. Rebuild document chunks and SQLite FTS5 indexes from restored original files
      let reindexSuccessCount = 0
      let reindexFailCount = 0

      this.importRecoveryService?.transition(session.sessionId, 'indexing')
      if (this.documentLifecycleService) {
        for (const source of session.sourcesData) {
          if (source.indexingStatus === 'failed') {
            continue
          }
          const newSourceId = sourceIdMap.get(source.id)!
          try {
            if (
              typeof (this.documentLifecycleService as { restoreAndRegenerateDocument?: unknown })
                .restoreAndRegenerateDocument === 'function'
            ) {
              await (
                this.documentLifecycleService as {
                  restoreAndRegenerateDocument: (opts: {
                    knowledgeBaseId: string
                    sourceId: string
                    expectedContentHash?: string
                  }) => Promise<unknown>
                }
              ).restoreAndRegenerateDocument({
                knowledgeBaseId: finalKnowledgeBaseId,
                sourceId: newSourceId,
                expectedContentHash: source.contentHash
              })
            } else {
              await this.documentLifecycleService.reindex({
                knowledgeBaseId: finalKnowledgeBaseId,
                sourceId: newSourceId
              })
            }
            reindexSuccessCount++
          } catch {
            reindexFailCount++
          }
        }
      } else {
        reindexSuccessCount = session.sourcesData.length
      }

      // 9. Verification & Durable Quarantine Cleanup
      this.importRecoveryService?.transition(session.sessionId, 'verifying')
      let verificationPassed = true
      for (const filePath of copiedFiles) {
        if (!fs.existsSync(filePath)) {
          verificationPassed = false
          break
        }
      }

      if (!verificationPassed) {
        this.importRecoveryService?.transition(session.sessionId, 'recovery_required', {
          errorMessage: 'Post-import verification failed: one or more promoted files missing.'
        })
        throw new Error('Post-import verification failed: promoted files missing.')
      }

      // Clean up quarantine ONLY after verification passes
      if (quarantineDir) {
        try {
          fs.rmSync(quarantineDir, { recursive: true, force: true })
        } catch {
          // Non-critical cleanup
        }
      }

      this.importRecoveryService?.transition(session.sessionId, 'completed')

      // 10. Clean up staging directory and remove session
      await this.cancelImportInternal(session.sessionId)

      const totalMessages = session.conversationBundles.reduce(
        (acc, c) => acc + c.messages.length,
        0
      )

      return {
        success: true,
        cancelled: false,
        strategy,
        knowledgeBaseId: finalKnowledgeBaseId,
        knowledgeBaseName: finalKnowledgeBaseName,
        counts: {
          bots: session.botsData.length,
          memories: session.memoriesData.length,
          sources: session.sourcesData.length,
          conversations: session.conversationBundles.length,
          messages: totalMessages,
          botFileConnections: session.botFileConnectionsData.length,
          conversationBranches: session.conversationBranchesData.length,
          indexedSources: reindexSuccessCount,
          failedSources: reindexFailCount
        }
      }
    } catch (err) {
      if (!isDbCommitted) {
        this.importRecoveryService?.transition(session.sessionId, 'rolling_back')
        // Rollback filesystem changes
        for (const f of copiedFiles) {
          try {
            fs.unlinkSync(f)
          } catch {
            // Ignore
          }
        }

        // If quarantine existed, restore it
        if (quarantineDir) {
          try {
            fs.rmSync(targetOriginalsDir, { recursive: true, force: true })
            fs.renameSync(quarantineDir, targetOriginalsDir)
          } catch {
            this.importRecoveryService?.transition(session.sessionId, 'recovery_required', {
              errorMessage: 'Failed to restore originals from quarantine during rollback.'
            })
          }
        }

        this.importRecoveryService?.transition(session.sessionId, 'failed', {
          errorMessage: err instanceof Error ? err.message : String(err)
        })
      } else if (strategy === 'new') {
        try {
          this.db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(finalKnowledgeBaseId)
        } catch {
          // Ignore
        }
        for (const f of copiedFiles) {
          try {
            fs.unlinkSync(f)
          } catch {
            // Ignore
          }
        }
        this.importRecoveryService?.transition(session.sessionId, 'failed', {
          errorMessage: err instanceof Error ? err.message : String(err)
        })
      }

      await this.cancelImportInternal(session.sessionId)
      throw err
    }
  }

  /**
   * Cancels a pending import session and cleans up its temporary staging files.
   */
  public async cancelImport(rawRequest: CancelImportRequest): Promise<CancelImportResultDto> {
    const parseResult = cancelImportRequestSchema.safeParse(rawRequest)
    if (!parseResult.success) {
      const issueMsg = parseResult.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')
      const err = new Error(`Invalid cancel import request: ${issueMsg}`)
      ;(err as unknown as { code: string }).code = 'VALIDATION_ERROR'
      throw err
    }

    const { sessionId } = parseResult.data
    await this.cancelImportInternal(sessionId)
    return { success: true }
  }

  /**
   * Internal session cleanup helper.
   */
  private async cancelImportInternal(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session) {
      this.sessions.delete(sessionId)
      try {
        const currentEntry = this.importRecoveryService?.getJournalEntry(sessionId)
        if (
          currentEntry &&
          !['completed', 'failed', 'recovery_required'].includes(currentEntry.state)
        ) {
          this.importRecoveryService?.transition(sessionId, 'cancelled', {
            errorMessage: 'Import session cancelled.'
          })
        }
      } catch {
        // Non-critical journal update
      }
      await this.archiveExtractor.cleanStagingDirectory(session.stagingDir)
    }
  }

  /**
   * Automatically clears expired staging sessions.
   */
  private pruneStaleSessions(): void {
    const now = Date.now()
    for (const [sessionId, session] of this.sessions.entries()) {
      if (now - session.createdAt > this.sessionTtlMs) {
        void this.cancelImportInternal(sessionId)
      }
    }
  }
}

function canonicalBundleConvId(bundles: readonly ExportConversationBundleDto[]): string {
  return bundles[0].conversation.id
}

function sortBranchesTopologically(
  branches: readonly ExportConversationBranchDto[]
): ExportConversationBranchDto[] {
  const byParent = new Map<string | null, ExportConversationBranchDto[]>()
  for (const branch of branches) {
    const key = branch.parentBranchId ?? null
    const list = byParent.get(key) ?? []
    list.push(branch)
    byParent.set(key, list)
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  const ordered: ExportConversationBranchDto[] = []
  const queue: Array<ExportConversationBranchDto> = [...(byParent.get(null) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()!
    ordered.push(current)
    const children = byParent.get(current.id)
    if (children && children.length > 0) {
      queue.push(...children)
    }
  }
  return ordered
}

function validatePhase15ArchiveGraph(
  session: StagedImportSession,
  conversationIdMap: ReadonlyMap<string, string>
): void {
  const botsById = new Map<string, ExportBotDto>()
  for (const bot of session.botsData) {
    botsById.set(bot.id, bot)
  }

  for (const bot of session.botsData) {
    if (!bot.parentBotId) continue
    if (bot.parentBotId === bot.id) {
      throw new Error(
        `Archive validation failed: Bot '${bot.id}' cannot reference itself as parent.`
      )
    }
    if (!botsById.has(bot.parentBotId)) {
      throw new Error(
        `Archive validation failed: Bot '${bot.id}' references missing parent Bot '${bot.parentBotId}'.`
      )
    }
    const visited = new Set<string>([bot.id])
    let cursor: string | null | undefined = bot.parentBotId
    while (cursor) {
      if (visited.has(cursor)) {
        throw new Error('Archive validation failed: circular Bot lineage cycle detected.')
      }
      visited.add(cursor)
      cursor = botsById.get(cursor)?.parentBotId ?? null
    }
  }

  const sourcesById = new Set(session.sourcesData.map((s) => s.id))
  const seenConnections = new Set<string>()
  for (const conn of session.botFileConnectionsData) {
    if (conn.knowledgeBaseId !== session.kbData.id) {
      throw new Error(
        `Archive validation failed: Bot-File connection '${conn.id}' references a different Knowledge Base.`
      )
    }
    if (!botsById.has(conn.botId)) {
      throw new Error(
        `Archive validation failed: Bot-File connection '${conn.id}' references unknown Bot '${conn.botId}'.`
      )
    }
    if (!sourcesById.has(conn.sourceId)) {
      throw new Error(
        `Archive validation failed: Bot-File connection '${conn.id}' references unknown source '${conn.sourceId}'.`
      )
    }
    const key = `${conn.botId}::${conn.sourceId}`
    if (seenConnections.has(key)) {
      throw new Error(
        `Archive validation failed: duplicate Bot-File connection for Bot '${conn.botId}' and source '${conn.sourceId}'.`
      )
    }
    seenConnections.add(key)
  }

  const convOwnerBotId = new Map<string, string>()
  const msgsByCanonicalConv = new Map<string, Map<string, ExportMessageDto>>()
  for (const bundle of session.conversationBundles) {
    convOwnerBotId.set(bundle.conversation.id, bundle.conversation.botId)
    const canonicalConvId = conversationIdMap.get(bundle.conversation.id)
    if (!canonicalConvId) continue
    let msgMap = msgsByCanonicalConv.get(canonicalConvId)
    if (!msgMap) {
      msgMap = new Map<string, ExportMessageDto>()
      msgsByCanonicalConv.set(canonicalConvId, msgMap)
    }
    for (const msg of bundle.messages) {
      msgMap.set(msg.id, msg)
    }
  }

  const branchesById = new Map<string, ExportConversationBranchDto>()
  for (const branch of session.conversationBranchesData) {
    branchesById.set(branch.id, branch)
  }

  for (const branch of session.conversationBranchesData) {
    if (branch.knowledgeBaseId !== session.kbData.id) {
      throw new Error(
        `Archive validation failed: branch '${branch.id}' references a different Knowledge Base.`
      )
    }
    if (!botsById.has(branch.botId)) {
      throw new Error(
        `Archive validation failed: branch '${branch.id}' references unknown Bot '${branch.botId}'.`
      )
    }
    const convBotId = convOwnerBotId.get(branch.conversationId)
    const canonicalConvId = conversationIdMap.get(branch.conversationId)
    if (!convBotId || !canonicalConvId || convBotId !== branch.botId) {
      throw new Error(
        `Archive validation failed: branch '${branch.id}' does not match its conversation owner.`
      )
    }
    if (branch.parentBranchId === branch.id) {
      throw new Error(`Archive validation failed: branch '${branch.id}' cannot be its own parent.`)
    }

    const ancestorBranchIds = new Set<string>()
    const visitedBranches = new Set<string>([branch.id])
    let cursor: string | null = branch.parentBranchId
    while (cursor) {
      if (visitedBranches.has(cursor)) {
        throw new Error('Archive validation failed: circular conversation branch lineage detected.')
      }
      visitedBranches.add(cursor)
      const parentBranch = branchesById.get(cursor)
      if (!parentBranch) {
        throw new Error(
          `Archive validation failed: branch '${branch.id}' references missing parent branch '${cursor}'.`
        )
      }
      if (
        parentBranch.botId !== branch.botId ||
        conversationIdMap.get(parentBranch.conversationId) !== canonicalConvId
      ) {
        throw new Error(
          `Archive validation failed: branch '${branch.id}' crosses conversation or Bot boundary.`
        )
      }
      ancestorBranchIds.add(cursor)
      cursor = parentBranch.parentBranchId
    }

    const forkMsg = msgsByCanonicalConv.get(canonicalConvId)?.get(branch.forkMessageId)
    if (!forkMsg) {
      throw new Error(
        `Archive validation failed: branch '${branch.id}' fork message '${branch.forkMessageId}' does not exist in target conversation.`
      )
    }
    if (forkMsg.branchId && !ancestorBranchIds.has(forkMsg.branchId)) {
      throw new Error(
        `Archive validation failed: branch '${branch.id}' fork message belongs to an unrelated branch.`
      )
    }
  }

  for (const bundle of session.conversationBundles) {
    const bundleCanonicalConv = conversationIdMap.get(bundle.conversation.id)
    for (const msg of bundle.messages) {
      if (!msg.branchId) continue
      const targetBranch = branchesById.get(msg.branchId)
      if (
        !targetBranch ||
        conversationIdMap.get(targetBranch.conversationId) !== bundleCanonicalConv
      ) {
        throw new Error(
          `Archive validation failed: message '${msg.id}' references invalid branch '${msg.branchId}'.`
        )
      }
    }
  }

  for (const run of session.agentRunsData) {
    if (run.conversationId === null && run.branchId) {
      throw new Error(
        `Archive validation failed: detached agent run '${run.id}' cannot reference branch '${run.branchId}'.`
      )
    }
    if (run.conversationId && run.branchId) {
      const targetBranch = branchesById.get(run.branchId)
      const runCanonicalConv = conversationIdMap.get(run.conversationId)
      if (
        !targetBranch ||
        targetBranch.botId !== run.botId ||
        conversationIdMap.get(targetBranch.conversationId) !== runCanonicalConv
      ) {
        throw new Error(
          `Archive validation failed: agent run '${run.id}' references invalid or mismatched branch '${run.branchId}'.`
        )
      }
    }
  }
}
