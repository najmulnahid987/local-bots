import {
  FormEvent,
  KeyboardEvent,
  ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { GitBranch, RefreshCw, X } from 'lucide-react'
import { BotBridgeError, type BotDto, type BranchBotRequest } from '../../../../shared/bots'
import type {
  ModelDescriptorDto,
  ProviderCatalogDto,
  ProviderConnectionSummary,
  ProviderId
} from '../../../../shared/providers'
import {
  LOCAL_OLLAMA_DRAFT_CONNECTION_ID,
  installedEntryToModelDescriptor,
  isOllamaChatCapableModel
} from './ollama-bot-helpers'

const BRANCH_COLOR_PALETTE: ReadonlyArray<{ readonly label: string; readonly hex: string }> = [
  { label: 'Blue', hex: '#4f6df0' },
  { label: 'Emerald', hex: '#10b981' },
  { label: 'Amber', hex: '#f59e0b' },
  { label: 'Rose', hex: '#f43f5e' },
  { label: 'Violet', hex: '#8b5cf6' },
  { label: 'Cyan', hex: '#06b6d4' },
  { label: 'Orange', hex: '#f97316' }
]

export interface BranchBotModalProps {
  readonly isOpen: boolean
  readonly parentBot: BotDto | null
  readonly defaultColor?: string
  readonly withoutKnowledgeBase?: boolean
  readonly branchBotFn?: (request: BranchBotRequest) => Promise<BotDto>
  readonly onClose: () => void
  readonly onSuccess?: (createdChild: BotDto, selectedColor: string) => void
}

function sanitizeBranchError(err: unknown): string {
  if (err instanceof BotBridgeError) {
    return err.message
  }
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/([A-Z]:\\[^:\s]+|\/[^:\s]+)/gi, '[REDACTED_PATH]')
    .replace(/(sk-proj-|sk-ant-|AIzaSy|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi, '[REDACTED_KEY]')
    .replace(
      /cred_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '[REDACTED_REF]'
    )
}

/**
 * Compact modal dialog for creating an independent child Bot branched from an existing parent Bot.
 * Delegates authorization and configuration snapshot copying strictly to the Main process.
 */
export function BranchBotModal({
  isOpen,
  parentBot,
  defaultColor,
  withoutKnowledgeBase = false,
  branchBotFn,
  onClose,
  onSuccess
}: BranchBotModalProps): ReactElement | null {
  const parentId = parentBot?.id ?? ''
  const [name, setName] = useState<string>('')
  const [providerConnectionId, setProviderConnectionId] = useState<string | null>(null)
  const [modelId, setModelId] = useState<string>('')
  const [selectedColor, setSelectedColor] = useState<string>(defaultColor ?? '#4f6df0')
  const [connections, setConnections] = useState<readonly ProviderConnectionSummary[]>([])
  const [catalog, setCatalog] = useState<ProviderCatalogDto | null>(null)
  const [discoveredModels, setDiscoveredModels] = useState<
    Record<string, readonly ModelDescriptorDto[]>
  >({})
  const [ollamaLiveModels, setOllamaLiveModels] = useState<readonly ModelDescriptorDto[] | null>(
    null
  )
  const [isDetectingModels, setIsDetectingModels] = useState<boolean>(false)
  const [copyFileConnections, setCopyFileConnections] = useState<boolean>(true)
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [prevSessionKey, setPrevSessionKey] = useState<string>(`${parentId}::${String(isOpen)}`)
  const fetchedConnectionsRef = useRef<Set<string>>(new Set())

  const sessionKey = `${parentId}::${String(isOpen)}`
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey)
    setName(parentBot ? `${parentBot.name} Branch` : '')
    setProviderConnectionId(parentBot?.providerConnectionId ?? null)
    setModelId(parentBot?.modelId ?? '')
    setSelectedColor(defaultColor ?? '#4f6df0')
    setCopyFileConnections(parentBot?.fileAccessMode === 'selected_documents')
    setErrorMessage(null)
    setIsSubmitting(false)
  }

  useEffect(() => {
    fetchedConnectionsRef.current.clear()
  }, [sessionKey])

  const hasExistingOllamaConnection = useMemo(
    () => connections.some((c) => c.providerId === 'ollama' || c.authMode === 'none'),
    [connections]
  )

  const selectedProviderId = useMemo<ProviderId | null>(() => {
    if (!providerConnectionId) return null
    if (providerConnectionId === LOCAL_OLLAMA_DRAFT_CONNECTION_ID) return 'ollama'
    return connections.find((c) => c.id === providerConnectionId)?.providerId ?? null
  }, [providerConnectionId, connections])

  const isOllamaSelected = selectedProviderId === 'ollama'

  const refreshOllamaModels = useCallback(async (): Promise<void> => {
    const listFn = window.api?.ollamaModels?.listInstalledModels
    if (!listFn) return
    await Promise.resolve()
    setIsDetectingModels(true)
    try {
      const res = await listFn()
      if (res.status === 'ready' || res.status === 'empty') {
        const descriptors = res.models
          .map(installedEntryToModelDescriptor)
          .filter(isOllamaChatCapableModel)
        setOllamaLiveModels(descriptors)
      }
    } catch {
      // Keep existing state on transient error
    } finally {
      setIsDetectingModels(false)
    }
  }, [])

  useEffect(() => {
    if (!isOpen || !parentBot) return
    let active = true

    const loadProviders = async (): Promise<void> => {
      try {
        const providersApi = window.api?.providers
        if (!providersApi) return
        const [cat, conns] = await Promise.all([
          providersApi.getCatalog?.() ?? Promise.resolve(null),
          providersApi.listConnections?.() ?? Promise.resolve([])
        ])
        if (!active) return
        setCatalog(cat)
        setConnections(conns)
      } catch {
        // Fallback cleanly to parent defaults
      }
    }

    void loadProviders()
    return () => {
      active = false
    }
  }, [isOpen, parentBot])

  useEffect(() => {
    if (!isOpen || !providerConnectionId) return
    let active = true

    if (isOllamaSelected) {
      void Promise.resolve().then(() => {
        if (active) return refreshOllamaModels()
        return undefined
      })
      return () => {
        active = false
      }
    }

    const conn = connections.find((c) => c.id === providerConnectionId)
    const getModelsFn = window.api?.providers?.getAvailableModels
    if (!conn || !getModelsFn || fetchedConnectionsRef.current.has(providerConnectionId)) {
      return () => {
        active = false
      }
    }

    fetchedConnectionsRef.current.add(providerConnectionId)
    void Promise.resolve()
      .then(() => {
        if (!active) return [] as readonly ModelDescriptorDto[]
        setIsDetectingModels(true)
        return getModelsFn({ connectionId: providerConnectionId })
      })
      .then((models) => {
        if (active && models && models.length > 0) {
          setDiscoveredModels((prev) => ({ ...prev, [providerConnectionId]: models }))
        }
      })
      .catch(() => {
        fetchedConnectionsRef.current.delete(providerConnectionId)
      })
      .finally(() => {
        if (active) setIsDetectingModels(false)
      })

    return () => {
      active = false
    }
  }, [isOpen, providerConnectionId, isOllamaSelected, connections, refreshOllamaModels])

  const selectableModels = useMemo<readonly ModelDescriptorDto[]>(() => {
    const allModels = catalog?.models ?? []
    const nonDeprecated = allModels.filter((m) => m.availability !== 'deprecated')

    if (!providerConnectionId) {
      return nonDeprecated.filter((m) => m.capabilities?.streaming !== false)
    }

    if (isOllamaSelected) {
      if (ollamaLiveModels !== null) {
        return ollamaLiveModels
      }
      if (
        providerConnectionId !== LOCAL_OLLAMA_DRAFT_CONNECTION_ID &&
        discoveredModels[providerConnectionId]
      ) {
        return discoveredModels[providerConnectionId].filter(isOllamaChatCapableModel)
      }
      return []
    }

    const connection = connections.find((c) => c.id === providerConnectionId)
    if (!connection) {
      return nonDeprecated
    }

    if (
      discoveredModels[providerConnectionId] &&
      discoveredModels[providerConnectionId].length > 0
    ) {
      return discoveredModels[providerConnectionId]
    }

    if (connection.availableModels && connection.availableModels.length > 0) {
      const providerModels = allModels.filter((m) => m.providerId === connection.providerId)
      const byId = new Map(providerModels.map((m) => [m.id, m]))
      const resolved = connection.availableModels.map(
        (id): ModelDescriptorDto =>
          byId.get(id) ?? {
            id,
            providerId: connection.providerId,
            displayName: id,
            description: `Active model for ${connection.providerId}`,
            availability: 'stable',
            capabilities: {
              streaming: true,
              tools: false,
              imageInput: false,
              structuredOutput: false
            },
            docUrl: ''
          }
      )
      if (resolved.length > 0) return resolved
    }

    return nonDeprecated.filter((m) => m.providerId === connection.providerId)
  }, [
    catalog?.models,
    providerConnectionId,
    isOllamaSelected,
    ollamaLiveModels,
    connections,
    discoveredModels
  ])

  const modelOptions = useMemo(() => {
    if (!parentBot) return []
    const seen = new Set<string>()
    const list: Array<{ readonly id: string; readonly label: string }> = []

    const matchesParentConn = providerConnectionId === parentBot.providerConnectionId
    if (matchesParentConn && parentBot.modelId) {
      seen.add(parentBot.modelId)
      list.push({
        id: parentBot.modelId,
        label: `${parentBot.modelId} (Parent default)`
      })
    }

    for (const m of selectableModels) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      list.push({
        id: m.id,
        label: m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id
      })
    }

    return list
  }, [parentBot, providerConnectionId, selectableModels])

  // Derive valid selected model without cascading effect state updates
  const effectiveModelId = useMemo(() => {
    if (modelOptions.length === 0) return ''
    return modelOptions.some((o) => o.id === modelId) ? modelId : modelOptions[0].id
  }, [modelOptions, modelId])

  if (!isOpen || !parentBot) return null

  const showCopyFilesOption =
    !withoutKnowledgeBase && parentBot.fileAccessMode === 'selected_documents'

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape' && !isSubmitting) {
      onClose()
    }
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setErrorMessage('Child Bot name cannot be blank.')
      return
    }

    if (!effectiveModelId.trim()) {
      setErrorMessage('Select a model before creating the child Bot.')
      return
    }

    setIsSubmitting(true)
    setErrorMessage(null)

    try {
      const executeBranch = branchBotFn ?? window.api?.bots?.branch
      if (!executeBranch) {
        throw new BotBridgeError('Bot branching API is unavailable.', 'API_UNAVAILABLE')
      }

      let resolvedConnectionId = providerConnectionId
      if (resolvedConnectionId === LOCAL_OLLAMA_DRAFT_CONNECTION_ID) {
        const existingLocal = connections.find(
          (c) => c.providerId === 'ollama' || c.authMode === 'none'
        )
        if (existingLocal) {
          resolvedConnectionId = existingLocal.id
        } else if (window.api?.providers?.createConnection) {
          const createdConn = await window.api.providers.createConnection({
            providerId: 'ollama',
            label: 'Local AI (Ollama)',
            modelId: effectiveModelId
          })
          resolvedConnectionId = createdConn.id
          setConnections((prev) => [...prev, createdConn])
        } else {
          throw new BotBridgeError(
            'Unable to register local Ollama provider connection.',
            'API_UNAVAILABLE'
          )
        }
      }

      const modelChanged = effectiveModelId !== parentBot.modelId
      const connChanged = resolvedConnectionId !== parentBot.providerConnectionId

      const request: BranchBotRequest = {
        parentBotId: parentBot.id,
        name: trimmed,
        ...(showCopyFilesOption ? { copyFileConnections } : {}),
        ...(modelChanged ? { modelId: effectiveModelId } : {}),
        ...(connChanged ? { providerConnectionId: resolvedConnectionId } : {})
      }
      const created = await executeBranch(request)
      onSuccess?.(created, selectedColor)
      onClose()
    } catch (err) {
      setErrorMessage(sanitizeBranchError(err))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onKeyDown={handleKeyDown}
      role="presentation"
      data-testid="branch-bot-modal-backdrop"
    >
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-bot-title"
        data-testid="branch-bot-modal"
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <GitBranch size={18} className="modal-title-icon text-accent" aria-hidden="true" />
            <h2 id="branch-bot-title" className="modal-title">
              Branch Bot
            </h2>
          </div>
          <button
            type="button"
            className="modal-close-button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close branch Bot dialog"
            data-testid="close-branch-bot-modal-btn"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div
            className="modal-body"
            style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
          >
            <p className="modal-description" style={{ margin: 0 }}>
              Create an independent child Bot from <strong>{parentBot.name}</strong>. Model, system
              instructions, response policy, and tool settings are copied as an initial snapshot;
              conversations and memories start fresh.
            </p>

            {errorMessage && (
              <div
                className="section-alert section-alert-error"
                role="alert"
                data-testid="branch-bot-error"
              >
                {errorMessage}
              </div>
            )}

            <div className="form-group">
              <label htmlFor="branch-bot-name-input" className="form-label">
                Child Bot Name
              </label>
              <input
                id="branch-bot-name-input"
                type="text"
                className="form-input"
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                disabled={isSubmitting}
                autoFocus
                placeholder="Enter child Bot name"
                data-testid="branch-bot-name-input"
              />
            </div>

            <div className="form-group">
              <label htmlFor="branch-bot-provider-select" className="form-label">
                Provider Connection
              </label>
              <select
                id="branch-bot-provider-select"
                className="form-select"
                value={providerConnectionId ?? ''}
                onChange={(e) => {
                  const nextConnId = e.target.value || null
                  setProviderConnectionId(nextConnId)
                  setErrorMessage(null)
                }}
                disabled={isSubmitting}
                data-testid="branch-bot-provider-select"
              >
                <option value="">None (Unassigned / Draft)</option>
                {connections.map((conn) => {
                  const prov = catalog?.providers.find((p) => p.id === conn.providerId)
                  const provLabel = prov?.displayName ?? conn.providerId
                  const statusSuffix = conn.status !== 'active' ? ` [${conn.status}]` : ''
                  if (conn.providerId === 'ollama' || conn.authMode === 'none') {
                    return (
                      <option key={conn.id} value={conn.id}>
                        Ollama — Local AI ({conn.label}) — No API key{statusSuffix}
                      </option>
                    )
                  }
                  return (
                    <option key={conn.id} value={conn.id}>
                      {conn.label} ({provLabel}){statusSuffix}
                    </option>
                  )
                })}
                {!hasExistingOllamaConnection && (
                  <option value={LOCAL_OLLAMA_DRAFT_CONNECTION_ID}>
                    Ollama — Local AI (Runs on your computer · No API key)
                  </option>
                )}
              </select>
            </div>

            <div className="form-group">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  marginBottom: '4px'
                }}
              >
                <label htmlFor="branch-bot-model-select" className="form-label" style={{ marginBottom: 0 }}>
                  Model
                </label>
                {isOllamaSelected && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => void refreshOllamaModels()}
                    disabled={isDetectingModels || isSubmitting}
                    data-testid="branch-bot-refresh-ollama-btn"
                    style={{ padding: '2px 8px', fontSize: '11.5px' }}
                  >
                    <RefreshCw
                      size={11}
                      className={`inline-icon ${isDetectingModels ? 'spinner' : ''}`}
                      aria-hidden="true"
                    />
                    Refresh
                  </button>
                )}
              </div>
              <select
                id="branch-bot-model-select"
                className="form-select"
                value={effectiveModelId}
                onChange={(e) => setModelId(e.target.value)}
                disabled={isSubmitting || modelOptions.length === 0}
                data-testid="branch-bot-model-select"
              >
                {modelOptions.length === 0 ? (
                  <option value="">
                    {isDetectingModels
                      ? 'Loading models...'
                      : isOllamaSelected
                        ? 'No installed chat models found in Ollama'
                        : 'No models available for this provider'}
                  </option>
                ) : (
                  modelOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="form-group">
              <span className="form-label">Branch Color</span>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
                role="radiogroup"
                aria-label="Branch color"
                data-testid="branch-bot-color-picker"
              >
                {BRANCH_COLOR_PALETTE.map((swatch) => {
                  const isActive = selectedColor.toLowerCase() === swatch.hex.toLowerCase()
                  return (
                    <button
                      key={swatch.hex}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      aria-label={swatch.label}
                      title={swatch.label}
                      disabled={isSubmitting}
                      onClick={() => setSelectedColor(swatch.hex)}
                      data-testid={`branch-bot-color-${swatch.label.toLowerCase()}`}
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '999px',
                        backgroundColor: swatch.hex,
                        border: isActive ? '2.5px solid #1e293b' : '2px solid transparent',
                        boxShadow: isActive ? '0 0 0 2px #ffffff inset' : 'none',
                        cursor: 'pointer',
                        padding: 0
                      }}
                    />
                  )
                })}
              </div>
            </div>

            {showCopyFilesOption && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '12.5px',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={copyFileConnections}
                  onChange={(e) => setCopyFileConnections(e.target.checked)}
                  disabled={isSubmitting}
                  data-testid="branch-bot-copy-files-checkbox"
                />
                <span>Copy connected files from parent (Selected documents mode)</span>
              </label>
            )}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
              disabled={isSubmitting}
              data-testid="branch-bot-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={isSubmitting || name.trim().length === 0}
              data-testid="branch-bot-submit-btn"
            >
              {isSubmitting ? 'Creating...' : 'Create Child Bot'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
