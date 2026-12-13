export interface Point2D {
  readonly x: number
  readonly y: number
}

export interface CanvasViewTransform {
  readonly x: number
  readonly y: number
  readonly k: number
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`
}

export function getBotInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'BT'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

export function defaultLayout(count: number): Point2D[] {
  if (count <= 0) return []
  if (count === 1) return [{ x: 0, y: 50 }]
  if (count === 2) {
    return [
      { x: -132, y: 0 },
      { x: 132, y: 0 }
    ]
  }
  const radius = count <= 5 ? 148 : count <= 8 ? 158 : clamp(164 + (count - 8) * 14, 158, 280)
  const startAngle = count === 4 ? -Math.PI / 4 : -Math.PI / 2
  return Array.from({ length: count }, (_, i) => {
    const angle = startAngle + (2 * Math.PI * i) / count
    return {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius
    }
  })
}

export function centroid(pts: readonly Point2D[]): Point2D {
  if (pts.length === 0) return { x: 0, y: 0 }
  const sumX = pts.reduce((acc, p) => acc + p.x, 0)
  const sumY = pts.reduce((acc, p) => acc + p.y, 0)
  return { x: sumX / pts.length, y: sumY / pts.length }
}

export function hubOf(pts: readonly Point2D[]): Point2D {
  const c = centroid(pts)
  const n = pts.length
  if (n >= 3 || n === 0) return c
  return {
    x: c.x,
    y: c.y - (n === 2 ? 46 : 92)
  }
}

export function defaultFileLayout(count: number, centerPt: Point2D): Point2D[] {
  if (count <= 0) return []
  const cols = Math.min(count, 4)
  const rows = Math.ceil(count / cols)
  const stepX = 76
  const stepY = 78
  return Array.from({ length: count }, (_, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    const rowCols = row === rows - 1 ? count - row * cols : cols
    return {
      x: centerPt.x + (col - (rowCols - 1) / 2) * stepX,
      y: centerPt.y + (row - (rows - 1) / 2) * stepY
    }
  })
}

/**
 * Monotone-chain convex hull around live Bot coordinates.
 * 0 pts -> [], 1 pt -> [pt], 2 pts -> [p0, p1], 3+ pts -> convex polygon vertices.
 */
export function hullOf(pts: readonly Point2D[]): Point2D[] {
  if (pts.length < 3) return [...pts]
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (o: Point2D, a: Point2D, b: Point2D): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

  const lower: Point2D[] = []
  for (const p of sorted) {
    while (lower.length > 1 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }

  const upper: Point2D[] = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]
    while (upper.length > 1 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop()
    }
    upper.push(p)
  }

  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

export function computeFitView(
  pts: readonly Point2D[],
  viewportWidth: number,
  viewportHeight: number,
  options: { readonly isNarrow: boolean; readonly isPanelOpen: boolean }
): CanvasViewTransform {
  const sideReserve = options.isNarrow ? 0 : options.isPanelOpen ? 316 : 0
  const availW = Math.max(220, viewportWidth - sideReserve)
  const availH = Math.max(220, viewportHeight - (options.isNarrow ? 160 : 60))

  const allPts = pts.length > 0 ? [...pts, hubOf(pts)] : [{ x: 0, y: 0 }]
  const xs = allPts.map((p) => p.x)
  const ys = allPts.map((p) => p.y)

  const x0 = Math.min(...xs) - 130
  const x1 = Math.max(...xs) + 130
  const y0 = Math.min(...ys) - 95
  const y1 = Math.max(...ys) + 95

  const k = clamp(Math.min(availW / (x1 - x0), availH / (y1 - y0), 1.15), 0.25, 3)
  const x = (availW - (x0 + x1) * k) / 2
  const y = (availH - (y0 + y1) * k) / 2 + (options.isNarrow ? 120 : 40)

  return { x, y, k }
}

const STORAGE_PREFIX = 'orbit_canvas_positions_'

export function loadCanvasPositions(kbId: string): Record<string, Point2D> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {}
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${kbId}`)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Record<string, Point2D> = {}
    for (const [key, val] of Object.entries(parsed)) {
      if (
        val &&
        typeof val === 'object' &&
        typeof (val as Point2D).x === 'number' &&
        typeof (val as Point2D).y === 'number' &&
        Number.isFinite((val as Point2D).x) &&
        Number.isFinite((val as Point2D).y)
      ) {
        result[key] = { x: (val as Point2D).x, y: (val as Point2D).y }
      }
    }
    return result
  } catch {
    return {}
  }
}

export function saveCanvasPositions(kbId: string, positions: Record<string, Point2D>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(`${STORAGE_PREFIX}${kbId}`, JSON.stringify(positions))
  } catch {
    // Ignore storage quota or private mode issues
  }
}

export function loadCanvasBotColors(kbId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(`orbit_canvas_bot_colors_${kbId}`)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const safe: Record<string, string> = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val)) {
        safe[key] = val
      }
    }
    return safe
  } catch {
    return {}
  }
}

export function saveCanvasBotColors(kbId: string, colors: Record<string, string>): void {
  try {
    localStorage.setItem(`orbit_canvas_bot_colors_${kbId}`, JSON.stringify(colors))
  } catch {
    // Ignore storage quota or private mode issues
  }
}
