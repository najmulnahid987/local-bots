import { ReactElement, useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useParams, Link, useSearchParams, useOutletContext } from 'react-router-dom'
import type { WorkspaceOutletContext } from '../../components/kb/KnowledgeBaseWorkspaceLayout'
import {
  ArrowLeft,
  Bot,
  AlertCircle,
  Loader2,
  Cpu,
  RotateCw,
  RotateCcw,
  Eraser,
  X,
  Brain,
  MessageSquare,
  CheckCircle2,
  Play,
  ExternalLink,
  Settings,
  GitBranch,
  Pencil,
  Trash2,
  AlertTriangle
} from 'lucide-react'
import {
  getBotResponsePolicyMeta,
  resolveBotResponsePolicy,
  type BotDto
} from '../../../../shared/bots'
import type { OllamaRuntimeStatusDto } from '../../../../shared/ollama-runtime'
import type {
  CitationDto,
  ResolvedCitationTargetDto,
  ExecutionMode,
  MessageDto,
  ConversationBranchDto,
  DeleteBranchPreviewDto
} from '../../../../shared/conversations'
import { useBotSessionStore } from '../../contexts/BotSessionContext'
import { useBotConversation } from '../../hooks/useBotConversation'
import { useConversationTurn } from '../../hooks/useConversationTurn'
import { useAgentTask } from '../../hooks/useAgentTask'
import { useAgentTaskEvents } from '../../hooks/useAgentTaskEvents'
import { useAgentRuns } from '../../hooks/useAgentRuns'
import { ConversationMessageList } from '../../components/chat/ConversationMessageList'
import { ConversationComposer } from '../../components/chat/ConversationComposer'
import { ClearConversationDialog } from '../../components/chat/ClearConversationDialog'
import { DocumentPreviewModal } from '../../components/documents/DocumentPreviewModal'
import { TaskActivityTimeline } from '../../components/agents/TaskActivityTimeline'
import { SaveReportApprovalModal } from '../../components/agents/SaveReportApprovalModal'
import { BotMemorySection } from '../../components/bots/memory/BotMemorySection'
import { TaskSummaryMemoryProposalModal } from '../../components/agents/TaskSummaryMemoryProposalModal'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function BotConversationsWorkspacePage(): ReactElement {
  const { kbId, botId } = useParams<{ kbId: string; botId: string }>()
  const outletCtx = useOutletContext<WorkspaceOutletContext | undefined>()
  const withoutKnowledgeBase = outletCtx?.withoutKnowledgeBase ?? false

  const isValidKbId = Boolean(kbId && UUID_REGEX.test(kbId))
  const isValidBotId = Boolean(botId && UUID_REGEX.test(botId))

  const [bot, setBot] = useState<BotDto | null>(null)
  const [botLoading, setBotLoading] = useState<boolean>(Boolean(isValidBotId && botId))
  const [botError, setBotError] = useState<string | null>(null)
  const [isClearDialogOpen, setIsClearDialogOpen] = useState<boolean>(false)
  const [isLocalOllamaBot, setIsLocalOllamaBot] = useState<boolean>(false)
  const [modelSupportsTools, setModelSupportsTools] = useState<boolean | null>(null)
  const [localRuntimeStatus, setLocalRuntimeStatus] = useState<OllamaRuntimeStatusDto | null>(null)
  const [isRecoveringOllama, setIsRecoveringOllama] = useState<boolean>(false)
  const [ollamaRecoveryNotice, setOllamaRecoveryNotice] = useState<string | null>(null)

  const botRequestIdRef = useRef<number>(0)

  const [prevBotId, setPrevBotId] = useState<string | undefined>(botId)
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('chat')
  if (botId !== prevBotId) {
    setPrevBotId(botId)
    setBot(null)
    setBotLoading(Boolean(isValidBotId && botId))
    setBotError(null)
    setIsClearDialogOpen(false)
    setModelSupportsTools(null)
    setExecutionMode('chat')
  }

  // Fetch Bot details with strict sequencing to guard against rapid switching races
  useEffect(() => {
    if (!isValidBotId || !botId) {
      return
    }

    let isCurrent = true
    const reqId = ++botRequestIdRef.current

    const loadBot = async (): Promise<void> => {
      try {
        if (window.api?.bots?.get) {
          const fetched = await window.api.bots.get(botId)
          if (isCurrent && reqId === botRequestIdRef.current) {
            setBot(fetched)
            if (!fetched) {
              setBotError('The requested Bot does not exist or has been deleted.')
              setModelSupportsTools(null)
            } else if (fetched.providerConnectionId && window.api?.providers?.listConnections) {
              void window.api.providers
                .listConnections()
                .then(async (conns) => {
                  if (!isCurrent) return
                  const matched = conns.find((c) => c.id === fetched.providerConnectionId)
                  setIsLocalOllamaBot(
                    Boolean(
                      matched && (matched.providerId === 'ollama' || matched.authMode === 'none')
                    )
                  )

                  if (!matched || !fetched.modelId) {
                    setModelSupportsTools(null)
                    return
                  }

                  let resolvedSupport: boolean | null = null
                  if (window.api?.providers?.getAvailableModels) {
                    try {
                      const available = await window.api.providers.getAvailableModels({
                        connectionId: fetched.providerConnectionId!
                      })
                      const found = available?.find((m) => m.id === fetched.modelId)
                      if (found) {
                        resolvedSupport = Boolean(found.providerCapabilities?.tools)
                      }
                    } catch {
                      // Fall back to static catalog lookup
                    }
                  }

                  if (resolvedSupport === null && window.api?.providers?.getCatalog) {
                    try {
                      const catalog = await window.api.providers.getCatalog()
                      const found = catalog?.models?.find(
                        (m) => m.providerId === matched.providerId && m.id === fetched.modelId
                      )
                      if (found) {
                        resolvedSupport = Boolean(found.providerCapabilities?.tools)
                      }
                    } catch {
                      // Keep null (backend still enforces strictly)
                    }
                  }

                  if (isCurrent && reqId === botRequestIdRef.current) {
                    setModelSupportsTools(resolvedSupport)
                  }
                })
                .catch(() => {
                  // Non-blocking
                })
            } else {
              setIsLocalOllamaBot(false)
              setModelSupportsTools(null)
            }
          }
        } else {
          if (isCurrent && reqId === botRequestIdRef.current) {
            setBotError('Bot API is unavailable.')
          }
        }
      } catch (err) {
        if (isCurrent && reqId === botRequestIdRef.current) {
          setBotError(err instanceof Error ? err.message : 'Failed to load Bot details.')
        }
      } finally {
        if (isCurrent && reqId === botRequestIdRef.current) {
          setBotLoading(false)
        }
      }
    }

    void loadBot()

    return () => {
      isCurrent = false
    }
  }, [botId, isValidBotId])

  const sessionStore = useBotSessionStore()

  // Single canonical conversation, segments, branches, and messages for this Bot (1:1 invariant)
  const {
    conversation,
    segments,
    branches,
    activeBranchId,
    activeBranch,
    messages,
    isLoading: conversationLoading,
    isRefreshing: conversationRefreshing,
    isClearing: conversationClearing,
    isBranchMutating,
    error: conversationError,
    refresh: refreshConversation,
    clearConversation,
    openBranch,
    createBranch,
    renameBranch,
    getBranchDeletionPreview,
    deleteBranch,
    appendMessage,
    appendMessages
  } = useBotConversation({
    botId: bot?.id ?? null,
    enabled: Boolean(bot)
  })

  const canonicalConversationId = conversation?.id ?? null
  const [showAllBranchRuns, setShowAllBranchRuns] = useState<boolean>(false)

  // Historical Agent Runs for the canonical conversation (branch-scoped when branches exist)
  const agentRuns = useAgentRuns({
    conversationId: canonicalConversationId,
    branchId: !showAllBranchRuns && branches.length > 0 ? activeBranchId : undefined,
    includeAllBranches: showAllBranchRuns ? true : undefined,
    botId: bot?.id ?? null,
    enabled: Boolean(canonicalConversationId)
  })

  // Generation / Turn state for the active branch or main trunk (normal chat)
  const {
    isGenerating,
    isCancelling,
    streamingText,
    pendingUserMessage,
    finishResult,
    lastPartialMessage,
    error: turnError,
    sendMessage,
    retryLastUserMessage,
    cancelGeneration,
    resetTurn
  } = useConversationTurn({
    conversationId: canonicalConversationId,
    branchId: activeBranchId ?? undefined,
    botId: bot?.id ?? null,
    onFinish: (result) => {
      const toAppend = [result.userMessage, result.assistantMessage].filter(
        (m): m is NonNullable<typeof m> => Boolean(m)
      )
      if (result.assistantMessage && typeof appendMessages === 'function') {
        appendMessages(toAppend)
      } else {
        void refreshConversation()
      }
    },
    onError: (err) => {
      if (err.partialMessage && typeof appendMessage === 'function') {
        appendMessage(err.partialMessage)
      } else {
        void refreshConversation()
      }
    }
  })

  // Agent Task state for explicit task dispatch into the active branch or main trunk
  const agentTask = useAgentTask({
    conversationId: canonicalConversationId,
    branchId: activeBranchId ?? undefined,
    botId: bot?.id,
    onTaskAccepted: () => {
      void refreshConversation()
    },
    onTaskCompleted: async () => {
      await refreshConversation()
      await agentRuns.refresh()
    },
    onTaskCancelled: async () => {
      setCancellationNotice('Agent task cancelled.')
      await refreshConversation()
      await agentRuns.refresh()
    },
    onTaskFailed: async () => {
      await refreshConversation()
      await agentRuns.refresh()
    }
  })

  const isTaskActive =
    agentTask.status === 'running' ||
    agentTask.status === 'queued' ||
    agentTask.status === 'waiting_approval'

  // Report approval modal state
  const [activeApprovalTarget, setActiveApprovalTarget] = useState<{
    agentRunId: string
    approvalRequestId: string
  } | null>(null)
  const [isApprovalModalOpen, setIsApprovalModalOpen] = useState<boolean>(false)
  const [dismissedApprovalId, setDismissedApprovalId] = useState<string | null>(null)

  // Real-time task event streaming
  const agentTaskEvents = useAgentTaskEvents({
    agentRunId: agentTask.activeRunId,
    botId: bot?.id ?? null,
    onApprovalRequested: (approval) => {
      setDismissedApprovalId(null)
      setActiveApprovalTarget({
        agentRunId: approval.agentRunId,
        approvalRequestId: approval.requestId
      })
      setIsApprovalModalOpen(true)
    }
  })

  // Citation preview and resolution state
  const [citationTarget, setCitationTarget] = useState<ResolvedCitationTargetDto | null>(null)
  const [citationError, setCitationError] = useState<string | null>(null)
  const [cancellationNotice, setCancellationNotice] = useState<string | null>(null)

  // View mode tab state (Chat vs Memories) and optional initial branch navigation (?branchId=...)
  const [searchParams, setSearchParams] = useSearchParams()
  const viewParam = searchParams.get('tab') ?? searchParams.get('view')
  const viewMode = viewParam === 'memories' ? 'memories' : 'chat'
  const branchQueryId = searchParams.get('branchId')

  const appliedQueryBranchRef = useRef<string | null>(null)
  useEffect(() => {
    appliedQueryBranchRef.current = null
  }, [bot?.id])

  useEffect(() => {
    if (!branchQueryId || !canonicalConversationId || conversationLoading) return
    if (appliedQueryBranchRef.current === branchQueryId) return
    if (!branches.some((b) => b.id === branchQueryId)) return
    appliedQueryBranchRef.current = branchQueryId
    if (activeBranchId !== branchQueryId) {
      void openBranch(branchQueryId)
    }
  }, [
    branchQueryId,
    canonicalConversationId,
    conversationLoading,
    branches,
    activeBranchId,
    openBranch
  ])

  const handleSetViewMode = useCallback(
    (mode: 'chat' | 'memories') => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (mode === 'memories') {
          next.set('tab', 'memories')
        } else {
          next.delete('tab')
          next.delete('view')
        }
        return next
      })
    },
    [setSearchParams]
  )

  // Task summary proposal modal state
  const [taskSummaryModal, setTaskSummaryModal] = useState<{
    isOpen: boolean
    content: string
    taskTitle?: string
  }>({
    isOpen: false,
    content: '',
    taskTitle: undefined
  })
  const [memoryNotification, setMemoryNotification] = useState<string | null>(null)

  // Check local Ollama runtime lazily when a local Bot hits an execution error (no noisy polling)
  const activeExecutionError = turnError?.message ?? agentTask.error ?? null
  useEffect(() => {
    if (!isLocalOllamaBot || !activeExecutionError || !window.api?.ollamaRuntime?.detectRuntime) {
      return
    }
    let isCurrent = true
    void window.api.ollamaRuntime
      .detectRuntime()
      .then((status) => {
        if (isCurrent) {
          setLocalRuntimeStatus(status)
        }
      })
      .catch(() => {
        // Non-blocking
      })
    return () => {
      isCurrent = false
    }
  }, [isLocalOllamaBot, activeExecutionError])

  const effectiveLocalRuntimeStatus =
    isLocalOllamaBot && activeExecutionError ? localRuntimeStatus : null

  const handleStartLocalOllama = async (): Promise<void> => {
    if (!window.api?.ollamaRuntime?.startRuntime) return
    setIsRecoveringOllama(true)
    setOllamaRecoveryNotice(null)
    try {
      const res = await window.api.ollamaRuntime.startRuntime()
      setLocalRuntimeStatus(res.status)
      if (res.success) {
        setOllamaRecoveryNotice('Ollama started cleanly. You can retry your message now.')
      } else {
        setOllamaRecoveryNotice(res.errorMessage ?? 'Unable to start Ollama automatically.')
      }
    } catch (err: unknown) {
      setOllamaRecoveryNotice(err instanceof Error ? err.message : 'Unable to start Ollama.')
    } finally {
      setIsRecoveringOllama(false)
    }
  }

  const handleDownloadOllama = async (): Promise<void> => {
    if (!window.api?.ollamaRuntime?.openDownloadPage) return
    try {
      await window.api.ollamaRuntime.openDownloadPage()
    } catch {
      // Non-blocking
    }
  }

  // Re-attach any active background agent run discovered in SQLite if not yet tracked in store
  const { activeRunId: activeAgentRunId, attachRun: attachAgentRun } = agentTask
  useEffect(() => {
    if (!canonicalConversationId || !bot?.id || activeAgentRunId) {
      return
    }
    const activeRun = agentRuns.runs.find(
      (r) =>
        r.conversationId === canonicalConversationId &&
        (r.branchId ?? null) === (activeBranchId ?? null) &&
        (r.status === 'running' || r.status === 'queued' || r.status === 'waiting_approval')
    )
    if (activeRun) {
      attachAgentRun(activeRun)
    }
  }, [
    canonicalConversationId,
    activeBranchId,
    bot?.id,
    activeAgentRunId,
    attachAgentRun,
    agentRuns.runs
  ])

  // Reconcile any background chat completion or partial message that finished while
  // useBotConversation was still loading the switched-to conversation/branch.
  useEffect(() => {
    if (!canonicalConversationId || conversationLoading) {
      return
    }
    if (
      finishResult?.assistantMessage?.conversationId === canonicalConversationId &&
      (finishResult.assistantMessage.branchId ?? null) === (activeBranchId ?? null)
    ) {
      const targetId = finishResult.assistantMessage.id
      if (!messages.some((m) => m.id === targetId)) {
        const toAppend = [finishResult.userMessage, finishResult.assistantMessage].filter(
          (m): m is NonNullable<typeof m> => Boolean(m)
        )
        appendMessages(toAppend)
      }
    } else if (
      lastPartialMessage &&
      lastPartialMessage.conversationId === canonicalConversationId &&
      (lastPartialMessage.branchId ?? null) === (activeBranchId ?? null)
    ) {
      if (!messages.some((m) => m.id === lastPartialMessage.id)) {
        appendMessage(lastPartialMessage)
      }
    }
  }, [
    canonicalConversationId,
    activeBranchId,
    conversationLoading,
    finishResult,
    lastPartialMessage,
    messages,
    appendMessages,
    appendMessage
  ])

  // Reconcile if an active agent task transitions to terminal for the currently viewed conversation
  const { refresh: refreshAgentRuns } = agentRuns
  const prevTaskStateRef = useRef<{ convId: string | null; isActive: boolean }>({
    convId: canonicalConversationId,
    isActive: isTaskActive
  })
  useEffect(() => {
    const prev = prevTaskStateRef.current
    prevTaskStateRef.current = { convId: canonicalConversationId, isActive: isTaskActive }
    if (prev.convId && prev.convId === canonicalConversationId && prev.isActive && !isTaskActive) {
      void refreshConversation()
      void refreshAgentRuns()
    }
  }, [isTaskActive, canonicalConversationId, refreshConversation, refreshAgentRuns])

  const effectiveApprovalTarget =
    activeApprovalTarget ??
    (agentTaskEvents.pendingApproval &&
    dismissedApprovalId !== agentTaskEvents.pendingApproval.requestId
      ? {
          agentRunId: agentTaskEvents.pendingApproval.agentRunId,
          approvalRequestId: agentTaskEvents.pendingApproval.requestId
        }
      : null)
  const effectiveApprovalModalOpen =
    Boolean(effectiveApprovalTarget) &&
    (isApprovalModalOpen ||
      (Boolean(agentTaskEvents.pendingApproval) &&
        dismissedApprovalId !== agentTaskEvents.pendingApproval?.requestId))

  // Conversation branch modal states
  const [forkTargetMessage, setForkTargetMessage] = useState<MessageDto | null>(null)
  const [branchTitleInput, setBranchTitleInput] = useState<string>('')
  const [branchActionError, setBranchActionError] = useState<string | null>(null)
  const [renameTargetBranch, setRenameTargetBranch] = useState<ConversationBranchDto | null>(null)
  const [renameTitleInput, setRenameTitleInput] = useState<string>('')
  const [deleteTargetBranch, setDeleteTargetBranch] = useState<ConversationBranchDto | null>(null)
  const [deleteBranchPreview, setDeleteBranchPreview] = useState<DeleteBranchPreviewDto | null>(
    null
  )
  const [isLoadingDeletePreview, setIsLoadingDeletePreview] = useState<boolean>(false)

  // Order branches as a deterministic depth-indented tree under Main Trunk
  const orderedBranchItems = useMemo(() => {
    const byParent = new Map<string | null, ConversationBranchDto[]>()
    for (const b of branches) {
      const key = b.parentBranchId ?? null
      const list = byParent.get(key) ?? []
      list.push(b)
      byParent.set(key, list)
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    }

    const result: Array<{ branch: ConversationBranchDto; depth: number }> = []
    const visited = new Set<string>()
    const walk = (parentId: string | null, depth: number): void => {
      const children = byParent.get(parentId) ?? []
      for (const child of children) {
        if (visited.has(child.id)) continue
        visited.add(child.id)
        result.push({ branch: child, depth })
        walk(child.id, depth + 1)
      }
    }
    walk(null, 0)
    // Include any orphaned entries gracefully
    for (const b of branches) {
      if (!visited.has(b.id)) {
        result.push({ branch: b, depth: 0 })
      }
    }
    return result
  }, [branches])

  const branchNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const b of branches) {
      map.set(b.id, b.title)
    }
    return map
  }, [branches])

  const handleOpenCreateBranchModal = (message: MessageDto): void => {
    setForkTargetMessage(message)
    setBranchTitleInput('')
    setBranchActionError(null)
  }

  const handleSubmitCreateBranch = async (): Promise<void> => {
    if (!forkTargetMessage) return
    const trimmed = branchTitleInput.trim()
    if (!trimmed) {
      setBranchActionError('Branch title cannot be empty.')
      return
    }
    setBranchActionError(null)
    try {
      await createBranch({
        forkMessageId: forkTargetMessage.id,
        title: trimmed,
        parentBranchId: activeBranchId
      })
      setForkTargetMessage(null)
      setBranchTitleInput('')
    } catch (err: unknown) {
      setBranchActionError(err instanceof Error ? err.message : 'Failed to create branch.')
    }
  }

  const handleOpenRenameBranchModal = (branch: ConversationBranchDto): void => {
    setRenameTargetBranch(branch)
    setRenameTitleInput(branch.title)
    setBranchActionError(null)
  }

  const handleSubmitRenameBranch = async (): Promise<void> => {
    if (!renameTargetBranch) return
    const trimmed = renameTitleInput.trim()
    if (!trimmed) {
      setBranchActionError('Branch title cannot be empty.')
      return
    }
    setBranchActionError(null)
    try {
      await renameBranch({
        branchId: renameTargetBranch.id,
        title: trimmed
      })
      setRenameTargetBranch(null)
      setRenameTitleInput('')
    } catch (err: unknown) {
      setBranchActionError(err instanceof Error ? err.message : 'Failed to rename branch.')
    }
  }

  const handleOpenDeleteBranchModal = async (branch: ConversationBranchDto): Promise<void> => {
    setDeleteTargetBranch(branch)
    setDeleteBranchPreview(null)
    setBranchActionError(null)
    setIsLoadingDeletePreview(true)
    try {
      const preview = await getBranchDeletionPreview(branch.id)
      setDeleteBranchPreview(preview)
    } catch (err: unknown) {
      setBranchActionError(
        err instanceof Error ? err.message : 'Failed to load branch deletion preview.'
      )
    } finally {
      setIsLoadingDeletePreview(false)
    }
  }

  const handleConfirmDeleteBranch = async (): Promise<void> => {
    if (!deleteTargetBranch) return
    setBranchActionError(null)
    try {
      await deleteBranch(deleteTargetBranch.id)
      setDeleteTargetBranch(null)
      setDeleteBranchPreview(null)
    } catch (err: unknown) {
      setBranchActionError(err instanceof Error ? err.message : 'Failed to delete branch.')
    }
  }

  // Clear local modal/notice state when canonical conversation changes (Bot switch)
  // Do NOT reset agentTask or turn state here — background Bots keep running!
  const [prevConvId, setPrevConvId] = useState<string | null>(canonicalConversationId)
  if (canonicalConversationId !== prevConvId) {
    setPrevConvId(canonicalConversationId)
    setCitationTarget(null)
    setCitationError(null)
    setCancellationNotice(null)
    setActiveApprovalTarget(null)
    setIsApprovalModalOpen(false)
    setDismissedApprovalId(null)
    setIsClearDialogOpen(false)
    setForkTargetMessage(null)
    setRenameTargetBranch(null)
    setDeleteTargetBranch(null)
    setDeleteBranchPreview(null)
    setBranchActionError(null)
    setShowAllBranchRuns(false)
  }

  const handleSaveResponseAsMemory = useCallback(
    (content: string): void => {
      setTaskSummaryModal({
        isOpen: true,
        content,
        taskTitle: 'Assistant Response'
      })
    },
    [setTaskSummaryModal]
  )

  const handleClearConversation = useCallback(async (): Promise<void> => {
    if (isGenerating || isTaskActive) {
      throw new Error(
        'Cannot clear conversation while generation or an agent task is in progress. Please stop it first.'
      )
    }
    await clearConversation()
    setCitationTarget(null)
    setCitationError(null)
    setCancellationNotice(null)
    if (canonicalConversationId && sessionStore) {
      sessionStore.resetConversationTree(canonicalConversationId)
    } else {
      resetTurn()
      agentTask.reset()
    }
    await agentRuns.refresh()
  }, [
    isGenerating,
    isTaskActive,
    clearConversation,
    canonicalConversationId,
    sessionStore,
    resetTurn,
    agentTask,
    agentRuns
  ])

  const handleStopGeneration = useCallback(async (): Promise<void> => {
    try {
      if (isGenerating) {
        await cancelGeneration()
        setCancellationNotice('Generation stopped.')
        await refreshConversation()
      } else if (isTaskActive && agentTask.activeRunId) {
        await agentTask.cancelTask()
        setCancellationNotice('Agent task stopped.')
        await refreshConversation()
      }
    } catch {
      // Handled safely
    }
  }, [isGenerating, isTaskActive, agentTask, cancelGeneration, refreshConversation])

  const displayedMessages = useMemo(() => {
    if (!pendingUserMessage || pendingUserMessage.conversationId !== canonicalConversationId) {
      return messages
    }
    const lastMsg = messages[messages.length - 1]
    const alreadyPersisted =
      lastMsg &&
      lastMsg.role === 'user' &&
      lastMsg.content.trim() === pendingUserMessage.content.trim() &&
      Math.abs(lastMsg.createdAt - pendingUserMessage.createdAt) < 60_000
    if (alreadyPersisted) {
      return messages
    }
    return [...messages, pendingUserMessage]
  }, [messages, pendingUserMessage, canonicalConversationId])

  const isLastMessageUnansweredUser =
    messages.length > 0 && messages[messages.length - 1].role === 'user'

  const canRetry =
    Boolean(turnError?.retryable) &&
    isLastMessageUnansweredUser &&
    !isGenerating &&
    !isTaskActive &&
    Boolean(bot && bot.status !== 'archived')

  const handleRetry = useCallback(async (): Promise<void> => {
    if (!canRetry) return
    const lastUserMessage = messages[messages.length - 1]
    setCancellationNotice(null)
    try {
      await retryLastUserMessage({ messageId: lastUserMessage.id })
    } catch {
      // Retained in turnError
    }
  }, [canRetry, messages, retryLastUserMessage])

  const handleCitationClick = useCallback(
    async (citation: CitationDto, targetMessageId?: string): Promise<void> => {
      if (!canonicalConversationId) return
      setCitationError(null)

      try {
        if (!window.api?.conversation?.resolveCitation) {
          throw new Error('Citation resolution API is not available.')
        }

        const msg =
          (targetMessageId ? messages.find((m) => m.id === targetMessageId) : undefined) ??
          messages.find((m) =>
            m.metadata?.citations?.some((c) => c.citationNumber === citation.citationNumber)
          )
        if (!msg) {
          throw new Error(`Message containing citation #${citation.citationNumber} not found.`)
        }

        const target = await window.api.conversation.resolveCitation({
          conversationId: canonicalConversationId,
          messageId: msg.id,
          citationNumber: citation.citationNumber
        })
        setCitationTarget(target)
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err)
        setCitationError(
          rawMsg
            .replace(/[a-zA-Z]:\\[^;*?"<>|\r\n\s]+/g, '[REDACTED_PATH]')
            .replace(/(?:^|\s)(?:\/[a-zA-Z0-9_.-]+){2,}/g, ' [REDACTED_PATH]')
        )
      }
    },
    [canonicalConversationId, messages, setCitationError, setCitationTarget]
  )

  // 1. Invalid Identifier validation guard
  if (!isValidKbId || !isValidBotId) {
    return (
      <div className="workspace-tab-panel" data-testid="bot-conversations-invalid-route">
        <div className="section-alert section-alert-error" role="alert">
          <AlertCircle size={20} className="inline-icon text-danger" aria-hidden="true" />
          <div className="alert-body">
            <strong>Invalid Workspace or Bot Identifier</strong>
            <span>
              The specified Knowledge Base ID ({kbId}) or Bot ID ({botId}) is not a valid UUID
              format.
            </span>
            <Link
              to={`/knowledge-bases/${kbId ?? ''}/bots`}
              className="btn btn-secondary btn-sm"
              style={{ marginTop: '8px', alignSelf: 'flex-start' }}
              data-testid="return-to-bots-btn"
            >
              <ArrowLeft size={14} className="inline-icon" aria-hidden="true" />
              Return to Bots
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // 2. Loading Bot State
  if (botLoading) {
    return (
      <div className="section-loading-state" role="status" data-testid="bot-conversations-loading">
        <Loader2 size={24} className="spinner inline-icon text-accent" aria-hidden="true" />
        <span>Loading Bot workspace...</span>
      </div>
    )
  }

  // 3. Bot Not Found or Error State
  if (botError || !bot) {
    return (
      <div className="workspace-tab-panel" data-testid="bot-not-found-state">
        <div className="section-alert section-alert-error" role="alert">
          <AlertCircle size={20} className="inline-icon text-danger" aria-hidden="true" />
          <div className="alert-body">
            <strong>Bot Not Found</strong>
            <span>{botError ?? 'The requested Bot could not be loaded.'}</span>
            <Link
              to={`/knowledge-bases/${kbId}/bots`}
              className="btn btn-secondary btn-sm"
              style={{ marginTop: '8px', alignSelf: 'flex-start' }}
              data-testid="return-to-bots-btn"
            >
              <ArrowLeft size={14} className="inline-icon" aria-hidden="true" />
              Return to Bots
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const isArchived = bot.status === 'archived'

  const handleSendMessage = async (content: string): Promise<void> => {
    setCancellationNotice(null)
    await sendMessage(content)
  }

  const handleDispatchTask = async (
    taskPrompt: string,
    workspaceAccessRequested?: boolean
  ): Promise<void> => {
    setCancellationNotice(null)
    await agentTask.dispatchTask(taskPrompt, workspaceAccessRequested)
  }

  // Construct active or recent session task timeline element
  const activeTaskElement = agentTask.activeRunId ? (
    <div
      style={{
        marginBottom: '16px',
        width: '100%'
      }}
      data-testid="active-task-timeline-container"
    >
      <TaskActivityTimeline
        agentRunId={agentTask.activeRunId}
        status={agentTaskEvents.runStatus ?? agentTask.status}
        iteration={agentTaskEvents.iteration}
        maxIterations={agentTaskEvents.maxIterations}
        toolActivities={agentTaskEvents.toolActivities}
        errorSummary={agentTaskEvents.error?.message ?? agentTask.error}
        onStop={isTaskActive ? () => void agentTask.cancelTask() : undefined}
        onReviewApproval={
          agentTaskEvents.pendingApproval
            ? () => {
                setActiveApprovalTarget({
                  agentRunId: agentTaskEvents.pendingApproval!.agentRunId,
                  approvalRequestId: agentTaskEvents.pendingApproval!.requestId
                })
                setIsApprovalModalOpen(true)
              }
            : undefined
        }
        hasPendingApproval={Boolean(agentTaskEvents.pendingApproval)}
        onSaveAsMemory={
          (agentTaskEvents.runStatus ?? agentTask.status) === 'completed'
            ? () => {
                const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
                setTaskSummaryModal({
                  isOpen: true,
                  content: lastAssistant?.content ?? 'Task completed successfully with findings.',
                  taskTitle: 'Completed Agent Task'
                })
              }
            : undefined
        }
      />
    </div>
  ) : null

  return (
    <div
      className="workspace-tab-panel chat-workspace-panel"
      data-testid="bot-conversations-workspace"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: '520px',
        padding: 0
      }}
    >
      {/* Top Header & Breadcrumbs Bar */}
      <div
        className="chat-workspace-header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 20px',
          borderBottom: '1px solid var(--color-border, #e2e8f0)',
          backgroundColor: 'var(--color-main-bg)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <Link
            to={`/knowledge-bases/${kbId}/bots`}
            className="btn btn-secondary btn-sm"
            data-testid="back-to-bots-link"
            title="Return to Bots list"
          >
            <ArrowLeft size={14} className="inline-icon" aria-hidden="true" />
            <span>Back to Bots</span>
          </Link>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h2
                className="workspace-panel-title"
                data-testid="bot-conversations-title"
                style={{ margin: 0, fontSize: '16px' }}
              >
                {bot.name}
              </h2>
              <span
                className={`status-badge ${isArchived ? 'status-badge-revoked' : 'status-badge-active'}`}
                data-testid="bot-status-badge"
              >
                {isArchived ? 'Archived' : 'Active'}
              </span>
              {!withoutKnowledgeBase &&
                (() => {
                  const effectivePolicy = resolveBotResponsePolicy(bot.responsePolicy)
                  const policyMeta = getBotResponsePolicyMeta(effectivePolicy)
                  return (
                    <span
                      className={`bot-policy-badge policy-${effectivePolicy}`}
                      data-testid="bot-response-policy"
                      title={policyMeta.description}
                    >
                      {policyMeta.label}
                    </span>
                  )
                })()}
            </div>
            <p
              className="workspace-panel-subtitle"
              style={{ margin: '2px 0 0 0', fontSize: '12px' }}
            >
              <span
                className="bot-meta-item"
                data-testid="bot-model"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <Cpu size={12} className="inline-icon" aria-hidden="true" />
                <code className="bot-model-code">{bot.modelId}</code>
              </span>
              {isLocalOllamaBot && (
                <span
                  className="status-badge status-badge-active"
                  data-testid="bot-local-ai-badge"
                  style={{ marginLeft: '6px', fontSize: '10.5px', padding: '1px 6px' }}
                >
                  Local AI · Ollama
                </span>
              )}
              {bot.description ? ` — ${bot.description}` : ''}
            </p>
          </div>
        </div>

        {/* View Switcher: Chat vs Memories */}
        <div
          className="tab-group"
          role="tablist"
          aria-label="Bot workspace views"
          style={{
            display: 'inline-flex',
            backgroundColor: '#f1f5f9',
            padding: '3px',
            borderRadius: '8px',
            gap: '2px'
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'chat'}
            onClick={() => handleSetViewMode('chat')}
            className={`tab-btn ${viewMode === 'chat' ? 'active' : ''}`}
            data-testid="tab-view-chat"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '5px 12px',
              fontSize: '12.5px',
              fontWeight: viewMode === 'chat' ? 600 : 500,
              borderRadius: '6px',
              border: 'none',
              backgroundColor: viewMode === 'chat' ? '#ffffff' : 'transparent',
              color: viewMode === 'chat' ? '#0f172a' : '#64748b',
              boxShadow: viewMode === 'chat' ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
          >
            <MessageSquare size={13} aria-hidden="true" />
            <span>Chat</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'memories'}
            onClick={() => handleSetViewMode('memories')}
            className={`tab-btn ${viewMode === 'memories' ? 'active' : ''}`}
            data-testid="tab-view-memories"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '5px 12px',
              fontSize: '12.5px',
              fontWeight: viewMode === 'memories' ? 600 : 500,
              borderRadius: '6px',
              border: 'none',
              backgroundColor: viewMode === 'memories' ? '#ffffff' : 'transparent',
              color: viewMode === 'memories' ? '#4f46e5' : '#64748b',
              boxShadow: viewMode === 'memories' ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
          >
            <Brain size={13} aria-hidden="true" />
            <span>Memories</span>
          </button>
        </div>
      </div>

      {/* Memory Notification Banner */}
      {memoryNotification && (
        <div
          className="section-alert section-alert-success"
          role="status"
          data-testid="memory-save-success-notification"
          style={{
            margin: '8px 20px 0 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            backgroundColor: '#f0fdf4',
            border: '1px solid #bbf7d0',
            color: '#166534',
            padding: '8px 14px',
            borderRadius: '6px',
            fontSize: '12.5px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle2 size={16} style={{ color: '#16a34a' }} aria-hidden="true" />
            <span>{memoryNotification}</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => handleSetViewMode('memories')}
            data-testid="btn-view-saved-memory"
            style={{ padding: '2px 8px', fontSize: '11px' }}
          >
            View Memories
          </button>
        </div>
      )}

      {/* Archived Notice Banner */}
      {isArchived && (
        <div
          className="section-alert section-alert-info"
          role="status"
          data-testid="bot-archived-notice"
          style={{ margin: '8px 20px 0 20px' }}
        >
          <Bot size={18} className="inline-icon text-muted" aria-hidden="true" />
          <div className="alert-body">
            <strong>Bot is Archived</strong>
            <span>
              This Bot is archived. Restore the Bot from the Bots tab to send new messages or run
              agent tasks.
            </span>
          </div>
        </div>
      )}

      {/* Bot Memories Workspace View */}
      {viewMode === 'memories' && (
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            backgroundColor: 'var(--color-main-bg)'
          }}
          data-testid="bot-memories-view-container"
        >
          <BotMemorySection bot={bot} isArchived={isArchived} />
        </div>
      )}

      {/* Unified Single-Conversation Chat Workspace (Knowledge Base -> Bot -> Persistent Conversation) */}
      <div
        className="chat-workspace-body"
        data-testid="bot-conversations-layout"
        style={{
          display: viewMode === 'chat' ? 'flex' : 'none',
          flex: 1,
          overflow: 'hidden',
          backgroundColor: 'var(--color-main-bg)'
        }}
      >
        <main
          className="chat-main"
          data-testid="conversation-workspace-main"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            backgroundColor: 'var(--color-main-bg)'
          }}
        >
          {conversationLoading && !conversation ? (
            <div
              className="section-loading-state"
              role="status"
              data-testid="conversation-loading"
              style={{ flex: 1 }}
            >
              <Loader2 size={24} className="spinner inline-icon text-accent" aria-hidden="true" />
              <span>Loading conversation history...</span>
            </div>
          ) : conversationError && !conversation ? (
            <div
              style={{ padding: '24px', flex: 1, display: 'flex', alignItems: 'flex-start' }}
              data-testid="conversation-error-container"
            >
              <div
                className="section-alert section-alert-error"
                role="alert"
                data-testid="conversation-error-alert"
                style={{ width: '100%' }}
              >
                <AlertCircle size={20} className="inline-icon text-danger" aria-hidden="true" />
                <div className="alert-body">
                  <strong>Unable to Load Conversation</strong>
                  <span>{conversationError}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void refreshConversation()}
                    disabled={conversationRefreshing}
                    data-testid="retry-load-conversation-btn"
                    style={{ marginTop: '8px', alignSelf: 'flex-start' }}
                  >
                    <RotateCw
                      size={12}
                      className={`inline-icon ${conversationRefreshing ? 'spinner' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Retry</span>
                  </button>
                </div>
              </div>
            </div>
          ) : conversation ? (
            <>
              {/* Unified Persistent Conversation Subheader */}
              <div
                className="chat-header"
                data-testid="conversation-toolbar"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 20px',
                  borderBottom: '1px solid var(--color-border, #e2e8f0)',
                  backgroundColor: 'var(--color-main-bg)'
                }}
              >
                <div>
                  <h3
                    data-testid="selected-conversation-title"
                    style={{
                      margin: 0,
                      fontSize: '14.5px',
                      fontWeight: 600,
                      color: 'var(--color-text-primary, #0f172a)'
                    }}
                  >
                    {conversation.title}
                  </h3>
                  <span
                    className="text-muted"
                    data-testid="messages-count"
                    style={{ fontSize: '11.5px', color: '#64748b' }}
                  >
                    {conversationLoading || conversationRefreshing
                      ? 'Loading messages...'
                      : segments.length > 1
                        ? `${displayedMessages.length} message(s) across ${segments.length} threads`
                        : `${displayedMessages.length} message(s)`}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      void refreshConversation()
                      void agentRuns.refresh()
                    }}
                    disabled={conversationLoading || conversationRefreshing || conversationClearing}
                    data-testid="refresh-messages-btn"
                    title="Refresh messages and agent runs"
                    aria-label="Refresh messages"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                  >
                    <RotateCw
                      size={12}
                      className={`inline-icon ${conversationRefreshing ? 'spinner' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Refresh</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm text-danger"
                    onClick={() => setIsClearDialogOpen(true)}
                    disabled={
                      isArchived ||
                      isGenerating ||
                      isTaskActive ||
                      conversationClearing ||
                      (messages.length === 0 && segments.length <= 1 && branches.length === 0)
                    }
                    data-testid="clear-conversation-btn"
                    title={
                      isGenerating || isTaskActive
                        ? 'Stop active generation before clearing conversation'
                        : isArchived
                          ? 'Restore Bot before clearing conversation'
                          : 'Clear conversation history'
                    }
                    aria-label="Clear Conversation"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                  >
                    <Eraser size={12} className="inline-icon" aria-hidden="true" />
                    <span>Clear Conversation</span>
                  </button>
                </div>
              </div>

              {/* Minimal Conversation Branch Switcher (only prominent once branches exist) */}
              {branches.length > 0 && (
                <div
                  className="conversation-branch-bar"
                  data-testid="conversation-branch-bar"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '8px',
                    padding: '7px 20px',
                    borderBottom: '1px solid var(--color-border, #e2e8f0)',
                    backgroundColor: '#f8fafc',
                    fontSize: '12px'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '6px'
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        color: '#64748b',
                        fontWeight: 500,
                        marginRight: '2px'
                      }}
                    >
                      <GitBranch size={13} aria-hidden="true" />
                      <span>Branch:</span>
                    </span>

                    <button
                      type="button"
                      data-testid="branch-tab-main"
                      onClick={() => void openBranch(null)}
                      disabled={conversationRefreshing || isBranchMutating}
                      style={{
                        padding: '3px 9px',
                        borderRadius: '999px',
                        fontSize: '11.5px',
                        fontWeight: activeBranchId === null ? 600 : 500,
                        border:
                          activeBranchId === null
                            ? '1px solid var(--color-accent, #2563eb)'
                            : '1px solid #cbd5e1',
                        backgroundColor: activeBranchId === null ? '#eff6ff' : '#ffffff',
                        color: activeBranchId === null ? '#1d4ed8' : '#334155',
                        cursor: 'pointer'
                      }}
                    >
                      Main Trunk
                    </button>

                    {orderedBranchItems.map(({ branch, depth }) => {
                      const isActive = branch.id === activeBranchId
                      return (
                        <button
                          key={branch.id}
                          type="button"
                          data-testid={`branch-tab-${branch.id}`}
                          onClick={() => void openBranch(branch.id)}
                          disabled={conversationRefreshing || isBranchMutating}
                          title={
                            branch.parentBranchId
                              ? `Branched from ${branchNameById.get(branch.parentBranchId) ?? 'parent branch'}`
                              : 'Branched from Main Trunk'
                          }
                          style={{
                            padding: '3px 9px',
                            marginLeft: depth > 0 ? `${Math.min(depth, 3) * 8}px` : undefined,
                            borderRadius: '999px',
                            fontSize: '11.5px',
                            fontWeight: isActive ? 600 : 500,
                            border: isActive
                              ? '1px solid var(--color-accent, #2563eb)'
                              : '1px solid #cbd5e1',
                            backgroundColor: isActive ? '#eff6ff' : '#ffffff',
                            color: isActive ? '#1d4ed8' : '#334155',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}
                        >
                          {depth > 0 && (
                            <span aria-hidden="true" style={{ color: '#94a3b8' }}>
                              ↳
                            </span>
                          )}
                          <span>{branch.title}</span>
                        </button>
                      )
                    })}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {activeBranch && (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          data-testid="rename-branch-btn"
                          onClick={() => handleOpenRenameBranchModal(activeBranch)}
                          disabled={isBranchMutating}
                          title={`Rename branch "${activeBranch.title}"`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '11px',
                            padding: '2px 7px'
                          }}
                        >
                          <Pencil size={11} aria-hidden="true" />
                          <span>Rename</span>
                        </button>

                        <button
                          type="button"
                          className="btn btn-ghost btn-xs text-danger"
                          data-testid="delete-branch-btn"
                          onClick={() => void handleOpenDeleteBranchModal(activeBranch)}
                          disabled={isBranchMutating}
                          title={`Delete branch "${activeBranch.title}"`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '11px',
                            padding: '2px 7px'
                          }}
                        >
                          <Trash2 size={11} aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      data-testid="toggle-all-branch-runs-btn"
                      onClick={() => setShowAllBranchRuns((prev) => !prev)}
                      title={
                        showAllBranchRuns
                          ? 'Showing Agent Runs across all branches'
                          : 'Showing Agent Runs for the current branch only'
                      }
                      style={{
                        fontSize: '11px',
                        padding: '2px 7px',
                        borderRadius: '4px',
                        border: '1px solid #cbd5e1',
                        backgroundColor: showAllBranchRuns ? '#eff6ff' : '#ffffff',
                        color: showAllBranchRuns ? '#1d4ed8' : '#475569',
                        cursor: 'pointer'
                      }}
                    >
                      {showAllBranchRuns
                        ? `All branch runs (${agentRuns.runs.length})`
                        : `Branch runs (${agentRuns.runs.length})`}
                    </button>
                  </div>
                </div>
              )}

              {/* Cancellation Notice Banner */}
              {cancellationNotice && (
                <div
                  className="section-alert section-alert-info"
                  role="status"
                  data-testid="cancellation-notice"
                  style={{
                    margin: '8px 20px 0 20px',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                  }}
                >
                  <span>{cancellationNotice}</span>
                  <button
                    type="button"
                    onClick={() => setCancellationNotice(null)}
                    aria-label="Dismiss notice"
                    data-testid="dismiss-cancellation-notice-btn"
                    style={{
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      padding: '2px',
                      display: 'inline-flex',
                      alignItems: 'center'
                    }}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}

              {/* Conversation / Message Error Alert */}
              {conversationError && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  data-testid="messages-error-alert"
                  style={{ margin: '8px 20px 0 20px', fontSize: '12px' }}
                >
                  <span>{conversationError}</span>
                </div>
              )}

              {/* Generation Error Alert with Retry & Local Ollama Recovery Actions */}
              {turnError && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  data-testid="turn-error-alert"
                  style={{
                    margin: '8px 20px 0 20px',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px'
                  }}
                >
                  <div>
                    <span>
                      Generation Error: {turnError.message}
                      {turnError.retryable ? ' (Retryable)' : ''}
                    </span>
                    {ollamaRecoveryNotice && (
                      <div style={{ marginTop: '4px', fontSize: '11.5px', opacity: 0.9 }}>
                        {ollamaRecoveryNotice}
                      </div>
                    )}
                  </div>

                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}
                  >
                    {isLocalOllamaBot &&
                      effectiveLocalRuntimeStatus?.classification === 'installed_stopped' && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          data-testid="chat-start-ollama-btn"
                          disabled={isRecoveringOllama}
                          onClick={() => void handleStartLocalOllama()}
                          style={{ fontSize: '11.5px', padding: '3px 8px' }}
                        >
                          <Play size={12} className="inline-icon" aria-hidden="true" />
                          <span>{isRecoveringOllama ? 'Starting Ollama...' : 'Start Ollama'}</span>
                        </button>
                      )}

                    {isLocalOllamaBot &&
                      effectiveLocalRuntimeStatus?.classification === 'not_installed' && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          data-testid="chat-download-ollama-btn"
                          onClick={() => void handleDownloadOllama()}
                          style={{ fontSize: '11.5px', padding: '3px 8px' }}
                        >
                          <ExternalLink size={12} className="inline-icon" aria-hidden="true" />
                          <span>Download Ollama</span>
                        </button>
                      )}

                    {isLocalOllamaBot && (
                      <>
                        <Link
                          to={`/knowledge-bases/${kbId}/bots`}
                          className="btn btn-secondary btn-sm"
                          data-testid="chat-edit-bot-settings-link"
                          style={{ fontSize: '11.5px', padding: '3px 8px' }}
                        >
                          <Settings size={12} className="inline-icon" aria-hidden="true" />
                          <span>Bot Settings</span>
                        </Link>
                        <Link
                          to="/settings/ollama"
                          className="btn btn-secondary btn-sm"
                          data-testid="chat-open-ollama-settings-link"
                          style={{ fontSize: '11.5px', padding: '3px 8px' }}
                        >
                          <Cpu size={12} className="inline-icon" aria-hidden="true" />
                          <span>Ollama Settings</span>
                        </Link>
                      </>
                    )}

                    {canRetry && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        data-testid="retry-turn-btn"
                        aria-label="Retry generation"
                        onClick={() => void handleRetry()}
                        disabled={isGenerating || isTaskActive || isArchived}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          flexShrink: 0,
                          padding: '3px 8px',
                          fontSize: '11.5px'
                        }}
                      >
                        <RotateCcw size={12} className="inline-icon" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Agent Task Error Alert */}
              {agentTask.error && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  data-testid="agent-task-error-alert"
                  style={{
                    margin: '8px 20px 0 20px',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '10px'
                  }}
                >
                  <span>Agent Task Error: {agentTask.error}</span>
                  {isLocalOllamaBot && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {effectiveLocalRuntimeStatus?.classification === 'installed_stopped' && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          data-testid="agent-start-ollama-btn"
                          disabled={isRecoveringOllama}
                          onClick={() => void handleStartLocalOllama()}
                          style={{ fontSize: '11.5px', padding: '3px 8px' }}
                        >
                          <Play size={12} className="inline-icon" aria-hidden="true" />
                          <span>{isRecoveringOllama ? 'Starting Ollama...' : 'Start Ollama'}</span>
                        </button>
                      )}
                      <Link
                        to={`/knowledge-bases/${kbId}/bots`}
                        className="btn btn-secondary btn-sm"
                        data-testid="agent-edit-bot-settings-link"
                        style={{ fontSize: '11.5px', padding: '3px 8px' }}
                      >
                        <Settings size={12} className="inline-icon" aria-hidden="true" />
                        <span>Bot Settings</span>
                      </Link>
                    </div>
                  )}
                </div>
              )}

              {/* Citation Resolution Error Alert */}
              {citationError && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  data-testid="citation-error-alert"
                  style={{ margin: '8px 20px 0 20px', fontSize: '12px' }}
                >
                  <span>{citationError}</span>
                </div>
              )}

              {/* Scrollable Segment-Aware Message Timeline with Active Agent Task Elements */}
              <ConversationMessageList
                messages={displayedMessages}
                segments={segments}
                isLoading={conversationLoading}
                isGenerating={isGenerating}
                streamingText={streamingText}
                botName={bot.name}
                conversationId={canonicalConversationId}
                isArchived={isArchived}
                onCitationClick={handleCitationClick}
                activeTaskElement={activeTaskElement}
                onSaveAsMemory={handleSaveResponseAsMemory}
                onBranchFromMessage={isArchived ? undefined : handleOpenCreateBranchModal}
              />

              {/* Fixed Bottom Message Composer */}
              <ConversationComposer
                bot={bot}
                modelSupportsTools={modelSupportsTools}
                mode={executionMode}
                onModeChange={setExecutionMode}
                onSend={handleSendMessage}
                onDispatchTask={handleDispatchTask}
                onStop={handleStopGeneration}
                isGenerating={isGenerating}
                isCancelling={isCancelling || agentTask.isCancelling}
                isTaskRunning={isTaskActive}
                disabled={isArchived}
                placeholder={
                  isArchived
                    ? 'Bot is archived — restore bot to send messages'
                    : `Message ${bot.name}... (Enter to send, Shift+Enter for new line)`
                }
              />
            </>
          ) : null}
        </main>
      </div>

      {/* Clear Conversation Confirmation Dialog */}
      <ClearConversationDialog
        isOpen={isClearDialogOpen}
        conversation={conversation}
        botName={bot.name}
        isGenerating={isGenerating}
        isTaskActive={isTaskActive}
        onClose={() => setIsClearDialogOpen(false)}
        onConfirm={async () => {
          await handleClearConversation()
        }}
      />

      {/* Verified Document Preview Modal for Cited Location */}
      {citationTarget && (
        <DocumentPreviewModal
          isOpen={Boolean(citationTarget)}
          sourceId={citationTarget.sourceId}
          knowledgeBaseId={citationTarget.knowledgeBaseId}
          targetChunkId={citationTarget.chunkId}
          targetPageNumber={citationTarget.pageNumber}
          targetHeadingPath={citationTarget.headingPath}
          targetLineRange={citationTarget.lineRange}
          targetLocationLabel={citationTarget.locationLabel}
          citationNumber={citationTarget.citationNumber}
          onClose={() => setCitationTarget(null)}
        />
      )}

      {/* Human-in-the-loop Report Save Approval Modal */}
      {effectiveApprovalTarget && (
        <SaveReportApprovalModal
          isOpen={effectiveApprovalModalOpen}
          agentRunId={effectiveApprovalTarget.agentRunId}
          approvalRequestId={effectiveApprovalTarget.approvalRequestId}
          onClose={() => {
            setDismissedApprovalId(effectiveApprovalTarget.approvalRequestId)
            setActiveApprovalTarget(null)
            setIsApprovalModalOpen(false)
          }}
          onDecisionSubmitted={async () => {
            setDismissedApprovalId(null)
            setActiveApprovalTarget(null)
            setIsApprovalModalOpen(false)
            await agentTaskEvents.refreshState()
            await refreshConversation()
          }}
        />
      )}

      {/* Task Summary / Findings Memory Proposal Modal */}
      <TaskSummaryMemoryProposalModal
        isOpen={taskSummaryModal.isOpen}
        botId={bot.id}
        botName={bot.name}
        defaultContent={taskSummaryModal.content}
        taskTitle={taskSummaryModal.taskTitle}
        onClose={() => setTaskSummaryModal({ isOpen: false, content: '', taskTitle: undefined })}
        onSaveSuccess={() => {
          setMemoryNotification('Task findings saved to Bot Memory.')
          setTimeout(() => setMemoryNotification(null), 4000)
        }}
      />

      {/* Create Conversation Branch Modal */}
      {forkTargetMessage && (
        <div
          className="modal-backdrop"
          role="presentation"
          data-testid="create-branch-dialog-backdrop"
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-branch-dialog-title"
            data-testid="create-branch-dialog"
          >
            <div className="modal-header">
              <div className="modal-title-group">
                <GitBranch size={18} className="modal-title-icon text-accent" aria-hidden="true" />
                <h2 id="create-branch-dialog-title" className="modal-title">
                  Branch Conversation
                </h2>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setForkTargetMessage(null)}
                disabled={isBranchMutating}
                aria-label="Close dialog"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <p style={{ marginBottom: '12px', fontSize: '12.5px', color: '#475569' }}>
                Forking from {activeBranch ? `branch "${activeBranch.title}"` : 'Main Trunk'} at{' '}
                <strong>{forkTargetMessage.role === 'user' ? 'User message' : bot.name}</strong>:
              </p>
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: '6px',
                  backgroundColor: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  fontSize: '12px',
                  color: '#334155',
                  marginBottom: '14px',
                  maxHeight: '84px',
                  overflow: 'hidden'
                }}
              >
                {forkTargetMessage.content.slice(0, 180)}
                {forkTargetMessage.content.length > 180 ? '...' : ''}
              </div>
              <label
                htmlFor="branch-title-input"
                style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}
              >
                Branch Title
              </label>
              <input
                id="branch-title-input"
                type="text"
                data-testid="create-branch-title-input"
                className="form-input"
                value={branchTitleInput}
                onChange={(e) => setBranchTitleInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleSubmitCreateBranch()
                  }
                }}
                placeholder="e.g., Local SQLite Exploration"
                disabled={isBranchMutating}
                autoFocus
                style={{ width: '100%' }}
              />
              {branchActionError && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  style={{ marginTop: '10px', fontSize: '12px' }}
                >
                  <span>{branchActionError}</span>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setForkTargetMessage(null)}
                disabled={isBranchMutating}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="confirm-create-branch-btn"
                onClick={() => void handleSubmitCreateBranch()}
                disabled={isBranchMutating || branchTitleInput.trim().length === 0}
              >
                {isBranchMutating ? 'Creating...' : 'Create Branch'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Conversation Branch Modal */}
      {renameTargetBranch && (
        <div
          className="modal-backdrop"
          role="presentation"
          data-testid="rename-branch-dialog-backdrop"
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-branch-dialog-title"
            data-testid="rename-branch-dialog"
          >
            <div className="modal-header">
              <div className="modal-title-group">
                <Pencil size={18} className="modal-title-icon text-accent" aria-hidden="true" />
                <h2 id="rename-branch-dialog-title" className="modal-title">
                  Rename Branch
                </h2>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setRenameTargetBranch(null)}
                disabled={isBranchMutating}
                aria-label="Close dialog"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <label
                htmlFor="rename-branch-title-input"
                style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}
              >
                New Branch Title
              </label>
              <input
                id="rename-branch-title-input"
                type="text"
                data-testid="rename-branch-title-input"
                className="form-input"
                value={renameTitleInput}
                onChange={(e) => setRenameTitleInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleSubmitRenameBranch()
                  }
                }}
                disabled={isBranchMutating}
                autoFocus
                style={{ width: '100%' }}
              />
              {branchActionError && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  style={{ marginTop: '10px', fontSize: '12px' }}
                >
                  <span>{branchActionError}</span>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setRenameTargetBranch(null)}
                disabled={isBranchMutating}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="confirm-rename-branch-btn"
                onClick={() => void handleSubmitRenameBranch()}
                disabled={isBranchMutating || renameTitleInput.trim().length === 0}
              >
                {isBranchMutating ? 'Saving...' : 'Save Title'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Conversation Branch Modal (with Cascade Preview) */}
      {deleteTargetBranch && (
        <div
          className="modal-backdrop"
          role="presentation"
          data-testid="delete-branch-dialog-backdrop"
        >
          <div
            className="modal-dialog modal-dialog-danger"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-branch-dialog-title"
            data-testid="delete-branch-dialog"
          >
            <div className="modal-header">
              <div className="modal-title-group">
                <Trash2 size={18} className="modal-title-icon text-danger" aria-hidden="true" />
                <h2 id="delete-branch-dialog-title" className="modal-title">
                  Delete Branch
                </h2>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setDeleteTargetBranch(null)}
                disabled={isBranchMutating}
                aria-label="Close dialog"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <p style={{ marginBottom: '12px' }}>
                Are you sure you want to delete branch{' '}
                <strong data-testid="delete-branch-target-title">{deleteTargetBranch.title}</strong>
                ? Main Trunk and ancestor fork messages will remain preserved.
              </p>

              {isLoadingDeletePreview && (
                <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '10px' }}>
                  Checking branch descendants and messages...
                </div>
              )}

              {deleteBranchPreview && (
                <div
                  className="deletion-preview-card"
                  data-testid="delete-branch-preview-summary"
                  style={{
                    padding: '10px 12px',
                    backgroundColor: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '6px',
                    fontSize: '12px',
                    marginBottom: '10px'
                  }}
                >
                  <ul style={{ margin: 0, paddingLeft: '18px', color: '#475569' }}>
                    <li>
                      Branches removed: <strong>{deleteBranchPreview.totalBranchCount}</strong>
                    </li>
                    {deleteBranchPreview.descendantBranchCount > 0 && (
                      <li>
                        Nested descendant branches removed:{' '}
                        <strong>{deleteBranchPreview.descendantBranchCount}</strong>
                      </li>
                    )}
                    <li>
                      Branch-owned messages removed:{' '}
                      <strong>{deleteBranchPreview.branchMessageCount}</strong>
                    </li>
                  </ul>
                </div>
              )}

              {deleteBranchPreview?.isBlocked && deleteBranchPreview.blockReason && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  data-testid="delete-branch-blocked-warning"
                  style={{ marginBottom: '10px', fontSize: '12px' }}
                >
                  <AlertTriangle size={16} className="inline-icon" aria-hidden="true" />
                  <span>{deleteBranchPreview.blockReason}</span>
                </div>
              )}

              {branchActionError && (
                <div
                  className="section-alert section-alert-error"
                  role="alert"
                  style={{ fontSize: '12px' }}
                >
                  <span>{branchActionError}</span>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setDeleteTargetBranch(null)}
                disabled={isBranchMutating}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="confirm-delete-branch-btn"
                onClick={() => void handleConfirmDeleteBranch()}
                disabled={
                  isBranchMutating ||
                  isLoadingDeletePreview ||
                  Boolean(deleteBranchPreview?.isBlocked)
                }
              >
                {isBranchMutating ? 'Deleting...' : 'Delete Branch'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
