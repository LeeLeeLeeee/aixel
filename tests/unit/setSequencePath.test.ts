import { describe, expect, it } from 'vitest'
import type { StageEffect } from '../../src/shared/effectStage'
import { partPoint, sequenceParts } from '../../src/renderer/effects/setSequence'

const dot = (durationMs: number): StageEffect => ({ kind: 'draw', width: 4, height: 4, anchor: { x: 2, y: 2 }, loop: false, durationMs, draw: () => undefined })
const phases = [
  { phase: 'cast' as const, effect: dot(100) },
  { phase: 'travel' as const, effect: dot(50) },
  { phase: 'hit' as const, effect: dot(200) }
]
const arc = [{ x: 10, y: 5, tMs: 0 }, { x: 50, y: -15, tMs: 300 }, { x: 90, y: 5, tMs: 600 }]

describe('M33c 이어 보기 날아감 길', () => {
  it('길이 없으면 비행 거리만큼 곧게', () => {
    const travel = sequenceParts(phases, { distance: 64, travelMs: 400 })[1]
    expect(travel.ms).toBe(400)
    expect(partPoint(travel, 200)).toEqual({ x: 32, y: 0 })
  })

  it('길이 있으면 그 길로 날고, 시간과 맞는 자리는 길에서 온다', () => {
    const [cast, travel, hit] = sequenceParts(phases, { distance: 64, travelMs: 400 }, arc)
    expect(cast.from).toEqual({ x: 0, y: 0 })
    expect(travel.ms).toBe(600)
    expect(partPoint(travel, 0)).toEqual({ x: 0, y: 0 })
    expect(partPoint(travel, 300)).toEqual({ x: 40, y: -20 })
    expect(hit.start).toBe(700)
    expect(hit.from).toEqual({ x: 80, y: 0 })
  })
})
