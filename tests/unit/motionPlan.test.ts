import { describe, expect, it } from 'vitest'
import { newPlanCutId, planKeys, planProblems, planStaleCuts, type AiPlanCut } from '../../src/shared/motionPlan'

const limits = { maxCuts: 16, minMs: 20, maxMs: 2000, maxPoseText: 400 }
const cut = (cutId: string, poseText: string, durationMs = 100, grounded = true): AiPlanCut => ({ cutId, durationMs, poseText, grounded })

describe('W99 k4 AI motion plan', () => {
  it('says each problem at its own cut', () => {
    const problems = planProblems([cut('a', 'x'), cut('b', ' ', 100), cut('c', 'y', 10.5)], limits)
    expect(problems).toEqual([
      { cutId: 'b', field: 'poseText', text: '자세 글 없음' },
      { cutId: 'c', field: 'durationMs', text: '시간은 20–2000ms 정수' }
    ])
    expect(planProblems(Array.from({ length: 17 }, (_, i) => cut(`c${i}`, 'x')), limits)[0]).toMatchObject({ cutId: null, text: '시트에는 16컷까지 넣습니다' })
  })

  it('draws nothing again when only times change', () => {
    const cuts = [cut('a', '왼발'), cut('b', '모음'), cut('c', '오른발')]
    const drawn = planKeys(cuts, true)
    const timed = cuts.map((c) => ({ ...c, durationMs: c.durationMs + 40 }))
    expect(planStaleCuts({ cuts: timed, drawn }, true)).toEqual([])
  })

  it('marks a changed cut, and its neighbours when the order or count changes', () => {
    const cuts = [cut('a', '왼발'), cut('b', '모음'), cut('c', '오른발'), cut('d', '모음2')]
    const drawn = planKeys(cuts, true)
    expect(planStaleCuts({ cuts: cuts.map((c) => c.cutId === 'b' ? { ...c, poseText: '무릎 접음' } : c), drawn }, true)).toEqual(['b'])
    expect(planStaleCuts({ cuts: cuts.map((c) => c.cutId === 'c' ? { ...c, grounded: false } : c), drawn }, true)).toEqual(['c'])
    // Removing b: a and c now run into each other.
    expect(planStaleCuts({ cuts: [cuts[0], cuts[2], cuts[3]], drawn }, true)).toEqual(['a', 'c'])
    // A loop's last and first cuts are neighbours: turning the loop round changes no link. Without a loop moving d to the
    // front touches d, a and c.
    expect(planStaleCuts({ cuts: [cuts[3], cuts[0], cuts[1], cuts[2]], drawn }, true)).toEqual([])
    const once = planKeys(cuts, false)
    expect(planStaleCuts({ cuts: [cuts[3], cuts[0], cuts[1], cuts[2]], drawn: once }, false)).toEqual(['d', 'a', 'c'])
    // A cut added is waiting to be drawn.
    expect(planStaleCuts({ cuts: [...cuts, cut('e', '서기')], drawn }, true)).toEqual(['a', 'd', 'e'])
  })

  it('makes ids that are not taken', () => {
    let calls = 0
    const random = () => (calls++ < 2 ? 0 : 0.5)
    expect(newPlanCutId(['p000000'], random)).not.toBe('p000000')
  })
})
