import { describe, expect, it } from 'vitest'
import { bodyPlanFor } from '../../src/shared/bodyPlan'
import { partDef } from '../../src/shared/mannequin'
import { partMove, rootMove } from '../../src/shared/mannequinHandles'

// M23 A: the body and part moves the two 3D editors share. `base` gives the other values (the 모형 editor passes its
// current fit, the 동작 editor the drag's start pose); `start` gives where the moved values were when the drag began.

const humanoid = bodyPlanFor({ template: 'humanoid', templateVersion: 1 })
const armL = partDef(humanoid, 'arm_l_up')!
const armR = partDef(humanoid, 'arm_r_up')!

describe('rootMove', () => {
  it('moves from the start values and keeps the other values of base', () => {
    const base = { 'root.x': 0.5, 'leg_l_lo.bend': 70 }
    const start = { 'root.x': 0.2, 'leg_l_lo.bend': 30 }
    expect(rootMove(base, start, { x: 0.1, y: 0.05, z: -0.2 })).toEqual({ rest: { 'root.x': 0.3, 'root.y': 0.05, 'root.z': -0.2, 'leg_l_lo.bend': 70 }, stopped: null })
  })
  it('stops at the range ends and says so', () => {
    expect(rootMove({}, {}, { x: 5, y: -1, z: 0 })).toEqual({
      rest: { 'root.x': 2, 'root.y': 0, 'root.z': 0 },
      stopped: '몸 전체는 옆과 앞뒤로 몸 높이의 ±2배, 바닥에서 0–2배까지 옮깁니다'
    })
  })
})

describe('partMove', () => {
  it('moves from the start values, keeps base for the rest and leaves out a 0', () => {
    const base = { 'arm_l_up.y': 0.01, 'leg_l_lo.bend': 70 }
    const start = { 'arm_l_up.x': 0.01, 'arm_l_up.y': 0.02, 'leg_l_lo.bend': 30 }
    expect(partMove(base, start, armL, { x: 0.005, y: -0.02, z: 0 })).toEqual({ rest: { 'arm_l_up.x': 0.015, 'leg_l_lo.bend': 70 }, stopped: null })
  })
  it('turns x outward on the right side', () => {
    expect(partMove({}, {}, armR, { x: 0.01, y: 0, z: 0 }).rest).toEqual({ 'arm_r_up.x': -0.01 })
  })
  it('stops at the part range (the record: 왼 위팔 ±0.03)', () => {
    expect(partMove({ 'leg_l_lo.bend': 150 }, {}, armL, { x: 1, y: -1, z: 1 })).toEqual({
      rest: { 'leg_l_lo.bend': 150, 'arm_l_up.x': 0.03, 'arm_l_up.y': -0.03, 'arm_l_up.z': 0.03 },
      stopped: '왼 위팔 위치는 몸 높이의 ±0.03배 안입니다'
    })
  })
})
