import { describe, expect, it } from 'vitest'
import { diffMotion, keepUnchanged } from '../../src/core/stages/modelMotion'
import { defaultMotions, type MotionDoc } from '../../src/shared/mannequinMotion'
import type { MotionPlan } from '../../src/shared/motions'
import type { RigMotionPlan, RigPose } from '../../src/shared/rig'

const walk = (): MotionDoc => structuredClone(defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc)
const pose = (tag: number): RigPose => ({ rot: { tag }, world: {}, move: {}, ik: {}, attach: {}, order: {} })
const plan = (ids: string[], tag: number): MotionPlan & { rig: RigMotionPlan } => ({
  kind: 'rig', rows: ids.map(() => ({ pose: '', durationMs: 100, x: 0, y: 0 })),
  rig: { poses: ids.map((_, i) => pose(tag + i)), cuts: ids.map(() => ({})), loop: true, ground: 'floor', travel: 0, hit: null }
})

describe('모형 동작 새 판 비교 (M10d)', () => {
  it('자세를 바꾼 컷만 다시 짓는 컷으로 고른다', () => {
    const before = walk()
    const after = walk()
    after.keys.c2 = { ...after.keys.c2, pose: { ...after.keys.c2.pose, 'torso.bend': 12 } }
    expect(diffMotion(before, after)).toMatchObject({ posed: ['c2'], timed: [], added: [], removed: [], reordered: false })
  })

  it('타격을 다른 컷으로 옮기면 떠난 컷과 간 컷을 다시 짓는다', () => {
    const before = walk()
    before.hit = { cutId: 'c2', chain: 'arm_r' }
    const after = walk()
    after.hit = { cutId: 'c4', chain: 'arm_r' }
    expect(diffMotion(before, after).posed).toEqual(['c2', 'c4'])
    const chain = walk()
    chain.hit = { cutId: 'c2', chain: 'arm_l' }
    expect(diffMotion(before, chain).posed).toEqual(['c2'])
    expect(diffMotion(walk(), chain).posed).toEqual(['c2'])
  })

  it('시간만 바꾼 컷은 다시 짓지 않는다', () => {
    const after = walk()
    after.cuts[2].ms = 200
    expect(diffMotion(walk(), after)).toMatchObject({ posed: [], timed: ['c3'], added: [], removed: [] })
  })

  it('더한 컷과 지운 컷을 id로 찾고 나머지는 그대로 둔다', () => {
    const added = walk()
    added.cuts.splice(3, 0, { id: 'c7', label: '멈칫', ms: 80 })
    added.keys.c7 = { pose: { 'torso.bend': 5 }, ease: 'step' }
    expect(diffMotion(walk(), added)).toMatchObject({ added: ['c7'], removed: [], posed: [], timed: [] })

    const removed = walk()
    removed.cuts = removed.cuts.filter(({ id }) => id !== 'c5')
    delete removed.keys.c5
    expect(diffMotion(walk(), removed)).toMatchObject({ added: [], removed: ['c5'], posed: [], ids: ['c1', 'c2', 'c3', 'c4', 'c6'] })
  })

  it('순서만 바꾸면 다시 짓지 않고 순서 바뀜으로 알린다', () => {
    const after = walk()
    ;[after.cuts[1], after.cuts[2]] = [after.cuts[2], after.cuts[1]]
    expect(diffMotion(walk(), after)).toMatchObject({ reordered: true, posed: [], added: [], removed: [], ids: ['c1', 'c3', 'c2', 'c4', 'c5', 'c6'] })
  })

  it('바뀌지 않은 컷은 이전 판의 리그 자세를 그대로 쓴다', () => {
    const before = walk()
    const after = walk()
    after.keys.c2 = { ...after.keys.c2, pose: { ...after.keys.c2.pose, 'torso.bend': 12 } }
    ;[after.cuts[3], after.cuts[4]] = [after.cuts[4], after.cuts[3]]
    const oldIds = before.cuts.map(({ id }) => id)
    const diff = diffMotion(before, after)
    const merged = keepUnchanged(oldIds, plan(oldIds, 0), diff, plan(diff.ids, 100))
    // c2 changed (the new projection, index 1); c5 and c4 swapped places but keep their own old poses.
    expect(merged.rig.poses.map((p) => p.rot.tag)).toEqual([0, 101, 2, 4, 3, 5])
  })
})
