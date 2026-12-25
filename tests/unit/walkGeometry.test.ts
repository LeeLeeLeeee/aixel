import { expect, it } from 'vitest'
import type { WalkDoc, WalkLeg } from '../../src/shared/trail'
import { layLeg, movedLegJoint, movedLegs, turnedKnee, withoutPair, withPair } from '../../src/renderer/workspace/assets/trail/walkGeometry'

const image = { hash: 'x', ext: 'png' }
const limb = { image, width: 20, height: 6, front: [2, 3] as [number, number], back: [17, 3] as [number, number] }
const legs: WalkLeg[] = [
  { hip: [32, 4], foot: [40, -12], bend: 1 }, { hip: [32, 18], foot: [40, 34], bend: -1 },
  { hip: [8, 4], foot: [0, -12], bend: -1 }, { hip: [8, 18], foot: [0, 34], bend: 1 }
]
const doc: WalkDoc = { kind: 'walk', source: null, stride: 16, legs, parts: { head: limb, body: { image, width: 41, height: 23 }, tail: limb } }
const left = (all: WalkLeg[], what: 'hip' | 'foot' | 'bend') => all.filter((_, i) => i % 2 === 0).map((leg) => leg[what])

it('쌍을 더하면 뒤 절반의 무릎은 뒤로 굽고, 손본 다리는 그대로다', () => {
  const six = withPair(legs, { width: 41 })
  const eight = withPair(six, { width: 41 })
  expect(left(eight, 'bend')).toEqual([1, 1, -1, -1])
  expect(eight).toEqual(expect.arrayContaining(legs))
  for (const all of [six, eight]) {
    const hips = left(all, 'hip').map((hip) => (hip as number[])[0])
    expect(hips).toEqual(hips.toSorted((a, b) => b - a))
    expect(new Set(hips).size).toBe(hips.length)
  }
  expect(withPair(eight, { width: 41 })).toBe(eight)
  expect(withoutPair(six, 1)).toEqual(legs)
  const two = withoutPair(legs, 0)
  expect(withoutPair(two, 0)).toBe(two)
  expect(withPair(two, { width: 41 })).toHaveLength(4)
})

it('맞은편은 거울처럼 움직이고, 엉덩이는 앞뒤 쌍을 넘지 않으며, 발은 다리가 닿는 곳에서 멈춘다', () => {
  const both = movedLegs(doc, 0, 'foot', -3, 2, true)
  expect([both[0].foot, both[1].foot]).toEqual([[37, -10], [37, 32]])
  expect(movedLegs(doc, 0, 'foot', -3, 2, false)[1]).toEqual(legs[1])
  expect(movedLegs(doc, 2, 'hip', 99, 0, true).slice(2).map(({ hip }) => hip[0])).toEqual([32, 32])
  const [far] = movedLegs(doc, 0, 'foot', 0, -500, false)
  expect(Math.hypot(far.foot[0] - far.hip[0], far.foot[1] - far.hip[1])).toBeLessThanOrEqual(30 * 0.95)
  expect(turnedKnee(legs, 0, true).map(({ bend }) => bend)).toEqual([-1, 1, -1, 1])
})

it('무릎은 굽힘 +1이면 화면에서 시계 방향 쪽이고, 다리 그림의 두 관절은 겹치지 않는다', () => {
  const { knee, foot } = layLeg({ x: 0, y: 0 }, { x: 20, y: 0 }, [15, 15], 1)
  expect([knee.x, foot.x]).toEqual([expect.closeTo(10), expect.closeTo(20)])
  expect(knee.y).toBeGreaterThan(0)
  expect(layLeg({ x: 0, y: 0 }, { x: 20, y: 0 }, [15, 15], -1).knee.y).toBeCloseTo(-knee.y)
  expect(movedLegJoint(limb, 'front', 15, 0)).toEqual({ front: [2, 3], back: [17, 3] })
  expect(movedLegJoint(limb, 'front', -9, 9)).toEqual({ front: [0, 5], back: [17, 3] })
})
