import { expect, it } from 'vitest'
import { createKindAsset } from '../../src/core/stages/kinds'
import { inspectPixelization, validatePixelization } from '../../src/core/stages/pixelization'
import { blankImage, setPixel } from '../../src/core/png'
import { itemSettingsProblem, type ItemSettings } from '../../src/shared/kinds'
import { baseMapFileProblem, baseWeightsProblem, emptyBaseMap } from '../../src/shared/tileBaseMap'
import { materialSettingsProblem } from '../../src/shared/tileKinds'
import { tempLibrary } from './helpers'

const item = (size: number) => ({ size, held: false, madeFor: null }) as ItemSettings

it('W154 E6: 아이템 캔버스는 8, 16, 24, 32, 48, 64칸이고 그 밖은 거절합니다', () => {
  for (const size of [8, 16, 24, 32, 48, 64]) expect(itemSettingsProblem(item(size))).toBeNull()
  for (const size of [7, 12, 65, 96]) expect(itemSettingsProblem(item(size))).toContain('8, 16, 24, 32, 48, 64')
})

it.each([8, 64])('W154 E6: %i칸 아이템은 테두리 한 칸만 비우고 가득 그린 그림을 그대로 받습니다', async (size) => {
  const lib = await tempLibrary()
  const { defaults } = await createKindAsset({ root: lib.root, name: '보석', request: '보석', gameId: null, settings: { kind: 'item', item: item(size) } })
  expect(defaults).toMatchObject({ canvas: { width: size, height: size }, characterHeight: size - 2 })
  const picture = blankImage(size, size)
  for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) setPixel(picture, x, y, '#ff0000')
  expect(inspectPixelization(picture, ['#ff0000'], 'item')).toMatchObject({ edge: false, actual: size - 2, bodyWidth: size - 2 })
  expect(validatePixelization(picture, { kind: 'item', width: size, height: size, longSide: size - 2 }, ['#ff0000']))
    .toEqual({ x: 1, y: 1, width: size - 2, height: size - 2 })
})

it('W154 E6: 재질 변형은 다섯 장까지이고, 네 장까지의 기본 비율은 그대로입니다', () => {
  const material = (variants: number) => ({ tileSize: 16, view: 'top-down', repeat: 'both', variants }) as const
  for (const count of [1, 2, 3, 4, 5]) expect(materialSettingsProblem(material(count))).toBeNull()
  expect(materialSettingsProblem(material(6))).toContain('5')
  expect([1, 2, 3, 4].map((count) => emptyBaseMap(count).weights)).toEqual([[100], [80, 20], [70, 20, 10], [70, 15, 10, 5]])
  const five = emptyBaseMap(5)
  expect(five.weights).toHaveLength(5)
  expect(baseWeightsProblem(five.weights, 5)).toBeNull()
  expect(baseMapFileProblem({ ...five, pins: { 0: 4 } }, 5)).toBeNull()
})
