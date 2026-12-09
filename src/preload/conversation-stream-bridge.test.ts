import { EventEmitter } from 'node:events'
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn() }
}))

import { executeConversationStreamTurn } from './index'
import {
  CONVERSATION_IPC_CHANNELS,
  type PublicConversationTurnEvent
} from '../shared/conversations'

class MockPort extends EventEmitter {
  public onmessage: ((ev: { data: PublicConversationTurnEvent }) => void) | null = null
  public onmessageerror: (() => void) | null = null
  public closed = false
  public started = false

  public start(): void {
    this.started = true
  }

  public close(): void {
    this.closed = true
  }

  public addEventListener(event: string, listener: (...args: unknown[]) => void): void {
    this.once(event, listener)
  }

  public removeEventListener(event: string, listener: (...args: unknown[]) => void): void {
    this.off(event, listener)
  }
}

function createMockIpc(): {
  emitter: EventEmitter
  invoke: ReturnType<typeof vi.fn>
  on: (channel: string, listener: (...args: unknown[]) => void) => EventEmitter
  removeListener: (channel: string, listener: (...args: unknown[]) => void) => EventEmitter
} {
  const emitter = new EventEmitter()
  return {
    emitter,
    invoke: vi.fn(),
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      emitter.on(channel, listener)
      return emitter
    },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      emitter.removeListener(channel, listener)
      return emitter
    }
  }
}

describe('Preload executeConversationStreamTurn MessagePort lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('1. resolves finish cleanly and ignores duplicate terminal messages', async () => {
    const ipc = createMockIpc()
    const port = new MockPort()
    const events: PublicConversationTurnEvent[] = []

    ipc.invoke.mockImplementation(async () => {
      ipc.emitter.emit(
        CONVERSATION_IPC_CHANNELS.STREAM_PORT,
        { ports: [port] },
        { requestId: 'req-1' }
      )
      return { started: true }
    })

    const promise = executeConversationStreamTurn(
      ipc as never,
      CONVERSATION_IPC_CHANNELS.SEND_MESSAGE,
      { requestId: 'req-1' },
      'req-1',
      (e) => events.push(e)
    )

    // Allow port transfer promise to attach handlers
    await new Promise((r) => setTimeout(r, 10))
    expect(port.started).toBe(true)

    const finishMsg = {
      type: 'finish',
      finishReason: 'stop',
      usage: null,
      totalTextLength: 2,
      durationMs: 50,
      message: {
        id: 'm1',
        conversationId: 'c1',
        role: 'assistant',
        content: 'OK',
        contentFormat: 'markdown',
        metadata: {},
        createdAt: 1
      },
      requestId: 'req-1',
      conversationId: 'c1',
      botId: 'b1',
      executionMode: 'chat',
      sequenceNumber: 1,
      timestamp: 1,
      stage: 'completed'
    } as unknown as PublicConversationTurnEvent

    port.onmessage?.({ data: finishMsg })
    // Duplicate error after finish must be ignored
    port.onmessage?.({
      data: {
        ...finishMsg,
        type: 'error',
        error: { code: 'TIMEOUT', message: 'late', retryable: true }
      } as unknown as PublicConversationTurnEvent
    })

    const result = await promise
    expect(result.assistantMessage.content).toBe('OK')
    expect(port.closed).toBe(true)
    expect(events).toHaveLength(1)
  })

  it('2. does not expire port-transfer timeout while pre-turn Main preparation is still running', async () => {
    const ipc = createMockIpc()
    const port = new MockPort()

    ipc.invoke.mockImplementation(async () => {
      // Simulate pre-turn discovery taking 60ms (> 30ms portTransferTimeoutMs)
      await new Promise((r) => setTimeout(r, 60))
      ipc.emitter.emit(
        CONVERSATION_IPC_CHANNELS.STREAM_PORT,
        { ports: [port] },
        { requestId: 'req-slow-prep' }
      )
      return { started: true }
    })

    const promise = executeConversationStreamTurn(
      ipc as never,
      CONVERSATION_IPC_CHANNELS.SEND_MESSAGE,
      { requestId: 'req-slow-prep' },
      'req-slow-prep',
      undefined,
      30
    )

    await new Promise((r) => setTimeout(r, 80))
    port.onmessage?.({
      data: {
        type: 'finish',
        finishReason: 'stop',
        usage: null,
        totalTextLength: 2,
        durationMs: 80,
        message: {
          id: 'm2',
          conversationId: 'c1',
          role: 'assistant',
          content: 'Hi',
          contentFormat: 'markdown',
          metadata: {},
          createdAt: 1
        },
        requestId: 'req-slow-prep',
        conversationId: 'c1',
        botId: 'b1',
        executionMode: 'chat',
        sequenceNumber: 1,
        timestamp: 1,
        stage: 'completed'
      } as unknown as PublicConversationTurnEvent
    })

    const result = await promise
    expect(result.assistantMessage.content).toBe('Hi')
  })

  it('3. rejects cleanly when Main rejects before port transfer and removes listeners', async () => {
    const ipc = createMockIpc()
    ipc.invoke.mockRejectedValueOnce(
      new Error(JSON.stringify({ code: 'NOT_FOUND', message: 'Bot missing' }))
    )

    await expect(
      executeConversationStreamTurn(
        ipc as never,
        CONVERSATION_IPC_CHANNELS.SEND_MESSAGE,
        { requestId: 'req-reject' },
        'req-reject'
      )
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Bot missing'
    })
    expect(ipc.emitter.listenerCount(CONVERSATION_IPC_CHANNELS.STREAM_PORT)).toBe(0)
  })

  it('4. rejects cleanly on port messageerror, unexpected port close, and missing port transfer', async () => {
    // 4a. messageerror
    const ipcErr = createMockIpc()
    const portErr = new MockPort()
    ipcErr.invoke.mockImplementation(async () => {
      ipcErr.emitter.emit(
        CONVERSATION_IPC_CHANNELS.STREAM_PORT,
        { ports: [portErr] },
        { requestId: 'req-msgerr' }
      )
      return { started: true }
    })
    const pErr = executeConversationStreamTurn(
      ipcErr as never,
      CONVERSATION_IPC_CHANNELS.SEND_MESSAGE,
      { requestId: 'req-msgerr' },
      'req-msgerr'
    )
    await new Promise((r) => setTimeout(r, 10))
    portErr.onmessageerror?.()
    await expect(pErr).rejects.toMatchObject({ code: 'STREAM_ERROR' })
    expect(portErr.closed).toBe(true)

    // 4b. unexpected close
    const ipcClose = createMockIpc()
    const portClose = new MockPort()
    ipcClose.invoke.mockImplementation(async () => {
      ipcClose.emitter.emit(
        CONVERSATION_IPC_CHANNELS.STREAM_PORT,
        { ports: [portClose] },
        { requestId: 'req-close' }
      )
      return { started: true }
    })
    const pClose = executeConversationStreamTurn(
      ipcClose as never,
      CONVERSATION_IPC_CHANNELS.SEND_MESSAGE,
      { requestId: 'req-close' },
      'req-close'
    )
    await new Promise((r) => setTimeout(r, 10))
    portClose.emit('close')
    await expect(pClose).rejects.toMatchObject({ code: 'STREAM_CLOSED' })

    // 4c. port never arrives after invoke resolves
    const ipcTimeout = createMockIpc()
    ipcTimeout.invoke.mockResolvedValueOnce({ started: true })
    await expect(
      executeConversationStreamTurn(
        ipcTimeout as never,
        CONVERSATION_IPC_CHANNELS.SEND_MESSAGE,
        { requestId: 'req-noport' },
        'req-noport',
        undefined,
        25
      )
    ).rejects.toMatchObject({ code: 'STREAM_TIMEOUT' })
    expect(ipcTimeout.emitter.listenerCount(CONVERSATION_IPC_CHANNELS.STREAM_PORT)).toBe(0)
  })
})
