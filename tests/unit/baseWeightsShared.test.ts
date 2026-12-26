import { describe, expect, it } from 'vitest'
import { baseWeightsShared } from '../../src/shared/tileBaseMap'

describe('baseWeightsShared', () => {
  it.each([
    [[70, 15, 10, 5], 0, 60, [60, 25, 10, 5]],
    [[70, 15, 10, 5], 0, 90, [90, 0, 5, 5]],
    [[70, 15, 10, 5], 1, 40, [60, 40, 0, 0]],
    [[70, 15, 10, 5], 3, 20, [70, 15, 0, 15].map((n, i) => i === 3 ? 20 : i === 1 ? 10 : n)],
    [[70, 15, 10, 5], 3, 0, [70, 15, 15, 0]],
    [[50, 50], 1, 100, [0, 100]]
  ])('%j의 %i번을 %i%%로', (weights, variant, value, want) => {
    const next = baseWeightsShared(weights, variant, value)
    expect(next).toEqual(want)
    expect(next.reduce((sum, weight) => sum + weight, 0)).toBe(100)
  })
})
