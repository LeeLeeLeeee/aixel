import { describe, expect, it } from 'vitest'
import quadruped from '../../src/shared/bodies/quadruped.v1.json'
import { readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { motionForBody } from '../../src/shared/bodyMotion'
import { parseLibraryDoc } from '../../src/core/mannequinLibrary'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, setPixel } from '../../src/core/png'
import { cutPose, defaultMotions, libraryDocProblem, motionLength } from '../../src/shared/mannequinMotion'
import {
  basisOf, clampValue, defaultValues, followsValues, matchedParts, MOTION_TEMPLATES, remadeMotion, TEMPLATE_VERSION, templateById, templateMotion,
  templatesFor
} from '../../src/shared/motionTemplates'

const DEFAULT_BASIS = { humanoid: { leg: 0.48, scale: 48 }, quadruped: { leg: 0.55, scale: 48 } }

describe('동작 틀 (M11d-2)', () => {
  it('사람형과 네발에 걷기와 뛰기가 있고, 다른 몸에는 없다', () => {
    expect(templatesFor({ template: 'humanoid', templateVersion: 1 }).map((t) => t.id)).toEqual(['humanoid-walk', 'humanoid-run'])
    expect(templatesFor({ template: 'quadruped', templateVersion: 1 }).map((t) => t.id)).toEqual(['quadruped-walk', 'quadruped-run'])
    expect(templatesFor({ template: 'fish', templateVersion: 1 })).toEqual([])
  })

  it('네발에서 시작한 캐릭터 자기 몸 틀도 네발의 동작 틀을 쓰고, 동작은 그 몸으로 옮겨진다 (M12d 검토 1-6)', () => {
    const plan = readBodyPlan({ ...quadruped, id: 'own-mouse', version: 1, label: '생쥐 몸', from: { id: 'quadruped', version: 1 } }, '생쥐 몸')
    registerBodyPlans([plan])
    const fit = { ...initialFit({ template: 'own-mouse', templateVersion: 1 }, { azimuth: 90, elevation: 0 }, blankImage(64, 64)), scale: 48 }
    expect(templatesFor(fit).map((t) => t.id)).toEqual(['quadruped-walk', 'quadruped-run'])
    const template = templateById('quadruped-walk')!
    const moved = motionForBody(templateMotion(template, defaultValues(template), basisOf(fit)), fit)
    expect(moved.template).toBe('own-mouse')
    expect(Object.values(moved.keys).some(({ pose }) => Object.keys(pose).length > 0)).toBe(true)
  })

  it('기본값이면 앱의 기본 걷기와 같은 키와 이동 거리가 나온다', () => {
    for (const plan of ['humanoid', 'quadruped'] as const) {
      const template = templateById(`${plan}-walk`)!
      const doc = templateMotion(template, defaultValues(template), DEFAULT_BASIS[plan])
      const walk = defaultMotions(plan).find((m) => m.doc.name === '걷기')!.doc
      expect(doc.cuts.map((c) => c.ms)).toEqual(walk.cuts.map((c) => c.ms))
      expect(doc.cuts.map((_, i) => cutPose(doc, i))).toEqual(walk.cuts.map((_, i) => cutPose(walk, i)))
      expect(doc.travel).toBe(walk.travel)
    }
  })

  it('만든 동작은 문서 검사를 통과하고, 어느 틀의 몇 판과 값에서 왔는지 적는다', () => {
    for (const template of MOTION_TEMPLATES) {
      const doc = templateMotion(template, defaultValues(template), DEFAULT_BASIS[template.plan as 'humanoid'])
      expect(libraryDocProblem(doc)).toBeNull()
      expect(doc.from).toEqual({ template: template.id, version: TEMPLATE_VERSION, values: defaultValues(template), basis: DEFAULT_BASIS[template.plan as 'humanoid'] })
      // A library document keeps `from` as written.
      expect(parseLibraryDoc(JSON.parse(JSON.stringify(doc)), '시험')).toEqual(doc)
    }
  })

  it('보폭은 엉덩이 흔들기와 이동 거리를 함께 바꾼다', () => {
    const template = templateById('humanoid-walk')!
    const base = templateMotion(template, defaultValues(template), DEFAULT_BASIS.humanoid)
    const long = templateMotion(template, { ...defaultValues(template), stride: 1.1 }, DEFAULT_BASIS.humanoid)
    const swing = (doc: typeof base) => Math.max(...doc.cuts.map((_, i) => cutPose(doc, i)['leg_l_up.raise'] ?? 0)) - Math.min(...doc.cuts.map((_, i) => cutPose(doc, i)['leg_l_up.raise'] ?? 0))
    expect(swing(long)).toBeGreaterThan(swing(base))
    expect(long.travel).toBeCloseTo(base.travel * 1.1 / 0.75, 2)
    // A longer leg walks further with the same 보폭.
    expect(templateMotion(template, defaultValues(template), { leg: 0.6, scale: 48 }).travel).toBeGreaterThan(base.travel)
  })

  it('빠르기는 한 바퀴 시간, 컷 수는 4·6·8만, 튀는 높이는 공중 컷의 높이다', () => {
    const walk = templateById('humanoid-walk')!
    const slow = templateMotion(walk, { ...defaultValues(walk), speed: 1320, cuts: 8 }, DEFAULT_BASIS.humanoid)
    expect(slow.cuts).toHaveLength(8)
    expect(motionLength(slow.cuts)).toBe(1320)
    expect(clampValue(walk.values.find((v) => v.id === 'cuts')!, 7)).toBe(6)
    const run = templateById('humanoid-run')!
    const high = templateMotion(run, { ...defaultValues(run), bounce: 0.2 }, DEFAULT_BASIS.humanoid)
    expect(high.cuts.map((_, i) => cutPose(high, i)['root.y'] ?? 0)).toEqual([0, 0, 0.2, 0, 0, 0.2])
    const flat = templateMotion(run, { ...defaultValues(run), bounce: 0 }, DEFAULT_BASIS.humanoid)
    expect(flat.cuts.every((_, i) => !cutPose(flat, i)['root.y'])).toBe(true)
  })

  it('몸 오르내림은 내려앉는 컷의 무릎을 더 굽힌다', () => {
    const walk = templateById('humanoid-walk')!
    const base = templateMotion(walk, defaultValues(walk), DEFAULT_BASIS.humanoid)
    const bob = templateMotion(walk, { ...defaultValues(walk), bob: 2 }, DEFAULT_BASIS.humanoid)
    expect(cutPose(bob, 1)['leg_l_lo.bend']).toBeGreaterThan(cutPose(base, 1)['leg_l_lo.bend'] ?? 0)
    expect(cutPose(bob, 0)).toEqual(cutPose(base, 0))
  })

  it('키를 손으로 고치면 값을 따르지 않고, 값으로 다시 만들면 돌아온다', () => {
    const template = templateById('quadruped-run')!
    const doc = { ...templateMotion(template, { ...defaultValues(template), stride: 1.5 }, DEFAULT_BASIS.quadruped), name: '내 뛰기' }
    expect(followsValues(doc)).toBe(true)
    const edited = structuredClone(doc)
    edited.keys.c1.pose['neck.nod'] = 20
    expect(followsValues(edited)).toBe(false)
    const remade = remadeMotion(edited)!
    expect(remade.name).toBe('내 뛰기')
    expect(followsValues(remade)).toBe(true)
    expect(remade.keys).toEqual(doc.keys)
    // A motion made by hand has no values to follow.
    expect(followsValues(defaultMotions('quadruped')[1].doc)).toBe(false)
    expect(remadeMotion(defaultMotions('quadruped')[1].doc)).toBeNull()
  })

  it('캐릭터 모형의 다리 길이와 배율로 재고, 맞는 부위 수를 센다', () => {
    const image = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
    const fit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, image), body: { leg: 0.4 } }
    expect(basisOf(fit)).toEqual({ leg: 0.4, scale: fit.scale })
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(fit))
    expect(matchedParts(doc, fit)).toEqual({ match: 11, total: 11 })
    expect(matchedParts(doc, { template: 'quadruped', templateVersion: 1 }).match).toBe(0)
  })
})
