import type { Area, Grid, Point } from './grid'
import { cellAt, inBounds, inRect } from './grid'
import { linePoints } from './line'

type Size = Pick<Grid, 'width' | 'height'>
export type AreaMode = 'replace' | 'add' | 'subtract'

/** The smallest area holding these cells of the picture (indexes, row-major), or null for none. */
export function areaOf({ width }: Size, cells: ReadonlySet<number>): Area | null {
  if (cells.size === 0) return null
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1]
  for (const i of cells) {
    const x = i % width
    const y = Math.floor(i / width)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  const rect = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
  if (rect.width * rect.height === cells.size) return rect
  return { ...rect, mask: Array.from({ length: rect.width * rect.height }, (_, i) =>
    cells.has((top + Math.floor(i / rect.width)) * width + left + i % rect.width)) }
}

/** The area's cells inside the picture. */
export function areaCells({ width, height }: Size, area: Area): number[] {
  const cells: number[] = []
  for (let y = Math.max(0, area.y); y < Math.min(height, area.y + area.height); y++) {
    for (let x = Math.max(0, area.x); x < Math.min(width, area.x + area.width); x++) if (inRect(area, x, y)) cells.push(y * width + x)
  }
  return cells
}

export function combineAreas(size: Size, now: Area | null, next: Area | null, mode: AreaMode): Area | null {
  if (mode === 'replace' || !now) return mode === 'subtract' ? null : next
  if (!next) return now
  const cells = new Set(areaCells(size, now))
  for (const cell of areaCells(size, next)) {
    if (mode === 'add') cells.add(cell)
    else cells.delete(cell)
  }
  return areaOf(size, cells)
}

/** The cells joined to `at` by edges that have its colour (transparent counts as a colour). */
export function sameColorArea(grid: Grid, at: Point): Area | null {
  if (!inBounds(grid, at.x, at.y)) return null
  const target = cellAt(grid, at.x, at.y)
  const cells = new Set<number>()
  const stack: Point[] = [at]
  while (stack.length > 0) {
    const { x, y } = stack.pop()!
    const i = y * grid.width + x
    if (!inBounds(grid, x, y) || cells.has(i) || cellAt(grid, x, y) !== target) continue
    cells.add(i)
    stack.push({ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 })
  }
  return areaOf(grid, cells)
}

/** Every cell of these colours, wherever it is; with `within`, only inside that area. */
export function colorsArea(grid: Grid, colors: ReadonlySet<string | null>, within?: Area | null): Area | null {
  const inside = within ? areaCells(grid, within) : grid.cells.keys()
  return areaOf(grid, new Set([...inside].filter((i) => colors.has(grid.cells[i] ?? null))))
}

/** The cells a drawn loop runs through and those it goes round. The last point joins the first. */
export function loopArea(size: Size, points: readonly Point[]): Area | null {
  const inside = ({ x, y }: Point): boolean => x >= 0 && y >= 0 && x < size.width && y < size.height
  const cells = new Set<number>()
  points.forEach((from, i) => {
    for (const p of linePoints(from, points[(i + 1) % points.length])) if (inside(p)) cells.add(p.y * size.width + p.x)
  })
  for (let y = 0; y < size.height; y++) {
    const crossings = points.flatMap((a, i) => {
      const b = points[(i + 1) % points.length]
      return a.y <= y !== b.y <= y ? [a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)] : []
    }).sort((a, b) => a - b)
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      for (let x = Math.max(0, Math.ceil(crossings[i])); x <= Math.min(size.width - 1, crossings[i + 1]); x++) cells.add(y * size.width + x)
    }
  }
  return areaOf(size, cells)
}

/** The area's edge as an SVG path in its own cells, each straight run one line. */
export function areaOutline(area: Area): string {
  const { width, height } = area
  const chosen = (x: number, y: number): boolean => inRect(area, area.x + x, area.y + y)
  const runs = (lines: number, length: number, edge: (line: number, i: number) => boolean, draw: (line: number, from: number, to: number) => string): string[] =>
    Array.from({ length: lines + 1 }, (_, line) => {
      const out: string[] = []
      for (let i = 0; i < length; i++) {
        const from = i
        while (i < length && edge(line, i)) i++
        if (i > from) out.push(draw(line, from, i))
      }
      return out
    }).flat()
  return [
    ...runs(height, width, (y, x) => chosen(x, y) !== chosen(x, y - 1), (y, from, to) => `M${from} ${y}H${to}`),
    ...runs(width, height, (x, y) => chosen(x, y) !== chosen(x - 1, y), (x, from, to) => `M${x} ${from}V${to}`)
  ].join('')
}
