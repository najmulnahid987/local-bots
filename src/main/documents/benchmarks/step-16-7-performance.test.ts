import { describe, it, expect } from 'vitest'
import { ModernBenchmarkRunner } from './modern-runner'

describe('Phase 16 Step 16.7 — Worker Boundary & Stage Performance Benchmark', () => {
  it(
    'measures cold vs warm worker latency, cancellation/timeout, large-file p50/p95 stage timings, and memory delta',
    { timeout: 60000 },
    async () => {
      const runner = new ModernBenchmarkRunner()
      const report = await runner.run({
        mode: 'performance',
        fixtureIds: [
          'P16-HTML-LARGE',
          'P16-JSON-LARGE',
          'P16-JSONL-LARGE',
          'P16-TSV-LARGE',
          'P16-TS-LARGE',
          'P16-LOG-LARGE',
          'P16-EML-01'
        ],
        useWorkerBoundary: true,
        measureMemoryDelta: true
      })

      expect(report.workerBoundaryResults.length).toBe(1)
      const wb = report.workerBoundaryResults[0]
      expect(wb.coldWorkerMs).toBeGreaterThan(0)
      expect(wb.warmWorkerMs).toBeGreaterThan(0)
      expect(wb.cancellationVerified).toBe(true)
      expect(wb.timeoutVerified).toBe(true)
      expect(wb.failClosedMissingBundleVerified).toBe(true)

      expect(report.stageTimingPercentiles.totalIngestionMs.count).toBe(7)
      expect(report.stageTimingPercentiles.totalIngestionMs.p50Ms).toBeGreaterThan(0)
      expect(report.stageTimingPercentiles.totalIngestionMs.p95Ms).toBeGreaterThanOrEqual(
        report.stageTimingPercentiles.totalIngestionMs.p50Ms
      )

      expect(report.memoryDeltaBytes).not.toBeNull()

      console.info(
        'STEP_16_7_PERF_BENCH',
        JSON.stringify({
          workerBoundary: wb,
          stageTimingPercentiles: report.stageTimingPercentiles,
          memoryDeltaBytes: report.memoryDeltaBytes
        })
      )
    }
  )
})
