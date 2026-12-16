import { describe, expect, it } from 'vitest'
import { clipQuarterMapTop, quarterMapWithSides, quarterPiecePosition, shiftQuarterPiece } from '../../src/renderer/workspace/tiles/quarterTestMap'

import { AIR_EDGE_PAINT, edgePiecePixels, edgeShape } from '../../src/shared/tileEdgeShape'
import { tilesetSettingsProblem } from '../../src/shared/tileKinds'
import { quarterMapCell, testMapPixels } from '../../src/shared/tileTestMap'

const tileSizes = Array.from({ length: 57 }, (_, i) => i + 8).filter((tileSize) =>
  !tilesetSettingsProblem({ tileSize, layout: 16, view: 'quarter', upper: { source: 'asset', assetId: 'grass' }, lower: { source: 'empty' } }))

const rock = [120, 160, 200, 255]
const style = { left: 75, right: 50, drop: 1, color: '#804020' }

function flatImage(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set(rock, i)
  return { width, height, data }
}

function pixel({ data, width }: { data: Uint8Array | Uint8ClampedArray; width: number }, x: number, y: number) {
  const i = (y * width + x) * 4
  return Array.from(data.slice(i, i + 4))
}

describe('쿼터뷰 경계 모양의 시험 맵', () => {
  it('조각을 네 칸의 교차점에 놓고 맵의 투영 범위에서 자름', () => {
    expect(quarterPiecePosition(0, 0, 1, 8)).toEqual([0, -2])
    expect(quarterPiecePosition(1, 0, 1, 8)).toEqual([4, 0])
    expect(quarterPiecePosition(0, 1, 1, 8)).toEqual([-4, 0])
    const map = { cols: 1, rows: 1, cells: '1' }
    const top = flatImage(8, 4)
    clipQuarterMapTop(top, map, 8)
    expect(pixel(top, 0, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(top, 3, 3)).toEqual(rock)
    expect(pixel(top, 4, 3)).toEqual(rock)
    expect(quarterMapWithSides(top, map, 8, 0, true, style)).toBe(top)
    const thick = quarterMapWithSides(top, map, 8, 3, true, style)
    expect(thick.height).toBe(7)
    expect(pixel(thick, 3, 4)).toEqual(rock)
    expect(pixel(thick, 3, 5)).toEqual([96, 48, 24, 255])
    expect(pixel(thick, 4, 5)).toEqual([64, 32, 16, 255])
  })

  it.each(tileSizes)('%ipx에서 전부 칠한 16×10 마름모 맵에 투명한 틈이 없음', (tileSize) => {
    const map = { cols: 16, rows: 10, cells: '1'.repeat(160) }
    const { width, height } = testMapPixels(map, tileSize, true)
    const grid = { width: tileSize, height: tileSize / 2, quarter: true }
    const data = edgePiecePixels(edgeShape(15, grid, null), grid, { color: [120, 160, 200] }, AIR_EDGE_PAINT, 0, 0)
    const shifted = shiftQuarterPiece({ ...grid, data })
    const top = { width, height, data: new Uint8ClampedArray(width * height * 4) }
    for (let row = 0; row <= map.rows; row++) for (let col = 0; col <= map.cols; col++) {
      const [left, y] = quarterPiecePosition(col, row, map.rows, tileSize)
      const source = Number.isInteger(y) ? data : shifted
      const dy = Math.floor(y)
      for (let sy = 0; sy < grid.height; sy++) for (let sx = 0; sx < grid.width; sx++) {
        const px = sx + left, py = sy + dy
        if (px < 0 || py < 0 || px >= width || py >= height) continue
        const alpha = source[(sy * grid.width + sx) * 4 + 3]
        if (alpha) top.data[(py * width + px) * 4 + 3] = alpha
      }
    }
    clipQuarterMapTop(top, map, tileSize)
    let gaps = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const { u, v } = quarterMapCell(x + 0.5, y + 0.5, map.rows, tileSize)
      if (u >= 0 && u < map.cols && v >= 0 && v < map.rows && top.data[(y * width + x) * 4 + 3] === 0) gaps++
    }
    expect(gaps).toBe(0)
  })

  it('윗면의 투명 경계에만 내려 그리고 가장자리 기울기로 밝기를 고름', () => {
    const map = { cols: 3, rows: 3, cells: '111101111' }
    const top = flatImage(24, 12)
    clipQuarterMapTop(top, map, 8)
    const hole = flatImage(8, 4)
    clipQuarterMapTop(hole, { cols: 1, rows: 1, cells: '0' }, 8)
    for (let y = 0; y < hole.height; y++) for (let x = 0; x < hole.width; x++) {
      if (pixel(hole, x, y)[3]) top.data.fill(0, ((y + 4) * top.width + x + 8) * 4, ((y + 4) * top.width + x + 9) * 4)
    }
    const shallow = { ...style, drop: 0 }
    const thick = quarterMapWithSides(top, map, 8, 1, true, shallow)
    expect(pixel(thick, 11, 4)).toEqual([64, 32, 16, 255])
    expect(pixel(thick, 12, 4)).toEqual([96, 48, 24, 255])
    expect(pixel(thick, 11, 7)).toEqual([0, 0, 0, 0])
    expect(pixel(thick, 12, 7)).toEqual([0, 0, 0, 0])
    const lowerMaterial = quarterMapWithSides(top, map, 8, 1, false, shallow)
    expect(lowerMaterial).toEqual(thick)
  })
})
