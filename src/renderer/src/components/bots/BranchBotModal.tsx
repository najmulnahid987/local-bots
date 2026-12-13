import { FormEvent, KeyboardEvent, ReactElement, useEffect, useMemo, useState } from 'react'
import { GitBranch, X } from 'lucide-react'
import { BotBridgeError, type BotDto, type BranchBotRequest } from '../../../../shared/bots'

export const BRANCH_COLOR_PALETTE: ReadonlyArray<{ readonly label: string; readonly hex: string }> = [
  { label: 'Blue', hex: '#4f6df0' },
  { label: 'Emerald', hex: '#10b981' },
  { label: 'Amber', hex: '#f59e0b' },
  { label: 'Rose', hex: '#f43f5e' },
  { label: 'Violet', hex: '#8b5cf6' },
  { label: 'Cyan', hex: '#06b6d4' },
  { label: 'Orange', hex: '#f97316' }
]

interface BranchModelOption {
  readonly modelId: string
  readonly label: string
  readonly providerConnectionId: string | null
}

export interface BranchBotModalProps {
  readonly isOpen: boolean
  readonly parentBot: BotDto | null
  readonly defaultColor?: string
  readonly withoutKnowledgeBase?: boolean
  readonly branchBotFn?: (request: BranchBotRequest) => Promise<BotDto>
  readonly onClose: () => void
  readonly onSuccess?: (createdChild: BotDto, selectedColor: string) => void
}

function sanitizeBranchError(err: unknown): string {
  if (err instanceof BotBridgeError) {
    return err.message
  }
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/([A-Z]:\\[^:\s]+|\/[^:\s]+)/gi, '[REDACTED_PATH]')
    .replace(/(sk-proj-|sk-ant-|AIzaSy|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi, '[REDACTED_KEY]')
    .replace(
      /cred_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '[REDACTED_REF]'
    )
}

/**
 * Compact modal dialog for creating an independent child Bot branched from an existing parent Bot.
 * Delegates authorization and configuration snapshot copying strictly to the Main process.
 */
export function BranchBotModal({
  isOpen,
  parentBot,
  defaultColor,
  withoutKnowledgeBase = false,
  branchBotFn,
  onClose,
  onSuccess
}: BranchBotModalProps): ReactElement | null {
  const parentId = parentBot?.id ?? ''
  const [name, setName] = useState<string>('')
  const [selectedModelKey, setSelectedModelKey] = useState<string>('')
  const [selectedColor, setSelectedColor] = useState<string>(defaultColor ?? '#4f6df0')
  const [availableOptions, setAvailableOptions] = useState<readonly BranchModelOption[]>([])
  const [copyFileConnections, setCopyFileConnections] = useState<boolean>(true)
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [prevSessionKey, setPrevSessionKey] = useState<string>(`${parentId}::${String(isOpen)}`)

  const sessionKey = `${parentId}::${String(isOpen)}`
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey)
    setName(parentBot ? `${parentBot.name} Branch` : '')
    setSelectedModelKey(
      parentBot ? `${parentBot.providerConnectionId ?? ''}::${parentBot.modelId}` : ''
    )
    setSelectedColor(defaultColor ?? '#4f6df0')
    setCopyFileConnections(parentBot?.fileAccessMode === 'selected_documents')
    setErrorMessage(null)
    setIsSubmitting(false)
  }

  useEffect(() => {
    if (!isOpen || !parentBot) return
    let active = true

    const loadModels = async (): Promise<void> => {
      const options: BranchModelOption[] = []
      const seen = new Set<string>()
      const pushOption = (opt: BranchModelOption): void => {
        const key = `${opt.providerConnectionId ?? ''}::${opt.modelId}`
        if (seen.has(key)) return
        seen.add(key)
        options.push(opt)
      }

      pushOption({
        modelId: parentBot.modelId,
        label: `${parentBot.modelId} (Parent default)`,
        providerConnectionId: parentBot.providerConnectionId
      })

      try {
        const providersApi = window.api?.providers
        if (providersApi) {
          const [catalog, connections] = await Promise.all([
            providersApi.getCatalog?.() ?? Promise.resolve(null),
            providersApi.listConnections?.() ?? Promise.resolve([])
          ])

          for (const conn of connections) {
            if (conn.providerId === 'ollama' || conn.authMode === 'none') {
              const ollamaModels = await window.api?.ollamaModels?.listInstalledModels?.()
              if (ollamaModels && (ollamaModels.status === 'ready' || ollamaModels.status === 'empty')) {
                for (const m of ollamaModels.models) {
                  pushOption({
                    modelId: m.model.id,
                    label: `${m.model.displayName || m.model.id} (${conn.label})`,
                    providerConnectionId: conn.id
                  })
                }
              }
              continue
            }

            if (conn.availableModels && conn.availableModels.length > 0) {
              for (const mId of conn.availableModels) {
                pushOption({
                  modelId: mId,
                  label: `${mId} (${conn.label})`,
                  providerConnectionId: conn.id
                })
              }
            } else if (catalog?.models) {
              for (const m of catalog.models) {
                if (m.providerId === conn.providerId && m.availability !== 'deprecated') {
                  pushOption({
                    modelId: m.id,
                    label: `${m.displayName || m.id} (${conn.label})`,
                    providerConnectionId: conn.id
                  })
                }
              }
            }
          }
        }
      } catch {
        // Fallback cleanly to parent default model
      }

      if (active) {
        setAvailableOptions(options)
      }
    }

    void loadModels()
    return () => {
      active = false
    }
  }, [isOpen, parentBot])

  const modelOptions = useMemo(() => {
    if (!parentBot) return []
    if (availableOptions.length > 0) return availableOptions
    return [
      {
        modelId: parentBot.modelId,
        label: `${parentBot.modelId} (Parent default)`,
        providerConnectionId: parentBot.providerConnectionId
      }
    ]
  }, [availableOptions, parentBot])

  if (!isOpen || !parentBot) return null

  const showCopyFilesOption =
    !withoutKnowledgeBase && parentBot.fileAccessMode === 'selected_documents'

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape' && !isSubmitting) {
      onClose()
    }
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setErrorMessage('Child Bot name cannot be blank.')
      return
    }

    setIsSubmitting(true)
    setErrorMessage(null)

    try {
      const executeBranch = branchBotFn ?? window.api?.bots?.branch
      if (!executeBranch) {
        throw new BotBridgeError('Bot branching API is unavailable.', 'API_UNAVAILABLE')
      }

      const chosenOpt = modelOptions.find(
        (o) => `${o.providerConnectionId ?? ''}::${o.modelId}` === selectedModelKey
      )
      const modelChanged = chosenOpt && chosenOpt.modelId !== parentBot.modelId
      const connChanged =
        chosenOpt && chosenOpt.providerConnectionId !== parentBot.providerConnectionId

      const request: BranchBotRequest = {
        parentBotId: parentBot.id,
        name: trimmed,
        ...(showCopyFilesOption ? { copyFileConnections } : {}),
        ...(modelChanged ? { modelId: chosenOpt.modelId } : {}),
        ...(connChanged ? { providerConnectionId: chosenOpt.providerConnectionId } : {})
      }
      const created = await executeBranch(request)
      onSuccess?.(created, selectedColor)
      onClose()
    } catch (err) {
      setErrorMessage(sanitizeBranchError(err))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onKeyDown={handleKeyDown}
      role="presentation"
      data-testid="branch-bot-modal-backdrop"
    >
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-bot-title"
        data-testid="branch-bot-modal"
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <GitBranch size={18} className="modal-title-icon text-accent" aria-hidden="true" />
            <h2 id="branch-bot-title" className="modal-title">
              Branch Bot
            </h2>
          </div>
          <button
            type="button"
            className="modal-close-button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close branch Bot dialog"
            data-testid="close-branch-bot-modal-btn"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div
            className="modal-body"
            style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
          >
            <p className="modal-description" style={{ margin: 0 }}>
              Create an independent child Bot from <strong>{parentBot.name}</strong>. Model, system
              instructions, response policy, and tool settings are copied as an initial snapshot;
              conversations and memories start fresh.
            </p>

            {errorMessage && (
              <div
                className="section-alert section-alert-error"
                role="alert"
                data-testid="branch-bot-error"
              >
                {errorMessage}
              </div>
            )}

            <div className="form-group">
              <label htmlFor="branch-bot-name-input" className="form-label">
                Child Bot Name
              </label>
              <input
                id="branch-bot-name-input"
                type="text"
                className="form-input"
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                disabled={isSubmitting}
                autoFocus
                placeholder="Enter child Bot name"
                data-testid="branch-bot-name-input"
              />
            </div>

            <div className="form-group">
              <label htmlFor="branch-bot-model-select" className="form-label">
                Model
              </label>
              <select
                id="branch-bot-model-select"
                className="form-select"
                value={selectedModelKey}
                onChange={(e) => setSelectedModelKey(e.target.value)}
                disabled={isSubmitting}
                data-testid="branch-bot-model-select"
              >
                {modelOptions.map((opt) => {
                  const key = `${opt.providerConnectionId ?? ''}::${opt.modelId}`
                  return (
                    <option key={key} value={key}>
                      {opt.label}
                    </option>
                  )
                })}
              </select>
            </div>

            <div className="form-group">
              <span className="form-label">Branch Color</span>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
                role="radiogroup"
                aria-label="Branch color"
                data-testid="branch-bot-color-picker"
              >
                {BRANCH_COLOR_PALETTE.map((swatch) => {
                  const isActive = selectedColor.toLowerCase() === swatch.hex.toLowerCase()
                  return (
                    <button
                      key={swatch.hex}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      aria-label={swatch.label}
                      title={swatch.label}
                      disabled={isSubmitting}
                      onClick={() => setSelectedColor(swatch.hex)}
                      data-testid={`branch-bot-color-${swatch.label.toLowerCase()}`}
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '999px',
                        backgroundColor: swatch.hex,
                        border: isActive ? '2.5px solid #1e293b' : '2px solid transparent',
                        boxShadow: isActive ? '0 0 0 2px #ffffff inset' : 'none',
                        cursor: 'pointer',
                        padding: 0
                      }}
                    />
                  )
                })}
              </div>
            </div>

            {showCopyFilesOption && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '12.5px',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={copyFileConnections}
                  onChange={(e) => setCopyFileConnections(e.target.checked)}
                  disabled={isSubmitting}
                  data-testid="branch-bot-copy-files-checkbox"
                />
                <span>Copy connected files from parent (Selected documents mode)</span>
              </label>
            )}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
              disabled={isSubmitting}
              data-testid="branch-bot-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={isSubmitting || name.trim().length === 0}
              data-testid="branch-bot-submit-btn"
            >
              {isSubmitting ? 'Creating...' : 'Create Child Bot'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
