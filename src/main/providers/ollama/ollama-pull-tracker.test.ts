import { describe, it, expect } from 'vitest'
import { OllamaPullProgressTracker } from './ollama-pull-tracker'
import type { ModelDescriptorDto } from '../../../shared/providers'

const dummyModel: ModelDescriptorDto = {
  id: 'qwen3.5:0.8b',
  providerId: 'ollama',
  displayName: 'qwen3.5:0.8b',
  description: 'Local Ollama model',
  availability: 'stable',
  capabilities: { streaming: true, tools: false, imageInput: false, structuredOutput: false },
  docUrl: 'https://docs.ollama.com/api'
}

describe('OllamaPullProgressTracker (Phase 14 Step 14.4)', () => {
  it('1. calculates single-layer and multi-layer aggregate percentages without NaN or >100%', () => {
    const tracker = new OllamaPullProgressTracker({ operationId: 'op-1', modelId: 'qwen3.5:0.8b' })

    const s1 = tracker.applyStreamEvent({ status: 'pulling manifest' })
    expect(s1.phase).toBe('pulling_manifest')
    expect(s1.isIndeterminate).toBe(true)
    expect(s1.progressPercent).toBeUndefined()

    // Single layer 50%
    const s2 = tracker.applyStreamEvent({
      status: 'downloading sha256:layer1',
      digest: 'sha256:layer1',
      total: 1000,
      completed: 500
    })
    expect(s2.phase).toBe('downloading')
    expect(s2.isIndeterminate).toBe(false)
    expect(s2.progressPercent).toBe(50)
    expect(s2.knownLayers).toBe(1)

    // Newly discovered second layer expands denominator cleanly
    const s3 = tracker.applyStreamEvent({
      status: 'downloading sha256:layer2',
      digest: 'sha256:layer2',
      total: 1000,
      completed: 100
    })
    expect(s3.knownLayers).toBe(2)
    expect(s3.totalBytes).toBe(2000)
    expect(s3.downloadedBytes).toBe(600)
    expect(s3.progressPercent).toBe(30)
  })

  it('2. clamps completed > total, ignores 0 total cleanly, and handles missing totals or completed', () => {
    const tracker = new OllamaPullProgressTracker({ operationId: 'op-2', modelId: 'qwen3.5:0.8b' })

    // Zero total -> indeterminate, never NaN or Infinity
    const sZero = tracker.applyStreamEvent({
      status: 'downloading',
      digest: 'sha256:a',
      total: 0,
      completed: 0
    })
    expect(sZero.isIndeterminate).toBe(true)
    expect(sZero.progressPercent).toBeUndefined()
    expect(Number.isNaN(sZero.progressPercent ?? 0)).toBe(false)

    // Missing completed when total known -> 0%
    const sMissingCompleted = tracker.applyStreamEvent({
      status: 'downloading',
      digest: 'sha256:b',
      total: 500
    })
    // Still indeterminate while digest 'a' lacks positive total
    expect(sMissingCompleted.isIndeterminate).toBe(true)

    // Fix layer 'a' total, test completed exceeding total -> capped to 100% max
    const sFixed = tracker.applyStreamEvent({
      status: 'downloading',
      digest: 'sha256:a',
      total: 500,
      completed: 9999
    })
    expect(sFixed.isIndeterminate).toBe(false)
    expect(sFixed.downloadedBytes).toBe(500)
    expect(sFixed.progressPercent).toBe(50)

    const sAll = tracker.applyStreamEvent({
      status: 'downloading',
      digest: 'sha256:b',
      total: 500,
      completed: 1200
    })
    expect(sAll.progressPercent).toBe(100)
    expect(sAll.completedLayers).toBe(2)
  })

  it('3. treats success event as verifying until explicit verification completes and locks terminal states', () => {
    const tracker = new OllamaPullProgressTracker({ operationId: 'op-3', modelId: 'qwen3.5:0.8b' })
    tracker.applyStreamEvent({
      status: 'downloading',
      digest: 'sha256:x',
      total: 100,
      completed: 100
    })

    const onPullSuccess = tracker.applyStreamEvent({ status: 'success' })
    expect(onPullSuccess.phase).toBe('verifying')
    expect(tracker.isTerminal()).toBe(false)

    const verified = tracker.markVerified(dummyModel)
    expect(verified.phase).toBe('completed')
    expect(verified.progressPercent).toBe(100)
    expect(verified.verifiedModel?.id).toBe('qwen3.5:0.8b')
    expect(tracker.isTerminal()).toBe(true)

    // Late events after terminal state must NOT overwrite completed state
    const afterLate = tracker.applyStreamEvent({
      status: 'removing any unused layers'
    })
    expect(afterLate.phase).toBe('completed')
    expect(afterLate.sequence).toBe(verified.sequence)

    const afterLateFail = tracker.markFailed({
      code: 'NETWORK_ERROR',
      message: 'late error',
      retryable: true,
      kind: 'network_error'
    })
    expect(afterLateFail.phase).toBe('completed')
  })
})
