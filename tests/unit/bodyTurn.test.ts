import { describe, expect, it } from 'vitest'
import { parseLibraryDoc } from '../../src/core/mannequinLibrary'
import { reverseTurn, turnMismatch, type BodyTurn } from '../../src/shared/bodyTurn'
import { defaultView, type MannequinPose } from '../../src/shared/mannequin'
import { partLowest } from '../../src/shared/mannequinModel'
import { cutPose, previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { motionForBody } from '../../src/shared/bodyMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'

/** Eight cuts of 100ms; `null` is a cut filled in between. */
function motion(axis: 'root.pitch' | 'root.yaw', values: (number | null)[], turn?: BodyTurn): MotionDoc {
  const cuts = values.map((_, i) => ({ id: `c${i + 1}`, label: '', ms: 100 }))
  return { kind: 'motion', name: '돌기', template: 'humanoid', templateVersion: 1, loop: false, travel: 0, hit: null, cuts, ...(turn && { turn }),
    keys: Object.fromEntries(values.flatMap((value, i) => value === null ? [] : [[`c${i + 1}`, { pose: { [axis]: value } as MannequinPose, ease: 'linear' as const }]])) }
}
const filled = (doc: MotionDoc, axis: string) => doc.cuts.map((_, i) => cutPose(doc, i)[axis] ?? 0)
const turning = (values: (number | null)[], turn?: BodyTurn) => filled(motion('root.pitch', values, turn), 'root.pitch')
const spinning = (values: (number | null)[], turn?: BodyTurn) => filled(motion('root.yaw', values, turn), 'root.yaw')

describe('몸 전체가 도는 컷 사이', () => {
  it('180°를 넘어 -180° 쪽으로 이어질 때 되감지 않는다', () => {
    expect(turning([0, 90, null, null, -90, 0], 'forward')).toEqual([0, 90, 150, -150, -90, 0])
    expect(turning([0, 150, null, -150, 0], 'forward')).toEqual([0, 150, 180, -150, 0])
  })
  it('정확히 반 바퀴 사이는 고른 쪽으로 돈다', () => {
    expect(turning([0, null, 180, null, 0], 'forward')).toEqual([0, 90, 180, -90, 0])
    expect(turning([0, null, 180, null, 0], 'back')).toEqual([0, -90, 180, 90, 0])
    expect(spinning([0, null, 180, null, 0], 'right')).toEqual([0, -90, 180, 90, 0])
  })
  it('처음과 끝만 있어도 고른 쪽으로 한 바퀴를 채운다', () => {
    expect(turning([0, null, null, null, 0], 'forward')).toEqual([0, 90, 180, -90, 0])
    expect(spinning([0, null, null, null, 0], 'right')).toEqual([0, -90, -180, 90, 0])
    expect(turning([0, null, 0], 'none')).toEqual([0, 0, 0])
  })
  it('도는 방향이 없는 옛 동작은 전과 같이 채운다', () => {
    expect(spinning([-180, null, 180])).toEqual([-180, 0, 180])
    expect(turning([-90, null, 90])).toEqual([-90, 0, 90])
    expect(turning([-75, null, 60])).toEqual([-75, -7.5, 60])
  })
  it('고른 방향과 자세가 어긋나면 알리고 뒤집으면 맞는다', () => {
    const back = motion('root.pitch', [0, 15, -90, 180, 90, 0, 0, 0], 'forward')
    expect(turnMismatch(back)).toBe('도는 방향은 「앞으로」인데 자세는 뒤로 돕니다')
    const fixed = reverseTurn(back)
    expect(turnMismatch(fixed)).toBeNull()
    expect(filled(fixed, 'root.pitch')).toEqual([0, 15, 90, -180, -90, 0, 0, 0])
    expect(turnMismatch(motion('root.pitch', [0, 20, 0], 'forward'))).toBe('도는 방향은 「앞으로」인데 자세는 돌지 않습니다')
    expect(turnMismatch(motion('root.yaw', [0, 90, 180, -90, 0], 'none'))).toBe('「안 돎」을 골랐는데 자세는 왼쪽으로 돕니다')
    expect(turnMismatch(motion('root.yaw', [0, -90, 180, 90, 0], 'right'))).toBeNull()
    expect(turnMismatch(motion('root.yaw', [0, 90, 180, -90, 0]))).toBeNull()
  })
  it('사이 컷이 있어도 반대로 돈 자세를 한 바퀴 반으로 채우지 않는다', () => {
    const back = motion('root.pitch', [0, 0, 15, null, 180, 90, 0, 0], 'forward')
    expect(turnMismatch(back)).toBe('도는 방향은 「앞으로」인데 자세는 돌지 않습니다')
    expect(turnMismatch(reverseTurn(back))).toBeNull()
    expect(filled(reverseTurn(back), 'root.pitch')).toEqual([0, 0, 15, 97.5, -180, -90, 0, 0])
  })
  it('도는 방향은 파일에 남고, 없는 옛 파일도 그대로 열린다', () => {
    const doc = motion('root.pitch', [0, 180, 0], 'back')
    expect(parseLibraryDoc(JSON.parse(JSON.stringify(doc)), '동작')).toEqual(doc)
    const { turn: _turn, ...old } = doc
    expect(parseLibraryDoc(old, '동작')).toEqual(old)
    expect(() => parseLibraryDoc({ ...doc, turn: 'up' }, '동작')).toThrow('도는 방향')
  })
})

describe('공중에 뜬 컷', () => {
  const fit = previewFit({ template: 'humanoid', templateVersion: 1 }, defaultView('side', 'e'))
  const flip = motion('root.pitch', [0, 90, null, -90, 0], 'forward')
  for (const id of ['c2', 'c4']) flip.keys[id].pose['root.y'] = 0.4
  flip.cuts[1].air = flip.cuts[2].air = flip.cuts[3].air = true
  const lowest = (body: typeof fit, doc: MotionDoc) => projectMotion(body, doc).map(({ model }) => Math.min(...model.parts.map(({ id }) => partLowest(model, id)!)))

  it('디딤 보정이 바닥으로 끌어내리지 않고, 거꾸로 선 컷도 몸의 가장 낮은 점이 그 높이다', () => {
    expect(lowest(fit, flip).map((y) => Math.round(y * 1000) / 1000)).toEqual([0, 0.4, 0.4, 0.4, 0])
    expect(projectMotion(fit, flip).map(({ support }) => support.length > 0)).toEqual([true, false, false, false, true])
  })
  it('팔다리 길이가 다른 몸에 복사해도 도는 방향과 뜬 높이가 남는다', () => {
    const short = { ...fit, body: { ...fit.body, leg: 0.3, arm: 0.28, head: 0.3 } }
    const copied = motionForBody(flip, short)
    expect(copied.turn).toBe('forward')
    expect(filled(copied, 'root.pitch')).toEqual([0, 90, 180, -90, 0])
    // The soles are set on the floor on this body too, to within its foot shape.
    const heights = lowest(short, copied)
    for (const [i, height] of [0, 0.4, 0.4, 0.4, 0].entries()) expect(heights[i]).toBeCloseTo(height, 2)
  })
})
