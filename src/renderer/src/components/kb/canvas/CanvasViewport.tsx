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
import type {
  BotFileConnectionDto,
  ConnectBotFileRequest,
  DisconnectBotFileRequest,
  UpdateBotFileConnectionRoleRequest
} from '../../../../../shared/bot-files'
import type { KnowledgeSourceDto } from '../../../../../shared/knowledge-documents'
import { useBotSessionActivity } from '../../../contexts/BotSessionContext'
import { CanvasSelectedFileCard } from './CanvasSelectedFileCard'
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
  readonly connections?: readonly BotFileConnectionDto[]
  readonly isLoading: boolean
  readonly error: string | null
  readonly selectedBotId: string | null
  readonly selectedFileId?: string | null
  readonly quickChatBotId: string | null
  readonly isPanelOpen: boolean
  readonly onTogglePanel: () => void
  readonly onHoverBot?: (bot: BotDto) => void
  readonly onSelectBot: (bot: BotDto) => void
  readonly onSelectFile?: (doc: KnowledgeSourceDto) => void
  readonly onSendQuickChatPrompt?: (bot: BotDto, text: string) => void
  readonly onOpenBotConversation: (bot: BotDto) => void
  readonly onCloseQuickChat?: () => void
  readonly onCreateBot: () => void
  readonly onRetry: () => void
  readonly onBranchBot?: (bot: BotDto) => void
  readonly botColors?: Readonly<Record<string, string>>
  readonly onConnectFile?: (request: ConnectBotFileRequest) => Promise<unknown>
  readonly onDisconnectFile?: (request: DisconnectBotFileRequest) => Promise<unknown>
  readonly onUpdateConnectionRole?: (
    request: UpdateBotFileConnectionRoleRequest
  ) => Promise<unknown>
  readonly onCloseSelectedFile?: () => void
  readonly isFileMutating?: boolean
  readonly fileError?: string | null
  readonly onClearFileError?: () => void
  readonly withoutKnowledgeBase?: boolean
}

interface ConnectDragState {
  readonly sourceId: string
  readonly startPt: Point2D
  readonly currentPt: Point2D
  readonly targetBotId: string | null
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

function shortenSegment(
  p1: Point2D,
  p2: Point2D,
  startPad: number,
  endPad: number
): { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number } {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  const dist = Math.hypot(dx, dy)
  if (dist <= startPad + endPad + 4) {
    return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }
  }
  const ux = dx / dist
  const uy = dy / dist
  return {
    x1: p1.x + ux * startPad,
    y1: p1.y + uy * startPad,
    x2: p2.x - ux * endPad,
    y2: p2.y - uy * endPad
  }
}

interface CanvasFileNodeProps {
  readonly doc: KnowledgeSourceDto
  readonly point: Point2D
  readonly isSelected?: boolean
  readonly isConnectedHighlight?: boolean
  readonly isConnectSource?: boolean
  readonly canConnect?: boolean
  readonly onMouseEnter?: (doc: KnowledgeSourceDto) => void
  readonly onMouseLeave?: () => void
  readonly onClick?: (doc: KnowledgeSourceDto) => void
  readonly onKeyDown?: (e: ReactKeyboardEvent<SVGGElement>, doc: KnowledgeSourceDto) => void
}

function CanvasFileNode({
  doc,
  point,
  isSelected = false,
  isConnectedHighlight = false,
  isConnectSource = false,
  canConnect = false,
  onMouseEnter,
  onMouseLeave,
  onClick,
  onKeyDown
}: CanvasFileNodeProps): ReactElement {
  const ext = getFileExtensionLabel(doc)
  const displayName = truncateLabel(doc.originalFileName, 15)
  return (
    <g
      className={`kb-canvas-file-node ${isSelected ? 'selected' : ''} ${isConnectedHighlight ? 'is-connected' : ''} ${isConnectSource ? 'is-connect-source' : ''}`}
      data-doc-id={doc.id}
      data-testid={`canvas-file-node-${doc.id}`}
      transform={`translate(${point.x.toFixed(1)}, ${point.y.toFixed(1)})`}
      tabIndex={0}
      role="button"
      aria-label={`${doc.originalFileName} (${ext})`}
      onMouseEnter={() => onMouseEnter?.(doc)}
      onMouseLeave={onMouseLeave}
      onClick={() => onClick?.(doc)}
      onKeyDown={(e) => onKeyDown?.(e, doc)}
    >
      <title>{`${doc.originalFileName} — click to inspect connections, drag to move`}</title>
      <rect x={-26} y={-26} width={60} height={62} rx={8} fill="transparent" />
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
      {canConnect && (
        <g
          className="kb-canvas-file-connect-handle"
          data-file-connect-handle={doc.id}
          data-testid={`canvas-file-connect-handle-${doc.id}`}
          role="button"
          aria-label={`Drag to connect ${doc.originalFileName} to a Bot`}
        >
          <title>{`Drag to a Bot to connect ${doc.originalFileName}`}</title>
          <rect x={14} y={-18} width={16} height={32} rx={6} fill="transparent" />
          <rect className="kb-canvas-file-connect-pill" x={19} y={-8} width={5} height={12} rx={2.5} />
        </g>
      )}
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
  readonly isConnectTarget?: boolean
  readonly botColor?: string
  readonly parentBotColor?: string
  readonly onBranchBot?: (bot: BotDto) => void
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
  isConnectTarget = false,
  botColor,
  parentBotColor,
  onBranchBot,
  onMouseEnter,
  onMouseLeave,
  onClick,
  onDoubleClick,
  onKeyDown
}: CanvasBotNodeProps): ReactElement {
  const activity = useBotSessionActivity(bot.id)
  const coreStyle = botColor ? { stroke: botColor } : undefined
  const childDotStyle = bot.parentBotId && parentBotColor ? { fill: parentBotColor } : undefined
  return (
    <g
      className={`kb-canvas-bot-node ${isSelected ? 'selected' : ''} ${isConnectTarget ? 'is-connect-target' : ''} ${activity.isWorking ? 'is-working' : ''}`}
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
      <title>{`${bot.name} — click to chat, double-click for full view, drag to move`}</title>
      <circle r={24} fill="transparent" />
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
      <circle className="kb-canvas-bot-core" r={7} style={coreStyle} />
      {bot.parentBotId && (
        <circle
          cx={9}
          cy={-9}
          r={3.5}
          className="kb-canvas-bot-lineage-dot"
          style={childDotStyle}
          data-testid={`canvas-bot-lineage-indicator-${bot.id}`}
        />
      )}
      {onBranchBot && bot.status !== 'archived' && (
        <g
          className="kb-canvas-bot-branch-handle"
          data-bot-branch-handle={bot.id}
          data-testid={`canvas-bot-branch-handle-${bot.id}`}
          role="button"
          aria-label={`Branch Bot from ${bot.name}`}
          onClick={(e) => {
            e.stopPropagation()
            onBranchBot(bot)
          }}
        >
          <title>{`Branch Bot from ${bot.name}`}</title>
          <circle cx={17} cy={10} r={8.5} fill="transparent" />
          <circle cx={17} cy={10} r={5.5} className="kb-canvas-bot-branch-circle" />
          <path d="M 14.8 10 L 19.2 10 M 17 7.8 L 17 12.2" className="kb-canvas-bot-branch-plus" />
        </g>
      )}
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
  connections = [],
  isLoading,
  error,
  selectedBotId,
  selectedFileId = null,
  isPanelOpen,
  onTogglePanel,
  onSelectBot,
  onSelectFile,
  onOpenBotConversation,
  onCreateBot,
  onRetry,
  onBranchBot,
  botColors = {},
  onConnectFile,
  onDisconnectFile,
  onUpdateConnectionRole,
  onCloseSelectedFile,
  isFileMutating = false,
  fileError = null,
  onClearFileError,
  withoutKnowledgeBase = false
}: CanvasViewportProps): ReactElement {
  const areaRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const connectDragRef = useRef<ConnectDragState | null>(null)
  const [connectDrag, setConnectDrag] = useState<ConnectDragState | null>(null)
  const suppressNextClickRef = useRef<boolean>(false)
  const fittedKbIdRef = useRef<string | null>(null)
  const showTimerRef = useRef<number | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const isPinnedRef = useRef<boolean>(false)
  const [hoveredBotId, setHoveredBotId] = useState<string | null>(null)
  const [hoveredFileId, setHoveredFileId] = useState<string | null>(null)
  const prevSeenBotIdsRef = useRef<Set<string>>(new Set())
  const prevPlacedKbIdRef = useRef<string>(knowledgeBase.id)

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

  const handleBotMouseEnter = useCallback((bot: BotDto): void => {
    if (dragRef.current) return
    setHoveredBotId(bot.id)
  }, [])

  const handleBotMouseLeave = useCallback((): void => {
    setHoveredBotId(null)
  }, [])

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

  // Place newly branched child Bots near their parent without shifting existing Bots
  useEffect(() => {
    if (prevPlacedKbIdRef.current !== knowledgeBase.id) {
      prevPlacedKbIdRef.current = knowledgeBase.id
      prevSeenBotIdsRef.current = new Set(bots.map((b) => b.id))
      return
    }

    const prevSeen = prevSeenBotIdsRef.current
    if (prevSeen.size === 0) {
      prevSeenBotIdsRef.current = new Set(bots.map((b) => b.id))
      return
    }

    const newlyBranched = bots.filter(
      (b) => !prevSeen.has(b.id) && b.parentBotId && positions[b.id] === undefined
    )
    prevSeenBotIdsRef.current = new Set(bots.map((b) => b.id))
    if (newlyBranched.length === 0) return

    const existingBots = bots.filter((b) => prevSeen.has(b.id))
    const existingDefaults = defaultLayout(existingBots.length)
    const nextPositions: Record<string, Point2D> = { ...positions }
    existingBots.forEach((b, idx) => {
      if (!nextPositions[b.id] && existingDefaults[idx]) {
        nextPositions[b.id] = existingDefaults[idx]
      }
    })

    let childOffset = 0
    for (const child of newlyBranched) {
      const parentPt = child.parentBotId ? nextPositions[child.parentBotId] : undefined
      if (parentPt) {
        nextPositions[child.id] = {
          x: parentPt.x + 86 + childOffset * 28,
          y: parentPt.y + 64 + childOffset * 24
        }
        childOffset++
      }
    }

    setPositions(nextPositions)
    saveCanvasPositions(knowledgeBase.id, nextPositions)
  }, [bots, knowledgeBase.id, positions])

  // Merge live Bots with persisted/dragged coordinates or default radial layout
  const nodeCoords = useMemo(() => {
    const defaults = defaultLayout(bots.length)
    return bots.map((bot, idx) => positions[bot.id] ?? defaults[idx] ?? { x: 0, y: 0 })
  }, [bots, positions])

  const botCoordById = useMemo(() => {
    const map = new Map<string, Point2D>()
    bots.forEach((bot, idx) => {
      if (nodeCoords[idx]) {
        map.set(bot.id, nodeCoords[idx])
      }
    })
    return map
  }, [bots, nodeCoords])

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

  const docCoordById = useMemo(() => {
    const map = new Map<string, Point2D>()
    documents.forEach((doc, idx) => {
      if (docCoords[idx]) {
        map.set(doc.id, docCoords[idx])
      }
    })
    return map
  }, [documents, docCoords])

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

  const clientToCanvas = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const rect = svgRef.current?.getBoundingClientRect()
      const left = rect?.left ?? 0
      const top = rect?.top ?? 0
      return {
        x: (clientX - left - view.x) / view.k,
        y: (clientY - top - view.y) / view.k
      }
    },
    [view.x, view.y, view.k]
  )

  const findTargetBotAt = useCallback(
    (clientX: number, clientY: number, canvasPt: Point2D): string | null => {
      if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function') {
        const el = document.elementFromPoint(clientX, clientY)
        const botEl = el?.closest?.('[data-bot-id]')
        const hitBotId = botEl?.getAttribute('data-bot-id')
        if (hitBotId && botCoordById.has(hitBotId)) {
          return hitBotId
        }
      }
      let bestId: string | null = null
      let bestDist = 34
      for (const [id, pt] of botCoordById.entries()) {
        const d = Math.hypot(canvasPt.x - pt.x, canvasPt.y - pt.y)
        if (d <= bestDist) {
          bestDist = d
          bestId = id
        }
      }
      return bestId
    },
    [botCoordById]
  )

  const handleCanvasPointerDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    suppressNextClickRef.current = false
    const target = e.target as Element | null
    if (target?.closest?.('[data-bot-branch-handle]')) {
      return
    }
    const handleEl = target?.closest?.('[data-file-connect-handle]')
    const connectSourceId = handleEl?.getAttribute('data-file-connect-handle') ?? null

    if (connectSourceId && !withoutKnowledgeBase && onConnectFile) {
      e.stopPropagation()
      clearHoverTimers()
      const docPt = docCoordById.get(connectSourceId) ?? { x: hub.x, y: hub.y }
      const startPt: Point2D = { x: docPt.x + 21, y: docPt.y - 2 }
      const initialConnect: ConnectDragState = {
        sourceId: connectSourceId,
        startPt,
        currentPt: startPt,
        targetBotId: null
      }
      connectDragRef.current = initialConnect
      setConnectDrag(initialConnect)
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId)
      } catch {
        // Ignore in synthetic JSDOM pointer events
      }
      return
    }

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
      if (selectedFileId) {
        onCloseSelectedFile?.()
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
    const activeConnect = connectDragRef.current
    if (activeConnect) {
      const canvasPt = clientToCanvas(e.clientX, e.clientY)
      const targetBotId = findTargetBotAt(e.clientX, e.clientY, canvasPt)
      const snappedPt = targetBotId ? (botCoordById.get(targetBotId) ?? canvasPt) : canvasPt
      const nextConnect: ConnectDragState = {
        ...activeConnect,
        currentPt: snappedPt,
        targetBotId
      }
      connectDragRef.current = nextConnect
      setConnectDrag(nextConnect)
      return
    }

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
    const activeConnect = connectDragRef.current
    if (activeConnect) {
      connectDragRef.current = null
      setConnectDrag(null)
      suppressNextClickRef.current = true
      const canvasPt = clientToCanvas(e.clientX, e.clientY)
      const finalTargetBotId =
        activeConnect.targetBotId ?? findTargetBotAt(e.clientX, e.clientY, canvasPt)
      if (finalTargetBotId && onConnectFile) {
        const alreadyConnected = connections.some(
          (c) => c.botId === finalTargetBotId && c.sourceId === activeConnect.sourceId
        )
        if (!alreadyConnected) {
          void onConnectFile({
            botId: finalTargetBotId,
            sourceId: activeConnect.sourceId,
            connectionRole: 'standard'
          })
        }
      }
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId)
        }
      } catch {
        // Ignore in synthetic environments
      }
      return
    }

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
    onSelectBot(bot)
  }

  const handleBotKeyDown = (e: ReactKeyboardEvent<SVGGElement>, bot: BotDto): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelectBot(bot)
    }
  }

  const handleFileClick = (doc: KnowledgeSourceDto): void => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    clearHoverTimers()
    onSelectFile?.(doc)
  }

  const handleFileKeyDown = (e: ReactKeyboardEvent<SVGGElement>, doc: KnowledgeSourceDto): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelectFile?.(doc)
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

  const focusBotId = hoveredBotId ?? selectedBotId
  const focusFileId = hoveredFileId ?? (hoveredBotId ? null : selectedFileId)
  const hasFocus = Boolean(focusBotId || focusFileId)

  const lineageEdges = useMemo(() => {
    const edges: Array<{
      readonly id: string
      readonly parentId: string
      readonly childId: string
      readonly color?: string
      readonly seg: { x1: number; y1: number; x2: number; y2: number }
    }> = []

    for (const bot of bots) {
      if (!bot.parentBotId || bot.parentBotId === bot.id) continue
      const parentPt = botCoordById.get(bot.parentBotId)
      const childPt = botCoordById.get(bot.id)
      if (!parentPt || !childPt) continue
      edges.push({
        id: `${bot.parentBotId}::${bot.id}`,
        parentId: bot.parentBotId,
        childId: bot.id,
        color: botColors[bot.parentBotId],
        seg: shortenSegment(parentPt, childPt, 14, 17)
      })
    }

    return edges
  }, [bots, botCoordById, botColors])

  const lineageArrowColors = useMemo(() => {
    const unique = new Set<string>()
    for (const edge of lineageEdges) {
      if (edge.color) unique.add(edge.color)
    }
    return [...unique]
  }, [lineageEdges])

  const fileConnectionEdges = useMemo(() => {
    if (withoutKnowledgeBase || connections.length === 0) return []
    const edges: Array<{
      readonly id: string
      readonly botId: string
      readonly sourceId: string
      readonly role: 'standard' | 'prioritized'
      readonly botPt: Point2D
      readonly docPt: Point2D
    }> = []

    for (const conn of connections) {
      if (conn.knowledgeBaseId !== knowledgeBase.id) continue
      const botPt = botCoordById.get(conn.botId)
      const docPt = docCoordById.get(conn.sourceId)
      if (!botPt || !docPt) continue
      edges.push({
        id: conn.id,
        botId: conn.botId,
        sourceId: conn.sourceId,
        role: conn.connectionRole,
        botPt,
        docPt
      })
    }

    return edges
  }, [withoutKnowledgeBase, connections, knowledgeBase.id, botCoordById, docCoordById])

  const connectedDocIdsForFocusBot = useMemo(() => {
    const ids = new Set<string>()
    if (!focusBotId) return ids
    for (const edge of fileConnectionEdges) {
      if (edge.botId === focusBotId) {
        ids.add(edge.sourceId)
      }
    }
    return ids
  }, [focusBotId, fileConnectionEdges])

  const selectedFile =
    !withoutKnowledgeBase && selectedFileId
      ? (documents.find((d) => d.id === selectedFileId) ?? null)
      : null
  const selectedFilePt = selectedFile ? (docCoordById.get(selectedFile.id) ?? null) : null
  const selectedFileConnections = useMemo(
    () => (selectedFile ? connections.filter((c) => c.sourceId === selectedFile.id) : []),
    [connections, selectedFile]
  )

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
          ref={svgRef}
          className="kb-canvas-svg"
          role="img"
          aria-label={`Interactive constellation for ${knowledgeBase.name}`}
          onWheel={handleWheel}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
        >
          <defs>
            <marker
              id="kb-canvas-lineage-arrow"
              viewBox="0 0 8 8"
              markerWidth="6"
              markerHeight="6"
              refX="6"
              refY="4"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" className="kb-canvas-lineage-arrow-fill" />
            </marker>
            <marker
              id="kb-canvas-lineage-arrow-active"
              viewBox="0 0 8 8"
              markerWidth="6"
              markerHeight="6"
              refX="6"
              refY="4"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" className="kb-canvas-lineage-arrow-fill-active" />
            </marker>
            {lineageArrowColors.map((hex) => (
              <marker
                key={hex}
                id={`kb-canvas-lineage-arrow-${hex.slice(1)}`}
                viewBox="0 0 8 8"
                markerWidth="6"
                markerHeight="6"
                refX="6"
                refY="4"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" style={{ fill: hex }} />
              </marker>
            ))}
          </defs>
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

            {/* Additive Relationship Edges Layer (non-interactive; rendered behind nodes) */}
            {(lineageEdges.length > 0 || fileConnectionEdges.length > 0) && (
              <g data-testid="canvas-relationships-layer" style={{ pointerEvents: 'none' }}>
                {fileConnectionEdges.length > 0 && (
                  <g data-testid="canvas-file-edges">
                    {fileConnectionEdges.map((edge) => {
                      const highlighted =
                        (focusBotId !== null && edge.botId === focusBotId) ||
                        (focusFileId !== null && edge.sourceId === focusFileId)
                      const dimmed = hasFocus && !highlighted
                      return (
                        <line
                          key={edge.id}
                          x1={edge.botPt.x}
                          y1={edge.botPt.y}
                          x2={edge.docPt.x}
                          y2={edge.docPt.y}
                          className={`kb-canvas-file-edge ${edge.role === 'prioritized' ? 'is-prioritized' : ''} ${highlighted ? 'is-highlighted' : ''} ${dimmed ? 'is-dimmed' : ''}`}
                          data-connection-role={edge.role}
                          data-testid={`canvas-file-edge-${edge.botId}-${edge.sourceId}`}
                        />
                      )
                    })}
                  </g>
                )}

                {lineageEdges.length > 0 && (
                  <g data-testid="canvas-lineage-edges">
                    {lineageEdges.map((edge) => {
                      const highlighted =
                        focusBotId !== null &&
                        (edge.parentId === focusBotId || edge.childId === focusBotId)
                      const dimmed = hasFocus && !highlighted
                      return (
                        <line
                          key={edge.id}
                          x1={edge.seg.x1}
                          y1={edge.seg.y1}
                          x2={edge.seg.x2}
                          y2={edge.seg.y2}
                          markerEnd={
                            edge.color
                              ? `url(#kb-canvas-lineage-arrow-${edge.color.slice(1)})`
                              : highlighted
                                ? 'url(#kb-canvas-lineage-arrow-active)'
                                : 'url(#kb-canvas-lineage-arrow)'
                          }
                          className={`kb-canvas-lineage-edge ${highlighted ? 'is-highlighted' : ''} ${dimmed ? 'is-dimmed' : ''}`}
                          style={edge.color ? { stroke: edge.color } : undefined}
                          data-connection-role={edge.color ?? undefined}
                          data-testid={`canvas-lineage-edge-${edge.parentId}-${edge.childId}`}
                        />
                      )
                    })}
                  </g>
                )}
              </g>
            )}

            {/* Knowledge Base Files or Orbit Center */}
            {!withoutKnowledgeBase && documents.length > 0 ? (
              <g data-testid="canvas-files-layer">
                {documents.map((doc, idx) => (
                  <CanvasFileNode
                    key={doc.id}
                    doc={doc}
                    point={docCoords[idx]}
                    isSelected={doc.id === selectedFileId}
                    isConnectedHighlight={connectedDocIdsForFocusBot.has(doc.id)}
                    isConnectSource={connectDrag?.sourceId === doc.id}
                    canConnect={Boolean(!withoutKnowledgeBase && onConnectFile)}
                    onMouseEnter={(d) => setHoveredFileId(d.id)}
                    onMouseLeave={() => setHoveredFileId(null)}
                    onClick={handleFileClick}
                    onKeyDown={handleFileKeyDown}
                  />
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
                  isConnectTarget={connectDrag?.targetBotId === bot.id}
                  botColor={botColors[bot.id]}
                  parentBotColor={bot.parentBotId ? botColors[bot.parentBotId] : undefined}
                  onBranchBot={onBranchBot}
                  onMouseEnter={handleBotMouseEnter}
                  onMouseLeave={handleBotMouseLeave}
                  onClick={handleBotClick}
                  onDoubleClick={onOpenBotConversation}
                  onKeyDown={handleBotKeyDown}
                />
              )
            })}

            {/* Live Drag-to-Connect Preview Edge */}
            {connectDrag && (
              <g data-testid="canvas-connect-preview-edge" style={{ pointerEvents: 'none' }}>
                <line
                  x1={connectDrag.startPt.x}
                  y1={connectDrag.startPt.y}
                  x2={connectDrag.currentPt.x}
                  y2={connectDrag.currentPt.y}
                  className={`kb-canvas-connect-preview-line ${connectDrag.targetBotId ? 'is-snapped' : ''}`}
                />
                <circle
                  cx={connectDrag.currentPt.x}
                  cy={connectDrag.currentPt.y}
                  r={4.5}
                  className={`kb-canvas-connect-preview-dot ${connectDrag.targetBotId ? 'is-snapped' : ''}`}
                />
              </g>
            )}
          </g>
        </svg>

        {/* Minimal Floating File Popup attached above clicked File node */}
        {!isLoading && !error && selectedFile && selectedFilePt && (
          <CanvasSelectedFileCard
            doc={selectedFile}
            bots={bots}
            connections={selectedFileConnections}
            isMutating={isFileMutating}
            error={fileError}
            onClearError={onClearFileError}
            onClose={() => onCloseSelectedFile?.()}
            onSelectBot={onSelectBot}
            onConnectFile={onConnectFile}
            onDisconnectFile={onDisconnectFile}
            onUpdateConnectionRole={onUpdateConnectionRole}
            anchorX={view.x + selectedFilePt.x * view.k}
            anchorY={view.y + selectedFilePt.y * view.k}
            viewportWidth={viewportSize.w}
            viewportHeight={viewportSize.h}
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
