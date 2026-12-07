import { useState, useEffect, useCallback, useRef } from 'react'
import type {
  AgentRunDto,
  AgentRunStatus,
  DispatchAgentTaskResponse
} from '../../../shared/agents'
import {
  BotSessionStore,
  useBotSessionStore,
  useConversationSessionSnapshot
} from '../contexts/BotSessionContext'

export interface UseAgentTaskOptions {
  readonly botId?: string | null
  readonly conversationId?: string | null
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
  const onTaskAccepted = options?.onTaskAccepted
  const onTaskCompleted = options?.onTaskCompleted
  const onTaskCancelled = options?.onTaskCancelled
  const onTaskFailed = options?.onTaskFailed

  const ctxStore = useBotSessionStore()
  const [fallbackStore] = useState<BotSessionStore | null>(() =>
    ctxStore ? null : new BotSessionStore()
  )
  const store = ctxStore ?? fallbackStore!

  const snapshot = useConversationSessionSnapshot(conversationId, store)
  const agent = snapshot.agent

  // Local pre-flight error for missing botId / conversationId when store has no conversation key
  const [localError, setLocalError] = useState<string | null>(null)
  const [prevConvId, setPrevConvId] = useState<string | null>(conversationId)
  if (conversationId !== prevConvId) {
    setPrevConvId(conversationId)
    setLocalError(null)
  }

  const mountedRef = useRef<boolean>(true)
  const activeConvIdRef = useRef<string | null>(conversationId)
  const onAcceptedRef = useRef(onTaskAccepted)
  const onCompletedRef = useRef(onTaskCompleted)
  const onCancelledRef = useRef(onTaskCancelled)
  const onFailedRef = useRef(onTaskFailed)
  const handledCompletionByConvRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    activeConvIdRef.current = conversationId
    if (conversationId && !handledCompletionByConvRef.current.has(conversationId)) {
      handledCompletionByConvRef.current.set(
        conversationId,
        store.getConversationSnapshot(conversationId).agent.completionVersion
      )
    }
  }, [conversationId, store])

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
    if (!conversationId || !agent.activeRunId) return
    const handled = handledCompletionByConvRef.current.get(conversationId) ?? 0
    if (agent.completionVersion <= handled) {
      return
    }
    handledCompletionByConvRef.current.set(conversationId, agent.completionVersion)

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
    conversationId,
    agent.activeRunId,
    agent.completionVersion,
    agent.lastTerminalStatus,
    agent.lastTerminalReason,
    agent.streamError?.message
  ])

  const reset = useCallback((): void => {
    setLocalError(null)
    const convId = activeConvIdRef.current
    if (convId) {
      store.resetAgentTask(convId)
      handledCompletionByConvRef.current.set(
        convId,
        store.getConversationSnapshot(convId).agent.completionVersion
      )
    }
  }, [store])

  const setStatus = useCallback(
    (nextStatus: AgentRunStatus | 'idle'): void => {
      store.setAgentTaskStatus(activeConvIdRef.current, nextStatus)
    },
    [store]
  )

  const clearError = useCallback((): void => {
    setLocalError(null)
    store.clearAgentError(activeConvIdRef.current)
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
      if (!conversationId) {
        setLocalError('No active conversation selected to dispatch task.')
        return null
      }

      const targetConvId = conversationId
      const response = await store.dispatchTask({
        botId,
        conversationId: targetConvId,
        taskPrompt,
        workspaceAccessRequested
      })

      if (
        response?.accepted &&
        mountedRef.current &&
        activeConvIdRef.current === targetConvId
      ) {
        onAcceptedRef.current?.(response)
      }

      return response
    },
    [botId, conversationId, store]
  )

  const cancelTask = useCallback(
    async (targetRunId?: string): Promise<boolean> => {
      setLocalError(null)
      const targetConvId = activeConvIdRef.current
      const runIdToCancel =
        targetRunId ??
        (targetConvId ? store.getConversationSnapshot(targetConvId).agent.activeRunId : null)

      const cancelled = await store.cancelTask(targetConvId, targetRunId)
      if (
        cancelled &&
        runIdToCancel &&
        targetConvId &&
        mountedRef.current &&
        activeConvIdRef.current === targetConvId
      ) {
        handledCompletionByConvRef.current.set(
          targetConvId,
          store.getConversationSnapshot(targetConvId).agent.completionVersion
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
