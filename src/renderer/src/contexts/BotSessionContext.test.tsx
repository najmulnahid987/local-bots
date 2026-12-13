// @vitest-environment jsdom
import { StrictMode, type ReactElement } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import {
  BotSessionProvider,
  BotSessionProviderIfMissing,
  useBotSessionActivity,
  useBotSessionStore
} from './BotSessionContext'
import { useConversationTurn } from '../hooks/useConversationTurn'
import type {
  ConversationApi,
  ConversationTurnResultDto,
  PublicConversationTurnEvent
} from '../../../shared/conversations'

describe('Renderer: BotSessionContext multi-bot background execution', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('tracks independent concurrent turns across multiple Bots and updates BotActivitySummary', async () => {
    const callbacks = new Map<string, (event: PublicConversationTurnEvent) => void>()
    const resolvers = new Map<string, (result: ConversationTurnResultDto) => void>()

    const mockApi = {
      sendMessage: vi.fn(
        (
          req: { conversationId: string },
          onEvent?: (event: PublicConversationTurnEvent) => void
        ) => {
          if (onEvent) {
            callbacks.set(req.conversationId, onEvent)
          }
          return new Promise<ConversationTurnResultDto>((resolve) => {
            resolvers.set(req.conversationId, resolve)
          })
        }
      ),
      retryLastUserMessage: vi.fn(),
      cancelGeneration: vi.fn(async () => {})
    } as unknown as ConversationApi

    function Harness({
      activeBotId,
      activeConvId
    }: {
      readonly activeBotId: string
      readonly activeConvId: string
    }): ReactElement {
      const turn = useConversationTurn({
        conversationId: activeConvId,
        botId: activeBotId,
        api: mockApi
      })
      const bot1Activity = useBotSessionActivity('bot-1')
      const bot2Activity = useBotSessionActivity('bot-2')

      return (
        <div>
          <span data-testid="active-generating">{String(turn.isGenerating)}</span>
          <span data-testid="active-stream">{turn.streamingText}</span>
          <span data-testid="bot1-working">{String(bot1Activity.isWorking)}</span>
          <span data-testid="bot2-working">{String(bot2Activity.isWorking)}</span>
          <button
            type="button"
            data-testid="send-btn"
            onClick={() => void turn.sendMessage(`Prompt for ${activeBotId}`)}
          >
            Send
          </button>
        </div>
      )
    }

    const { rerender } = render(
      <BotSessionProvider>
        <Harness activeBotId="bot-1" activeConvId="conv-1" />
      </BotSessionProvider>
    )

    expect(screen.getByTestId('bot1-working').textContent).toBe('false')
    expect(screen.getByTestId('bot2-working').textContent).toBe('false')

    // Start Bot 1
    act(() => {
      screen.getByTestId('send-btn').click()
    })
    expect(screen.getByTestId('active-generating').textContent).toBe('true')
    expect(screen.getByTestId('bot1-working').textContent).toBe('true')
    expect(screen.getByTestId('bot2-working').textContent).toBe('false')

    // Switch to Bot 2 and start Bot 2 concurrently
    rerender(
      <BotSessionProvider>
        <Harness activeBotId="bot-2" activeConvId="conv-2" />
      </BotSessionProvider>
    )
    expect(screen.getByTestId('active-generating').textContent).toBe('false')
    expect(screen.getByTestId('bot1-working').textContent).toBe('true')

    act(() => {
      screen.getByTestId('send-btn').click()
    })
    expect(screen.getByTestId('bot1-working').textContent).toBe('true')
    expect(screen.getByTestId('bot2-working').textContent).toBe('true')

    // Stream tokens to Bot 1 while viewing Bot 2
    act(() => {
      callbacks.get('conv-1')?.({
        type: 'text_delta',
        requestId: 'r1',
        botId: 'bot-1',
        conversationId: 'conv-1',
        executionMode: 'chat',
        sequenceNumber: 1,
        timestamp: 1000,
        stage: 'streaming',
        textDelta: 'Background Bot 1 text'
      })
    })

    // Switch back to Bot 1 -> sees live accumulated stream
    rerender(
      <BotSessionProvider>
        <Harness activeBotId="bot-1" activeConvId="conv-1" />
      </BotSessionProvider>
    )
    expect(screen.getByTestId('active-generating').textContent).toBe('true')
    expect(screen.getByTestId('active-stream').textContent).toBe('Background Bot 1 text')

    // Finish Bot 1
    await act(async () => {
      resolvers.get('conv-1')?.({
        finishReason: 'stop',
        durationMs: 120,
        assistantMessage: {
          id: 'msg-1',
          conversationId: 'conv-1',
          role: 'assistant',
          content: 'Background Bot 1 text',
          contentFormat: 'markdown',
          metadata: {},
          createdAt: 2000
        }
      })
    })

    expect(screen.getByTestId('bot1-working').textContent).toBe('false')
    expect(screen.getByTestId('bot2-working').textContent).toBe('true')
  })

  it('BotSessionProviderIfMissing reuses parent store when nested', () => {
    let outerStore: unknown = null
    let innerStore: unknown = null

    function OuterProbe(): ReactElement {
      outerStore = useBotSessionStore()
      return (
        <BotSessionProviderIfMissing>
          <InnerProbe />
        </BotSessionProviderIfMissing>
      )
    }

    function InnerProbe(): null {
      innerStore = useBotSessionStore()
      return null
    }

    render(
      <BotSessionProvider>
        <OuterProbe />
      </BotSessionProvider>
    )

    expect(outerStore).not.toBeNull()
    expect(innerStore).toBe(outerStore)
  })

  it('completes turns and supports Stop under React StrictMode double-mount', async () => {
    const callbacks = new Map<string, (event: PublicConversationTurnEvent) => void>()
    const resolvers = new Map<string, (result: ConversationTurnResultDto) => void>()

    const mockApi = {
      sendMessage: vi.fn(
        (
          req: { conversationId: string; requestId?: string },
          onEvent?: (event: PublicConversationTurnEvent) => void
        ) => {
          if (req.requestId && onEvent) {
            callbacks.set(req.requestId, onEvent)
          }
          return new Promise<ConversationTurnResultDto>((resolve) => {
            if (req.requestId) {
              resolvers.set(req.requestId, resolve)
            }
          })
        }
      ),
      retryLastUserMessage: vi.fn(),
      cancelGeneration: vi.fn(async () => {})
    } as unknown as ConversationApi

    function StrictHarness(): ReactElement {
      const turn = useConversationTurn({
        conversationId: 'conv-strict',
        botId: 'bot-strict',
        api: mockApi
      })
      return (
        <div>
          <span data-testid="strict-generating">{String(turn.isGenerating)}</span>
          <span data-testid="strict-cancelling">{String(turn.isCancelling)}</span>
          <span data-testid="strict-stage">{turn.stage ?? 'none'}</span>
          <span data-testid="strict-stream">{turn.streamingText}</span>
          <span data-testid="strict-req">{turn.activeRequestId ?? 'none'}</span>
          <button
            type="button"
            data-testid="strict-send"
            onClick={() => void turn.sendMessage('hi')}
          >
            Send
          </button>
          <button
            type="button"
            data-testid="strict-stop"
            onClick={() => void turn.cancelGeneration()}
          >
            Stop
          </button>
        </div>
      )
    }

    render(
      <StrictMode>
        <BotSessionProvider>
          <StrictHarness />
        </BotSessionProvider>
      </StrictMode>
    )

    // Turn 1: send "hi", receive answer tokens + finish, verify buffering stops
    act(() => {
      screen.getByTestId('strict-send').click()
    })
    const req1 = screen.getByTestId('strict-req').textContent!
    expect(req1).not.toBe('none')
    expect(screen.getByTestId('strict-generating').textContent).toBe('true')

    act(() => {
      callbacks.get(req1)?.({
        type: 'text_delta',
        requestId: req1,
        botId: 'bot-strict',
        conversationId: 'conv-strict',
        executionMode: 'chat',
        sequenceNumber: 1,
        timestamp: 1000,
        stage: 'streaming',
        textDelta: 'Hello!'
      })
    })
    expect(screen.getByTestId('strict-stream').textContent).toBe('Hello!')

    await act(async () => {
      resolvers.get(req1)?.({
        finishReason: 'stop',
        durationMs: 50,
        assistantMessage: {
          id: 'm1',
          conversationId: 'conv-strict',
          role: 'assistant',
          content: 'Hello!',
          contentFormat: 'markdown',
          metadata: {},
          createdAt: 2000
        }
      })
    })

    expect(screen.getByTestId('strict-generating').textContent).toBe('false')
    expect(screen.getByTestId('strict-stage').textContent).toBe('completed')
    expect(screen.getByTestId('strict-stream').textContent).toBe('')
    expect(screen.getByTestId('strict-req').textContent).toBe('none')

    // Turn 2: immediately send another message and Stop it -> Stop must reset state cleanly
    act(() => {
      screen.getByTestId('strict-send').click()
    })
    expect(screen.getByTestId('strict-generating').textContent).toBe('true')

    await act(async () => {
      screen.getByTestId('strict-stop').click()
    })
    expect(screen.getByTestId('strict-generating').textContent).toBe('false')
    expect(screen.getByTestId('strict-cancelling').textContent).toBe('false')
    expect(screen.getByTestId('strict-req').textContent).toBe('none')
  })

  it('tracks independent concurrent streaming turns per branch within the same canonical conversation', async () => {
    const callbacks = new Map<string, (event: PublicConversationTurnEvent) => void>()
    const resolvers = new Map<string, (result: ConversationTurnResultDto) => void>()

    const branchApi = {
      sendMessage: vi.fn(
        (
          req: { conversationId: string; branchId?: string | null },
          onEvent?: (event: PublicConversationTurnEvent) => void
        ) => {
          const key = req.branchId ?? 'main'
          if (onEvent) callbacks.set(key, onEvent)
          return new Promise<ConversationTurnResultDto>((resolve) => {
            resolvers.set(key, resolve)
          })
        }
      ),
      retryLastUserMessage: vi.fn(),
      cancelGeneration: vi.fn(async () => {})
    } as unknown as ConversationApi

    function BranchHarness({ branchId }: { readonly branchId: string | null }): ReactElement {
      const turn = useConversationTurn({
        conversationId: 'conv-shared',
        branchId,
        botId: 'bot-1',
        api: branchApi
      })
      return (
        <div>
          <span data-testid="branch-generating">{String(turn.isGenerating)}</span>
          <span data-testid="branch-stream">{turn.streamingText}</span>
          <button
            type="button"
            data-testid="branch-send"
            onClick={() => void turn.sendMessage(`Msg on ${branchId ?? 'main'}`)}
          >
            Send
          </button>
        </div>
      )
    }

    const { rerender } = render(
      <BotSessionProvider>
        <BranchHarness branchId="branch-a" />
      </BotSessionProvider>
    )

    act(() => {
      screen.getByTestId('branch-send').click()
    })
    act(() => {
      callbacks.get('branch-a')?.({
        type: 'text_delta',
        requestId: 'req-a',
        conversationId: 'conv-shared',
        branchId: 'branch-a',
        botId: 'bot-1',
        executionMode: 'chat',
        sequenceNumber: 1,
        timestamp: 1000,
        stage: 'streaming',
        textDelta: 'Branch A token'
      })
    })
    expect(screen.getByTestId('branch-generating').textContent).toBe('true')
    expect(screen.getByTestId('branch-stream').textContent).toBe('Branch A token')

    // Switch to Main Trunk -> Main Trunk is idle and unaffected by Branch A
    rerender(
      <BotSessionProvider>
        <BranchHarness branchId={null} />
      </BotSessionProvider>
    )
    expect(screen.getByTestId('branch-generating').textContent).toBe('false')
    expect(screen.getByTestId('branch-stream').textContent).toBe('')

    // Start independent generation on Main Trunk too
    act(() => {
      screen.getByTestId('branch-send').click()
    })
    expect(screen.getByTestId('branch-generating').textContent).toBe('true')

    // Switch back to Branch A -> Branch A's live stream is intact
    rerender(
      <BotSessionProvider>
        <BranchHarness branchId="branch-a" />
      </BotSessionProvider>
    )
    expect(screen.getByTestId('branch-generating').textContent).toBe('true')
    expect(screen.getByTestId('branch-stream').textContent).toBe('Branch A token')
  })
})
