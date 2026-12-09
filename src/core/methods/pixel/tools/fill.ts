import type { CellEdit, Grid, Rect } from './grid'
import { cellAt, editsFor, inBounds, inRect } from './grid'
import { colorAt, type PaintColor } from './colorSource'

/**
 * Contiguous fill: the cells joined to (x, y) by edges that have the same colour (transparent counts as a
 * colour). With `within`, the fill stops at the rectangle's edge.
 */
export function floodFill(grid: Grid, x: number, y: number, color: PaintColor, within?: Rect): CellEdit[] {
  if (!inBounds(grid, x, y)) return []
  if (within && !inRect(within, x, y)) return []
  const target = cellAt(grid, x, y)
  if (target === color) return []
  const seen = new Uint8Array(grid.width * grid.height)
  const stack: [number, number][] = [[x, y]]
  const hit: { x: number; y: number; color: string | null }[] = []
  while (stack.length > 0) {
    const [cx, cy] = stack.pop() as [number, number]
    if (!inBounds(grid, cx, cy)) continue
    if (within && !inRect(within, cx, cy)) continue
    const i = cy * grid.width + cx
    if (seen[i]) continue
    seen[i] = 1
    if (cellAt(grid, cx, cy) !== target) continue
    const value = colorAt(color, cx, cy)
    if (value !== undefined) hit.push({ x: cx, y: cy, color: value })
    stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1])
  }
  return editsFor(grid, hit)
}

/** Every cell of colour `from` becomes `to`: on the whole layer, or only inside `within`. */
export function replaceColor(grid: Grid, from: string | null, to: PaintColor, within?: Rect): CellEdit[] {
  if (from === to) return []
  const hit: { x: number; y: number; color: string | null }[] = []
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (within && !inRect(within, x, y)) continue
      if (cellAt(grid, x, y) !== from) continue
      const value = colorAt(to, x, y)
      if (value !== undefined) hit.push({ x, y, color: value })
    }
  }
  return editsFor(grid, hit)
}
