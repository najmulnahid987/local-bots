/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode
} from 'react'
import {
  type ConversationApi,
  type ConversationTurnResultDto,
  type MessageContentFormat,
  type MessageDto,
  type PublicConversationTurnEvent,
  type SendMessageRequest,
  type StreamLifecycleStage,
  ConversationBridgeError
} from '../../../shared/conversations'
import {
  type AgentRunDto,
  type AgentRunStatus,
  type AgentStreamEvent,
  type ApprovalDetailsDto,
  type CanonicalBotTool,
  type DispatchAgentTaskResponse,
  AgentBridgeError
} from '../../../shared/agents'

// ============================================================================
// Public Types
// ============================================================================

export interface TurnError {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly partialMessage?: MessageDto
}

export interface ReconciledToolActivity {
  readonly id: string
  readonly sequenceNumber: number
  readonly toolName: CanonicalBotTool
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  readonly argumentsSummary: string
  readonly resultSummary: string
  readonly errorMessage: string | null
  readonly durationMs?: number
}

export interface ConversationChatSessionState {
  readonly isGenerating: boolean
  readonly isCancelling: boolean
  readonly stage: StreamLifecycleStage
  readonly streamingText: string
  readonly firstVisibleTextMs: number | null
  readonly activeRequestId: string | null
  readonly finishResult: ConversationTurnResultDto | null
  readonly error: TurnError | null
  readonly completionVersion: number
  readonly lastPartialMessage: MessageDto | null
  readonly pendingUserMessage: MessageDto | null
}

export interface ConversationAgentSessionState {
  readonly activeRunId: string | null
  readonly status: AgentRunStatus | 'idle'
  readonly isDispatching: boolean
  readonly isCancelling: boolean
  readonly error: string | null
  readonly events: readonly AgentStreamEvent[]
  readonly toolActivities: readonly ReconciledToolActivity[]
  readonly runStatus: AgentRunStatus | null
  readonly iteration: number
  readonly maxIterations: number
  readonly finalResponse: string | null
  readonly pendingApproval: ApprovalDetailsDto | null
  readonly streamError: { code: string; message: string } | null
  readonly isConnected: boolean
  readonly isRecovering: boolean
  readonly acceptedVersion: number
  readonly completionVersion: number
  readonly lastTerminalStatus: 'completed' | 'failed' | 'cancelled' | null
  readonly lastTerminalReason: string | null
  readonly lastAcceptedResponse: DispatchAgentTaskResponse | null
}

export interface ConversationSessionSnapshot {
  readonly conversationId: string
  readonly botId: string | null
  readonly chat: ConversationChatSessionState
  readonly agent: ConversationAgentSessionState
}

export interface BotActivitySummary {
  readonly botId: string
  readonly isGenerating: boolean
  readonly isTaskActive: boolean
  readonly isWorking: boolean
  readonly needsApproval: boolean
}

// ============================================================================
// Constants & Helpers
// ============================================================================

export const EMPTY_CHAT_STATE: ConversationChatSessionState = {
  isGenerating: false,
  isCancelling: false,
  stage: 'idle',
  streamingText: '',
  firstVisibleTextMs: null,
  activeRequestId: null,
  finishResult: null,
  error: null,
  completionVersion: 0,
  lastPartialMessage: null,
  pendingUserMessage: null
}

export const EMPTY_AGENT_STATE: ConversationAgentSessionState = {
  activeRunId: null,
  status: 'idle',
  isDispatching: false,
  isCancelling: false,
  error: null,
  events: [],
  toolActivities: [],
  runStatus: null,
  iteration: 0,
  maxIterations: 5,
  finalResponse: null,
  pendingApproval: null,
  streamError: null,
  isConnected: false,
  isRecovering: false,
  acceptedVersion: 0,
  completionVersion: 0,
  lastTerminalStatus: null,
  lastTerminalReason: null,
  lastAcceptedResponse: null
}

export const EMPTY_BOT_ACTIVITY: BotActivitySummary = {
  botId: '',
  isGenerating: false,
  isTaskActive: false,
  isWorking: false,
  needsApproval: false
}

export function createEmptyConversationSnapshot(
  conversationId: string,
  botId: string | null = null
): ConversationSessionSnapshot {
  return {
    conversationId,
    botId,
    chat: EMPTY_CHAT_STATE,
    agent: EMPTY_AGENT_STATE
  }
}

export const EMPTY_CONVERSATION_SNAPSHOT: ConversationSessionSnapshot =
  createEmptyConversationSnapshot('')

export function sanitizeConversationError(err: unknown): TurnError {
  let code = 'GENERATION_ERROR'
  let retryable = false
  let partialMessage: MessageDto | undefined

  if (err instanceof ConversationBridgeError) {
    code = err.code
    retryable = err.retryable
    if ('partialMessage' in err && err.partialMessage) {
      partialMessage = err.partialMessage as MessageDto
    }
  } else if (err && typeof err === 'object') {
    if ('code' in err && typeof (err as { code: unknown }).code === 'string') {
      code = (err as { code: string }).code
    }
    if ('retryable' in err && typeof (err as { retryable: unknown }).retryable === 'boolean') {
      retryable = (err as { retryable: boolean }).retryable
    }
    if ('partialMessage' in err && (err as { partialMessage: unknown }).partialMessage) {
      partialMessage = (err as { partialMessage: MessageDto }).partialMessage
    }
  }

  const rawMsg =
    err instanceof ConversationBridgeError
      ? err.message
      : err instanceof Error
        ? err.message
        : String(err)
  const sanitizedMsg = rawMsg
    .replace(/[a-zA-Z]:\\[^;*?"<>|\r\n\s]+/g, '[REDACTED_PATH]')
    .replace(/(?:^|\s)(?:\/[a-zA-Z0-9_.-]+){2,}/g, ' [REDACTED_PATH]')
    .replace(
      /(sk-or-v1-|sk-or-|sk-proj-|sk-ant-|AIzaSy|gsk_|pplx-|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi,
      '[REDACTED_KEY]'
    )
    .replace(
      /cred_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '[REDACTED_REF]'
    )

  return {
    code,
    message: sanitizedMsg,
    retryable,
    ...(partialMessage ? { partialMessage } : {})
  }
}

export function sanitizeAgentUiError(err: unknown): string {
  const rawMsg =
    err instanceof AgentBridgeError ? err.message : err instanceof Error ? err.message : String(err)
  return rawMsg
    .replace(/[a-zA-Z]:\\[^;*?"<>|\r\n\s]+/g, '[REDACTED_PATH]')
    .replace(/(?:^|\s)(?:\/[a-zA-Z0-9_.-]+){2,}/g, ' [REDACTED_PATH]')
    .replace(/(sk-proj-|sk-ant-|AIzaSy|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi, '[REDACTED_KEY]')
    .replace(
      /cred_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '[REDACTED_REF]'
    )
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export function toConversationSessionKey(
  conversationId: string | null | undefined,
  branchId?: string | null
): string {
  if (!conversationId) return ''
  return branchId ? `${conversationId}::${branchId}` : conversationId
}

export function resolveDefaultConversationApi(apiOption?: ConversationApi): ConversationApi {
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
}

function isAgentStatusActive(status: AgentRunStatus | 'idle' | null): boolean {
  return status === 'running' || status === 'queued' || status === 'waiting_approval'
}

function sortToolActivities(
  map: ReadonlyMap<string, ReconciledToolActivity>
): readonly ReconciledToolActivity[] {
  return Array.from(map.values()).sort((a, b) => a.sequenceNumber - b.sequenceNumber)
}

// ============================================================================
// Internal Runtime Structures
// ============================================================================

interface ChatRuntimeMeta {
  activeRequestId: string | null
  isGenerating: boolean
  pendingDelta: string
  flushRafId: number | null
  flushTimerId: ReturnType<typeof setTimeout> | null
  turnStartPerfMs: number
  hasCommittedFirstVisible: boolean
  api: ConversationApi | null
}

interface AgentRuntimeMeta {
  subscribedRunId: string | null
  unsubscribe: (() => void) | null
  toolMap: Map<string, ReconciledToolActivity>
}

// ============================================================================
// BotSessionStore (Framework-agnostic store powering background Bot sessions)
// ============================================================================

export class BotSessionStore {
  private readonly snapshots = new Map<string, ConversationSessionSnapshot>()
  private readonly chatMeta = new Map<string, ChatRuntimeMeta>()
  private readonly agentMeta = new Map<string, AgentRuntimeMeta>()
  private readonly runToConversation = new Map<string, string>()

  private readonly convListeners = new Map<string, Set<() => void>>()
  private readonly globalListeners = new Set<() => void>()
  private botActivityCache = new Map<string, BotActivitySummary>()
  private botActivityVersion = 0
  private disposed = false

  // --------------------------------------------------------------------------
  // Subscriptions & Snapshots
  // --------------------------------------------------------------------------

  public subscribeConversation = (
    conversationId: string | null | undefined,
    listener: () => void
  ): (() => void) => {
    if (!conversationId) {
      return () => {}
    }
    let set = this.convListeners.get(conversationId)
    if (!set) {
      set = new Set()
      this.convListeners.set(conversationId, set)
    }
    set.add(listener)
    return () => {
      const current = this.convListeners.get(conversationId)
      if (current) {
        current.delete(listener)
        if (current.size === 0) {
          this.convListeners.delete(conversationId)
        }
      }
    }
  }

  public subscribeGlobal = (listener: () => void): (() => void) => {
    this.globalListeners.add(listener)
    return () => {
      this.globalListeners.delete(listener)
    }
  }

  public getConversationSnapshot(
    conversationId: string | null | undefined
  ): ConversationSessionSnapshot {
    if (!conversationId) {
      return EMPTY_CONVERSATION_SNAPSHOT
    }
    let snap = this.snapshots.get(conversationId)
    if (!snap) {
      snap = createEmptyConversationSnapshot(conversationId)
      this.snapshots.set(conversationId, snap)
    }
    return snap
  }

  public getBotActivity(botId: string | null | undefined): BotActivitySummary {
    if (!botId) {
      return EMPTY_BOT_ACTIVITY
    }
    const cached = this.botActivityCache.get(botId)
    if (cached) {
      return cached
    }
    const fallback: BotActivitySummary = {
      botId,
      isGenerating: false,
      isTaskActive: false,
      isWorking: false,
      needsApproval: false
    }
    this.botActivityCache.set(botId, fallback)
    return fallback
  }

  public getBotActivityVersion(): number {
    return this.botActivityVersion
  }

  public hasRun(agentRunId: string): boolean {
    return this.runToConversation.has(agentRunId)
  }

  public getConversationSnapshotByRunId(
    agentRunId: string | null | undefined
  ): ConversationSessionSnapshot | null {
    if (!agentRunId) return null
    const convId = this.runToConversation.get(agentRunId)
    if (!convId) return null
    return this.snapshots.get(convId) ?? null
  }

  private getOrCreateChatMeta(conversationId: string): ChatRuntimeMeta {
    let meta = this.chatMeta.get(conversationId)
    if (!meta) {
      meta = {
        activeRequestId: null,
        isGenerating: false,
        pendingDelta: '',
        flushRafId: null,
        flushTimerId: null,
        turnStartPerfMs: 0,
        hasCommittedFirstVisible: false,
        api: null
      }
      this.chatMeta.set(conversationId, meta)
    }
    return meta
  }

  private getOrCreateAgentMeta(conversationId: string): AgentRuntimeMeta {
    let meta = this.agentMeta.get(conversationId)
    if (!meta) {
      meta = {
        subscribedRunId: null,
        unsubscribe: null,
        toolMap: new Map()
      }
      this.agentMeta.set(conversationId, meta)
    }
    return meta
  }

  private updateSnapshot(
    conversationId: string,
    updater: (prev: ConversationSessionSnapshot) => ConversationSessionSnapshot
  ): ConversationSessionSnapshot {
    const prev = this.getConversationSnapshot(conversationId)
    const next = updater(prev)
    if (next === prev) {
      return prev
    }
    this.snapshots.set(conversationId, next)

    const listeners = this.convListeners.get(conversationId)
    if (listeners) {
      for (const listener of listeners) {
        listener()
      }
    }

    if (this.recomputeBotActivities()) {
      this.botActivityVersion++
      for (const listener of this.globalListeners) {
        listener()
      }
    }

    return next
  }

  private updateChatState(
    conversationId: string,
    botId: string | null | undefined,
    updater: (prev: ConversationChatSessionState) => ConversationChatSessionState
  ): void {
    this.updateSnapshot(conversationId, (prev) => {
      const nextChat = updater(prev.chat)
      const nextBotId = botId ?? prev.botId
      if (nextChat === prev.chat && nextBotId === prev.botId) {
        return prev
      }
      return {
        ...prev,
        botId: nextBotId,
        chat: nextChat
      }
    })
  }

  private updateAgentState(
    conversationId: string,
    botId: string | null | undefined,
    updater: (prev: ConversationAgentSessionState) => ConversationAgentSessionState
  ): void {
    this.updateSnapshot(conversationId, (prev) => {
      const nextAgent = updater(prev.agent)
      const nextBotId = botId ?? prev.botId
      if (nextAgent === prev.agent && nextBotId === prev.botId) {
        return prev
      }
      return {
        ...prev,
        botId: nextBotId,
        agent: nextAgent
      }
    })
  }

  private recomputeBotActivities(): boolean {
    const nextByBot = new Map<
      string,
      { isGenerating: boolean; isTaskActive: boolean; needsApproval: boolean }
    >()

    for (const snap of this.snapshots.values()) {
      if (!snap.botId) continue
      const isGen = snap.chat.isGenerating
      const isTask = isAgentStatusActive(snap.agent.runStatus ?? snap.agent.status)
      const needsApp =
        snap.agent.pendingApproval !== null || snap.agent.runStatus === 'waiting_approval'

      if (!isGen && !isTask && !needsApp) {
        continue
      }

      const current = nextByBot.get(snap.botId) ?? {
        isGenerating: false,
        isTaskActive: false,
        needsApproval: false
      }
      nextByBot.set(snap.botId, {
        isGenerating: current.isGenerating || isGen,
        isTaskActive: current.isTaskActive || isTask,
        needsApproval: current.needsApproval || needsApp
      })
    }

    let changed = false
    const updatedCache = new Map<string, BotActivitySummary>()

    for (const [botId, prevSummary] of this.botActivityCache.entries()) {
      const nextFlags = nextByBot.get(botId)
      if (!nextFlags) {
        if (prevSummary.isWorking || prevSummary.needsApproval) {
          changed = true
          updatedCache.set(botId, {
            botId,
            isGenerating: false,
            isTaskActive: false,
            isWorking: false,
            needsApproval: false
          })
        } else {
          updatedCache.set(botId, prevSummary)
        }
      }
    }

    for (const [botId, flags] of nextByBot.entries()) {
      const isWorking = flags.isGenerating || flags.isTaskActive
      const prevSummary = this.botActivityCache.get(botId)
      if (
        !prevSummary ||
        prevSummary.isGenerating !== flags.isGenerating ||
        prevSummary.isTaskActive !== flags.isTaskActive ||
        prevSummary.isWorking !== isWorking ||
        prevSummary.needsApproval !== flags.needsApproval
      ) {
        changed = true
        updatedCache.set(botId, {
          botId,
          isGenerating: flags.isGenerating,
          isTaskActive: flags.isTaskActive,
          isWorking,
          needsApproval: flags.needsApproval
        })
      } else {
        updatedCache.set(botId, prevSummary)
      }
    }

    this.botActivityCache = updatedCache
    return changed
  }

  // --------------------------------------------------------------------------
  // Chat Turn Execution & Delta Batching
  // --------------------------------------------------------------------------

  private cancelScheduledFlush(meta: ChatRuntimeMeta): void {
    if (meta.flushRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(meta.flushRafId)
      meta.flushRafId = null
    }
    if (meta.flushTimerId !== null) {
      clearTimeout(meta.flushTimerId)
      meta.flushTimerId = null
    }
  }

  private flushBufferedDelta(conversationId: string, expectedRequestId: string): void {
    const meta = this.chatMeta.get(conversationId)
    if (!meta) return
    this.cancelScheduledFlush(meta)

    if (this.disposed || meta.activeRequestId !== expectedRequestId) {
      meta.pendingDelta = ''
      return
    }

    const chunk = meta.pendingDelta
    if (!chunk) {
      return
    }
    meta.pendingDelta = ''

    let firstMsUpdate: number | undefined
    if (!meta.hasCommittedFirstVisible) {
      meta.hasCommittedFirstVisible = true
      firstMsUpdate = Math.max(0, Math.round(performance.now() - meta.turnStartPerfMs))
    }

    this.updateChatState(conversationId, undefined, (prev) => ({
      ...prev,
      stage: 'streaming',
      firstVisibleTextMs: firstMsUpdate !== undefined ? firstMsUpdate : prev.firstVisibleTextMs,
      streamingText: prev.streamingText + chunk
    }))
  }

  private scheduleDeltaFlush(conversationId: string, expectedRequestId: string): void {
    const meta = this.chatMeta.get(conversationId)
    if (!meta) return

    if (!meta.hasCommittedFirstVisible) {
      // Commit first non-empty token immediately for zero UI TTFT overhead
      this.flushBufferedDelta(conversationId, expectedRequestId)
      return
    }

    if (meta.flushRafId !== null || meta.flushTimerId !== null) {
      return
    }

    if (typeof requestAnimationFrame === 'function') {
      meta.flushRafId = requestAnimationFrame(() => {
        const currentMeta = this.chatMeta.get(conversationId)
        if (currentMeta) {
          currentMeta.flushRafId = null
        }
        this.flushBufferedDelta(conversationId, expectedRequestId)
      })
    } else {
      meta.flushTimerId = setTimeout(() => {
        const currentMeta = this.chatMeta.get(conversationId)
        if (currentMeta) {
          currentMeta.flushTimerId = null
        }
        this.flushBufferedDelta(conversationId, expectedRequestId)
      }, 16)
    }
  }

  private createStreamEventHandler(
    conversationId: string,
    requestId: string,
    botId: string | null | undefined
  ): (event: PublicConversationTurnEvent) => void {
    return (event: PublicConversationTurnEvent): void => {
      const meta = this.chatMeta.get(conversationId)
      if (this.disposed || !meta || meta.activeRequestId !== requestId) {
        return
      }

      const resolvedBotId = botId ?? event.botId

      if (event.type === 'stage_change') {
        this.updateChatState(conversationId, resolvedBotId, (prev) => ({
          ...prev,
          stage: event.stage
        }))
      } else if (event.type === 'text_delta') {
        if (event.textDelta.length > 0) {
          meta.pendingDelta += event.textDelta
          this.scheduleDeltaFlush(conversationId, requestId)
        } else {
          this.updateChatState(conversationId, resolvedBotId, (prev) =>
            prev.stage === 'streaming' ? prev : { ...prev, stage: 'streaming' }
          )
        }
      } else if (event.type === 'finish') {
        this.cancelScheduledFlush(meta)
        meta.pendingDelta = ''
        this.updateChatState(conversationId, resolvedBotId, (prev) => ({
          ...prev,
          stage: 'completed'
        }))
      } else if (event.type === 'error') {
        this.cancelScheduledFlush(meta)
        meta.pendingDelta = ''
        const isCancelled = event.error.code === 'OPERATION_ABORTED'
        const turnError: TurnError = {
          code: event.error.code,
          message: event.error.message,
          retryable: event.error.retryable,
          partialMessage: event.partialMessage
        }
        meta.isGenerating = false
        this.updateChatState(conversationId, resolvedBotId, (prev) => ({
          ...prev,
          stage: isCancelled ? 'cancelled' : 'failed',
          error: turnError,
          isGenerating: false,
          streamingText: '',
          pendingUserMessage: null,
          lastPartialMessage: event.partialMessage ?? prev.lastPartialMessage,
          completionVersion: event.partialMessage
            ? prev.completionVersion + 1
            : prev.completionVersion
        }))
      }
    }
  }

  public async sendMessage(params: {
    readonly conversationId?: string | null
    readonly branchId?: string | null
    readonly botId?: string | null
    readonly content: string
    readonly contentFormat?: MessageContentFormat
    readonly api?: ConversationApi
  }): Promise<ConversationTurnResultDto> {
    const conversationId = params.conversationId
    if (!conversationId) {
      throw new ConversationBridgeError(
        'Cannot send message without an active conversation',
        'NO_CONVERSATION'
      )
    }

    const sessionKey = toConversationSessionKey(conversationId, params.branchId)
    const meta = this.getOrCreateChatMeta(sessionKey)
    if (meta.isGenerating) {
      throw new ConversationBridgeError(
        'Generation already in progress for this conversation',
        'CONCURRENT_TURN_ACTIVE',
        true
      )
    }

    const trimmed = params.content.trim()
    if (!trimmed) {
      throw new ConversationBridgeError('Message content cannot be blank', 'INVALID_INPUT')
    }

    const api = resolveDefaultConversationApi(params.api)
    const requestId = generateUuid()

    meta.activeRequestId = requestId
    meta.isGenerating = true
    meta.api = api
    this.cancelScheduledFlush(meta)
    meta.pendingDelta = ''
    meta.hasCommittedFirstVisible = false
    meta.turnStartPerfMs = performance.now()

    const pendingUserMsg: MessageDto = {
      id: `pending-${requestId}`,
      conversationId,
      ...(params.branchId !== undefined ? { branchId: params.branchId } : {}),
      role: 'user',
      content: trimmed,
      contentFormat: params.contentFormat ?? 'markdown',
      metadata: {},
      createdAt: Date.now()
    }

    this.updateChatState(sessionKey, params.botId, (prev) => ({
      ...prev,
      isGenerating: true,
      isCancelling: false,
      stage: 'preparing',
      streamingText: '',
      firstVisibleTextMs: null,
      activeRequestId: requestId,
      error: null,
      finishResult: null,
      lastPartialMessage: null,
      pendingUserMessage: pendingUserMsg
    }))

    const handleEvent = this.createStreamEventHandler(sessionKey, requestId, params.botId)

    try {
      const request: SendMessageRequest & { requestId: string } = {
        conversationId,
        ...(params.branchId !== undefined ? { branchId: params.branchId } : {}),
        content: trimmed,
        contentFormat: params.contentFormat ?? 'markdown',
        requestId
      }

      const result = await api.sendMessage(request, handleEvent)

      if (!this.disposed && meta.activeRequestId === requestId) {
        this.cancelScheduledFlush(meta)
        meta.pendingDelta = ''
        meta.isGenerating = false
        meta.activeRequestId = null
        this.updateChatState(sessionKey, params.botId, (prev) => ({
          ...prev,
          finishResult: result,
          stage: 'completed',
          isGenerating: false,
          streamingText: '',
          activeRequestId: null,
          pendingUserMessage: null,
          lastPartialMessage: null,
          completionVersion: prev.completionVersion + 1
        }))
      }

      return result
    } catch (err) {
      this.cancelScheduledFlush(meta)
      meta.pendingDelta = ''
      const turnError = sanitizeConversationError(err)

      if (!this.disposed && meta.activeRequestId === requestId) {
        meta.isGenerating = false
        meta.activeRequestId = null
        this.updateChatState(sessionKey, params.botId, (prev) => ({
          ...prev,
          stage: turnError.code === 'OPERATION_ABORTED' ? 'cancelled' : 'failed',
          error: {
            ...turnError,
            partialMessage: turnError.partialMessage ?? prev.error?.partialMessage
          },
          isGenerating: false,
          streamingText: '',
          activeRequestId: null,
          pendingUserMessage: null,
          lastPartialMessage:
            turnError.partialMessage ??
            prev.lastPartialMessage ??
            prev.error?.partialMessage ??
            null,
          completionVersion: prev.completionVersion + 1
        }))
      }
      throw err
    }
  }

  public async retryLastUserMessage(params: {
    readonly conversationId?: string | null
    readonly branchId?: string | null
    readonly botId?: string | null
    readonly messageId?: string
    readonly api?: ConversationApi
  }): Promise<ConversationTurnResultDto> {
    const conversationId = params.conversationId
    if (!conversationId) {
      throw new ConversationBridgeError(
        'Cannot retry without an active conversation',
        'NO_CONVERSATION'
      )
    }

    const sessionKey = toConversationSessionKey(conversationId, params.branchId)
    const meta = this.getOrCreateChatMeta(sessionKey)
    if (meta.isGenerating) {
      throw new ConversationBridgeError(
        'Generation already in progress for this conversation',
        'CONCURRENT_TURN_ACTIVE',
        true
      )
    }

    const api = resolveDefaultConversationApi(params.api)
    const requestId = generateUuid()

    meta.activeRequestId = requestId
    meta.isGenerating = true
    meta.api = api
    this.cancelScheduledFlush(meta)
    meta.pendingDelta = ''
    meta.hasCommittedFirstVisible = false
    meta.turnStartPerfMs = performance.now()

    this.updateChatState(sessionKey, params.botId, (prev) => ({
      ...prev,
      isGenerating: true,
      isCancelling: false,
      stage: 'preparing',
      streamingText: '',
      firstVisibleTextMs: null,
      activeRequestId: requestId,
      error: null,
      finishResult: null,
      lastPartialMessage: null
    }))

    const handleEvent = this.createStreamEventHandler(sessionKey, requestId, params.botId)

    try {
      const result = await api.retryLastUserMessage(
        {
          conversationId,
          ...(params.branchId !== undefined ? { branchId: params.branchId } : {}),
          messageId: params.messageId,
          requestId
        },
        handleEvent
      )

      if (!this.disposed && meta.activeRequestId === requestId) {
        this.cancelScheduledFlush(meta)
        meta.pendingDelta = ''
        meta.isGenerating = false
        meta.activeRequestId = null
        this.updateChatState(sessionKey, params.botId, (prev) => ({
          ...prev,
          finishResult: result,
          stage: 'completed',
          isGenerating: false,
          streamingText: '',
          activeRequestId: null,
          pendingUserMessage: null,
          lastPartialMessage: null,
          completionVersion: prev.completionVersion + 1
        }))
      }

      return result
    } catch (err) {
      this.cancelScheduledFlush(meta)
      meta.pendingDelta = ''
      const turnError = sanitizeConversationError(err)

      if (!this.disposed && meta.activeRequestId === requestId) {
        meta.isGenerating = false
        meta.activeRequestId = null
        this.updateChatState(sessionKey, params.botId, (prev) => ({
          ...prev,
          stage: turnError.code === 'OPERATION_ABORTED' ? 'cancelled' : 'failed',
          error: {
            ...turnError,
            partialMessage: turnError.partialMessage ?? prev.error?.partialMessage
          },
          isGenerating: false,
          streamingText: '',
          activeRequestId: null,
          pendingUserMessage: null,
          lastPartialMessage:
            turnError.partialMessage ??
            prev.lastPartialMessage ??
            prev.error?.partialMessage ??
            null,
          completionVersion: prev.completionVersion + 1
        }))
      }
      throw err
    }
  }

  public async cancelGeneration(
    conversationId: string | null | undefined,
    apiOption?: ConversationApi,
    branchId?: string | null
  ): Promise<void> {
    if (!conversationId) return
    const sessionKey = toConversationSessionKey(conversationId, branchId)
    const meta = this.chatMeta.get(sessionKey)
    if (!meta) return
    const currentReqId = meta.activeRequestId
    if (!currentReqId || !meta.isGenerating) {
      return
    }

    this.cancelScheduledFlush(meta)
    meta.pendingDelta = ''

    this.updateChatState(sessionKey, undefined, (prev) => ({
      ...prev,
      isCancelling: true
    }))

    try {
      const api = apiOption ?? meta.api ?? resolveDefaultConversationApi()
      await api.cancelGeneration(currentReqId)
    } finally {
      if (!this.disposed) {
        this.cancelScheduledFlush(meta)
        meta.pendingDelta = ''
        meta.isGenerating = false
        meta.activeRequestId = null
        this.updateChatState(sessionKey, undefined, (prev) => ({
          ...prev,
          stage: 'cancelled',
          isGenerating: false,
          isCancelling: false,
          activeRequestId: null,
          streamingText: '',
          pendingUserMessage: null
        }))
      }
    }
  }

  public resetTurn(conversationId: string | null | undefined, branchId?: string | null): void {
    if (!conversationId) return
    const sessionKey = toConversationSessionKey(conversationId, branchId)
    const meta = this.chatMeta.get(sessionKey)
    if (meta) {
      this.cancelScheduledFlush(meta)
      meta.pendingDelta = ''
      meta.hasCommittedFirstVisible = false
      meta.activeRequestId = null
      meta.isGenerating = false
    }
    this.updateChatState(sessionKey, undefined, (prev) => ({
      ...EMPTY_CHAT_STATE,
      completionVersion: prev.completionVersion
    }))
  }

  public clearChatError(conversationId: string | null | undefined, branchId?: string | null): void {
    if (!conversationId) return
    const sessionKey = toConversationSessionKey(conversationId, branchId)
    this.updateChatState(sessionKey, undefined, (prev) =>
      prev.error === null ? prev : { ...prev, error: null }
    )
  }

  // --------------------------------------------------------------------------
  // Agent Task Execution & Live Event Streaming
  // --------------------------------------------------------------------------

  private unsubscribeAgentRun(conversationId: string): void {
    const meta = this.agentMeta.get(conversationId)
    if (!meta) return
    if (meta.unsubscribe) {
      try {
        meta.unsubscribe()
      } catch {
        // Ignore unsubscribe failures
      }
      meta.unsubscribe = null
    }
    meta.subscribedRunId = null
  }

  public async recoverAgentRunState(conversationId: string, targetRunId: string): Promise<void> {
    const agentsApi = typeof window !== 'undefined' ? window.api?.agents : undefined
    if (!agentsApi) return

    try {
      const run = await agentsApi.getRun(targetRunId)
      const snap = this.getConversationSnapshot(conversationId)
      if (this.disposed || snap.agent.activeRunId !== targetRunId) return

      const meta = this.getOrCreateAgentMeta(conversationId)

      const toolEventsRes = await agentsApi.listToolEvents({ agentRunId: targetRunId, limit: 100 })
      const latestSnap = this.getConversationSnapshot(conversationId)
      if (this.disposed || latestSnap.agent.activeRunId !== targetRunId) return

      for (const te of toolEventsRes.events) {
        const existing = meta.toolMap.get(te.id)
        const duration =
          te.completedAt && te.startedAt ? te.completedAt - te.startedAt : existing?.durationMs
        meta.toolMap.set(te.id, {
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

      const sortedTools = sortToolActivities(meta.toolMap)

      this.updateAgentState(conversationId, run.botId, (prev) => ({
        ...prev,
        status: run.status,
        runStatus: run.status,
        iteration: run.iterationCount,
        toolActivities: sortedTools,
        streamError: run.errorSummary
          ? { code: 'RUN_FAILED', message: run.errorSummary }
          : prev.streamError,
        isConnected: isAgentStatusActive(run.status),
        isRecovering: false
      }))
    } catch {
      const snap = this.getConversationSnapshot(conversationId)
      if (!this.disposed && snap.agent.activeRunId === targetRunId) {
        this.updateAgentState(conversationId, undefined, (prev) => ({
          ...prev,
          isRecovering: false
        }))
      }
    }
  }

  private subscribeToAgentRun(
    conversationId: string,
    botId: string | null | undefined,
    agentRunId: string
  ): void {
    const agentsApi = typeof window !== 'undefined' ? window.api?.agents : undefined
    const meta = this.getOrCreateAgentMeta(conversationId)

    if (meta.subscribedRunId === agentRunId && meta.unsubscribe) {
      return
    }

    this.unsubscribeAgentRun(conversationId)
    meta.subscribedRunId = agentRunId
    this.runToConversation.set(agentRunId, conversationId)

    if (!agentsApi?.subscribeToTaskEvents) {
      return
    }

    meta.unsubscribe = agentsApi.subscribeToTaskEvents(
      agentRunId,
      (streamEvt: AgentStreamEvent) => {
        if (this.disposed) return
        const snap = this.getConversationSnapshot(conversationId)
        if (snap.agent.activeRunId !== streamEvt.agentRunId) {
          return
        }

        const resolvedBotId = botId ?? streamEvt.botId ?? snap.botId

        switch (streamEvt.type) {
          case 'agent_run_started': {
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              status: 'running',
              runStatus: 'running'
            }))
            break
          }
          case 'agent_iteration_started': {
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              iteration: streamEvt.iteration
            }))
            break
          }
          case 'tool_call_started': {
            meta.toolMap.set(streamEvt.toolEventId, {
              id: streamEvt.toolEventId,
              sequenceNumber: streamEvt.sequenceNumber,
              toolName: streamEvt.toolName,
              status: 'running',
              argumentsSummary: streamEvt.argumentsSummary,
              resultSummary: '',
              errorMessage: null
            })
            const sortedTools = sortToolActivities(meta.toolMap)
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              toolActivities: sortedTools
            }))
            break
          }
          case 'tool_call_completed': {
            const existing = meta.toolMap.get(streamEvt.toolEventId)
            meta.toolMap.set(streamEvt.toolEventId, {
              id: streamEvt.toolEventId,
              sequenceNumber: existing?.sequenceNumber ?? streamEvt.sequenceNumber,
              toolName: streamEvt.toolName,
              status: 'completed',
              argumentsSummary: existing?.argumentsSummary ?? '',
              resultSummary: streamEvt.resultSummary,
              errorMessage: null
            })
            const sortedTools = sortToolActivities(meta.toolMap)
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              toolActivities: sortedTools
            }))
            break
          }
          case 'tool_call_failed': {
            const existing = meta.toolMap.get(streamEvt.toolEventId)
            meta.toolMap.set(streamEvt.toolEventId, {
              id: streamEvt.toolEventId,
              sequenceNumber: existing?.sequenceNumber ?? streamEvt.sequenceNumber,
              toolName: streamEvt.toolName,
              status: 'failed',
              argumentsSummary: existing?.argumentsSummary ?? '',
              resultSummary: '',
              errorMessage: streamEvt.errorMessage
            })
            const sortedTools = sortToolActivities(meta.toolMap)
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              toolActivities: sortedTools
            }))
            break
          }
          case 'approval_requested': {
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              status: 'waiting_approval',
              runStatus: 'waiting_approval'
            }))
            if (agentsApi.getApprovalDetails) {
              void agentsApi
                .getApprovalDetails({
                  agentRunId: streamEvt.agentRunId,
                  approvalRequestId: streamEvt.approvalRequestId
                })
                .then((details) => {
                  const currentSnap = this.getConversationSnapshot(conversationId)
                  if (!this.disposed && currentSnap.agent.activeRunId === streamEvt.agentRunId) {
                    this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
                      ...prev,
                      pendingApproval: details
                    }))
                  }
                })
                .catch(() => {
                  // Ignore approval details fetch error
                })
            }
            break
          }
          case 'approval_resolved': {
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              pendingApproval: null,
              status: streamEvt.status === 'approved' ? 'running' : prev.status,
              runStatus: streamEvt.status === 'approved' ? 'running' : prev.runStatus
            }))
            break
          }
          case 'agent_run_completed': {
            this.unsubscribeAgentRun(conversationId)
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              status: 'completed',
              runStatus: 'completed',
              finalResponse: streamEvt.finalResponse,
              iteration: streamEvt.iterations,
              isConnected: false,
              pendingApproval: null,
              lastTerminalStatus: 'completed',
              lastTerminalReason: null,
              completionVersion: prev.completionVersion + 1
            }))
            break
          }
          case 'agent_run_failed': {
            this.unsubscribeAgentRun(conversationId)
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              status: 'failed',
              runStatus: 'failed',
              streamError: streamEvt.error,
              isConnected: false,
              pendingApproval: null,
              lastTerminalStatus: 'failed',
              lastTerminalReason: streamEvt.error.message,
              completionVersion: prev.completionVersion + 1
            }))
            break
          }
          case 'agent_run_cancelled': {
            this.unsubscribeAgentRun(conversationId)
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt],
              status: 'cancelled',
              runStatus: 'cancelled',
              isConnected: false,
              pendingApproval: null,
              lastTerminalStatus: 'cancelled',
              lastTerminalReason: streamEvt.reason,
              completionVersion: prev.completionVersion + 1
            }))
            break
          }
          default: {
            this.updateAgentState(conversationId, resolvedBotId, (prev) => ({
              ...prev,
              events: [...prev.events, streamEvt]
            }))
            break
          }
        }
      }
    )
  }

  public async dispatchTask(params: {
    readonly botId?: string | null
    readonly conversationId?: string | null
    readonly branchId?: string | null
    readonly taskPrompt: string
    readonly workspaceAccessRequested?: boolean
  }): Promise<DispatchAgentTaskResponse | null> {
    const { botId, conversationId, branchId, taskPrompt, workspaceAccessRequested = false } = params
    const sessionKey = toConversationSessionKey(conversationId, branchId)

    if (!botId) {
      if (sessionKey) {
        this.updateAgentState(sessionKey, botId, (prev) => ({
          ...prev,
          error: 'No active Bot selected to execute agent task.'
        }))
      }
      return null
    }

    if (!conversationId || !sessionKey) {
      return null
    }

    const currentSnap = this.getConversationSnapshot(sessionKey)
    if (currentSnap.agent.isDispatching || isAgentStatusActive(currentSnap.agent.status)) {
      this.updateAgentState(sessionKey, botId, (prev) => ({
        ...prev,
        error: 'An agent task is already in progress for this conversation.'
      }))
      return null
    }

    const trimmed = taskPrompt.trim()
    if (!trimmed) {
      this.updateAgentState(sessionKey, botId, (prev) => ({
        ...prev,
        error: 'Task prompt cannot be empty.'
      }))
      return null
    }

    const agentsApi = typeof window !== 'undefined' ? window.api?.agents : undefined
    if (!agentsApi?.dispatchTask) {
      this.updateAgentState(sessionKey, botId, (prev) => ({
        ...prev,
        error: 'Agent task API is not available in the current environment.'
      }))
      return null
    }

    this.updateAgentState(sessionKey, botId, (prev) => ({
      ...prev,
      isDispatching: true,
      error: null
    }))

    try {
      const response = await agentsApi.dispatchTask({
        botId,
        conversationId,
        ...(branchId !== undefined ? { branchId } : {}),
        taskPrompt: trimmed,
        workspaceAccessRequested
      })

      if (this.disposed) {
        return null
      }

      if (!response.accepted) {
        this.updateAgentState(sessionKey, botId, (prev) => ({
          ...prev,
          isDispatching: false,
          status: response.status === 'cancelled' ? 'idle' : prev.status
        }))
        return response
      }

      const meta = this.getOrCreateAgentMeta(sessionKey)
      meta.toolMap.clear()

      this.updateAgentState(sessionKey, botId, (prev) => ({
        ...prev,
        activeRunId: response.agentRunId,
        status: 'running',
        isDispatching: false,
        isCancelling: false,
        error: null,
        events: [],
        toolActivities: [],
        runStatus: 'running',
        iteration: 0,
        finalResponse: null,
        pendingApproval: null,
        streamError: null,
        isConnected: true,
        isRecovering: true,
        lastTerminalStatus: null,
        lastTerminalReason: null,
        lastAcceptedResponse: response,
        acceptedVersion: prev.acceptedVersion + 1
      }))

      this.subscribeToAgentRun(sessionKey, botId, response.agentRunId)
      void this.recoverAgentRunState(sessionKey, response.agentRunId)

      return response
    } catch (err: unknown) {
      if (!this.disposed) {
        const msg = sanitizeAgentUiError(err)
        this.updateAgentState(sessionKey, botId, (prev) => ({
          ...prev,
          isDispatching: false,
          error: msg,
          status: 'idle'
        }))
      }
      return null
    }
  }

  public attachAgentRun(conversationId: string, botId: string, run: AgentRunDto): void {
    const sessionKey = toConversationSessionKey(conversationId, run.branchId ?? null)
    const current = this.getConversationSnapshot(sessionKey)
    if (current.agent.activeRunId === run.id) {
      return
    }
    const meta = this.getOrCreateAgentMeta(sessionKey)
    meta.toolMap.clear()

    this.updateAgentState(sessionKey, botId, (prev) => ({
      ...prev,
      activeRunId: run.id,
      status: run.status,
      isDispatching: false,
      isCancelling: false,
      error: null,
      events: [],
      toolActivities: [],
      runStatus: run.status,
      iteration: run.iterationCount,
      finalResponse: null,
      pendingApproval: null,
      streamError: run.errorSummary ? { code: 'RUN_FAILED', message: run.errorSummary } : null,
      isConnected: isAgentStatusActive(run.status),
      isRecovering: true,
      lastTerminalStatus: null,
      lastTerminalReason: null
    }))

    this.subscribeToAgentRun(sessionKey, botId, run.id)
    void this.recoverAgentRunState(sessionKey, run.id)
  }

  public async cancelTask(
    conversationId: string | null | undefined,
    targetRunId?: string,
    branchId?: string | null
  ): Promise<boolean> {
    const sessionKey = conversationId ? toConversationSessionKey(conversationId, branchId) : null
    const snap = sessionKey ? this.getConversationSnapshot(sessionKey) : null
    const runIdToCancel = targetRunId ?? snap?.agent.activeRunId
    if (!runIdToCancel) {
      return false
    }

    const effectiveConvId = sessionKey ?? this.runToConversation.get(runIdToCancel) ?? null
    const agentsApi = typeof window !== 'undefined' ? window.api?.agents : undefined
    if (!agentsApi?.cancelTask) {
      if (effectiveConvId) {
        this.updateAgentState(effectiveConvId, undefined, (prev) => ({
          ...prev,
          error: 'Agent cancellation API is not available.'
        }))
      }
      return false
    }

    if (effectiveConvId) {
      this.updateAgentState(effectiveConvId, undefined, (prev) => ({
        ...prev,
        isCancelling: true
      }))
    }

    try {
      const res = await agentsApi.cancelTask(runIdToCancel)
      if (res.success && effectiveConvId && !this.disposed) {
        this.unsubscribeAgentRun(effectiveConvId)
        this.updateAgentState(effectiveConvId, undefined, (prev) => ({
          ...prev,
          status: 'cancelled',
          runStatus: 'cancelled',
          isCancelling: false,
          isConnected: false,
          pendingApproval: null,
          lastTerminalStatus: 'cancelled',
          lastTerminalReason: 'Agent task cancelled.',
          completionVersion: prev.completionVersion + 1
        }))
        return true
      }
      if (effectiveConvId && !this.disposed) {
        this.updateAgentState(effectiveConvId, undefined, (prev) => ({
          ...prev,
          isCancelling: false
        }))
      }
      return false
    } catch (err: unknown) {
      if (effectiveConvId && !this.disposed) {
        this.updateAgentState(effectiveConvId, undefined, (prev) => ({
          ...prev,
          isCancelling: false,
          error: sanitizeAgentUiError(err)
        }))
      }
      return false
    }
  }

  public resetAgentTask(conversationId: string | null | undefined, branchId?: string | null): void {
    if (!conversationId) return
    const sessionKey = toConversationSessionKey(conversationId, branchId)
    const current = this.getConversationSnapshot(sessionKey)
    if (current.agent.activeRunId) {
      this.runToConversation.delete(current.agent.activeRunId)
    }
    this.unsubscribeAgentRun(sessionKey)
    const meta = this.agentMeta.get(sessionKey)
    meta?.toolMap.clear()

    this.updateAgentState(sessionKey, undefined, () => EMPTY_AGENT_STATE)
  }

  public setAgentTaskStatus(
    conversationId: string | null | undefined,
    status: AgentRunStatus | 'idle',
    branchId?: string | null
  ): void {
    if (!conversationId) return
    const sessionKey = toConversationSessionKey(conversationId, branchId)
    this.updateAgentState(sessionKey, undefined, (prev) => ({
      ...prev,
      status
    }))
  }

  public clearAgentError(
    conversationId: string | null | undefined,
    branchId?: string | null
  ): void {
    if (!conversationId) return
    const sessionKey = toConversationSessionKey(conversationId, branchId)
    this.updateAgentState(sessionKey, undefined, (prev) =>
      prev.error === null ? prev : { ...prev, error: null }
    )
  }

  public resetConversationTree(conversationId: string | null | undefined): void {
    if (!conversationId) return
    const prefix = `${conversationId}::`
    for (const key of Array.from(this.snapshots.keys())) {
      if (key === conversationId || key.startsWith(prefix)) {
        this.resetTurn(key)
        this.resetAgentTask(key)
      }
    }
  }

  // --------------------------------------------------------------------------
  // Lifecycle & Cleanup (timers & event listeners only; never cancels active Main streams)
  // --------------------------------------------------------------------------

  /**
   * Ensures the store is marked active (handles React StrictMode mount -> cleanup -> remount).
   */
  public activate(): void {
    this.disposed = false
  }

  public dispose(): void {
    this.disposed = true
    for (const meta of this.chatMeta.values()) {
      this.cancelScheduledFlush(meta)
      meta.pendingDelta = ''
    }
    for (const convId of this.agentMeta.keys()) {
      this.unsubscribeAgentRun(convId)
    }
  }
}

// ============================================================================
// React Context & Hooks
// ============================================================================

export const BotSessionContext = createContext<BotSessionStore | null>(null)

export interface BotSessionProviderProps {
  readonly children: ReactNode
}

/**
 * Root-level provider holding persistent chat and agent execution state across
 * Bot switches, Canvas quick-chat transitions, and route navigation.
 */
export function BotSessionProvider({ children }: BotSessionProviderProps): ReactElement {
  const [store] = useState<BotSessionStore>(() => new BotSessionStore())

  useEffect(() => {
    store.activate()
    return () => {
      store.dispose()
    }
  }, [store])

  return <BotSessionContext.Provider value={store}>{children}</BotSessionContext.Provider>
}

/**
 * Wraps children in a BotSessionProvider only if no ancestor provider exists.
 * Useful in layout boundaries and isolated component tests.
 */
export function BotSessionProviderIfMissing({ children }: BotSessionProviderProps): ReactElement {
  const existing = useContext(BotSessionContext)
  if (existing) {
    return <>{children}</>
  }
  return <BotSessionProvider>{children}</BotSessionProvider>
}

export function useBotSessionStore(): BotSessionStore | null {
  return useContext(BotSessionContext)
}

export function useConversationSessionSnapshot(
  conversationId: string | null | undefined,
  fallbackStore?: BotSessionStore,
  branchId?: string | null
): ConversationSessionSnapshot {
  const ctxStore = useContext(BotSessionContext)
  const store = ctxStore ?? fallbackStore
  const sessionKey = conversationId
    ? toConversationSessionKey(conversationId, branchId)
    : conversationId

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store ? store.subscribeConversation(sessionKey, onStoreChange) : () => {},
    [store, sessionKey]
  )

  const getSnapshot = useCallback(
    () => (store ? store.getConversationSnapshot(sessionKey) : EMPTY_CONVERSATION_SNAPSHOT),
    [store, sessionKey]
  )

  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useBotSessionActivity(botId: string | null | undefined): BotActivitySummary {
  const store = useContext(BotSessionContext)

  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribeGlobal(onStoreChange) : () => {}),
    [store]
  )

  const getSnapshot = useCallback(() => (store ? store.getBotActivityVersion() : 0), [store])

  useSyncExternalStore(subscribe, getSnapshot)

  if (!store || !botId) {
    return EMPTY_BOT_ACTIVITY
  }
  return store.getBotActivity(botId)
}
