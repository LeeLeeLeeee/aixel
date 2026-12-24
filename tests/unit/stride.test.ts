import { describe, expect, it } from 'vitest'
import cases from '../fixtures/stride-cases.json'
import { cutAtDistance, evenStrides, filledStrides, slips, soles, standingSoles, stepBetween, unevenCuts, withCycle } from '../../src/shared/stride'
import { blankImage, setPixel } from '../../src/core/png'

/** Feet painted as runs on rows counted up from the floor (row 9). */
const picture = (...feet: { from: number; to: number; up?: number }[]) => {
  const image = blankImage(60, 10)
  for (const { from, to, up = 0 } of feet) for (let x = from; x <= to; x++) setPixel(image, x, 9 - up, '#ffffff')
  return image
}

describe('W201 발 맞추기 계산', () => {
  it.each(cases.walk)('간 거리로 컷 고르기: $name', ({ strides, px, cut }) => expect(cutAtDistance(strides, px)).toBe(cut))

  it('바닥에 닿은 발을 찾고, 갈라진 앞코와 뒤꿈치는 한 발로 본다', () => {
    expect(soles(picture({ from: 5, to: 9 }, { from: 14, to: 20 }, { from: 40, to: 52, up: 1 }), 9)).toEqual([
      { left: 5, right: 20, up: 0 }, { left: 40, right: 52, up: 1 }
    ])
    expect(soles(picture({ from: 5, to: 7 }), 9)).toEqual([])
  })

  it('두 발이 닿으면 모형의 앞뒤 순서로 나누고, 발이 모자라면 재지 않는다', () => {
    const both = picture({ from: 5, to: 15 }, { from: 40, to: 50 })
    expect(standingSoles(both, 9, { l: 44, r: 12 })).toMatchObject({ r: { left: 5 }, l: { left: 40 } })
    expect(standingSoles(picture({ from: 5, to: 15 }), 9, { l: 44, r: 12 })).toEqual({})
  })

  it('이어서 디딘 발이 뒤로 간 만큼을 재고, 왼쪽을 보는 그림은 거꾸로 잰다', () => {
    const [a, b] = [{ l: { left: 40, right: 50, up: 0 } }, { l: { left: 28, right: 36, up: 0 } }]
    expect(stepBetween(a, b, 1)).toBe(13)
    expect(stepBetween(b, a, -1)).toBe(13)
    expect(stepBetween(a, { r: a.l }, 1)).toBeNull()
  })

  it('못 잰 컷은 평균으로 채우고 1px보다 작게 두지 않으며, 고르지 않은 컷을 알린다', () => {
    expect(filledStrides([15, null, 9])).toEqual([15, 12, 9])
    expect(filledStrides([10, -2])).toEqual([10, 1])
    expect(filledStrides([null, null])).toBeNull()
    expect(evenStrides(70, 4)).toEqual([17.5, 17.5, 17.5, 17.5])
    expect(unevenCuts([5, 15, 3, 5, 14, 4])).toEqual([1, 2, 4])
    expect(unevenCuts([14, 13, 8, 14, 13, 8])).toEqual([])
  })

  it('한 바퀴를 바꾸면 컷마다 같은 비율로 바꾸고 합계를 맞춘다', () => {
    expect(withCycle([14, 13, 8, 14, 13, 8], 140)).toEqual([28, 26, 16, 28, 26, 16])
    for (const cycle of [12, 45, 71, 160]) expect(withCycle([5, 15, 3, 5, 14, 4], cycle).reduce((a, b) => a + b)).toBe(cycle)
    expect(withCycle([5, 15, 3], 1)).toEqual([1, 1, 1])
    expect(withCycle([0, 0, 0, 0], 40)).toEqual([10, 10, 10, 10])
  })

  it('컷이 바뀔 때 발이 어긋나는 거리를 낸다', () => {
    expect(slips([8, 15, 10], [15, null, 10])).toEqual([-7, null, 0])
  })
})
