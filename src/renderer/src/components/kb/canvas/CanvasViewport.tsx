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
import { CanvasBotQuickChat } from './CanvasBotQuickChat'
import {
  type CanvasViewTransform,
  type Point2D,
  centroid,
  clamp,
  computeFitView,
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
}

interface DragState {
  readonly botId: string | null
  readonly startClientX: number
  readonly startClientY: number
  readonly startViewX: number
  readonly startViewY: number
  readonly startNodeX: number
  readonly startNodeY: number
  moved: boolean
}

export function CanvasViewport({
  knowledgeBase,
  bots,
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
  onRetry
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
      fitToView(nodeCoords)
    }
  }, [isLoading, knowledgeBase.id, nodeCoords, fitToView])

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

    if (botId) {
      const idx = bots.findIndex((b) => b.id === botId)
      const pt = idx >= 0 ? nodeCoords[idx] : { x: 0, y: 0 }
      dragRef.current = {
        botId,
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
        botId: null,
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

    if (drag.botId) {
      const nextPt: Point2D = {
        x: drag.startNodeX + dx / view.k,
        y: drag.startNodeY + dy / view.k
      }
      const draggedBotId = drag.botId
      setPositions((prev) => ({
        ...prev,
        [draggedBotId]: nextPt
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
      if (drag.botId) {
        const finalMap: Record<string, Point2D> = { ...positions }
        bots.forEach((b, idx) => {
          finalMap[b.id] = nodeCoords[idx]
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

  const center = useMemo(() => centroid(nodeCoords), [nodeCoords])
  const hub = useMemo(() => hubOf(nodeCoords), [nodeCoords])
  const hull = useMemo(() => hullOf(nodeCoords), [nodeCoords])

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
          <g transform={`translate(${view.x.toFixed(1)}, ${view.y.toFixed(1)}) scale(${view.k.toFixed(3)})`}>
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

            {/* Central Knowledge Base Hub */}
            <g
              transform={`translate(${hub.x.toFixed(1)}, ${hub.y.toFixed(1)})`}
              data-testid="canvas-kb-hub"
            >
              {bots.length >= 3 ? (
                <>
                  <rect
                    className="kb-canvas-hub-card"
                    x={-92}
                    y={-36}
                    width={184}
                    height={72}
                    rx={16}
                  />
                  <text className="kb-canvas-hub-kicker" y={-11} textAnchor="middle">
                    KNOWLEDGE BASE
                  </text>
                  <text className="kb-canvas-hub-name" y={11} textAnchor="middle">
                    {truncateLabel(knowledgeBase.name, 20)}
                  </text>
                  <text className="kb-canvas-hub-meta" y={26} textAnchor="middle">
                    {bots.length} connected Bots
                  </text>
                </>
              ) : (
                <>
                  <text className="kb-canvas-hub-kicker" y={-10} textAnchor="middle">
                    KNOWLEDGE BASE
                  </text>
                  <text className="kb-canvas-hub-name" y={12} textAnchor="middle" fontSize="13">
                    {truncateLabel(knowledgeBase.name, 24)}
                  </text>
                  {bots.length > 0 && (
                    <text className="kb-canvas-hub-meta" y={27} textAnchor="middle">
                      {bots.length} {bots.length === 1 ? 'connected Bot' : 'connected Bots'}
                    </text>
                  )}
                </>
              )}
            </g>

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
                <g
                  key={bot.id}
                  className={`kb-canvas-bot-node ${isSelected ? 'selected' : ''}`}
                  data-bot-id={bot.id}
                  data-testid={`canvas-bot-node-${bot.id}`}
                  transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`}
                  tabIndex={0}
                  role="button"
                  aria-label={`Chat with ${bot.name}`}
                  onMouseEnter={() => handleBotMouseEnter(bot)}
                  onMouseLeave={handleBotMouseLeave}
                  onClick={() => handleBotClick(bot)}
                  onDoubleClick={() => onOpenBotConversation(bot)}
                  onKeyDown={(e) => handleBotKeyDown(e, bot)}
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
            <p>Retrieving Knowledge Base and connected Bots.</p>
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
