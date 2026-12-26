import { describe, expect, it } from 'vitest'
import { finishedPose, stagePose, type PoseRun } from '../../src/core/ai/motionPoseRun'
import { hashJson } from '../../src/core/hash'
import { poseMiddles, posePlacer, sheetMiddles } from '../../src/core/stages/poseSheet'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import type { PlanPose } from '../../src/shared/motionPlan'
import { bodyMiddles, smoothFlip } from '../../src/shared/flipPath'
import type { BodyTurn } from '../../src/shared/bodyTurn'
import type { MannequinFit, MannequinPose } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'

const fit: MannequinFit = { template: 'humanoid', templateVersion: 2, body: {}, joints: {}, extras: [], rest: {}, view: { azimuth: 270, elevation: 0 }, scale: 60, ground: { x: 48, y: 84 } }
const TUCK: MannequinPose = { 'torso.curl': 110, 'leg_l_up.raise': 110, 'leg_r_up.raise': 110, 'leg_l_lo.bend': 120, 'leg_r_lo.bend': 120 }
/** Stand, crouch, leave the floor, about 90°, 180° and 270° over, land, stand. The curl itself takes the head about 60° forward. */
const flip = (turn: BodyTurn = 'forward'): MotionDoc => {
  const over = turn === 'back' ? [-150, 120, 30] : [30, 120, -150]
  const poses: MannequinPose[] = [{}, { 'torso.bend': 20 }, { 'root.y': 0.2 }, { ...TUCK, 'root.pitch': over[0], 'root.y': 0.45 },
    { ...TUCK, 'root.pitch': over[1], 'root.y': 0.45 }, { ...TUCK, 'root.pitch': over[2], 'root.y': 0.45 }, { 'torso.bend': 25 }, {}]
  return { kind: 'motion', name: '돌기', template: 'humanoid', templateVersion: 2, loop: false, travel: 0, hit: null, turn,
    cuts: poses.map((pose, i) => ({ id: `c${i + 1}`, label: '', ms: i % 2 ? 80 : 120, ...(pose['root.y'] && { air: true as const }) })),
    keys: Object.fromEntries(poses.map((pose, i) => [`c${i + 1}`, { pose, ease: 'linear' as const }])) }
}
const moved = (a: MotionDoc, b: MotionDoc): string[] => Object.keys(a.keys).filter((id) => hashJson(a.keys[id]) !== hashJson(b.keys[id]))
const jump = (doc: MotionDoc): number => {
  const middles = bodyMiddles(fit, doc)
  return Math.max(...middles.slice(3, 7).map((at, i) => Math.abs(at - middles[i + 2])))
}

describe('W232 도는 컷의 몸 위치', () => {
  it.each<BodyTurn>(['forward', 'back'])('%s 돌기에서 떠서 크게 돈 컷의 한가운데가 앞뒤 컷을 잇는다', (turn) => {
    const doc = flip(turn)
    const smooth = smoothFlip(fit, doc)
    expect(jump(doc)).toBeGreaterThan(0.4)
    expect(jump(smooth)).toBeLessThan(0.1)
    expect(moved(doc, smooth)).toEqual(['c4', 'c5', 'c6'])
    for (const id of moved(doc, smooth)) {
      const { 'root.z': _z, ...pose } = smooth.keys[id].pose
      expect(pose).toEqual(doc.keys[id].pose)
    }
    // Done once is done: nothing drifts when the poses are read again.
    expect(moved(smooth, smoothFlip(fit, smooth))).toEqual([])
  })

  it('그림에서 잰 비율로 보내는 캐릭터는 보내는 그림에서 이어진다', () => {
    // A big head and trunk on short legs, as measured from a 64-cell character.
    const pose: PlanPose = { motionId: 'motion-pose-1', version: 0, fit, amount: 0, floor: 83, support: {},
      size: { body: 1.755, arm: 0.714, leg: 0.714, shoulder: 1.458, hip: 15.4, head: { width: 16, height: 8.058, x: 0.58, bottom: 1.557 } } }
    const sent = (doc: MotionDoc): number[] => poseMiddles(pose, projectMotion(fit, doc, 0))
    const step = (doc: MotionDoc): number => { const at = sent(doc); return Math.max(...[3, 4, 5, 6].map((i) => Math.abs(at[i] - at[i - 1]))) }
    const doc = flip()
    expect(step(doc)).toBeGreaterThan(20)
    expect(step(smoothFlip(fit, doc))).toBeGreaterThan(5)
    const smooth = smoothFlip(fit, doc, sent)
    expect(step(smooth)).toBeLessThan(4)
    expect(moved(smooth, smoothFlip(fit, smooth, sent))).toEqual([])
  })

  it('W233 몸 중심의 자리는 시트가 컷을 안으로 민 만큼 함께 옮겨진다', () => {
    const doc = flip()
    const frames = projectMotion(fit, doc, 0)
    const size = { body: 1.755, arm: 0.714, leg: 0.714, shoulder: 1.458, hip: 15.4, head: { width: 16, height: 8.058, x: 0.58, bottom: 1.557 } }
    for (const pose of [{ size }, {}].map((more): PlanPose => ({ motionId: 'motion-pose-1', version: 0, fit, amount: 0, floor: 83, support: {}, ...more }))) {
      const [tight, wide] = [{ width: 72, height: 88 }, { width: 960, height: 88 }].map((canvas) => ({ ...sheetMiddles(pose, frames, canvas), place: posePlacer(pose, frames, canvas) }))
      const pushed = frames.map((_, i) => tight.place(i, 'torso').ground.x - wide.place(i, 'torso').ground.x)
      expect(pushed.some((by) => Math.abs(by) > 1)).toBe(true)
      tight.middles.forEach(({ x }, i) => expect(x - wide.middles[i].x).toBeCloseTo(pushed[i], 3))
      // And it is on the drawn body: its weight is a little off the middle of its area.
      if (pose.size) poseMiddles(pose, frames).forEach((x, i) => expect(Math.abs(wide.middles[i].x - fit.ground.x - x)).toBeLessThan(6))
    }
  })

  it('사람이 고친 컷은 그대로 두고, 나머지가 그 자리로 이어진다', () => {
    const doc = flip()
    doc.keys.c5 = { ...doc.keys.c5, pose: { ...doc.keys.c5.pose, 'root.z': 0.6 } }
    doc.cuts[4].held = 'person'
    const smooth = smoothFlip(fit, doc)
    expect(smooth.keys.c5).toEqual(doc.keys.c5)
    const [, , c3, c4, c5] = bodyMiddles(fit, smooth)
    expect(c4).toBeGreaterThan(c3)
    expect(c4).toBeLessThan(c5)
  })

  it('돌지 않거나 선 채로 돌거나 바닥에 닿은 컷은 옮기지 않는다', () => {
    for (const turn of ['none', 'left', 'right'] as const) {
      const doc = flip(turn)
      expect(smoothFlip(fit, doc)).toBe(doc)
    }
    const { turn: _turn, ...old } = flip()
    expect(smoothFlip(fit, old)).toBe(old)
    const roll = flip()
    const floor: MotionDoc = { ...roll, cuts: roll.cuts.map(({ air: _air, ...cut }) => cut), keys: Object.fromEntries(Object.entries(roll.keys).map(([id, key]) => [id, { ...key, pose: { ...key.pose, 'root.y': 0 } }])) }
    expect(smoothFlip(fit, floor)).toBe(floor)
  })

  it('시안에서 자세를 읽은 실행만 맞추고, 잠긴 사이 컷이 바뀌게 되면 두지 않는다', () => {
    const run = (document: MotionDoc, sketch?: string): PoseRun => ({ assetId: 'a', resourceRoot: '', edits: [], body: fit, ...(sketch && { sketch }),
      base: { kind: 'motion', id: 'motion-pose-1', document, hash: hashJson(document), version: null, undoReason: null, redoReason: null, confirmWhy: null } })
    const read = (doc: MotionDoc, sketch?: string): MotionDoc => {
      const made = run({ ...doc, keys: { ...doc.keys, c2: { pose: {}, ease: 'linear' } } }, sketch)
      stagePose(made, made.base.hash, doc, '시험')
      return finishedPose(made)!.document
    }
    const doc = flip()
    expect(moved(doc, read(doc, '20261226101010-0123abcd'))).toEqual(moved(doc, smoothFlip(fit, doc)))
    expect(read(doc)).toEqual(doc)
    const between = flip()
    delete between.keys.c5
    between.cuts[4].held = 'person'
    expect(read(between, '20261226101010-0123abcd')).toEqual(between)
  })
})
