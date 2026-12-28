import {
  type ProviderConnectionSummary,
  type ProviderCatalogDTO,
  type TestDraftConnectionInput,
  type CreateConnectionInput,
  type RemoveConnectionResult,
  type ReconciliationSummary,
  type ProviderManagerServiceOptions,
  type ProviderId,
  type ConnectionTestResult,
  type GenerateTextOptions,
  type GenerateTextResult,
  type StreamTextChunk,
  type ProviderAdapter,
  testDraftConnectionSchema,
  createConnectionSchema,
  updateConnectionLabelSchema,
  replaceCredentialSchema
} from './types'
import type { CredentialStorageStatusDto } from '../../../shared/providers'
import { ProviderManagerError } from './errors'
import { CredentialVault } from '../../security/credential-vault/credential-vault'
import {
  type CredentialRef,
  EncryptionUnavailableError,
  LinuxWeakBackendRejectedError
} from '../../security/credential-vault/types'
import { ProviderConnectionRepository } from '../../database/repositories/provider-connection-repository'
import { type ProviderConnection } from '../../database/repositories/types'
import { ProviderRegistry, providerRegistry } from '../provider-registry'
import { OpenAIAdapter } from '../openai'
import { AnthropicAdapter } from '../anthropic'
import { GoogleAdapter } from '../google'
import { GroqAdapter } from '../groq'
import { OpenRouterAdapter } from '../openrouter'
import { PerplexityAdapter } from '../perplexity'
import { XaiAdapter } from '../xai'
import { OllamaAdapter, OLLAMA_DEFAULT_BASE_URL, validateOllamaBaseUrl } from '../ollama'
import {
  CURRENT_APPLICATION_CAPABILITIES,
  computeEffectiveCapabilities,
  ProviderAdapterError,
  type ModelDescriptor
} from '../types'

const DEFAULT_DISCOVERY_CACHE_TTL_MS = 15 * 60 * 1000

/**
 * Main-process centralized service for managing provider connections, credentials,
 * and model request dispatching.
 *
 * Invariants:
 * 1. Runs exclusively in the Electron Main process.
 * 2. Uses fixed, official provider adapters (OpenAI, Anthropic, Google, Groq, OpenRouter).
 * 3. Never returns plaintext API keys, ciphertexts, or credential_ref pointers to callers.
 * 4. Resolves credentials just-in-time and retains them only for the active call frame.
 * 5. Coordinates cross-resource consistency between CredentialVault and SQLite.
 * 6. Executes safe startup reconciliation of orphaned or missing credentials.
 */
export class ProviderManagerService {
  private readonly vault: CredentialVault
  private readonly connectionRepo: ProviderConnectionRepository
  private readonly registry: ProviderRegistry
  private readonly adapters: Record<ProviderId, ProviderAdapter>

  private isReconciling = false
  private readonly activeMutationLocks = new Set<string>()
  private readonly connectionModelCache = new Map<string, readonly string[]>()
  private readonly inFlightModelDiscovery = new Map<string, Promise<readonly ModelDescriptor[]>>()

  constructor(options: ProviderManagerServiceOptions) {
    this.vault = options.credentialVault
    this.connectionRepo = options.connectionRepo
    this.registry = options.registry ?? providerRegistry

    this.adapters = {
      openai: options.adapters?.openai ?? new OpenAIAdapter(),
      anthropic: options.adapters?.anthropic ?? new AnthropicAdapter(),
      google: options.adapters?.google ?? new GoogleAdapter(),
      groq: options.adapters?.groq ?? new GroqAdapter(),
      xai: options.adapters?.xai ?? new XaiAdapter(),
      openrouter: options.adapters?.openrouter ?? new OpenRouterAdapter(),
      perplexity: options.adapters?.perplexity ?? new PerplexityAdapter(),
      ollama: options.adapters?.ollama ?? new OllamaAdapter()
    }
  }

  /**
   * Performs startup credential reconciliation between SQLite and the encrypted file vault.
   * Cleans orphaned credential files, marks connections with missing files as error,
   * and purges stale temporary files older than 24 hours.
   */
  public async initialize(): Promise<ReconciliationSummary> {
    if (this.isReconciling) {
      throw new ProviderManagerError(
        'Startup credential reconciliation is already in progress.',
        'OPERATION_LOCKED'
      )
    }

    this.isReconciling = true
    try {
      // 1. Enumerate stored credential references on disk
      const storedRefs = await this.vault.listStoredCredentialRefs()
      const storedRefSet = new Set(storedRefs)

      // 2. Enumerate connections currently registered in SQLite
      const dbConnections = this.connectionRepo.list()
      const dbRefSet = new Set(
        dbConnections
          .map((c) => c.credentialRef)
          .filter((ref): ref is CredentialRef => typeof ref === 'string' && ref.length > 0)
      )

      // 3. Remove confirmed orphan credential files (not referenced in DB)
      let orphanCredentialsRemoved = 0
      for (const fileRef of storedRefs) {
        if (!dbRefSet.has(fileRef)) {
          try {
            await this.vault.delete(fileRef)
            orphanCredentialsRemoved++
          } catch {
            // Ignore individual orphan removal errors during reconciliation
          }
        }
      }

      // 4. Identify credential-based connections whose credential file is missing; mark status 'error'
      let missingCredentialConnectionsMarkedError = 0
      for (const conn of dbConnections) {
        if (conn.authMode === 'none' || conn.providerId === 'ollama') {
          continue
        }
        if (!conn.credentialRef || !storedRefSet.has(conn.credentialRef)) {
          if (conn.status !== 'error') {
            try {
              this.connectionRepo.updateStatus(conn.id, 'error')
              missingCredentialConnectionsMarkedError++
            } catch {
              // Ignore individual status update errors during reconciliation
            }
          }
        }
      }

      // 5. Clean stale temporary files older than 24 hours
      const staleTempFilesCleaned = await this.vault.cleanStaleTempFiles(24 * 60 * 60 * 1000)

      return {
        orphanCredentialsRemoved,
        missingCredentialConnectionsMarkedError,
        staleTempFilesCleaned
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      throw new ProviderManagerError(
        `Startup credential reconciliation failed: ${message}`,
        'RECONCILIATION_FAILURE'
      )
    } finally {
      this.isReconciling = false
    }
  }

  /**
   * Returns authoritative metadata catalog of all registered providers and models.
   */
  public getProviderCatalog(): ProviderCatalogDTO {
    return {
      providers: this.registry.getProviders(),
      models: this.registry.getModels()
    }
  }

  /**
   * Returns current OS-backed BYOK credential storage availability and remediation guidance.
   */
  public async getCredentialStorageStatus(): Promise<CredentialStorageStatusDto> {
    return this.vault.getStorageStatus()
  }

  /**
   * Lists safe public summaries of all configured provider connections.
   * Guarantees zero leakage of secrets or credential_ref pointers.
   */
  public listConnections(): readonly ProviderConnectionSummary[] {
    const records = this.connectionRepo.list()
    return records.map((r) => this.mapToSummary(r))
  }

  /**
   * Retrieves a safe public summary of a single provider connection by its ID.
   */
  public getConnection(connectionId: string): ProviderConnectionSummary | null {
    const record = this.connectionRepo.getById(connectionId)
    if (!record) {
      return null
    }
    return this.mapToSummary(record)
  }

  /**
   * Tests an unsaved draft API key against a provider and model without storing anything.
   */
  public async testDraftConnection(input: TestDraftConnectionInput): Promise<ConnectionTestResult> {
    const parseResult = testDraftConnectionSchema.safeParse(input)
    if (!parseResult.success) {
      const messages = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new ProviderManagerError(messages, 'VALIDATION_ERROR')
    }

    const parsed = parseResult.data
    const adapter = this.getAdapter(parsed.providerId)

    if (parsed.providerId === 'ollama') {
      const safeEndpoint = validateOllamaBaseUrl(parsed.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
      return typeof adapter.testEndpointConnection === 'function'
        ? adapter.testEndpointConnection(safeEndpoint, parsed.modelId, input.signal)
        : adapter.testConnection('', parsed.modelId, input.signal)
    }

    const { providerId, apiKey, modelId } = parsed
    const targetModelId = modelId ?? this.registry.getDefaultModel(providerId)?.id
    if (!targetModelId) {
      throw new ProviderManagerError(
        `No default model found for provider '${providerId}'.`,
        'MODEL_NOT_FOUND'
      )
    }

    const modelDescriptor = this.registry.getModel(providerId, targetModelId)
    if (!modelDescriptor || modelDescriptor.providerId !== providerId) {
      throw new ProviderManagerError(
        `Model '${targetModelId}' is not authorized for provider '${providerId}'.`,
        'CROSS_PROVIDER_MODEL_MISMATCH'
      )
    }

    return adapter.testConnection(apiKey, targetModelId, input.signal)
  }

  /**
   * Creates and stores a new provider connection.
   * Tests the key first, encrypts to vault, then inserts connection record in SQLite.
   * If SQLite insertion fails, attempts compensatory deletion of the stored credential file.
   */
  public async createConnection(input: CreateConnectionInput): Promise<ProviderConnectionSummary> {
    if (this.isReconciling) {
      throw new ProviderManagerError(
        'Cannot create connections while startup reconciliation is in progress.',
        'OPERATION_LOCKED'
      )
    }

    const parseResult = createConnectionSchema.safeParse(input)
    if (!parseResult.success) {
      const messages = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new ProviderManagerError(messages, 'VALIDATION_ERROR')
    }

    const parsed = parseResult.data

    if (parsed.providerId === 'ollama') {
      const safeEndpoint = validateOllamaBaseUrl(parsed.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
      const adapter = this.getAdapter('ollama')
      const testResult =
        typeof adapter.testEndpointConnection === 'function'
          ? await adapter.testEndpointConnection(safeEndpoint, parsed.modelId)
          : await adapter.testConnection('', parsed.modelId)

      if (!testResult.success) {
        throw new ProviderManagerError(
          testResult.error?.message ?? 'Local Ollama server connection test failed.',
          'VALIDATION_ERROR',
          testResult.error
        )
      }

      try {
        const record = this.connectionRepo.create({
          providerId: 'ollama',
          label: parsed.label,
          authMode: 'none',
          credentialRef: null,
          endpointUrl: safeEndpoint,
          status: 'active'
        })
        this.recordDiscoveredModels(
          record.id,
          'ollama',
          testResult.availableModels,
          testResult.discoveredModels
        )
        return this.mapToSummary(record)
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        throw new ProviderManagerError(
          `Failed to save Ollama connection record in database: ${message}`,
          'VALIDATION_ERROR'
        )
      }
    }

    const { providerId, label, apiKey, modelId } = parsed
    const targetModelId = modelId ?? this.registry.getDefaultModel(providerId)?.id
    if (!targetModelId) {
      throw new ProviderManagerError(
        `No default model found for provider '${providerId}'.`,
        'MODEL_NOT_FOUND'
      )
    }

    const modelDescriptor = this.registry.getModel(providerId, targetModelId)
    if (!modelDescriptor || modelDescriptor.providerId !== providerId) {
      throw new ProviderManagerError(
        `Model '${targetModelId}' is not authorized for provider '${providerId}'.`,
        'CROSS_PROVIDER_MODEL_MISMATCH'
      )
    }

    // 1. Test key validity before saving anything
    const adapter = this.getAdapter(providerId)
    const testResult = await adapter.testConnection(apiKey, targetModelId)
    if (!testResult.success) {
      throw new ProviderManagerError(
        testResult.error?.message ?? 'Provider connection authentication test failed.',
        'VALIDATION_ERROR',
        testResult.error
      )
    }

    // 2. Persist encrypted credential in vault
    let credentialRef: CredentialRef
    try {
      credentialRef = await this.vault.store(apiKey)
    } catch (err: unknown) {
      throw this.toVaultStorageError(err, 'store')
    }

    // 3. Persist connection metadata in SQLite
    try {
      const record = this.connectionRepo.create({
        providerId,
        label,
        credentialRef,
        status: 'active'
      })
      this.recordDiscoveredModels(
        record.id,
        providerId,
        testResult.availableModels,
        testResult.discoveredModels
      )
      return this.mapToSummary(record)
    } catch (err: unknown) {
      // Compensatory cleanup: remove newly created credential file if DB insert fails
      await this.vault.delete(credentialRef).catch(() => {})
      const message = err instanceof Error ? err.message : String(err)
      throw new ProviderManagerError(
        `Failed to save connection record in database: ${message}`,
        'VALIDATION_ERROR'
      )
    }
  }

  /**
   * Tests an existing, saved provider connection.
   * Decrypts credential just-in-time, calls adapter test, and updates connection status.
   */
  public async testConnection(
    connectionId: string,
    modelId?: string
  ): Promise<ConnectionTestResult> {
    const connection = this.connectionRepo.getById(connectionId)
    if (!connection) {
      throw new ProviderManagerError(
        `Provider connection '${connectionId}' not found.`,
        'CONNECTION_NOT_FOUND'
      )
    }

    const providerId = connection.providerId as ProviderId
    const adapter = this.getAdapter(providerId)

    let testResult: ConnectionTestResult
    if (connection.authMode === 'none' || providerId === 'ollama') {
      const safeEndpoint = validateOllamaBaseUrl(connection.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
      testResult =
        typeof adapter.testEndpointConnection === 'function'
          ? await adapter.testEndpointConnection(safeEndpoint, modelId)
          : await adapter.testConnection('', modelId)
    } else {
      const targetModelId = modelId ?? this.registry.getDefaultModel(providerId)?.id
      if (!targetModelId) {
        throw new ProviderManagerError(
          `No default model found for provider '${providerId}'.`,
          'MODEL_NOT_FOUND'
        )
      }

      const modelDescriptor = this.registry.getModel(providerId, targetModelId, connectionId)
      if (!modelDescriptor || modelDescriptor.providerId !== providerId) {
        throw new ProviderManagerError(
          `Model '${targetModelId}' is not authorized for provider '${providerId}'.`,
          'CROSS_PROVIDER_MODEL_MISMATCH'
        )
      }

      if (!connection.credentialRef) {
        this.connectionRepo.updateStatus(connectionId, 'error')
        throw new ProviderManagerError(
          'Failed to retrieve credential: credential reference is missing.',
          'CONNECTION_STATUS_ERROR'
        )
      }

      // Retrieve and decrypt credential just-in-time
      let apiKey: string
      try {
        apiKey = await this.vault.retrieve(connection.credentialRef)
      } catch (err: unknown) {
        this.connectionRepo.updateStatus(connectionId, 'error')
        throw this.toVaultRetrievalError(err, 'test')
      }

      testResult = await adapter.testConnection(apiKey, targetModelId)
    }

    // Update status in SQLite:
    // Success -> 'active'
    // Permanent auth/scope/model failure -> 'error'
    // Transient network/rate limit failure -> retain current status
    if (testResult.success) {
      this.connectionRepo.updateStatus(connectionId, 'active')
      if (providerId === 'ollama') {
        this.syncDiscoveredModelsStrict(
          connectionId,
          'ollama',
          testResult.availableModels,
          testResult.discoveredModels
        )
      } else {
        this.recordDiscoveredModels(
          connectionId,
          providerId,
          testResult.availableModels,
          testResult.discoveredModels
        )
      }
    } else {
      const code = testResult.error?.code
      if (
        code === 'AUTHENTICATION_FAILED' ||
        code === 'PERMISSION_DENIED' ||
        code === 'MODEL_NOT_FOUND'
      ) {
        this.connectionRepo.updateStatus(connectionId, 'error')
      }
    }

    return testResult
  }

  /**
   * Updates the user-defined label of an existing provider connection.
   */
  public updateConnectionLabel(connectionId: string, label: string): ProviderConnectionSummary {
    const parseResult = updateConnectionLabelSchema.safeParse({ label })
    if (!parseResult.success) {
      const messages = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new ProviderManagerError(messages, 'VALIDATION_ERROR')
    }

    const connection = this.connectionRepo.getById(connectionId)
    if (!connection) {
      throw new ProviderManagerError(
        `Provider connection '${connectionId}' not found.`,
        'CONNECTION_NOT_FOUND'
      )
    }

    const updated = this.connectionRepo.updateLabel(connectionId, parseResult.data.label)
    return this.mapToSummary(updated)
  }

  /**
   * Replaces the credential for an existing connection.
   * Tests the new key before modifying anything. If valid, replaces the vault file
   * and updates connection status to active.
   */
  public async replaceCredential(
    connectionId: string,
    newApiKey: string,
    modelId?: string
  ): Promise<ProviderConnectionSummary> {
    if (this.isReconciling) {
      throw new ProviderManagerError(
        'Cannot replace credentials while startup reconciliation is in progress.',
        'OPERATION_LOCKED'
      )
    }

    const parseResult = replaceCredentialSchema.safeParse({ newApiKey, modelId })
    if (!parseResult.success) {
      const messages = parseResult.error.issues.map((i) => i.message).join(' ')
      throw new ProviderManagerError(messages, 'VALIDATION_ERROR')
    }

    return this.withConnectionLock(connectionId, async () => {
      const connection = this.connectionRepo.getById(connectionId)
      if (!connection) {
        throw new ProviderManagerError(
          `Provider connection '${connectionId}' not found.`,
          'CONNECTION_NOT_FOUND'
        )
      }

      const providerId = connection.providerId as ProviderId
      if (connection.authMode === 'none' || providerId === 'ollama' || !connection.credentialRef) {
        throw new ProviderManagerError(
          `Connection '${connectionId}' (${providerId}) does not use API credentials.`,
          'VALIDATION_ERROR'
        )
      }
      const targetModelId = modelId ?? this.registry.getDefaultModel(providerId)?.id
      if (!targetModelId) {
        throw new ProviderManagerError(
          `No default model found for provider '${providerId}'.`,
          'MODEL_NOT_FOUND'
        )
      }

      const modelDescriptor = this.registry.getModel(providerId, targetModelId, connectionId)
      if (!modelDescriptor || modelDescriptor.providerId !== providerId) {
        throw new ProviderManagerError(
          `Model '${targetModelId}' is not authorized for provider '${providerId}'.`,
          'CROSS_PROVIDER_MODEL_MISMATCH'
        )
      }

      // 1. Verify replacement key before touching the vault
      const adapter = this.getAdapter(providerId)
      const testResult = await adapter.testConnection(newApiKey, targetModelId)
      if (!testResult.success) {
        throw new ProviderManagerError(
          testResult.error?.message ?? 'Replacement credential authentication test failed.',
          'VALIDATION_ERROR',
          testResult.error
        )
      }

      // 2. Atomically replace credential in vault
      try {
        await this.vault.replace(connection.credentialRef, newApiKey)
      } catch (err: unknown) {
        throw this.toVaultStorageError(err, 'replace')
      }

      // 3. Update status to active
      const updated = this.connectionRepo.updateStatus(connectionId, 'active')
      this.connectionModelCache.delete(connectionId)
      this.registry.clearDiscoveredModels(connectionId)
      this.recordDiscoveredModels(
        connectionId,
        providerId,
        testResult.availableModels,
        testResult.discoveredModels
      )
      return this.mapToSummary(updated)
    })
  }

  /**
   * Removes a provider connection.
   * Deletes from SQLite first (enforcing Bot foreign key restrictions).
   * Only deletes vault credential file after SQLite deletion succeeds.
   */
  public async removeConnection(connectionId: string): Promise<RemoveConnectionResult> {
    if (this.isReconciling) {
      throw new ProviderManagerError(
        'Cannot remove connections while startup reconciliation is in progress.',
        'OPERATION_LOCKED'
      )
    }

    return this.withConnectionLock(connectionId, async () => {
      const connection = this.connectionRepo.getById(connectionId)
      if (!connection) {
        throw new ProviderManagerError(
          `Provider connection '${connectionId}' not found.`,
          'CONNECTION_NOT_FOUND'
        )
      }

      // 1. Delete from SQLite first (enforcing Bot ON DELETE RESTRICT)
      try {
        this.connectionRepo.delete(connectionId)
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        if (message.includes('referenced by one or more active Bots')) {
          throw new ProviderManagerError(message, 'VALIDATION_ERROR')
        }
        throw new ProviderManagerError(
          `Failed to delete connection record: ${message}`,
          'VALIDATION_ERROR'
        )
      }

      // 2. Delete credential file from vault (only for credential-backed connections)
      let credentialCleaned = false
      if (connection.credentialRef) {
        try {
          await this.vault.delete(connection.credentialRef)
          credentialCleaned = true
        } catch {
          // Filesystem cleanup failure: orphan will be cleaned during startup reconciliation
        }
      }

      this.connectionModelCache.delete(connectionId)
      this.registry.clearDiscoveredModels(connectionId)
      return {
        success: true,
        connectionId,
        credentialCleaned
      }
    })
  }

  /**
   * Dispatches text generation through the appropriate provider adapter.
   * Resolves credential just-in-time and ensures secrets are not cached.
   */
  public async generateText(
    connectionId: string,
    modelId: string,
    options: Omit<GenerateTextOptions, 'modelId'>
  ): Promise<GenerateTextResult> {
    const connection = this.connectionRepo.getById(connectionId)
    if (!connection) {
      throw new ProviderManagerError(
        `Provider connection '${connectionId}' not found.`,
        'CONNECTION_NOT_FOUND'
      )
    }

    if (connection.status === 'revoked') {
      throw new ProviderManagerError(
        'Provider connection has been revoked and cannot execute requests.',
        'CONNECTION_REVOKED'
      )
    }

    const providerId = connection.providerId as ProviderId
    const model = this.registry.getModel(providerId, modelId, connectionId)
    if (!model || model.providerId !== providerId) {
      throw new ProviderManagerError(
        `Model '${modelId}' is not authorized for provider '${providerId}'.`,
        'CROSS_PROVIDER_MODEL_MISMATCH'
      )
    }

    this.assertCapabilities(options, model)

    let apiKey = ''
    let endpointUrl: string | undefined
    if (connection.authMode === 'none' || providerId === 'ollama') {
      endpointUrl = validateOllamaBaseUrl(connection.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
    } else {
      if (!connection.credentialRef) {
        this.connectionRepo.updateStatus(connectionId, 'error')
        throw new ProviderManagerError(
          'Failed to retrieve credential for generation: credential reference is missing.',
          'CONNECTION_STATUS_ERROR'
        )
      }
      // Decrypt credential just-in-time
      try {
        apiKey = await this.vault.retrieve(connection.credentialRef)
      } catch (err: unknown) {
        this.connectionRepo.updateStatus(connectionId, 'error')
        throw this.toVaultRetrievalError(err, 'generate')
      }
    }

    const adapter = this.getAdapter(providerId)
    return adapter.generateText(apiKey, {
      ...options,
      modelId,
      connectionId,
      ...(endpointUrl ? { endpointUrl } : {})
    })
  }

  /**
   * Dispatches streaming text generation through the appropriate provider adapter.
   * Decrypts credential just-in-time and yields normalized StreamTextChunk events.
   */
  public async *streamText(
    connectionId: string,
    modelId: string,
    options: Omit<GenerateTextOptions, 'modelId'>
  ): AsyncIterable<StreamTextChunk> {
    const connection = this.connectionRepo.getById(connectionId)
    if (!connection) {
      yield {
        type: 'error',
        error: {
          code: 'MODEL_NOT_FOUND',
          message: `Provider connection '${connectionId}' not found.`,
          retryable: false
        }
      }
      return
    }

    if (connection.status === 'revoked') {
      yield {
        type: 'error',
        error: {
          code: 'PERMISSION_DENIED',
          message: 'Provider connection has been revoked and cannot execute requests.',
          retryable: false
        }
      }
      return
    }

    const providerId = connection.providerId as ProviderId
    const model = this.registry.getModel(providerId, modelId, connectionId)
    if (!model || model.providerId !== providerId) {
      yield {
        type: 'error',
        error: {
          code: 'MODEL_NOT_FOUND',
          message: `Model '${modelId}' is not authorized for provider '${providerId}'.`,
          retryable: false
        }
      }
      return
    }

    try {
      this.assertCapabilities(options, model)
    } catch (err) {
      yield {
        type: 'error',
        error: {
          code: 'UNSUPPORTED_CAPABILITY',
          message: err instanceof Error ? err.message : 'Unsupported capability requested.',
          retryable: false
        }
      }
      return
    }

    let apiKey = ''
    let endpointUrl: string | undefined
    if (connection.authMode === 'none' || providerId === 'ollama') {
      try {
        endpointUrl = validateOllamaBaseUrl(connection.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL)
      } catch (err) {
        yield {
          type: 'error',
          error: {
            code: 'INVALID_REQUEST',
            message: err instanceof Error ? err.message : 'Invalid Ollama endpoint URL.',
            retryable: false
          }
        }
        return
      }
    } else {
      if (!connection.credentialRef) {
        this.connectionRepo.updateStatus(connectionId, 'error')
        yield {
          type: 'error',
          error: {
            code: 'AUTHENTICATION_FAILED',
            message: 'Failed to retrieve credential: credential reference is missing.',
            retryable: false
          }
        }
        return
      }
      try {
        apiKey = await this.vault.retrieve(connection.credentialRef)
      } catch (err: unknown) {
        this.connectionRepo.updateStatus(connectionId, 'error')
        yield {
          type: 'error',
          error: {
            code: 'AUTHENTICATION_FAILED',
            message: this.toVaultRetrievalError(err, 'stream').message,
            retryable: false
          }
        }
        return
      }
    }

    const adapter = this.getAdapter(providerId)
    yield* adapter.streamText(apiKey, {
      ...options,
      modelId,
      connectionId,
      ...(endpointUrl ? { endpointUrl } : {})
    })
  }

  /**
   * Enforces that requested features do not exceed supported capabilities for Phase 3 Step 3.7A.
   */
  private assertCapabilities(
    options: Omit<GenerateTextOptions, 'modelId'>,
    model?: ModelDescriptor | null
  ): void {
    if (options.tools && options.tools.length > 0) {
      throw new ProviderAdapterError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: 'Tool calling is not supported in this adapter step.',
        retryable: false
      })
    }

    if (options.jsonSchema) {
      throw new ProviderAdapterError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: 'Structured output schema is not supported in this adapter step.',
        retryable: false
      })
    }

    for (const msg of options.messages) {
      if (Array.isArray(msg.content)) {
        const hasImage = msg.content.some((p) => p.type === 'image')
        if (hasImage) {
          throw new ProviderAdapterError({
            code: 'UNSUPPORTED_CAPABILITY',
            message: 'Multimodal image input is not supported in this adapter step.',
            retryable: false
          })
        }
      }
    }

    if (model) {
      const validation = this.registry.validateCapabilities(model, {
        streaming: false,
        tools: Boolean(options.tools && options.tools.length > 0),
        imageInput: options.messages.some(
          (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image')
        ),
        structuredOutput: Boolean(options.jsonSchema)
      })
      if (!validation.valid) {
        throw new ProviderAdapterError({
          code: 'UNSUPPORTED_CAPABILITY',
          message: validation.reason,
          retryable: false
        })
      }
    }
  }

  /**
   * Resolves the registered adapter for a given supported provider ID.
   * Exposed for shared execution paths (e.g., Agent step executor).
   */
  public resolveAdapter(providerId: ProviderId): ProviderAdapter {
    return this.getAdapter(providerId)
  }

  private getAdapter(providerId: ProviderId): ProviderAdapter {
    const adapter = this.adapters[providerId]
    if (!adapter) {
      throw new ProviderManagerError(
        `No provider adapter registered for '${providerId}'.`,
        'INVALID_PROVIDER_ID'
      )
    }
    return adapter
  }

  private buildConservativeDiscoveredDescriptor(
    providerId: ProviderId,
    id: string
  ): ModelDescriptor {
    const cleanName = id
      .split('/')
      .pop()!
      .split(/[-_]+/)
      .filter((s) => s.length > 0)
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(' ')

    const providerCapabilities = {
      streaming: true,
      tools: false,
      imageInput: false,
      structuredOutput: false
    } as const
    const applicationCapabilities = CURRENT_APPLICATION_CAPABILITIES
    const capabilities = computeEffectiveCapabilities(providerCapabilities, applicationCapabilities)

    return {
      id,
      providerId,
      displayName: cleanName || id,
      description: `Active model discovered from ${providerId} API`,
      availability: 'stable',
      contextWindow: { inputTokens: 32_768, outputTokens: 8_192 },
      capabilities,
      providerCapabilities,
      applicationCapabilities,
      docUrl: ''
    }
  }

  private recordDiscoveredModels(
    connectionId: string,
    providerId: ProviderId,
    availableModels?: readonly string[],
    discoveredDescriptors?: ReadonlyArray<ModelDescriptor>
  ): void {
    if (discoveredDescriptors && discoveredDescriptors.length > 0) {
      this.connectionModelCache.set(
        connectionId,
        discoveredDescriptors.map((m) => m.id)
      )
      this.registry.setDiscoveredModels(connectionId, providerId, discoveredDescriptors)
      return
    }

    if (availableModels && availableModels.length > 0) {
      this.connectionModelCache.set(connectionId, availableModels)
      const descriptors = availableModels.map((id) => {
        const existing = this.registry.getModel(providerId, id)
        return existing ?? this.buildConservativeDiscoveredDescriptor(providerId, id)
      })
      this.registry.setDiscoveredModels(connectionId, providerId, descriptors)
    }
  }

  private syncDiscoveredModelsStrict(
    connectionId: string,
    providerId: ProviderId,
    availableModels?: readonly string[],
    discoveredDescriptors?: ReadonlyArray<ModelDescriptor>
  ): void {
    if (discoveredDescriptors) {
      this.connectionModelCache.set(
        connectionId,
        discoveredDescriptors.map((m) => m.id)
      )
      this.registry.setDiscoveredModels(connectionId, providerId, discoveredDescriptors)
      return
    }
    if (availableModels) {
      this.connectionModelCache.set(connectionId, availableModels)
      const descriptors = availableModels.map((id) => {
        const existing = this.registry.getModel(providerId, id)
        return existing ?? this.buildConservativeDiscoveredDescriptor(providerId, id)
      })
      this.registry.setDiscoveredModels(connectionId, providerId, descriptors)
    }
  }

  /**
   * Returns models confirmed to be available for a specific provider connection.
   * Reuses fresh persisted/cached metadata, coalesces concurrent fetches, and refreshes via adapter when stale/missing.
   * For local Ollama connections, queries the live local server on demand so external pulls/deletions stay current.
   */
  public async getAvailableModels(
    connectionId: string,
    options?: { readonly maxAgeMs?: number }
  ): Promise<readonly ModelDescriptor[]> {
    const connection = this.connectionRepo.getById(connectionId)
    if (!connection) {
      throw new ProviderManagerError(
        `Provider connection '${connectionId}' not found.`,
        'CONNECTION_NOT_FOUND'
      )
    }

    const maxAgeMs = options?.maxAgeMs ?? 0
    if (maxAgeMs > 0 && (connection.authMode === 'none' || connection.providerId === 'ollama')) {
      const providerId = connection.providerId as ProviderId
      if (!this.registry.isDiscoveredModelsStale(connectionId, maxAgeMs)) {
        const cached = this.registry.getDiscoveredModels(connectionId, providerId)
        if (cached.length > 0) {
          return cached
        }
      }
    }

    const existingPromise = this.inFlightModelDiscovery.get(connectionId)
    if (existingPromise) {
      return existingPromise
    }

    const run = (async (): Promise<readonly ModelDescriptor[]> => {
      const providerId = connection.providerId as ProviderId

      if (connection.authMode === 'none' || providerId === 'ollama') {
        try {
          const safeEndpoint = validateOllamaBaseUrl(
            connection.endpointUrl ?? OLLAMA_DEFAULT_BASE_URL
          )
          const adapter = this.getAdapter(providerId)
          if (typeof adapter.discoverEndpointModelMetadata === 'function') {
            const descriptors = await adapter.discoverEndpointModelMetadata(safeEndpoint)
            this.syncDiscoveredModelsStrict(
              connectionId,
              providerId,
              descriptors.map((m) => m.id),
              descriptors
            )
            return descriptors
          }
          if (typeof adapter.discoverModelMetadata === 'function') {
            const descriptors = await adapter.discoverModelMetadata('')
            this.syncDiscoveredModelsStrict(
              connectionId,
              providerId,
              descriptors.map((m) => m.id),
              descriptors
            )
            return descriptors
          }
          if (typeof adapter.discoverAvailableModels === 'function') {
            const discovered = await adapter.discoverAvailableModels('')
            this.syncDiscoveredModelsStrict(connectionId, providerId, discovered)
            return this.registry.getDiscoveredModels(connectionId, providerId)
          }
        } catch {
          return this.registry.getDiscoveredModels(connectionId, providerId)
        }
        return []
      }

      let modelIds = this.connectionModelCache.get(connectionId)
      const persistedModels = this.registry.getDiscoveredModels(connectionId, providerId)
      const isStale = this.registry.isDiscoveredModelsStale(
        connectionId,
        DEFAULT_DISCOVERY_CACHE_TTL_MS
      )

      if ((!modelIds || modelIds.length === 0) && persistedModels.length > 0 && !isStale) {
        modelIds = persistedModels.map((m) => m.id)
        this.connectionModelCache.set(connectionId, modelIds)
        return persistedModels
      }

      if (!modelIds || modelIds.length === 0 || isStale) {
        try {
          if (!connection.credentialRef) {
            throw new Error('Missing credential reference.')
          }
          const apiKey = await this.vault.retrieve(connection.credentialRef)
          const adapter = this.getAdapter(providerId)
          if (typeof adapter.discoverModelMetadata === 'function') {
            const descriptors = await adapter.discoverModelMetadata(apiKey)
            if (descriptors && descriptors.length > 0) {
              this.recordDiscoveredModels(
                connectionId,
                providerId,
                descriptors.map((m) => m.id),
                descriptors
              )
              return descriptors
            }
          } else if (typeof adapter.discoverAvailableModels === 'function') {
            const discovered = await adapter.discoverAvailableModels(apiKey)
            if (discovered && discovered.length > 0) {
              this.recordDiscoveredModels(connectionId, providerId, discovered)
              modelIds = discovered
            }
          }
        } catch {
          // Fallback to persisted discovered cache & static catalog
        }
      }

      if (persistedModels.length > 0 && (!modelIds || modelIds.length === 0)) {
        return persistedModels
      }

      const catalogAndDiscovered = this.registry.getModels(providerId, connectionId)
      if (modelIds && modelIds.length > 0) {
        const allowedSet = new Set(modelIds)
        const matched = catalogAndDiscovered.filter((m) => allowedSet.has(m.id))
        const matchedIds = new Set(matched.map((m) => m.id))
        const extraModels: ModelDescriptor[] = []
        for (const id of modelIds) {
          if (!matchedIds.has(id)) {
            extraModels.push(this.buildConservativeDiscoveredDescriptor(providerId, id))
          }
        }
        return [...matched, ...extraModels]
      }

      return catalogAndDiscovered.filter((m) => m.availability !== 'deprecated')
    })()

    this.inFlightModelDiscovery.set(connectionId, run)
    try {
      return await run
    } finally {
      this.inFlightModelDiscovery.delete(connectionId)
    }
  }

  /**
   * Synchronizes installed Ollama models into the registry when a connection uses local Ollama.
   * No-op for cloud provider connections or missing connections.
   */
  public async refreshOllamaModelsIfConnected(
    connectionId?: string | null,
    options?: { readonly maxAgeMs?: number }
  ): Promise<void> {
    if (!connectionId) {
      return
    }
    const connection = this.connectionRepo.getById(connectionId)
    if (!connection) {
      return
    }
    if (connection.authMode === 'none' || connection.providerId === 'ollama') {
      await this.getAvailableModels(connectionId, options)
    }
  }

  /**
   * Validates and updates all local Ollama provider connections to point at the verified loopback URL.
   * Never touches cloud connections, Bot assignments, or conversation history.
   */
  public async updateOllamaEndpointUrl(rawEndpointUrl: string): Promise<{
    readonly endpointUrl: string
    readonly updatedConnections: number
  }> {
    const validatedEndpoint = validateOllamaBaseUrl(rawEndpointUrl)
    const updatedConnections = this.connectionRepo.updateOllamaEndpointUrl(validatedEndpoint)

    const ollamaConns = this.connectionRepo
      .list()
      .filter((c) => c.authMode === 'none' || c.providerId === 'ollama')

    for (const conn of ollamaConns) {
      this.connectionModelCache.delete(conn.id)
      this.registry.clearDiscoveredModels(conn.id)
      try {
        const adapter = this.getAdapter(conn.providerId as ProviderId) as
          { invalidateModelDiscoveryCache?: (endpointUrl?: string) => void } | undefined
        adapter?.invalidateModelDiscoveryCache?.()
      } catch {
        // Ignore if adapter is not registered for this providerId
      }
    }

    for (const conn of ollamaConns) {
      try {
        await this.getAvailableModels(conn.id)
      } catch {
        // Non-fatal when Ollama server on new loopback port is not yet running
      }
    }

    return {
      endpointUrl: validatedEndpoint,
      updatedConnections
    }
  }

  private mapToSummary(connection: ProviderConnection): ProviderConnectionSummary {
    const requiresCredential = connection.authMode !== 'none' && connection.providerId !== 'ollama'
    const fileExists = requiresCredential
      ? Boolean(
          connection.credentialRef &&
          (typeof this.vault.existsSync === 'function'
            ? this.vault.existsSync(connection.credentialRef)
            : true)
        )
      : false

    const cached = this.connectionModelCache.get(connection.id)
    const persisted =
      cached && cached.length > 0
        ? cached
        : this.registry.getDiscoveredModels(connection.id, connection.providerId).map((m) => m.id)

    return {
      id: connection.id,
      providerId: connection.providerId as ProviderId,
      label: connection.label,
      status:
        requiresCredential && !fileExists && connection.status === 'active'
          ? 'error'
          : connection.status,
      authMode: connection.authMode ?? (requiresCredential ? 'api_key' : 'none'),
      ...(connection.endpointUrl ? { endpointUrl: connection.endpointUrl } : {}),
      hasCredential: fileExists,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
      availableModels: persisted && persisted.length > 0 ? persisted : undefined
    }
  }

  private toVaultStorageError(err: unknown, action: 'store' | 'replace'): ProviderManagerError {
    const rawMsg = err instanceof Error ? err.message : String(err)
    if (err instanceof LinuxWeakBackendRejectedError || err instanceof EncryptionUnavailableError) {
      return new ProviderManagerError(rawMsg, 'CREDENTIAL_STORAGE_FAILURE')
    }
    const prefix =
      action === 'replace' ? 'Failed to replace credential file' : 'Failed to persist credential'
    return new ProviderManagerError(`${prefix}: ${rawMsg}`, 'CREDENTIAL_STORAGE_FAILURE')
  }

  private toVaultRetrievalError(
    err: unknown,
    context: 'test' | 'generate' | 'stream'
  ): ProviderManagerError {
    if (err instanceof LinuxWeakBackendRejectedError || err instanceof EncryptionUnavailableError) {
      return new ProviderManagerError(err.message, 'CONNECTION_STATUS_ERROR')
    }
    const message =
      context === 'generate'
        ? 'Failed to retrieve credential for generation: credential missing, locked, or could not be decrypted.'
        : 'Failed to retrieve credential: file missing, locked, or could not be decrypted.'
    return new ProviderManagerError(message, 'CONNECTION_STATUS_ERROR')
  }

  private async withConnectionLock<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
    if (this.activeMutationLocks.has(connectionId)) {
      throw new ProviderManagerError(
        `Concurrent operation in progress for connection '${connectionId}'.`,
        'OPERATION_LOCKED'
      )
    }
    this.activeMutationLocks.add(connectionId)
    try {
      return await fn()
    } finally {
      this.activeMutationLocks.delete(connectionId)
    }
  }
}
