import {
  ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
  KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { AlertCircle, Loader2, Maximize2, Minus, PanelRight, Plus } from 'lucide-react'
import type { KnowledgeBaseDto } from '../../../../../shared/knowledge-bases'
import type { BotDto } from '../../../../../shared/bots'
import type { KnowledgeSourceDto } from '../../../../../shared/knowledge-documents'
import { useBotSessionActivity } from '../../../contexts/BotSessionContext'
import { CanvasBotQuickChat } from './CanvasBotQuickChat'
import {
  type CanvasViewTransform,
  type Point2D,
  centroid,
  clamp,
  computeFitView,
  defaultFileLayout,
  defaultLayout,
  hubOf,
  hullOf,
  loadCanvasPositions,
  saveCanvasPositions,
  truncateLabel
} from './canvas-geometry'

export interface CanvasViewportProps {
  readonly knowledgeBase: KnowledgeBaseDto
  readonly bots: readonly BotDto[]
  readonly documents?: readonly KnowledgeSourceDto[]
  readonly isLoading: boolean
  readonly error: string | null
  readonly selectedBotId: string | null
  readonly quickChatBotId: string | null
  readonly isPanelOpen: boolean
  readonly onTogglePanel: () => void
  readonly onHoverBot: (bot: BotDto) => void
  readonly onSelectBot: (bot: BotDto) => void
  readonly onSendQuickChatPrompt: (bot: BotDto, text: string) => void
  readonly onOpenBotConversation: (bot: BotDto) => void
  readonly onCloseQuickChat: () => void
  readonly onCreateBot: () => void
  readonly onRetry: () => void
  readonly withoutKnowledgeBase?: boolean
}

interface DragState {
  readonly nodeKey: string | null
  readonly startClientX: number
  readonly startClientY: number
  readonly startViewX: number
  readonly startViewY: number
  readonly startNodeX: number
  readonly startNodeY: number
  moved: boolean
}

function getFileExtensionLabel(doc: KnowledgeSourceDto): string {
  if (doc.fileType && doc.fileType.trim().length > 0) {
    return doc.fileType.trim().toUpperCase().slice(0, 5)
  }
  const dotIdx = doc.originalFileName.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < doc.originalFileName.length - 1) {
    return doc.originalFileName
      .slice(dotIdx + 1)
      .toUpperCase()
      .slice(0, 5)
  }
  return 'FILE'
}

interface CanvasFileNodeProps {
  readonly doc: KnowledgeSourceDto
  readonly point: Point2D
}

function CanvasFileNode({ doc, point }: CanvasFileNodeProps): ReactElement {
  const ext = getFileExtensionLabel(doc)
  const displayName = truncateLabel(doc.originalFileName, 15)
  return (
    <g
      className="kb-canvas-file-node"
      data-doc-id={doc.id}
      data-testid={`canvas-file-node-${doc.id}`}
      transform={`translate(${point.x.toFixed(1)}, ${point.y.toFixed(1)})`}
      tabIndex={0}
      role="img"
      aria-label={`${doc.originalFileName} (${ext})`}
    >
      <title>{`${doc.originalFileName} — drag to move`}</title>
      <rect x={-26} y={-26} width={52} height={62} rx={8} fill="transparent" />
      <path
        className="kb-canvas-file-page"
        d="M -11 -22 L 5 -22 L 15 -12 L 15 16 A 2.5 2.5 0 0 1 12.5 18.5 L -11 18.5 A 2.5 2.5 0 0 1 -13.5 16 L -13.5 -19.5 A 2.5 2.5 0 0 1 -11 -22 Z"
      />
      <path className="kb-canvas-file-fold" d="M 5 -22 L 5 -12 L 15 -12" />
      <rect className="kb-canvas-file-ext-bg" x={-21} y={-5} width={28} height={14} rx={3.5} />
      <text
        className="kb-canvas-file-ext-text"
        x={-7}
        y={4.8}
        textAnchor="middle"
        fontSize={ext.length >= 4 ? '7.2' : '8.2'}
      >
        {ext}
      </text>
      <text className="kb-canvas-file-title" y={30} textAnchor="middle">
        {displayName}
      </text>
    </g>
  )
}

interface CanvasBotNodeProps {
  readonly bot: BotDto
  readonly point: Point2D
  readonly lx: number
  readonly ly: number
  readonly labelW: number
  readonly displayName: string
  readonly isSelected: boolean
  readonly onMouseEnter: (bot: BotDto) => void
  readonly onMouseLeave: () => void
  readonly onClick: (bot: BotDto) => void
  readonly onDoubleClick: (bot: BotDto) => void
  readonly onKeyDown: (e: ReactKeyboardEvent<SVGGElement>, bot: BotDto) => void
}

function CanvasBotNode({
  bot,
  point,
  lx,
  ly,
  labelW,
  displayName,
  isSelected,
  onMouseEnter,
  onMouseLeave,
  onClick,
  onDoubleClick,
  onKeyDown
}: CanvasBotNodeProps): ReactElement {
  const activity = useBotSessionActivity(bot.id)
  return (
    <g
      className={`kb-canvas-bot-node ${isSelected ? 'selected' : ''} ${activity.isWorking ? 'is-working' : ''}`}
      data-bot-id={bot.id}
      data-testid={`canvas-bot-node-${bot.id}`}
      transform={`translate(${point.x.toFixed(1)}, ${point.y.toFixed(1)})`}
      tabIndex={0}
      role="button"
      aria-label={`Chat with ${bot.name}`}
      onMouseEnter={() => onMouseEnter(bot)}
      onMouseLeave={onMouseLeave}
      onClick={() => onClick(bot)}
      onDoubleClick={() => onDoubleClick(bot)}
      onKeyDown={(e) => onKeyDown(e, bot)}
    >
      <title>{`${bot.name} — hover or click to chat, double-click for full view, drag to move`}</title>
      <circle r={22} fill="transparent" />
      <line
        x1={0}
        y1={0}
        x2={lx.toFixed(1)}
        y2={ly.toFixed(1)}
        className="kb-canvas-spoke"
        opacity={0.55}
      />
      {activity.isWorking && <circle className="kb-canvas-bot-working-pulse" r={16} />}
      <circle className="kb-canvas-bot-shadow" r={14} />
      <circle className="kb-canvas-bot-ring" r={10} />
      <circle className="kb-canvas-bot-core" r={7} />
      <g transform={`translate(${lx.toFixed(1)}, ${ly.toFixed(1)})`}>
        <rect
          className="kb-canvas-bot-label-bg"
          x={-labelW / 2}
          y={-15}
          width={labelW}
          height={30}
          rx={10}
        />
        <text className="kb-canvas-bot-label-text" y={4} textAnchor="middle">
          {displayName}
        </text>
      </g>
    </g>
  )
}

export function CanvasViewport({
  knowledgeBase,
  bots,
  documents = [],
  isLoading,
  error,
  selectedBotId,
  quickChatBotId,
  isPanelOpen,
  onTogglePanel,
  onHoverBot,
  onSelectBot,
  onSendQuickChatPrompt,
  onOpenBotConversation,
  onCloseQuickChat,
  onCreateBot,
  onRetry,
  withoutKnowledgeBase = false
}: CanvasViewportProps): ReactElement {
  const areaRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const suppressNextClickRef = useRef<boolean>(false)
  const fittedKbIdRef = useRef<string | null>(null)
  const showTimerRef = useRef<number | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const isPinnedRef = useRef<boolean>(false)
  const quickChatInputRef = useRef<HTMLInputElement | null>(null)
  const [focusTrigger, setFocusTrigger] = useState<number>(0)

  const clearHoverTimers = useCallback((): void => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current)
      showTimerRef.current = null
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  useEffect(() => clearHoverTimers, [clearHoverTimers])

  const closeQuickChatForced = useCallback((): void => {
    clearHoverTimers()
    isPinnedRef.current = false
    onCloseQuickChat()
  }, [clearHoverTimers, onCloseQuickChat])

  const scheduleHideQuickChat = useCallback((): void => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current)
      showTimerRef.current = null
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
    }
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      const inputEl = quickChatInputRef.current
      const isFocused = typeof document !== 'undefined' && document.activeElement === inputEl
      const hasDraft = Boolean(inputEl?.value.trim())
      if (isPinnedRef.current || isFocused || hasDraft) return
      onCloseQuickChat()
    }, 320)
  }, [onCloseQuickChat])

  const handleBotMouseEnter = useCallback(
    (bot: BotDto): void => {
      if (dragRef.current) return
      clearHoverTimers()
      const delay = quickChatBotId ? 0 : 120
      showTimerRef.current = window.setTimeout(() => {
        showTimerRef.current = null
        isPinnedRef.current = false
        onHoverBot(bot)
      }, delay)
    },
    [clearHoverTimers, onHoverBot, quickChatBotId]
  )

  const handleBotMouseLeave = useCallback((): void => {
    scheduleHideQuickChat()
  }, [scheduleHideQuickChat])

  const [positions, setPositions] = useState<Record<string, Point2D>>(() =>
    loadCanvasPositions(knowledgeBase.id)
  )
  const [view, setView] = useState<CanvasViewTransform>({ x: 360, y: 260, k: 1 })
  const [viewportSize, setViewportSize] = useState<{ readonly w: number; readonly h: number }>({
    w: 900,
    h: 560
  })

  // Track container dimensions for Fit-to-view & responsive zoom centering
  useEffect(() => {
    const el = areaRef.current
    if (!el) return

    const updateSize = (): void => {
      const w = el.clientWidth || 900
      const h = el.clientHeight || 560
      setViewportSize({ w, h })
    }

    updateSize()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => updateSize())
      observer.observe(el)
      return () => observer.disconnect()
    }

    window.addEventListener('resize', updateSize)
    return () => window.removeEventListener('resize', updateSize)
  }, [])

  // Merge live Bots with persisted/dragged coordinates or default radial layout
  const nodeCoords = useMemo(() => {
    const defaults = defaultLayout(bots.length)
    return bots.map((bot, idx) => positions[bot.id] ?? defaults[idx] ?? { x: 0, y: 0 })
  }, [bots, positions])

  const center = useMemo(() => centroid(nodeCoords), [nodeCoords])
  const hub = useMemo(() => hubOf(nodeCoords), [nodeCoords])
  const hull = useMemo(() => hullOf(nodeCoords), [nodeCoords])

  // Merge live Knowledge Base documents with persisted/dragged coordinates
  const docCoords = useMemo(() => {
    const defaults = defaultFileLayout(documents.length, hub)
    return documents.map(
      (doc, idx) => positions[`doc:${doc.id}`] ?? defaults[idx] ?? { x: hub.x, y: hub.y }
    )
  }, [documents, positions, hub])

  const fitToView = useCallback(
    (pts: readonly Point2D[]) => {
      const el = areaRef.current
      const w = el?.clientWidth || viewportSize.w
      const h = el?.clientHeight || viewportSize.h
      const isNarrow = typeof window !== 'undefined' && window.innerWidth < 960
      setView(computeFitView(pts, w, h, { isNarrow, isPanelOpen }))
    },
    [viewportSize.w, viewportSize.h, isPanelOpen]
  )

  // Fit automatically once when KB data finishes initial load
  useEffect(() => {
    if (!isLoading && fittedKbIdRef.current !== knowledgeBase.id) {
      fittedKbIdRef.current = knowledgeBase.id
      fitToView([...nodeCoords, ...docCoords])
    }
  }, [isLoading, knowledgeBase.id, nodeCoords, docCoords, fitToView])

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    setView((prev) => {
      const k = clamp(prev.k * factor, 0.25, 3)
      const ratio = k / prev.k
      return {
        k,
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio
      }
    })
  }, [])

  const handleWheel = (e: ReactWheelEvent<SVGSVGElement>): void => {
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const cx = e.clientX - rect.left
    const cy = e.clientY - rect.top
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))
    zoomAt(factor, cx, cy)
  }

  const handleCanvasPointerDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    suppressNextClickRef.current = false
    const target = e.target as Element | null
    const botEl = target?.closest?.('[data-bot-id]')
    const botId = botEl?.getAttribute('data-bot-id') ?? null
    const docEl = target?.closest?.('[data-doc-id]')
    const docId = docEl?.getAttribute('data-doc-id') ?? null

    if (botId) {
      const idx = bots.findIndex((b) => b.id === botId)
      const pt = idx >= 0 ? nodeCoords[idx] : { x: 0, y: 0 }
      dragRef.current = {
        nodeKey: botId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startViewX: view.x,
        startViewY: view.y,
        startNodeX: pt.x,
        startNodeY: pt.y,
        moved: false
      }
    } else if (docId) {
      const idx = documents.findIndex((d) => d.id === docId)
      const pt = idx >= 0 ? docCoords[idx] : { x: hub.x, y: hub.y }
      dragRef.current = {
        nodeKey: `doc:${docId}`,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startViewX: view.x,
        startViewY: view.y,
        startNodeX: pt.x,
        startNodeY: pt.y,
        moved: false
      }
    } else {
      if (quickChatBotId) {
        closeQuickChatForced()
      }
      dragRef.current = {
        nodeKey: null,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startViewX: view.x,
        startViewY: view.y,
        startNodeX: 0,
        startNodeY: 0,
        moved: false
      }
    }
  }

  const handleCanvasPointerMove = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current
    if (!drag) return

    const dx = e.clientX - drag.startClientX
    const dy = e.clientY - drag.startClientY
    if (!drag.moved && Math.hypot(dx, dy) > 6) {
      drag.moved = true
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId)
      } catch {
        // Ignore in synthetic JSDOM pointer events
      }
    }
    if (!drag.moved) return

    if (drag.nodeKey) {
      const nextPt: Point2D = {
        x: drag.startNodeX + dx / view.k,
        y: drag.startNodeY + dy / view.k
      }
      const draggedKey = drag.nodeKey
      setPositions((prev) => ({
        ...prev,
        [draggedKey]: nextPt
      }))
    } else {
      setView((prev) => ({
        ...prev,
        x: drag.startViewX + dx,
        y: drag.startViewY + dy
      }))
    }
  }

  const handleCanvasPointerUp = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current
    if (!drag) return

    if (drag.moved) {
      suppressNextClickRef.current = true
      if (drag.nodeKey) {
        const finalMap: Record<string, Point2D> = { ...positions }
        bots.forEach((b, idx) => {
          finalMap[b.id] = nodeCoords[idx]
        })
        documents.forEach((d, idx) => {
          finalMap[`doc:${d.id}`] = docCoords[idx]
        })
        saveCanvasPositions(knowledgeBase.id, finalMap)
      }
    }

    dragRef.current = null
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // Ignore in synthetic environments
    }
  }

  const handleBotClick = (bot: BotDto): void => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    clearHoverTimers()
    isPinnedRef.current = true
    setFocusTrigger((n) => n + 1)
    onSelectBot(bot)
  }

  const handleBotKeyDown = (e: ReactKeyboardEvent<SVGGElement>, bot: BotDto): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelectBot(bot)
    }
  }

  const hullPath = useMemo(() => {
    if (hull.length >= 3) {
      return `M${hull.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`
    }
    if (hull.length === 2) {
      return `M${hull[0].x.toFixed(1)} ${hull[0].y.toFixed(1)}L${hull[1].x.toFixed(1)} ${hull[1].y.toFixed(1)}`
    }
    return ''
  }, [hull])

  const spokeOriginY = bots.length >= 3 ? hub.y : hub.y + 18
  const gridSpacing = (24 * view.k).toFixed(1)

  const quickChatIdx = quickChatBotId ? bots.findIndex((b) => b.id === quickChatBotId) : -1
  const quickChatBot = quickChatIdx >= 0 ? bots[quickChatIdx] : null
  const quickChatNodePt = quickChatIdx >= 0 ? nodeCoords[quickChatIdx] : null

  return (
    <>
      <div
        ref={areaRef}
        className="kb-canvas-area"
        data-testid="canvas-viewport"
        style={{
          backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
          backgroundPosition: `${view.x.toFixed(1)}px ${view.y.toFixed(1)}px`
        }}
      >
        <svg
          className="kb-canvas-svg"
          role="img"
          aria-label={`Interactive constellation for ${knowledgeBase.name}`}
          onWheel={handleWheel}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
        >
          <g
            transform={`translate(${view.x.toFixed(1)}, ${view.y.toFixed(1)}) scale(${view.k.toFixed(3)})`}
          >
            {/* Dynamic Outline */}
            {hullPath && (
              <path
                d={hullPath}
                className="kb-canvas-hull"
                data-testid="canvas-constellation-outline"
              />
            )}

            {/* Single-Bot point accent */}
            {bots.length === 1 && nodeCoords[0] && (
              <circle
                cx={nodeCoords[0].x}
                cy={nodeCoords[0].y}
                r={13}
                className="kb-canvas-point-dot"
                data-testid="canvas-single-point"
              />
            )}

            {/* Spokes connecting Hub and Bots */}
            {bots.length !== 2 &&
              bots.map((bot, i) => {
                const p = nodeCoords[i]
                return (
                  <line
                    key={`spoke-${bot.id}`}
                    x1={hub.x}
                    y1={spokeOriginY}
                    x2={p.x}
                    y2={p.y}
                    className="kb-canvas-spoke"
                    opacity={0.65}
                  />
                )
              })}

            {/* Knowledge Base Files or Orbit Center */}
            {!withoutKnowledgeBase && documents.length > 0 ? (
              <g data-testid="canvas-files-layer">
                {documents.map((doc, idx) => (
                  <CanvasFileNode key={doc.id} doc={doc} point={docCoords[idx]} />
                ))}
              </g>
            ) : withoutKnowledgeBase ? (
              <g
                transform={`translate(${hub.x.toFixed(1)}, ${hub.y.toFixed(1)})`}
                data-testid="canvas-kb-hub"
              >
                <text className="kb-canvas-hub-kicker" y={-6} textAnchor="middle">
                  ORBIT
                </text>
                <text className="kb-canvas-hub-name" y={14} textAnchor="middle" fontSize="13">
                  {truncateLabel(knowledgeBase.name, 24)}
                </text>
              </g>
            ) : (
              <g
                transform={`translate(${hub.x.toFixed(1)}, ${hub.y.toFixed(1)})`}
                data-testid="canvas-kb-hub"
              >
                <text className="kb-canvas-hub-meta" y={4} textAnchor="middle">
                  No knowledge files yet
                </text>
              </g>
            )}

            {/* Bot Nodes */}
            {bots.map((bot, i) => {
              const p = nodeCoords[i]
              const compactLabels = bots.length > 9
              const displayName = compactLabels ? `Bot ${i + 1}` : truncateLabel(bot.name, 18)
              const labelW = compactLabels ? 70 : clamp(bot.name.length * 6.4 + 26, 82, 134)

              let dx = p.x - center.x
              let dy = p.y - center.y
              let mag = Math.hypot(dx, dy)
              if (mag < 1) {
                dx = 0
                dy = 1
                mag = 1
              }
              const ux = dx / mag
              const uy = dy / mag
              const labelDist = 32 + Math.abs(ux) * (labelW / 2)
              const lx = ux * labelDist
              const ly = uy * labelDist

              const isSelected = bot.id === selectedBotId

              return (
                <CanvasBotNode
                  key={bot.id}
                  bot={bot}
                  point={p}
                  lx={lx}
                  ly={ly}
                  labelW={labelW}
                  displayName={displayName}
                  isSelected={isSelected}
                  onMouseEnter={handleBotMouseEnter}
                  onMouseLeave={handleBotMouseLeave}
                  onClick={handleBotClick}
                  onDoubleClick={onOpenBotConversation}
                  onKeyDown={handleBotKeyDown}
                />
              )
            })}
          </g>
        </svg>

        {/* Inline Floating Quick Chat attached to hovered/clicked Bot node */}
        {!isLoading && !error && quickChatBot && quickChatNodePt && (
          <CanvasBotQuickChat
            bot={quickChatBot}
            anchorX={view.x + quickChatNodePt.x * view.k}
            anchorY={view.y + quickChatNodePt.y * view.k}
            viewportWidth={viewportSize.w}
            viewportHeight={viewportSize.h}
            focusTrigger={focusTrigger}
            inputRef={quickChatInputRef}
            onMouseEnter={clearHoverTimers}
            onMouseLeave={scheduleHideQuickChat}
            onClose={closeQuickChatForced}
            onSendPrompt={(targetBot, text) => {
              closeQuickChatForced()
              onSendQuickChatPrompt(targetBot, text)
            }}
            onOpenFullConversation={onOpenBotConversation}
          />
        )}
      </div>

      {/* Loading State Overlay */}
      {isLoading && bots.length === 0 && (
        <div className="kb-canvas-overlay-state" data-testid="canvas-loading-state">
          <div className="kb-canvas-overlay-card" role="status">
            <Loader2 size={24} className="spinner text-accent" aria-hidden="true" />
            <h3>Loading Canvas workspace...</h3>
            <p>
              {withoutKnowledgeBase
                ? 'Retrieving Orbit and connected Bots.'
                : 'Retrieving Knowledge Base and connected Bots.'}
            </p>
          </div>
        </div>
      )}

      {/* Error State Overlay */}
      {!isLoading && error && (
        <div className="kb-canvas-overlay-state" data-testid="canvas-error-state">
          <div className="kb-canvas-overlay-card" role="alert">
            <AlertCircle size={24} className="text-danger" aria-hidden="true" />
            <h3>Unable to load Bots</h3>
            <p>{error}</p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onRetry}
              data-testid="canvas-retry-btn"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Empty State Overlay (Zero Bots) */}
      {!isLoading && !error && bots.length === 0 && (
        <div className="kb-canvas-overlay-state" data-testid="canvas-empty-state">
          <div className="kb-canvas-overlay-card">
            <h3>No Bots in {knowledgeBase.name} yet</h3>
            <p>
              Create your first Bot to build the interactive constellation and chat with your shared
              documents.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onCreateBot}
              data-testid="canvas-empty-create-bot-btn"
            >
              <Plus size={14} className="inline-icon" aria-hidden="true" /> Create Bot
            </button>
          </div>
        </div>
      )}

      {/* Zoom & Fit Controls Bar (Bottom-Left) */}
      <div className="kb-canvas-zoom-bar" role="toolbar" aria-label="Canvas zoom and view controls">
        <button
          type="button"
          className="kb-canvas-zoom-btn"
          onClick={() => zoomAt(1 / 1.25, viewportSize.w / 2, viewportSize.h / 2)}
          aria-label="Zoom out"
          title="Zoom out"
          data-testid="canvas-zoom-out"
        >
          <Minus size={13} aria-hidden="true" />
        </button>
        <span className="kb-canvas-zoom-label" data-testid="canvas-zoom-label">
          {Math.round(view.k * 100)}%
        </span>
        <button
          type="button"
          className="kb-canvas-zoom-btn"
          onClick={() => zoomAt(1.25, viewportSize.w / 2, viewportSize.h / 2)}
          aria-label="Zoom in"
          title="Zoom in"
          data-testid="canvas-zoom-in"
        >
          <Plus size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="kb-canvas-zoom-btn"
          onClick={() => fitToView(nodeCoords)}
          aria-label="Fit to view"
          title="Fit constellation to view"
          data-testid="canvas-fit-btn"
        >
          <Maximize2 size={12} aria-hidden="true" />
          <span>Fit</span>
        </button>
        <button
          type="button"
          className={`kb-canvas-zoom-btn ${isPanelOpen ? 'active' : ''}`}
          onClick={onTogglePanel}
          aria-label={isPanelOpen ? 'Hide details panel' : 'Show details panel'}
          aria-expanded={isPanelOpen}
          title={isPanelOpen ? 'Hide details panel' : 'Show details panel'}
          data-testid="canvas-toggle-panel-btn"
        >
          <PanelRight size={13} aria-hidden="true" />
          <span>Panel</span>
        </button>
        <span className="kb-canvas-zoom-hint">
          Drag to pan · Scroll to zoom · Drag a Bot to reshape
        </span>
      </div>
    </>
  )
}
