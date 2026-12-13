import {
  CONVERSATION_IPC_CHANNELS,
  type SendMessageIpcRequest,
  type RetryTurnIpcRequest,
  type PublicStageChangeEvent,
  type PublicTextDeltaEvent,
  type PublicFinishEvent,
  type PublicErrorEvent,
  type StreamLifecycleStage,
  type MessageDto
} from '../../shared/conversations'
import {
  type ConversationTurnService,
  type ConversationTurnStream,
  type ConversationTurnResult
} from '../services/conversation-turn-service'
import { type SessionId } from '../services/active-workspace-context'
import { sanitizeConversationErrorMessage } from './conversation-validation'
import { type BrowserWindowLike } from '../security'
import {
  type MessagePortMainLike,
  type MessageChannelFactory,
  type WebFrameWithPostMessage
} from './provider-stream-manager'
import type { ConversationRepository } from '../database/repositories/conversation-repository'

export const MAX_CONCURRENT_CONVERSATION_STREAMS_PER_WINDOW = 5
export const DEFAULT_DELTA_BATCH_INTERVAL_MS = 16
export const MAX_DELTA_BATCH_BUFFER_CHARS = 512

export interface ConversationStreamSession {
  readonly requestId: string
  readonly window: BrowserWindowLike
  readonly senderFrame: WebFrameWithPostMessage
  readonly abortController: AbortController
  readonly port: MessagePortMainLike
  readonly conversationId: string
  readonly branchId: string | null
  readonly botId: string
  readonly executionMode: 'chat'
  stage: StreamLifecycleStage
  sequenceNumber: number
  isCleanedUp: boolean
  hasEmittedTerminal: boolean
  pendingDelta: string
  batchTimer?: ReturnType<typeof setTimeout>
  hasEmittedFirstDelta: boolean
}

/**
 * Normalizes an unknown error into a safe PublicErrorEvent structure.
 */
export function toSafeConversationErrorDto(err: unknown): {
  code: string
  message: string
  retryable: boolean
  partialMessage?: MessageDto
} {
  if (err && typeof err === 'object') {
    const code =
      'code' in err && typeof err.code === 'string' ? err.code : 'CONVERSATION_STREAM_ERROR'
    const retryable =
      'retryable' in err && typeof err.retryable === 'boolean' ? err.retryable : false
    const rawMessage =
      'message' in err && typeof err.message === 'string' ? err.message : String(err)
    const partialMessage =
      'partialMessage' in err && err.partialMessage ? (err.partialMessage as MessageDto) : undefined
    return {
      code,
      message: sanitizeConversationErrorMessage(rawMessage),
      retryable,
      ...(partialMessage ? { partialMessage } : {})
    }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: 'An internal error occurred during conversation streaming.',
    retryable: false
  }
}

export interface ConversationStreamManagerOptions {
  maxStreams?: number
  channelFactory?: MessageChannelFactory
  conversationRepo: ConversationRepository
  deltaBatchIntervalMs?: number
}

/**
 * Manages active streaming conversation turns, MessagePortMain transport,
 * lifecycle cleanup, and scoped cancellation.
 */
export class ConversationStreamManager {
  private readonly maxStreams: number
  private readonly channelFactory: MessageChannelFactory
  private readonly conversationRepo: ConversationRepository
  private readonly deltaBatchIntervalMs: number
  private readonly activeStreams = new Map<string, ConversationStreamSession>()
  private readonly windowListeners = new WeakSet<BrowserWindowLike>()

  constructor(options: ConversationStreamManagerOptions) {
    if (!options?.conversationRepo) {
      throw new Error('ConversationRepository is required for ConversationStreamManager.')
    }
    this.maxStreams = options.maxStreams ?? MAX_CONCURRENT_CONVERSATION_STREAMS_PER_WINDOW
    this.conversationRepo = options.conversationRepo
    this.deltaBatchIntervalMs = Math.max(
      0,
      options.deltaBatchIntervalMs ?? DEFAULT_DELTA_BATCH_INTERVAL_MS
    )
    this.channelFactory =
      options.channelFactory ??
      (() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { MessageChannelMain } = require('electron')
        return new MessageChannelMain()
      })
  }

  private resolveAuthoritativeBotId(conversationId: string): string {
    const conv = this.conversationRepo.getByIdOnly(conversationId)
    if (!conv || typeof conv.botId !== 'string' || conv.botId.trim().length === 0) {
      const err = new Error(
        `Conversation '${conversationId}' not found or has no authoritative Bot.`
      )
      ;(err as unknown as { code: string }).code = 'CONVERSATION_NOT_FOUND'
      throw err
    }
    return conv.botId
  }

  /**
   * Returns the count of active streams, optionally filtered by window.
   */
  public getActiveStreamCount(window?: BrowserWindowLike): number {
    if (!window) {
      return this.activeStreams.size
    }
    let count = 0
    for (const session of this.activeStreams.values()) {
      if (session.window === window) {
        count++
      }
    }
    return count
  }

  /**
   * Returns whether a specific requestId is currently streaming.
   */
  public hasStream(requestId: string): boolean {
    return this.activeStreams.has(requestId)
  }

  /**
   * Starts a new streaming send-message turn:
   * 1. Validates window stream concurrency and unique requestId.
   * 2. Instantiates MessageChannelMain.
   * 3. Transfers port2 to verified senderFrame.
   * 4. Invokes ConversationTurnService.sendMessage.
   * 5. Forwards sanitized turn events across port1.
   * 6. Manages cancellation, error handling, and resource cleanup.
   */
  public async startSendStream(
    window: BrowserWindowLike,
    senderFrame: WebFrameWithPostMessage,
    payload: SendMessageIpcRequest,
    sessionId: SessionId,
    turnService: ConversationTurnService
  ): Promise<{ started: true }> {
    const { requestId, conversationId, content, contentFormat } = payload
    const branchId = payload.branchId ?? null

    this.assertCapacity(window, requestId)
    const authoritativeBotId = this.resolveAuthoritativeBotId(conversationId)

    const { port1, port2 } = this.channelFactory()
    const abortController = new AbortController()

    const session: ConversationStreamSession = {
      requestId,
      window,
      senderFrame,
      abortController,
      port: port1,
      conversationId,
      branchId,
      botId: authoritativeBotId,
      executionMode: 'chat',
      stage: 'preparing',
      sequenceNumber: 1,
      isCleanedUp: false,
      hasEmittedTerminal: false,
      pendingDelta: '',
      hasEmittedFirstDelta: false
    }

    this.activeStreams.set(requestId, session)
    this.attachWindowLifecycle(window)

    // Listen on port1 for cancel message or disconnect
    port1.on('message', (event) => {
      const data = event.data as { type?: string } | undefined
      if (data?.type === 'cancel') {
        this.cancelStream(requestId, window)
      }
    })

    port1.on('close', () => {
      this.cleanupSession(requestId)
    })

    port1.start()

    // Send initial stage change (preparing)
    const initialStageEvent: PublicStageChangeEvent = {
      type: 'stage_change',
      stage: 'preparing',
      requestId,
      conversationId,
      branchId,
      botId: session.botId,
      executionMode: 'chat',
      sequenceNumber: session.sequenceNumber++,
      timestamp: Date.now()
    }
    port1.postMessage(initialStageEvent)

    // Transfer port2 to sender frame
    try {
      senderFrame.postMessage(CONVERSATION_IPC_CHANNELS.STREAM_PORT, { requestId }, [port2])
    } catch (err: unknown) {
      this.cleanupSession(requestId)
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`Failed to transfer stream port to sender frame: ${msg}`, { cause: err })
    }

    // Initiate turn in ConversationTurnService
    let turnStream: ConversationTurnStream
    try {
      turnStream = turnService.sendMessage(
        sessionId,
        {
          conversationId,
          branchId,
          content,
          contentFormat
        },
        { abortSignal: abortController.signal }
      )
    } catch (err) {
      this.cleanupSession(requestId)
      throw err
    }

    // Asynchronously consume stream
    this.consumeTurnStream(session, turnStream).catch((err) => {
      this.emitFallbackErrorAndCleanup(session, err)
    })

    return { started: true }
  }

  /**
   * Starts a streaming retry turn for the latest unanswered user message.
   */
  public async startRetryStream(
    window: BrowserWindowLike,
    senderFrame: WebFrameWithPostMessage,
    payload: RetryTurnIpcRequest,
    sessionId: SessionId,
    turnService: ConversationTurnService
  ): Promise<{ started: true }> {
    const { requestId, conversationId, messageId } = payload
    const branchId = payload.branchId ?? null

    this.assertCapacity(window, requestId)
    const authoritativeBotId = this.resolveAuthoritativeBotId(conversationId)

    const { port1, port2 } = this.channelFactory()
    const abortController = new AbortController()

    const session: ConversationStreamSession = {
      requestId,
      window,
      senderFrame,
      abortController,
      port: port1,
      conversationId,
      branchId,
      botId: authoritativeBotId,
      executionMode: 'chat',
      stage: 'preparing',
      sequenceNumber: 1,
      isCleanedUp: false,
      hasEmittedTerminal: false,
      pendingDelta: '',
      hasEmittedFirstDelta: false
    }

    this.activeStreams.set(requestId, session)
    this.attachWindowLifecycle(window)

    port1.on('message', (event) => {
      const data = event.data as { type?: string } | undefined
      if (data?.type === 'cancel') {
        this.cancelStream(requestId, window)
      }
    })

    port1.on('close', () => {
      this.cleanupSession(requestId)
    })

    port1.start()

    // Send initial stage change (preparing)
    const initialStageEvent: PublicStageChangeEvent = {
      type: 'stage_change',
      stage: 'preparing',
      requestId,
      conversationId,
      branchId,
      botId: session.botId,
      executionMode: 'chat',
      sequenceNumber: session.sequenceNumber++,
      timestamp: Date.now()
    }
    port1.postMessage(initialStageEvent)

    try {
      senderFrame.postMessage(CONVERSATION_IPC_CHANNELS.STREAM_PORT, { requestId }, [port2])
    } catch (err: unknown) {
      this.cleanupSession(requestId)
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`Failed to transfer stream port to sender frame: ${msg}`, { cause: err })
    }

    let turnStream: ConversationTurnStream
    try {
      turnStream = turnService.retryLastUserMessage(
        sessionId,
        {
          conversationId,
          branchId,
          messageId
        },
        { abortSignal: abortController.signal }
      )
    } catch (err) {
      this.cleanupSession(requestId)
      throw err
    }

    this.consumeTurnStream(session, turnStream).catch((err) => {
      this.emitFallbackErrorAndCleanup(session, err)
    })

    return { started: true }
  }

  /**
   * Explicitly cancels an active conversation generation turn.
   * Verifies that the calling window owns the stream before aborting.
   */
  public cancelStream(requestId: string, window?: BrowserWindowLike): boolean {
    const session = this.activeStreams.get(requestId)
    if (!session) {
      // Harmless duplicate or already completed cancel
      return false
    }

    if (window && session.window !== window) {
      const err = new Error('Unauthorized: cannot cancel a generation belonging to another window.')
      ;(err as unknown as { code: string }).code = 'UNAUTHORIZED'
      throw err
    }

    session.abortController.abort()

    if (!session.isCleanedUp && !session.hasEmittedTerminal) {
      if (session.batchTimer) {
        clearTimeout(session.batchTimer)
        session.batchTimer = undefined
      }
      session.pendingDelta = ''
      this.emitTerminalAbortEvent(session)
      this.cleanupSession(requestId, true)
      return true
    }

    this.cleanupSession(requestId, session.hasEmittedTerminal)
    return true
  }

  /**
   * Aborts all active streams associated with a specific BrowserWindow.
   */
  public abortWindowStreams(window: BrowserWindowLike): number {
    let abortedCount = 0
    for (const [requestId, session] of this.activeStreams.entries()) {
      if (session.window === window) {
        session.abortController.abort()
        this.cleanupSession(requestId)
        abortedCount++
      }
    }
    return abortedCount
  }

  private assertCapacity(window: BrowserWindowLike, requestId: string): void {
    const currentWindowStreams = this.getActiveStreamCount(window)
    if (currentWindowStreams >= this.maxStreams) {
      const err = new Error(
        `Maximum concurrent streams limit (${this.maxStreams}) exceeded for this window.`
      )
      ;(err as unknown as { code: string }).code = 'CONCURRENT_TURN_ACTIVE'
      throw err
    }

    if (this.activeStreams.has(requestId)) {
      const err = new Error(`A generation turn with request ID '${requestId}' is already active.`)
      ;(err as unknown as { code: string }).code = 'INVALID_INPUT'
      throw err
    }
  }

  private flushPendingDelta(session: ConversationStreamSession): void {
    if (session.batchTimer) {
      clearTimeout(session.batchTimer)
      session.batchTimer = undefined
    }
    if (
      session.isCleanedUp ||
      session.hasEmittedTerminal ||
      session.abortController.signal.aborted ||
      session.pendingDelta.length === 0
    ) {
      session.pendingDelta = ''
      return
    }

    const batched = session.pendingDelta
    session.pendingDelta = ''
    const deltaEvent: PublicTextDeltaEvent = {
      type: 'text_delta',
      textDelta: batched,
      requestId: session.requestId,
      conversationId: session.conversationId,
      branchId: session.branchId,
      botId: session.botId,
      executionMode: 'chat',
      sequenceNumber: session.sequenceNumber++,
      timestamp: Date.now(),
      stage: 'streaming'
    }
    session.port.postMessage(deltaEvent)
  }

  /**
   * Consumes ConversationTurnStream and emits typed public events across MessagePortMain.
   */
  private async consumeTurnStream(
    session: ConversationStreamSession,
    turnStream: ConversationTurnStream
  ): Promise<void> {
    const { requestId, conversationId, abortController, port } = session

    try {
      let turnResult: ConversationTurnResult | undefined

      for await (const event of turnStream) {
        if (session.isCleanedUp || session.hasEmittedTerminal || abortController.signal.aborted) {
          break
        }

        if (event.type === 'text_delta') {
          if (session.stage !== 'streaming') {
            session.stage = 'streaming'
            const stageEvent: PublicStageChangeEvent = {
              type: 'stage_change',
              stage: 'streaming',
              requestId,
              conversationId,
              branchId: session.branchId,
              botId: session.botId,
              executionMode: 'chat',
              sequenceNumber: session.sequenceNumber++,
              timestamp: Date.now()
            }
            port.postMessage(stageEvent)
          }

          if (event.textDelta.length === 0) {
            continue
          }

          // Emit first token immediately for zero artificial TTFT delay; coalesce subsequent micro-deltas
          if (!session.hasEmittedFirstDelta || this.deltaBatchIntervalMs === 0) {
            session.hasEmittedFirstDelta = true
            session.pendingDelta += event.textDelta
            this.flushPendingDelta(session)
            continue
          }

          session.pendingDelta += event.textDelta
          if (session.pendingDelta.length >= MAX_DELTA_BATCH_BUFFER_CHARS) {
            this.flushPendingDelta(session)
          } else if (!session.batchTimer) {
            session.batchTimer = setTimeout(() => {
              this.flushPendingDelta(session)
            }, this.deltaBatchIntervalMs)
          }
        } else if (event.type === 'finish') {
          this.flushPendingDelta(session)
          session.stage = 'finalizing'
          const finalizingEvent: PublicStageChangeEvent = {
            type: 'stage_change',
            stage: 'finalizing',
            requestId,
            conversationId,
            branchId: session.branchId,
            botId: session.botId,
            executionMode: 'chat',
            sequenceNumber: session.sequenceNumber++,
            timestamp: Date.now()
          }
          port.postMessage(finalizingEvent)

          try {
            turnResult = await turnStream.getResult()
          } catch {
            // Best effort
          }

          session.stage = 'completed'
          session.hasEmittedTerminal = true

          const finishEvent: PublicFinishEvent = {
            type: 'finish',
            finishReason: event.finishReason,
            usage: event.usage
              ? {
                  promptTokens: event.usage.promptTokens,
                  completionTokens: event.usage.completionTokens,
                  totalTokens: event.usage.totalTokens
                }
              : null,
            totalTextLength: event.totalTextLength,
            durationMs: event.durationMs,
            message: event.message,
            userMessage: turnResult?.userMessage,
            requestId,
            conversationId,
            branchId: session.branchId,
            botId: session.botId,
            executionMode: 'chat',
            sequenceNumber: session.sequenceNumber++,
            timestamp: Date.now(),
            stage: 'completed'
          }
          port.postMessage(finishEvent)
          break
        } else if (event.type === 'error') {
          const isCancelled =
            abortController.signal.aborted || event.error.code === 'OPERATION_ABORTED'
          if (isCancelled) {
            if (session.batchTimer) {
              clearTimeout(session.batchTimer)
              session.batchTimer = undefined
            }
            session.pendingDelta = ''
          } else {
            this.flushPendingDelta(session)
          }
          session.stage = isCancelled ? 'cancelled' : 'failed'
          session.hasEmittedTerminal = true

          const errorEvent: PublicErrorEvent = {
            type: 'error',
            error: {
              code: event.error.code,
              message: sanitizeConversationErrorMessage(event.error.message),
              retryable: event.error.retryable
            },
            partialMessage: event.partialMessage,
            requestId,
            conversationId,
            branchId: session.branchId,
            botId: session.botId,
            executionMode: 'chat',
            sequenceNumber: session.sequenceNumber++,
            timestamp: Date.now(),
            stage: session.stage
          }
          port.postMessage(errorEvent)
          break
        }
      }
    } catch (err: unknown) {
      if (!session.isCleanedUp && !session.hasEmittedTerminal && !abortController.signal.aborted) {
        this.emitFallbackErrorAndCleanup(session, err)
      }
    } finally {
      if (!session.isCleanedUp && !session.hasEmittedTerminal) {
        if (abortController.signal.aborted) {
          this.emitTerminalAbortEvent(session)
        } else {
          this.emitFallbackErrorAndCleanup(
            session,
            new Error('Conversation stream ended unexpectedly without a terminal event.')
          )
        }
      }
      this.cleanupSession(requestId, session.hasEmittedTerminal)
    }
  }

  private emitTerminalAbortEvent(session: ConversationStreamSession): void {
    if (session.isCleanedUp || session.hasEmittedTerminal) {
      return
    }
    session.stage = 'cancelled'
    session.hasEmittedTerminal = true
    try {
      const abortEvent: PublicErrorEvent = {
        type: 'error',
        error: {
          code: 'OPERATION_ABORTED',
          message: 'Generation was cancelled by client.',
          retryable: false
        },
        requestId: session.requestId,
        conversationId: session.conversationId,
        branchId: session.branchId,
        botId: session.botId,
        executionMode: 'chat',
        sequenceNumber: session.sequenceNumber++,
        timestamp: Date.now(),
        stage: 'cancelled'
      }
      session.port.postMessage(abortEvent)
    } catch {
      // Port may already be closed
    }
  }

  private emitFallbackErrorAndCleanup(session: ConversationStreamSession, err: unknown): void {
    if (!session.isCleanedUp && !session.hasEmittedTerminal) {
      session.stage = 'failed'
      session.hasEmittedTerminal = true
      try {
        const errorDto = toSafeConversationErrorDto(err)
        const errorEvent: PublicErrorEvent = {
          type: 'error',
          error: {
            code: errorDto.code,
            message: errorDto.message,
            retryable: errorDto.retryable
          },
          partialMessage: errorDto.partialMessage,
          requestId: session.requestId,
          conversationId: session.conversationId,
          branchId: session.branchId,
          botId: session.botId,
          executionMode: 'chat',
          sequenceNumber: session.sequenceNumber++,
          timestamp: Date.now(),
          stage: 'failed'
        }
        session.port.postMessage(errorEvent)
      } catch {
        // Port closed
      }
      this.cleanupSession(session.requestId, true)
    }
  }

  /**
   * Safely closes port and removes session from active map.
   * When deferPortClose is true, delays port.close() briefly so terminal events flush first.
   */
  private cleanupSession(requestId: string, deferPortClose = false): void {
    const session = this.activeStreams.get(requestId)
    if (!session || session.isCleanedUp) {
      return
    }

    session.isCleanedUp = true
    if (session.batchTimer) {
      clearTimeout(session.batchTimer)
      session.batchTimer = undefined
    }
    session.pendingDelta = ''
    this.activeStreams.delete(requestId)

    const closePort = (): void => {
      try {
        session.port.close()
      } catch {
        // Ignore errors closing already-closed ports
      }
    }

    if (deferPortClose) {
      // Allow terminal events (finish/error) to flush across MessagePortMain before closing
      setTimeout(closePort, 20)
    } else {
      closePort()
    }
  }

  /**
   * Attaches window closure and navigation listeners to safely cancel streams.
   */
  private attachWindowLifecycle(window: BrowserWindowLike): void {
    if (this.windowListeners.has(window)) {
      return
    }
    this.windowListeners.add(window)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const win = window as any
    if (typeof win.on === 'function') {
      win.on('closed', () => {
        this.abortWindowStreams(window)
      })
    }

    if (win.webContents && typeof win.webContents.on === 'function') {
      win.webContents.on(
        'did-start-navigation',
        (_event?: unknown, _url?: unknown, isInPlace?: boolean) => {
          if (isInPlace !== true) {
            this.abortWindowStreams(window)
          }
        }
      )
      win.webContents.on('destroyed', () => {
        this.abortWindowStreams(window)
      })
    }
  }
}
