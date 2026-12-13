import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { TokenEstimator } from '../../chunking/token-estimator'
import { ChunkCoverageEvaluator } from '../../validation/chunk-coverage-evaluator'
import { UtilityProcessExecutionBoundary } from '../../extraction/execution-boundary'
import { DocumentError } from '../../document-errors'
import { XmlExtractor } from '../../extraction/structured/xml-extractor'
import { JsonExtractor } from '../../extraction/structured/json-extractor'
import type { UniversalDocument } from '../../model/types'
import type { ChunkingResult, StructuredSourceSpan } from '../../chunking/types'
import type { DocumentPreservationReport } from '../../validation/types'
import { normalizeBenchText } from './metrics'
import type {
  GoldenV2FixtureSpec,
  ModernChunkQualityMetrics,
  ModernExtractionPreservationMetrics,
  WorkerBoundaryBenchmarkResult
} from '../types'

const coverageEvaluator = new ChunkCoverageEvaluator()

/**
 * Evaluates chunking quality across TokenEstimator budgets, source spans,
 * format-specific structural invariants, and deterministic repeatability.
 */
export function evaluateModernChunkQuality(
  spec: GoldenV2FixtureSpec,
  doc: UniversalDocument,
  chunkResult: ChunkingResult,
  repeatChunkResult?: ChunkingResult,
  configuredBudgetTokens = 500
): ModernChunkQualityMetrics {
  const coverage = coverageEvaluator.evaluate(doc, chunkResult)
  const chunks = chunkResult.chunks
  const findings: string[] = []

  // Soft budget tolerance (+25% for contextual prefix / overlap safety margin or documented indivisible structures)
  const hardCeilingTokens = Math.ceil(configuredBudgetTokens * 1.25)
  let totalTokens = 0
  let withinBudgetCount = 0
  let oversizedChunkCount = 0
  let documentedIndivisibleCount = 0
  let contextPrefixTokensTotal = 0
  let overlapChunksCount = 0
  let overlapTokensTotal = 0

  for (const chunk of chunks) {
    const est = TokenEstimator.estimate(chunk.content).estimatedTokens
    totalTokens += est
    const meta = chunk.metadata as Record<string, unknown>

    if (typeof meta.contextPrefix === 'string' && meta.contextPrefix.length > 0) {
      contextPrefixTokensTotal += TokenEstimator.estimate(meta.contextPrefix).estimatedTokens
    } else if (meta.isContextual) {
      contextPrefixTokensTotal += coverage.contextualTokens
    }

    if (meta.hasOverlap) {
      overlapChunksCount++
      if (typeof meta.overlapTokens === 'number') {
        overlapTokensTotal += meta.overlapTokens
      }
    }

    const isDocumentedIndivisible = Boolean(
      meta.tableRowTruncated ||
      meta.oversizedLineSliced ||
      meta.indivisibleStructuralMinimum ||
      (meta.contentRole === 'table' && meta.columnCount && Number(meta.columnCount) >= 8)
    )

    if (est <= hardCeilingTokens) {
      withinBudgetCount++
    } else if (isDocumentedIndivisible) {
      documentedIndivisibleCount++
      withinBudgetCount++
    } else {
      oversizedChunkCount++
      findings.push(
        `Chunk ${chunk.chunkIndex} estimated ${est} tokens (exceeded hard ceiling ${hardCeilingTokens} tokens).`
      )
    }
  }

  // Check duplicate primary block intervals within a single chunk
  let duplicatePrimaryBlockCount = 0
  for (const chunk of chunks) {
    const spans =
      ((chunk.metadata as Record<string, unknown>)
        ?.sourceSpans as readonly StructuredSourceSpan[]) ?? []
    const seenPrimary = new Set<string>()
    for (const s of spans) {
      if (!s.isPrimary || s.isRepeatedOverlap) continue
      const key = `${s.blockId}:${s.startOffset}:${s.endOffset}`
      if (seenPrimary.has(key)) {
        duplicatePrimaryBlockCount++
      }
      seenPrimary.add(key)
    }
  }

  // Format-specific structural quality verification
  let structuralChecksPassed = true
  const allChunkMeta = chunks.map((c) => c.metadata as Record<string, unknown>)
  const combinedContent = chunks.map((c) => c.content).join('\n')

  switch (spec.canonicalFormat) {
    case 'md':
    case 'html': {
      if (spec.expectedStructuralElements.includes('heading') && chunks.length > 1) {
        const hasHeadingRetention = allChunkMeta.some(
          (m) =>
            (Array.isArray(m.headingPath) && m.headingPath.length > 0) ||
            typeof m.contextPrefix === 'string'
        )
        if (!hasHeadingRetention) {
          structuralChecksPassed = false
          findings.push(
            `Missing headingPath or contextPrefix in multi-chunk ${spec.canonicalFormat}.`
          )
        }
      }
      break
    }
    case 'csv':
    case 'tsv':
    case 'xlsx': {
      const tableChunks = chunks.filter((c) => {
        const m = c.metadata as Record<string, unknown>
        return m.contentRole === 'table' || Boolean(m.columnCount)
      })
      if (spec.sizeTier === 'large' && tableChunks.length > 1) {
        const repeatedHeadersOk = tableChunks.every((c, idx) => {
          if (idx === 0) return true
          const m = c.metadata as Record<string, unknown>
          return Boolean(
            m.hasRepeatedHeaders || c.content.includes('|') || c.content.includes('\t')
          )
        })
        if (!repeatedHeadersOk) {
          structuralChecksPassed = false
          findings.push(`Large ${spec.canonicalFormat} multi-chunk table lost header context.`)
        }
      }
      break
    }
    case 'json': {
      const hasJsonPath = allChunkMeta.some(
        (m) => typeof m.jsonPath === 'string' && m.jsonPath.length > 0
      )
      if (!hasJsonPath && chunks.length > 0) {
        structuralChecksPassed = false
        findings.push('JSON chunks omitted jsonPath provenance metadata.')
      }
      break
    }
    case 'jsonl': {
      const hasRecIdx = allChunkMeta.some(
        (m) => typeof m.recordIndex === 'number' || typeof m.recordStart === 'number'
      )
      if (!hasRecIdx && chunks.length > 0) {
        structuralChecksPassed = false
        findings.push('JSONL chunks omitted recordIndex/recordStart provenance metadata.')
      }
      break
    }
    case 'xml': {
      const hasXmlProv = allChunkMeta.some(
        (m) => typeof m.xpath === 'string' || typeof m.xmlTag === 'string'
      )
      if (!hasXmlProv && chunks.length > 0) {
        structuralChecksPassed = false
        findings.push('XML chunks omitted xpath/xmlTag provenance metadata.')
      }
      break
    }
    case 'yaml':
    case 'toml':
    case 'ini': {
      const hasCfgProv = allChunkMeta.some(
        (m) =>
          typeof m.configPath === 'string' ||
          typeof m.tablePath === 'string' ||
          typeof m.sectionName === 'string'
      )
      if (!hasCfgProv && chunks.length > 0) {
        structuralChecksPassed = false
        findings.push(
          `${spec.canonicalFormat.toUpperCase()} chunks omitted config/table/section provenance.`
        )
      }
      break
    }
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'py': {
      if (spec.sizeTier !== 'edge') {
        const hasSymbolProv = allChunkMeta.some(
          (m) =>
            typeof m.symbolName === 'string' ||
            typeof m.qualifiedName === 'string' ||
            typeof m.language === 'string'
        )
        if (!hasSymbolProv && chunks.length > 0) {
          structuralChecksPassed = false
          findings.push(
            `${spec.canonicalFormat.toUpperCase()} chunks omitted symbol/language provenance.`
          )
        }
      }
      break
    }
    case 'sql': {
      const hasSqlLanguage = allChunkMeta.some((m) => m.language === 'sql')
      if (!hasSqlLanguage && chunks.length > 0) {
        structuralChecksPassed = false
        findings.push('SQL chunks omitted language provenance metadata.')
      }
      break
    }
    case 'log': {
      if (spec.id === 'P16-LOG-01') {
        // Stack trace must remain attached to triggering ConnectionResetError event
        const keepsTraceTogether = chunks.some(
          (c) => c.content.includes('ConnectionResetError') && c.content.includes('at Socket.emit')
        )
        if (!keepsTraceTogether) {
          structuralChecksPassed = false
          findings.push('Log stack trace was detached from its originating ERROR event.')
        }
      }
      if (spec.id === 'P16-LOG-EDGE') {
        const hasHeadingConfusion = chunks.some(
          (c) => (c.metadata as Record<string, unknown>).contentRole === 'heading'
        )
        if (hasHeadingConfusion) {
          structuralChecksPassed = false
          findings.push('Log line starting with # was misinterpreted as a document heading.')
        }
      }
      break
    }
    case 'eml': {
      const hasEmailMeta = allChunkMeta.some(
        (m) => typeof m.mimePartId === 'string' || typeof m.emailSubject === 'string'
      )
      if (!hasEmailMeta && chunks.length > 0) {
        structuralChecksPassed = false
        findings.push('EML chunks omitted MIME/envelope provenance metadata.')
      }
      if (spec.expectedDeliberateExclusions?.length) {
        for (const excl of spec.expectedDeliberateExclusions) {
          if (combinedContent.includes(excl)) {
            structuralChecksPassed = false
            findings.push(
              `Binary attachment payload (${excl}) leaked into searchable EML chunk text.`
            )
          }
        }
      }
      break
    }
    default:
      break
  }

  let deterministicMatch = true
  if (repeatChunkResult) {
    if (repeatChunkResult.chunks.length !== chunkResult.chunks.length) {
      deterministicMatch = false
      findings.push('Repeated chunking produced different chunk counts.')
    } else {
      for (let i = 0; i < chunkResult.chunks.length; i++) {
        if (chunkResult.chunks[i].content !== repeatChunkResult.chunks[i].content) {
          deterministicMatch = false
          findings.push(`Repeated chunking differed at chunk index ${i}.`)
          break
        }
      }
    }
  }

  if (coverage.invalidSpanCount > 0 || coverage.outOfBoundsSpanCount > 0) {
    structuralChecksPassed = false
    findings.push(
      `Span integrity error: invalid=${coverage.invalidSpanCount}, outOfBounds=${coverage.outOfBoundsSpanCount}.`
    )
  }

  if (coverage.missingBlockIds.length > 0) {
    structuralChecksPassed = false
    findings.push(`Missing searchable block IDs: ${coverage.missingBlockIds.join(', ')}.`)
  }

  return {
    fixtureId: spec.id,
    canonicalFormat: spec.canonicalFormat,
    totalChunks: chunks.length,
    totalTokens,
    maxConfiguredBudget: configuredBudgetTokens,
    withinBudgetCount,
    withinBudgetRatio:
      chunks.length > 0 ? Math.round((withinBudgetCount / chunks.length) * 1000) / 1000 : 1,
    oversizedChunkCount,
    documentedIndivisibleCount,
    contextPrefixTokensTotal,
    overlapChunksCount,
    overlapTokensTotal,
    primaryCharCoverageRatio:
      Math.round(coverage.primaryCharacterCoverage.coverageRatio * 1000) / 1000,
    missingSearchableBlockCount: coverage.missingBlockIds.length,
    invalidSpanCount: coverage.invalidSpanCount,
    outOfBoundsSpanCount: coverage.outOfBoundsSpanCount,
    duplicatePrimaryBlockCount,
    structuralChecksPassed,
    structuralFindings: findings,
    deterministicMatch
  }
}

/**
 * Evaluates extraction completeness, structural preservation, deliberate exclusions,
 * and provenance coverage from a real UniversalDocument + DocumentPreservationReport.
 */
export function evaluateModernExtractionPreservation(
  spec: GoldenV2FixtureSpec,
  validationPassed: boolean,
  universalDoc: UniversalDocument,
  report: DocumentPreservationReport,
  securityRejectionTriggered = false
): ModernExtractionPreservationMetrics {
  const normCorpus = normalizeBenchText(
    [
      universalDoc.text,
      ...universalDoc.blocks.map((b) => b.text),
      JSON.stringify(universalDoc.metadata ?? {})
    ].join('\n')
  )

  const foundMarkers: string[] = []
  const missingMarkers: string[] = []
  for (const marker of spec.expectedTextMarkers) {
    if (normCorpus.includes(normalizeBenchText(marker))) {
      foundMarkers.push(marker)
    } else {
      missingMarkers.push(marker)
    }
  }

  // Deliberate exclusions (HTML script/style or EML base64 attachment bytes) MUST NOT pollute searchable blocks
  let deliberateExclusionsAccounted = true
  if (spec.expectedDeliberateExclusions && spec.expectedDeliberateExclusions.length > 0) {
    const searchableBlocksText = universalDoc.blocks
      .filter(
        (b) =>
          b.type !== 'page_boundary' &&
          b.type !== 'sheet_boundary' &&
          b.type !== 'slide_boundary' &&
          b.type !== 'image_reference'
      )
      .map((b) => b.text)
      .join('\n')
    for (const excl of spec.expectedDeliberateExclusions) {
      if (searchableBlocksText.includes(excl)) {
        deliberateExclusionsAccounted = false
      }
    }
  }

  const provenanceKeysPresent = new Set<string>()
  for (const b of universalDoc.blocks) {
    const loc = b.location as Record<string, unknown> | undefined
    if (!loc) continue
    for (const [k, v] of Object.entries(loc)) {
      if (v !== undefined && v !== null) {
        provenanceKeysPresent.add(k)
      }
    }
  }

  return {
    fixtureId: spec.id,
    canonicalFormat: spec.canonicalFormat,
    validationPassed,
    extractionSucceeded: !spec.expectExtractionFailure && universalDoc.blocks.length > 0,
    blockCount: universalDoc.blocks.length,
    warningCount: universalDoc.warnings.length,
    expectedMarkersTotal: spec.expectedTextMarkers.length,
    expectedMarkersFound: foundMarkers.length,
    missingMarkers,
    extractionStatus: report.extractionStatus,
    chunkCoverageStatus: report.chunkCoverageStatus,
    overallPreservationStatus: report.status,
    textualFidelityStatus: report.extractionReport.textualFidelity,
    structuralFidelityStatus: report.extractionReport.structuralFidelity,
    textualFidelity:
      report.extractionReport.textualFidelity === 'complete'
        ? 1.0
        : report.extractionReport.textualFidelity === 'partial'
          ? 0.5
          : 0,
    structuralFidelity:
      report.extractionReport.structuralFidelity === 'complete'
        ? 1.0
        : report.extractionReport.structuralFidelity === 'partial'
          ? 0.5
          : 0,
    deliberateExclusionsAccounted,
    securityRejectionTriggered,
    provenanceKeysPresent: Array.from(provenanceKeysPresent).sort()
  }
}

/**
 * Benchmarks cold vs warm isolated worker startup/execution overhead, cancellation,
 * timeout termination, and fail-closed missing-worker rejection.
 */
export async function benchmarkUtilityWorkerBoundary(
  sampleJsonBytes: Buffer
): Promise<WorkerBoundaryBenchmarkResult> {
  const workerPath = path.resolve(process.cwd(), 'out/main/docx-parser-worker.js')
  if (!fs.existsSync(workerPath)) {
    throw new Error(`Compiled worker bundle required for benchmark missing at ${workerPath}`)
  }

  const jsonExtractor = new JsonExtractor()
  const boundary = new UtilityProcessExecutionBoundary(workerPath)

  const defaultLimits = {
    timeoutMs: 15000,
    maxInputSizeBytes: 10 * 1024 * 1024,
    maxOutputSizeBytes: 25 * 1024 * 1024,
    maxPages: 200
  }

  // Cold worker execution
  const coldStart = performance.now()
  await boundary.execute(
    jsonExtractor,
    { bytes: sampleJsonBytes, formatHint: 'json', filenameHint: 'bench.json' },
    { limits: defaultLimits }
  )
  const coldWorkerMs = Math.round((performance.now() - coldStart) * 1000) / 1000

  // Warm worker execution (subsequent spawn after JIT/module warmup)
  const warmStart = performance.now()
  await boundary.execute(
    jsonExtractor,
    { bytes: sampleJsonBytes, formatHint: 'json', filenameHint: 'bench.json' },
    { limits: defaultLimits }
  )
  const warmWorkerMs = Math.round((performance.now() - warmStart) * 1000) / 1000

  // Direct in-process parse baseline to isolate spawn overhead
  const inProcStart = performance.now()
  await jsonExtractor.extract(
    { bytes: sampleJsonBytes, formatHint: 'json', filenameHint: 'bench.json' },
    { limits: defaultLimits }
  )
  const inProcMs = performance.now() - inProcStart
  const estimatedWorkerStartupMs = Math.max(0, Math.round((warmWorkerMs - inProcMs) * 1000) / 1000)

  // Cancellation test
  const abortController = new AbortController()
  let cancellationVerified = false
  const cancelPromise = boundary.execute(
    jsonExtractor,
    { bytes: sampleJsonBytes, formatHint: 'json', filenameHint: 'cancel.json' },
    { signal: abortController.signal, limits: defaultLimits }
  )
  abortController.abort()
  try {
    await cancelPromise
  } catch (err) {
    if (err instanceof DocumentError && err.code === 'EXTRACTION_CANCELLED') {
      cancellationVerified = true
    }
  }

  // Timeout test (1ms forces child termination)
  let timeoutVerified = false
  try {
    await boundary.execute(
      jsonExtractor,
      { bytes: sampleJsonBytes, formatHint: 'json', filenameHint: 'timeout.json' },
      {
        limits: {
          ...defaultLimits,
          timeoutMs: 1
        }
      }
    )
  } catch (err) {
    if (err instanceof DocumentError && err.code === 'EXTRACTION_TIMEOUT') {
      timeoutVerified = true
    }
  }

  // Fail-closed missing worker test
  const missingBoundary = new UtilityProcessExecutionBoundary(
    path.resolve(process.cwd(), 'out/main/nonexistent-worker-bundle-16-7.js')
  )
  let failClosedMissingBundleVerified = false
  try {
    await missingBoundary.execute(
      new XmlExtractor(),
      { bytes: Buffer.from('<root/>'), formatHint: 'xml' },
      { limits: defaultLimits }
    )
  } catch (err) {
    if (err instanceof DocumentError && err.code === 'EXTRACTION_WORKER_UNAVAILABLE') {
      failClosedMissingBundleVerified = true
    }
  }

  return {
    format: 'json/xml',
    coldWorkerMs,
    warmWorkerMs,
    estimatedWorkerStartupMs,
    cancellationVerified,
    timeoutVerified,
    failClosedMissingBundleVerified
  }
}
