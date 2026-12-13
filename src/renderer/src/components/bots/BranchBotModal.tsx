import { FormEvent, KeyboardEvent, ReactElement, useState } from 'react'
import { GitBranch, X } from 'lucide-react'
import { BotBridgeError, type BotDto, type BranchBotRequest } from '../../../../shared/bots'

export interface BranchBotModalProps {
  readonly isOpen: boolean
  readonly parentBot: BotDto | null
  readonly withoutKnowledgeBase?: boolean
  readonly branchBotFn?: (request: BranchBotRequest) => Promise<BotDto>
  readonly onClose: () => void
  readonly onSuccess?: (createdChild: BotDto) => void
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
  withoutKnowledgeBase = false,
  branchBotFn,
  onClose,
  onSuccess
}: BranchBotModalProps): ReactElement | null {
  const parentId = parentBot?.id ?? ''
  const [name, setName] = useState<string>('')
  const [copyFileConnections, setCopyFileConnections] = useState<boolean>(true)
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [prevSessionKey, setPrevSessionKey] = useState<string>(`${parentId}::${String(isOpen)}`)

  const sessionKey = `${parentId}::${String(isOpen)}`
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey)
    setName(parentBot ? `${parentBot.name} Branch` : '')
    setCopyFileConnections(parentBot?.fileAccessMode === 'selected_documents')
    setErrorMessage(null)
    setIsSubmitting(false)
  }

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

      const request: BranchBotRequest = {
        parentBotId: parentBot.id,
        name: trimmed,
        ...(showCopyFilesOption ? { copyFileConnections } : {})
      }
      const created = await executeBranch(request)
      onSuccess?.(created)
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
