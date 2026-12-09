import type { CellEdit, Grid, Point, Rect } from './grid'
import { cellAt, editsFor, inBounds } from './grid'
import { colorAt, type PaintColor } from './colorSource'

/** Copied cells. `origin` is where they came from, so a plain paste puts them back in the same place. */
export interface Clip {
  origin: Point
  width: number
  height: number
  cells: (string | null)[]
}

export function copyRect(grid: Grid, rect: Rect): Clip {
  const cells: (string | null)[] = []
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < rect.width; x++) cells.push(cellAt(grid, rect.x + x, rect.y + y))
  }
  return { origin: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height, cells }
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

export type MoveResult = { ok: true; edits: CellEdit[]; rect: Rect } | { ok: false; reason: string }

/**
 * Moves the coloured cells inside `rect` by (dx, dy). The cells they leave become transparent; the moved cells
 * cover what is under them. Refuses, changing nothing, if a coloured cell would leave the canvas.
 */
export function moveRect(grid: Grid, rect: Rect, dx: number, dy: number): MoveResult {
  const moved = new Map<number, string>()
  const cleared: { x: number; y: number; color: string | null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const color = cellAt(grid, x, y)
      if (color === null) continue
      const tx = x + dx
      const ty = y + dy
      if (!inBounds(grid, tx, ty)) return { ok: false, reason: `칠한 칸 (${x}, ${y})가 캔버스 밖으로 나가서 옮기지 않았습니다` }
      cleared.push({ x, y, color: null })
      moved.set(ty * grid.width + tx, color)
    }
  }
  const placed = [...moved.entries()].map(([i, color]) => ({ x: i % grid.width, y: Math.floor(i / grid.width), color }))
  const next = { x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height }
  return { ok: true, edits: editsFor(grid, [...cleared, ...placed]), rect: next }
}

/** Clears the rectangle (Delete key on a selection). */
export function clearRect(grid: Grid, rect: Rect): CellEdit[] {
  const wanted: { x: number; y: number; color: null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      wanted.push({ x, y, color: null })
    }
  }
  return editsFor(grid, wanted)
}

/** Clears every cell outside the rectangle (영역 밖만 지우기). */
export function clearOutside(grid: Grid, rect: Rect): CellEdit[] {
  const wanted: { x: number; y: number; color: null }[] = []
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height) wanted.push({ x, y, color: null })
    }
  }
  return editsFor(grid, wanted)
}

/** Mirrors the rectangle's cells in place: `x` swaps left and right, `y` swaps top and bottom. Transparent cells move too. */
export function flipRect(grid: Grid, rect: Rect, axis: 'x' | 'y'): CellEdit[] {
  const wanted: { x: number; y: number; color: string | null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const sx = axis === 'x' ? rect.x + rect.width - 1 - (x - rect.x) : x
      const sy = axis === 'y' ? rect.y + rect.height - 1 - (y - rect.y) : y
      wanted.push({ x, y, color: cellAt(grid, sx, sy) })
    }
  }
  return editsFor(grid, wanted)
}

/** Paints every cell of the rectangle with one colour (고른 색으로 채우기). */
export function fillRect(grid: Grid, rect: Rect, color: PaintColor): CellEdit[] {
  const wanted: { x: number; y: number; color: string | null }[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const value = colorAt(color, x, y)
      if (value !== undefined) wanted.push({ x, y, color: value })
    }
  }
  return editsFor(grid, wanted)
}
