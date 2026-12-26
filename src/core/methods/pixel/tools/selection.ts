import type { Area, CellEdit, Grid, Point } from './grid'
import { cellAt, editsFor, inBounds, inRect } from './grid'
import { colorAt, type PaintColor } from './colorSource'

/** Copied cells. `origin` is where they came from, so a plain paste puts them back in the same place. */
export interface Clip {
  origin: Point
  width: number
  height: number
  cells: (string | null)[]
  mask?: Area['mask']
}

export function copyRect(grid: Grid, rect: Area): Clip {
  const cells: (string | null)[] = []
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < rect.width; x++) cells.push(inRect(rect, rect.x + x, rect.y + y) ? cellAt(grid, rect.x + x, rect.y + y) : null)
  }
  return { origin: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height, cells, ...(rect.mask && { mask: rect.mask }) }
}

/** Paints the clip's coloured cells with its top-left at `at`. Transparent cells of the clip leave the layer as it is. */
export function pasteEdits(grid: Grid, clip: Clip, at: Point = clip.origin): CellEdit[] {
  const wanted: { x: number; y: number; color: string | null }[] = []
  clip.cells.forEach((color, i) => {
    if (color === null) return
    wanted.push({ x: at.x + (i % clip.width), y: at.y + Math.floor(i / clip.width), color })
  })
  return editsFor(grid, wanted)
}

/** Clip colours that are not in the palette, in first-seen order. */
export function colorsOutside(clip: Clip, palette: readonly string[]): string[] {
  const known = new Set(palette)
  return [...new Set(clip.cells.filter((c): c is string => c !== null && !known.has(c)))]
}

export type MoveResult = { ok: true; edits: CellEdit[]; rect: Area } | { ok: false; reason: string }

/**
 * Moves the chosen coloured cells of `rect` by (dx, dy). The cells they leave become transparent; the moved cells
 * cover what is under them. Refuses, changing nothing, if a coloured cell would leave the canvas.
 */
export function moveRect(grid: Grid, rect: Area, dx: number, dy: number): MoveResult {
  const moved = new Map<number, string>()
  const cleared: { x: number; y: number; color: string | null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const color = inRect(rect, x, y) ? cellAt(grid, x, y) : null
      if (color === null) continue
      const tx = x + dx
      const ty = y + dy
      if (!inBounds(grid, tx, ty)) return { ok: false, reason: `칠한 칸 (${x}, ${y})가 캔버스 밖으로 나가서 옮기지 않았습니다` }
      cleared.push({ x, y, color: null })
      moved.set(ty * grid.width + tx, color)
    }
  }
  const placed = [...moved.entries()].map(([i, color]) => ({ x: i % grid.width, y: Math.floor(i / grid.width), color }))
  const next = { ...rect, x: rect.x + dx, y: rect.y + dy }
  return { ok: true, edits: editsFor(grid, [...cleared, ...placed]), rect: next }
}

/** Clears the area (Delete key on a selection). */
export function clearRect(grid: Grid, rect: Area): CellEdit[] {
  const wanted: { x: number; y: number; color: null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      if (inRect(rect, x, y)) wanted.push({ x, y, color: null })
    }
  }
  return editsFor(grid, wanted)
}

/** Clears every cell outside the area (영역 밖만 지우기). */
export function clearOutside(grid: Grid, rect: Area): CellEdit[] {
  const wanted: { x: number; y: number; color: null }[] = []
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (!inRect(rect, x, y)) wanted.push({ x, y, color: null })
    }
  }
  return editsFor(grid, wanted)
}

/** The area's shape turned over with its cells. */
export function flipArea(rect: Area, axis: 'x' | 'y'): Area {
  const { mask, width, height } = rect
  if (!mask) return rect
  return { ...rect, mask: mask.map((_, i) => {
    const x = i % width
    const y = Math.floor(i / width)
    return axis === 'x' ? mask[y * width + width - 1 - x] : mask[(height - 1 - y) * width + x]
  }) }
}

/**
 * Mirrors the area's cells inside its rectangle: `x` swaps left and right, `y` swaps top and bottom. Transparent cells
 * move too. A shape that is not symmetric lands on cells it did not cover, as a move does; only its coloured cells do.
 */
export function flipRect(grid: Grid, rect: Area, axis: 'x' | 'y'): CellEdit[] {
  const wanted = new Map<string, { x: number; y: number; color: string | null }>()
  const placed: { x: number; y: number; color: string }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      if (!inRect(rect, x, y)) continue
      wanted.set(`${x},${y}`, { x, y, color: null })
      const color = cellAt(grid, x, y)
      const tx = axis === 'x' ? rect.x + rect.width - 1 - (x - rect.x) : x
      const ty = axis === 'y' ? rect.y + rect.height - 1 - (y - rect.y) : y
      if (color !== null) placed.push({ x: tx, y: ty, color })
    }
  }
  for (const cell of placed) wanted.set(`${cell.x},${cell.y}`, cell)
  return editsFor(grid, wanted.values())
}

/** Paints every cell of the area with one colour (고른 색으로 채우기). */
export function fillRect(grid: Grid, rect: Area, color: PaintColor): CellEdit[] {
  const wanted: { x: number; y: number; color: string | null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const value = inRect(rect, x, y) ? colorAt(color, x, y) : undefined
      if (value !== undefined) wanted.push({ x, y, color: value })
    }
  }
  return editsFor(grid, wanted)
}
