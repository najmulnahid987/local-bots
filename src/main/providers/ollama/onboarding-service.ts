import type Database from 'better-sqlite3'
import {
  LOCAL_AI_ONBOARDING_STEPS,
  ONBOARDING_AI_PATHS,
  ONBOARDING_STATUSES,
  type LocalAiOnboardingStep,
  type LocalModelTestResultDto,
  type OnboardingAiPath,
  type OnboardingStatus,
  type PersistedOnboardingStateDto,
  type UpdateOnboardingStateInput
} from '../../../shared/ollama-onboarding'
import type { ProviderId } from '../../../shared/providers'
import type { ProviderManagerService } from '../provider-manager/provider-manager-service'
import { OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from './endpoint-security'
import { ProviderAdapterError } from './errors'
import type { OllamaAdapter } from './ollama-adapter'

export const ONBOARDING_SETTING_KEYS = {
  STATUS: 'ollama.onboarding.status',
  IS_FRESH_INSTALL: 'ollama.onboarding.is_fresh_install',
  SELECTED_PATH: 'ollama.onboarding.selected_path',
  SELECTED_LOCAL_MODEL_ID: 'ollama.onboarding.selected_local_model_id',
  SELECTED_CLOUD_PROVIDER_ID: 'ollama.onboarding.selected_cloud_provider_id',
  SELECTED_LOCAL_ENDPOINT: 'ollama.onboarding.selected_local_endpoint',
  LAST_STEP: 'ollama.onboarding.last_step',
  COMPLETED_AT: 'ollama.onboarding.completed_at',
  DISMISSED_AT: 'ollama.onboarding.dismissed_at'
} as const

export interface OnboardingServiceOptions {
  readonly db: Database.Database
  readonly adapter: OllamaAdapter
  readonly providerManager?: ProviderManagerService
  readonly endpointUrl?: string
  readonly appliedMigrationVersions?: readonly number[]
  readonly nowFn?: () => number
}

const VALID_CLOUD_PROVIDERS = new Set<ProviderId>([
  'openai',
  'anthropic',
  'google',
  'groq',
  'xai',
  'openrouter',
  'perplexity'
])

function isValidStatus(v?: string): v is OnboardingStatus {
  return Boolean(v && (ONBOARDING_STATUSES as readonly string[]).includes(v))
}

function isValidPath(v?: string): v is OnboardingAiPath {
  return Boolean(v && (ONBOARDING_AI_PATHS as readonly string[]).includes(v))
}

function isValidStep(v?: string): v is LocalAiOnboardingStep {
  return Boolean(v && (LOCAL_AI_ONBOARDING_STEPS as readonly string[]).includes(v))
}

function parseOptionalTimestamp(v?: string): number | undefined {
  if (!v) return undefined
  const num = Number(v)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined
}

/**
 * Persists first-time / Local AI onboarding state in SQLite `app_settings`,
 * safely distinguishes fresh installs from upgraded legacy installations
 * (including legacy installs with zero Knowledge Bases), and runs isolated
 * local inference verification via OllamaAdapter.
 */
export class OnboardingService {
  private readonly db: Database.Database
  private readonly adapter: OllamaAdapter
  private readonly providerManager?: ProviderManagerService
  private endpointUrl: string
  private readonly nowFn: () => number

  private lastVerifiedModelId: string | null = null

  constructor(options: OnboardingServiceOptions) {
    if (!options.db) {
      throw new Error('Database instance is required for OnboardingService.')
    }
    this.db = options.db
    this.adapter = options.adapter
    this.providerManager = options.providerManager
    this.endpointUrl = validateOllamaBaseUrl(options.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    this.nowFn = options.nowFn ?? Date.now

    if (options.appliedMigrationVersions !== undefined) {
      this.initialize(options.appliedMigrationVersions)
    }
  }

  /**
   * Determines fresh vs. existing-user status cleanly on startup without overriding
   * previously persisted onboarding state or ambushing existing Orbit installations.
   */
  public initialize(appliedMigrationVersions: readonly number[]): PersistedOnboardingStateDto {
    const rawMap = this.readSettingsMap()
    const existingStatus = rawMap.get(ONBOARDING_SETTING_KEYS.STATUS)

    if (isValidStatus(existingStatus)) {
      return this.buildStateFromMap(rawMap)
    }

    const isFreshDbCreatedNow = appliedMigrationVersions.includes(1)
    const hasLegacyData = this.hasExistingLegacyWorkspaceData()

    const initialStatus: OnboardingStatus =
      isFreshDbCreatedNow && !hasLegacyData ? 'not_started' : 'legacy_existing_user'
    const isFresh = initialStatus === 'not_started'

    this.writeEntries([
      [ONBOARDING_SETTING_KEYS.STATUS, initialStatus],
      [ONBOARDING_SETTING_KEYS.IS_FRESH_INSTALL, isFresh ? 'true' : 'false'],
      [ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT, this.endpointUrl]
    ])

    return this.getState()
  }

  public getEndpointUrl(): string {
    return this.endpointUrl
  }

  /**
   * Validates and updates the persisted local Ollama endpoint used across Onboarding & Settings.
   */
  public setEndpointUrl(rawEndpointUrl?: string, persist = true): string {
    const validated = validateOllamaBaseUrl(rawEndpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    this.endpointUrl = validated
    if (persist) {
      this.writeEntries([[ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT, validated]])
    }
    return validated
  }

  public getState(): PersistedOnboardingStateDto {
    const rawMap = this.readSettingsMap()
    if (!isValidStatus(rawMap.get(ONBOARDING_SETTING_KEYS.STATUS))) {
      // Recover deterministically if status key is missing or corrupted
      const hasLegacyData = this.hasExistingLegacyWorkspaceData()
      const recoveredStatus: OnboardingStatus = hasLegacyData
        ? 'legacy_existing_user'
        : 'not_started'
      this.writeEntries([
        [ONBOARDING_SETTING_KEYS.STATUS, recoveredStatus],
        [ONBOARDING_SETTING_KEYS.IS_FRESH_INSTALL, hasLegacyData ? 'false' : 'true'],
        [ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT, this.endpointUrl]
      ])
      return this.buildStateFromMap(this.readSettingsMap())
    }
    return this.buildStateFromMap(rawMap)
  }

  public updateState(input: UpdateOnboardingStateInput): PersistedOnboardingStateDto {
    const current = this.getState()
    const entries: Array<[string, string | null]> = []

    const nextStatus: OnboardingStatus =
      current.onboardingStatus === 'not_started' ||
      current.onboardingStatus === 'dismissed' ||
      current.onboardingStatus === 'legacy_existing_user'
        ? 'in_progress'
        : current.onboardingStatus

    entries.push([ONBOARDING_SETTING_KEYS.STATUS, nextStatus])
    entries.push([ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT, this.endpointUrl])

    if (input.selectedAIPath !== undefined) {
      entries.push([ONBOARDING_SETTING_KEYS.SELECTED_PATH, input.selectedAIPath])
    }
    if (input.selectedLocalModelId !== undefined) {
      entries.push([
        ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_MODEL_ID,
        input.selectedLocalModelId.trim()
      ])
    }
    if (input.selectedCloudProviderId !== undefined) {
      entries.push([
        ONBOARDING_SETTING_KEYS.SELECTED_CLOUD_PROVIDER_ID,
        input.selectedCloudProviderId
      ])
    }
    if (input.lastSetupStep !== undefined) {
      entries.push([ONBOARDING_SETTING_KEYS.LAST_STEP, input.lastSetupStep])
    }

    this.writeEntries(entries)
    return this.getState()
  }

  /**
   * Executes a bounded, harmless local test prompt strictly over local Ollama.
   * Never uses cloud AI, Knowledge Base context, or conversation persistence.
   */
  public async testLocalModel(
    modelId: string,
    signal?: AbortSignal
  ): Promise<LocalModelTestResultDto> {
    const trimmed = modelId.trim()
    const result = await this.adapter.testLocalModelInference(trimmed, {
      endpointUrl: this.endpointUrl,
      prompt: 'Reply with exactly: Orbit is ready.',
      maxTokens: 32,
      timeoutMs: 25_000,
      signal
    })

    if (result.success) {
      this.lastVerifiedModelId = trimmed
      this.writeEntries([
        [ONBOARDING_SETTING_KEYS.SELECTED_PATH, 'local'],
        [ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_MODEL_ID, trimmed],
        [ONBOARDING_SETTING_KEYS.LAST_STEP, 'ready']
      ])
    } else {
      if (this.lastVerifiedModelId === trimmed) {
        this.lastVerifiedModelId = null
      }
      this.writeEntries([
        [ONBOARDING_SETTING_KEYS.SELECTED_PATH, 'local'],
        [ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_MODEL_ID, trimmed],
        [ONBOARDING_SETTING_KEYS.LAST_STEP, 'model_verification_failed']
      ])
    }

    return result
  }

  /**
   * Completes Local AI onboarding ONLY after the selected model has passed
   * actual inference verification in `testLocalModel`.
   * Never alters existing Bot configurations or cloud connections.
   */
  public async completeLocalSetup(modelId: string): Promise<PersistedOnboardingStateDto> {
    const trimmed = modelId.trim()
    if (!trimmed) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: 'A verified local model identifier is required to complete setup.',
        retryable: false
      })
    }

    if (this.lastVerifiedModelId?.toLowerCase() !== trimmed.toLowerCase()) {
      throw new ProviderAdapterError({
        code: 'INVALID_REQUEST',
        message: `Model '${trimmed}' has not passed verification inference yet. Run the local test check first.`,
        retryable: false
      })
    }

    if (this.providerManager) {
      const existingOllama = this.providerManager
        .listConnections()
        .find(
          (c) => c.providerId === 'ollama' && (c.endpointUrl === this.endpointUrl || !c.endpointUrl)
        )

      if (!existingOllama) {
        await this.providerManager.createConnection({
          providerId: 'ollama',
          label: 'Local AI (Ollama)',
          endpointUrl: this.endpointUrl,
          modelId: trimmed
        })
      }
    }

    const completedAt = this.nowFn()
    this.writeEntries([
      [ONBOARDING_SETTING_KEYS.STATUS, 'completed'],
      [ONBOARDING_SETTING_KEYS.SELECTED_PATH, 'local'],
      [ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_MODEL_ID, trimmed],
      [ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT, this.endpointUrl],
      [ONBOARDING_SETTING_KEYS.LAST_STEP, 'completed'],
      [ONBOARDING_SETTING_KEYS.COMPLETED_AT, String(completedAt)]
    ])

    return this.getState()
  }

  public completeCloudSetup(providerId?: ProviderId): PersistedOnboardingStateDto {
    const completedAt = this.nowFn()
    const entries: Array<[string, string | null]> = [
      [ONBOARDING_SETTING_KEYS.STATUS, 'completed'],
      [ONBOARDING_SETTING_KEYS.SELECTED_PATH, 'cloud'],
      [ONBOARDING_SETTING_KEYS.LAST_STEP, 'completed'],
      [ONBOARDING_SETTING_KEYS.COMPLETED_AT, String(completedAt)]
    ]
    if (providerId && VALID_CLOUD_PROVIDERS.has(providerId)) {
      entries.push([ONBOARDING_SETTING_KEYS.SELECTED_CLOUD_PROVIDER_ID, providerId])
    }

    this.writeEntries(entries)
    return this.getState()
  }

  public dismissOnboarding(): PersistedOnboardingStateDto {
    const dismissedAt = this.nowFn()
    this.writeEntries([
      [ONBOARDING_SETTING_KEYS.STATUS, 'dismissed'],
      [ONBOARDING_SETTING_KEYS.DISMISSED_AT, String(dismissedAt)]
    ])
    return this.getState()
  }

  public reopenOnboarding(): PersistedOnboardingStateDto {
    this.writeEntries([
      [ONBOARDING_SETTING_KEYS.STATUS, 'in_progress'],
      [ONBOARDING_SETTING_KEYS.LAST_STEP, 'welcome']
    ])
    return this.getState()
  }

  private hasExistingLegacyWorkspaceData(): boolean {
    const counts = this.db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM knowledge_bases) AS kbCount,
          (SELECT COUNT(*) FROM provider_connections) AS connCount,
          (SELECT COUNT(*) FROM bots) AS botCount,
          (SELECT COUNT(*) FROM conversations) AS convCount,
          (SELECT COUNT(*) FROM app_settings WHERE key NOT LIKE 'ollama.onboarding.%') AS otherSettingsCount`
      )
      .get() as {
      kbCount: number
      connCount: number
      botCount: number
      convCount: number
      otherSettingsCount: number
    }

    return (
      counts.kbCount > 0 ||
      counts.connCount > 0 ||
      counts.botCount > 0 ||
      counts.convCount > 0 ||
      counts.otherSettingsCount > 0
    )
  }

  private readSettingsMap(): Map<string, string> {
    const rows = this.db
      .prepare("SELECT key, value FROM app_settings WHERE key LIKE 'ollama.onboarding.%'")
      .all() as Array<{ key: string; value: string }>
    const map = new Map<string, string>()
    for (const row of rows) {
      map.set(row.key, row.value)
    }
    return map
  }

  private readLatestUpdatedAt(): number {
    const row = this.db
      .prepare(
        "SELECT MAX(updated_at) AS latest FROM app_settings WHERE key LIKE 'ollama.onboarding.%'"
      )
      .get() as { latest: number | null } | undefined
    return typeof row?.latest === 'number' && row.latest > 0 ? row.latest : this.nowFn()
  }

  private buildStateFromMap(map: Map<string, string>): PersistedOnboardingStateDto {
    const rawStatus = map.get(ONBOARDING_SETTING_KEYS.STATUS)
    const status: OnboardingStatus = isValidStatus(rawStatus) ? rawStatus : 'legacy_existing_user'

    const rawFresh = map.get(ONBOARDING_SETTING_KEYS.IS_FRESH_INSTALL)
    const isFreshInstallation = rawFresh === 'true'

    const rawPath = map.get(ONBOARDING_SETTING_KEYS.SELECTED_PATH)
    const selectedAIPath = isValidPath(rawPath) ? rawPath : undefined

    const rawModel = map.get(ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_MODEL_ID)?.trim()
    const selectedLocalModelId = rawModel ? rawModel : undefined

    const rawCloud = map.get(ONBOARDING_SETTING_KEYS.SELECTED_CLOUD_PROVIDER_ID) as
      ProviderId | undefined
    const selectedCloudProviderId =
      rawCloud && VALID_CLOUD_PROVIDERS.has(rawCloud) ? rawCloud : undefined

    const rawStep = map.get(ONBOARDING_SETTING_KEYS.LAST_STEP)
    const lastSetupStep = isValidStep(rawStep) ? rawStep : undefined

    const rawEndpoint = map.get(ONBOARDING_SETTING_KEYS.SELECTED_LOCAL_ENDPOINT)
    let selectedLocalEndpoint = this.endpointUrl
    if (rawEndpoint) {
      try {
        selectedLocalEndpoint = validateOllamaBaseUrl(rawEndpoint)
      } catch {
        selectedLocalEndpoint = this.endpointUrl
      }
    }

    const setupCompletedAt = parseOptionalTimestamp(map.get(ONBOARDING_SETTING_KEYS.COMPLETED_AT))
    const setupDismissedAt = parseOptionalTimestamp(map.get(ONBOARDING_SETTING_KEYS.DISMISSED_AT))

    const shouldShowOnboardingOnLaunch =
      isFreshInstallation && (status === 'not_started' || status === 'in_progress')

    return {
      onboardingStatus: status,
      isFreshInstallation,
      shouldShowOnboardingOnLaunch,
      ...(selectedAIPath ? { selectedAIPath } : {}),
      ...(selectedLocalModelId ? { selectedLocalModelId } : {}),
      ...(selectedCloudProviderId ? { selectedCloudProviderId } : {}),
      selectedLocalEndpoint,
      ...(lastSetupStep ? { lastSetupStep } : {}),
      ...(setupCompletedAt !== undefined ? { setupCompletedAt } : {}),
      ...(setupDismissedAt !== undefined ? { setupDismissedAt } : {}),
      updatedAt: this.readLatestUpdatedAt()
    }
  }

  private writeEntries(entries: ReadonlyArray<[string, string | null]>): void {
    const now = this.nowFn()
    const upsertStmt = this.db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`
    )
    const deleteStmt = this.db.prepare('DELETE FROM app_settings WHERE key = ?')

    const runTx = this.db.transaction((pairs: ReadonlyArray<[string, string | null]>) => {
      for (const [key, value] of pairs) {
        if (value === null) {
          deleteStmt.run(key)
        } else {
          upsertStmt.run(key, value, now)
        }
      }
    })
    runTx(entries)
  }
}
