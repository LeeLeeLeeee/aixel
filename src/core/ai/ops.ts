import type { CellEdit } from '../methods/pixel/cells'
import { pixelAt, type Rgba } from '../png'
import type { Rect } from './view'

/*
 * Cell lists for the AI tools, worked out from the layer's current picture. Every edit carries the colour it
 * saw as `before`, so the core still refuses it if the picture changed in between (promise 1).
 * TODO(M1 merge): use the editor's pure tool functions in methods/pixel/tools/ once they are on main.
 */

/** Every cell in `rect` (whole canvas when absent) that is `from` now becomes `to`. */
export function replaceColorCells(image: Rgba, from: string | null, to: string | null, rect: Rect): CellEdit[] {
  const cells: CellEdit[] = []
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      if (pixelAt(image, x, y) === from) cells.push({ x, y, before: from, after: to })
    }
  }
  return cells
}

/** Contiguous fill (4 neighbours) from (x, y) over cells of the same colour as the start cell. */
export function fillCells(image: Rgba, x: number, y: number, to: string | null): CellEdit[] {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) throw new Error(`캔버스 밖 칸: (${x}, ${y})`)
  const from = pixelAt(image, x, y)
  if (from === to) return []
  const seen = new Uint8Array(image.width * image.height)
  const stack: [number, number][] = [[x, y]]
  const cells: CellEdit[] = []
  while (stack.length > 0) {
    const [cx, cy] = stack.pop() as [number, number]
    if (cx < 0 || cy < 0 || cx >= image.width || cy >= image.height) continue
    const i = cy * image.width + cx
    if (seen[i]) continue
    seen[i] = 1
    if (pixelAt(image, cx, cy) !== from) continue
    cells.push({ x: cx, y: cy, before: from, after: to })
    stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1])
  }
  return cells.sort((a, b) => a.y - b.y || a.x - b.x)
}

/**
 * Pastes the opaque cells of `source` inside `rect` onto `target` with their top-left at `to`. Transparent
 * source cells leave the target alone. Cells that would land off the canvas are refused, not cut.
 */
export function copyRegionCells(source: Rgba, target: Rgba, rect: Rect, to: { x: number; y: number }): CellEdit[] {
  if (to.x < 0 || to.y < 0 || to.x + rect.width > target.width || to.y + rect.height > target.height) {
    throw new Error(`붙일 자리 (${to.x}, ${to.y})에서 ${rect.width}×${rect.height}가 캔버스(${target.width}×${target.height}) 밖으로 나갑니다`)
  }
  const cells: CellEdit[] = []
  for (let dy = 0; dy < rect.height; dy++) {
    for (let dx = 0; dx < rect.width; dx++) {
      const color = pixelAt(source, rect.x + dx, rect.y + dy)
      if (color === null) continue
      const x = to.x + dx
      const y = to.y + dy
      const before = pixelAt(target, x, y)
      if (before !== color) cells.push({ x, y, before, after: color })
    }
  }
  return cells
}
