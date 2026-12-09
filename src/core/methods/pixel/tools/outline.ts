import { nearestColor } from './color'
import { inBounds, inRect, type CellEdit, type Grid, type Rect } from './grid'

export interface OutlineOptions {
  palette: readonly string[]
  /** Null selects a darker palette color based on the neighboring fill. */
  color: string | null
  neighbors: 4 | 8
  rect?: Rect
  /** Cells occupied by other parts, including those in front of the selected part. */
  otherParts?: readonly boolean[]
  includeBoundaries?: boolean
}

const CARDINAL = [[0, -1], [-1, 0], [1, 0], [0, 1]]
const DIAGONAL = [[-1, -1], [1, -1], [-1, 1], [1, 1]]

function channels(color: string): number[] {
  return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))
}

export function outlineLightness(color: string): number {
  const [r, g, b] = channels(color)
  return 2126 * r + 7152 * g + 722 * b
}

/** The same darker palette choice for a new or an existing outline. */
export function outlineDarker(fill: string, palette: readonly string[]): string | null {
  const dim = channels(fill).map((value) => Math.round(value * 0.62).toString(16).padStart(2, '0')).join('')
  return nearestColor(`#${dim}`, palette.filter((hex) => outlineLightness(hex) < outlineLightness(fill)))
}

/** One palette-colored ring on the exterior, and optional shading on the selected side of part seams. */
export function outlineEdits(grid: Grid, options: OutlineOptions): CellEdit[] {
  const { width, height, cells } = grid
  const { palette, color, rect, otherParts, includeBoundaries } = options
  if (!palette.length || (color !== null && !palette.includes(color))) return []
  const offsets = options.neighbors === 4 ? CARDINAL : [...CARDINAL, ...DIAGONAL]
  const neighbors = (at: number, steps = offsets): number[] => {
    const x = at % width, y = Math.floor(at / width)
    return steps.filter(([dx, dy]) => inBounds(grid, x + dx, y + dy)).map(([dx, dy]) => at + dx + dy * width)
  }
  const selected = (at: number) => !rect || inRect(rect, at % width, Math.floor(at / width))
  const shade = new Map<string, string | null>()
  const darker = (fill: string): string | null => {
    if (shade.has(fill)) return shade.get(fill) ?? null
    const next = outlineDarker(fill, palette)
    shade.set(fill, next)
    return next
  }
  const darkest = palette.reduce((a, b) => outlineLightness(a) <= outlineLightness(b) ? a : b)
  const partCell = (at: number) => !otherParts?.[at] && cells[at] !== null
  const rim = cells.map((hex, at) => {
    if (hex === null || !partCell(at)) return false
    if (color === hex) return true
    return neighbors(at).some((n) => {
      const fill = cells[n]
      return fill !== null && partCell(n) && (darker(fill) === hex || (hex === darkest && outlineLightness(fill) > outlineLightness(hex)))
    })
  })

  // Four-connected empty cells reaching the canvas edge are outside the silhouette.
  const outside = new Set<number>()
  const visit = (at: number) => {
    if (cells[at] !== null || otherParts?.[at] || outside.has(at)) return
    outside.add(at)
  }
  for (let x = 0; x < width; x++) {
    visit(x)
    visit((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    visit(y * width)
    visit(y * width + width - 1)
  }
  for (const at of outside) for (const n of neighbors(at, CARDINAL)) visit(n)

  const edits: CellEdit[] = []
  const draw = (at: number, after: string) => edits.push({ x: at % width, y: Math.floor(at / width), before: cells[at], after })
  const newRim = new Set<number>()
  for (const at of outside) {
    if (!selected(at)) continue
    const around = neighbors(at)
    if (around.some((n) => rim[n])) continue
    for (const n of around) {
      const fill = cells[n]
      if (fill === null || !partCell(n) || !selected(n)) continue
      const ink = color ?? darker(fill)
      if (!ink) continue
      draw(at, ink)
      newRim.add(at)
      break
    }
  }

  if (includeBoundaries && otherParts) {
    const touchesOther = (at: number) => neighbors(at).some((n) => otherParts[n])
    for (let at = 0; at < cells.length; at++) {
      if (!partCell(at) || !selected(at) || rim[at] || !touchesOther(at)) continue
      const around = neighbors(at)
      // Keep the fill that makes an outer ring recognizable on a later application.
      if (around.some((n) => rim[n] || newRim.has(n))) continue
      const inward = around.find((n) => partCell(n) && !rim[n] && !touchesOther(n))
      const ink = color ?? (inward === undefined ? null : darker(cells[inward]!))
      if (ink && cells[at] !== ink) draw(at, ink)
    }
  }
  return edits
}
