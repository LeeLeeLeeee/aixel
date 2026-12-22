import type { PropCanvasSide, PropCanvasSize } from '../../../shared/propCanvas'
import { clamp } from '../../scene/DragHandle'

export type Edge = 'up' | 'left' | 'right' | 'cols' | 'rows'
export type Point = [number, number]

/** The floor cells' four corners on the canvas, from its top-left in pixels: top, right, bottom, left (쿼터뷰), or the rectangle's. */
export function floorCorners({ cols, rows, heightAllowance }: PropCanvasSize, tileSize: number, quarter: boolean): [Point, Point, Point, Point] {
  const y = heightAllowance * tileSize
  if (!quarter) return [[0, y], [cols * tileSize, y], [cols * tileSize, y + rows * tileSize], [0, y + rows * tileSize]]
  const w = tileSize / 2, h = tileSize / 4
  return [[rows * w, y], [(cols + rows) * w, y + cols * h], [cols * w, y + (cols + rows) * h], [0, y + rows * h]]
}

/** The size after an edge is dragged by dx, dy pixels of the picture, in whole tiles. `both`: columns on both sides. */
export function draggedSize(from: PropCanvasSize, edge: Edge, dx: number, dy: number, tileSize: number, quarter: boolean, both: boolean): { size: PropCanvasSize; side: PropCanvasSide | null } {
  const cells = (value: number, low: number): number => clamp(Math.round(value), low, 8)
  if (edge === 'up') return { size: { ...from, heightAllowance: cells(from.heightAllowance - dy / tileSize, 0) }, side: null }
  if (edge === 'left') return { size: { ...from, cols: cells(from.cols - dx / tileSize, 1) }, side: both ? 'both' : 'left' }
  if (edge === 'right') return { size: { ...from, cols: cells(from.cols + dx / tileSize, 1) }, side: both ? 'both' : 'right' }
  if (!quarter) return { size: { ...from, rows: cells(from.rows - dy / tileSize, 1) }, side: null }
  // 쿼터뷰: the diamond's two upper edges move outward along the other axis.
  const along = ((edge === 'cols' ? -dx : dx) / (tileSize / 2) - dy / (tileSize / 4)) / 2
  return { size: { ...from, [edge]: cells(from[edge as 'cols' | 'rows'] + along, 1) }, side: both ? 'both' : edge === 'cols' ? 'left' : 'right' }
}
