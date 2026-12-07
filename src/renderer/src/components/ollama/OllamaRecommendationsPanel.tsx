import { ReactElement, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Sparkles
} from 'lucide-react'
import type {
  ExistingModelAssessmentDto,
  GpuVendor,
  LocalModelCatalogEntryDto,
  LocalModelRecommendationsResultDto,
  RecommendationCategory,
  RecommendationSuitability,
  RecommendedModelDto
} from '../../../../shared/ollama-recommendations'

export type SelectedLocalModelChoice =
  | {
      readonly kind: 'existing'
      readonly modelId: string
      readonly displayName: string
      readonly requiresDownload: false
    }
  | {
      readonly kind: 'catalog'
      readonly modelId: string
      readonly displayName: string
      readonly requiresDownload: boolean
    }

export interface OllamaRecommendationsPanelProps {
  readonly data: LocalModelRecommendationsResultDto | null
  readonly isLoading?: boolean
  readonly errorMessage?: string | null
  readonly selectedModelId?: string | null
  readonly compact?: boolean
  readonly onRefreshHardware?: () => void
  readonly onSelectModel?: (choice: SelectedLocalModelChoice) => void
  readonly onRequestDownload?: (entry: LocalModelCatalogEntryDto) => void
  readonly activeDownloadModelId?: string | null
}

const CATEGORY_META: Record<
  RecommendationCategory,
  { readonly title: string; readonly subtitle: string }
> = {
  lightweight: {
    title: 'Lightweight',
    subtitle: 'Best for modest laptops, limited memory, or quick everyday answers.'
  },
  balanced: {
    title: 'Balanced',
    subtitle: 'General-purpose writing, research, and coding help on typical PCs.'
  },
  advanced: {
    title: 'Advanced',
    subtitle: 'Larger models for demanding analysis on high-memory or dedicated-GPU computers.'
  }
}

function formatGiB(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return null
  }
  const gib = bytes / (1024 * 1024 * 1024)
  if (gib >= 10) return `${gib.toFixed(0)} GB`
  if (gib >= 1) return `${gib.toFixed(1)} GB`
  const mib = Math.max(1, Math.round(bytes / (1024 * 1024)))
  return `${mib} MB`
}

function formatSuitabilityLabel(suitability: RecommendationSuitability): {
  readonly label: string
  readonly badgeClass: string
} {
  switch (suitability) {
    case 'recommended':
      return { label: 'Recommended', badgeClass: 'status-badge status-badge-active' }
    case 'suitable_slower':
      return { label: 'Suitable (may be slower)', badgeClass: 'status-badge status-badge-neutral' }
    case 'possible_with_limitations':
      return {
        label: 'Possible with limitations',
        badgeClass: 'status-badge status-badge-neutral'
      }
    case 'not_recommended':
      return { label: 'Not recommended', badgeClass: 'status-badge status-badge-revoked' }
    case 'insufficient_information':
      return {
        label: 'Insufficient information',
        badgeClass: 'status-badge status-badge-neutral'
      }
  }
}

function formatVendorLabel(vendor: GpuVendor): string {
  switch (vendor) {
    case 'nvidia':
      return 'NVIDIA'
    case 'amd':
      return 'AMD'
    case 'intel':
      return 'Intel'
    case 'apple':
      return 'Apple'
    case 'virtual':
      return 'Virtual'
    default:
      return 'Unknown'
  }
}

function formatCapabilityBadges(caps: {
  readonly vision?: boolean
  readonly tools?: boolean
  readonly reasoning?: boolean
}): string[] {
  const badges: string[] = ['Text']
  if (caps.vision) badges.push('Vision')
  if (caps.tools) badges.push('Tools')
  if (caps.reasoning) badges.push('Reasoning')
  return badges
}

function formatContextLabel(tokens: number): string {
  if (tokens >= 1024) {
    return `${Math.round(tokens / 1024)}K context`
  }
  return `${tokens} tokens`
}

function ExistingModelCard({
  item,
  isSelected,
  onSelect
}: {
  readonly item: ExistingModelAssessmentDto
  readonly isSelected: boolean
  readonly onSelect: () => void
}): ReactElement {
  const suitMeta = formatSuitabilityLabel(item.suitability)
  const sizeLabel = formatGiB(item.model.sizeBytes)
  const capBadges = formatCapabilityBadges({
    vision: item.model.providerCapabilities?.imageInput ?? item.model.capabilities.imageInput,
    tools: item.model.providerCapabilities?.tools ?? item.model.capabilities.tools,
    reasoning: item.model.providerCapabilities?.reasoning
  })

  return (
    <div
      className="privacy-callout-card"
      style={{
        padding: '10px 12px',
        border: isSelected ? '1.5px solid var(--accent-primary, #6366f1)' : undefined,
        marginTop: 0
      }}
      data-testid={`existing-model-card-${item.model.id}`}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          marginBottom: '6px'
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
          <strong style={{ fontSize: '13.5px' }}>{item.model.displayName || item.model.id}</strong>
          {sizeLabel && <span className="status-badge status-badge-neutral">{sizeLabel}</span>}
          {item.isCurrentlyLoaded && (
            <span className="status-badge status-badge-active">Loaded in memory</span>
          )}
          {item.verifiedUsable === false && (
            <span className="status-badge status-badge-revoked">Verification failed</span>
          )}
        </div>
        <span className={suitMeta.badgeClass}>{suitMeta.label}</span>
      </div>

      <p className="privacy-block-text" style={{ margin: '0 0 6px 0', fontSize: '12.5px' }}>
        {item.verificationNote}
      </p>
      <p className="form-helper" style={{ margin: '0 0 6px 0' }}>
        {item.reason}
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
        {capBadges.map((badge) => (
          <span key={badge} className="status-badge status-badge-neutral">
            {badge}
          </span>
        ))}
        <span className="status-badge status-badge-neutral">
          {formatContextLabel(item.recommendedContextTokens)}
        </span>
      </div>

      {item.warnings.length > 0 && (
        <ul style={{ margin: '0 0 8px 16px', fontSize: '12px', opacity: 0.9 }}>
          {item.warnings.map((w, idx) => (
            <li key={idx}>{w}</li>
          ))}
        </ul>
      )}

      <details style={{ marginBottom: '8px', fontSize: '12px' }}>
        <summary style={{ cursor: 'pointer', opacity: 0.85 }}>Technical details</summary>
        <div style={{ marginTop: '4px', opacity: 0.85 }}>
          Model ID: <code>{item.model.id}</code>
          {item.model.parameterSize ? ` · ${item.model.parameterSize}` : ''}
          {item.model.quantizationLevel ? ` · ${item.model.quantizationLevel}` : ''}
          <div>{item.contextGuidance}</div>
        </div>
      </details>

      <button
        type="button"
        className={isSelected ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
        aria-pressed={isSelected}
        onClick={onSelect}
        data-testid={`select-existing-model-${item.model.id}`}
      >
        {isSelected ? 'Selected ready model' : 'Use existing model'}
      </button>
    </div>
  )
}

function CatalogModelCard({
  item,
  isSelected,
  onSelect,
  onRequestDownload,
  isDownloadActive = false
}: {
  readonly item: RecommendedModelDto
  readonly isSelected: boolean
  readonly onSelect: () => void
  readonly onRequestDownload?: () => void
  readonly isDownloadActive?: boolean
}): ReactElement {
  const suitMeta = formatSuitabilityLabel(item.suitability)
  const downloadLabel = formatGiB(item.entry.official.estimatedDownloadBytes)
  const runtimeRamLabel = formatGiB(item.estimatedRuntimeMemoryBytes)
  const capBadges = formatCapabilityBadges(item.entry.official.capabilities)

  return (
    <div
      className="privacy-callout-card"
      style={{
        padding: '10px 12px',
        marginTop: 0,
        border:
          item.isTopPick || isSelected ? '1.5px solid var(--accent-primary, #6366f1)' : undefined
      }}
      data-testid={`recommended-model-card-${item.entry.id}`}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
          marginBottom: '6px'
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
          <strong style={{ fontSize: '13.5px' }}>{item.entry.displayName}</strong>
          {item.isTopPick && (
            <span
              className="status-badge status-badge-active"
              data-testid={`top-pick-badge-${item.entry.id}`}
            >
              <Sparkles size={11} className="inline-icon" aria-hidden="true" />
              Best match
            </span>
          )}
          {item.isAlreadyInstalled && (
            <span className="status-badge status-badge-active">Already installed</span>
          )}
        </div>
        <span className={suitMeta.badgeClass}>{suitMeta.label}</span>
      </div>

      <p className="privacy-block-text" style={{ margin: '0 0 6px 0', fontSize: '12.5px' }}>
        {item.entry.description}
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }}>
        {downloadLabel && (
          <span className="status-badge status-badge-neutral">
            {item.isAlreadyInstalled ? `On disk (~${downloadLabel})` : `Download ~${downloadLabel}`}
          </span>
        )}
        {runtimeRamLabel && (
          <span className="status-badge status-badge-neutral">Est. RAM ~{runtimeRamLabel}</span>
        )}
        <span className="status-badge status-badge-neutral">
          {formatContextLabel(item.suggestedContextTokens)}
        </span>
        {capBadges.map((badge) => (
          <span key={badge} className="status-badge status-badge-neutral">
            {badge}
          </span>
        ))}
      </div>

      <p className="form-helper" style={{ margin: '0 0 6px 0' }}>
        {item.reason}
      </p>

      {item.warnings.length > 0 && (
        <ul style={{ margin: '0 0 8px 16px', fontSize: '12px', opacity: 0.9 }}>
          {item.warnings.map((w, idx) => (
            <li key={idx}>{w}</li>
          ))}
        </ul>
      )}

      <details style={{ marginBottom: '8px', fontSize: '12px' }}>
        <summary style={{ cursor: 'pointer', opacity: 0.85 }}>Model &amp; context details</summary>
        <div style={{ marginTop: '4px', opacity: 0.85 }}>
          Tag: <code>{item.entry.id}</code> · {item.entry.official.parameterSize} ·{' '}
          {item.entry.official.quantizationLevel} · {item.entry.source.license}
          <div>{item.contextGuidance}</div>
          <div>{item.entry.official.capabilityVerificationNote}</div>
        </div>
      </details>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        <button
          type="button"
          className={isSelected ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
          aria-pressed={isSelected}
          onClick={onSelect}
          data-testid={`select-recommended-model-${item.entry.id}`}
        >
          {isSelected
            ? item.isAlreadyInstalled
              ? 'Selected installed model'
              : 'Selected for next step'
            : item.isAlreadyInstalled
              ? 'Select installed model'
              : 'Choose this model'}
        </button>

        {!item.isAlreadyInstalled && onRequestDownload && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isDownloadActive}
            onClick={onRequestDownload}
            data-testid={`btn-download-catalog-model-${item.entry.id}`}
          >
            <Download size={13} className="inline-icon" aria-hidden="true" />
            {isDownloadActive ? 'Downloading...' : 'Download'}
          </button>
        )}
      </div>
    </div>
  )
}

export function OllamaRecommendationsPanel({
  data,
  isLoading = false,
  errorMessage = null,
  selectedModelId = null,
  compact = false,
  onRefreshHardware,
  onSelectModel,
  onRequestDownload,
  activeDownloadModelId = null
}: OllamaRecommendationsPanelProps): ReactElement {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState<boolean>(false)

  if (isLoading && !data) {
    return (
      <div
        className="section-loading-state"
        role="status"
        aria-live="polite"
        data-testid="ollama-recommendations-loading"
      >
        <Loader2 size={16} className="spinner inline-icon text-accent" aria-hidden="true" />
        <span>Inspecting your computer hardware and local AI options...</span>
      </div>
    )
  }

  if (errorMessage && !data) {
    return (
      <div
        className="section-alert section-alert-error"
        role="alert"
        data-testid="ollama-recommendations-error"
      >
        <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
        <div className="alert-body">
          <span>{errorMessage}</span>
          {onRefreshHardware && (
            <button
              type="button"
              className="btn btn-secondary btn-sm retry-btn"
              onClick={onRefreshHardware}
              data-testid="btn-retry-hardware-recommendations"
            >
              Try again
            </button>
          )}
        </div>
      </div>
    )
  }

  if (!data) {
    return <div data-testid="ollama-recommendations-empty" />
  }

  const { hardware, existingModels, recommendations } = data
  const totalRamLabel = formatGiB(hardware.memory.totalBytes)
  const freeRamLabel = formatGiB(hardware.memory.availableBytes)
  const freeStorageLabel = formatGiB(hardware.storage.freeBytes)

  const selectedCatalogChoice = recommendations.find((r) => r.entry.id === selectedModelId)
  const selectedExistingChoice = existingModels.find((m) => m.model.id === selectedModelId)

  return (
    <div
      style={{
        marginTop: compact ? '10px' : '14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px'
      }}
      data-testid="ollama-recommendations-panel"
    >
      {errorMessage && (
        <div className="section-alert section-alert-error" role="alert">
          <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
          <div className="alert-body">
            <span>{errorMessage}</span>
          </div>
        </div>
      )}

      {/* A. Hardware Summary */}
      <div
        className="privacy-callout-card"
        style={{ padding: '10px 12px', marginTop: 0 }}
        data-testid="hardware-summary-section"
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            marginBottom: '8px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Cpu size={16} className="text-accent" aria-hidden="true" />
            <h4 className="privacy-callout-title" style={{ margin: 0, fontSize: '14px' }}>
              Your computer
            </h4>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {onRefreshHardware && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onRefreshHardware}
                disabled={isLoading}
                data-testid="btn-refresh-hardware"
              >
                <RefreshCw
                  size={13}
                  className={isLoading ? 'spinner inline-icon' : 'inline-icon'}
                  aria-hidden="true"
                />
                Refresh hardware
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-expanded={showTechnicalDetails}
              onClick={() => setShowTechnicalDetails((prev) => !prev)}
              data-testid="btn-toggle-hardware-details"
            >
              {showTechnicalDetails ? (
                <>
                  <ChevronUp size={13} className="inline-icon" aria-hidden="true" />
                  Hide technical details
                </>
              ) : (
                <>
                  <ChevronDown size={13} className="inline-icon" aria-hidden="true" />
                  Technical details
                </>
              )}
            </button>
          </div>
        </div>

        <p className="privacy-block-text" style={{ margin: '0 0 8px 0', fontSize: '12.5px' }}>
          {data.summaryHeadline}
        </p>

        <div className="settings-metadata-list" style={{ fontSize: '12.5px' }}>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Memory (RAM)</span>
            <span className="settings-metadata-val" data-testid="hardware-ram-value">
              {totalRamLabel
                ? `${totalRamLabel} total${freeRamLabel ? ` (${freeRamLabel} free right now)` : ''}`
                : 'Unavailable'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Processor</span>
            <span className="settings-metadata-val" data-testid="hardware-cpu-value">
              {hardware.cpu.model
                ? `${hardware.cpu.model}${hardware.cpu.logicalCores ? ` (${hardware.cpu.logicalCores} threads)` : ''}`
                : hardware.cpu.logicalCores
                  ? `${hardware.cpu.logicalCores} logical processors (${hardware.architecture})`
                  : `Unknown (${hardware.architecture})`}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Graphics</span>
            <span className="settings-metadata-val" data-testid="hardware-gpu-value">
              {hardware.gpus.length > 0
                ? hardware.gpus
                    .map((g) => {
                      const vram = formatGiB(g.dedicatedMemoryBytes)
                      const role =
                        g.deviceType === 'discrete'
                          ? 'Dedicated GPU'
                          : g.deviceType === 'integrated'
                            ? 'Integrated'
                            : g.deviceType
                      return `${g.name} (${role}${vram ? `, ${vram}` : ''})`
                    })
                    .join(' · ')
                : 'Not confirmed (CPU fallback assumed)'}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Model storage</span>
            <span className="settings-metadata-val" data-testid="hardware-storage-value">
              {freeStorageLabel
                ? `${freeStorageLabel} free — ${hardware.storage.locationSummary}`
                : hardware.storage.locationSummary}
            </span>
          </div>
          <div className="settings-metadata-row">
            <span className="settings-metadata-key">Compatibility</span>
            <span className="settings-metadata-val">
              {hardware.compatibility.accelerationSummary}
            </span>
          </div>
        </div>

        {hardware.detectionWarnings.length > 0 && (
          <ul
            style={{ margin: '8px 0 0 16px', fontSize: '12px', opacity: 0.9 }}
            data-testid="hardware-warnings-list"
          >
            {hardware.detectionWarnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        )}

        {showTechnicalDetails && (
          <div
            style={{
              marginTop: '10px',
              paddingTop: '8px',
              borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.1))',
              fontSize: '12px'
            }}
            data-testid="hardware-technical-details"
          >
            <div>
              OS: {hardware.osName} ({hardware.platform}/{hardware.architecture})
              {hardware.osVersion ? ` · ${hardware.osVersion}` : ''}
            </div>
            <div>OS support note: {hardware.compatibility.osCompatibilityNote}</div>
            <div>
              Recommendation confidence: <strong>{data.overallConfidence}</strong>
            </div>
            <div>
              Storage check: {hardware.storage.modelStoragePathStatus} (confidence:{' '}
              {hardware.storage.detectionConfidence})
            </div>
            {hardware.gpus.map((g, idx) => (
              <div key={idx} style={{ marginTop: '4px' }}>
                GPU {idx + 1}: {formatVendorLabel(g.vendor)} · {g.name} · Status:{' '}
                <code>{g.accelerationStatus}</code>
                {g.driverVersion ? ` · Driver ${g.driverVersion}` : ''}
                {g.notes ? ` — ${g.notes}` : ''}
              </div>
            ))}
            <div style={{ marginTop: '4px', opacity: 0.85 }}>{data.knowledgeBaseContextNote}</div>
          </div>
        )}
      </div>

      {/* B. Existing Installed Models (Priority) */}
      {existingModels.length > 0 && (
        <section aria-labelledby="existing-models-heading" data-testid="existing-models-section">
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
            <CheckCircle2 size={16} className="text-accent" aria-hidden="true" />
            <h4 id="existing-models-heading" style={{ margin: 0, fontSize: '14px' }}>
              Already available on your computer
            </h4>
          </div>
          <p className="form-helper" style={{ margin: '0 0 8px 0' }}>
            You don&apos;t need to download these models again.
          </p>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '8px'
            }}
          >
            {existingModels.map((item) => (
              <ExistingModelCard
                key={item.model.id}
                item={item}
                isSelected={selectedModelId === item.model.id}
                onSelect={() =>
                  onSelectModel?.({
                    kind: 'existing',
                    modelId: item.model.id,
                    displayName: item.model.displayName || item.model.id,
                    requiresDownload: false
                  })
                }
              />
            ))}
          </div>
        </section>
      )}

      {/* Selected model state notice (no download or active bot mutation in Step 14.3) */}
      {(selectedExistingChoice || selectedCatalogChoice) && (
        <div
          className="privacy-callout-card"
          style={{ padding: '8px 12px', marginTop: 0, fontSize: '12.5px' }}
          role="status"
          data-testid="selected-model-notice"
        >
          <Info size={14} className="inline-icon text-accent" aria-hidden="true" />{' '}
          {selectedExistingChoice || selectedCatalogChoice?.isAlreadyInstalled ? (
            <span>
              Selected <strong>{selectedModelId}</strong> (already installed locally — ready to use
              without another download).
            </span>
          ) : (
            <span>
              Selected <strong>{selectedCatalogChoice?.entry.displayName}</strong> (
              <code>{selectedCatalogChoice?.entry.id}</code>) for the next setup step. Model
              downloading will be handled in the next step; existing Bot settings were not changed.
            </span>
          )}
        </div>
      )}

      {/* C. Recommended Models by Category */}
      <section
        aria-labelledby="recommended-models-heading"
        data-testid="recommended-models-section"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
          <HardDrive size={16} className="text-accent" aria-hidden="true" />
          <h4 id="recommended-models-heading" style={{ margin: 0, fontSize: '14px' }}>
            Recommended AI models for your computer
          </h4>
        </div>
        <p className="form-helper" style={{ margin: '0 0 10px 0' }}>
          Suggestions are conservatively sized for your available memory and workspace tasks.
        </p>

        {recommendations.length === 0 ? (
          <p className="form-helper" data-testid="recommendations-catalog-empty">
            No catalog model entries are currently available.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {(['lightweight', 'balanced', 'advanced'] as const).map((category) => {
              const items = recommendations.filter((r) => r.entry.category === category)
              if (items.length === 0) return null
              const meta = CATEGORY_META[category]
              return (
                <div key={category} data-testid={`recommendation-category-${category}`}>
                  <div style={{ marginBottom: '6px' }}>
                    <h5 style={{ margin: 0, fontSize: '13px' }}>{meta.title}</h5>
                    <p className="form-helper" style={{ margin: '2px 0 0 0' }}>
                      {meta.subtitle}
                    </p>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                      gap: '8px'
                    }}
                  >
                    {items.map((item) => (
                      <CatalogModelCard
                        key={item.entry.id}
                        item={item}
                        isSelected={selectedModelId === item.entry.id}
                        isDownloadActive={Boolean(
                          activeDownloadModelId &&
                          activeDownloadModelId.toLowerCase() === item.entry.id.toLowerCase()
                        )}
                        onRequestDownload={
                          onRequestDownload ? () => onRequestDownload(item.entry) : undefined
                        }
                        onSelect={() =>
                          onSelectModel?.({
                            kind: 'catalog',
                            modelId: item.entry.id,
                            displayName: item.entry.displayName,
                            requiresDownload: !item.isAlreadyInstalled
                          })
                        }
                      />
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
