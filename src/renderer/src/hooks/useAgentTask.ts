import { useState, useEffect, useCallback, useRef } from 'react'
import type { AgentRunDto, AgentRunStatus, DispatchAgentTaskResponse } from '../../../shared/agents'
import {
  BotSessionStore,
  toConversationSessionKey,
  useBotSessionStore,
  useConversationSessionSnapshot
} from '../contexts/BotSessionContext'

export interface UseAgentTaskOptions {
  readonly botId?: string | null
  readonly conversationId?: string | null
  readonly branchId?: string | null
  readonly onTaskAccepted?: (response: DispatchAgentTaskResponse) => void
  readonly onTaskCompleted?: (agentRunId: string) => void
  readonly onTaskCancelled?: (agentRunId: string) => void
  readonly onTaskFailed?: (agentRunId: string, error: string) => void
}

export interface UseAgentTaskState {
  readonly activeRunId: string | null
  readonly status: AgentRunStatus | 'idle'
  readonly isDispatching: boolean
  readonly isCancelling: boolean
  readonly error: string | null
  readonly dispatchTask: (
    taskPrompt: string,
    workspaceAccessRequested?: boolean
  ) => Promise<DispatchAgentTaskResponse | null>
  readonly cancelTask: (agentRunId?: string) => Promise<boolean>
  readonly attachRun: (run: AgentRunDto) => void
  readonly reset: () => void
  readonly setStatus: (status: AgentRunStatus | 'idle') => void
  readonly clearError: () => void
}

/**
 * Custom React hook for dispatching and managing active agent tasks.
 * Delegates execution and live event tracking to BotSessionStore so tasks keep
 * running in the background across Bot switches and route changes.
 */
export function useAgentTask(options?: UseAgentTaskOptions): UseAgentTaskState {
  const botId = options?.botId ?? null
  const conversationId = options?.conversationId ?? null
  const branchIdOption = options?.branchId
  const sessionKey = toConversationSessionKey(conversationId, branchIdOption) || null
  const onTaskAccepted = options?.onTaskAccepted
  const onTaskCompleted = options?.onTaskCompleted
  const onTaskCancelled = options?.onTaskCancelled
  const onTaskFailed = options?.onTaskFailed

  const ctxStore = useBotSessionStore()
  const [fallbackStore] = useState<BotSessionStore | null>(() =>
    ctxStore ? null : new BotSessionStore()
  )
  const store = ctxStore ?? fallbackStore!

  const snapshot = useConversationSessionSnapshot(conversationId, store, branchIdOption)
  const agent = snapshot.agent

  // Local pre-flight error for missing botId / conversationId when store has no conversation key
  const [localError, setLocalError] = useState<string | null>(null)
  const [prevConvId, setPrevConvId] = useState<string | null>(sessionKey)
  if (sessionKey !== prevConvId) {
    setPrevConvId(sessionKey)
    setLocalError(null)
  }

  const mountedRef = useRef<boolean>(true)
  const activeConvIdRef = useRef<string | null>(conversationId)
  const activeBranchIdRef = useRef<string | null | undefined>(branchIdOption)
  const activeSessionKeyRef = useRef<string | null>(sessionKey)
  const onAcceptedRef = useRef(onTaskAccepted)
  const onCompletedRef = useRef(onTaskCompleted)
  const onCancelledRef = useRef(onTaskCancelled)
  const onFailedRef = useRef(onTaskFailed)
  const handledCompletionByConvRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    activeConvIdRef.current = conversationId
    activeBranchIdRef.current = branchIdOption
    activeSessionKeyRef.current = sessionKey
    if (sessionKey && !handledCompletionByConvRef.current.has(sessionKey)) {
      handledCompletionByConvRef.current.set(
        sessionKey,
        store.getConversationSnapshot(sessionKey).agent.completionVersion
      )
    }
  }, [conversationId, branchIdOption, sessionKey, store])

  useEffect(() => {
    onAcceptedRef.current = onTaskAccepted
  }, [onTaskAccepted])

  useEffect(() => {
    onCompletedRef.current = onTaskCompleted
  }, [onTaskCompleted])

  useEffect(() => {
    onCancelledRef.current = onTaskCancelled
  }, [onTaskCancelled])

  useEffect(() => {
    onFailedRef.current = onTaskFailed
  }, [onTaskFailed])

  useEffect(() => {
    mountedRef.current = true
    if (!ctxStore && fallbackStore) {
      fallbackStore.activate()
    }
    return () => {
      mountedRef.current = false
      if (!ctxStore && fallbackStore) {
        fallbackStore.dispose()
      }
    }
  }, [ctxStore, fallbackStore])

  // Deliver terminal lifecycle callbacks while this conversation is actively viewed
  useEffect(() => {
    if (!sessionKey || !agent.activeRunId) return
    const handled = handledCompletionByConvRef.current.get(sessionKey) ?? 0
    if (agent.completionVersion <= handled) {
      return
    }
    handledCompletionByConvRef.current.set(sessionKey, agent.completionVersion)

    if (agent.lastTerminalStatus === 'completed') {
      onCompletedRef.current?.(agent.activeRunId)
    } else if (agent.lastTerminalStatus === 'cancelled') {
      onCancelledRef.current?.(agent.activeRunId)
    } else if (agent.lastTerminalStatus === 'failed') {
      onFailedRef.current?.(
        agent.activeRunId,
        agent.lastTerminalReason ?? agent.streamError?.message ?? 'Agent task failed.'
      )
    }
  }, [
    sessionKey,
    agent.activeRunId,
    agent.completionVersion,
    agent.lastTerminalStatus,
    agent.lastTerminalReason,
    agent.streamError?.message
  ])

  const reset = useCallback((): void => {
    setLocalError(null)
    const convId = activeConvIdRef.current
    const currentKey = activeSessionKeyRef.current
    if (convId && currentKey) {
      store.resetAgentTask(convId, activeBranchIdRef.current)
      handledCompletionByConvRef.current.set(
        currentKey,
        store.getConversationSnapshot(currentKey).agent.completionVersion
      )
    }
  }, [store])

  const setStatus = useCallback(
    (nextStatus: AgentRunStatus | 'idle'): void => {
      store.setAgentTaskStatus(activeConvIdRef.current, nextStatus, activeBranchIdRef.current)
    },
    [store]
  )

  const clearError = useCallback((): void => {
    setLocalError(null)
    store.clearAgentError(activeConvIdRef.current, activeBranchIdRef.current)
  }, [store])

  const attachRun = useCallback(
    (run: AgentRunDto): void => {
      if (!conversationId || !botId) return
      store.attachAgentRun(conversationId, botId, run)
    },
    [conversationId, botId, store]
  )

  const dispatchTask = useCallback(
    async (
      taskPrompt: string,
      workspaceAccessRequested = false
    ): Promise<DispatchAgentTaskResponse | null> => {
      setLocalError(null)
      if (!botId) {
        setLocalError('No active Bot selected to execute agent task.')
        return null
      }
      if (!conversationId || !sessionKey) {
        setLocalError('No active conversation selected to dispatch task.')
        return null
      }

      const targetKey = sessionKey
      const response = await store.dispatchTask({
        botId,
        conversationId,
        ...(branchIdOption !== undefined ? { branchId: branchIdOption } : {}),
        taskPrompt,
        workspaceAccessRequested
      })

      if (response?.accepted && mountedRef.current && activeSessionKeyRef.current === targetKey) {
        onAcceptedRef.current?.(response)
      }

      return response
    },
    [botId, conversationId, branchIdOption, sessionKey, store]
  )

  const cancelTask = useCallback(
    async (targetRunId?: string): Promise<boolean> => {
      setLocalError(null)
      const targetConvId = activeConvIdRef.current
      const targetKey = activeSessionKeyRef.current
      const targetBranchId = activeBranchIdRef.current
      const runIdToCancel =
        targetRunId ??
        (targetKey ? store.getConversationSnapshot(targetKey).agent.activeRunId : null)

      const cancelled = await store.cancelTask(targetConvId, targetRunId, targetBranchId)
      if (
        cancelled &&
        runIdToCancel &&
        targetKey &&
        mountedRef.current &&
        activeSessionKeyRef.current === targetKey
      ) {
        handledCompletionByConvRef.current.set(
          targetKey,
          store.getConversationSnapshot(targetKey).agent.completionVersion
        )
        onCancelledRef.current?.(runIdToCancel)
      }
      return cancelled
    },
    [store]
  )

  return {
    activeRunId: agent.activeRunId,
    status: agent.status,
    isDispatching: agent.isDispatching,
    isCancelling: agent.isCancelling,
    error: localError ?? agent.error,
    dispatchTask,
    cancelTask,
    attachRun,
    reset,
    setStatus,
    clearError
  }
}
