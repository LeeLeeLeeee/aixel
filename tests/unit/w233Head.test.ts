import { expect, it } from 'vitest'
import { blankImage, pixelAt, setPixel } from '../../src/core/png'
import { rotatedHead } from '../../src/core/stages/directDraw'
import { partChin } from '../../src/core/stages/referenceHead'

it('W233 · 머리 부위에서 폭이 좁아지는 매듭을 턱 아래로 본다', () => {
  const part = blankImage(20, 32)
  for (const [i, width] of [8, 11, 13, 11, 13, 15, 16, 16, 14, 11, 10, 8, 8, 7].entries())
    for (let x = 1; x <= width; x++) setPixel(part, x, 15 + i, '#ffaabb')
  expect(partChin(part)).toBe(25)
  expect(partChin(blankImage(20, 32))).toBeNull()
})

it('W233 · 좁아지는 턱은 남기고 그 아래 세 칸 너비의 목을 뺀다', () => {
  const part = blankImage(20, 32)
  for (const [i, width] of [5, 9, 12, 11, 12, 12, 11, 10, 9, 7, 5, 3, 3, 3].entries())
    for (let x = 1; x <= width; x++) setPixel(part, x, 16 + i, '#ffaabb')
  expect(partChin(part)).toBe(26)
})

it('W233 · 90도 밑그림에서 팔은 빼고 머리의 칸과 색을 그대로 옮긴다', () => {
  const base = blankImage(4, 5), mask = blankImage(4, 5)
  setPixel(base, 1, 1, '#ffaabb')
  setPixel(base, 1, 3, '#223344')
  setPixel(base, 2, 3, '#556677')
  setPixel(mask, 1, 1, '#ffffff')
  setPixel(mask, 1, 3, '#ffffff')
  const { image, angle, residual } = rotatedHead(base, { left: 1, top: 1, right: 3, bottom: 4 }, Math.PI * 0.6, mask)
  expect([image.width, image.height, angle, residual]).toEqual([3, 2, 90, 18])
  expect(pixelAt(image, 2, 0)).toBe('#ffaabb')
  expect(pixelAt(image, 0, 0)).toBe('#223344')
  expect(pixelAt(image, 0, 1)).toBeNull()
})
