/**
 * Types and schema contracts for the Phase 10 Benchmark and Quality Evaluation Suite.
 */

export type DocumentCategory =
  | 'text'
  | 'markdown'
  | 'pdf'
  | 'word'
  | 'spreadsheet'
  | 'presentation'
  | 'web'
  | 'structured'
  | 'email'
  | 'image'

export type BenchmarkLanguage = 'en' | 'bn' | 'bilingual' | 'code' | 'structured'

export type ApplicationSupportStatus =
  'SUPPORTED' | 'NOT_SUPPORTED' | 'UNSUPPORTED_DEFECT' | 'REQUIRES_FUTURE_ENGINE'

export type BenchmarkResultStatus =
  | 'PASS'
  | 'FAIL'
  | 'KNOWN_LIMITATION'
  | 'NOT_SUPPORTED'
  | 'NOT_RUN_ENGINE_UNAVAILABLE'
  | 'NOT_RUN_FIXTURE_UNAVAILABLE'
  | 'INCONCLUSIVE'

export interface GoldenFixtureManifestEntry {
  readonly id: string
  readonly filename: string
  readonly extension: string
  readonly category: DocumentCategory
  readonly sha256: string
  readonly byteSize: number
  readonly description: string
  readonly expectedTitle: string
  readonly expectedTextMarkers: readonly string[]
  readonly expectedHeadingHierarchy?: readonly string[]
  readonly expectedTableDimensions?: {
    readonly rows: number
    readonly cols: number
    readonly headers: readonly string[]
  }
  readonly expectedPageLocations?: Readonly<Record<string, number>>
  readonly expectedSheetLocations?: Readonly<Record<string, string>>
  readonly expectedSlideLocations?: Readonly<Record<string, number>>
  readonly language: BenchmarkLanguage
  readonly knownLimitations: readonly string[]
  readonly currentApplicationSupport: ApplicationSupportStatus
}

export type QuerySearchType =
  | 'exact_term'
  | 'phrase'
  | 'identifier'
  | 'number_date'
  | 'paraphrase'
  | 'heading_dependent'
  | 'table_cell'
  | 'slide_specific'
  | 'bengali_natural'
  | 'bilingual_mixed'
  | 'negative_unanswerable'

export interface GoldenRetrievalTestCase {
  readonly id: string
  readonly query: string
  readonly language: BenchmarkLanguage
  readonly searchType: QuerySearchType
  readonly targetKnowledgeBaseId: string
  readonly expectedAnswerSummary: string
  readonly expectedSourceFixtureId: string
  readonly expectedProvenance: {
    readonly filename: string
    readonly pageNumber?: number
    readonly slideNumber?: number
    readonly sheetName?: string
    readonly cellAddress?: string
    readonly headingContext?: string
  }
  readonly expectedRelevantFactMarkers: readonly string[]
  readonly shouldBeAnswerable: boolean
  readonly notes?: string
}

export interface CerWerResult {
  readonly cer: number
  readonly wer: number
  readonly charErrors: {
    readonly substitutions: number
    readonly deletions: number
    readonly insertions: number
    readonly referenceLength: number
  }
  readonly wordErrors: {
    readonly substitutions: number
    readonly deletions: number
    readonly insertions: number
    readonly referenceLength: number
  }
}

export interface TextCompletenessResult {
  readonly completenessRatio: number
  readonly missingMarkers: readonly string[]
  readonly foundMarkers: readonly string[]
  readonly totalMarkers: number
}

export interface ReadingOrderResult {
  readonly orderRatio: number
  readonly inversions: number
  readonly isMonotonic: boolean
  readonly observedSequence: readonly string[]
}

export interface TablePreservationResult {
  readonly cellRetentionRatio: number
  readonly missingCells: readonly string[]
  readonly headersRetained: boolean
  readonly rowOrderPreserved: boolean
}

export interface RetrievalMetricResult {
  readonly queryId: string
  readonly query: string
  readonly searchType: QuerySearchType
  readonly rank: number | null // 1-based, null if not in top-K
  readonly hitAt1: boolean
  readonly hitAt3: boolean
  readonly hitAt5: boolean
  readonly reciprocalRank: number
  readonly retrievedCount: number
  readonly status: BenchmarkResultStatus
  readonly matchedMarkers: readonly string[]
  readonly notes?: string
}

export interface RetrievalAggregateMetrics {
  readonly totalQueries: number
  readonly answerableQueries: number
  readonly recallAt1: number
  readonly recallAt3: number
  readonly recallAt5: number
  readonly mrr: number
  readonly resultsByType: Readonly<
    Record<string, { total: number; recallAt1: number; mrr: number }>
  >
}

export interface ChunkingObservation {
  readonly fixtureId: string
  readonly totalChunks: number
  readonly totalTokens: number
  readonly avgTokenCount: number
  readonly minTokenCount: number
  readonly maxTokenCount: number
  readonly headingsPreservedInContentCount: number
  readonly headingsLostInSubsequentChunksCount: number
  readonly tableHeaderSeveredCount: number
  readonly sentenceChoppedAtPageBreakCount: number
  readonly observations: readonly string[]
}

export interface ContextBudgetObservation {
  readonly testScenario: string
  readonly initialCandidateCount: number
  readonly oversizedChunkIndex: number
  readonly oversizedChunkTokens: number
  readonly subsequentRelevantChunkCount: number
  readonly selectedChunkCount: number
  readonly truncatedChunkIndex: number | null
  readonly discardedSubsequentChunkCount: number
  readonly citationMapMatchesVisibleEvidence: boolean
  readonly observations: readonly string[]
}

export interface BenchmarkReport {
  readonly title: string
  readonly generatedAt: string
  readonly environment: {
    readonly nodeVersion: string
    readonly platform: string
    readonly arch: string
    readonly sqliteVersion: string
    readonly vitestVersion: string
  }
  readonly fixtureSummary: {
    readonly totalFixtures: number
    readonly supportedFixtures: number
    readonly unsupportedFixtures: number
  }
  readonly extractionBaselines: {
    readonly txtCompleteness: number
    readonly mdCompleteness: number
    readonly pdfCompleteness: number
    readonly readingOrderAccuracy: number
  }
  readonly chunkingBaselines: readonly ChunkingObservation[]
  readonly retrievalBaselines: RetrievalAggregateMetrics
  readonly contextBudgetBaselines: readonly ContextBudgetObservation[]
  readonly crossKbIsolationVerified: boolean
  readonly knownDefectsIdentified: readonly string[]
}

// ============================================================================
// Phase 16 Step 16.7 — Modern Universal Document & Pipeline Benchmark Contracts
// ============================================================================

export type GoldenV2SizeTier = 'small' | 'medium' | 'large' | 'edge' | 'alias'

export type BenchmarkMode =
  | 'extraction'
  | 'chunking'
  | 'preservation'
  | 'retrieval'
  | 'contextBudget'
  | 'performance'
  | 'workerBoundary'
  | 'full'

export type ExpectedPreservationOutcome = 'complete' | 'partial' | 'unsupported' | 'failed'

export interface GoldenV2FixtureSpec {
  readonly id: string
  readonly filename: string
  readonly extension: string
  readonly canonicalFormat: string
  readonly isAlias?: boolean
  readonly category: string
  readonly sizeTier: GoldenV2SizeTier
  readonly complexity: 'basic' | 'moderate' | 'high' | 'adversarial'
  readonly sha256: string
  readonly byteSize: number
  readonly description: string
  readonly expectedSearchable: boolean
  readonly expectedTextMarkers: readonly string[]
  readonly expectedStructuralElements: readonly string[]
  readonly expectedProvenance: Readonly<Record<string, string | number | boolean>>
  readonly expectedDeliberateExclusions?: readonly string[]
  readonly expectedWarningSubstrings?: readonly string[]
  readonly expectedPreservationStatus: ExpectedPreservationOutcome
  readonly expectedCitationLocationIncludes?: readonly string[]
  readonly expectExtractionFailure?: boolean
  readonly expectValidationFailure?: boolean
  readonly knownLimitations?: readonly string[]
}

export interface GeneratedV2Fixture {
  readonly spec: GoldenV2FixtureSpec
  readonly contentBytes: Buffer
}

export type GoldenV2QaCategory =
  | 'format_fact'
  | 'identifier'
  | 'structural_path'
  | 'code_symbol'
  | 'sql_object'
  | 'log_trace'
  | 'email_envelope'
  | 'tabular_cell'
  | 'alias'
  | 'negative_unanswerable'
  | 'cross_kb_isolation'

export interface GoldenV2QaCase {
  readonly id: string
  readonly category: GoldenV2QaCategory
  readonly canonicalFormat: string
  readonly query: string
  readonly expectedSourceFixtureId: string
  readonly expectedOriginalFileName: string
  readonly expectedCanonicalFileType: string
  readonly expectedRelevantFactMarkers: readonly string[]
  readonly expectedLocationSubstrings?: readonly string[]
  readonly targetKb: 'alpha' | 'beta'
  readonly shouldBeAnswerable: boolean
  readonly notes?: string
}

export interface PipelineStageTimings {
  readonly validationMs: number
  readonly extractionMs: number
  readonly udmConversionMs: number
  readonly chunkingMs: number
  readonly preservationInventoryMs: number
  readonly preservationValidationMs: number
  readonly persistenceAndFtsMs: number
  readonly retrievalMs: number
  readonly citationResolutionMs: number
  readonly totalPipelineMs: number
}

export interface PercentileSummary {
  readonly count: number
  readonly minMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly maxMs: number
  readonly meanMs: number
}

export interface ModernChunkQualityMetrics {
  readonly fixtureId: string
  readonly canonicalFormat: string
  readonly totalChunks: number
  readonly totalTokens: number
  readonly maxConfiguredBudget: number
  readonly withinBudgetCount: number
  readonly withinBudgetRatio: number
  readonly oversizedChunkCount: number
  readonly documentedIndivisibleCount: number
  readonly contextPrefixTokensTotal: number
  readonly overlapChunksCount: number
  readonly overlapTokensTotal: number
  readonly primaryCharCoverageRatio: number
  readonly missingSearchableBlockCount: number
  readonly invalidSpanCount: number
  readonly outOfBoundsSpanCount: number
  readonly duplicatePrimaryBlockCount: number
  readonly structuralChecksPassed: boolean
  readonly structuralFindings: readonly string[]
  readonly deterministicMatch: boolean
}

export interface ModernExtractionPreservationMetrics {
  readonly fixtureId: string
  readonly canonicalFormat: string
  readonly validationPassed: boolean
  readonly extractionSucceeded: boolean
  readonly blockCount: number
  readonly warningCount: number
  readonly expectedMarkersTotal: number
  readonly expectedMarkersFound: number
  readonly missingMarkers: readonly string[]
  readonly extractionStatus: string
  readonly chunkCoverageStatus: string
  readonly overallPreservationStatus: string
  readonly textualFidelityStatus: string
  readonly structuralFidelityStatus: string
  readonly textualFidelity: number
  readonly structuralFidelity: number
  readonly deliberateExclusionsAccounted: boolean
  readonly securityRejectionTriggered: boolean
  readonly provenanceKeysPresent: readonly string[]
}

export interface ModernCitationCheckResult {
  readonly resolved: boolean
  readonly sourceIdMatched: boolean
  readonly originalFileNameMatched: boolean
  readonly canonicalFileTypeMatched: boolean
  readonly locationMatched: boolean
  readonly observedLocationLabel: string | null
  readonly errorCode?: string
}

export interface ModernRetrievalCaseResult {
  readonly queryId: string
  readonly category: GoldenV2QaCategory
  readonly canonicalFormat: string
  readonly query: string
  readonly rank: number | null
  readonly hitAt1: boolean
  readonly hitAt3: boolean
  readonly hitAt5: boolean
  readonly reciprocalRank: number
  readonly precisionAt5: number
  readonly ndcgAt5: number
  readonly retrievedCount: number
  readonly wrongKbHitCount: number
  readonly status: BenchmarkResultStatus
  readonly citationCheck?: ModernCitationCheckResult
  readonly matchedMarkers: readonly string[]
}

export interface ModernRetrievalSummary {
  readonly totalQueries: number
  readonly answerableQueries: number
  readonly recallAt1: number
  readonly recallAt3: number
  readonly recallAt5: number
  readonly mrr: number
  readonly meanPrecisionAt5: number
  readonly meanNdcgAt5: number
  readonly exactIdentifierAccuracy: number
  readonly citationSourceAccuracy: number
  readonly citationLocationAccuracy: number
  readonly wrongKbLeakCount: number
  readonly deletedSourceSafeRejectVerified: boolean
  readonly accessControlChecksPassed: boolean
}

export interface ModernContextBudgetMetrics {
  readonly scenario: string
  readonly query: string
  readonly contentBudgetTokens: number
  readonly formattedContextBudgetTokens: number
  readonly retrievedChunksCount: number
  readonly retrievedContentTokens: number
  readonly promptFormattedTokens: number
  readonly provenanceOverheadTokens: number
  readonly formattedBudgetRespected: boolean
  readonly truncatedCount: number
  readonly citationsCount: number
  readonly citationMatchesRetrievedChunks: boolean
}

export interface WorkerBoundaryBenchmarkResult {
  readonly format: string
  readonly coldWorkerMs: number
  readonly warmWorkerMs: number
  readonly estimatedWorkerStartupMs: number
  readonly cancellationVerified: boolean
  readonly timeoutVerified: boolean
  readonly failClosedMissingBundleVerified: boolean
}

export interface FormatBenchmarkSummary {
  readonly canonicalFormat: string
  readonly fixtureIds: readonly string[]
  readonly extractionPassed: boolean
  readonly preservationStatuses: readonly string[]
  readonly chunkCoverageRatio: number
  readonly tokenBudgetComplianceRatio: number
  readonly invalidSpanCount: number
  readonly outOfBoundsSpanCount: number
  readonly structuralQualityPassed: boolean
  readonly provenanceVerified: boolean
  readonly retrievalRecallAt1: number | null
  readonly citationAccuracy: number | null
  readonly meanTotalPipelineMs: number
  readonly knownLimitations: readonly string[]
}

export interface QualityGateResult {
  readonly id: string
  readonly name: string
  readonly threshold: string
  readonly actual: string
  readonly passed: boolean
}

export interface ModernBenchmarkReport {
  readonly benchmarkId: string
  readonly title: string
  readonly manifestVersion: string
  readonly generatedAt: string
  readonly gitHead: string | null
  readonly mode: BenchmarkMode
  readonly environment: {
    readonly nodeVersion: string
    readonly platform: string
    readonly arch: string
    readonly sqliteVersion: string
    readonly vitestVersion: string
  }
  readonly fixtureSummary: {
    readonly totalFixtures: number
    readonly canonicalFormatsCovered: number
    readonly aliasFixtures: number
    readonly edgeFixtures: number
    readonly largeFixtures: number
  }
  readonly formatSummaries: readonly FormatBenchmarkSummary[]
  readonly extractionPreservationResults: readonly ModernExtractionPreservationMetrics[]
  readonly chunkQualityResults: readonly ModernChunkQualityMetrics[]
  readonly retrievalSummary: ModernRetrievalSummary | null
  readonly retrievalCaseResults: readonly ModernRetrievalCaseResult[]
  readonly contextBudgetResults: readonly ModernContextBudgetMetrics[]
  readonly workerBoundaryResults: readonly WorkerBoundaryBenchmarkResult[]
  readonly stageTimingPercentiles: Readonly<Record<string, PercentileSummary>>
  readonly memoryDeltaBytes: {
    readonly rssDeltaBytes: number
    readonly heapUsedDeltaBytes: number
    readonly measurementNote: string
  } | null
  readonly qualityGates: readonly QualityGateResult[]
  readonly allGatesPassed: boolean
}
