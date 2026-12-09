import type { CellEdit, Grid, Point } from './grid'
import { editsFor } from './grid'
import { colorAt, type PaintColor } from './colorSource'

/** Cells on a straight line from `a` to `b`, both ends included (Bresenham). */
export function linePoints(a: Point, b: Point): Point[] {
  const points: Point[] = []
  const dx = Math.abs(b.x - a.x)
  const dy = -Math.abs(b.y - a.y)
  const sx = a.x < b.x ? 1 : -1
  const sy = a.y < b.y ? 1 : -1
  let err = dx + dy
  let x = a.x
  let y = a.y
  for (;;) {
    points.push({ x, y })
    if (x === b.x && y === b.y) return points
    const e2 = 2 * err
    if (e2 >= dy) {
      err += dy
      x += sx
    }
    if (e2 <= dx) {
      err += dx
      y += sy
    }
  }
}

/** Joins the cells the pointer passed through into one unbroken path, without repeats in a row. */
export function strokePath(samples: readonly Point[]): Point[] {
  const path: Point[] = []
  for (const p of samples) {
    const last = path.at(-1)
    if (!last) {
      path.push(p)
      continue
    }
    if (last.x === p.x && last.y === p.y) continue
    path.push(...linePoints(last, p).slice(1))
  }
  return path
}

/**
 * Pixel-perfect: drops the corner cell of every L-shaped step, so a freehand line stays one cell thin
 * (Aseprite's "Pixel-perfect" stroke).
 */
export function pixelPerfect(path: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const p of path) {
    out.push(p)
    if (out.length < 3) continue
    const [a, b, c] = out.slice(-3)
    const corner = (a.x === b.x || a.y === b.y) && (b.x === c.x || b.y === c.y) && Math.abs(a.x - c.x) === 1 && Math.abs(a.y - c.y) === 1
    if (corner) out.splice(out.length - 2, 1)
  }
  return out
}

/** Pencil (colour) or eraser (`null`) along the pointer samples. One call is one stroke and one edit bundle. */
export function strokeEdits(grid: Grid, samples: readonly Point[], color: PaintColor, opts: { pixelPerfect?: boolean; dither?: readonly number[] } = {}): CellEdit[] {
  const path = strokePath(samples)
  const cells = opts.pixelPerfect === false ? path : pixelPerfect(path)
  return editsFor(
    grid,
    cells.flatMap((p) => {
      const value = colorAt(color, p.x, p.y)
      return value === undefined ? [] : [{ ...p, color: value }]
    }),
    opts.dither?.length ? new Set(opts.dither) : undefined
  )
}
