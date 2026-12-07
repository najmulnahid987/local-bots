import { useState, useEffect, useRef, useCallback, useSyncExternalStore } from 'react'
import type {
  AgentStreamEvent,
  AgentRunStatus,
  ApprovalDetailsDto
} from '../../../shared/agents'
import {
  useBotSessionStore,
  type ReconciledToolActivity
} from '../contexts/BotSessionContext'

export type { ReconciledToolActivity }

export interface UseAgentTaskEventsOptions {
  readonly agentRunId?: string | null
  readonly botId?: string | null
  readonly onRunCompleted?: (finalResponse: string) => void
  readonly onRunFailed?: (error: { code: string; message: string }) => void
  readonly onRunCancelled?: (reason: string) => void
  readonly onApprovalRequested?: (approval: ApprovalDetailsDto) => void
}

export interface UseAgentTaskEventsState {
  readonly events: readonly AgentStreamEvent[]
  readonly toolActivities: readonly ReconciledToolActivity[]
  readonly runStatus: AgentRunStatus | null
  readonly iteration: number
  readonly maxIterations: number
  readonly finalResponse: string | null
  readonly pendingApproval: ApprovalDetailsDto | null
  readonly error: { code: string; message: string } | null
  readonly isConnected: boolean
  readonly isRecovering: boolean
  readonly refreshState: () => Promise<void>
}

/**
 * Custom React hook for monitoring live agent task activity and reconciling
 * streaming events with authoritative persisted records.
 *
 * When the run is managed by BotSessionStore (via BotSessionProvider), reads live
 * state directly from the store without tearing down the background subscription on
 * Bot switches. Falls back to a standalone direct subscription when used without
 * BotSessionProvider.
 */
export function useAgentTaskEvents(options?: UseAgentTaskEventsOptions): UseAgentTaskEventsState {
  const agentRunId = options?.agentRunId ?? null
  const botId = options?.botId ?? null
  const onRunCompleted = options?.onRunCompleted
  const onRunFailed = options?.onRunFailed
  const onRunCancelled = options?.onRunCancelled
  const onApprovalRequested = options?.onApprovalRequested

  const store = useBotSessionStore()

  // Subscribe to store snapshot when this run is managed by BotSessionStore
  const subscribeStore = useCallback(
    (onStoreChange: () => void) => {
      if (!store || !agentRunId) return () => {}
      const snap = store.getConversationSnapshotByRunId(agentRunId)
      if (!snap) return () => {}
      return store.subscribeConversation(snap.conversationId, onStoreChange)
    },
    [store, agentRunId]
  )

  const getStoreSnapshot = useCallback(
    () => (store && agentRunId ? store.getConversationSnapshotByRunId(agentRunId) : null),
    [store, agentRunId]
  )

  const storeSnap = useSyncExternalStore(subscribeStore, getStoreSnapshot)

  const isManagedByStore = Boolean(store && storeSnap && storeSnap.agent.activeRunId === agentRunId)

  // Standalone fallback state (when rendered outside BotSessionProvider or unmanaged runId)
  const [events, setEvents] = useState<readonly AgentStreamEvent[]>([])
  const [toolMap, setToolMap] = useState<Map<string, ReconciledToolActivity>>(new Map())
  const [runStatus, setRunStatus] = useState<AgentRunStatus | null>(null)
  const [iteration, setIteration] = useState<number>(0)
  const [maxIterations] = useState<number>(5)
  const [finalResponse, setFinalResponse] = useState<string | null>(null)
  const [pendingApproval, setPendingApproval] = useState<ApprovalDetailsDto | null>(null)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [isConnected, setIsConnected] = useState<boolean>(false)
  const [isRecovering, setIsRecovering] = useState<boolean>(false)

  // Track run ID and bot ID changes to reset standalone events
  const [prevRunId, setPrevRunId] = useState<string | null>(agentRunId)
  const [prevBotId, setPrevBotId] = useState<string | null>(botId)
  if (agentRunId !== prevRunId || botId !== prevBotId) {
    setPrevRunId(agentRunId)
    setPrevBotId(botId)
    setEvents([])
    setToolMap(new Map())
    setRunStatus(null)
    setIteration(0)
    setFinalResponse(null)
    setPendingApproval(null)
    setError(null)
    setIsConnected(Boolean(agentRunId))
    setIsRecovering(Boolean(agentRunId))
  }

  const runIdRef = useRef<string | null>(agentRunId)
  const botIdRef = useRef<string | null>(botId)
  useEffect(() => {
    runIdRef.current = agentRunId
  }, [agentRunId])

  useEffect(() => {
    botIdRef.current = botId
  }, [botId])

  const onRunCompletedRef = useRef(onRunCompleted)
  const onRunFailedRef = useRef(onRunFailed)
  const onRunCancelledRef = useRef(onRunCancelled)
  const onApprovalRequestedRef = useRef(onApprovalRequested)

  useEffect(() => {
    onRunCompletedRef.current = onRunCompleted
  }, [onRunCompleted])

  useEffect(() => {
    onRunFailedRef.current = onRunFailed
  }, [onRunFailed])

  useEffect(() => {
    onRunCancelledRef.current = onRunCancelled
  }, [onRunCancelled])

  useEffect(() => {
    onApprovalRequestedRef.current = onApprovalRequested
  }, [onApprovalRequested])

  // Notify approval callback when store-managed pendingApproval arrives while viewing
  const lastNotifiedApprovalIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!isManagedByStore || !storeSnap) return
    const approval = storeSnap.agent.pendingApproval
    if (approval && lastNotifiedApprovalIdRef.current !== approval.requestId) {
      lastNotifiedApprovalIdRef.current = approval.requestId
      onApprovalRequestedRef.current?.(approval)
    } else if (!approval) {
      lastNotifiedApprovalIdRef.current = null
    }
  }, [isManagedByStore, storeSnap])

  // Authoritative snapshot recovery from Main repositories (standalone fallback)
  const recoverRunState = useCallback(async (targetRunId: string): Promise<void> => {
    const agentsApi = window.api?.agents
    if (!agentsApi) return

    try {
      const run = await agentsApi.getRun(targetRunId)
      if (runIdRef.current !== targetRunId) return

      setRunStatus(run.status)
      setIteration(run.iterationCount)
      if (run.errorSummary) {
        setError({ code: 'RUN_FAILED', message: run.errorSummary })
      }

      const toolEventsRes = await agentsApi.listToolEvents({ agentRunId: targetRunId, limit: 100 })
      if (runIdRef.current !== targetRunId) return

      setToolMap((prev) => {
        const next = new Map(prev)
        for (const te of toolEventsRes.events) {
          const existing = next.get(te.id)
          const duration =
            te.completedAt && te.startedAt ? te.completedAt - te.startedAt : existing?.durationMs
          next.set(te.id, {
            id: te.id,
            sequenceNumber: te.sequenceNumber,
            toolName: te.toolName,
            status: te.status,
            argumentsSummary: te.argumentsSummary,
            resultSummary: te.resultSummary,
            errorMessage: te.errorMessage,
            durationMs: duration
          })
        }
        return next
      })
    } catch {
      // Retain existing state if recovery fails
    } finally {
      if (runIdRef.current === targetRunId) {
        setIsRecovering(false)
      }
    }
  }, [])

  // Subscribe to live MessagePort stream ONLY in standalone mode
  useEffect(() => {
    if (isManagedByStore || !agentRunId) {
      return
    }

    const agentsApi = window.api?.agents
    if (!agentsApi?.subscribeToTaskEvents) {
      return
    }

    let isCurrent = true

    const recoverInitialState = async (): Promise<void> => {
      try {
        const run = await agentsApi.getRun(agentRunId)
        if (!isCurrent) return

        setRunStatus(run.status)
        setIteration(run.iterationCount)
        if (run.errorSummary) {
          setError({ code: 'RUN_FAILED', message: run.errorSummary })
        }

        const toolEventsRes = await agentsApi.listToolEvents({ agentRunId, limit: 100 })
        if (!isCurrent) return

        setToolMap((prev) => {
          const next = new Map(prev)
          for (const te of toolEventsRes.events) {
            const existing = next.get(te.id)
            const duration =
              te.completedAt && te.startedAt ? te.completedAt - te.startedAt : existing?.durationMs
            next.set(te.id, {
              id: te.id,
              sequenceNumber: te.sequenceNumber,
              toolName: te.toolName,
              status: te.status,
              argumentsSummary: te.argumentsSummary,
              resultSummary: te.resultSummary,
              errorMessage: te.errorMessage,
              durationMs: duration
            })
          }
          return next
        })
      } catch {
        // Retain existing state if recovery fails
      } finally {
        if (isCurrent) {
          setIsRecovering(false)
        }
      }
    }

    void recoverInitialState()

    const unsubscribe = agentsApi.subscribeToTaskEvents(
      agentRunId,
      (streamEvt: AgentStreamEvent) => {
        if (
          !isCurrent ||
          runIdRef.current !== streamEvt.agentRunId ||
          (botIdRef.current && streamEvt.botId && streamEvt.botId !== botIdRef.current)
        ) {
          return
        }

        setEvents((prev) => [...prev, streamEvt])

        switch (streamEvt.type) {
          case 'agent_run_started': {
            setRunStatus('running')
            break
          }
          case 'agent_iteration_started': {
            setIteration(streamEvt.iteration)
            break
          }
          case 'tool_call_started': {
            setToolMap((prev) => {
              const next = new Map(prev)
              next.set(streamEvt.toolEventId, {
                id: streamEvt.toolEventId,
                sequenceNumber: streamEvt.sequenceNumber,
                toolName: streamEvt.toolName,
                status: 'running',
                argumentsSummary: streamEvt.argumentsSummary,
                resultSummary: '',
                errorMessage: null
              })
              return next
            })
            break
          }
          case 'tool_call_completed': {
            setToolMap((prev) => {
              const next = new Map(prev)
              const existing = next.get(streamEvt.toolEventId)
              next.set(streamEvt.toolEventId, {
                id: streamEvt.toolEventId,
                sequenceNumber: existing?.sequenceNumber ?? streamEvt.sequenceNumber,
                toolName: streamEvt.toolName,
                status: 'completed',
                argumentsSummary: existing?.argumentsSummary ?? '',
                resultSummary: streamEvt.resultSummary,
                errorMessage: null
              })
              return next
            })
            break
          }
          case 'tool_call_failed': {
            setToolMap((prev) => {
              const next = new Map(prev)
              const existing = next.get(streamEvt.toolEventId)
              next.set(streamEvt.toolEventId, {
                id: streamEvt.toolEventId,
                sequenceNumber: existing?.sequenceNumber ?? streamEvt.sequenceNumber,
                toolName: streamEvt.toolName,
                status: 'failed',
                argumentsSummary: existing?.argumentsSummary ?? '',
                resultSummary: '',
                errorMessage: streamEvt.errorMessage
              })
              return next
            })
            break
          }
          case 'approval_requested': {
            setRunStatus('waiting_approval')
            if (agentsApi.getApprovalDetails) {
              void agentsApi
                .getApprovalDetails({
                  agentRunId: streamEvt.agentRunId,
                  approvalRequestId: streamEvt.approvalRequestId
                })
                .then((details) => {
                  if (isCurrent && runIdRef.current === streamEvt.agentRunId) {
                    setPendingApproval(details)
                    onApprovalRequestedRef.current?.(details)
                  }
                })
                .catch(() => {
                  // Ignore approval details fetch error
                })
            }
            break
          }
          case 'approval_resolved': {
            setPendingApproval(null)
            if (streamEvt.status === 'approved') {
              setRunStatus('running')
            }
            break
          }
          case 'agent_run_completed': {
            setRunStatus('completed')
            setFinalResponse(streamEvt.finalResponse)
            setIteration(streamEvt.iterations)
            setIsConnected(false)
            onRunCompletedRef.current?.(streamEvt.finalResponse)
            break
          }
          case 'agent_run_failed': {
            setRunStatus('failed')
            setError(streamEvt.error)
            setIsConnected(false)
            onRunFailedRef.current?.(streamEvt.error)
            break
          }
          case 'agent_run_cancelled': {
            setRunStatus('cancelled')
            setIsConnected(false)
            onRunCancelledRef.current?.(streamEvt.reason)
            break
          }
        }
      }
    )

    return () => {
      isCurrent = false
      setIsConnected(false)
      unsubscribe()
    }
  }, [isManagedByStore, agentRunId, recoverRunState])

  const refreshState = useCallback(async (): Promise<void> => {
    if (!agentRunId) return
    if (isManagedByStore && store && storeSnap) {
      await store.recoverAgentRunState(storeSnap.conversationId, agentRunId)
      return
    }
    await recoverRunState(agentRunId)
  }, [agentRunId, isManagedByStore, store, storeSnap, recoverRunState])

  if (isManagedByStore && storeSnap) {
    const a = storeSnap.agent
    return {
      events: a.events,
      toolActivities: a.toolActivities,
      runStatus: a.runStatus,
      iteration: a.iteration,
      maxIterations: a.maxIterations,
      finalResponse: a.finalResponse,
      pendingApproval: a.pendingApproval,
      error: a.streamError,
      isConnected: a.isConnected,
      isRecovering: a.isRecovering,
      refreshState
    }
  }

  const toolActivities = Array.from(toolMap.values()).sort(
    (a, b) => a.sequenceNumber - b.sequenceNumber
  )

  return {
    events,
    toolActivities,
    runStatus,
    iteration,
    maxIterations,
    finalResponse,
    pendingApproval,
    error,
    isConnected,
    isRecovering,
    refreshState
  }
}
