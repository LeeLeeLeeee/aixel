import type { Grid } from './grid'

/** A colour with at least this share of its cells inside the chosen shape is the shape's own. */
const OWN_SHARE = 0.6
/** How far (in cells) from where the shape was a piece may be. */
const REACH = 12
/** Smaller pieces only count beside a bigger one, this near. */
const JOIN = 2
/** Below or above this share of the chosen shape's size, the cut is worth another look. */
const SURE = [0.6, 1.5] as const

export interface FoundShape {
  /** Row-major cells, or none when the shape is not there. */
  cells: number[]
  sure: boolean
}

function near(grid: Grid, cell: number, reach: number): number[] {
  const x = cell % grid.width
  const y = Math.floor(cell / grid.width)
  const out: number[] = []
  for (let ny = Math.max(0, y - reach); ny <= Math.min(grid.height - 1, y + reach); ny++) {
    for (let nx = Math.max(0, x - reach); nx <= Math.min(grid.width - 1, x + reach); nx++) out.push(ny * grid.width + nx)
  }
  return out
}

function pieces(grid: Grid, cells: ReadonlySet<number>): number[][] {
  const left = new Set(cells)
  const out: number[][] = []
  for (const start of cells) {
    if (!left.delete(start)) continue
    const piece = [start]
    for (let i = 0; i < piece.length; i++) for (const cell of near(grid, piece[i], 1)) if (left.delete(cell)) piece.push(cell)
    out.push(piece)
  }
  return out
}

/** The colours that tell the shape apart, and the shared ones (an outline, a trim) taken along where they touch it. */
function coloursOf(grid: Grid, chosen: ReadonlySet<number>): { own: Set<string>; edge: Set<string> } {
  const all = new Map<string, { total: number; inside: number }>()
  grid.cells.forEach((color, i) => {
    if (!color) return
    const count = all.get(color) ?? { total: 0, inside: 0 }
    count.total++
    if (chosen.has(i)) count.inside++
    all.set(color, count)
  })
  const own = new Set([...all].filter(([, { total, inside }]) => inside > 1 && inside / total >= OWN_SHARE).map(([color]) => color))
  const touching = new Map<string, { total: number; inside: number }>()
  grid.cells.forEach((color, i) => {
    if (!color || own.has(color) || !near(grid, i, 1).some((cell) => own.has(grid.cells[cell] ?? ''))) return
    const count = touching.get(color) ?? { total: 0, inside: 0 }
    count.total++
    if (chosen.has(i)) count.inside++
    touching.set(color, count)
  })
  // Taken in the other cuts only when most of what touches the shape was chosen here too.
  return { own, edge: new Set([...touching].filter(([, { total, inside }]) => inside / total > 0.5).map(([color]) => color)) }
}

/**
 * Finds in `others` the shape chosen in `grid`: the pieces of its own colours near where it was, then the shared colours
 * that touch them. A cut where nothing is found answers no cells.
 */
export function findShape(grid: Grid, chosen: readonly number[], others: readonly Grid[]): FoundShape[] {
  const painted = new Set(chosen.filter((cell) => grid.cells[cell]))
  const { own, edge } = coloursOf(grid, painted)
  const reachable = new Set([...painted].flatMap((cell) => near(grid, cell, REACH)))
  return others.map((other): FoundShape => {
    const inner = new Set(other.cells.flatMap((color, i) => color && own.has(color) ? [i] : []))
    const all = pieces(other, inner)
    const big = all.filter((piece) => piece.length >= Math.max(2, painted.size * 0.02) && piece.some((cell) => reachable.has(cell)))
    const found = new Set(big.flat())
    const beside = new Set([...found].flatMap((cell) => near(other, cell, JOIN)))
    for (const piece of all) if (piece.some((cell) => beside.has(cell))) for (const cell of piece) found.add(cell)
    const rim = new Set([...found].flatMap((cell) => near(other, cell, 1)).filter((cell) => edge.has(other.cells[cell] ?? '')))
    const cells = [...new Set([...found, ...rim])].sort((a, b) => a - b)
    const share = cells.length / Math.max(1, painted.size)
    return { cells, sure: share >= SURE[0] && share <= SURE[1] }
  })
}
