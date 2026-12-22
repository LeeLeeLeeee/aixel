import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { KeyRing, MANNEQUIN_LIBRARY_KEY } from '../../src/core/ai/keys'
import { callTool, type ToolContext } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { copyPlanForCharacter, planView, takeNewerPlan } from '../../src/core/bodyPlanCharacter'
import { actBodyPlan, listBodyPlans, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { BODY_EXAMPLES, bodyPlan, builtInBodyPlanSource, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { editStructure, resizeBodyPart, testPoses, toParts, type BodyPlanStructureEdit, type NewChain } from '../../src/shared/bodyPlanEdit'
import { MANNEQUIN_STAGE, poseKeys, poseValueProblem, resolvePose, type MannequinFit } from '../../src/shared/mannequin'
import type { BodyPlanEdit } from '../../src/shared/mannequinLibrary'
import { fitWithin, templateGeometry } from '../../src/shared/mannequinModel'
import { cutPose, flipPose, type MotionDoc } from '../../src/shared/mannequinMotion'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

type Raw = Record<string, unknown>
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** Every number of the model at these body values, in tree order. */
function numbers(plan: ReturnType<typeof readBodyPlan>, body: Record<string, number>): number[] {
  return templateGeometry(plan, body).flatMap((p) => [
    ...p.joint.toArray(), ...p.tip.toArray(),
    ...p.prims.flatMap((q) => Object.values(q).flatMap((v) => (typeof v === 'number' ? [v] : v && typeof v === 'object' && 'toArray' in v ? (v as { toArray(): number[] }).toArray() : [])))
  ])
}

/** The edits that make a 용 from the app's 네발 (M11f 끝난 상태): wings with a web, two more tail segments, a tail chain, a fold. */
const DRAGON: BodyPlanStructureEdit[] = [
  { type: 'addPart', part: { parent: 'tail_3', id: 'tail_4', label: '꼬리 4', shape: 'capsule', kind: 'spine', length: 0.2, thick: 0.05, way: 'back', attach: 1, pair: false, bind: 'tail' } },
  { type: 'addPart', part: { parent: 'tail_4', id: 'tail_5', label: '꼬리 5', shape: 'capsule', kind: 'spine', length: 0.18, thick: 0.04, way: 'back', attach: 1, pair: false, bind: 'tail' } },
  { type: 'chain', chain: { kind: 'segments', name: 'tail', parts: ['tail_1', 'tail_2', 'tail_3', 'tail_4', 'tail_5'], web: [], spread: 'tip', pair: false } },
  { type: 'addPart', part: { parent: 'chest', id: 'wing_l_1', label: '날개 1', shape: 'capsule', kind: 'wing', length: 0.45, thick: 0.06, way: 'out', attach: 0.6, pair: true, bind: null } },
  { type: 'addPart', part: { parent: 'wing_l_1', id: 'wing_l_2', label: '날개 2', shape: 'capsule', kind: 'bend', length: 0.5, thick: 0.05, way: 'out', attach: 1, pair: true, bind: null } },
  { type: 'addPart', part: { parent: 'wing_l_1', id: 'wing_l_web', label: '날개 막', shape: 'flat', kind: 'fixed', length: 0.8, thick: 0.4, way: 'out', attach: 0.2, pair: true, bind: null } },
  { type: 'chain', chain: { kind: 'wing', name: 'wing_l', parts: ['wing_l_1', 'wing_l_2'], web: ['wing_l_web'], spread: 'even', pair: true } }
]

describe('M11f 몸 틀 편집', () => {
  it('앱 계산 틀을 부위 식으로 펼쳐도 모형의 숫자, 각도, 사슬, 닿는 곳이 같다', () => {
    for (const id of ['humanoid', 'quadruped']) {
      const raw = builtInBodyPlanSource(id, 1)!
      const before = readBodyPlan(raw, id)
      const after = readBodyPlan(toParts(raw), id)
      expect(after.geometry).toBe('parts')
      expect(after.parts.map((p) => [p.id, p.parent, p.side, p.angles, p.move])).toEqual(before.parts.map((p) => [p.id, p.parent, p.side, p.angles, p.move]))
      expect(after.chains).toEqual(before.chains)
      expect(after.contacts).toEqual(before.contacts)
      expect(after.slots).toEqual(before.slots)
      expect(after.sidePairs).toEqual(before.sidePairs)
      for (const body of [{}, Object.fromEntries(before.body.map((b) => [b.id, b.max])), Object.fromEntries(before.body.map((b) => [b.id, b.min]))]) {
        const a = numbers(before, body)
        const b = numbers(after, body)
        expect(b).toHaveLength(a.length)
        b.forEach((n, i) => expect(Math.abs(n - a[i]), `${id} ${i}`).toBeLessThan(1e-9))
      }
    }
  })

  it.each([
    builtInBodyPlanSource('humanoid', 1)!, builtInBodyPlanSource('quadruped', 1)!,
    ...BODY_EXAMPLES.map(({ plan }) => plan)
  ].map((plan) => [String(plan.id), plan] as const))('%s 복사본의 모든 부위에서 길이·굵기를 따로 저장한다', (id, doc) => {
    const read = (source: Raw) => readBodyPlan(source, id)
    const original = read(doc)
    for (const part of original.parts) {
      const first = resizeBodyPart(doc, part.id, { length: 1.25, thick: 1 }, 'length')
      const next = resizeBodyPart(first, part.id, { length: 1.25, thick: 0.75 }, 'thick')
      const resized = read(next)
      expect(resized.body).toEqual(original.body)
      const pair = original.parts.find((other) => other.id === part.id.replace(/_([lr])(?=_|$)/, (_, side: string) => side === 'l' ? '_r' : '_l'))
      for (const result of resized.parts) {
        expect(result.size, result.id).toEqual(result.id === part.id || result.id === pair?.id
          ? { length: 1.25, thick: 0.75 } : original.parts.find((other) => other.id === result.id)?.size)
      }
    }
  })

  it('옛 오른쪽 배율은 구조 편집과 다른 축의 좌우 편집에 남는다', () => {
    const source = structuredClone(builtInBodyPlanSource('humanoid', 1)!)
    const original = (source.parts as Raw[]).find((part) => part.id === 'arm_r_up')!
    original.size = { length: 1.67, thick: 1.3 }
    const edited = editStructure(source, { type: 'partDetails', part: 'arm_l_up', label: '시험 팔' }).document
    const sized = resizeBodyPart(edited, 'arm_r_up', { length: 1, thick: 1.5 }, 'thick')
    const plan = readBodyPlan(sized, '시험 몸 틀')
    expect(plan.parts.find(({ id }) => id === 'arm_l_up')?.size).toEqual({ length: 1, thick: 1.5 })
    expect(plan.parts.find(({ id }) => id === 'arm_r_up')?.size).toEqual({ length: 1.67, thick: 1.5 })
  })

  it('앱이 정한 팔꿈치 한계를 관절 종류를 되돌릴 때 복원한다', () => {
    const source = builtInBodyPlanSource('humanoid', 1)!
    const arm = (doc: Raw) => readBodyPlan(doc, '시험 몸 틀').parts.find(({ id }) => id === 'arm_l_lo')!
    const changed = editStructure(source, { type: 'partDetails', part: 'arm_l_lo', kind: 'ball' }).document
    expect(arm(changed).angles).not.toEqual(arm(source).angles)
    const reverted = editStructure(changed, { type: 'partDetails', part: 'arm_l_lo', kind: null }).document
    expect(arm(reverted).angles).toEqual(arm(source).angles)
  })

  it('네발에서 날개와 꼬리 마디를 더해 용을 만들고, 사슬과 시험 자세가 생긴다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    for (const e of DRAGON) doc = editStructure(doc, e).document
    const plan = readBodyPlan(doc, '용')
    expect(plan.parts.map((p) => p.id)).toEqual(expect.arrayContaining(['tail_5', 'wing_l_1', 'wing_r_1', 'wing_l_2', 'wing_r_2', 'wing_l_web', 'wing_r_web']))
    expect(plan.parts.find((p) => p.id === 'wing_r_2')!.parent).toBe('wing_r_1')
    expect(plan.chainKinds!.map((c) => c.name)).toEqual(['fl_l', 'fl_r', 'hl_l', 'hl_r', 'tail', 'wing_l', 'wing_r'])
    expect(testPoses(plan).map((t) => t.label)).toEqual(['서기', '왼 앞다리 끝까지 굽히기', '오른 앞다리 끝까지 굽히기', '왼 뒷다리 끝까지 굽히기', '오른 뒷다리 끝까지 굽히기', '꼬리 끝까지 굽히기', '왼 날개 끝까지 굽히기', '오른 날개 끝까지 굽히기', '꼬리 휨 1'])
    // The wing starts at the chest's side, the right one mirrored.
    registerBodyPlans([{ ...plan, id: '~t-dragon' }])
    const geo = templateGeometry({ ...plan, id: '~t-dragon' }, {})
    expect(geo.find((p) => p.id === 'wing_l_1')!.joint.x).toBeGreaterThan(0)
    expect(geo.find((p) => p.id === 'wing_r_1')!.joint.x).toBeCloseTo(-geo.find((p) => p.id === 'wing_l_1')!.joint.x, 9)
  })

  it('사슬 종류가 맞지 않거나 빈 사슬, 짝 없는 좌우 사슬은 글로 거절한다', () => {
    const doc = builtInBodyPlanSource('quadruped', 1)!
    const chain = (c: Partial<NewChain>) => () => editStructure(doc, { type: 'chain', chain: { kind: 'limb', name: 'x', parts: [], web: [], spread: 'even', pair: false, ...c } })
    expect(chain({ parts: [] })).toThrow('사슬을 만들 수 없습니다: 두 마디 사슬에 넣을 부위를 골라 주세요')
    expect(chain({ parts: ['chest', 'tail_1'] })).toThrow('사슬을 만들 수 없습니다: 두 마디 사슬은 부모와 자식인 두 부위입니다: 가슴, 꼬리 1')
    expect(chain({ kind: 'segments', parts: ['tail_1'] })).toThrow('여러 마디는 2–8마디입니다')
    expect(chain({ kind: 'segments', parts: ['tail_1', 'tail_3'] })).toThrow('여러 마디 꼬리 1–꼬리 3의 마디는 앞 마디의 자식으로 이어집니다')
    expect(chain({ kind: 'wing', parts: ['fl_l_up', 'fl_l_lo'] })).toThrow('날개 사슬에는 막 부위도 골라 주세요')
    expect(chain({ kind: 'segments', parts: ['tail_1', 'tail_2'], pair: true })).toThrow('좌우 짝 사슬은 왼쪽 부위(_l)로 만듭니다')
    expect(() => editStructure(doc, { type: 'control', id: 'c', label: '빈', pair: false, pose: {} })).toThrow('조절값을 만들 수 없습니다: 자세에서 돌린 각도가 없습니다')
    expect(() => editStructure(doc, { type: 'removePart', part: 'spine', children: true })).toThrow('맨 위 부위는 뺄 수 없습니다')
  })

  it('부위를 빼면 자식, 사슬, 닿는 곳, 조절값을 함께 고친다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    for (const e of DRAGON) doc = editStructure(doc, e).document
    doc = editStructure(doc, { type: 'control', id: 'tail_curl', label: '꼬리 말기', pair: false, pose: { 'tail_4.bend': 20, 'tail_5.bend': 30 } }).document
    doc = editStructure(doc, { type: 'contact', part: 'wing_l_2', way: 'slide' }).document
    // Only the part: tail_5 hangs on tail_3 where it was, the tail chain keeps its linked segments, the control keeps tail_5.
    const only = editStructure(doc, { type: 'removePart', part: 'tail_4', children: false })
    const onlyPlan = readBodyPlan(only.document, '용')
    expect(onlyPlan.parts.find((p) => p.id === 'tail_5')!.parent).toBe('tail_3')
    expect(onlyPlan.chainKinds!.find((c) => c.name === 'tail')).toMatchObject({ parts: ['tail_1', 'tail_2', 'tail_3', 'tail_5'] })
    expect(onlyPlan.controls![0].at).toEqual({ 'tail_5.bend': 30 })
    expect(only.reason).toBe('부위 빼기: 꼬리 4 · 함께 고침: 사슬 꼬리, 조절값 꼬리 말기')
    // With its children: the wing chain and the 미끄러짐 go, on both sides.
    const wing = editStructure(doc, { type: 'removePart', part: 'wing_l_1', children: true })
    const wingPlan = readBodyPlan(wing.document, '용')
    expect(wingPlan.parts.some((p) => p.id.startsWith('wing_'))).toBe(false)
    expect(wingPlan.chainKinds!.some((c) => c.kind === 'wing')).toBe(false)
    expect(wingPlan.contactWays).toEqual({ fl_l_foot: 'plant', fl_r_foot: 'plant', hl_l_foot: 'plant', hl_r_foot: 'plant' })
    expect(wing.reason).toBe('부위 빼기: 날개 1 외 자식 2개 · 함께 고침: 사슬 왼 날개, 닿는 곳 날개 2')
  })

  it('좌우 접기 조절값: 키 검사, 보간, 합치기와 범위 끝, 뒤집기가 한곳의 규칙을 쓴다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    for (const e of DRAGON) doc = editStructure(doc, e).document
    doc = editStructure(doc, { type: 'control', id: 'wing_fold', label: '날개 접기', pair: true, pose: { 'wing_l_1.sweep': -40, 'wing_l_2.bend': 120, 'chest.twist': 10, 'wing_r_2.bend': 5 } }).document
    const plan = { ...readBodyPlan(doc, '용'), id: '~t-fold' }
    registerBodyPlans([plan])
    const ref = { template: plan.id, templateVersion: plan.version }
    expect(plan.controls!.map((c) => [c.id, c.label, c.mirror])).toEqual([['wing_fold_l', '왼 날개 접기', 'wing_fold_r'], ['wing_fold_r', '오른 날개 접기', 'wing_fold_l'], ['tail_bend', '꼬리 휨', undefined]])
    // The right twin: the right parts' angles, the middle part's turn across the body the other way; the right pose value is left out.
    expect(plan.controls![1].at).toEqual({ 'wing_r_1.sweep': -40, 'wing_r_2.bend': 120, 'chest.twist': -10 })
    // 리뷰 10: the key, range and 짝 of each control in one place.
    expect(poseKeys(plan).filter((k) => k.key.startsWith('@')).map((k) => [k.key, k.label, k.min, k.max, k.mirror.key])).toEqual([
      ['@wing_fold_l', '왼 날개 접기', 0, 1, '@wing_fold_r'], ['@wing_fold_r', '오른 날개 접기', 0, 1, '@wing_fold_l'], ['@tail_bend', '꼬리 휨', -1, 1, '@tail_bend']
    ])
    expect(poseValueProblem(plan, '@wing_fold_l', 0.5)).toBeNull()
    expect(poseValueProblem(plan, '@wing_fold_l', 2)).toBe('조절값 왼 날개 접기는 0–1입니다')
    expect(poseValueProblem(plan, '@nothing', 1)).toContain('값이 없습니다')
    // Angle + value × at, then the range: wing_l_2.bend 100 + 0.5 × 120 = 160 stops at 150.
    expect(resolvePose(plan, { '@wing_fold_l': 0.5, 'wing_l_2.bend': 100, 'wing_l_1.sweep': 10 })).toEqual({ 'wing_l_2.bend': 150, 'wing_l_1.sweep': -10, 'chest.twist': 5 })
    // Interpolated like an angle; a key without the control blends from 0.
    const motion: MotionDoc = {
      kind: 'motion', name: '접기', template: plan.id, templateVersion: 1, loop: false, travel: 0, hit: null,
      cuts: [{ id: 'a', label: '1', ms: 100 }, { id: 'b', label: '2', ms: 100 }, { id: 'c', label: '3', ms: 100 }],
      keys: { a: { pose: {}, ease: 'linear' }, c: { pose: { '@wing_fold_l': 1 }, ease: 'linear' } }
    }
    expect(cutPose(motion, 1)).toEqual({ '@wing_fold_l': 0.5 })
    expect(flipPose(ref, { '@wing_fold_l': 0.7, 'chest.twist': 4 })).toEqual({ '@wing_fold_r': 0.7, 'chest.twist': -4 })
    expect(flipPose(ref, flipPose(ref, { '@wing_fold_l': 0.7 }))).toEqual({ '@wing_fold_l': 0.7 })
  })

  it('리뷰 2: 여러 마디 사슬의 휨은 나누기대로 각도를 나누고, 사슬을 고치거나 빼면 따라간다', () => {
    const doc = builtInBodyPlanSource('quadruped', 1)!
    const make = (spread: 'even' | 'tip') => readBodyPlan(editStructure(doc, { type: 'chain', chain: { kind: 'segments', name: 'tail', parts: ['tail_1', 'tail_2', 'tail_3'], web: [], spread, pair: false } }).document, '꼬리')
    const even = make('even')
    const tip = make('tip')
    const bend = (plan: typeof even) => plan.controls!.find((c) => c.id === 'tail_bend')!
    const max = (id: string) => even.parts.find((p) => p.id === id)!.angles[0].max
    // 고르게: the same angle on each, as far as the smallest range end; 끝으로 갈수록 크게: 1:2:3, the last at its end.
    const m = Math.min(max('tail_1'), max('tail_2'), max('tail_3'))
    expect(bend(even)).toMatchObject({ label: '꼬리 휨', min: -1, max: 1, chain: 'tail' })
    expect(Object.values(bend(even).at)).toEqual([m, m, m])
    const k = Math.min(max('tail_1'), max('tail_2') / 2, max('tail_3') / 3)
    expect(Object.values(bend(tip).at)).toEqual([1, 2, 3].map((w) => Math.round(w * k * 10) / 10))
    // −1 bends the other way, held in each range; 0 is the rest pose.
    const name = even.parts.find((p) => p.id === 'tail_1')!.angles[0]
    const at = (v: number) => resolvePose(tip, { '@tail_bend': v })
    expect(at(1)[`tail_3.${name.name}`]).toBe(max('tail_3'))
    expect(at(-1)[`tail_1.${name.name}`]).toBe(Math.max(name.min, -k))
    expect(at(0)).toEqual({ '@tail_bend': 0 })
    // Removing a segment shortens the bend; removing the chain removes it.
    const chained = editStructure(doc, { type: 'chain', chain: { kind: 'segments', name: 'tail', parts: ['tail_1', 'tail_2', 'tail_3'], web: [], spread: 'even', pair: false } }).document
    const cut = readBodyPlan(editStructure(chained, { type: 'removePart', part: 'tail_3', children: true }).document, '꼬리')
    expect(Object.keys(bend(cut).at)).toEqual([`tail_1.${name.name}`, `tail_2.${name.name}`])
    const gone = editStructure(chained, { type: 'removeChain', name: 'tail' })
    expect(readBodyPlan(gone.document, '꼬리').controls).toBeUndefined()
  })

  it('같은 부위를 쓰는 휨은 사슬 이름으로 구별하고 같은 자세 키를 쓴다', () => {
    const doc = builtInBodyPlanSource('quadruped', 1)!
    const add = (document: Raw, name: string, spread: NewChain['spread']) => editStructure(document, {
      type: 'chain', chain: { kind: 'segments', name, parts: ['tail_1', 'tail_2', 'tail_3'], web: [], spread, pair: false }
    }).document
    const one = add(doc, 'curve_a', 'even')
    const both = add(one, 'curve_b', 'tip')
    const bends = (document: Raw) => poseKeys(readBodyPlan(document, '꼬리'))
      .filter(({ key }) => key.startsWith('@')).map(({ key, label }) => [key, label])
    expect(bends(one)).toEqual([['@curve_a_bend', '꼬리 1–꼬리 3 휨']])
    expect(bends(both)).toEqual([
      ['@curve_a_bend', '꼬리 1–꼬리 3 휨 (curve_a)'],
      ['@curve_b_bend', '꼬리 1–꼬리 3 휨 (curve_b)']
    ])
    expect(bends(editStructure(both, { type: 'removeChain', name: 'curve_a' }).document))
      .toEqual([['@curve_b_bend', '꼬리 1–꼬리 3 휨']])
  })

  it('리뷰 3: 치수를 바꾼 부위를 자식만 남기고 빼도 자식은 제자리에 있다', () => {
    let doc = toParts(builtInBodyPlanSource('quadruped', 1)!)
    const size = (part: string, length: number, thick: number) => { doc = { ...doc, parts: (doc.parts as Raw[]).map((p) => (p.id === part ? { ...p, size: { length, thick } } : p)) } }
    size('tail_2', 2, 1.5)
    size('tail_1', 0.6, 1.3)
    const before = readBodyPlan(doc, '꼬리')
    const after = readBodyPlan(editStructure(doc, { type: 'removePart', part: 'tail_2', children: false }).document, '꼬리')
    // Where tail_3's joint sits from tail_1's joint, in units of a front leg's joint offset (the body is scaled to height 1).
    const place = (plan: typeof before) => {
      const geo = templateGeometry(plan, {})
      const p = (id: string) => geo.find((g) => g.id === id)!.joint
      const at = plan.parts.find((d) => d.id === 'tail_3')!.parent === 'tail_2' ? p('tail_2').clone().add(p('tail_3')) : p('tail_3').clone()
      return at.divideScalar(p('fl_l_up').length())
    }
    const [a, b] = [place(before).toArray(), place(after).toArray()]
    b.forEach((n, i) => expect(n).toBeCloseTo(a[i], 6))
  })

  it('리뷰 4: 조절값이 든 자세를 새 조절값으로 담으면 화면에 보이는 각도가 들어간다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    doc = editStructure(doc, { type: 'control', id: 'lift', label: '꼬리 들기', pair: false, pose: { 'tail_1.raise': 30 } }).document
    const plan = readBodyPlan(doc, '꼬리')
    const next = editStructure(doc, { type: 'control', id: 'more', label: '더', pair: false, pose: { '@lift': 1, 'tail_2.raise': 15 } })
    expect(readBodyPlan(next.document, '꼬리').controls!.find((c) => c.id === 'more')!.at).toEqual({ 'tail_1.raise': 30, 'tail_2.raise': 15 })
    expect(resolvePose(plan, { '@lift': 1 })).toEqual({ 'tail_1.raise': 30 })
  })

  it('리뷰 5: 가운데 부위의 뒤집기는 관절 축으로 부호를 정한다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    // A middle part reaching back (spread about y) and one reaching out (twist about x).
    doc = editStructure(doc, { type: 'addPart', part: { parent: 'tail_3', id: 'tail_x', label: '꼬리 끝', shape: 'capsule', kind: 'ball', length: 0.1, thick: 0.04, way: 'back', attach: 1, pair: false, bind: null } }).document
    doc = editStructure(doc, { type: 'addPart', part: { parent: 'chest', id: 'horn', label: '뿔', shape: 'capsule', kind: 'ball', length: 0.1, thick: 0.04, way: 'out', attach: 0.5, pair: false, bind: null } }).document
    const plan = { ...readBodyPlan(doc, '축'), id: '~t-axis' }
    registerBodyPlans([plan])
    const ref = { template: plan.id, templateVersion: plan.version }
    const axis = (part: string, name: string) => plan.parts.find((p) => p.id === part)!.angles.find((a) => a.name === name)!.axis
    expect([axis('tail_x', 'spread'), axis('horn', 'twist')]).toEqual(['y', 'x'])
    expect(flipPose(ref, { 'tail_x.spread': 30, 'horn.twist': 20, 'root.yaw': 10, 'root.x': 0.5, 'root.pitch': 5 })).toEqual({ 'tail_x.spread': -30, 'horn.twist': 20, 'root.yaw': -10, 'root.x': -0.5, 'root.pitch': 5 })
    // A paired control's right twin follows the same rule for a middle angle.
    const pair = readBodyPlan(editStructure(doc, { type: 'control', id: 'look', label: '보기', pair: true, pose: { 'tail_x.spread': 30, 'horn.twist': 20 } }).document, '축')
    expect(pair.controls!.find((c) => c.id === 'look_r')!.at).toEqual({ 'tail_x.spread': -30, 'horn.twist': 20 })
  })

  describe('라이브러리에서', () => {
    let lib: Library
    beforeAll(async () => {
      registerBuiltinMethods()
      const root = await mkdtemp(join(tmpdir(), 'aixel-m11f-'))
      await createLibrary(root)
      lib = await openLibrary(root)
    })
    afterAll(async () => {
      if (lib) await rm(lib.root, { recursive: true, force: true })
    })

    const act = async (id: string, edit: BodyPlanEdit) => actBodyPlan(lib, id, { type: 'edit', hash: (await openBodyPlan(lib, id)).hash, edit })

    it('편집 기록: 되돌리기와 다시 하기가 한 걸음씩 가고, 확정한 판 번호는 그대로다', async () => {
      const id = await startBodyPlan(lib, { plan: { id: 'quadruped', version: 1 } }, '기록 시험')
      const start = await openBodyPlan(lib, id)
      expect(start.undoReason).toBeNull()
      await act(id, DRAGON[0])
      const two = await act(id, DRAGON[1])
      expect(two.undoReason).toBe('부위 더하기: 꼬리 5')
      const back = await actBodyPlan(lib, id, { type: 'undo', hash: two.hash })
      expect(back.undoReason).toBe('부위 더하기: 꼬리 4')
      expect(back.redoReason).toBe('부위 더하기: 꼬리 5')
      expect((back.document.parts as Raw[]).some((p) => p.id === 'tail_5')).toBe(false)
      const again = await actBodyPlan(lib, id, { type: 'redo', hash: back.hash })
      expect(again.hash).toBe(two.hash)
      const first = await actBodyPlan(lib, id, { type: 'undo', hash: (await actBodyPlan(lib, id, { type: 'undo', hash: again.hash })).hash })
      // Back to the app's 네발 as written (v1 math), nothing left to take back.
      expect(first.document.geometry).toBe('quadruped-v1')
      expect(first.undoReason).toBeNull()
      await expect(actBodyPlan(lib, id, { type: 'undo', hash: first.hash })).rejects.toThrow('되돌릴 편집이 없습니다.')
      const bad = await act(id, { type: 'chain', chain: { kind: 'limb', name: 'x', parts: ['chest', 'tail_1'], web: [], spread: 'even', pair: false } }).catch((e: Error) => e.message)
      expect(bad).toBe('사슬을 만들 수 없습니다: 두 마디 사슬은 부모와 자식인 두 부위입니다: 가슴, 꼬리 1')
      expect((await openBodyPlan(lib, id)).hash).toBe(first.hash)
    })

    it('조절값을 MCP로 키에 넣고 다시 읽으면 같은 값이고, 뒤집기와 계산 컷도 같은 규칙이다', async () => {
      const id = await startBodyPlan(lib, { plan: { id: 'quadruped', version: 1 } }, '접는 용')
      for (const e of DRAGON) await act(id, e)
      await act(id, { type: 'control', id: 'wing_fold', label: '날개 접기', pair: true, pose: { 'wing_l_1.sweep': -40, 'wing_l_2.bend': 120 } })
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      const motion: MotionDoc = {
        kind: 'motion', name: '접기', template: id, templateVersion: 1, loop: false, travel: 0, hit: null,
        cuts: [{ id: 'a', label: '1', ms: 100 }, { id: 'b', label: '2', ms: 100 }, { id: 'c', label: '3', ms: 100 }],
        keys: { a: { pose: {}, ease: 'linear' }, c: { pose: {}, ease: 'linear' } }
      }
      const dir = join(lib.root, 'mannequin', 'motions', 'fold')
      await mkdir(join(dir, 'versions'), { recursive: true })
      await writeFile(join(dir, 'draft.json'), JSON.stringify({ schemaVersion: 1, document: motion, done: [], undone: [] }))
      const keys = new KeyRing()
      const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [], stageId: MANNEQUIN_LIBRARY_KEY, permission: 'edit', mannequinDoc: { kind: 'motion', id: 'fold' } })
      const ctx: ToolContext = { key, isLive: () => keys.isLive(key.token) }
      const read = await callTool(ctx, 'mannequin_read', {})
      expect(read.text).toContain('@wing_fold_l = 왼 날개 접기 0–1: wing_l_1.sweep -40° · wing_l_2.bend 120° · 짝 @wing_fold_r')
      const hash = /문서 해시\(baseHash\): (\S+)/.exec(read.text)![1]
      await expect(callTool(ctx, 'mannequin_pose', { baseHash: hash, cut: 'c', reason: '너무 큼', values: { '@wing_fold_l': { before: 0, after: 1.5 } } })).rejects.toThrow('0–1')
      await callTool(ctx, 'mannequin_pose', { baseHash: hash, cut: 'c', reason: '왼 날개 접기', values: { '@wing_fold_l': { before: 0, after: 0.8 } } })
      const again = await callTool(ctx, 'mannequin_read', {})
      expect(again.text).toContain('@wing_fold_l=0.8')
      // The cut between: 0.4, from 0 at the key without it.
      expect(again.text).toContain('지금 값: @wing_fold_l=0.4')
      const hash2 = /문서 해시\(baseHash\): (\S+)/.exec(again.text)![1]
      await callTool(ctx, 'mannequin_pose_set', { baseHash: hash2, reason: '뒤집기', actions: [{ op: 'flip', cut: 'c' }] })
      expect((await callTool(ctx, 'mannequin_read', {})).text).toContain('@wing_fold_r=0.8')
    })

    it.skipIf(!pythonPath)('용 틀로 캐릭터를 만들어 05 → 06을 확정하고, 새 판 받기와 이 캐릭터용 몸 틀을 쓴다', async () => {
      const root = lib.root
      await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
        schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
        palette: null, style: null, characters: [], items: []
      }))
      const id = await startBodyPlan(lib, { plan: { id: 'quadruped', version: 1 } }, '용')
      for (const e of DRAGON) await act(id, e)
      const confirmed = await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      expect(confirmed.version).toBe(1)
      const ref = { template: id, templateVersion: 1 }
      const plan = bodyPlan(id, 1)!
      const { asset } = await createCharacter(root, { name: '용 시험', request: '용', gameId: 'q', partRig: 'custom', bodyPlan: { id, version: 1 }, mannequin: true, directionSet: 'quarter' })
      const assetId = asset.meta.assetId
      const target = (stageId: string) => ({ root, assetId, stageId })
      const SIZE = 128
      const base = { ...initialFit(ref, { azimuth: 315, elevation: 30 }, blankImage(SIZE, SIZE)), rest: { 'wing_l_1.flap': 60, 'wing_r_1.flap': 60 } }
      const fit: MannequinFit = { ...base, ...fitWithin(base, { left: 10, top: 14, right: SIZE - 11, bottom: SIZE - 9 }) }
      const picture: Rgba = guideImage(fit, fit.rest, SIZE, SIZE, { joints: false })
      const colors = new Set<string>()
      for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join('')}`)
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(pixelDocument(SIZE, SIZE, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      await openStage(target(MANNEQUIN_STAGE))
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      const confirm = async (stageId: string) => confirmStage(target(stageId), (await openStage(target(stageId))).draft!.documentHash)
      const run = async (stageId: string) => {
        const prepared = await prepareStageRun({ target: target(stageId), worker: { type: 'app', job: 'script', name: '스크립트' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
        await acceptPixelStage(prepared, await runPixelStage(prepared, await mkdtemp(join(tmpdir(), `aixel-m11f-${stageId}-`))), `r-${stageId}`)
      }
      await confirm(MANNEQUIN_STAGE)
      await run('05-joints')
      const skeleton = findRigLayer((await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document)!.skeleton!
      expect(skeleton.bones.map((b) => b.id).sort()).toEqual(plan.parts.map((p) => p.id).sort())
      await confirm('05-joints')
      await run('06-parts')
      await confirm('06-parts')
      expect((await openStage(target('06-parts'))).state).toBe('confirmed')

      // v2 of the plan: offered on the 모형 stage, taken only when asked.
      await act(id, { type: 'contact', part: 'tail_5', way: 'slide' })
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      const fitNow = mannequinLayer((await model.readDraft()).document)!.layer.mannequin
      expect((await planView(asset, fitNow)).newer).toBe(2)
      await takeNewerPlan(model, documentHash((await model.readDraft()).document))
      const moved = mannequinLayer((await model.readDraft()).document)!.layer.mannequin
      expect([moved.template, moved.templateVersion]).toEqual([id, 2])
      expect(moved.rest).toEqual(fit.rest)
      // 리뷰 1: only the draft moved; undoing it leaves the character as it was, and 확정 moves the character.
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id, version: 1 })
      const taken = (await model.readDraft()).document
      await model.undoEdit()
      expect(mannequinLayer((await model.readDraft()).document)!.layer.mannequin.templateVersion).toBe(1)
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id, version: 1 })
      await model.redo()
      expect(documentHash((await model.readDraft()).document)).toBe(documentHash(taken))
      await confirm(MANNEQUIN_STAGE)
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id, version: 2 })
      expect((await openBodyPlan(lib, id)).users).toEqual([{ assetId, name: '용 시험', version: 2 }])

      // 리뷰 7: an old window's 이 캐릭터용 몸 틀 is refused before a plan is made.
      const before = (await listBodyPlans(lib)).items.length
      await expect(copyPlanForCharacter(new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE), 'old')).rejects.toThrow('그사이 작업본이 바뀌었습니다')
      expect((await listBodyPlans(lib)).items.length).toBe(before)

      // 이 캐릭터용 몸 틀: a copy confirmed as v1, the 모형 moved onto it in one step.
      const fresh = await openAsset(lib, assetId)
      const own = await copyPlanForCharacter(new StageStore<PixelDocument>(fresh, MANNEQUIN_STAGE), documentHash((await model.readDraft()).document))
      const copied = await model.readDraft()
      const ownFit = mannequinLayer(copied.document)!.layer.mannequin
      expect((await model.readEdit(copied.history.done.at(-1)!)).reason).toBe('이 캐릭터용 몸 틀 「용 시험 몸」 1판을 만들었습니다')
      expect([ownFit.template, ownFit.templateVersion]).toEqual([own, 1])
      expect((await openBodyPlan(lib, own)).draft.label).toBe('용 시험 몸')
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id, version: 2 })
      await confirm(MANNEQUIN_STAGE)
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id: own, version: 1 })
    }, 600_000)
  })
})
