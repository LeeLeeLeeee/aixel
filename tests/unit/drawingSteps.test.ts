import { describe, expect, it } from 'vitest'
import { blankImage, setPixel } from '../../src/core/png'
import { inspectPixelization, validatePixelization } from '../../src/core/stages/pixelization'
import { improvementFit } from '../../src/renderer/stage/tasks/designComparison'

describe('그림 작업 단계', () => {
  it('픽셀화 결과의 키, 바닥선과 팔레트 밖 색을 실제 그림에서 읽는다', () => {
    const image = blankImage(8, 8)
    setPixel(image, 2, 2, '#aabbcc')
    setPixel(image, 3, 4, '#ffffff')
    setPixel(image, 4, 6, '#ffffff')
    const palette = ['#AABBCC']
    expect(inspectPixelization(image, palette)).toMatchObject({ actual: 5, last: 6, outside: 1 })
    expect(() => validatePixelization(image, { width: 8, height: 8, characterHeight: 5 }, palette)).toThrow('팔레트 밖 색이 1개 있습니다.')
    expect(inspectPixelization(image, [...palette, '#ffffff'])).toMatchObject({ outside: 0 })
    expect(inspectPixelization(blankImage(8, 8), palette)).toMatchObject({ actual: 0, last: -1 })
  })

  it('그림 안쪽 빈 곳에 떨어진 먼지가 발 중심을 옮기지 않는다', () => {
    const before = blankImage(10, 10)
    for (let y = 2; y < 8; y++) setPixel(before, 1, y, '#ffffff')
    setPixel(before, 8, 2, '#ffffff')
    const after = { ...before, data: new Uint8ClampedArray(before.data) }
    for (let x = 5; x < 9; x++) before.data[(6 * 10 + x) * 4 + 3] = 1
    expect(improvementFit({ ...before, data: new Uint8ClampedArray(before.data) }, after)?.result.x).toBe(1)
  })

  it('몸의 키와 발 위치로 시안과 개선본을 같은 배율에 놓는다', () => {
    const before = blankImage(8, 10)
    const after = blankImage(12, 14)
    for (let y = 2; y < 6; y++) setPixel(before, 3, y, '#ffffff')
    for (let y = 3; y < 11; y++) {
      setPixel(after, 7, y, '#ffffff')
      setPixel(after, 8, y, '#ffffff')
    }
    before.data[3] = 1
    after.data[after.data.length - 1] = 1
    const fit = improvementFit({ ...before, data: new Uint8ClampedArray(before.data) },
      { ...after, data: new Uint8ClampedArray(after.data) })
    expect(fit?.source).toEqual({ x: 3, y: 2, width: 1, height: 4 })
    expect(fit?.result).toEqual({ x: 7, y: 3, width: 2, height: 8 })
    setPixel(before, 0, 0, '#000000')
    setPixel(before, 0, 9, '#000000')
    expect(improvementFit({ ...before, data: new Uint8ClampedArray(before.data) },
      { ...after, data: new Uint8ClampedArray(after.data) })).toBeNull()
  })
})
