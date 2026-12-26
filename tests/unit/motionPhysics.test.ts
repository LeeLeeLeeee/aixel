import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { basicMotions } from '../../src/shared/basicMotions'
import { bodyPoints, massOf, spreadAbout, turnedAbout } from '../../src/shared/bodyMass'
import { BODY_EXAMPLES, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import type { MannequinFit, MannequinPose } from '../../src/shared/mannequin'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import type { PoseSize } from '../../src/shared/motionPlan'
import { fixPhysics, groundBody } from '../../src/shared/physicsFix'
import { checkPhysics, metersPerUnit, type PhysicsCheck } from '../../src/shared/motionPhysics'

const size: PoseSize = { body: 1.755, arm: 0.714, leg: 0.714, shoulder: 1.458, hip: 15.4, head: { width: 16, height: 11, x: 0.58, bottom: 5.067 } }
const side = { azimuth: 270, elevation: 0 }
const human = previewFit({ template: 'humanoid', templateVersion: 2 }, side)
const beast = previewFit({ template: 'quadruped', templateVersion: 1 }, side)
const make = (fit: MannequinFit, cuts: [number, MannequinPose, boolean?][], more: Partial<MotionDoc> = {}): MotionDoc => ({
  kind: 'motion', name: 'x', template: fit.template, templateVersion: fit.templateVersion, loop: false, travel: 0, hit: null,
  cuts: cuts.map(([ms, , air], i) => ({ id: `c${i + 1}`, label: '', ms, ...(air && { air: true as const }) })),
  keys: Object.fromEntries(cuts.map(([, pose], i) => [`c${i + 1}`, { pose, ease: 'linear' as const }])), ...more })
/** Puts the air cuts on one throw of `k` × real gravity lasting `air` s, times shared by the turn left and the spread. */
const thrown = (fit: MannequinFit, doc: MotionDoc, s: PoseSize | undefined, k: number, air: number, turning: boolean): MotionDoc => {
  const g = k * 9.81 / metersPerUnit(fit)
  const first = doc.cuts.findIndex((c) => c.air), after = doc.cuts.findLastIndex((c) => c.air) + 1
  const bodies = () => projectMotion(fit, doc, 0).map((f) => massOf(bodyPoints(fit, f.model, s).weights))
  let b = bodies()
  const steps = Array.from({ length: after - first }, (_, j) => {
    const turn = turnedAbout(b[first + j], b[first + j + 1], 'x')
    return turning ? (turn < -90 ? turn + 360 : turn) * (spreadAbout(b[first + j], 'x') + spreadAbout(b[first + j + 1], 'x')) : doc.cuts[first + j].ms
  })
  const all = steps.reduce((x, y) => x + y, 0)
  const next = structuredClone(doc)
  steps.forEach((w, j) => { next.cuts[first + j].ms = Math.round(air * 1000 * w / all) })
  const leg = s?.leg ?? 1
  const [h0, h1] = [b[first].middle.y, b[after].middle.y]
  const T = steps.reduce((sum, _, j) => sum + next.cuts[first + j].ms, 0) / 1000
  const [z0, z1] = [b[first].middle.z, b[after].middle.z]
  const v = (h1 - h0 + g * T * T / 2) / T
  let t = 0
  for (let j = 0; j < after - first; j++) {
    const pose = next.keys[`c${first + j + 1}`].pose
    pose['root.y'] = Math.round(((pose['root.y'] ?? 0) + (h0 + v * t - g * t * t / 2 - b[first + j].middle.y) / leg) * 1000) / 1000
    pose['root.z'] = Math.round(((pose['root.z'] ?? 0) + (z0 + (z1 - z0) * t / T - b[first + j].middle.z) / leg) * 1000) / 1000
    t += next.cuts[first + j].ms / 1000
  }
  return next
}
const edit = (doc: MotionDoc, by: (doc: MotionDoc) => void): MotionDoc => { const d = structuredClone(doc); by(d); return d }


const flip: MotionDoc = JSON.parse(readFileSync('tests/fixtures/real-front-flip.json', 'utf8'))
const spider = JSON.parse(readFileSync('tests/fixtures/sketch-spider-walk.json', 'utf8')).body
const examples = BODY_EXAMPLES.filter(({ id }) => id !== 'fish' && id !== 'car').map(({ id, plan }) => readBodyPlan({ ...plan, id: `t-${id}`, version: 1 }, id))
registerBodyPlans([...examples, readBodyPlan({ ...spider, id: 't-six', version: 1 }, 'six')])
const legs = (raise: number, bend: number, foot = 0): MannequinPose => ({ 'fl_l_up.raise': raise, 'fl_r_up.raise': raise, 'fl_l_lo.bend': bend, 'fl_r_lo.bend': bend, 'fl_l_foot.bend': foot, 'fl_r_foot.bend': foot })
const hind = (raise: number, bend: number, foot = 0): MannequinPose => ({ 'hl_l_thigh.raise': raise, 'hl_r_thigh.raise': raise, 'hl_l_shin.bend': bend, 'hl_r_shin.bend': bend, 'hl_l_foot.bend': foot, 'hl_r_foot.bend': foot })
const crouch: MannequinPose = { ...legs(-50, 110, 60), ...hind(60, 120, 60) }
const tuck: MannequinPose = { ...legs(-40, 120), ...hind(70, 120), 'root.y': 0.5 }
const leap = thrown(beast, make(beast, [[150, crouch], [90, { ...legs(40, 60), ...hind(-30, 10), 'root.y': 0.1 }, true], [100, { ...legs(50, 60), ...hind(-40, 40), 'root.y': 0.2 }, true], [90, { ...legs(30, 10), ...hind(20, 60), 'root.y': 0.1 }, true], [140, crouch], [150, {}]]), undefined, 2, 0.4, false)
const beastFlip = thrown(beast, make(beast, [[150, crouch], [80, { ...legs(20, 20), ...hind(-20, 20), 'root.y': 0.3 }, true], [80, { ...tuck, 'root.pitch': 90 }, true], [80, { ...tuck, 'root.pitch': 180 }, true], [80, { ...tuck, 'root.pitch': -50 }, true], [140, crouch], [150, {}]], { turn: 'forward' }), undefined, 2, 0.7, true)
const personFlip = thrown(human, flip, undefined, 1.7, 0.6, true)
const motion = (fit: MannequinFit, name: string): MotionDoc => basicMotions(fit).find((item) => item.name === name)!.doc
const wrong = (fit: MannequinFit, doc: MotionDoc, s?: PoseSize): PhysicsCheck[] =>
  Object.entries(checkPhysics(fit, doc, { size: s }).checks).flatMap(([check, found]) => found?.length ? [check as PhysicsCheck] : [])
const flying = (doc: MotionDoc): number[] => doc.cuts.flatMap(({ id }, i) => (doc.keys[id].pose['root.y'] ?? 0) > 0 ? [i] : [])

describe('자세와 간격에 대한 제안', () => {
  it('거의 같은 컷 시간은 제안만 하고 기계와 물결은 제외한다', () => {
    const doc = motion(human, '대기')
    const even = { ...doc, cuts: doc.cuts.map((c, i) => ({ ...c, ms: i ? 100 : 110 })) }
    const result = checkPhysics(human, even)
    expect(result.advice.map(a => a.kind)).toEqual(['timing'])
    expect(wrong(human, even)).toEqual([])
    for (const name of ['기계 회전', '물결']) expect(checkPhysics(human, { ...even, name }).advice).toEqual([])
    const varied = { ...even, cuts: even.cuts.map((c, i) => i ? c : { ...c, ms: 111 }) }
    expect(checkPhysics(human, varied).advice).toEqual([])
  })

  it('공중제비의 몸 중심을 고친 뒤에도 착지 직전 발이 떨어지는 간격을 짚는다', () => {
    for (const doc of [flip, fixPhysics(human, flip, { size })]) {
      expect(checkPhysics(human, doc, { size }).advice).toContainEqual(expect.objectContaining({ kind: 'gap', cut: 5, to: 6 }))
    }
  })

  it.each(['humanoid-walk', 'humanoid-run'])('%s의 예전 디딤 뒤에 눌림이 없다', (id) => {
    const t = templateById(id, 2)!
    const doc = templateMotion(t, defaultValues(t), { leg: 0.48, scale: 48 })
    expect(checkPhysics(human, doc).advice.filter(a => a.kind === 'weight').map(a => a.cut)).toEqual([1, 4])
  })

  it('타격으로 시작해 같은 자세로 끝나면 준비와 여운을 둘 다 제안한다', () => {
    const doc = make(human, [[100, {}], [100, {}]], { hit: { cutId: 'c1', chain: 'arm_r' } })
    expect(checkPhysics(human, doc).advice.map(a => a.kind)).toEqual(['prepare', 'recover'])
  })

  it('몸통이 긴 캐릭터도 바닥에 맞추면 기본 동작에 추가 제안이 없다', () => {
    const fit = { ...human, templateVersion: 1, scale: 47.448 }
    for (const { name, doc } of basicMotions(fit)) {
      const ground = name === '구르기' || name === '쓰러지기'
      if (ground) expect(checkPhysics(fit, doc, { size }).checks.sink?.length).toBeGreaterThan(0)
      const result = checkPhysics(fit, ground ? groundBody(fit, doc, { size }) : doc, { size })
      expect(result.checks.sink, name).toEqual([])
      expect(result.advice, name).toEqual([])
    }
  })
})

describe('W233 맞는 동작은 걸리지 않는다', () => {
  const refs = [['humanoid', 2], ['quadruped', 1], ['fish', 1], ['vehicle', 1], ['t-six', 1], ...examples.map(({ id }) => [id, 1])] as [string, number][]
  it.each(refs)('%s의 기본 동작', (template, templateVersion) => {
    const fit = previewFit({ template, templateVersion }, side)
    for (const { name, doc } of basicMotions(fit)) {
      expect(wrong(fit, doc), name).toEqual([])
      expect(checkPhysics(fit, doc).advice, name).toEqual([])
    }
  })

  it.each([0, 0.06, 0.15, 0.3])('네발 뛰기는 튀는 높이 %s에서도 바닥을 파고들지 않는다', (bounce) => {
    const run = templateById('quadruped-run')!
    const doc = templateMotion(run, { ...defaultValues(run), bounce }, { leg: 0.55, scale: 48 })
    expect(checkPhysics(beast, doc).checks.sink).toEqual([])
  })

  it('중력과 도는 빠르기에 맞춘 뛰기와 공중제비', () => {
    expect(wrong(beast, leap)).toEqual([])
    expect(wrong(beast, beastFlip)).toEqual([])
    // The feet of the read poses slide while it crouches, and throwing the body right does not change that.
    expect(wrong(human, personFlip)).toEqual(['slip'])
    expect(wrong(human, thrown(human, flip, size, 1.7, 0.55, true), size)).toEqual(['slip'])
  })

  it('바닥이 없는 몸은 해당 없음이라고 한다', () => {
    const { checks, notes } = checkPhysics(previewFit({ template: 'fish', templateVersion: 1 }, side), motion(previewFit({ template: 'fish', templateVersion: 1 }, side), '헤엄'))
    expect([checks.arc, checks.balance, checks.slip]).toEqual([null, null, null])
    expect(notes.arc).toBe('바닥을 쓰지 않는 동작')
    expect(checks.seam).toEqual([])
  })
})

describe('W233 망친 동작은 걸린다', () => {
  it('진짜 AI가 읽은 공중제비', () => {
    expect(wrong(human, flip)).toEqual(expect.arrayContaining(['drift', 'spin', 'slip', 'jerk']))
    expect(wrong(human, flip, size)).toEqual(expect.arrayContaining(['arc', 'drift', 'spin', 'slip', 'jerk']))
  })

  it.each([['사람', human, motion(human, '점프'), personFlip], ['네발', beast, leap, beastFlip]] as const)('%s', (_, fit, jump, over) => {
    const air = flying(jump)
    const walk = motion(fit, '걷기')
    expect(wrong(fit, edit(jump, (d) => air.forEach((i) => { d.cuts[i].ms = 200; d.keys[d.cuts[i].id].pose['root.y'] = 0.3 }))), '떠서 멈춤').toContain('arc')
    const turning = over.cuts.flatMap(({ air: up }, i) => up ? [i] : [])
    expect(wrong(fit, edit(over, (d) => { const ms = turning.reduce((sum, i) => sum + d.cuts[i].ms, 0); turning.forEach((i) => { d.cuts[i].ms = Math.round(ms / turning.length) }) })), '등속 회전').toContain('spin')
    expect(wrong(fit, edit(jump, (d) => { d.keys[d.cuts[air[1]].id].pose['root.z'] = 0.6 })), '공중 순간 이동').toContain('drift')
    expect(wrong(fit, edit(jump, (d) => { for (const i of [air[0] - 1, air.at(-1)! + 1]) d.keys[d.cuts[i].id].pose = {} })), '서서 곧게 뜀').toEqual(['crouch', 'landing'])
    expect(wrong(fit, edit(walk, (d) => { d.travel *= 0.4 })), '발 미끄러짐').toEqual(['slip'])
    expect(wrong(fit, edit(walk, (d) => { d.keys.c3.pose['root.z'] = 0.8 })), '걷다가 순간 이동').toContain('slip')
    expect(wrong(fit, edit(walk, (d) => { for (const { pose } of Object.values(d.keys)) pose['root.y'] = 0.1 })), '내내 떠 있음').toContain('arc')
    expect(wrong(fit, edit(walk, (d) => { d.keys[d.cuts.at(-1)!.id].pose['root.z'] = 0.35 })), '반복 끝이 끊김').toContain('seam')
    const lean: MannequinPose = fit === human ? { 'root.pitch': 25 } : { 'fl_l_up.raise': 90, 'fl_r_up.raise': 90, 'hl_l_thigh.raise': -40, 'hl_r_thigh.raise': -40 }
    expect(wrong(fit, make(fit, [[200, {}], [500, lean], [200, {}]])), '중심이 발 밖').toContain('balance')
  })
})

it('W233 달려와 뛰는 몸은 딛는 동안 내려갔다 올라오는지만 본다', () => {
  const run = templateById('quadruped-run')!
  const gallop = (bounce: number): MotionDoc => templateMotion(run, { ...defaultValues(run), bounce }, { leg: 0.55, scale: 48 })
  const high = gallop(0.3)
  expect([checkPhysics(beast, high).checks.crouch, checkPhysics(beast, high).checks.landing]).toEqual([[], []])
  const stiff = edit(high, (d) => {
    d.keys[d.cuts[1].id] = motion(beast, '뛰기').keys[d.cuts[1].id]
    d.keys[d.cuts[2].id].pose['root.y'] = (d.keys[d.cuts[2].id].pose['root.y'] ?? 0) + 0.025
  })
  expect(checkPhysics(beast, stiff).checks.crouch).toMatchObject([{ cut: 2, text: '딛는 동안 몸이 내려갔다 올라오지 않음' }])
  // Hopping on the spot over and over is still leaping from a stand.
  const jump = motion(human, '점프')
  const hop = edit(jump, (d) => { d.loop = true; for (const i of [0, d.cuts.length - 1]) d.keys[d.cuts[i].id].pose = {} })
  expect(checkPhysics(human, hop).checks.crouch).toMatchObject([{ text: '웅크리지 않고 뜀' }])
})

it('W233 같은 동작도 큰 몸이면 더 센 중력이 든다', () => {
  const strength = (times: number): number => checkPhysics(human, motion(human, '점프'), { gameSize: { measure: 'height', times } }).gravity!.best
  expect(strength(0.5)).toBeLessThan(strength(1))
  expect(strength(3) / strength(1)).toBeCloseTo(3, 0)
})

it('checks both displayed leg segments even in an airborne cut and at another angle', () => {
  const fit = { ...human, view: { azimuth: 45, elevation: 50 } }
  const doc = make(fit, [[100, { 'root.y': 0.4 }, true]])
  const shown = projectMotion(fit, doc)
  expect(checkPhysics(fit, doc, {}, shown).checks.stretch).toEqual([])
  for (const id of ['leg_l_lo', 'foot_l', 'foot_r']) {
    shown[0].model.world.get(id)!.elements[13] -= 0.01
  }
  expect(checkPhysics(fit, doc, {}, shown).checks.stretch).toMatchObject([{ cut: 0, text: '다리가 늘어남' }])
})

it.each([0.32, 0.45, 0.58])('keeps the loaded foot in place at leg proportion %s', leg => {
  const fit = previewFit({ template: 'humanoid', templateVersion: 2 }, side, { leg })
  const walk = motion(fit, '걷기')
  const frames = projectMotion(fit, walk)
  expect(checkPhysics(fit, walk, {}, frames).checks.stretch).toEqual([])
  for (const [start, id] of [[0, 'foot_l'], [3, 'foot_r']] as const) {
    for (let i = start + 1; i < start + 3; i++) {
      expect(frames[i].support).toContain(id)
      expect(frames[i].feet[id].world.y).toBeCloseTo(0, 6)
      expect(frames[i].feet[id].slip).toBeCloseTo(0, 6)
    }
  }
})
