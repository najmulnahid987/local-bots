import {
  ReactElement,
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  FormEvent,
  ChangeEvent
} from 'react'
import {
  Loader2,
  AlertCircle,
  Wrench,
  BookOpen,
  Database,
  Cpu,
  RefreshCw,
  Download,
  Play,
  ExternalLink,
  Settings
} from 'lucide-react'
import type { ToolPermission, BotResponsePolicy } from '../../../../shared/bots'

function formatPerMillionPrice(rawPerToken?: string): string {
  if (!rawPerToken || rawPerToken.trim().length === 0) return 'Unavailable'
  const trimmed = rawPerToken.trim()
  if (trimmed.startsWith('-')) return 'Variable'
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (!match) return 'Unavailable'
  const intPart = match[1]
  const fracPart = match[2] ?? ''
  if (/^0+$/.test(intPart) && /^0*$/.test(fracPart)) return 'Free'
  const shifted = fracPart.padEnd(6, '0')
  const whole = `${intPart}${shifted.slice(0, 6)}`.replace(/^0+/, '') || '0'
  const dec = shifted.slice(6, 10).padEnd(4, '0')
  if (whole === '0') {
    if (/^0+$/.test(dec)) return '<$0.0001/1M'
    return `$0.${dec.replace(/0+$/, '').padEnd(2, '0')}/1M`
  }
  return `$${whole}.${dec.slice(0, 2)}/1M`
}
import {
  APPROVED_BOT_TOOLS,
  BOT_RESPONSE_POLICIES,
  BOT_RESPONSE_POLICY_METADATA,
  DEFAULT_BOT_RESPONSE_POLICY
} from '../../../../shared/bots'
import type {
  ProviderCatalogDto,
  ProviderConnectionSummary,
  ModelDescriptorDto,
  ProviderId
} from '../../../../shared/providers'
import type { OllamaRuntimeStatusDto } from '../../../../shared/ollama-runtime'
import { BOT_TOOLS_METADATA } from './bot-tools-meta'
import {
  LOCAL_OLLAMA_DRAFT_CONNECTION_ID,
  isOllamaChatCapableModel,
  installedEntryToModelDescriptor,
  formatOllamaSize,
  getOllamaCapabilityLabels
} from './ollama-bot-helpers'
import { OllamaModelManagerPanel } from '../ollama/OllamaModelManagerPanel'

export interface BotFormValues {
  name: string
  description: string
  systemPrompt: string
  responsePolicy: BotResponsePolicy
  providerConnectionId: string | null
  modelId: string
  enabledTools: ToolPermission[]
}

export interface BotConfigurationFormProps {
  readonly initialValues?: Partial<BotFormValues>
  readonly isSubmitting?: boolean
  readonly submitLabel?: string
  readonly onSubmit: (values: BotFormValues) => Promise<void> | void
  readonly onCancel: () => void
  readonly error?: string | null
  readonly connections?: readonly ProviderConnectionSummary[]
  readonly catalog?: ProviderCatalogDto | null
  readonly knowledgeBaseName?: string
  readonly withoutKnowledgeBase?: boolean
}

const DEFAULT_TOOLS: readonly ToolPermission[] = [
  'search_knowledge_base',
  'read_knowledge_base_document'
]

const KB_ONLY_TOOLS = new Set<ToolPermission>([
  'search_knowledge_base',
  'read_knowledge_base_document'
])

export function BotConfigurationForm({
  initialValues,
  isSubmitting = false,
  submitLabel = 'Save Bot',
  onSubmit,
  onCancel,
  error = null,
  connections: propConnections,
  catalog: propCatalog,
  knowledgeBaseName,
  withoutKnowledgeBase = false
}: BotConfigurationFormProps): ReactElement {
  const initialName = initialValues?.name ?? ''
  const initialDescription = initialValues?.description ?? ''
  const initialSystemPrompt = initialValues?.systemPrompt ?? ''
  const initialResponsePolicy = withoutKnowledgeBase
    ? 'general_ai_chat'
    : (initialValues?.responsePolicy ?? DEFAULT_BOT_RESPONSE_POLICY)
  const initialProviderConnectionId = initialValues?.providerConnectionId ?? null
  const initialModelId = initialValues?.modelId
  const initialEnabledTools = initialValues?.enabledTools

  const [internalConnections, setInternalConnections] = useState<
    readonly ProviderConnectionSummary[]
  >([])
  const [internalCatalog, setInternalCatalog] = useState<ProviderCatalogDto | null>(null)
  const [isLoadingMetadata, setIsLoadingMetadata] = useState<boolean>(
    !propConnections || !propCatalog
  )

  const connections = propConnections ?? internalConnections
  const catalog = propCatalog ?? internalCatalog

  // Form Fields State
  const [name, setName] = useState<string>(initialName)
  const [description, setDescription] = useState<string>(initialDescription)
  const [systemPrompt, setSystemPrompt] = useState<string>(initialSystemPrompt)
  const [providerConnectionId, setProviderConnectionId] = useState<string | null>(
    initialProviderConnectionId
  )
  const [discoveredModels, setDiscoveredModels] = useState<
    Record<string, readonly ModelDescriptorDto[]>
  >({})
  const [isDetectingModels, setIsDetectingModels] = useState<boolean>(false)

  // Local AI (Ollama) live runtime & discovery state
  const [ollamaRuntimeStatus, setOllamaRuntimeStatus] = useState<OllamaRuntimeStatusDto | null>(
    null
  )
  const [ollamaLiveModels, setOllamaLiveModels] = useState<readonly ModelDescriptorDto[] | null>(
    null
  )
  const [ollamaExcludedNonChatCount, setOllamaExcludedNonChatCount] = useState<number>(0)
  const [ollamaLoadError, setOllamaLoadError] = useState<string | null>(null)
  const [isStartingOllama, setIsStartingOllama] = useState<boolean>(false)
  const [showOllamaModelManager, setShowOllamaModelManager] = useState<boolean>(false)
  const [ollamaPreferenceBanner, setOllamaPreferenceBanner] = useState<{
    readonly kind: 'applied' | 'missing'
    readonly modelId: string
  } | null>(null)
  const [localProvisionError, setLocalProvisionError] = useState<string | null>(null)
  const [isEnsuringLocalConnection, setIsEnsuringLocalConnection] = useState<boolean>(false)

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
  const draftModelByConnectionRef = useRef<Map<string, string>>(new Map())

  // Derive selectable models based on selected provider connection
  const selectableModels = useMemo(() => {
    const allModels = catalog?.models ?? []
    const nonDeprecated = allModels.filter((m) => m.availability !== 'deprecated')

    if (!providerConnectionId) {
      // Unassigned: exclude non-chat entries cleanly
      return nonDeprecated.filter((m) => m.capabilities?.streaming !== false)
    }

    if (isOllamaSelected) {
      // Strictly show installed, chat-capable local models discovered from Ollama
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

    // 1. If dynamically discovered models are available for this connection, use them
    if (
      discoveredModels[providerConnectionId] &&
      discoveredModels[providerConnectionId].length > 0
    ) {
      return discoveredModels[providerConnectionId]
    }

    // 2. If connection summary already carried availableModels
    if (connection.availableModels && connection.availableModels.length > 0) {
      const providerModels = allModels.filter((m) => m.providerId === connection.providerId)
      const byId = new Map(providerModels.map((m) => [m.id, m]))
      const resolved: ModelDescriptorDto[] = []
      for (const availableId of connection.availableModels) {
        const known = byId.get(availableId)
        if (known) {
          resolved.push(known)
        } else {
          resolved.push({
            id: availableId,
            providerId: connection.providerId,
            displayName: availableId,
            description: `Active model discovered for ${connection.providerId}`,
            availability: 'stable',
            capabilities: {
              streaming: true,
              tools: false,
              imageInput: false,
              structuredOutput: false
            },
            docUrl: ''
          })
        }
      }
      if (resolved.length > 0) {
        return resolved
      }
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

  // Initial model resolution
  const initialModel = useMemo(() => {
    if (initialModelId) {
      return initialModelId
    }
    if (isOllamaSelected && selectableModels.length === 0) {
      return ''
    }
    return selectableModels[0]?.id ?? ''
  }, [initialModelId, isOllamaSelected, selectableModels])

  const [modelId, setModelId] = useState<string>(initialModel)
  const [modelSearchQuery, setModelSearchQuery] = useState<string>('')
  const fetchedConnectionsRef = useRef<Set<string>>(new Set())
  const hasCheckedOnboardingRef = useRef<boolean>(false)
  const skipAutoOllamaRefreshConnRef = useRef<string | null>(null)
  const isMountedRef = useRef<boolean>(true)
  const [responsePolicy, setResponsePolicy] = useState<BotResponsePolicy>(initialResponsePolicy)
  const connectionsRef = useRef<readonly ProviderConnectionSummary[]>(connections)
  const providerConnectionIdRef = useRef<string | null>(providerConnectionId)
  useEffect(() => {
    connectionsRef.current = connections
    providerConnectionIdRef.current = providerConnectionId
  }, [connections, providerConnectionId])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const isSavedOllamaModelMissing = useMemo(() => {
    if (
      !isOllamaSelected ||
      !initialModelId ||
      !initialProviderConnectionId ||
      providerConnectionId !== initialProviderConnectionId ||
      ollamaLiveModels === null
    ) {
      return false
    }
    if (ollamaRuntimeStatus && ollamaRuntimeStatus.classification !== 'running') {
      return false
    }
    return !ollamaLiveModels.some((m) => m.id === initialModelId)
  }, [
    isOllamaSelected,
    initialModelId,
    initialProviderConnectionId,
    providerConnectionId,
    ollamaLiveModels,
    ollamaRuntimeStatus
  ])

  const filteredModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase()
    if (!q) return selectableModels
    return selectableModels.filter(
      (m) =>
        m.id === modelId ||
        m.id.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q)
    )
  }, [selectableModels, modelSearchQuery, modelId])

  const selectedModelMeta = useMemo(
    () => selectableModels.find((m) => m.id === modelId),
    [selectableModels, modelId]
  )
  const [enabledTools, setEnabledTools] = useState<ToolPermission[]>(() => {
    if (withoutKnowledgeBase) {
      return (initialEnabledTools ?? []).filter((id) => !KB_ONLY_TOOLS.has(id))
    }
    return initialEnabledTools ?? [...DEFAULT_TOOLS]
  })
  const visibleTools = useMemo(
    () =>
      withoutKnowledgeBase
        ? BOT_TOOLS_METADATA.filter((tool) => !KB_ONLY_TOOLS.has(tool.id))
        : BOT_TOOLS_METADATA,
    [withoutKnowledgeBase]
  )
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  // Load provider connections and catalog from window.api if not provided as props
  useEffect(() => {
    let isCurrent = true

    if (propConnections && propCatalog) {
      return
    }

    const loadProvidersData = async (): Promise<void> => {
      try {
        if (!window.api?.providers) return

        const [loadedCatalog, loadedConns] = await Promise.all([
          propCatalog ? Promise.resolve(propCatalog) : window.api.providers.getCatalog(),
          propConnections
            ? Promise.resolve(propConnections)
            : window.api.providers.listConnections()
        ])

        if (isCurrent) {
          setInternalCatalog(loadedCatalog)
          setInternalConnections(loadedConns)
          setModelId((prev) => {
            if (prev) return prev
            const nonDep = (loadedCatalog?.models ?? []).filter(
              (m) => m.availability !== 'deprecated'
            )
            return nonDep[0]?.id ?? ''
          })
        }
      } catch {
        // Fallback: Continue with loaded or empty metadata
      } finally {
        if (isCurrent) {
          setIsLoadingMetadata(false)
        }
      }
    }

    void loadProvidersData()

    return () => {
      isCurrent = false
    }
  }, [propConnections, propCatalog])

  // Reusable Main-process Ollama runtime & live installed model discovery
  const refreshLocalOllamaState = useCallback(
    async (opts?: {
      readonly connectionId?: string | null
      readonly preferredModelId?: string
      readonly forceRefresh?: boolean
    }): Promise<readonly ModelDescriptorDto[]> => {
      await Promise.resolve()
      if (!isMountedRef.current) return []
      setIsDetectingModels(true)
      setOllamaLoadError(null)
      const targetConnId = opts?.connectionId ?? providerConnectionIdRef.current

      try {
        // 1. Check runtime status when available
        let runtimeStatus: OllamaRuntimeStatusDto | null = null
        if (window.api?.ollamaRuntime?.detectRuntime) {
          runtimeStatus = await window.api.ollamaRuntime.detectRuntime()
          if (!isMountedRef.current) return []
          setOllamaRuntimeStatus(runtimeStatus)

          if (runtimeStatus.classification !== 'running') {
            setOllamaLiveModels([])
            setOllamaExcludedNonChatCount(0)
            if (runtimeStatus.message) {
              setOllamaLoadError(runtimeStatus.message)
            }
            return []
          }
        }

        // 2. Discover actually installed models (never catalog guesses)
        let rawDescriptors: ModelDescriptorDto[] = []
        const modelsApi = window.api?.ollamaModels
        if (modelsApi?.listInstalledModels || modelsApi?.refreshInstalledModels) {
          const installedResult =
            opts?.forceRefresh && modelsApi.refreshInstalledModels
              ? await modelsApi.refreshInstalledModels()
              : await modelsApi.listInstalledModels()
          if (!isMountedRef.current) return []
          if (installedResult.status === 'ready' || installedResult.status === 'empty') {
            rawDescriptors = installedResult.models.map(installedEntryToModelDescriptor)
          } else {
            setOllamaLiveModels([])
            setOllamaExcludedNonChatCount(0)
            setOllamaLoadError(
              installedResult.errorMessage ?? 'Unable to query installed local AI models.'
            )
            return []
          }
        } else if (
          targetConnId &&
          targetConnId !== LOCAL_OLLAMA_DRAFT_CONNECTION_ID &&
          window.api?.providers?.getAvailableModels
        ) {
          const discovered = await window.api.providers.getAvailableModels({
            connectionId: targetConnId
          })
          if (!isMountedRef.current) return []
          rawDescriptors = [...(discovered ?? [])]
        }

        // Also sync provider registry discovery cache in Main if backed by a saved connection UUID
        if (
          targetConnId &&
          targetConnId !== LOCAL_OLLAMA_DRAFT_CONNECTION_ID &&
          window.api?.providers?.getAvailableModels &&
          rawDescriptors.length > 0
        ) {
          void window.api.providers.getAvailableModels({ connectionId: targetConnId }).catch(() => {
            // Non-blocking sync
          })
        }

        const chatModels = rawDescriptors.filter(isOllamaChatCapableModel)
        setOllamaExcludedNonChatCount(Math.max(0, rawDescriptors.length - chatModels.length))
        setOllamaLiveModels(chatModels)

        const preferred = opts?.preferredModelId
        setModelId((prevModelId) => {
          if (preferred && chatModels.some((m) => m.id === preferred)) {
            return preferred
          }
          if (prevModelId && chatModels.some((m) => m.id === prevModelId)) {
            return prevModelId
          }
          // Never silently substitute another model if editing a Bot whose saved model vanished
          if (initialModelId && prevModelId === initialModelId) {
            return initialModelId
          }
          return chatModels[0]?.id ?? ''
        })

        return chatModels
      } catch (err: unknown) {
        if (!isMountedRef.current) return []
        const msg = err instanceof Error ? err.message : 'Unable to discover local Ollama models.'
        setOllamaLoadError(msg)
        setOllamaLiveModels([])
        return []
      } finally {
        if (isMountedRef.current) {
          setIsDetectingModels(false)
        }
      }
    },
    [initialModelId]
  )

  // Suggest verified Local AI onboarding preference ONLY for brand-new Bot creation (never on edit)
  useEffect(() => {
    if (
      isLoadingMetadata ||
      hasCheckedOnboardingRef.current ||
      Boolean(initialProviderConnectionId) ||
      Boolean(initialModelId)
    ) {
      return
    }
    hasCheckedOnboardingRef.current = true

    const onboardingApi = window.api?.ollamaOnboarding
    if (!onboardingApi?.getState) {
      return
    }

    let isCurrent = true
    void (async () => {
      try {
        const persisted = await onboardingApi.getState()
        if (!isCurrent || !isMountedRef.current) return
        if (
          persisted.onboardingStatus !== 'completed' ||
          persisted.selectedAIPath !== 'local' ||
          !persisted.selectedLocalModelId
        ) {
          return
        }

        const preferredId = persisted.selectedLocalModelId
        const existingOllama = connectionsRef.current.find(
          (c) => c.providerId === 'ollama' || c.authMode === 'none'
        )
        const targetConnId = existingOllama?.id ?? LOCAL_OLLAMA_DRAFT_CONNECTION_ID

        // Only auto-apply if user has not already manually picked another connection
        skipAutoOllamaRefreshConnRef.current = targetConnId
        setProviderConnectionId((prev) => {
          if (prev !== null) {
            skipAutoOllamaRefreshConnRef.current = null
            return prev
          }
          return targetConnId
        })
        const installedChatModels = await refreshLocalOllamaState({
          connectionId: targetConnId,
          preferredModelId: preferredId
        })
        if (!isCurrent || !isMountedRef.current) return

        const stillInstalled = installedChatModels.some((m) => m.id === preferredId)
        if (stillInstalled) {
          setOllamaPreferenceBanner({ kind: 'applied', modelId: preferredId })
        } else {
          setModelId('')
          setOllamaPreferenceBanner({ kind: 'missing', modelId: preferredId })
        }
      } catch {
        // Non-blocking: leave default provider state cleanly intact
      }
    })()

    return () => {
      isCurrent = false
    }
  }, [isLoadingMetadata, initialProviderConnectionId, initialModelId, refreshLocalOllamaState])

  // Discover and filter models dynamically for the selected provider connection
  useEffect(() => {
    let isCurrent = true
    if (!providerConnectionId) {
      return
    }

    if (isOllamaSelected) {
      if (skipAutoOllamaRefreshConnRef.current === providerConnectionId) {
        skipAutoOllamaRefreshConnRef.current = null
        return
      }
      void Promise.resolve().then(() => {
        if (isCurrent) {
          void refreshLocalOllamaState({ connectionId: providerConnectionId })
        }
      })
      return () => {
        isCurrent = false
      }
    }

    if (!window.api?.providers?.getAvailableModels) {
      return
    }

    if (fetchedConnectionsRef.current.has(providerConnectionId)) {
      return
    }
    fetchedConnectionsRef.current.add(providerConnectionId)

    setIsDetectingModels(true)
    window.api.providers
      .getAvailableModels({ connectionId: providerConnectionId })
      .then((models) => {
        if (isCurrent && models && models.length > 0) {
          setDiscoveredModels((prev) => ({
            ...prev,
            [providerConnectionId]: models
          }))
          setModelId((prevModelId) => {
            if (models.some((m) => m.id === prevModelId)) {
              return prevModelId
            }
            return models[0]?.id ?? prevModelId
          })
        }
      })
      .catch(() => {
        fetchedConnectionsRef.current.delete(providerConnectionId)
      })
      .finally(() => {
        if (isCurrent) {
          setIsDetectingModels(false)
        }
      })

    return () => {
      isCurrent = false
    }
  }, [providerConnectionId, isOllamaSelected, refreshLocalOllamaState])

  // Handle provider connection selection changes cleanly while preserving draft choices per connection
  const handleConnectionChange = (e: ChangeEvent<HTMLSelectElement>): void => {
    const val = e.target.value
    const prevKey = providerConnectionId ?? ''
    if (modelId) {
      draftModelByConnectionRef.current.set(prevKey, modelId)
    }

    const newConnectionId = val === '' ? null : val
    const newKey = newConnectionId ?? ''
    setProviderConnectionId(newConnectionId)
    setLocalProvisionError(null)
    setOllamaPreferenceBanner(null)
    setShowOllamaModelManager(false)

    const selectingOllama =
      newConnectionId === LOCAL_OLLAMA_DRAFT_CONNECTION_ID ||
      connections.some(
        (c) => c.id === newConnectionId && (c.providerId === 'ollama' || c.authMode === 'none')
      )

    if (selectingOllama) {
      const remembered = draftModelByConnectionRef.current.get(newKey)
      setModelId(remembered ?? '')
      setFieldErrors((prev) => {
        const updated = { ...prev }
        delete updated.providerConnectionId
        delete updated.modelId
        return updated
      })
      return
    }

    // Compute models for newly selected cloud or draft connection
    const allModels = catalog?.models ?? []
    const nonDeprecated = allModels.filter(
      (m) => m.availability !== 'deprecated' && m.capabilities?.streaming !== false
    )
    let newSelectable = nonDeprecated

    if (newConnectionId) {
      if (discoveredModels[newConnectionId] && discoveredModels[newConnectionId].length > 0) {
        newSelectable = [...discoveredModels[newConnectionId]]
      } else {
        const conn = connections.find((c) => c.id === newConnectionId)
        if (conn) {
          newSelectable = nonDeprecated.filter((m) => m.providerId === conn.providerId)
        }
      }
    }

    const remembered = draftModelByConnectionRef.current.get(newKey)
    if (remembered && newSelectable.some((m) => m.id === remembered)) {
      setModelId(remembered)
    } else if (!newSelectable.some((m) => m.id === modelId)) {
      if (newConnectionId) {
        const conn = connections.find((c) => c.id === newConnectionId)
        const providerDesc = catalog?.providers.find((p) => p.id === conn?.providerId)
        const defaultMod = providerDesc?.defaultModelId
        if (defaultMod && newSelectable.some((m) => m.id === defaultMod)) {
          setModelId(defaultMod)
        } else {
          setModelId(newSelectable[0]?.id ?? '')
        }
      } else {
        setModelId(newSelectable[0]?.id ?? '')
      }
    }

    // Clear connection/model error if any
    setFieldErrors((prev) => {
      const updated = { ...prev }
      delete updated.providerConnectionId
      delete updated.modelId
      return updated
    })
  }

  const handleStartOllamaFromForm = async (): Promise<void> => {
    if (!window.api?.ollamaRuntime?.startRuntime) return
    setIsStartingOllama(true)
    setOllamaLoadError(null)
    try {
      const startRes = await window.api.ollamaRuntime.startRuntime()
      if (!isMountedRef.current) return
      setOllamaRuntimeStatus(startRes.status)
      if (!startRes.success) {
        setOllamaLoadError(
          startRes.errorMessage ?? startRes.status.message ?? 'Ollama could not be started.'
        )
        return
      }
      await refreshLocalOllamaState()
    } catch (err: unknown) {
      if (isMountedRef.current) {
        setOllamaLoadError(err instanceof Error ? err.message : 'Unable to start Ollama.')
      }
    } finally {
      if (isMountedRef.current) {
        setIsStartingOllama(false)
      }
    }
  }

  const handleOpenDownloadOllama = async (): Promise<void> => {
    if (!window.api?.ollamaRuntime?.openDownloadPage) return
    try {
      const res = await window.api.ollamaRuntime.openDownloadPage()
      if (!res.opened && res.errorMessage && isMountedRef.current) {
        setOllamaLoadError(res.errorMessage)
      }
    } catch (err: unknown) {
      if (isMountedRef.current) {
        setOllamaLoadError(err instanceof Error ? err.message : 'Unable to open download page.')
      }
    }
  }

  // Toggle tool permissions
  const handleToggleTool = (toolId: ToolPermission): void => {
    setEnabledTools((prev) => {
      let updated: ToolPermission[]
      if (prev.includes(toolId)) {
        updated = prev.filter((t) => t !== toolId)
      } else {
        updated = [...prev, toolId]
      }
      // Preserve canonical ordering
      return APPROVED_BOT_TOOLS.filter((t) => updated.includes(t))
    })
  }

  const validateForm = (): boolean => {
    const errors: Record<string, string> = {}
    const trimmedName = name.trim()

    if (trimmedName.length === 0) {
      errors.name = 'Bot name cannot be blank.'
    } else if (trimmedName.length > 100) {
      errors.name = 'Bot name cannot exceed 100 characters.'
    }

    if (description.length > 2000) {
      errors.description = 'Description cannot exceed 2000 characters.'
    }

    if (systemPrompt.length > 10000) {
      errors.systemPrompt = 'System instructions cannot exceed 10000 characters.'
    }

    if (!modelId || modelId.trim().length === 0) {
      errors.modelId = isOllamaSelected
        ? 'Select an installed local AI model before saving.'
        : 'Model selection is required.'
    } else if (isSavedOllamaModelMissing) {
      errors.modelId = `Local model '${modelId}' is no longer installed in Ollama. Refresh models or pick another installed model.`
    } else {
      const isModelCompatible = selectableModels.some((m) => m.id === modelId)
      if (!isModelCompatible) {
        errors.modelId = isOllamaSelected
          ? 'Selected local model is not currently installed or chat-capable.'
          : 'Selected model is not compatible with the chosen provider connection.'
      }
    }

    setFieldErrors(errors)
    return Object.keys(errors).length === 0
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (isSubmitting || isEnsuringLocalConnection) return

    if (!validateForm()) {
      return
    }

    let resolvedConnectionId = providerConnectionId
    if (resolvedConnectionId === LOCAL_OLLAMA_DRAFT_CONNECTION_ID) {
      setIsEnsuringLocalConnection(true)
      setLocalProvisionError(null)
      try {
        const existingLocal = connections.find(
          (c) => c.providerId === 'ollama' || c.authMode === 'none'
        )
        if (existingLocal) {
          resolvedConnectionId = existingLocal.id
        } else if (window.api?.providers?.listConnections) {
          const latestConns = await window.api.providers.listConnections()
          const foundLocal = latestConns.find(
            (c) => c.providerId === 'ollama' || c.authMode === 'none'
          )
          if (foundLocal) {
            resolvedConnectionId = foundLocal.id
          } else if (window.api.providers.createConnection) {
            const created = await window.api.providers.createConnection({
              providerId: 'ollama',
              label: 'Local AI (Ollama)',
              modelId
            })
            resolvedConnectionId = created.id
            setInternalConnections((prev) => [...prev, created])
          } else {
            throw new Error('Provider connection service is unavailable.')
          }
          setProviderConnectionId(resolvedConnectionId)
        } else {
          throw new Error('Unable to register local Ollama provider connection.')
        }
      } catch (err: unknown) {
        if (isMountedRef.current) {
          setLocalProvisionError(
            err instanceof Error ? err.message : 'Unable to connect to local Ollama server.'
          )
        }
        return
      } finally {
        if (isMountedRef.current) {
          setIsEnsuringLocalConnection(false)
        }
      }
    }

    await onSubmit({
      name: name.trim(),
      description: description.trim(),
      systemPrompt: systemPrompt.trim(),
      responsePolicy: withoutKnowledgeBase ? 'general_ai_chat' : responsePolicy,
      providerConnectionId: resolvedConnectionId,
      modelId,
      enabledTools: withoutKnowledgeBase
        ? enabledTools.filter((id) => !KB_ONLY_TOOLS.has(id))
        : enabledTools
    })
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="bot-configuration-form">
      {error && (
        <div className="form-alert form-alert-error" role="alert" data-testid="bot-form-error">
          <div className="alert-content-row">
            <AlertCircle size={18} className="warning-box-icon text-danger" aria-hidden="true" />
            <div>
              <strong>Error saving Bot</strong>
              <div className="alert-subtext">{error}</div>
            </div>
          </div>
        </div>
      )}

      {/* Bot Name */}
      <div className="form-group" style={{ marginTop: error ? '16px' : '0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <label htmlFor="bot-name-input" className="form-label">
            Bot Name <span className="text-danger">*</span>
          </label>
          <span className="form-char-count">{name.length}/100</span>
        </div>
        <input
          id="bot-name-input"
          data-testid="bot-name-input"
          type="text"
          className="form-input"
          placeholder="e.g. Technical Research Assistant"
          value={name}
          maxLength={100}
          disabled={isSubmitting}
          onChange={(e) => {
            setName(e.target.value)
            if (fieldErrors.name) {
              setFieldErrors((prev) => {
                const u = { ...prev }
                delete u.name
                return u
              })
            }
          }}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? 'bot-name-error' : undefined}
          required
        />
        {fieldErrors.name && (
          <span id="bot-name-error" className="form-field-error" data-testid="bot-name-error">
            {fieldErrors.name}
          </span>
        )}
      </div>

      {/* Description */}
      <div className="form-group" style={{ marginTop: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <label htmlFor="bot-description-input" className="form-label">
            Description
          </label>
          <span className="form-char-count">{description.length}/2000</span>
        </div>
        <input
          id="bot-description-input"
          data-testid="bot-description-input"
          type="text"
          className="form-input"
          placeholder={
            withoutKnowledgeBase
              ? 'e.g. Summarizes topics and drafts structured answers'
              : 'e.g. Analyzes quarterly PDF briefs and summarizes key findings'
          }
          value={description}
          maxLength={2000}
          disabled={isSubmitting}
          onChange={(e) => {
            setDescription(e.target.value)
            if (fieldErrors.description) {
              setFieldErrors((prev) => {
                const u = { ...prev }
                delete u.description
                return u
              })
            }
          }}
        />
        {fieldErrors.description && (
          <span className="form-field-error" data-testid="bot-description-error">
            {fieldErrors.description}
          </span>
        )}
      </div>

      {/* System Instructions */}
      <div className="form-group" style={{ marginTop: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <label htmlFor="bot-system-prompt-input" className="form-label">
            System Instructions
          </label>
          <span className="form-char-count">{systemPrompt.length}/10000</span>
        </div>
        <textarea
          id="bot-system-prompt-input"
          data-testid="bot-system-prompt-input"
          className="form-input"
          rows={4}
          placeholder="Define this Bot's persona, specialized knowledge, reasoning rules, boundaries, and task objectives..."
          value={systemPrompt}
          maxLength={10000}
          disabled={isSubmitting}
          style={{ resize: 'vertical', minHeight: '80px' }}
          onChange={(e) => {
            setSystemPrompt(e.target.value)
            if (fieldErrors.systemPrompt) {
              setFieldErrors((prev) => {
                const u = { ...prev }
                delete u.systemPrompt
                return u
              })
            }
          }}
        />
        <span className="form-helper">
          These instructions govern how the model interprets questions and coordinates read-only
          tools.
        </span>
        {fieldErrors.systemPrompt && (
          <span className="form-field-error" data-testid="bot-system-prompt-error">
            {fieldErrors.systemPrompt}
          </span>
        )}
      </div>

      {/* Provider Connection & Model Selection Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '14px',
          marginTop: '16px'
        }}
      >
        {/* Provider Connection */}
        <div className="form-group">
          <label htmlFor="bot-provider-select" className="form-label">
            Provider Connection
          </label>
          <select
            id="bot-provider-select"
            data-testid="bot-provider-select"
            className="form-select"
            value={providerConnectionId ?? ''}
            disabled={isSubmitting || isLoadingMetadata || isEnsuringLocalConnection}
            onChange={handleConnectionChange}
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
          <span className="form-helper" data-testid="bot-provider-helper">
            {isOllamaSelected
              ? 'Ollama — Local AI: Runs on your computer with no API key required.'
              : providerConnectionId
                ? 'Uses encrypted credentials from your selected provider connection.'
                : 'Unassigned draft mode. Assign a connection to execute live AI requests.'}
          </span>
          {(fieldErrors.providerConnectionId || localProvisionError) && (
            <span className="form-field-error" data-testid="bot-provider-error">
              {localProvisionError ?? fieldErrors.providerConnectionId}
            </span>
          )}
        </div>

        {/* Model Selection */}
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
            <label htmlFor="bot-model-select" className="form-label" style={{ marginBottom: 0 }}>
              Model Selection <span className="text-danger">*</span>
            </label>
            {isOllamaSelected && (
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => void refreshLocalOllamaState()}
                disabled={isDetectingModels || isStartingOllama}
                data-testid="btn-refresh-ollama-models"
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
          {selectableModels.length > 6 && (
            <input
              type="search"
              className="form-input"
              style={{ marginBottom: '6px' }}
              placeholder="Search models by name or author/slug..."
              value={modelSearchQuery}
              disabled={isSubmitting || isLoadingMetadata}
              onChange={(e) => setModelSearchQuery(e.target.value)}
              data-testid="bot-model-search-input"
              aria-label="Filter models"
            />
          )}
          <select
            id="bot-model-select"
            data-testid="bot-model-select"
            className="form-select"
            value={isSavedOllamaModelMissing ? '' : modelId}
            disabled={isSubmitting || isLoadingMetadata || selectableModels.length === 0}
            onChange={(e) => {
              setModelId(e.target.value)
              if (ollamaPreferenceBanner?.kind === 'missing') {
                setOllamaPreferenceBanner(null)
              }
              if (fieldErrors.modelId) {
                setFieldErrors((prev) => {
                  const u = { ...prev }
                  delete u.modelId
                  return u
                })
              }
            }}
            aria-invalid={Boolean(fieldErrors.modelId || isSavedOllamaModelMissing)}
            required
          >
            {isSavedOllamaModelMissing && initialModelId && (
              <option value="" disabled>
                {initialModelId} (Missing — not installed in Ollama)
              </option>
            )}
            {filteredModels.length === 0 ? (
              <option value="">
                {isOllamaSelected
                  ? 'No installed chat-capable local models'
                  : 'No compatible models available'}
              </option>
            ) : (
              filteredModels.map((m) => {
                const prov = catalog?.providers.find((p) => p.id === m.providerId)
                const localSize = isOllamaSelected ? formatOllamaSize(m.sizeBytes) : null
                return (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                    {m.displayName !== m.id ? ` (${m.id})` : ''}
                    {localSize ? ` · ${localSize}` : ''}
                    {m.quantizationLevel ? ` · ${m.quantizationLevel}` : ''}
                    {!providerConnectionId ? ` — ${prov?.displayName ?? m.providerId}` : ''}
                  </option>
                )
              })
            )}
          </select>
          {selectedModelMeta && (
            <span className="form-helper" data-testid="selected-model-metadata">
              {selectedModelMeta.contextWindow
                ? `${Math.round(selectedModelMeta.contextWindow.inputTokens / 1000)}K ctx`
                : 'Context unknown'}
              {' · '}
              {isOllamaSelected
                ? getOllamaCapabilityLabels(selectedModelMeta).join(' · ')
                : selectedModelMeta.providerCapabilities?.tools
                  ? 'Tools supported'
                  : 'Chat only'}
              {!isOllamaSelected &&
              selectedModelMeta.inputModalities &&
              selectedModelMeta.inputModalities.length > 0
                ? ` · Inputs: ${selectedModelMeta.inputModalities.join(', ')}`
                : ''}
              {isOllamaSelected
                ? `${formatOllamaSize(selectedModelMeta.sizeBytes) ? ` · ${formatOllamaSize(selectedModelMeta.sizeBytes)}` : ''} · No API key`
                : selectedModelMeta.pricing
                  ? selectedModelMeta.pricing.isFree
                    ? ' · Pricing: Free'
                    : ` · Est. Pricing: ${formatPerMillionPrice(selectedModelMeta.pricing.promptPerTokenUsd)} in / ${formatPerMillionPrice(selectedModelMeta.pricing.completionPerTokenUsd)} out`
                  : selectedModelMeta.providerId === 'openrouter'
                    ? ' · Pricing unavailable'
                    : ''}
            </span>
          )}
          <span className="form-helper">
            {isDetectingModels
              ? isOllamaSelected
                ? 'Discovering installed Ollama models...'
                : 'Detecting active models for this API key...'
              : isOllamaSelected
                ? ollamaRuntimeStatus?.classification === 'running'
                  ? `Showing ${selectableModels.length} installed chat-capable local model${selectableModels.length === 1 ? '' : 's'}${ollamaExcludedNonChatCount > 0 ? ` (${ollamaExcludedNonChatCount} non-chat model${ollamaExcludedNonChatCount === 1 ? '' : 's'} excluded)` : ''}.`
                  : 'Select an installed local model from your running Ollama server.'
                : providerConnectionId && discoveredModels[providerConnectionId]
                  ? `✓ Showing ${selectableModels.length} models verified and active for this API key.`
                  : 'Authoritative models available from the verified provider catalog.'}
          </span>
          {fieldErrors.modelId && (
            <span className="form-field-error" data-testid="bot-model-error">
              {fieldErrors.modelId}
            </span>
          )}
        </div>
      </div>

      {/* Local AI (Ollama) Info, Preference, Availability & Inline Recovery */}
      {isOllamaSelected && (
        <div
          className="privacy-callout-card"
          style={{ padding: '12px 14px', marginTop: '12px' }}
          data-testid="ollama-bot-config-panel"
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Cpu size={15} className="text-accent" aria-hidden="true" />
              <strong style={{ fontSize: '13px' }}>Ollama — Local AI</strong>
            </div>
            <span className="status-badge status-badge-active" style={{ fontSize: '11px' }}>
              No API key required
            </span>
          </div>
          <p className="form-helper" style={{ margin: '4px 0 8px 0' }}>
            Runs on your computer using your hardware. Prompts and Knowledge Base context stay local
            and never fall back to cloud providers.
          </p>

          {ollamaPreferenceBanner?.kind === 'applied' && (
            <p
              className="form-helper"
              style={{ margin: '0 0 8px 0' }}
              data-testid="ollama-onboarding-suggestion-note"
            >
              Preselected <code>{ollamaPreferenceBanner.modelId}</code> from your Local AI setup —
              you can choose another installed model or switch to a cloud provider anytime.
            </p>
          )}

          {ollamaPreferenceBanner?.kind === 'missing' && (
            <div
              className="section-alert section-alert-warning"
              role="alert"
              style={{ marginBottom: '8px', fontSize: '12px' }}
              data-testid="ollama-onboarding-missing-note"
            >
              <AlertCircle size={15} className="alert-icon" aria-hidden="true" />
              <div className="alert-body">
                <span>
                  Your setup model <code>{ollamaPreferenceBanner.modelId}</code> is no longer
                  installed in Ollama. Select another installed model, manage downloads below, or
                  choose a cloud provider.
                </span>
              </div>
            </div>
          )}

          {isSavedOllamaModelMissing && initialModelId && (
            <div
              className="section-alert section-alert-error"
              role="alert"
              style={{ marginBottom: '8px', fontSize: '12px' }}
              data-testid="ollama-missing-model-alert"
            >
              <AlertCircle size={15} className="alert-icon text-danger" aria-hidden="true" />
              <div className="alert-body">
                <span>
                  Saved model <code>{initialModelId}</code> is no longer installed in Ollama. Select
                  another installed model, refresh models, or install it below.
                </span>
              </div>
            </div>
          )}

          {ollamaRuntimeStatus?.classification === 'not_installed' && (
            <div
              className="section-alert section-alert-error"
              role="alert"
              style={{ marginBottom: '8px', fontSize: '12px' }}
              data-testid="bot-ollama-not-installed"
            >
              <AlertCircle size={15} className="alert-icon text-danger" aria-hidden="true" />
              <div className="alert-body">
                <strong>Ollama is not installed</strong>
                <span>Install Ollama on your computer to run local AI models with this Bot.</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '6px' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => void handleOpenDownloadOllama()}
                    data-testid="btn-bot-download-ollama"
                  >
                    <ExternalLink size={12} className="inline-icon" aria-hidden="true" />
                    Download Ollama
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => void refreshLocalOllamaState()}
                    data-testid="btn-bot-recheck-ollama"
                  >
                    <RefreshCw size={12} className="inline-icon" aria-hidden="true" />
                    Check again
                  </button>
                </div>
              </div>
            </div>
          )}

          {ollamaRuntimeStatus?.classification === 'installed_stopped' && (
            <div
              className="section-alert section-alert-warning"
              role="alert"
              style={{ marginBottom: '8px', fontSize: '12px' }}
              data-testid="bot-ollama-stopped"
            >
              <AlertCircle size={15} className="alert-icon" aria-hidden="true" />
              <div className="alert-body">
                <strong>Ollama is installed, but not running</strong>
                <span>Start Ollama to discover your installed models and configure this Bot.</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '6px' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={isStartingOllama}
                    onClick={() => void handleStartOllamaFromForm()}
                    data-testid="btn-bot-start-ollama"
                  >
                    <Play size={12} className="inline-icon" aria-hidden="true" />
                    {isStartingOllama ? 'Starting Ollama...' : 'Start Ollama'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={isDetectingModels}
                    onClick={() => void refreshLocalOllamaState()}
                    data-testid="btn-bot-retry-ollama"
                  >
                    Try again
                  </button>
                </div>
              </div>
            </div>
          )}

          {ollamaLoadError &&
            ollamaRuntimeStatus?.classification !== 'not_installed' &&
            ollamaRuntimeStatus?.classification !== 'installed_stopped' && (
              <div
                className="section-alert section-alert-error"
                role="alert"
                style={{ marginBottom: '8px', fontSize: '12px' }}
                data-testid="bot-ollama-unavailable-alert"
              >
                <AlertCircle size={15} className="alert-icon text-danger" aria-hidden="true" />
                <div className="alert-body">
                  <span>{ollamaLoadError}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    style={{ marginTop: '6px', alignSelf: 'flex-start' }}
                    onClick={() => void refreshLocalOllamaState()}
                    data-testid="btn-bot-retry-ollama"
                  >
                    <RefreshCw size={12} className="inline-icon" aria-hidden="true" />
                    Try again
                  </button>
                </div>
              </div>
            )}

          {(!ollamaRuntimeStatus || ollamaRuntimeStatus.classification === 'running') &&
            !isDetectingModels &&
            !ollamaLoadError &&
            ollamaLiveModels !== null &&
            ollamaLiveModels.length === 0 && (
              <div
                className="section-alert section-alert-info"
                role="status"
                style={{ marginBottom: '8px', fontSize: '12px' }}
                data-testid="bot-ollama-no-models-alert"
              >
                <AlertCircle size={15} className="inline-icon text-accent" aria-hidden="true" />
                <div className="alert-body">
                  <strong>No chat-capable local models installed</strong>
                  <span>
                    Download a local model via Ollama Model Management before using this Bot.
                  </span>
                </div>
              </div>
            )}

          {(!ollamaRuntimeStatus || ollamaRuntimeStatus.classification === 'running') && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => setShowOllamaModelManager((prev) => !prev)}
                data-testid="btn-open-ollama-model-manager"
              >
                <Download size={12} className="inline-icon" aria-hidden="true" />
                {showOllamaModelManager
                  ? 'Hide Local Model Manager'
                  : 'Install or Manage Local Models'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => {
                  window.location.hash = '#/settings/ollama'
                }}
                data-testid="btn-bot-open-ollama-settings"
              >
                <Settings size={12} className="inline-icon" aria-hidden="true" />
                Ollama Settings
              </button>
            </div>
          )}

          {showOllamaModelManager && (
            <div style={{ marginTop: '10px' }} data-testid="bot-ollama-model-manager-drawer">
              <OllamaModelManagerPanel
                compact={true}
                onSelectInstalledModel={(installedId) => {
                  setModelId(installedId)
                  setShowOllamaModelManager(false)
                  setOllamaPreferenceBanner(null)
                  void refreshLocalOllamaState({ preferredModelId: installedId })
                }}
                onModelsChanged={() => void refreshLocalOllamaState()}
              />
            </div>
          )}
        </div>
      )}

      {/* Chat Response Style Section (hidden when Orbit has no Knowledge Base) */}
      {!withoutKnowledgeBase && (
        <div className="form-group bot-policy-section" data-testid="bot-response-policy-section">
          <div className="bot-section-header">
            <div className="bot-section-title">
              <BookOpen size={14} className="text-muted" aria-hidden="true" />
              <label className="form-label" style={{ marginBottom: 0 }}>
                Chat Response Style
              </label>
            </div>
            <span className="policy-kb-pill" data-testid="parent-kb-indicator">
              <Database size={11} aria-hidden="true" />
              <span>{knowledgeBaseName ? knowledgeBaseName : 'Active KB'}</span>
            </span>
          </div>

          <span className="form-helper">
            Controls how Chat uses your Knowledge Base (always searched automatically).
          </span>

          <div className="bot-policy-list" role="radiogroup" aria-label="Response Policy">
            {BOT_RESPONSE_POLICIES.map((policyId) => {
              const meta = BOT_RESPONSE_POLICY_METADATA[policyId]
              const isSelected = responsePolicy === policyId
              const conciseDescriptions: Record<BotResponsePolicy, string> = {
                strict_kb_only: 'Only answers from Knowledge Base documents with citations.',
                balanced_kb_first: 'Uses Knowledge Base first; fills gaps with general AI.',
                general_ai_chat: 'Answers freely as a general assistant, citing KB when helpful.'
              }
              return (
                <label
                  key={policyId}
                  className={`bot-policy-card ${isSelected ? 'selected' : ''}`}
                  data-testid={`policy-option-${policyId}`}
                >
                  <input
                    type="radio"
                    name="bot-response-policy"
                    value={policyId}
                    checked={isSelected}
                    disabled={isSubmitting}
                    onChange={() => setResponsePolicy(policyId)}
                    style={{ marginTop: '2px' }}
                  />
                  <div className="bot-option-body">
                    <div className="policy-card-header">
                      <span className="tool-card-title">{meta.shortLabel}</span>
                      {meta.recommended && (
                        <span
                          className="policy-recommended-badge"
                          data-testid="policy-recommended-badge"
                        >
                          Recommended
                        </span>
                      )}
                    </div>
                    <div className="tool-card-desc">{conciseDescriptions[policyId]}</div>
                  </div>
                </label>
              )
            })}
          </div>
        </div>
      )}

      {/* Agent Tools Section */}
      <div className="form-group bot-tools-section">
        <div className="bot-section-title">
          <Wrench size={14} className="text-muted" aria-hidden="true" />
          <label className="form-label" style={{ marginBottom: 0 }}>
            Agent Task Tools
          </label>
        </div>
        <span className="form-helper">
          {withoutKnowledgeBase
            ? 'Optional tools for Agent Task mode.'
            : 'Optional tools for Agent Task mode. Unchecking does not disable Chat search.'}
        </span>

        {selectedModelMeta && selectedModelMeta.providerCapabilities?.tools === false && (
          <div
            className="section-alert section-alert-warning"
            role="alert"
            style={{ marginTop: '8px', marginBottom: '8px', fontSize: '12px' }}
            data-testid="bot-model-no-agent-warning"
          >
            <AlertCircle size={15} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <strong>
                {selectedModelMeta.displayName} does not support Agent Mode
              </strong>
              <span>
                This model does not support native tool calling. Agent Task mode will be disabled
                for this Bot — choose a tool-capable model to run Agent tasks, or use Chat mode.
              </span>
            </div>
          </div>
        )}

        <div className="bot-tools-list" role="group" aria-label="Tool Permissions">
          {visibleTools.map((tool) => {
            const isChecked = enabledTools.includes(tool.id)
            return (
              <label
                key={tool.id}
                className={`bot-tool-checkbox-card ${isChecked ? 'selected' : ''}`}
                data-testid={`tool-checkbox-${tool.id}`}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  disabled={isSubmitting}
                  onChange={() => handleToggleTool(tool.id)}
                  style={{ marginTop: '2px' }}
                />
                <div className="bot-option-body">
                  <div className="tool-card-title">{tool.label}</div>
                  <div className="tool-card-desc">{tool.description}</div>
                </div>
              </label>
            )
          })}
        </div>
      </div>

      {/* Action Footer */}
      <div
        className="modal-footer"
        style={{ marginTop: '24px', marginInline: '-24px', marginBottom: '-24px' }}
      >
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCancel}
          disabled={isSubmitting || isEnsuringLocalConnection}
          data-testid="bot-form-cancel-btn"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={isSubmitting || isEnsuringLocalConnection}
          data-testid="bot-form-submit-btn"
        >
          {isSubmitting || isEnsuringLocalConnection ? (
            <>
              <Loader2 size={14} className="spinner inline-icon" aria-hidden="true" />
              Saving...
            </>
          ) : (
            submitLabel
          )}
        </button>
      </div>
    </form>
  )
}
