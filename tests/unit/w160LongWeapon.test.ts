import { expect, it } from 'vitest'
import { blankImage, type Rgba } from '../../src/core/png'
import { validatePixelization } from '../../src/core/stages/pixelization'

const palette = ['#c83c32', '#2850dc']

/** 40칸 몸 옆에 머리보다 4칸 높은 창을 세운 그림. */
function spearman(): Rgba {
  const image = blankImage(64, 64)
  const fill = (x0: number, x1: number, y0: number, color: number[]) => {
    for (let y = y0; y < 63; y++) for (let x = x0; x < x1; x++) image.data.set([...color, 255], 4 * (y * 64 + x))
  }
  fill(26, 38, 23, [200, 60, 50])
  fill(38, 40, 19, [40, 80, 220])
  return image
}

it('머리보다 높은 무기가 있으면 무기 끝까지의 높이를 함께 알려야 받는다', () => {
  const size = { width: 64, height: 64, characterHeight: 40 }
  expect(() => validatePixelization(spearman(), size, palette)).toThrow('키는 40칸이어야 합니다.')
  expect(validatePixelization(spearman(), size, palette, false, 44)).toMatchObject({ height: 44 })
})
