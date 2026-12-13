import { useState, useEffect, useCallback, useRef } from 'react'
import {
  type ConversationDto,
  type ConversationSegmentDto,
  type ConversationBranchDto,
  type MessageDto,
  type ClearConversationResultDto,
  type DeleteBranchPreviewDto,
  type DeleteBranchResultDto,
  type ConversationApi,
  ConversationBridgeError,
  orderMessagesRespectingSegments
} from '../../../shared/conversations'

export interface UseBotConversationOptions {
  readonly botId?: string | null
  readonly enabled?: boolean
  readonly api?: ConversationApi
}

export interface UseBotConversationState {
  readonly conversation: ConversationDto | null
  readonly segments: readonly ConversationSegmentDto[]
  readonly branches: readonly ConversationBranchDto[]
  readonly activeBranchId: string | null
  readonly activeBranch: ConversationBranchDto | null
  readonly messages: readonly MessageDto[]
  readonly isLoading: boolean
  readonly isRefreshing: boolean
  readonly isClearing: boolean
  readonly isBranchMutating: boolean
  readonly error: string | null
  readonly refresh: () => Promise<void>
  readonly clearConversation: () => Promise<ClearConversationResultDto | null>
  readonly openBranch: (branchId: string | null) => Promise<void>
  readonly createBranch: (input: {
    forkMessageId: string
    title: string
    parentBranchId?: string | null
  }) => Promise<ConversationBranchDto>
  readonly renameBranch: (input: {
    branchId: string
    title: string
  }) => Promise<ConversationBranchDto>
  readonly getBranchDeletionPreview: (branchId: string) => Promise<DeleteBranchPreviewDto>
  readonly deleteBranch: (branchId: string) => Promise<DeleteBranchResultDto>
  readonly appendMessage: (message: MessageDto) => void
  readonly appendMessages: (messages: readonly MessageDto[]) => void
  readonly clearError: () => void
}

function sanitizeConversationError(err: unknown): string {
  const rawMsg =
    err instanceof ConversationBridgeError
      ? err.message
      : err instanceof Error
        ? err.message
        : String(err)
  return rawMsg
    .replace(/[a-zA-Z]:\\[^;*?"<>|\r\n\s]+/g, '[REDACTED_PATH]')
    .replace(/(?:^|\s)(?:\/[a-zA-Z0-9_.-]+){2,}/g, ' [REDACTED_PATH]')
    .replace(
      /(xai-|sk-or-v1-|sk-or-|sk-proj-|sk-ant-|AIzaSy|gsk_|pplx-|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi,
      '[REDACTED_KEY]'
    )
    .replace(
      /cred_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '[REDACTED_REF]'
    )
}

/**
 * Custom React hook managing the single canonical persistent conversation,
 * historical segments, and ordered message timeline for a selected Bot.
 *
 * Security & Lifecycle Invariants:
 * - Strictly opens existing canonical conversations by Bot ID (never creates arbitrary conversations).
 * - Never supplies knowledgeBaseId independently (enforced by Main-process session context).
 * - Prevents stale asynchronous responses from older Bot switches overwriting active state.
 */
export function useBotConversation(options?: UseBotConversationOptions): UseBotConversationState {
  const botId = options?.botId ?? null
  const enabled = options?.enabled ?? true
  const apiOption = options?.api

  const [conversation, setConversation] = useState<ConversationDto | null>(null)
  const [segments, setSegments] = useState<readonly ConversationSegmentDto[]>([])
  const [branches, setBranches] = useState<readonly ConversationBranchDto[]>([])
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null)
  const [messages, setMessages] = useState<readonly MessageDto[]>([])
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(botId && enabled))
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false)
  const [isClearing, setIsClearing] = useState<boolean>(false)
  const [isBranchMutating, setIsBranchMutating] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)

  const [prevKey, setPrevKey] = useState<string>(`${botId ?? ''}::${String(enabled)}`)
  const currentKey = `${botId ?? ''}::${String(enabled)}`
  if (currentKey !== prevKey) {
    setPrevKey(currentKey)
    setConversation(null)
    setSegments([])
    setBranches([])
    setActiveBranchId(null)
    setMessages([])
    setIsLoading(Boolean(botId && enabled))
    setIsRefreshing(false)
    setIsClearing(false)
    setIsBranchMutating(false)
    setError(null)
  }

  const mountedRef = useRef<boolean>(true)
  const requestIdRef = useRef<number>(0)
  const activeBotIdRef = useRef<string | null>(botId)
  const activeConversationIdRef = useRef<string | null>(conversation?.id ?? null)
  const activeBranchIdRef = useRef<string | null>(activeBranchId)
  const segmentsRef = useRef<readonly ConversationSegmentDto[]>(segments)

  useEffect(() => {
    activeBotIdRef.current = botId
  }, [botId])

  useEffect(() => {
    activeConversationIdRef.current = conversation?.id ?? null
  }, [conversation?.id])

  useEffect(() => {
    activeBranchIdRef.current = activeBranchId
  }, [activeBranchId])

  useEffect(() => {
    segmentsRef.current = segments
  }, [segments])

  const getEffectiveApi = useCallback((): ConversationApi => {
    if (apiOption) {
      return apiOption
    }
    if (typeof window !== 'undefined' && window.api?.conversation) {
      return window.api.conversation
    }
    if (typeof window !== 'undefined' && window.api?.conversations) {
      return window.api.conversations
    }
    throw new ConversationBridgeError(
      'Conversation API is not available in window.api.conversation',
      'API_UNAVAILABLE'
    )
  }, [apiOption])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Fetch canonical conversation workspace when botId or enabled changes
  useEffect(() => {
    if (!enabled || !botId) {
      return
    }

    let isCurrent = true
    const currentReq = ++requestIdRef.current
    const requestedBotId = botId

    const loadBotConversation = async (): Promise<void> => {
      try {
        const api = getEffectiveApi()
        const data = await api.getConversationForBot({ botId: requestedBotId })

        if (
          !isCurrent ||
          !mountedRef.current ||
          currentReq !== requestIdRef.current ||
          activeBotIdRef.current !== requestedBotId
        ) {
          return
        }

        if (!data || !data.conversation || data.conversation.botId !== requestedBotId) {
          setConversation(null)
          setSegments([])
          setMessages([])
          setError('Canonical conversation could not be loaded for this Bot.')
          return
        }

        const orderedSegments = [...(data.segments ?? [])].sort(
          (a, b) =>
            a.segmentOrder - b.segmentOrder || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
        )
        const orderedMessages = orderMessagesRespectingSegments(
          data.messages ?? [],
          orderedSegments
        )

        setConversation(data.conversation)
        setSegments(orderedSegments)
        setBranches(data.branches ?? [])
        setActiveBranchId(null)
        activeBranchIdRef.current = null
        setMessages(orderedMessages)
        setError(null)
      } catch (err) {
        if (
          isCurrent &&
          mountedRef.current &&
          currentReq === requestIdRef.current &&
          activeBotIdRef.current === requestedBotId
        ) {
          setConversation(null)
          setSegments([])
          setMessages([])
          setError(sanitizeConversationError(err))
        }
      } finally {
        if (
          isCurrent &&
          mountedRef.current &&
          currentReq === requestIdRef.current &&
          activeBotIdRef.current === requestedBotId
        ) {
          setIsLoading(false)
        }
      }
    }

    void loadBotConversation()

    return () => {
      isCurrent = false
    }
  }, [botId, enabled, getEffectiveApi])

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled || !botId) {
      return
    }

    const requestedBotId = botId
    const targetBranchId = activeBranchIdRef.current
    const targetConvId = activeConversationIdRef.current
    const currentReq = ++requestIdRef.current
    setIsRefreshing(true)
    setError(null)

    try {
      const api = getEffectiveApi()
      if (targetBranchId && targetConvId && typeof api.openBranch === 'function') {
        const workspace = await api.openBranch({
          conversationId: targetConvId,
          branchId: targetBranchId
        })
        if (
          !mountedRef.current ||
          currentReq !== requestIdRef.current ||
          activeBotIdRef.current !== requestedBotId
        ) {
          return
        }
        setConversation(workspace.conversation)
        setBranches(workspace.branches ?? [])
        setActiveBranchId(workspace.activeBranch?.id ?? null)
        activeBranchIdRef.current = workspace.activeBranch?.id ?? null
        setMessages([...workspace.messages])
        setError(null)
        return
      }

      const data = await api.getConversationForBot({ botId: requestedBotId })

      if (
        !mountedRef.current ||
        currentReq !== requestIdRef.current ||
        activeBotIdRef.current !== requestedBotId
      ) {
        return
      }

      if (!data || !data.conversation || data.conversation.botId !== requestedBotId) {
        setError('Canonical conversation could not be loaded for this Bot.')
        return
      }

      const orderedSegments = [...(data.segments ?? [])].sort(
        (a, b) =>
          a.segmentOrder - b.segmentOrder || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
      )
      const orderedMessages = orderMessagesRespectingSegments(data.messages ?? [], orderedSegments)

      setConversation(data.conversation)
      setSegments(orderedSegments)
      setBranches(data.branches ?? [])
      setMessages(orderedMessages)
      setError(null)
    } catch (err) {
      if (
        mountedRef.current &&
        currentReq === requestIdRef.current &&
        activeBotIdRef.current === requestedBotId
      ) {
        setError(sanitizeConversationError(err))
      }
    } finally {
      if (
        mountedRef.current &&
        currentReq === requestIdRef.current &&
        activeBotIdRef.current === requestedBotId
      ) {
        setIsRefreshing(false)
        setIsLoading(false)
      }
    }
  }, [botId, enabled, getEffectiveApi])

  const clearConversation = useCallback(async (): Promise<ClearConversationResultDto | null> => {
    const targetConvId = conversation?.id
    const targetBotId = botId
    if (!targetConvId || !targetBotId) {
      throw new ConversationBridgeError(
        'Cannot clear conversation without an active Bot conversation.',
        'NO_CONVERSATION'
      )
    }

    const currentReq = ++requestIdRef.current
    setIsClearing(true)

    try {
      const api = getEffectiveApi()
      const result = await api.clearConversation({ conversationId: targetConvId })

      if (
        !mountedRef.current ||
        currentReq !== requestIdRef.current ||
        activeBotIdRef.current !== targetBotId ||
        activeConversationIdRef.current !== targetConvId
      ) {
        return null
      }

      setConversation(result.conversation)
      setSegments(result.activeSegment ? [result.activeSegment] : [])
      setBranches([])
      setActiveBranchId(null)
      activeBranchIdRef.current = null
      setMessages([])
      setError(null)
      return result
    } catch (err) {
      const sanitized = sanitizeConversationError(err)
      if (
        mountedRef.current &&
        currentReq === requestIdRef.current &&
        activeBotIdRef.current === targetBotId
      ) {
        setError(sanitized)
      }
      throw err
    } finally {
      if (
        mountedRef.current &&
        currentReq === requestIdRef.current &&
        activeBotIdRef.current === targetBotId
      ) {
        setIsClearing(false)
      }
    }
  }, [botId, conversation?.id, getEffectiveApi])

  const appendMessages = useCallback((incoming: readonly MessageDto[]): void => {
    const activeConvId = activeConversationIdRef.current
    if (!mountedRef.current || !activeConvId || incoming.length === 0) {
      return
    }
    const validIncoming = incoming.filter(
      (m) =>
        m.conversationId === activeConvId &&
        (m.branchId ?? null) === (activeBranchIdRef.current ?? null)
    )
    if (validIncoming.length === 0) {
      return
    }
    setMessages((prev) => {
      const seenIds = new Set(prev.map((m) => m.id))
      const toAdd = validIncoming.filter((m) => {
        if (seenIds.has(m.id)) return false
        seenIds.add(m.id)
        return true
      })
      if (toAdd.length === 0) {
        return prev
      }
      if (activeBranchIdRef.current !== null) {
        return [...prev, ...toAdd]
      }
      return orderMessagesRespectingSegments([...prev, ...toAdd], segmentsRef.current)
    })
  }, [])

  const openBranch = useCallback(
    async (branchId: string | null): Promise<void> => {
      const targetConvId = activeConversationIdRef.current
      const targetBotId = activeBotIdRef.current
      if (!targetConvId || !targetBotId) {
        throw new ConversationBridgeError(
          'Cannot switch branch without an active conversation.',
          'NO_CONVERSATION'
        )
      }

      const currentReq = ++requestIdRef.current
      setIsRefreshing(true)
      setError(null)

      try {
        const api = getEffectiveApi()
        if (!api.openBranch) {
          throw new ConversationBridgeError('Branch API is not available.', 'API_UNAVAILABLE')
        }
        const workspace = await api.openBranch({ conversationId: targetConvId, branchId })
        if (
          !mountedRef.current ||
          currentReq !== requestIdRef.current ||
          activeBotIdRef.current !== targetBotId ||
          activeConversationIdRef.current !== targetConvId
        ) {
          return
        }
        setConversation(workspace.conversation)
        setBranches(workspace.branches ?? [])
        const resolvedId = workspace.activeBranch?.id ?? null
        setActiveBranchId(resolvedId)
        activeBranchIdRef.current = resolvedId
        setMessages([...workspace.messages])
      } catch (err) {
        if (
          mountedRef.current &&
          currentReq === requestIdRef.current &&
          activeBotIdRef.current === targetBotId
        ) {
          setError(sanitizeConversationError(err))
        }
        throw err
      } finally {
        if (
          mountedRef.current &&
          currentReq === requestIdRef.current &&
          activeBotIdRef.current === targetBotId
        ) {
          setIsRefreshing(false)
        }
      }
    },
    [getEffectiveApi]
  )

  const createBranch = useCallback(
    async (input: {
      forkMessageId: string
      title: string
      parentBranchId?: string | null
    }): Promise<ConversationBranchDto> => {
      const targetConvId = activeConversationIdRef.current
      const targetBotId = activeBotIdRef.current
      if (!targetConvId || !targetBotId) {
        throw new ConversationBridgeError(
          'Cannot create branch without an active conversation.',
          'NO_CONVERSATION'
        )
      }
      setIsBranchMutating(true)
      setError(null)
      try {
        const api = getEffectiveApi()
        if (!api.createBranch) {
          throw new ConversationBridgeError('Branch API is not available.', 'API_UNAVAILABLE')
        }
        const parentBranchId =
          input.parentBranchId !== undefined ? input.parentBranchId : activeBranchIdRef.current
        const created = await api.createBranch({
          conversationId: targetConvId,
          parentBranchId,
          forkMessageId: input.forkMessageId,
          title: input.title
        })
        await openBranch(created.id)
        return created
      } finally {
        if (mountedRef.current) {
          setIsBranchMutating(false)
        }
      }
    },
    [getEffectiveApi, openBranch]
  )

  const renameBranch = useCallback(
    async (input: { branchId: string; title: string }): Promise<ConversationBranchDto> => {
      const targetConvId = activeConversationIdRef.current
      if (!targetConvId) {
        throw new ConversationBridgeError(
          'Cannot rename branch without an active conversation.',
          'NO_CONVERSATION'
        )
      }
      setIsBranchMutating(true)
      setError(null)
      try {
        const api = getEffectiveApi()
        if (!api.renameBranch) {
          throw new ConversationBridgeError('Branch API is not available.', 'API_UNAVAILABLE')
        }
        const updated = await api.renameBranch({
          conversationId: targetConvId,
          branchId: input.branchId,
          title: input.title
        })
        if (mountedRef.current && activeConversationIdRef.current === targetConvId) {
          setBranches((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
        }
        return updated
      } finally {
        if (mountedRef.current) {
          setIsBranchMutating(false)
        }
      }
    },
    [getEffectiveApi]
  )

  const getBranchDeletionPreview = useCallback(
    async (branchId: string): Promise<DeleteBranchPreviewDto> => {
      const targetConvId = activeConversationIdRef.current
      if (!targetConvId) {
        throw new ConversationBridgeError(
          'Cannot inspect branch deletion without an active conversation.',
          'NO_CONVERSATION'
        )
      }
      const api = getEffectiveApi()
      if (!api.getBranchDeletionPreview) {
        throw new ConversationBridgeError('Branch API is not available.', 'API_UNAVAILABLE')
      }
      return api.getBranchDeletionPreview({ conversationId: targetConvId, branchId })
    },
    [getEffectiveApi]
  )

  const deleteBranch = useCallback(
    async (branchId: string): Promise<DeleteBranchResultDto> => {
      const targetConvId = activeConversationIdRef.current
      if (!targetConvId) {
        throw new ConversationBridgeError(
          'Cannot delete branch without an active conversation.',
          'NO_CONVERSATION'
        )
      }
      setIsBranchMutating(true)
      setError(null)
      try {
        const api = getEffectiveApi()
        if (!api.deleteBranch) {
          throw new ConversationBridgeError('Branch API is not available.', 'API_UNAVAILABLE')
        }
        const deletedParent = branches.find((b) => b.id === branchId)?.parentBranchId ?? null
        const result = await api.deleteBranch({
          conversationId: targetConvId,
          branchId
        })
        if (mountedRef.current && activeConversationIdRef.current === targetConvId) {
          const deletedSet = new Set(result.deletedBranchIds)
          const wasActiveDeleted = Boolean(
            activeBranchIdRef.current && deletedSet.has(activeBranchIdRef.current)
          )
          const nextBranchId = wasActiveDeleted ? deletedParent : activeBranchIdRef.current
          await openBranch(nextBranchId)
        }
        return result
      } finally {
        if (mountedRef.current) {
          setIsBranchMutating(false)
        }
      }
    },
    [getEffectiveApi, branches, openBranch]
  )

  const appendMessage = useCallback(
    (message: MessageDto): void => {
      appendMessages([message])
    },
    [appendMessages]
  )

  const clearError = useCallback((): void => {
    setError(null)
  }, [])

  const activeBranch =
    activeBranchId !== null ? (branches.find((b) => b.id === activeBranchId) ?? null) : null

  return {
    conversation,
    segments,
    branches,
    activeBranchId,
    activeBranch,
    messages,
    isLoading,
    isRefreshing,
    isClearing,
    isBranchMutating,
    error,
    refresh,
    clearConversation,
    openBranch,
    createBranch,
    renameBranch,
    getBranchDeletionPreview,
    deleteBranch,
    appendMessage,
    appendMessages,
    clearError
  }
}
