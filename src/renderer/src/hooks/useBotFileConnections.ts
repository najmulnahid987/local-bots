import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BotFileBridgeError,
  type BotFileApi,
  type BotFileConnectionDto,
  type ConnectBotFileRequest,
  type DisconnectBotFileRequest,
  type DisconnectBotFileResultDto,
  type SetBotFileAccessModeRequest,
  type SetBotFileAccessModeResultDto,
  type UpdateBotFileConnectionRoleRequest
} from '../../../shared/bot-files'

export interface UseBotFileConnectionsOptions {
  readonly knowledgeBaseId: string
  readonly enabled?: boolean
  readonly api?: BotFileApi
}

export interface UseBotFileConnectionsState {
  readonly connections: readonly BotFileConnectionDto[]
  readonly isLoading: boolean
  readonly isMutating: boolean
  readonly error: string | null
  readonly refresh: () => Promise<void>
  readonly connectFile: (request: ConnectBotFileRequest) => Promise<BotFileConnectionDto>
  readonly disconnectFile: (
    request: DisconnectBotFileRequest
  ) => Promise<DisconnectBotFileResultDto>
  readonly updateConnectionRole: (
    request: UpdateBotFileConnectionRoleRequest
  ) => Promise<BotFileConnectionDto>
  readonly setAccessMode: (
    request: SetBotFileAccessModeRequest
  ) => Promise<SetBotFileAccessModeResultDto>
  readonly clearError: () => void
}

function sanitizeBotFileError(err: unknown): string {
  if (err instanceof BotFileBridgeError) {
    return err.message
  }
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/[a-zA-Z]:\\[^;*?"<>|\r\n\s]+/g, '[REDACTED_PATH]')
    .replace(/(?:^|\s)(?:\/[a-zA-Z0-9_.-]+){2,}/g, ' [REDACTED_PATH]')
    .replace(/(sk-proj-|sk-ant-|AIzaSy|sk-)[a-zA-Z0-9_\-+/=]{10,}/gi, '[REDACTED_KEY]')
}

/**
 * Manages Bot-to-File connections for the active Knowledge Base with a single
 * KB-wide query per Knowledge Base and typed Main-process mutation wrappers.
 */
export function useBotFileConnections(
  options: UseBotFileConnectionsOptions
): UseBotFileConnectionsState {
  const { knowledgeBaseId, enabled = true, api: apiOption } = options

  const [connections, setConnections] = useState<readonly BotFileConnectionDto[]>([])
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [isMutating, setIsMutating] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)

  const [prevScope, setPrevScope] = useState<string>(`${knowledgeBaseId}::${String(enabled)}`)
  const currentScope = `${knowledgeBaseId}::${String(enabled)}`
  if (currentScope !== prevScope) {
    setPrevScope(currentScope)
    setConnections([])
    setError(null)
    setIsLoading(enabled)
  }

  const mountedRef = useRef<boolean>(true)
  const reqSeqRef = useRef<number>(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const getApi = useCallback((): BotFileApi | null => {
    if (apiOption) return apiOption
    if (typeof window !== 'undefined' && window.api?.botFiles) {
      return window.api.botFiles
    }
    return null
  }, [apiOption])

  const requireApi = useCallback((): BotFileApi => {
    const resolved = getApi()
    if (!resolved) {
      throw new BotFileBridgeError('Bot-File API is unavailable.', 'API_UNAVAILABLE')
    }
    return resolved
  }, [getApi])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const api = getApi()
    if (!api) {
      return
    }

    let isCurrent = true
    const reqId = ++reqSeqRef.current

    const fetchConnections = async (): Promise<void> => {
      try {
        const list = await api.listByKnowledgeBase()
        if (isCurrent && mountedRef.current && reqId === reqSeqRef.current) {
          setConnections(list)
          setError(null)
        }
      } catch (err) {
        if (isCurrent && mountedRef.current && reqId === reqSeqRef.current) {
          setError(sanitizeBotFileError(err))
        }
      } finally {
        if (isCurrent && mountedRef.current && reqId === reqSeqRef.current) {
          setIsLoading(false)
        }
      }
    }

    void fetchConnections()

    return () => {
      isCurrent = false
    }
  }, [knowledgeBaseId, enabled, getApi])

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled) return

    const api = getApi()
    if (!api) return

    const reqId = ++reqSeqRef.current
    try {
      const list = await api.listByKnowledgeBase()
      if (mountedRef.current && reqId === reqSeqRef.current) {
        setConnections(list)
        setError(null)
      }
    } catch (err) {
      if (mountedRef.current && reqId === reqSeqRef.current) {
        setError(sanitizeBotFileError(err))
      }
    } finally {
      if (mountedRef.current && reqId === reqSeqRef.current) {
        setIsLoading(false)
      }
    }
  }, [enabled, getApi])

  const connectFile = useCallback(
    async (request: ConnectBotFileRequest): Promise<BotFileConnectionDto> => {
      setIsMutating(true)
      try {
        const api = requireApi()
        const created = await api.connect(request)
        if (mountedRef.current) {
          setConnections((prev) => [
            ...prev.filter((c) => !(c.botId === created.botId && c.sourceId === created.sourceId)),
            created
          ])
          setError(null)
        }
        return created
      } catch (err) {
        const msg = sanitizeBotFileError(err)
        if (mountedRef.current) {
          setError(msg)
        }
        throw err
      } finally {
        if (mountedRef.current) {
          setIsMutating(false)
        }
      }
    },
    [requireApi]
  )

  const disconnectFile = useCallback(
    async (request: DisconnectBotFileRequest): Promise<DisconnectBotFileResultDto> => {
      setIsMutating(true)
      try {
        const api = requireApi()
        const res = await api.disconnect(request)
        if (mountedRef.current) {
          setConnections((prev) =>
            prev.filter((c) => !(c.botId === request.botId && c.sourceId === request.sourceId))
          )
          setError(null)
        }
        return res
      } catch (err) {
        const msg = sanitizeBotFileError(err)
        if (mountedRef.current) {
          setError(msg)
        }
        throw err
      } finally {
        if (mountedRef.current) {
          setIsMutating(false)
        }
      }
    },
    [requireApi]
  )

  const updateConnectionRole = useCallback(
    async (request: UpdateBotFileConnectionRoleRequest): Promise<BotFileConnectionDto> => {
      setIsMutating(true)
      try {
        const api = requireApi()
        const updated = await api.updateRole(request)
        if (mountedRef.current) {
          setConnections((prev) =>
            prev.map((c) =>
              c.botId === updated.botId && c.sourceId === updated.sourceId ? updated : c
            )
          )
          setError(null)
        }
        return updated
      } catch (err) {
        const msg = sanitizeBotFileError(err)
        if (mountedRef.current) {
          setError(msg)
        }
        throw err
      } finally {
        if (mountedRef.current) {
          setIsMutating(false)
        }
      }
    },
    [requireApi]
  )

  const setAccessMode = useCallback(
    async (request: SetBotFileAccessModeRequest): Promise<SetBotFileAccessModeResultDto> => {
      setIsMutating(true)
      try {
        const api = requireApi()
        const res = await api.setAccessMode(request)
        if (mountedRef.current) {
          setError(null)
        }
        return res
      } catch (err) {
        const msg = sanitizeBotFileError(err)
        if (mountedRef.current) {
          setError(msg)
        }
        throw err
      } finally {
        if (mountedRef.current) {
          setIsMutating(false)
        }
      }
    },
    [requireApi]
  )

  const clearError = useCallback((): void => {
    setError(null)
  }, [])

  return {
    connections,
    isLoading,
    isMutating,
    error,
    refresh,
    connectFile,
    disconnectFile,
    updateConnectionRole,
    setAccessMode,
    clearError
  }
}
