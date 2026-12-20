// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { ConversationComposer } from './ConversationComposer'
import type { BotDto } from '../../../../shared/bots'

describe('Renderer: ConversationComposer (Agent Task Mode & Permissions)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const sampleBotWithoutWorkspaceTools: BotDto = {
    id: 'bot-01',
    knowledgeBaseId: 'kb-01',
    name: 'KB Bot',
    description: 'Knowledge base only bot',
    systemPrompt: 'You are helpful.',
    providerConnectionId: 'conn-01',
    modelId: 'gpt-6-luna',
    responsePolicy: 'balanced_kb_first',
    enabledTools: ['search_knowledge_base', 'read_knowledge_source'],
    status: 'active',
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  }

  const sampleBotWithWorkspaceTools: BotDto = {
    id: 'bot-02',
    knowledgeBaseId: 'kb-01',
    name: 'Full Agent Bot',
    description: 'Bot with filesystem access',
    systemPrompt: 'You are helpful.',
    providerConnectionId: 'conn-01',
    modelId: 'gpt-6-luna',
    responsePolicy: 'balanced_kb_first',
    enabledTools: [
      'search_knowledge_base',
      'read_knowledge_source',
      'search_workspace_files',
      'read_workspace_file'
    ],
    status: 'active',
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  }

  it('renders in Chat mode by default', () => {
    const handleSend = vi.fn().mockResolvedValue(undefined)
    render(
      <ConversationComposer
        bot={sampleBotWithoutWorkspaceTools}
        onSend={handleSend}
        isGenerating={false}
      />
    )

    const chatBtn = screen.getByTestId('composer-mode-chat-btn')
    const agentBtn = screen.getByTestId('composer-mode-agent-btn')

    expect(chatBtn.getAttribute('aria-pressed')).toBe('true')
    expect(agentBtn.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByTestId('send-message-btn')).toBeDefined()
    expect(screen.queryByTestId('workspace-access-checkbox')).toBeNull()
  })

  it('sends ordinary chat message via onSend in Chat mode', async () => {
    const handleSend = vi.fn().mockResolvedValue(undefined)
    const handleDispatch = vi.fn().mockResolvedValue(undefined)

    render(
      <ConversationComposer
        bot={sampleBotWithoutWorkspaceTools}
        onSend={handleSend}
        onDispatchTask={handleDispatch}
        isGenerating={false}
      />
    )

    const textarea = screen.getByTestId('message-input')
    fireEvent.change(textarea, { target: { value: 'Hello assistant' } })

    const sendBtn = screen.getByTestId('send-message-btn')
    expect(sendBtn.getAttribute('disabled')).toBeNull()
    fireEvent.click(sendBtn)

    await waitFor(() => {
      expect(handleSend).toHaveBeenCalledWith('Hello assistant')
      expect(handleDispatch).not.toHaveBeenCalled()
    })
  })

  it('disables workspace folder checkbox if bot does not possess workspace tools', () => {
    render(
      <ConversationComposer
        bot={sampleBotWithoutWorkspaceTools}
        onSend={vi.fn()}
        isGenerating={false}
      />
    )

    fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))

    const checkbox = screen.getByTestId('workspace-access-checkbox') as HTMLInputElement
    expect(checkbox.disabled).toBe(true)
    expect(checkbox.checked).toBe(false)
  })

  it('enables workspace folder checkbox if bot has workspace tools', () => {
    render(
      <ConversationComposer
        bot={sampleBotWithWorkspaceTools}
        onSend={vi.fn()}
        isGenerating={false}
      />
    )

    fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))

    const checkbox = screen.getByTestId('workspace-access-checkbox') as HTMLInputElement
    expect(checkbox.disabled).toBe(false)
    expect(checkbox.checked).toBe(false)

    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
  })

  it('dispatches task via onDispatchTask with workspaceAccessRequested flag', async () => {
    const handleSend = vi.fn().mockResolvedValue(undefined)
    const handleDispatch = vi.fn().mockResolvedValue(undefined)

    render(
      <ConversationComposer
        bot={sampleBotWithWorkspaceTools}
        onSend={handleSend}
        onDispatchTask={handleDispatch}
        isGenerating={false}
      />
    )

    fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))

    const checkbox = screen.getByTestId('workspace-access-checkbox')
    fireEvent.click(checkbox)

    const textarea = screen.getByTestId('message-input')
    fireEvent.change(textarea, { target: { value: 'Audit the package.json dependencies' } })

    const dispatchBtn = screen.getByTestId('dispatch-task-btn')
    fireEvent.click(dispatchBtn)

    await waitFor(() => {
      expect(handleDispatch).toHaveBeenCalledWith('Audit the package.json dependencies', true)
      expect(handleSend).not.toHaveBeenCalled()
    })
  })

  it('shows Stop button when task is running and invokes onStop', async () => {
    const handleStop = vi.fn().mockResolvedValue(undefined)

    render(
      <ConversationComposer
        bot={sampleBotWithWorkspaceTools}
        onSend={vi.fn()}
        onStop={handleStop}
        isGenerating={false}
        isTaskRunning={true}
      />
    )

    const stopBtn = screen.getByTestId('stop-generation-btn')
    expect(stopBtn).toBeDefined()

    fireEvent.click(stopBtn)
    await waitFor(() => {
      expect(handleStop).toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // Step 12.6 Scenarios 29 - 33b: Mode Separation and UI Experience
  // -------------------------------------------------------------------------
  describe('Step 12.6 UI Mode Separation Tests (Scenarios 29 - 33b)', () => {
    const sampleToollessBot: BotDto = {
      id: 'bot-03',
      knowledgeBaseId: 'kb-01',
      name: 'Toolless Bot',
      description: 'Bot with 0 tools',
      systemPrompt: 'Conversational',
      providerConnectionId: 'conn-01',
      modelId: 'gpt-6-luna',
      responsePolicy: 'balanced_kb_first',
      enabledTools: [],
      status: 'active',
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }

    it('29. Default mode is chat when composer renders', () => {
      render(
        <ConversationComposer
          bot={sampleBotWithoutWorkspaceTools}
          onSend={vi.fn()}
          isGenerating={false}
        />
      )

      const chatBtn = screen.getByTestId('composer-mode-chat-btn')
      const agentBtn = screen.getByTestId('composer-mode-agent-btn')

      expect(chatBtn.getAttribute('aria-pressed')).toBe('true')
      expect(agentBtn.getAttribute('aria-pressed')).toBe('false')
      expect(screen.queryByTestId('agent-tools-info')).toBeNull()
      expect(screen.queryByTestId('agent-no-tools-warning')).toBeNull()
    })

    it('30. Mode indicator is visible and shows tool badges when Agent mode is selected', () => {
      render(
        <ConversationComposer
          bot={sampleBotWithoutWorkspaceTools}
          onSend={vi.fn()}
          isGenerating={false}
        />
      )

      const agentBtn = screen.getByTestId('composer-mode-agent-btn')
      fireEvent.click(agentBtn)

      expect(agentBtn.getAttribute('aria-pressed')).toBe('true')
      const chatBtn = screen.getByTestId('composer-mode-chat-btn')
      expect(chatBtn.getAttribute('aria-pressed')).toBe('false')

      // Context panel with enabled tools badge
      const infoPanel = screen.getByTestId('agent-tools-info')
      expect(infoPanel).toBeDefined()
      const countBadge = screen.getByTestId('agent-tools-count-badge')
      expect(countBadge.textContent).toContain('2 tools enabled')
    })

    it('31. Explicit mode switch: typing does not switch mode, switching bot resets mode to chat', () => {
      const { rerender } = render(
        <ConversationComposer
          bot={sampleBotWithoutWorkspaceTools}
          onSend={vi.fn()}
          isGenerating={false}
        />
      )

      // Type text in chat mode
      const input = screen.getByTestId('message-input')
      fireEvent.change(input, { target: { value: 'execute task search_knowledge_base' } })

      // Mode remains Chat
      expect(screen.getByTestId('composer-mode-chat-btn').getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByTestId('composer-mode-agent-btn').getAttribute('aria-pressed')).toBe(
        'false'
      )

      // Explicitly click Agent mode
      fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))
      expect(screen.getByTestId('composer-mode-agent-btn').getAttribute('aria-pressed')).toBe(
        'true'
      )

      // Rerender with a different bot
      rerender(
        <ConversationComposer
          bot={sampleBotWithWorkspaceTools}
          onSend={vi.fn()}
          isGenerating={false}
        />
      )

      // Mode resets automatically to Chat
      expect(screen.getByTestId('composer-mode-chat-btn').getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByTestId('composer-mode-agent-btn').getAttribute('aria-pressed')).toBe(
        'false'
      )
    })

    it('32. Switching modes does not alter Bot permissions or response policy', () => {
      const initialTools = [...sampleBotWithoutWorkspaceTools.enabledTools]
      const initialPolicy = sampleBotWithoutWorkspaceTools.responsePolicy

      render(
        <ConversationComposer
          bot={sampleBotWithoutWorkspaceTools}
          onSend={vi.fn()}
          isGenerating={false}
        />
      )

      // Toggle to Agent
      fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))
      // Toggle back to Chat
      fireEvent.click(screen.getByTestId('composer-mode-chat-btn'))

      // Bot object untouched
      expect(sampleBotWithoutWorkspaceTools.enabledTools).toEqual(initialTools)
      expect(sampleBotWithoutWorkspaceTools.responsePolicy).toBe(initialPolicy)
    })

    it('33b. Bot with 0 enabled tools in Agent mode displays warning and disables submission', () => {
      const handleDispatch = vi.fn()
      render(
        <ConversationComposer
          bot={sampleToollessBot}
          onSend={vi.fn()}
          onDispatchTask={handleDispatch}
          isGenerating={false}
        />
      )

      fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))

      // Shows warning banner
      const warningBanner = screen.getByTestId('agent-no-tools-warning')
      expect(warningBanner.textContent).toContain(
        'This Bot has no enabled tools. Configure tools in Bot settings to execute Agent tasks.'
      )

      // Type some task text
      const input = screen.getByTestId('message-input')
      fireEvent.change(input, { target: { value: 'Perform analysis' } })

      // Dispatch button is disabled
      const dispatchBtn = screen.getByTestId('dispatch-task-btn')
      expect(dispatchBtn.getAttribute('disabled')).not.toBeNull()

      fireEvent.click(dispatchBtn)
      expect(handleDispatch).not.toHaveBeenCalled()
    })

    it('34. clears buffering/submitting lock when switching to another Bot while previous Bot send is still in-flight', async () => {
      const pendingSend = new Promise<void>(() => {})
      const handleSend = vi.fn().mockReturnValue(pendingSend)

      const { rerender } = render(
        <ConversationComposer
          bot={sampleBotWithoutWorkspaceTools}
          onSend={handleSend}
          isGenerating={false}
        />
      )

      const textarea = screen.getByTestId('message-input') as HTMLTextAreaElement
      fireEvent.change(textarea, { target: { value: 'Message for Bot 1' } })
      fireEvent.click(screen.getByTestId('send-message-btn'))

      expect(handleSend).toHaveBeenCalledTimes(1)
      expect((screen.getByTestId('message-input') as HTMLTextAreaElement).disabled).toBe(true)

      // Switch to Bot 2 while Bot 1's send promise is still pending
      rerender(
        <ConversationComposer
          bot={sampleBotWithWorkspaceTools}
          onSend={vi.fn().mockResolvedValue(undefined)}
          isGenerating={false}
        />
      )

      const bot2Textarea = screen.getByTestId('message-input') as HTMLTextAreaElement
      expect(bot2Textarea.disabled).toBe(false)
      expect(bot2Textarea.value).toBe('')
      fireEvent.change(bot2Textarea, { target: { value: 'Message for Bot 2' } })
      expect((screen.getByTestId('send-message-btn') as HTMLButtonElement).disabled).toBe(false)
    })

    it('35. warns user and disables Dispatch Task in Agent Mode when model does not support tool calling', () => {
      const handleDispatch = vi.fn().mockResolvedValue(undefined)
      const handleSend = vi.fn().mockResolvedValue(undefined)

      render(
        <ConversationComposer
          bot={sampleBotWithWorkspaceTools}
          modelSupportsTools={false}
          onSend={handleSend}
          onDispatchTask={handleDispatch}
          isGenerating={false}
        />
      )

      // Chat mode remains usable
      const input = screen.getByTestId('message-input')
      fireEvent.change(input, { target: { value: 'Hello in chat' } })
      expect(screen.getByTestId('send-message-btn').getAttribute('disabled')).toBeNull()

      // Switch to Agent Task mode
      fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))

      const warning = screen.getByTestId('agent-model-unsupported-warning')
      expect(warning.textContent).toContain('gpt-6-luna')
      expect(warning.textContent).toContain('does not support Agent Mode (native tool calling)')
      expect(screen.queryByTestId('workspace-access-checkbox')).toBeNull()

      const dispatchBtn = screen.getByTestId('dispatch-task-btn')
      expect(dispatchBtn.getAttribute('disabled')).not.toBeNull()

      fireEvent.click(dispatchBtn)
      expect(handleDispatch).not.toHaveBeenCalled()
    })

    it('36. allows Dispatch Task in Agent Mode when modelSupportsTools is true', async () => {
      const handleDispatch = vi.fn().mockResolvedValue(undefined)

      render(
        <ConversationComposer
          bot={sampleBotWithoutWorkspaceTools}
          modelSupportsTools={true}
          onSend={vi.fn()}
          onDispatchTask={handleDispatch}
          isGenerating={false}
        />
      )

      fireEvent.click(screen.getByTestId('composer-mode-agent-btn'))
      expect(screen.queryByTestId('agent-model-unsupported-warning')).toBeNull()

      const input = screen.getByTestId('message-input')
      fireEvent.change(input, { target: { value: 'Run KB task' } })

      const dispatchBtn = screen.getByTestId('dispatch-task-btn')
      expect(dispatchBtn.getAttribute('disabled')).toBeNull()

      fireEvent.click(dispatchBtn)
      await waitFor(() => {
        expect(handleDispatch).toHaveBeenCalledWith('Run KB task', false)
      })
    })
  })
})
