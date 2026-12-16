import { paintQuarterSides, type QuarterSides } from '../../../shared/quarterSides'
import type { TestMapCells } from '../../../shared/tileTestMap'

type MapTop = { width: number; height: number; data: Uint8ClampedArray }

const sample = [
  '111111111111',
  '111111111111',
  '111100111111',
  '111100111111',
  '111111111111',
  '111111111111',
  '111111111011',
  '111111110011'
]

export const quarterTestMap: TestMapCells = {
  cols: sample[0].length, rows: sample.length, cells: sample.join('')
}

/** Shift each 16-piece diamond to the corner of four game cells, as in the room renderer. */
export function quarterPiecePosition(x: number, y: number, rows: number, tileSize: number): [number, number] {
  return [Math.round((x - y + rows - 1) * tileSize / 2), Math.round((x + y - 1) * tileSize / 4)]
}

export function clipQuarterMapTop(top: MapTop, map: TestMapCells, tileSize: number): void {
  // Clip the half-cell pieces at the bounds of the game grid using pixel centers.
  for (let y = 0; y < top.height; y++) {
    const vertical = (y + 0.5) * 2 / tileSize
    for (let x = 0; x < top.width; x++) {
      const horizontal = (x + 0.5) / tileSize - map.rows / 2
      const u = horizontal + vertical, v = vertical - horizontal
      if (u >= 0 && u < map.cols && v >= 0 && v < map.rows) continue
      const offset = (y * top.width + x) * 4
      top.data.fill(0, offset, offset + 4)
    }
  }
}

export function quarterMapWithSides(top: MapTop, map: TestMapCells, tileSize: number, floorThickness: number,
  lowerEmpty: boolean, style: QuarterSides): ReturnType<typeof paintQuarterSides> {
  const ground = { style }
  const air = { draw: false }
  const cells = Array.from({ length: map.rows }, (_, y) => Array.from({ length: map.cols }, (_, x) =>
    lowerEmpty && map.cells[y * map.cols + x] === '0' ? air : ground))
  return paintQuarterSides(top, { view: 'quarter', tileSize, floorThickness, cells })
}
