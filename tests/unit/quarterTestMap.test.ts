import { describe, expect, it } from 'vitest'
import { clipQuarterMapTop, quarterMapWithSides, quarterPiecePosition } from '../../src/renderer/workspace/tiles/quarterTestMap'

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

  it('빈 칸의 앞쪽 경계에만 내려 그리고 아래 재질이 있으면 그 경계를 건너뜀', () => {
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
    expect(pixel(thick, 11, 4)).toEqual([96, 48, 24, 255])
    expect(pixel(thick, 12, 4)).toEqual([64, 32, 16, 255])
    expect(pixel(thick, 11, 7)).toEqual([0, 0, 0, 0])
    expect(pixel(thick, 12, 7)).toEqual([0, 0, 0, 0])
    const lowerMaterial = quarterMapWithSides(top, map, 8, 1, false, shallow)
    expect(pixel(lowerMaterial, 11, 4)).toEqual([0, 0, 0, 0])
  })
})
