import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { movementNotes, movingRight, stagePose, type PoseRun } from '../../src/core/ai/motionPoseRun'
import { hashJson } from '../../src/core/hash'
import { blankImage, setPixel, type Rgba } from '../../src/core/png'
import { drawnPlaceNotes } from '../../src/core/stages/plannedMotion'
import { basicMotions } from '../../src/shared/basicMotions'
import { BODY_EXAMPLES, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import type { MannequinFit, MannequinPose } from '../../src/shared/mannequin'
import { cutPose, motionLength, previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import type { PoseSize } from '../../src/shared/motionPlan'
import { checkPhysics, type PhysicsOptions } from '../../src/shared/motionPhysics'
import { cutBetween, fixPhysics, fixWords, issueWords, liftLeap, physicsIssues } from '../../src/shared/physicsFix'

const side = { azimuth: 270, elevation: 0 }
/** 톨's own scale and lengths. */
const tall: PoseSize = { body: 1.755, arm: 0.714, leg: 0.714, shoulder: 1.458, hip: 15.4, head: { width: 16, height: 11, x: 0.58, bottom: 5.067 } }
const human: MannequinFit = { ...previewFit({ template: 'humanoid', templateVersion: 2 }, side), scale: 47.448 }
const beast = previewFit({ template: 'quadruped', templateVersion: 1 }, side)
const real = (): MotionDoc => JSON.parse(readFileSync('tests/fixtures/real-front-flip.json', 'utf8'))
const checks = (fit: MannequinFit, doc: MotionDoc, options: PhysicsOptions = {}): string[] => [...new Set(physicsIssues(checkPhysics(fit, doc, options)).map(({ check }) => check))]
const joints = (doc: MotionDoc): MannequinPose[] => doc.cuts.map((_, i) => Object.fromEntries(Object.entries(cutPose(doc, i)).filter(([key]) => !/^root\.[xyz]$/.test(key))))
const make = (fit: MannequinFit, cuts: [number, MannequinPose, boolean?][], more: Partial<MotionDoc> = {}): MotionDoc => ({
  kind: 'motion', name: 'x', template: fit.template, templateVersion: fit.templateVersion, loop: false, travel: 0, hit: null,
  cuts: cuts.map(([ms, , air], i) => ({ id: `c${i + 1}`, label: '', ms, ...(air && { air: true as const }) })),
  keys: Object.fromEntries(cuts.map(([, pose], i) => [`c${i + 1}`, { pose, ease: 'linear' as const }])), ...more })
const legs = (raise: number, bend: number, foot = 0): MannequinPose => ({ 'fl_l_up.raise': raise, 'fl_r_up.raise': raise, 'fl_l_lo.bend': bend, 'fl_r_lo.bend': bend, 'fl_l_foot.bend': foot, 'fl_r_foot.bend': foot })
const hind = (raise: number, bend: number, foot = 0): MannequinPose => ({ 'hl_l_thigh.raise': raise, 'hl_r_thigh.raise': raise, 'hl_l_shin.bend': bend, 'hl_r_shin.bend': bend, 'hl_l_foot.bend': foot, 'hl_r_foot.bend': foot })
const crouch: MannequinPose = { ...legs(-50, 110, 60), ...hind(60, 120, 60) }
/** Leaps over something: held level in the air for far longer than so low a leap takes. */
const over = (): MotionDoc => make(beast, [[150, crouch], [200, { ...legs(40, 60), ...hind(-30, 10), 'root.y': 0.15 }, true], [250, { ...legs(50, 60), ...hind(-40, 40), 'root.y': 0.15 }, true], [200, { ...legs(30, 10), ...hind(20, 60), 'root.y': 0.15 }, true], [140, crouch], [150, {}]])

beforeAll(() => registerBodyPlans(BODY_EXAMPLES.filter(({ id }) => id === 'gorilla').map(({ id, plan }) => readBodyPlan({ ...plan, id: `t-${id}`, version: 1 }, id))))

describe('W233 고치기', () => {
  it.each([['톨 비율', tall], ['모형 비율', undefined]] as const)('진짜 AI의 공중제비를 %s로 고치면 모두 맞고 관절 각도는 유지된다', (_, size) => {
    const options = { size, betweens: true }
    const before = real()
    expect(checks(human, before, options)).toEqual(expect.arrayContaining(['drift', 'spin', 'slip', 'jerk']))
    const fixed = fixPhysics(human, before, options)
    expect(checks(human, fixed, options)).toEqual([])
    expect(joints(fixed)).toEqual(joints(before))
    expect(Math.min(...fixed.cuts.map(({ ms }) => ms))).toBeGreaterThanOrEqual(50)
    expect(fixPhysics(human, fixed, options)).toBe(fixed)
    expect(fixWords(before, fixed).join(' ')).toContain('높이')
  })

  it('짧은 컷을 50ms로 늘리면 떠 있는 시간도 늘려 도는 빠르기를 맞춘다', () => {
    const before = real()
    before.cuts = before.cuts.map((cut) => cut.air ? { ...cut, ms: 35 } : cut)
    const fixed = fixPhysics(human, before, { size: tall, betweens: true })
    expect(checks(human, fixed, { size: tall })).toEqual([])
    expect(Math.min(...fixed.cuts.map(({ ms }) => ms))).toBeGreaterThanOrEqual(50)
    expect(motionLength(fixed.cuts)).toBeGreaterThan(motionLength(before.cuts))
  })

  it('네발의 발 하나만 밀려도 그 다리만 돌려 붙이고, 잠근 컷은 두고, 두 번째는 그대로다', () => {
    const slid = make(beast, [[200, {}], [200, { 'fl_l_up.raise': 14 }]])
    slid.cuts = slid.cuts.map((cut) => ({ ...cut, support: ['fl_l_foot', 'fl_r_foot', 'hl_l_foot', 'hl_r_foot'] }))
    expect(checks(beast, slid)).toContain('slip')
    const fixed = fixPhysics(beast, slid)
    expect(checks(beast, fixed)).toEqual([])
    expect(fixPhysics(beast, fixed)).toBe(fixed)
    slid.cuts[1].held = 'person'
    expect(fixPhysics(beast, slid)).toBe(slid)
  })

  it('네발의 오래 떠 있는 뛰어넘기는 떠 있는 시간을 맞추고 바뀐 시간을 말한다', () => {
    const before = over()
    const [issue] = physicsIssues(checkPhysics(beast, before))
    expect(issueWords(issue, 48)).toMatch(/^공중에 멈춤 · 0\.\d\d초$/)
    const fixed = fixPhysics(beast, before)
    expect(checks(beast, fixed)).not.toContain('arc')
    expect(motionLength(fixed.cuts)).toBeLessThan(motionLength(before.cuts))
    expect(fixWords(before, fixed).join(' ')).toContain('전체 1.09초 →')
    expect(fixPhysics(beast, fixed)).toBe(fixed)
  })

  it.each([['사람', { template: 'humanoid', templateVersion: 2 }], ['고릴라', { template: 't-gorilla', templateVersion: 1 }]] as const)('%s이 구르다 뒤로 튀거나 바닥에 파고들면 풀린다', (_, ref) => {
    const fit = previewFit(ref, side)
    // Turned about its hips on the spot, as the 구르기 of the first half of W233 was.
    const { doc } = basicMotions(fit).find(({ name }) => name === '구르기')!
    const thrown: MotionDoc = { ...doc, keys: { ...doc.keys, [doc.cuts[3].id]: { ...doc.keys[doc.cuts[3].id], pose: { ...cutPose(doc, 3), 'root.z': -0.9 } } } }
    expect(checks(fit, thrown)).toContain('jerk')
    const fixed = fixPhysics(fit, thrown, { betweens: true })
    expect(checks(fit, fixed)).toEqual([])
    expect(fixPhysics(fit, fixed, { betweens: true })).toBe(fixed)
  })

  it('사람이 고친 컷과 맞는 동작은 바꾸지 않는다', () => {
    const doc = real()
    doc.cuts[4].held = 'person'
    const fixed = fixPhysics(human, doc, { size: tall, betweens: true })
    expect(fixed).not.toBe(doc)
    expect([fixed.cuts[4], fixed.keys.c5]).toEqual([doc.cuts[4], doc.keys.c5])
    for (const name of ['점프', '뛰기', '걷기']) {
      const { doc: right } = basicMotions(human).find((item) => item.name === name)!
      expect(fixPhysics(human, right), name).toBe(right)
    }
  })

  it('사이 컷은 「고치기」를 누를 때만 키가 된다', () => {
    const doc = real()
    delete doc.keys.c5
    expect(Object.keys(fixPhysics(human, doc, { size: tall }).keys)).not.toContain('c5')
    const pressed = fixPhysics(human, doc, { size: tall, betweens: true })
    expect(Object.keys(pressed.keys)).toContain('c5')
    expect(checks(human, pressed, { size: tall })).not.toContain('arc')
  })

  it('꼭대기를 올리면 높이와 떠 있는 시간이 함께 는다', () => {
    const doc = fixPhysics(human, real(), { size: tall, betweens: true })
    const { throws } = checkPhysics(human, doc, { size: tall })
    const top = Math.max(...throws[0].points.map(({ y }) => y))
    const higher = liftLeap(human, doc, { size: tall }, throws[0].cuts, top + 0.2)
    const after = checkPhysics(human, higher, { size: tall })
    expect(Math.max(...after.throws[0].points.map(({ y }) => y))).toBeCloseTo(top + 0.2, 1)
    expect(motionLength(higher.cuts)).toBeGreaterThan(motionLength(doc.cuts))
    expect(checks(human, higher, { size: tall })).not.toContain('arc')
  })

  it('벌어진 두 컷 사이에 가운데 자세로 컷을 더한다', () => {
    const doc = make(human, [[100, {}], [200, { 'arm_l_up.raise': 120 }]])
    const added = cutBetween(doc, 0)!
    expect(added.cuts.map(({ id, ms }) => [id, ms])).toEqual([['c1', 50], ['c3', 50], ['c2', 200]])
    expect(cutBetween(make(human, [[60, {}], [200, {}]]), 0)!.cuts.map(({ ms }) => ms)).toEqual([50, 50, 200])
    expect(added.keys.c3.pose).toEqual({ 'arm_l_up.raise': 60 })
    expect(cutBetween(doc, 1)).toBeNull()
  })
})

describe('W233 자세를 받은 뒤', () => {
  const run = (document: MotionDoc): PoseRun => ({ assetId: 'a', resourceRoot: '', edits: [], body: human, size: tall,
    base: { kind: 'motion', id: 'motion-pose-1', document, hash: hashJson(document), version: null, undoReason: null, redoReason: null, confirmWhy: null } })

  it('앱이 풀 것은 풀고 말하며, 자세를 바꿀 컷만 AI에게 한 번 알린다', () => {
    const tips = real()
    tips.cuts[0].ms = 800
    tips.keys = { ...tips.keys, c1: { pose: { 'root.pitch': 35 }, ease: 'linear' } }
    const made = run(tips)
    const first = movementNotes(made)
    expect(first).toContain('c1 중심이 발 밖')
    expect(first).not.toMatch(/튐|빨리 돎|몸이 너무/)
    expect(movementNotes(made)).toContain('이미 한 번')
    const { document, notices } = movingRight(made, real())
    expect(document).toEqual(fixPhysics(human, real(), { size: tall }))
    expect(notices[0]).toMatch(/^움직임에 맞춰 앱이 고침 · 4, 5, 6번 높이/)
  })

  it('검사를 부르는 것은 자세를 바꾸지 않는다', () => {
    const made = run(real())
    movementNotes(made)
    expect(made.edits).toEqual([])
    stagePose(made, made.base.hash, { ...real(), keys: { ...real().keys, c2: { pose: {}, ease: 'linear' } } }, '시험')
    expect(made.edits).toHaveLength(1)
  })
})

describe('W233 그린 뒤', () => {
  const block = (x: number, y: number): Rgba => {
    const image = blankImage(64, 64)
    for (let dy = 0; dy < 20; dy++) for (let dx = 0; dx < 10; dx++) setPixel(image, x + dx, y + dy, '#c0602e')
    return image
  }
  const sheet = [30, 30, 30, 30].map((x) => block(x, 20))
  const cuts = (places: [number, number][]) => places.map(([x, y], i) => ({ cutId: `c${i + 1}`, image: block(x, y), air: i === 2 }))

  it('모든 컷이 함께 밀린 것은 두고, 혼자 벗어난 컷만 알린다', () => {
    expect(drawnPlaceNotes(cuts([[33, 22], [33, 22], [33, 22], [33, 22]]), sheet, 48)).toEqual([])
    expect(drawnPlaceNotes(cuts([[30, 20], [30, 20], [20, 26], [30, 20]]), sheet, 48)).toEqual([
      { cutId: 'c3', level: 'note', text: '몸이 자세보다 왼쪽으로 10칸 벗어남' }, { cutId: 'c3', level: 'note', text: '발이 자세보다 6칸 낮음' }])
  })
})
