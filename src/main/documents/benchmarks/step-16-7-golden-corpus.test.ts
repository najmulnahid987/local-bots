import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { SUPPORTED_DOCUMENT_FORMATS } from '../../../shared/knowledge-documents'
import { generatePhase16GoldenCorpus } from './golden/phase16-corpus'
import { PHASE16_QA_DATASET } from './golden/phase16-qa-dataset'
import { ModernBenchmarkRunner } from './modern-runner'

describe('Phase 16 Step 16.7 — Golden Corpus & End-to-End Quality Validation', () => {
  it('1. verifies golden corpus covers all 23 canonical formats, 4 aliases, large tiers, and edge cases', () => {
    const corpus = generatePhase16GoldenCorpus()
    expect(corpus.size).toBeGreaterThanOrEqual(42)

    const canonicalCovered = new Set(Array.from(corpus.values()).map((f) => f.spec.canonicalFormat))
    for (const fmt of SUPPORTED_DOCUMENT_FORMATS) {
      expect(
        canonicalCovered.has(fmt),
        `Missing golden fixture for canonical format '${fmt}'`
      ).toBe(true)
    }

    const aliases = Array.from(corpus.values()).filter((f) => f.spec.isAlias)
    expect(aliases.map((a) => a.spec.extension).sort()).toEqual(['htm', 'markdown', 'text', 'yml'])

    const largeTiers = Array.from(corpus.values()).filter((f) => f.spec.sizeTier === 'large')
    expect(largeTiers.length).toBeGreaterThanOrEqual(6)

    const edgeTiers = Array.from(corpus.values()).filter((f) => f.spec.sizeTier === 'edge')
    expect(edgeTiers.length).toBeGreaterThanOrEqual(11)

    for (const fix of corpus.values()) {
      const digest = createHash('sha256').update(fix.contentBytes).digest('hex')
      expect(digest).toBe(fix.spec.sha256)
      expect(fix.contentBytes.length).toBe(fix.spec.byteSize)
    }
  })

  it('2. verifies QA dataset covers every canonical format, identifier searches, aliases, and isolation', () => {
    const corpus = generatePhase16GoldenCorpus()
    const qaCanonicalFormats = new Set(
      PHASE16_QA_DATASET.filter((q) => q.shouldBeAnswerable).map((q) => q.canonicalFormat)
    )
    for (const fmt of SUPPORTED_DOCUMENT_FORMATS) {
      expect(
        qaCanonicalFormats.has(fmt),
        `Missing QA test case for canonical format '${fmt}'`
      ).toBe(true)
    }

    for (const q of PHASE16_QA_DATASET) {
      if (q.shouldBeAnswerable) {
        expect(
          corpus.has(q.expectedSourceFixtureId),
          `Missing source fixture ${q.expectedSourceFixtureId}`
        ).toBe(true)
      }
    }

    const queryStrings = PHASE16_QA_DATASET.map((q) => q.query)
    expect(queryStrings).toContain('foo_bar.baz')
    expect(queryStrings).toContain('telemetry-ingest')
    expect(queryStrings).toContain('SELECT_USERS')
    expect(queryStrings).toContain('10.240.10.1')
    expect(queryStrings).toContain('$.database db-primary-eu-west.internal')
  })

  it(
    '3. runs complete production end-to-end benchmark across all 23 formats and passes all 9 quality gates',
    { timeout: 60000 },
    async () => {
      const runner = new ModernBenchmarkRunner()
      const report = await runner.run({
        mode: 'full',
        useWorkerBoundary: true,
        measureMemoryDelta: true
      })

      expect(report.fixtureSummary.canonicalFormatsCovered).toBe(23)
      expect(report.fixtureSummary.aliasFixtures).toBe(4)

      // Print structured machine-readable summary for audit diagnostics
      const failedRetrievals = report.retrievalCaseResults.filter((r) => r.status !== 'PASS')
      const locationMismatches = report.retrievalCaseResults.filter(
        (r) => r.citationCheck && !r.citationCheck.locationMatched
      )
      const failedChunks = report.chunkQualityResults.filter((c) => !c.structuralChecksPassed)
      const legacyReports = report.extractionPreservationResults.filter((p) =>
        ['txt', 'md', 'pdf', 'docx', 'xlsx', 'pptx', 'csv'].includes(p.canonicalFormat)
      )
      console.info(
        'STEP_16_7_QUALITY_SUMMARY',
        JSON.stringify({
          benchmarkId: report.benchmarkId,
          gitHead: report.gitHead,
          environment: report.environment,
          formatsCovered: report.fixtureSummary.canonicalFormatsCovered,
          totalFixtures: report.fixtureSummary.totalFixtures,
          retrieval: report.retrievalSummary,
          failedRetrievals,
          locationMismatches,
          failedChunks,
          legacyReports,
          contextBudget: report.contextBudgetResults,
          workerBoundary: report.workerBoundaryResults,
          stageTimingPercentiles: report.stageTimingPercentiles,
          memoryDeltaBytes: report.memoryDeltaBytes,
          formatSummaries: report.formatSummaries,
          gates: report.qualityGates
        })
      )

      for (const gate of report.qualityGates) {
        expect(
          gate.passed,
          `Quality gate failed: ${gate.id} (${gate.name}) -> ${gate.actual}`
        ).toBe(true)
      }
      expect(report.allGatesPassed).toBe(true)

      // Verify retrieval & citation invariants explicitly
      expect(report.retrievalSummary).not.toBeNull()
      expect(report.retrievalSummary!.recallAt5).toBeGreaterThanOrEqual(0.9)
      expect(report.retrievalSummary!.mrr).toBeGreaterThanOrEqual(0.85)
      expect(report.retrievalSummary!.exactIdentifierAccuracy).toBe(1)
      expect(report.retrievalSummary!.citationSourceAccuracy).toBe(1)
      expect(report.retrievalSummary!.citationLocationAccuracy).toBeGreaterThanOrEqual(0.95)
      expect(report.retrievalSummary!.wrongKbLeakCount).toBe(0)
      expect(report.retrievalSummary!.deletedSourceSafeRejectVerified).toBe(true)
      expect(report.retrievalSummary!.accessControlChecksPassed).toBe(true)

      // Verify zero invalid/out-of-bounds spans & complete chunk coverage across all chunked fixtures
      for (const c of report.chunkQualityResults) {
        expect(c.invalidSpanCount, `${c.fixtureId} invalid spans`).toBe(0)
        expect(c.outOfBoundsSpanCount, `${c.fixtureId} out-of-bounds spans`).toBe(0)
        expect(c.missingSearchableBlockCount, `${c.fixtureId} missing blocks`).toBe(0)
        expect(c.structuralChecksPassed, `${c.fixtureId}: ${c.structuralFindings.join('; ')}`).toBe(
          true
        )
        expect(c.deterministicMatch, `${c.fixtureId} determinism`).toBe(true)
      }

      // Verify context-budget and prompt-formatting scenarios
      expect(report.contextBudgetResults.length).toBe(2)
      for (const cb of report.contextBudgetResults) {
        expect(cb.retrievedChunksCount).toBeGreaterThan(0)
        expect(cb.citationMatchesRetrievedChunks).toBe(true)
        expect(cb.retrievedContentTokens).toBeLessThanOrEqual(cb.contentBudgetTokens)
        expect(cb.promptFormattedTokens).toBeLessThanOrEqual(cb.formattedContextBudgetTokens)
        expect(cb.formattedBudgetRespected).toBe(true)
      }
    }
  )

  it(
    '4. separates extraction, chunking, preservation, and retrieval modes cleanly',
    { timeout: 30000 },
    async () => {
      const runner = new ModernBenchmarkRunner()
      const extractionOnly = await runner.run({
        mode: 'extraction',
        fixtureIds: ['P16-JSON-01', 'P16-YAML-01', 'P16-LOG-01'],
        useWorkerBoundary: false
      })
      expect(extractionOnly.mode).toBe('extraction')
      expect(extractionOnly.extractionPreservationResults.length).toBe(3)
      expect(extractionOnly.retrievalSummary).toBeNull()
      expect(extractionOnly.workerBoundaryResults.length).toBe(0)

      const chunkOnly = await runner.run({
        mode: 'chunking',
        fixtureIds: ['P16-HTML-LARGE', 'P16-TS-LARGE', 'P16-TSV-LARGE'],
        useWorkerBoundary: false
      })
      expect(chunkOnly.chunkQualityResults.length).toBe(3)
      for (const cr of chunkOnly.chunkQualityResults) {
        expect(cr.totalChunks).toBeGreaterThanOrEqual(2)
        expect(cr.withinBudgetRatio).toBe(1)
      }
    }
  )

  it(
    '5. regression: preserves jsonPath provenance when StructuredDataChunker splits large JSON array tables',
    { timeout: 15000 },
    async () => {
      const runner = new ModernBenchmarkRunner()
      const res = await runner.run({
        mode: 'chunking',
        fixtureIds: ['P16-JSON-LARGE'],
        useWorkerBoundary: false
      })
      expect(res.chunkQualityResults.length).toBe(1)
      const jsonLarge = res.chunkQualityResults[0]
      expect(jsonLarge.totalChunks).toBeGreaterThan(1)
      expect(jsonLarge.structuralChecksPassed).toBe(true)
      expect(jsonLarge.invalidSpanCount).toBe(0)
      expect(jsonLarge.outOfBoundsSpanCount).toBe(0)
      expect(jsonLarge.missingSearchableBlockCount).toBe(0)
    }
  )
})
