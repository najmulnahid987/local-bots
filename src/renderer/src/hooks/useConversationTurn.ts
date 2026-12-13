import { useState, useCallback, useRef, useEffect } from 'react'
import type {
  MessageContentFormat,
  ConversationTurnResultDto,
  ConversationApi,
  StreamLifecycleStage,
  MessageDto
} from '../../../shared/conversations'
import { ConversationBridgeError } from '../../../shared/conversations'
import {
  BotSessionStore,
  sanitizeConversationError,
  toConversationSessionKey,
  useBotSessionStore,
  useConversationSessionSnapshot,
  type TurnError
} from '../contexts/BotSessionContext'

export type { TurnError }

export interface UseConversationTurnOptions {
  readonly conversationId?: string | null
  readonly branchId?: string | null
  readonly botId?: string | null
  readonly api?: ConversationApi
  readonly onFinish?: (result: ConversationTurnResultDto) => void
  readonly onError?: (error: TurnError) => void
}

export interface UseConversationTurnState {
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
  readonly sendMessage: (
    content: string,
    options?: { contentFormat?: MessageContentFormat }
  ) => Promise<ConversationTurnResultDto>
  readonly retryLastUserMessage: (options?: {
    messageId?: string
  }) => Promise<ConversationTurnResultDto>
  readonly cancelGeneration: () => Promise<void>
  readonly resetTurn: () => void
  readonly clearError: () => void
}

/**
 * Custom React hook managing streaming generation turns for Bot conversations.
 * Delegates execution and MessagePort accumulation to BotSessionStore so active
 * turns continue running in the background when the user switches Bots or routes.
 */
export function useConversationTurn(
  options?: UseConversationTurnOptions
): UseConversationTurnState {
  const conversationId = options?.conversationId ?? null
  const branchIdOption = options?.branchId
  const botId = options?.botId ?? null
  const apiOption = options?.api
  const onFinishOption = options?.onFinish
  const onErrorOption = options?.onError
  const sessionKey = toConversationSessionKey(conversationId, branchIdOption) || null

  const ctxStore = useBotSessionStore()
  const [fallbackStore] = useState<BotSessionStore | null>(() =>
    ctxStore ? null : new BotSessionStore()
  )
  const store = ctxStore ?? fallbackStore!

  const snapshot = useConversationSessionSnapshot(conversationId, store, branchIdOption)
  const chat = snapshot.chat

  // Local pre-flight error (used when conversationId is missing or for pre-flight guards
  // that must not clobber an active turn's state)
  const [localError, setLocalError] = useState<TurnError | null>(null)
  const [prevConvIdForErr, setPrevConvIdForErr] = useState<string | null>(sessionKey)
  if (sessionKey !== prevConvIdForErr) {
    setPrevConvIdForErr(sessionKey)
    setLocalError(null)
  }

  const mountedRef = useRef<boolean>(true)
  const activeConvIdRef = useRef<string | null>(conversationId)
  const activeBranchIdRef = useRef<string | null | undefined>(branchIdOption)
  const activeSessionKeyRef = useRef<string | null>(sessionKey)
  const onFinishRef = useRef(onFinishOption)
  const onErrorRef = useRef(onErrorOption)
  const handledCompletionByConvRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    activeConvIdRef.current = conversationId
    activeBranchIdRef.current = branchIdOption
    activeSessionKeyRef.current = sessionKey
    if (sessionKey && !handledCompletionByConvRef.current.has(sessionKey)) {
      handledCompletionByConvRef.current.set(
        sessionKey,
        store.getConversationSnapshot(sessionKey).chat.completionVersion
      )
    }
  }, [conversationId, branchIdOption, sessionKey, store])

  useEffect(() => {
    onFinishRef.current = onFinishOption
  }, [onFinishOption])

  useEffect(() => {
    onErrorRef.current = onErrorOption
  }, [onErrorOption])

  useEffect(() => {
    mountedRef.current = true
    // Re-activate fallback store on StrictMode remount; never cancel active Main streams on unmount
    // so background Bots keep running when switching views.
    if (!ctxStore && fallbackStore) {
      fallbackStore.activate()
    }
    return () => {
      mountedRef.current = false
      // Only dispose the standalone fallback store; never cancel active Main streams on unmount
      // so background Bots keep running when switching views.
      if (!ctxStore && fallbackStore) {
        fallbackStore.dispose()
      }
    }
  }, [ctxStore, fallbackStore])

  // Deliver background completion / error callbacks if a turn completes while this
  // conversation is currently mounted & viewed (e.g. after navigating back mid-stream).
  useEffect(() => {
    if (!sessionKey) return
    const handled = handledCompletionByConvRef.current.get(sessionKey) ?? 0
    if (chat.completionVersion <= handled) {
      return
    }
    handledCompletionByConvRef.current.set(sessionKey, chat.completionVersion)

    if (chat.finishResult && !chat.error) {
      onFinishRef.current?.(chat.finishResult)
    } else if (chat.error) {
      onErrorRef.current?.(chat.error)
    }
  }, [sessionKey, chat.completionVersion, chat.finishResult, chat.error])

  const clearError = useCallback((): void => {
    setLocalError(null)
    store.clearChatError(activeConvIdRef.current, activeBranchIdRef.current)
  }, [store])

  const resetTurn = useCallback((): void => {
    setLocalError(null)
    const convId = activeConvIdRef.current
    const currentKey = activeSessionKeyRef.current
    if (convId && currentKey) {
      store.resetTurn(convId, activeBranchIdRef.current)
      handledCompletionByConvRef.current.set(
        currentKey,
        store.getConversationSnapshot(currentKey).chat.completionVersion
      )
    }
  }, [store])

  const sendMessage = useCallback(
    async (
      content: string,
      turnOptions?: { contentFormat?: MessageContentFormat }
    ): Promise<ConversationTurnResultDto> => {
      const targetConvId = conversationId
      const targetKey = sessionKey
      setLocalError(null)

      if (!targetConvId || !targetKey) {
        const err = new ConversationBridgeError(
          'Cannot send message without an active conversation',
          'NO_CONVERSATION'
        )
        const turnError = sanitizeConversationError(err)
        setLocalError(turnError)
        onErrorRef.current?.(turnError)
        throw err
      }

      if (store.getConversationSnapshot(targetKey).chat.isGenerating) {
        const err = new ConversationBridgeError(
          'Generation already in progress for this conversation',
          'CONCURRENT_TURN_ACTIVE',
          true
        )
        const turnError = sanitizeConversationError(err)
        setLocalError(turnError)
        onErrorRef.current?.(turnError)
        throw err
      }

      const trimmed = content.trim()
      if (!trimmed) {
        const err = new ConversationBridgeError('Message content cannot be blank', 'INVALID_INPUT')
        const turnError = sanitizeConversationError(err)
        setLocalError(turnError)
        onErrorRef.current?.(turnError)
        throw err
      }

      try {
        const result = await store.sendMessage({
          conversationId: targetConvId,
          ...(branchIdOption !== undefined ? { branchId: branchIdOption } : {}),
          botId,
          content: trimmed,
          contentFormat: turnOptions?.contentFormat ?? 'markdown',
          api: apiOption
        })

        if (mountedRef.current && activeSessionKeyRef.current === targetKey) {
          handledCompletionByConvRef.current.set(
            targetKey,
            store.getConversationSnapshot(targetKey).chat.completionVersion
          )
          onFinishRef.current?.(result)
        }

        return result
      } catch (err) {
        const turnError = sanitizeConversationError(err)
        if (mountedRef.current && activeSessionKeyRef.current === targetKey) {
          handledCompletionByConvRef.current.set(
            targetKey,
            store.getConversationSnapshot(targetKey).chat.completionVersion
          )
          const storeError = store.getConversationSnapshot(targetKey).chat.error
          onErrorRef.current?.(storeError ?? turnError)
        }
        throw err
      }
    },
    [conversationId, branchIdOption, sessionKey, botId, apiOption, store]
  )

  const retryLastUserMessage = useCallback(
    async (retryOptions?: { messageId?: string }): Promise<ConversationTurnResultDto> => {
      const targetConvId = conversationId
      const targetKey = sessionKey
      setLocalError(null)

      if (!targetConvId || !targetKey) {
        const err = new ConversationBridgeError(
          'Cannot retry without an active conversation',
          'NO_CONVERSATION'
        )
        const turnError = sanitizeConversationError(err)
        setLocalError(turnError)
        onErrorRef.current?.(turnError)
        throw err
      }

      if (store.getConversationSnapshot(targetKey).chat.isGenerating) {
        const err = new ConversationBridgeError(
          'Generation already in progress for this conversation',
          'CONCURRENT_TURN_ACTIVE',
          true
        )
        const turnError = sanitizeConversationError(err)
        setLocalError(turnError)
        onErrorRef.current?.(turnError)
        throw err
      }

      try {
        const result = await store.retryLastUserMessage({
          conversationId: targetConvId,
          ...(branchIdOption !== undefined ? { branchId: branchIdOption } : {}),
          botId,
          messageId: retryOptions?.messageId,
          api: apiOption
        })

        if (mountedRef.current && activeSessionKeyRef.current === targetKey) {
          handledCompletionByConvRef.current.set(
            targetKey,
            store.getConversationSnapshot(targetKey).chat.completionVersion
          )
          onFinishRef.current?.(result)
        }

        return result
      } catch (err) {
        const turnError = sanitizeConversationError(err)
        if (mountedRef.current && activeSessionKeyRef.current === targetKey) {
          handledCompletionByConvRef.current.set(
            targetKey,
            store.getConversationSnapshot(targetKey).chat.completionVersion
          )
          const storeError = store.getConversationSnapshot(targetKey).chat.error
          onErrorRef.current?.(storeError ?? turnError)
        }
        throw err
      }
    },
    [conversationId, branchIdOption, sessionKey, botId, apiOption, store]
  )

  const cancelGeneration = useCallback(async (): Promise<void> => {
    setLocalError(null)
    await store.cancelGeneration(activeConvIdRef.current, apiOption, activeBranchIdRef.current)
  }, [store, apiOption])

  return {
    isGenerating: chat.isGenerating,
    isCancelling: chat.isCancelling,
    stage: chat.stage,
    streamingText: chat.streamingText,
    firstVisibleTextMs: chat.firstVisibleTextMs,
    activeRequestId: chat.activeRequestId,
    finishResult: chat.finishResult,
    error: localError ?? chat.error,
    completionVersion: chat.completionVersion,
    lastPartialMessage: chat.lastPartialMessage,
    pendingUserMessage: chat.pendingUserMessage,
    sendMessage,
    retryLastUserMessage,
    cancelGeneration,
    resetTurn,
    clearError
  }
}
