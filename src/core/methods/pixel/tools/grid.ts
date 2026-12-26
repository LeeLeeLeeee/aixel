/**
 * Pure cell maths for the pixel editor and the AI tools. Nothing here reads files or uses Node, so the editor
 * window can run the same code to preview a stroke before it is saved.
 */

/** One cell to change: the colour it must have now (`null` = transparent) and the colour it gets. */
export interface CellEdit {
  x: number
  y: number
  before: string | null
  after: string | null
}

/** A layer's picture for one frame, as canvas-sized `#rrggbb` or `null` cells, row-major. */
export interface Grid {
  width: number
  height: number
  cells: (string | null)[]
}

export interface Point {
  x: number
  y: number
}

/** Inclusive-exclusive rectangle in cells: `x <= cx < x + width`. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** A chosen area: the rectangle round it and, when not every cell in it is chosen, which ones are (row-major). */
export interface Area extends Rect {
  mask?: readonly boolean[]
}

export function inBounds(grid: Grid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < grid.width && y < grid.height
}

export function cellAt(grid: Grid, x: number, y: number): string | null {
  if (!inBounds(grid, x, y)) return null
  return grid.cells[y * grid.width + x] ?? null
}

export function inRect(rect: Area, x: number, y: number): boolean {
  if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height) return false
  return rect.mask?.[(y - rect.y) * rect.width + x - rect.x] ?? true
}

/** Rectangle from two corner cells in any order, cut to the grid. Null when nothing is left. */
export function rectFromCorners(grid: Grid, a: Point, b: Point): Rect | null {
  const x0 = Math.max(0, Math.min(a.x, b.x))
  const y0 = Math.max(0, Math.min(a.y, b.y))
  const x1 = Math.min(grid.width - 1, Math.max(a.x, b.x))
  const y1 = Math.min(grid.height - 1, Math.max(a.y, b.y))
  if (x1 < x0 || y1 < y0) return null
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }
}

/**
 * Turns wanted colours into edits with the current colour as `before`. Cells outside the grid and cells that
 * already have the wanted colour are left out; a later entry for the same cell wins.
 */
export function editsFor(grid: Grid, wanted: Iterable<{ x: number; y: number; color: string | null }>, keep?: ReadonlySet<number>): CellEdit[] {
  const byCell = new Map<number, CellEdit>()
  for (const w of wanted) {
    if (!inBounds(grid, w.x, w.y)) continue
    byCell.set(w.y * grid.width + w.x, { x: w.x, y: w.y, before: cellAt(grid, w.x, w.y), after: w.color })
  }
  return [...byCell].flatMap(([i, edit]) => edit.before !== edit.after || keep?.has(i) ? [edit] : [])
}

/** A copy of `grid` with `edits` applied (for previews; the saved document is changed by the core only). */
export function withEdits(grid: Grid, edits: readonly CellEdit[]): Grid {
  const cells = [...grid.cells]
  for (const e of edits) {
    if (inBounds(grid, e.x, e.y)) cells[e.y * grid.width + e.x] = e.after
  }
  return { width: grid.width, height: grid.height, cells }
}
