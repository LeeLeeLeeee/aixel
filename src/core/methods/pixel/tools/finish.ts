import { nearestColor } from './color'
import { inBounds, inRect, withEdits, type CellEdit, type Grid, type Rect } from './grid'
import { outlineDarker, outlineEdits, outlineLightness } from './outline'

export interface FinishSettings {
  outline: false | { neighbors: 4 | 8; color: 'auto' | string }
  shade: false | { light: 'top-left' | 'top-right' }
  antialias: false | { minRun: number }
}

interface FinishScope {
  rect?: Rect
  otherParts?: readonly boolean[]
  /** The editor can also draw the existing outline rule on the selected side of part seams. */
  includeBoundaries?: boolean
}

const CARDINAL: readonly [number, number][] = [[0, -1], [-1, 0], [1, 0], [0, 1]]
const DIAGONAL: readonly [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1]]

function intermediateColor(fill: string, ink: string, palette: readonly string[]): string | null {
  const mid = `#${[1, 3, 5].map((at) => Math.round((parseInt(fill.slice(at, at + 2), 16) + parseInt(ink.slice(at, at + 2), 16)) / 2).toString(16).padStart(2, '0')).join('')}`
  const color = nearestColor(mid, palette)
  if (!color || color === fill || color === ink || nearestColor(mid, [color, fill, ink]) !== color) return null
  return color
}

/** AA cells can hide the fill used to recognize an existing outline. */
function aaRim(grid: Grid, palette: readonly string[], otherParts?: readonly boolean[]): Set<number> {
  const found = new Set<number>()
  const colorAt = (x: number, y: number) => inBounds(grid, x, y) && !otherParts?.[y * grid.width + x] ? grid.cells[y * grid.width + x] : null
  const darker = new Map<string, string | null>()
  const isEdge = (x: number, y: number) => CARDINAL.some(([dx, dy]) => colorAt(x + dx, y + dy) === null)
  for (let at = 0; at < grid.cells.length; at++) {
    const ink = grid.cells[at]
    if (ink === null || otherParts?.[at]) continue
    const x = at % grid.width, y = Math.floor(at / grid.width)
    if (!isEdge(x, y)) continue
    for (const [dx, dy] of CARDINAL) {
      const middle = colorAt(x + dx, y + dy)
      if (!middle || middle === ink) continue
      let distance = 2
      while (colorAt(x + distance * dx, y + distance * dy) === middle) distance++
      const fill = colorAt(x + distance * dx, y + distance * dy)
      if (!fill) continue
      if (!darker.has(fill)) darker.set(fill, outlineDarker(fill, palette))
      if (darker.get(fill) !== ink) continue
      if (intermediateColor(fill, ink, palette) === middle) found.add(at)
    }
  }
  // Adjacent parts of the same rim can have more than one smoothed cell behind them at a corner.
  for (const at of found) {
    const x = at % grid.width, y = Math.floor(at / grid.width)
    for (const [dx, dy] of CARDINAL) {
      const nx = x + dx, ny = y + dy
      if (colorAt(nx, ny) === grid.cells[at] && isEdge(nx, ny)) found.add(ny * grid.width + nx)
    }
  }
  return found
}

/** Three finishing effects, returned as one original-to-final change for each cell. */
export function finishEdits(grid: Grid, palette: readonly string[], settings: FinishSettings, scope: FinishScope = {}): CellEdit[] {
  if (!palette.length || grid.width <= 0 || grid.height <= 0) return []
  let current = grid
  const seen = new Map<string, number>()
  const states: { key: string; grid: Grid }[] = []
  // Settle changes to rim recognition within this application, including any color cycle.
  for (let pass = 0; pass < 64; pass++) {
    const key = JSON.stringify(current.cells)
    const previous = seen.get(key)
    if (previous !== undefined) {
      current = states.slice(previous).reduce((first, state) => state.key < first.key ? state : first).grid
      return finishDifference(grid, current)
    }
    seen.set(key, states.length)
    states.push({ key, grid: current })
    const edits = finishPass(current, palette, settings, scope)
    if (!edits.length) return finishDifference(grid, current)
    current = withEdits(current, edits)
  }
  // If an unusually complex image does not settle, leaving it untouched keeps repeated applications safe.
  return []
}

function finishDifference(original: Grid, result: Grid): CellEdit[] {
  return original.cells.flatMap((before, at) => before === result.cells[at] ? [] : [{ x: at % original.width, y: Math.floor(at / original.width), before, after: result.cells[at] }])
}

function finishPass(grid: Grid, palette: readonly string[], settings: FinishSettings, scope: FinishScope): CellEdit[] {
  const { width, height } = grid
  const { rect, otherParts } = scope
  const selected = (x: number, y: number) => inBounds(grid, x, y) && (!rect || inRect(rect, x, y)) && !otherParts?.[y * width + x]
  const aaOutline = settings.outline && settings.antialias ? aaRim(grid, palette, otherParts) : new Set<number>()
  const outlineOffsets = settings.outline && settings.outline.neighbors === 8 ? [...CARDINAL, ...DIAGONAL] : CARDINAL
  const outline = settings.outline ? outlineEdits(grid, {
    ...scope, palette, neighbors: settings.outline.neighbors, color: settings.outline.color === 'auto' ? null : settings.outline.color
  }).filter(({ x, y, before }) => {
    if (before !== null) return true
    return !outlineOffsets.some(([dx, dy]) => inBounds(grid, x + dx, y + dy) && aaOutline.has((y + dy) * width + x + dx))
  }) : []
  if (!settings.shade && !settings.antialias) return outline
  let current = withEdits(grid, outline)

  // Only the exterior counts as a silhouette: an enclosed transparent hole is not an outer edge.
  const outside = new Set<number>()
  const visit = (x: number, y: number) => {
    if (!inBounds(current, x, y)) return
    const at = y * width + x
    if (current.cells[at] !== null || otherParts?.[at] || outside.has(at)) return
    outside.add(at)
  }
  for (let x = 0; x < width; x++) { visit(x, 0); visit(x, height - 1) }
  for (let y = 0; y < height; y++) { visit(0, y); visit(width - 1, y) }
  for (const at of outside) for (const [dx, dy] of CARDINAL) visit(at % width + dx, Math.floor(at / width) + dy)
  const isOutside = (x: number, y: number) => !inBounds(current, x, y) || outside.has(y * width + x)
  const partColor = (x: number, y: number): string | null => {
    if (!inBounds(current, x, y) || otherParts?.[y * width + x]) return null
    return current.cells[y * width + x]
  }
  const darkest = palette.reduce((a, b) => outlineLightness(a) <= outlineLightness(b) ? a : b)
  const darkerCache = new Map<string, string | null>()
  const darker = (color: string): string | null => {
    if (!darkerCache.has(color)) darkerCache.set(color, outlineDarker(color, palette))
    return darkerCache.get(color) ?? null
  }

  // Remember the outlines before shading, so AA can still find a rim after its colour has changed.
  const newOutline = new Set(outline.map(({ x, y }) => y * width + x))
  const rim = current.cells.map((color, at) => {
    if (color === null || otherParts?.[at]) return false
    const x = at % width, y = Math.floor(at / width)
    if (!CARDINAL.some(([dx, dy]) => isOutside(x + dx, y + dy))) return false
    if (color === darkest || newOutline.has(at)) return true
    return CARDINAL.some(([dx, dy]) => {
      const fill = partColor(x + dx, y + dy)
      return fill !== null && darker(fill) === color
    })
  })
  const isRim = (x: number, y: number) => inBounds(current, x, y) && rim[y * width + x]

  if (settings.shade) {
    const horizontal = settings.shade.light === 'top-left' ? -1 : 1
    const lit: [number, number][] = [[0, -1], [horizontal, 0]]
    const shadow: [number, number][] = [[0, 1], [-horizontal, 0]]
    const edits: CellEdit[] = []
    for (let at = 0; at < current.cells.length; at++) {
      const x = at % width, y = Math.floor(at / width)
      const before = current.cells[at]
      if (!rim[at] || before === null || !selected(x, y)) continue
      if (shadow.some(([dx, dy]) => isOutside(x + dx, y + dy))) {
        if (before !== darkest) edits.push({ x, y, before, after: darkest })
        continue
      }
      for (const [dx, dy] of lit) {
        if (!isOutside(x + dx, y + dy)) continue
        // An adjacent rim is not an inward fill, especially at a corner.
        if (isRim(x - dx, y - dy)) continue
        const fill = partColor(x - dx, y - dy)
        if (fill === null) continue
        const after = darker(fill)
        if (!after) continue
        if (after !== before) edits.push({ x, y, before, after })
        break
      }
    }
    current = withEdits(current, edits)
  }

  if (settings.antialias) {
    const minRun = Number.isFinite(settings.antialias.minRun) ? Math.max(1, Math.floor(settings.antialias.minRun)) : 2
    const wanted = new Map<number, CellEdit>()
    // A rim run exposed on one side can meet the next parallel run one cell over.
    for (const [ux, uy] of CARDINAL) for (const [nx, ny] of CARDINAL) {
      if (ux * nx + uy * ny !== 0) continue
      const exposed = (x: number, y: number) => isRim(x, y) && isOutside(x + nx, y + ny)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (!exposed(x, y) || isRim(x + ux, y + uy)) continue
        let run = 0
        while (exposed(x - run * ux, y - run * uy)) run++
        if (run < minRun) continue
        for (const offset of [-1, 1]) {
          const qx = x + ux + offset * nx, qy = y + uy + offset * ny
          if (!exposed(qx, qy)) continue
          let nextRun = 0
          while (exposed(qx + nextRun * ux, qy + nextRun * uy)) nextRun++
          if (run < nextRun || (run === nextRun && (ux < 0 || uy < 0))) continue
          const tx = x - nx, ty = y - ny
          if (!selected(tx, ty) || isRim(tx, ty)) continue
          const fill = partColor(tx, ty), ink = partColor(x, y)
          if (fill === null || ink === null) continue
          // Only blend a continuous fill; a previous AA pass already differs from its inward neighbor.
          if (partColor(tx - nx, ty - ny) !== fill || isRim(tx - nx, ty - ny)) continue
          const after = intermediateColor(fill, ink, palette)
          if (!after) continue
          wanted.set(ty * width + tx, { x: tx, y: ty, before: fill, after })
          break
        }
      }
    }
    current = withEdits(current, [...wanted.values()])
  }

  return finishDifference(grid, current)
}
