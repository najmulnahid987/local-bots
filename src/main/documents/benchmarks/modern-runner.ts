import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createMigratedTestDatabase } from '../../database/testing/test-database'
import {
  BotFileConnectionRepository,
  BotRepository,
  ConversationRepository,
  DocumentValidationRepository,
  ExtractedDocumentRepository,
  KnowledgeBaseRepository,
  KnowledgeSourceRepository,
  MessageRepository,
  ProviderConnectionRepository,
  type CreateKnowledgeChunkInput,
  type CredentialRef
} from '../../database/repositories'
import { DocumentFileValidator } from '../document-file-validator'
import { DocumentStorageManager } from '../document-storage-manager'
import { StaticDocumentSettingsProvider } from '../document-settings'
import { DocumentExtractionService } from '../extraction/extraction-service'
import {
  InProcessExecutionBoundary,
  UtilityProcessExecutionBoundary
} from '../extraction/execution-boundary'
import { FormatDetector } from '../extraction/format-detector'
import { documentExtractionResultToUniversalDocument, validateUniversalDocument } from '../model'
import { UniversalDocumentChunker } from '../chunking/universal-document-chunker'
import { TokenEstimator } from '../chunking/token-estimator'
import { SourceElementInventoryGenerator } from '../validation/source-element-inventory'
import { PreservationValidator } from '../validation/preservation-validator'
import { ActiveWorkspaceContext } from '../../services/active-workspace-context'
import { BotFileAccessService } from '../../services/bot-file-access-service'
import { BotRagService } from '../../services/bot-rag-service'
import { formatRetrievedContext } from '../../services/rag-prompt-builder'
import {
  ConversationManagerService,
  ConversationManagerError
} from '../../services/conversation-manager'
import { DocumentLifecycleService } from '../lifecycle/document-lifecycle-service'
import { citationDtoSchema } from '../../../shared/conversations'
import {
  PHASE16_GOLDEN_MANIFEST_VERSION,
  generatePhase16GoldenCorpus
} from './golden/phase16-corpus'
import { PHASE16_QA_DATASET } from './golden/phase16-qa-dataset'
import { computeNdcgAtK, computePercentileStats, computePrecisionAtK } from './evaluators/metrics'
import {
  benchmarkUtilityWorkerBoundary,
  evaluateModernChunkQuality,
  evaluateModernExtractionPreservation
} from './evaluators/modern-evaluators'
import type {
  BenchmarkMode,
  BenchmarkResultStatus,
  FormatBenchmarkSummary,
  GeneratedV2Fixture,
  ModernBenchmarkReport,
  ModernChunkQualityMetrics,
  ModernCitationCheckResult,
  ModernContextBudgetMetrics,
  ModernExtractionPreservationMetrics,
  ModernRetrievalCaseResult,
  ModernRetrievalSummary,
  PercentileSummary,
  PipelineStageTimings,
  QualityGateResult,
  WorkerBoundaryBenchmarkResult
} from './types'

export interface ModernBenchmarkRunOptions {
  readonly mode?: BenchmarkMode
  readonly fixtureIds?: readonly string[]
  readonly useWorkerBoundary?: boolean
  readonly measureMemoryDelta?: boolean
}

function resolveGitHeadSafe(): string | null {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim()
  } catch {
    return null
  }
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * End-to-end modern Orbit Phase 16 Benchmark Runner connecting:
 * DocumentFileValidator -> FormatDetector -> DocumentExtractionService -> UniversalDocument ->
 * UniversalDocumentChunker -> PreservationValidator -> SQLite/FTS5 -> BotRagService ->
 * formatRetrievedContext -> ConversationManagerService.resolveCitation().
 */
export class ModernBenchmarkRunner {
  public async run(options?: ModernBenchmarkRunOptions): Promise<ModernBenchmarkReport> {
    const mode: BenchmarkMode = options?.mode ?? 'full'
    const useWorkerBoundary = options?.useWorkerBoundary ?? true
    const corpus = generatePhase16GoldenCorpus()
    const selectedFixtures: GeneratedV2Fixture[] = options?.fixtureIds
      ? options.fixtureIds
          .map((id) => corpus.get(id))
          .filter((f): f is GeneratedV2Fixture => Boolean(f))
      : Array.from(corpus.values())

    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-p16-modern-bench-'))
    const inputFilesDir = path.join(tmpRoot, 'inputs')
    const docsDir = path.join(tmpRoot, 'documents')
    fs.mkdirSync(inputFilesDir, { recursive: true })
    fs.mkdirSync(docsDir, { recursive: true })

    const dbCtx = createMigratedTestDatabase()
    const db = dbCtx.db
    const sqliteVersionRow = db.prepare('SELECT sqlite_version() AS v').get() as { v: string }
    const memBefore = options?.measureMemoryDelta ? process.memoryUsage() : null

    const settingsProvider = new StaticDocumentSettingsProvider()
    const validator = new DocumentFileValidator(settingsProvider)
    const storageManager = new DocumentStorageManager({ documentsDir: docsDir })
    const extractionService = new DocumentExtractionService({
      settingsProvider,
      boundary: useWorkerBoundary
        ? new UtilityProcessExecutionBoundary()
        : new InProcessExecutionBoundary()
    })
    const universalChunker = new UniversalDocumentChunker(settingsProvider)
    const inventoryGenerator = new SourceElementInventoryGenerator()
    const preservationValidator = new PreservationValidator({ inventoryGenerator })

    const kbRepo = new KnowledgeBaseRepository(db)
    const botRepo = new BotRepository(db)
    const sourceRepo = new KnowledgeSourceRepository(db)
    const extractedRepo = new ExtractedDocumentRepository(db)
    const validationRepo = new DocumentValidationRepository(db)
    const fileConnRepo = new BotFileConnectionRepository(db)
    const convRepo = new ConversationRepository(db)
    const msgRepo = new MessageRepository(db)
    const providerRepo = new ProviderConnectionRepository(db)
    const activeContext = new ActiveWorkspaceContext({ kbRepo })

    const fileAccessService = new BotFileAccessService({
      db,
      botRepo,
      kbRepo,
      sourceRepo,
      connectionRepo: fileConnRepo,
      activeContext
    })
    const ragService = new BotRagService({
      db,
      botRepository: botRepo,
      knowledgeBaseRepository: kbRepo,
      knowledgeSourceRepository: sourceRepo,
      fileAccessService
    })
    const convManager = new ConversationManagerService({
      db,
      conversationRepo: convRepo,
      messageRepo: msgRepo,
      botRepo,
      sourceRepo,
      fileAccessService,
      activeContext
    })
    const lifecycleService = new DocumentLifecycleService({
      db,
      sourceRepository: sourceRepo,
      extractedDocumentRepository: extractedRepo,
      validationRepository: validationRepo,
      storageManager,
      extractionService
    })

    const extractionPreservationResults: ModernExtractionPreservationMetrics[] = []
    const chunkQualityResults: ModernChunkQualityMetrics[] = []
    const stageSamples: PipelineStageTimings[] = []
    const ingestedByFixtureId = new Map<
      string,
      { sourceId: string; filename: string; canonicalFormat: string }
    >()
    const perFormatTimings = new Map<string, number[]>()

    const needsIngestionStages =
      mode === 'full' ||
      mode === 'extraction' ||
      mode === 'chunking' ||
      mode === 'preservation' ||
      mode === 'retrieval' ||
      mode === 'contextBudget' ||
      mode === 'performance'

    const needsRetrievalStage = mode === 'full' || mode === 'retrieval' || mode === 'performance'
    const needsContextStage = mode === 'full' || mode === 'contextBudget'
    const needsWorkerStage = mode === 'full' || mode === 'workerBoundary' || mode === 'performance'

    const sessionAlpha = `bench-session-${randomUUID()}`

    try {
      const kbAlpha = kbRepo.create({ name: 'P16 Golden KB Alpha' })
      const kbBeta = kbRepo.create({ name: 'P16 Golden KB Beta' })
      const kbAlphaId = kbAlpha.id
      const kbBetaId = kbBeta.id
      activeContext.activateWorkspace(sessionAlpha, kbAlphaId)

      const prov = providerRepo.create({
        providerId: 'openai',
        authMode: 'api_key',
        label: 'Benchmark Dummy Provider',
        credentialRef: 'cred_00000000-0000-4000-8000-000000000001' as CredentialRef
      })
      const botAlpha = botRepo.create({
        knowledgeBaseId: kbAlphaId,
        providerConnectionId: prov.id,
        name: 'Golden Evaluator Bot Alpha',
        modelId: 'gpt-4o',
        systemPrompt: 'Cite sources accurately.'
      })
      const botBeta = botRepo.create({
        knowledgeBaseId: kbBetaId,
        providerConnectionId: prov.id,
        name: 'Golden Evaluator Bot Beta',
        modelId: 'gpt-4o',
        systemPrompt: 'Isolated KB Beta Bot.'
      })
      const botAlphaId = botAlpha.id
      const botBetaId = botBeta.id
      const convAlphaId = convManager.openBotConversation(sessionAlpha, botAlphaId).conversation.id

      // Seed KB Beta with isolated secret document (outside KB Alpha)
      const betaSourceId = randomUUID()
      const betaBytes = Buffer.from(
        JSON.stringify({ isolatedSecret: 'BETA-ISOLATED-SECRET-999', kb: 'beta' }),
        'utf8'
      )
      const betaPath = path.join(inputFilesDir, 'beta_secret.json')
      await fs.promises.writeFile(betaPath, betaBytes)
      const betaVal = await validator.validate(betaPath)
      const betaStored = await storageManager.storeOriginal({
        knowledgeBaseId: kbBetaId,
        sourceId: betaSourceId,
        extension: betaVal.extension,
        sourcePath: betaVal.sourcePath,
        expectedSize: betaVal.fileSizeBytes,
        expectedHash: betaVal.contentHash,
        expectedMtimeMs: betaVal.sourceMetadata.mtimeMs,
        expectedIno: betaVal.sourceMetadata.ino
      })
      sourceRepo.create({
        id: betaSourceId,
        knowledge_base_id: kbBetaId,
        file_name: betaVal.originalFileName,
        original_file_name: betaVal.originalFileName,
        relative_file_path: betaStored.relativeFilePath,
        file_type: betaVal.fileType,
        mime_type: betaVal.mimeType,
        file_size: betaStored.fileSizeBytes,
        content_hash: betaStored.contentHash,
        indexing_status: 'completed'
      })
      const betaUDoc = await extractionService.extractUniversal(
        {
          bytes: betaBytes,
          filenameHint: betaVal.originalFileName,
          mimeTypeHint: betaVal.mimeType,
          formatHint: betaVal.fileType
        },
        {
          sourceId: betaSourceId,
          knowledgeBaseId: kbBetaId,
          originalFileName: betaVal.originalFileName,
          mimeType: betaVal.mimeType
        }
      )
      const betaChunks = universalChunker.chunk(betaUDoc)
      sourceRepo.insertChunks(
        betaChunks.chunks.map((c) => ({
          id: randomUUID(),
          knowledge_base_id: kbBetaId,
          source_id: betaSourceId,
          chunk_index: c.chunkIndex,
          content: c.content,
          page_number: c.pageNumber,
          token_count: c.tokenCount,
          metadata_json: JSON.stringify(c.metadata ?? {})
        }))
      )

      // Execute ingestion pipeline stage-by-stage on selected fixtures
      if (needsIngestionStages) {
        for (const fixture of selectedFixtures) {
          const { spec, contentBytes } = fixture
          const tempFilePath = path.join(inputFilesDir, `${spec.id}_${spec.filename}`)
          await fs.promises.writeFile(tempFilePath, contentBytes)
          const sourceId = randomUUID()
          const totalStart = performance.now()

          // Stage 1: Validate file & detect format
          const tValStart = performance.now()
          let validationPassed = false
          let validationResult: Awaited<ReturnType<typeof validator.validate>> | null = null
          try {
            validationResult = await validator.validate(tempFilePath)
            FormatDetector.detect(
              contentBytes,
              validationResult.originalFileName,
              validationResult.mimeType,
              validationResult.fileType
            )
            validationPassed = true
          } catch {
            validationPassed = false
          }
          const validationMs = roundMs(performance.now() - tValStart)

          if (!validationResult) {
            extractionPreservationResults.push({
              fixtureId: spec.id,
              canonicalFormat: spec.canonicalFormat,
              validationPassed: false,
              extractionSucceeded: false,
              blockCount: 0,
              warningCount: 0,
              expectedMarkersTotal: spec.expectedTextMarkers.length,
              expectedMarkersFound: 0,
              missingMarkers: spec.expectedTextMarkers,
              extractionStatus: 'failed',
              chunkCoverageStatus: 'failed',
              overallPreservationStatus: 'failed',
              textualFidelityStatus: 'failed',
              structuralFidelityStatus: 'failed',
              textualFidelity: 0,
              structuralFidelity: 0,
              deliberateExclusionsAccounted: false,
              securityRejectionTriggered: Boolean(spec.expectValidationFailure),
              provenanceKeysPresent: []
            })
            continue
          }

          // Store original in managed KB storage
          const stored = await storageManager.storeOriginal({
            knowledgeBaseId: kbAlphaId,
            sourceId,
            extension: validationResult.extension,
            sourcePath: validationResult.sourcePath,
            expectedSize: validationResult.fileSizeBytes,
            expectedHash: validationResult.contentHash,
            expectedMtimeMs: validationResult.sourceMetadata.mtimeMs,
            expectedIno: validationResult.sourceMetadata.ino
          })
          const now = Date.now()
          sourceRepo.create({
            id: sourceId,
            knowledge_base_id: kbAlphaId,
            file_name: spec.filename,
            original_file_name: spec.filename,
            relative_file_path: stored.relativeFilePath,
            file_type: validationResult.fileType,
            mime_type: validationResult.mimeType,
            file_size: stored.fileSizeBytes,
            content_hash: stored.contentHash,
            indexing_status: 'processing',
            created_at: now,
            updated_at: now,
            indexed_at: null
          })

          // Stage 2: Extract + Stage 3: Convert to UniversalDocument
          const tExtStart = performance.now()
          let extractionFailed = false
          let extractionErrorMsg = ''
          let rawExtract: Awaited<ReturnType<typeof extractionService.extract>> | null = null
          try {
            rawExtract = await extractionService.extract({
              bytes: contentBytes,
              filenameHint: spec.filename,
              mimeTypeHint: validationResult.mimeType,
              formatHint: validationResult.fileType
            })
          } catch (extractErr) {
            extractionFailed = true
            extractionErrorMsg =
              extractErr instanceof Error ? extractErr.message : String(extractErr)
            if (!spec.expectExtractionFailure) {
              console.warn(
                `[BENCH_EXTRACT_FAIL] ${spec.id} (${spec.canonicalFormat}): ${extractionErrorMsg}`
              )
            }
          }
          const extractionMs = roundMs(performance.now() - tExtStart)

          if (extractionFailed || !rawExtract) {
            sourceRepo.updateStatus(sourceId, kbAlphaId, 'failed', 'Extraction rejected or failed.')
            extractionPreservationResults.push({
              fixtureId: spec.id,
              canonicalFormat: spec.canonicalFormat,
              validationPassed,
              extractionSucceeded: false,
              blockCount: 0,
              warningCount: 0,
              expectedMarkersTotal: spec.expectedTextMarkers.length,
              expectedMarkersFound: 0,
              missingMarkers: spec.expectedTextMarkers,
              extractionStatus: 'failed',
              chunkCoverageStatus: 'failed',
              overallPreservationStatus: 'failed',
              textualFidelityStatus: 'failed',
              structuralFidelityStatus: 'failed',
              textualFidelity: 0,
              structuralFidelity: 0,
              deliberateExclusionsAccounted: spec.expectExtractionFailure === true,
              securityRejectionTriggered: spec.expectExtractionFailure === true,
              provenanceKeysPresent: []
            })
            continue
          }

          const tUdmStart = performance.now()
          const universalDoc = documentExtractionResultToUniversalDocument(rawExtract, {
            sourceId,
            knowledgeBaseId: kbAlphaId,
            originalFileName: spec.filename,
            mimeType: validationResult.mimeType
          })
          validateUniversalDocument(universalDoc)
          const udmConversionMs = roundMs(performance.now() - tUdmStart)

          // Stage 4: Chunk via UniversalDocumentChunker + determinism repeat
          const tChunkStart = performance.now()
          const chunkResult = universalChunker.chunk(universalDoc)
          const chunkingMs = roundMs(performance.now() - tChunkStart)
          const repeatChunkResult =
            mode === 'chunking' || mode === 'full'
              ? universalChunker.chunk(universalDoc)
              : undefined

          const chunkMetrics = evaluateModernChunkQuality(
            spec,
            universalDoc,
            chunkResult,
            repeatChunkResult,
            settingsProvider.getSettings().chunkTargetTokens
          )
          chunkQualityResults.push(chunkMetrics)

          // Stage 5: Independent Inventory + Stage 6: Preservation Validation
          const tInvStart = performance.now()
          const inventory = inventoryGenerator.generateInventory(
            validationResult.fileType,
            contentBytes,
            universalDoc
          )
          const preservationInventoryMs = roundMs(performance.now() - tInvStart)

          const tPresStart = performance.now()
          const presReport = preservationValidator.validate({
            sourceId,
            format: validationResult.fileType,
            rawBytes: contentBytes,
            universalDocument: universalDoc,
            chunkingResult: chunkResult,
            inventory
          })
          const preservationValidationMs = roundMs(performance.now() - tPresStart)

          extractionPreservationResults.push(
            evaluateModernExtractionPreservation(
              spec,
              validationPassed,
              universalDoc,
              presReport,
              false
            )
          )

          // Stage 7: Persist atomically to SQLite + FTS5 (only non-edge or searchable docs pollute search index)
          const tPersistStart = performance.now()
          const persistNow = Date.now()
          const chunkInputs: CreateKnowledgeChunkInput[] = chunkResult.chunks.map((c) => ({
            id: randomUUID(),
            knowledge_base_id: kbAlphaId,
            source_id: sourceId,
            chunk_index: c.chunkIndex,
            content: c.content,
            page_number: c.pageNumber,
            token_count: c.tokenCount,
            metadata_json: JSON.stringify({ ...c.metadata, chunkerVersion: c.chunkerVersion }),
            created_at: persistNow
          }))
          db.transaction(() => {
            extractedRepo.save(sourceId, universalDoc, persistNow, kbAlphaId)
            validationRepo.saveReport(sourceId, presReport, persistNow, kbAlphaId)
            sourceRepo.insertChunks(chunkInputs)
            sourceRepo.complete(sourceId, kbAlphaId, persistNow)
          })()
          const persistenceAndFtsMs = roundMs(performance.now() - tPersistStart)

          ingestedByFixtureId.set(spec.id, {
            sourceId,
            filename: spec.filename,
            canonicalFormat: validationResult.fileType
          })

          const totalPipelineMs = roundMs(performance.now() - totalStart)
          stageSamples.push({
            validationMs,
            extractionMs,
            udmConversionMs,
            chunkingMs,
            preservationInventoryMs,
            preservationValidationMs,
            persistenceAndFtsMs,
            retrievalMs: 0,
            citationResolutionMs: 0,
            totalPipelineMs
          })

          const list = perFormatTimings.get(spec.canonicalFormat) ?? []
          list.push(totalPipelineMs)
          perFormatTimings.set(spec.canonicalFormat, list)
        }
      }

      // Stage 8 & 9: FTS5 Retrieval, Citations & Access Control
      const retrievalCaseResults: ModernRetrievalCaseResult[] = []
      let retrievalSummary: ModernRetrievalSummary | null = null
      const retrievalLatencySamples: number[] = []
      const citationLatencySamples: number[] = []

      if (needsRetrievalStage) {
        const qaSubset = options?.fixtureIds
          ? PHASE16_QA_DATASET.filter(
              (q) => !q.shouldBeAnswerable || ingestedByFixtureId.has(q.expectedSourceFixtureId)
            )
          : PHASE16_QA_DATASET

        let answerableQueries = 0
        let recall1Hits = 0
        let recall3Hits = 0
        let recall5Hits = 0
        let mrrSum = 0
        let p5Sum = 0
        let ndcg5Sum = 0
        let identTotal = 0
        let identHits = 0
        let citTotal = 0
        let citSourceHits = 0
        let citLocTotal = 0
        let citLocHits = 0
        let wrongKbLeakCount = 0

        for (const qa of qaSubset) {
          const botId = qa.targetKb === 'beta' ? botBetaId : botAlphaId
          const tRetStart = performance.now()
          const ret = ragService.retrieve({
            botId,
            query: qa.query,
            topK: 5,
            maxContextTokens: 4000
          })
          retrievalLatencySamples.push(roundMs(performance.now() - tRetStart))

          const expectedSource = ingestedByFixtureId.get(qa.expectedSourceFixtureId)

          if (!qa.shouldBeAnswerable) {
            const leaked =
              qa.expectedRelevantFactMarkers.length > 0
                ? ret.chunks.some((c) =>
                    qa.expectedRelevantFactMarkers.some((m) => c.content.includes(m))
                  )
                : ret.chunks.length > 0
            if (qa.category === 'cross_kb_isolation' && leaked) {
              wrongKbLeakCount++
            }
            retrievalCaseResults.push({
              queryId: qa.id,
              category: qa.category,
              canonicalFormat: qa.canonicalFormat,
              query: qa.query,
              rank: null,
              hitAt1: false,
              hitAt3: false,
              hitAt5: false,
              reciprocalRank: 0,
              precisionAt5: 0,
              ndcgAt5: 0,
              retrievedCount: ret.chunks.length,
              wrongKbHitCount:
                qa.category === 'cross_kb_isolation' && leaked ? ret.chunks.length : 0,
              status: leaked ? 'FAIL' : 'PASS',
              matchedMarkers: []
            })
            continue
          }

          answerableQueries++
          if (qa.category === 'identifier') identTotal++

          const relevanceFlags = ret.chunks.map((c) => {
            const sourceMatch = expectedSource ? c.sourceId === expectedSource.sourceId : false
            const markerMatch = qa.expectedRelevantFactMarkers.some((m) => c.content.includes(m))
            return sourceMatch && markerMatch
          })
          const firstRelIdx = relevanceFlags.findIndex(Boolean)
          const rank = firstRelIdx === -1 ? null : firstRelIdx + 1
          const matchedMarkers =
            firstRelIdx !== -1
              ? qa.expectedRelevantFactMarkers.filter((m) =>
                  ret.chunks[firstRelIdx].content.includes(m)
                )
              : []

          const hitAt1 = rank === 1
          const hitAt3 = rank !== null && rank <= 3
          const hitAt5 = rank !== null && rank <= 5
          const rr = rank !== null ? 1 / rank : 0
          const p5 = computePrecisionAtK(relevanceFlags, 5)
          const ndcg5 = computeNdcgAtK(relevanceFlags, 1, 5)

          if (hitAt1) recall1Hits++
          if (hitAt3) recall3Hits++
          if (hitAt5) {
            recall5Hits++
            if (qa.category === 'identifier') identHits++
          }
          mrrSum += rr
          p5Sum += p5
          ndcg5Sum += ndcg5

          // Real ConversationManagerService.resolveCitation() verification
          let citationCheck: ModernCitationCheckResult | undefined
          if (hitAt5 && firstRelIdx !== -1 && expectedSource) {
            citTotal++
            const matchedChunk = ret.chunks[firstRelIdx]
            const parsedCit = citationDtoSchema.parse(matchedChunk.citation)
            const msg = msgRepo.create({
              conversationId: convAlphaId,
              botId: botAlphaId,
              knowledgeBaseId: kbAlphaId,
              role: 'assistant',
              content: `Verified [${parsedCit.citationNumber}].`,
              contentFormat: 'markdown',
              metadata: { citations: [parsedCit] }
            })
            const tCitStart = performance.now()
            try {
              const resolved = convManager.resolveCitation(sessionAlpha, {
                conversationId: convAlphaId,
                messageId: msg.id,
                citationNumber: parsedCit.citationNumber
              })
              citationLatencySamples.push(roundMs(performance.now() - tCitStart))

              const sourceIdMatched = resolved.sourceId === expectedSource.sourceId
              const originalFileNameMatched = resolved.fileName === qa.expectedOriginalFileName
              const canonicalFileTypeMatched = resolved.fileType === qa.expectedCanonicalFileType

              let locationMatched = true
              if (qa.expectedLocationSubstrings && qa.expectedLocationSubstrings.length > 0) {
                citLocTotal++
                const labelText = [
                  resolved.locationLabel ?? '',
                  ...(resolved.headingPath ?? []),
                  resolved.pageNumber ? `Page ${resolved.pageNumber}` : '',
                  resolved.lineRange
                    ? `Line ${resolved.lineRange.start} Lines ${resolved.lineRange.start}`
                    : ''
                ].join(' ')
                locationMatched = qa.expectedLocationSubstrings.some((sub) =>
                  labelText.toLowerCase().includes(sub.toLowerCase())
                )
                if (locationMatched) citLocHits++
              }

              if (sourceIdMatched && originalFileNameMatched && canonicalFileTypeMatched) {
                citSourceHits++
              }
              citationCheck = {
                resolved: true,
                sourceIdMatched,
                originalFileNameMatched,
                canonicalFileTypeMatched,
                locationMatched,
                observedLocationLabel: resolved.locationLabel ?? null
              }
            } catch (err) {
              citationCheck = {
                resolved: false,
                sourceIdMatched: false,
                originalFileNameMatched: false,
                canonicalFileTypeMatched: false,
                locationMatched: false,
                observedLocationLabel: null,
                errorCode: err instanceof Error ? err.message : String(err)
              }
            }
          } else {
            citTotal++
          }

          retrievalCaseResults.push({
            queryId: qa.id,
            category: qa.category,
            canonicalFormat: qa.canonicalFormat,
            query: qa.query,
            rank,
            hitAt1,
            hitAt3,
            hitAt5,
            reciprocalRank: roundMs(rr),
            precisionAt5: roundMs(p5),
            ndcgAt5: roundMs(ndcg5),
            retrievedCount: ret.chunks.length,
            wrongKbHitCount: 0,
            status: (hitAt5 ? 'PASS' : 'FAIL') as BenchmarkResultStatus,
            citationCheck,
            matchedMarkers
          })
        }

        // Verify BotBeta sees ONLY its own KB-Beta secret & zero KB-Alpha items
        const betaCheck = ragService.retrieve({
          botId: botBetaId,
          query: 'BETA-ISOLATED-SECRET-999',
          topK: 5,
          maxContextTokens: 2000
        })
        const betaCrossCheck = ragService.retrieve({
          botId: botBetaId,
          query: 'foo_bar.baz',
          topK: 5,
          maxContextTokens: 2000
        })
        const betaLeakedAlpha = betaCrossCheck.chunks.some((c) => c.content.includes('foo_bar.baz'))
        if (betaLeakedAlpha) wrongKbLeakCount++

        // Verify selected_documents access control (0 links -> blocks retrieval; 1 prioritized link -> allows only that doc)
        let accessControlChecksPassed = betaCheck.chunks.some((c) =>
          c.content.includes('BETA-ISOLATED-SECRET-999')
        )
        const jsonSrc = ingestedByFixtureId.get('P16-JSON-01')
        const sqlSrc = ingestedByFixtureId.get('P16-SQL-01')
        if (jsonSrc && sqlSrc) {
          fileAccessService.setFileAccessMode(sessionAlpha, {
            botId: botAlphaId,
            fileAccessMode: 'selected_documents'
          })
          const zeroLinksRes = ragService.retrieve({
            botId: botAlphaId,
            query: 'foo_bar.baz',
            topK: 5
          })
          if (zeroLinksRes.chunks.length !== 0) accessControlChecksPassed = false

          fileAccessService.connectFile(sessionAlpha, {
            botId: botAlphaId,
            sourceId: jsonSrc.sourceId,
            connectionRole: 'prioritized'
          })
          const selectedOnlyJson = ragService.retrieve({
            botId: botAlphaId,
            query: 'foo_bar.baz',
            topK: 5
          })
          const blockedSqlWhenUnlinked = ragService.retrieve({
            botId: botAlphaId,
            query: 'SELECT_USERS',
            topK: 5
          })
          if (
            selectedOnlyJson.chunks.length === 0 ||
            !selectedOnlyJson.chunks.every((c) => c.sourceId === jsonSrc.sourceId) ||
            blockedSqlWhenUnlinked.chunks.length !== 0
          ) {
            accessControlChecksPassed = false
          }

          // Restore all_kb_documents before deletion check
          fileAccessService.setFileAccessMode(sessionAlpha, {
            botId: botAlphaId,
            fileAccessMode: 'all_kb_documents'
          })
        }

        // Verify safe unavailable citation rejection when cited source is deleted
        let deletedSourceSafeRejectVerified = false
        const ephemeralSrc = ingestedByFixtureId.get('P16-ALIAS-TEXT')
        if (ephemeralSrc) {
          const epRet = ragService.retrieve({
            botId: botAlphaId,
            query: 'ALIAS-TEXT-MARKER-101',
            topK: 3
          })
          const epChunk = epRet.chunks.find((c) => c.sourceId === ephemeralSrc.sourceId)
          if (epChunk) {
            const epCit = citationDtoSchema.parse(epChunk.citation)
            const msgDel = msgRepo.create({
              conversationId: convAlphaId,
              botId: botAlphaId,
              knowledgeBaseId: kbAlphaId,
              role: 'assistant',
              content: 'Deleted check [1].',
              contentFormat: 'markdown',
              metadata: { citations: [epCit] }
            })
            await lifecycleService.delete({
              knowledgeBaseId: kbAlphaId,
              sourceId: ephemeralSrc.sourceId
            })
            try {
              convManager.resolveCitation(sessionAlpha, {
                conversationId: convAlphaId,
                messageId: msgDel.id,
                citationNumber: 1
              })
            } catch (err) {
              if (
                err instanceof ConversationManagerError &&
                err.code === 'CITATION_SOURCE_UNAVAILABLE'
              ) {
                deletedSourceSafeRejectVerified = true
              }
            }
          }
        }

        retrievalSummary = {
          totalQueries: qaSubset.length,
          answerableQueries,
          recallAt1: answerableQueries > 0 ? roundMs(recall1Hits / answerableQueries) : 0,
          recallAt3: answerableQueries > 0 ? roundMs(recall3Hits / answerableQueries) : 0,
          recallAt5: answerableQueries > 0 ? roundMs(recall5Hits / answerableQueries) : 0,
          mrr: answerableQueries > 0 ? roundMs(mrrSum / answerableQueries) : 0,
          meanPrecisionAt5: answerableQueries > 0 ? roundMs(p5Sum / answerableQueries) : 0,
          meanNdcgAt5: answerableQueries > 0 ? roundMs(ndcg5Sum / answerableQueries) : 0,
          exactIdentifierAccuracy: identTotal > 0 ? roundMs(identHits / identTotal) : 1,
          citationSourceAccuracy: citTotal > 0 ? roundMs(citSourceHits / citTotal) : 1,
          citationLocationAccuracy: citLocTotal > 0 ? roundMs(citLocHits / citLocTotal) : 1,
          wrongKbLeakCount,
          deletedSourceSafeRejectVerified,
          accessControlChecksPassed
        }
      }

      // Context Budget & Prompt Formatting Evaluation via production formatRetrievedContext
      const contextBudgetResults: ModernContextBudgetMetrics[] = []
      if (needsContextStage) {
        const scenarios = [
          {
            scenario:
              'Large TSV + Large JSON Priority 1 Budget (1500 content / 2000 total formatted tokens)',
            query: 'TSV-ROW-001 OR JSON-ITEM-001',
            contentBudgetTokens: 1500,
            formattedContextBudgetTokens: 2000
          },
          {
            scenario:
              'Constrained Multi-Format Metadata Budget (400 content / 600 total formatted tokens)',
            query: 'foo_bar.baz OR AuthenticationService OR TRACE-CORR-9842',
            contentBudgetTokens: 400,
            formattedContextBudgetTokens: 600
          }
        ]
        for (const sc of scenarios) {
          const ret = ragService.retrieve({
            botId: botAlphaId,
            query: sc.query,
            topK: 6,
            maxContextTokens: sc.contentBudgetTokens,
            allowTruncation: true
          })
          const contentTokens = ret.chunks.reduce(
            (sum, c) => sum + TokenEstimator.estimate(c.content).estimatedTokens,
            0
          )
          const promptXml = formatRetrievedContext(ret.chunks, {
            maxFormattedTokens: sc.formattedContextBudgetTokens
          })
          const promptFormattedTokens = TokenEstimator.estimate(promptXml).estimatedTokens
          const provenanceOverheadTokens = Math.max(0, promptFormattedTokens - contentTokens)
          contextBudgetResults.push({
            scenario: sc.scenario,
            query: sc.query,
            contentBudgetTokens: sc.contentBudgetTokens,
            formattedContextBudgetTokens: sc.formattedContextBudgetTokens,
            retrievedChunksCount: ret.chunks.length,
            retrievedContentTokens: contentTokens,
            promptFormattedTokens,
            provenanceOverheadTokens,
            formattedBudgetRespected: promptFormattedTokens <= sc.formattedContextBudgetTokens,
            truncatedCount: ret.chunks.filter((c) => c.isTruncated).length,
            citationsCount: ret.citations.length,
            citationMatchesRetrievedChunks: ret.chunks.every((c) =>
              ret.citations.some((cit) => cit.chunkId === c.chunkId)
            )
          })
        }
      }

      // Worker boundary execution benchmarks
      const workerBoundaryResults: WorkerBoundaryBenchmarkResult[] = []
      if (needsWorkerStage) {
        const sampleJson = corpus.get('P16-JSON-01')!.contentBytes
        workerBoundaryResults.push(await benchmarkUtilityWorkerBoundary(sampleJson))
      }

      // Per-format summary aggregation across canonical formats
      const formatMap = new Map<string, GoldenV2FixtureSpecLike>()
      interface GoldenV2FixtureSpecLike {
        fixtureIds: string[]
        knownLimitations: string[]
      }
      for (const fix of selectedFixtures) {
        const cur = formatMap.get(fix.spec.canonicalFormat) ?? {
          fixtureIds: [],
          knownLimitations: []
        }
        cur.fixtureIds.push(fix.spec.id)
        if (fix.spec.knownLimitations) {
          for (const kl of fix.spec.knownLimitations) {
            if (!cur.knownLimitations.includes(kl)) cur.knownLimitations.push(kl)
          }
        }
        formatMap.set(fix.spec.canonicalFormat, cur)
      }

      const formatSummaries: FormatBenchmarkSummary[] = []
      for (const [fmt, info] of formatMap.entries()) {
        const fmtPres = extractionPreservationResults.filter((r) => r.canonicalFormat === fmt)
        const fmtChunks = chunkQualityResults.filter((c) => c.canonicalFormat === fmt)
        const fmtRet = retrievalCaseResults.filter(
          (q) =>
            q.canonicalFormat === fmt &&
            q.category !== 'negative_unanswerable' &&
            q.category !== 'cross_kb_isolation'
        )
        const fmtTimes = perFormatTimings.get(fmt) ?? []

        const expectedToExtract = fmtPres.filter((r) => {
          const spec = corpus.get(r.fixtureId)?.spec
          return spec && !spec.expectExtractionFailure && !spec.expectValidationFailure
        })
        const extractionPassed =
          expectedToExtract.length === 0 || expectedToExtract.every((r) => r.extractionSucceeded)

        const chunkCoverageRatio =
          fmtChunks.length > 0
            ? roundMs(
                fmtChunks.reduce((s, c) => s + c.primaryCharCoverageRatio, 0) / fmtChunks.length
              )
            : 1
        const tokenBudgetComplianceRatio =
          fmtChunks.length > 0
            ? roundMs(fmtChunks.reduce((s, c) => s + c.withinBudgetRatio, 0) / fmtChunks.length)
            : 1
        const invalidSpanCount = fmtChunks.reduce((s, c) => s + c.invalidSpanCount, 0)
        const outOfBoundsSpanCount = fmtChunks.reduce((s, c) => s + c.outOfBoundsSpanCount, 0)
        const structuralQualityPassed = fmtChunks.every((c) => c.structuralChecksPassed)
        const provenanceVerified =
          expectedToExtract.length === 0 ||
          expectedToExtract.some((r) => r.provenanceKeysPresent.length > 0)

        const citCases = fmtRet.filter((r) => r.citationCheck !== undefined)
        formatSummaries.push({
          canonicalFormat: fmt,
          fixtureIds: info.fixtureIds,
          extractionPassed,
          preservationStatuses: Array.from(
            new Set(fmtPres.map((r) => r.overallPreservationStatus))
          ),
          chunkCoverageRatio,
          tokenBudgetComplianceRatio,
          invalidSpanCount,
          outOfBoundsSpanCount,
          structuralQualityPassed,
          provenanceVerified,
          retrievalRecallAt1:
            fmtRet.length > 0
              ? roundMs(fmtRet.filter((r) => r.hitAt1).length / fmtRet.length)
              : null,
          citationAccuracy:
            citCases.length > 0
              ? roundMs(
                  citCases.filter(
                    (c) =>
                      c.citationCheck?.resolved &&
                      c.citationCheck.sourceIdMatched &&
                      c.citationCheck.originalFileNameMatched &&
                      c.citationCheck.canonicalFileTypeMatched
                  ).length / citCases.length
                )
              : null,
          meanTotalPipelineMs:
            fmtTimes.length > 0
              ? roundMs(fmtTimes.reduce((s, t) => s + t, 0) / fmtTimes.length)
              : 0,
          knownLimitations: info.knownLimitations
        })
      }

      // Compute stage timing percentiles
      const stageTimingPercentiles: Record<string, PercentileSummary> = {
        validationMs: computePercentileStats(stageSamples.map((s) => s.validationMs)),
        extractionMs: computePercentileStats(stageSamples.map((s) => s.extractionMs)),
        udmConversionMs: computePercentileStats(stageSamples.map((s) => s.udmConversionMs)),
        chunkingMs: computePercentileStats(stageSamples.map((s) => s.chunkingMs)),
        preservationInventoryMs: computePercentileStats(
          stageSamples.map((s) => s.preservationInventoryMs)
        ),
        preservationValidationMs: computePercentileStats(
          stageSamples.map((s) => s.preservationValidationMs)
        ),
        persistenceAndFtsMs: computePercentileStats(stageSamples.map((s) => s.persistenceAndFtsMs)),
        retrievalMs: computePercentileStats(retrievalLatencySamples),
        citationResolutionMs: computePercentileStats(citationLatencySamples),
        totalIngestionMs: computePercentileStats(stageSamples.map((s) => s.totalPipelineMs))
      }

      // Evaluate explicit Quality Gates
      const totalInvalidSpans = chunkQualityResults.reduce((s, c) => s + c.invalidSpanCount, 0)
      const totalOutOfBounds = chunkQualityResults.reduce((s, c) => s + c.outOfBoundsSpanCount, 0)
      const totalMissingBlocks = chunkQualityResults.reduce(
        (s, c) => s + c.missingSearchableBlockCount,
        0
      )
      const allDeterministic = chunkQualityResults.every((c) => c.deterministicMatch)
      const securityEdges = extractionPreservationResults.filter((r) => {
        const sp = corpus.get(r.fixtureId)?.spec
        return sp?.expectExtractionFailure || sp?.expectValidationFailure
      })
      const securityRejectedAll = securityEdges.every((r) => r.securityRejectionTriggered)

      const legacy7 = new Set(['txt', 'md', 'pdf', 'docx', 'xlsx', 'pptx', 'csv'])
      const legacyResults = extractionPreservationResults.filter((r) =>
        legacy7.has(r.canonicalFormat)
      )
      const legacyChunks = chunkQualityResults.filter((c) => legacy7.has(c.canonicalFormat))
      const legacyChunkAndExtractPassed =
        legacyResults.length > 0 &&
        legacyResults.every((r) => r.extractionSucceeded && r.chunkCoverageStatus === 'complete') &&
        legacyChunks.every(
          (c) =>
            c.invalidSpanCount === 0 &&
            c.outOfBoundsSpanCount === 0 &&
            c.missingSearchableBlockCount === 0 &&
            c.structuralChecksPassed
        )
      const textLegacyCompletePassed = legacyResults
        .filter((r) => ['txt', 'md', 'csv'].includes(r.canonicalFormat))
        .every((r) => r.overallPreservationStatus === 'complete')
      const contextBudgetPassed =
        contextBudgetResults.length === 0 ||
        contextBudgetResults.every(
          (cb) =>
            cb.formattedBudgetRespected &&
            cb.retrievedContentTokens <= cb.contentBudgetTokens &&
            cb.citationMatchesRetrievedChunks
        )

      const qualityGates: QualityGateResult[] = [
        {
          id: 'GATE-01',
          name: 'Zero invalid source spans',
          threshold: '0',
          actual: String(totalInvalidSpans),
          passed: totalInvalidSpans === 0
        },
        {
          id: 'GATE-02',
          name: 'Zero out-of-bounds source spans',
          threshold: '0',
          actual: String(totalOutOfBounds),
          passed: totalOutOfBounds === 0
        },
        {
          id: 'GATE-03',
          name: 'Zero missing searchable blocks',
          threshold: '0',
          actual: String(totalMissingBlocks),
          passed: totalMissingBlocks === 0
        },
        {
          id: 'GATE-04',
          name: 'Deterministic chunk repeatability',
          threshold: 'true',
          actual: String(allDeterministic),
          passed: allDeterministic
        },
        {
          id: 'GATE-05',
          name: 'Zero cross-KB or unauthorized source leakage',
          threshold: 'wrongKbLeakCount=0 & accessControl=true',
          actual: retrievalSummary
            ? `wrongKb=${retrievalSummary.wrongKbLeakCount}, acl=${retrievalSummary.accessControlChecksPassed}`
            : 'not_run',
          passed: retrievalSummary
            ? retrievalSummary.wrongKbLeakCount === 0 && retrievalSummary.accessControlChecksPassed
            : mode !== 'full' && mode !== 'retrieval'
        },
        {
          id: 'GATE-06',
          name: 'Citation accuracy & deleted-source rejection',
          threshold: 'sourceAcc=1.0 & deletedReject=true',
          actual: retrievalSummary
            ? `sourceAcc=${retrievalSummary.citationSourceAccuracy}, deletedReject=${retrievalSummary.deletedSourceSafeRejectVerified}`
            : 'not_run',
          passed: retrievalSummary
            ? retrievalSummary.citationSourceAccuracy === 1 &&
              retrievalSummary.deletedSourceSafeRejectVerified
            : mode !== 'full' && mode !== 'retrieval'
        },
        {
          id: 'GATE-07',
          name: 'FTS5 retrieval Recall@5 & exact identifier accuracy',
          threshold: 'Recall@5 >= 0.90 & MRR >= 0.85 & Identifier == 1.0',
          actual: retrievalSummary
            ? `R@5=${retrievalSummary.recallAt5}, MRR=${retrievalSummary.mrr}, ID=${retrievalSummary.exactIdentifierAccuracy}`
            : 'not_run',
          passed: retrievalSummary
            ? retrievalSummary.recallAt5 >= 0.9 &&
              retrievalSummary.mrr >= 0.85 &&
              retrievalSummary.exactIdentifierAccuracy === 1
            : mode !== 'full' && mode !== 'retrieval'
        },
        {
          id: 'GATE-08',
          name: 'Security adversarial rejection (XXE XML, YAML custom tag, TOML dup key)',
          threshold: 'all rejected fail-closed',
          actual: `${securityEdges.filter((r) => r.securityRejectionTriggered).length}/${securityEdges.length}`,
          passed: securityRejectedAll
        },
        {
          id: 'GATE-09A',
          name: 'Original 7 formats: extraction & complete chunk coverage with zero span errors',
          threshold: 'all 7 extracted + chunkCoverage=complete + 0 span errors',
          actual: String(legacyChunkAndExtractPassed),
          passed: legacyChunkAndExtractPassed
        },
        {
          id: 'GATE-09B',
          name: 'Text-verifiable legacy formats (txt, md, csv): complete independent preservation',
          threshold: 'txt, md, csv overallPreservationStatus=complete',
          actual: String(textLegacyCompletePassed),
          passed: textLegacyCompletePassed
        },
        {
          id: 'GATE-10',
          name: 'Retrieved context content & formatted total budgets respected',
          threshold: 'content <= contentBudget & formatted <= formattedBudget',
          actual:
            contextBudgetResults.length > 0
              ? contextBudgetResults
                  .map((cb) => `${cb.promptFormattedTokens}/${cb.formattedContextBudgetTokens}`)
                  .join(', ')
              : 'not_run',
          passed: contextBudgetPassed
        }
      ]

      const memAfter = options?.measureMemoryDelta ? process.memoryUsage() : null
      const memoryDeltaBytes =
        memBefore && memAfter
          ? {
              rssDeltaBytes: memAfter.rss - memBefore.rss,
              heapUsedDeltaBytes: memAfter.heapUsed - memBefore.heapUsed,
              measurementNote:
                'Process-level V8 heap/RSS delta across synchronous+worker benchmark orchestration; child UtilityProcess peak heap is reclaimed on exit.'
            }
          : null

      return {
        benchmarkId: `p16-bench-${randomUUID().slice(0, 8)}`,
        title: 'Orbit Phase 16 Step 16.7 — Structure-Aware Quality & Performance Benchmark',
        manifestVersion: PHASE16_GOLDEN_MANIFEST_VERSION,
        generatedAt: new Date().toISOString(),
        gitHead: resolveGitHeadSafe(),
        mode,
        environment: {
          nodeVersion: process.version,
          platform: os.platform(),
          arch: os.arch(),
          sqliteVersion: sqliteVersionRow.v,
          vitestVersion: '5.1.0'
        },
        fixtureSummary: {
          totalFixtures: selectedFixtures.length,
          canonicalFormatsCovered: formatMap.size,
          aliasFixtures: selectedFixtures.filter((f) => f.spec.isAlias).length,
          edgeFixtures: selectedFixtures.filter((f) => f.spec.sizeTier === 'edge').length,
          largeFixtures: selectedFixtures.filter((f) => f.spec.sizeTier === 'large').length
        },
        formatSummaries,
        extractionPreservationResults,
        chunkQualityResults,
        retrievalSummary,
        retrievalCaseResults,
        contextBudgetResults,
        workerBoundaryResults,
        stageTimingPercentiles,
        memoryDeltaBytes,
        qualityGates,
        allGatesPassed: qualityGates.every((g) => g.passed)
      }
    } finally {
      dbCtx.cleanup()
      try {
        await fs.promises.rm(tmpRoot, { recursive: true, force: true })
      } catch {
        // Ignore transient Windows file lock during temp cleanup
      }
    }
  }
}
