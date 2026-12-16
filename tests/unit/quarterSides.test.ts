import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodePng, blankImage } from '../../src/core/png'
import { parseGameProfile } from '../../src/core/profile'
import { paintQuarterSides, type QuarterSideCell, type QuarterSides } from '../../src/shared/quarterSides'

const dir = 'tests/fixtures/quarter-sides'
const fixture: {
  view: 'quarter'
  tileSize: number
  terrain: string[][]
  terrains: { id: string; draw?: boolean }[]
  floorThickness: number
  quarterSides: QuarterSides
} = JSON.parse(readFileSync(`${dir}/input.json`, 'utf8'))
const top = decodePng(readFileSync(`${dir}/top.png`))
const cells = fixture.terrain.map((row) => row.map((id) => ({
  draw: fixture.terrains.find((terrain) => terrain.id === id)?.draw,
  style: id === 'rock' ? fixture.quarterSides : undefined
})))
const options = { view: fixture.view, tileSize: fixture.tileSize, floorThickness: fixture.floorThickness, cells }

describe('쿼터뷰 평지 옆면', () => {
  it.each(['', 'curved-'])('Workbench 공통 그림 %s의 크기 및 RGBA8 전체가 같음', (prefix) => {
    const source = decodePng(readFileSync(`${dir}/${prefix}top.png`))
    const expected = decodePng(readFileSync(`${dir}/${prefix}expected.png`))
    const got = paintQuarterSides(source, options)
    expect([got.width, got.height]).toEqual([expected.width, expected.height])
    expect(Buffer.from(got.data)).toEqual(Buffer.from(expected.data))
  })

  it.each([{ height: 1 }, { stair: true }])('높은 칸과 계단에서 평지 옆면을 건너뜀 (%j)', (raised) => {
    const center = cells.map((row, v) => row.map((cell, u) => u === 1 && v === 1 ? { ...cell, ...raised } : cell))
    const image = paintQuarterSides(top, { ...options, cells: center })
    expect(image.data[(4 * image.width + 11) * 4 + 3]).toBe(0) // The lower pixel is in the raised center.
    const curved = decodePng(readFileSync(`${dir}/curved-top.png`))
    const result = paintQuarterSides(curved, { ...options, cells: center })
    expect(result.data[(5 * result.width + 12) * 4 + 3]).toBe(0) // The top pixel itself belongs to that cell.
  })

  it('빈 칸은 위, 왼쪽, 오른쪽, 아래, 대각선 순으로 그리는 평지 칸의 설정을 빌림', () => {
    const image = blankImage(24, 12)
    image.data.set([175, 151, 225, 255], (4 * 24 + 12) * 4) // In the center cell.
    const cell = (color: string) => ({ style: { left: 100, right: 100, drop: 0, color } })
    const north = cell('#ff0000'), west = cell('#00ff00'), east = cell('#0000ff'), diagonal = cell('#ffff00')
    const paint = (first: QuarterSideCell, second: QuarterSideCell, third: QuarterSideCell) => {
      const got = paintQuarterSides(image, { ...options, cells: [[diagonal, first, {}], [second, { draw: false }, third], [{}, {}, {}]] })
      return Array.from(got.data.slice((5 * 24 + 12) * 4, (5 * 24 + 13) * 4))
    }
    expect(paint(north, west, east)).toEqual([255, 0, 0, 255])
    expect(paint({ ...north, height: 1 }, west, east)).toEqual([0, 255, 0, 255])
    expect(paint({ ...north, stair: true }, { ...west, draw: false }, east)).toEqual([0, 0, 255, 255])
    expect(paint({}, {}, {})).toEqual([255, 255, 0, 255])
  })

  it('두께가 0이거나 쿼터뷰가 아니거나 옆면 지형이 없으면 윗면을 그대로 반환함', () => {
    expect(paintQuarterSides(top, { ...options, floorThickness: 0 })).toBe(top)
    expect(paintQuarterSides(top, { ...options, view: 'side' })).toBe(top)
    expect(paintQuarterSides(top, { ...options, cells: cells.map((row) => row.map(({ draw }) => ({ draw }))) })).toBe(top)
  })

  it('덮개는 윗면의 색을 쓰고 그 아래는 지정한 색과 밝기를 적용하며 알파를 보존함', () => {
    const image = blankImage(8, 4)
    image.data.set([175, 151, 225, 128], (3 * 8 + 3) * 4)
    image.data.set([175, 151, 225, 128], (3 * 8 + 4) * 4)
    const cell: QuarterSideCell = { style: { left: 50, right: 25, drop: 1, color: '#030507' } }
    const result = paintQuarterSides(image, { view: 'quarter', tileSize: 8, floorThickness: 3, cells: [[cell]] })
    const pixel = (x: number, y: number) => Array.from(result.data.subarray((y * 8 + x) * 4, (y * 8 + x + 1) * 4))
    expect(pixel(3, 4)).toEqual([175, 151, 225, 128])
    expect(pixel(4, 4)).toEqual([175, 151, 225, 128])
    expect(pixel(3, 5)).toEqual([2, 3, 4, 128])
    expect(pixel(4, 5)).toEqual([1, 1, 2, 128])
    expect(pixel(3, 6)).toEqual(pixel(3, 5))
    expect(pixel(4, 6)).toEqual(pixel(4, 5))
  })
})

describe('게임 프로필 바닥 두께', () => {
  const profile = {
    schemaVersion: 1, gameId: 'quarter-game', version: 1, view: 'top', camera: 'quarter',
    tileSize: null, palette: null, style: null, referenceHeight: null, characters: [], items: []
  }

  it('쿼터뷰의 양수 두께만 읽음', () => {
    for (const floorThickness of [1, 64]) {
      expect(parseGameProfile({ ...profile, floorThickness }).floorThickness).toBe(floorThickness)
    }
    expect(parseGameProfile({ ...profile, view: 'side', floorThickness: 3 }).floorThickness).toBe(3)
    expect(parseGameProfile(profile)).not.toHaveProperty('floorThickness')
    expect(parseGameProfile({ ...profile, floorThickness: 0 })).not.toHaveProperty('floorThickness')
    expect(parseGameProfile({ ...profile, floorThickness: 3, camera: undefined })).not.toHaveProperty('floorThickness')
    expect(parseGameProfile({ ...profile, floorThickness: 3, camera: 'top-down' })).not.toHaveProperty('floorThickness')
    expect(parseGameProfile({ ...profile, floorThickness: 3, camera: 'side' })).not.toHaveProperty('floorThickness')
  })

  it.each([-1, 65, 1.5, '3'])('규격을 벗어난 쿼터뷰 두께 %s를 거절함', (floorThickness) => {
    expect(() => parseGameProfile({ ...profile, floorThickness })).toThrow('floorThickness')
  })
})
