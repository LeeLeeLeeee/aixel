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
  it('Workbench 공통 그림과 크기 및 RGBA8 전체가 같음', () => {
    const expected = decodePng(readFileSync(`${dir}/expected.png`))
    const got = paintQuarterSides(top, options)
    expect([got.width, got.height]).toEqual([expected.width, expected.height])
    expect(Buffer.from(got.data)).toEqual(Buffer.from(expected.data))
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
