import { cellAt, inRect, type CellEdit, type Grid, type Rect } from './grid'

export type DitherPattern = 'check' | 'steps'
export type DitherPair = readonly [string, string]

const forward = [[1, 0], [0, 1]] as const
const orthogonal = [...forward, [-1, 0], [0, -1]] as const

export function ditherPairs(grid: Grid, rect: Rect, palette: readonly string[]): DitherPair[] {
  return ditherPairEdges(grid, rect, palette).map((entry) => entry.pair)
}

/** Each pair with the number of cell sides where its two colours touch inside `rect`, most first. */
export function ditherPairEdges(grid: Grid, rect: Rect, palette: readonly string[]): { pair: DitherPair; edges: number }[] {
  const allowed = new Set(palette)
  const counts = new Map<string, { pair: DitherPair; edges: number }>()
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const a = cellAt(grid, x, y)
      if (a === null || !allowed.has(a)) continue
      for (const [dx, dy] of forward) {
        if (!inRect(rect, x + dx, y + dy)) continue
        const b = cellAt(grid, x + dx, y + dy)
        if (b === null || a === b || !allowed.has(b)) continue
        const pair: DitherPair = a < b ? [a, b] : [b, a]
        const key = pair.join('/')
        const known = counts.get(key)
        if (known) known.edges++
        else counts.set(key, { pair, edges: 1 })
      }
    }
  }
  return [...counts.entries()].sort(([a, x], [b, y]) => y.edges - x.edges || a.localeCompare(b)).map(([, entry]) => entry)
}

export function ditherEdits(
  grid: Grid, rect: Rect, pair: DitherPair, width: number, pattern: DitherPattern, editable?: (x: number, y: number) => boolean
): CellEdit[] {
  const band: { x: number; y: number; color: string; distance: number }[] = []
  const seen = new Set<number>()
  const push = (x: number, y: number, color: string, distance: number): void => {
    const key = y * grid.width + x
    if (seen.has(key)) return
    seen.add(key)
    band.push({ x, y, color, distance })
  }
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const color = cellAt(grid, x, y)
      if (color !== pair[0] && color !== pair[1]) continue
      const other = color === pair[0] ? pair[1] : pair[0]
      if (orthogonal.some(([dx, dy]) => inRect(rect, x + dx, y + dy) && cellAt(grid, x + dx, y + dy) === other)) {
        push(x, y, color, 0)
      }
    }
  }

  const edits: CellEdit[] = []
  for (const { x, y, color, distance } of band) {
    if (distance + 1 < width) {
      for (const [dx, dy] of orthogonal) {
        if (inRect(rect, x + dx, y + dy) && cellAt(grid, x + dx, y + dy) === color) push(x + dx, y + dy, color, distance + 1)
      }
    }
    if ((editable && !editable(x, y)) || !insideSilhouette(grid, x, y)) continue
    const threshold = pattern === 'check' || distance * 2 < width ? 2 : color === pair[0] ? 3 : 1
    const rank = (y & 1) ? ((x & 1) ? 1 : 3) : ((x & 1) ? 2 : 0)
    edits.push({ x, y, before: color, after: pair[rank < threshold ? 0 : 1] })
  }
  // Kept cells are part of the same intentional pattern and can also look stray to the checker.
  return edits.some((edit) => edit.before !== edit.after) ? edits : []
}

function insideSilhouette(grid: Grid, x: number, y: number): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (cellAt(grid, x + dx, y + dy) === null) return false
    }
  }
  return true
}
