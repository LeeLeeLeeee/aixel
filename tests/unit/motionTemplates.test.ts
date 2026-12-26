import { describe, expect, it } from 'vitest'
import quadruped from '../../src/shared/bodies/quadruped.v1.json'
import { basicMotions } from '../../src/shared/basicMotions'
import { BODY_EXAMPLES, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { motionForBody } from '../../src/shared/bodyMotion'
import { parseLibraryDoc } from '../../src/core/mannequinLibrary'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { Vector3 } from 'three'
import { holdsArmIn } from '../../src/shared/heldArm'
import { posedModel } from '../../src/shared/mannequinModel'
import { blankImage, setPixel } from '../../src/core/png'
import { cutInAir, cutPose, defaultMotions, libraryDocProblem, motionLength, previewFit } from '../../src/shared/mannequinMotion'
import {
  basisOf, clampValue, defaultValues, followsValues, matchedParts, MOTION_TEMPLATES, remadeMotion, TEMPLATE_VERSION, templateById, templateMotion,
  templatesFor
} from '../../src/shared/motionTemplates'

const DEFAULT_BASIS = { humanoid: { leg: 0.48, scale: 48 }, quadruped: { leg: 0.55, scale: 48 } }

describe('동작 틀 (M11d-2)', () => {
  it.each([['humanoid-walk', 2], ['humanoid-run', 2], ['humanoid-attack', 3], ['quadruped-walk', 2], ['quadruped-walk', 3], ['quadruped-run', 3]] as const)('%s의 이전 판을 그대로 다시 만들 수 있다', (id, version) => {
    const old = templateById(id, version)!
    const current = templateById(id)!
    expect(old.version).toBe(version)
    expect(current.version).toBe(id === 'quadruped-run' ? 6 : id === 'quadruped-walk' ? 5 : 4)
    const basis = id.startsWith('humanoid') ? DEFAULT_BASIS.humanoid : DEFAULT_BASIS.quadruped
    const doc = templateMotion(old, defaultValues(old), basis)
    expect(followsValues(doc)).toBe(true)
    expect(doc.keys).not.toEqual(templateMotion(current, defaultValues(current), basis).keys)
  })

  it.each([
    ['humanoid-walk', 3, [120, 90, 120, 120, 90, 120], [100, 150, 80, 100, 150, 80]],
    ['humanoid-run', 3, [100, 80, 100, 100, 80, 100], [100, 50, 130, 100, 50, 130]],
    ['quadruped-walk', 4, [150, 150, 150, 150], [180, 120, 180, 120]],
    ['quadruped-run', 4, [100, 100, 100, 100], [70, 130, 70, 130]],
    ['humanoid-idle', 3, [400, 400, 400, 400], [500, 340, 540, 220]],
    ['quadruped-idle', 2, [400, 400, 400, 400], [500, 340, 540, 220]]
  ] as const)('%s의 새 박자와 저장한 판의 박자를 따로 재현한다', (id, version, before, after) => {
    const basis = id.startsWith('humanoid') ? DEFAULT_BASIS.humanoid : DEFAULT_BASIS.quadruped
    const old = templateById(id, version)!
    const current = templateById(id)!
    const saved = templateMotion(old, defaultValues(old), basis)
    const doc = templateMotion(current, defaultValues(current), basis)
    expect(remadeMotion(saved)).toEqual(saved)
    expect(saved.cuts.map(c => c.ms)).toEqual(before)
    expect(doc.cuts.map(c => c.ms)).toEqual(after)
    expect(doc.travel).toBe(saved.travel)
    if (id.endsWith('-idle')) return
    for (const cuts of [4, 6, 8]) {
      const cycle = templateMotion(current, { ...defaultValues(current), cuts, speed: 620 }, basis).cuts
      expect(motionLength(cycle)).toBe(620)
      const times = cycle.map(c => c.ms)
      expect(times.slice(0, times.length / 2)).toEqual(times.slice(times.length / 2))
    }
  })

  it('사람형과 네발에 걷기, 뛰기, 대기, 공격이 있고 사람형에는 맞기와 쓰러지기도 있으며, 다른 몸에는 없다 (W55b)', () => {
    expect(templatesFor({ template: 'humanoid', templateVersion: 1 }).map((t) => t.id)).toEqual(['humanoid-walk', 'humanoid-run', 'humanoid-idle', 'humanoid-attack', 'humanoid-hurt', 'humanoid-fall'])
    expect(templatesFor({ template: 'quadruped', templateVersion: 1 }).map((t) => t.id)).toEqual(['quadruped-walk', 'quadruped-run', 'quadruped-idle', 'quadruped-bite'])
    expect(templatesFor({ template: 'fish', templateVersion: 1 })).toEqual([])
  })

  it('네발에서 시작한 캐릭터 자기 몸 틀도 네발의 동작 틀을 쓰고, 동작은 그 몸으로 옮겨진다 (M12d 검토 1-6)', () => {
    const plan = readBodyPlan({ ...quadruped, id: 'own-mouse', version: 1, label: '생쥐 몸', from: { id: 'quadruped', version: 1 } }, '생쥐 몸')
    registerBodyPlans([plan])
    const fit = { ...initialFit({ template: 'own-mouse', templateVersion: 1 }, { azimuth: 90, elevation: 0 }, blankImage(64, 64)), scale: 48 }
    expect(templatesFor(fit).map((t) => t.id)).toEqual(['quadruped-walk', 'quadruped-run', 'quadruped-idle', 'quadruped-bite'])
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
      expect(doc.from).toEqual({ template: template.id, version: template.version, values: defaultValues(template), basis: DEFAULT_BASIS[template.plan as 'humanoid'] })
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
    const bob = templateMotion(walk, { ...defaultValues(walk), bob: 3 }, DEFAULT_BASIS.humanoid)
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

  it('네발과 용의 모아 뜸에서 등만 둥글게 하고 네 발의 자리와 박자, 이전 판은 보존한다', () => {
    const old = templateById('quadruped-run', 5)!
    const saved = templateMotion(old, defaultValues(old), DEFAULT_BASIS.quadruped)
    expect(templatesFor(saved).find(t => t.id === old.id)).toEqual(old)
    expect(saved.keys.c2.pose['chest.bend']).toBe(30)
    expect(remadeMotion(saved)).toEqual(saved)
    const dragon = BODY_EXAMPLES.find(e => e.id === 'dragon')!
    registerBodyPlans([readBodyPlan({ ...dragon.plan, id: 'run-dragon', version: 1 }, '용')])
    for (const ref of [{ template: 'quadruped', templateVersion: 2 }, { template: 'run-dragon', templateVersion: 1 }]) {
      const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
      const before = motionForBody(saved, fit)
      const doc = basicMotions(fit).find(m => m.name === '뛰기')!.doc
      expect(doc.cuts).toEqual(saved.cuts)
      expect(doc.travel).toBe(saved.travel)
      expect(parseLibraryDoc(JSON.parse(JSON.stringify(doc)), '뛰기')).toEqual(doc)
      expect(doc.keys.c2.pose).toMatchObject({ 'spine.curl': -30, 'chest.curl': 30 })
      for (const id of ['c1', 'c3', 'c4']) expect(doc.keys[id]).toEqual(before.keys[id])
      const a = posedModel(fit, before.keys.c2.pose).world
      const b = posedModel(fit, doc.keys.c2.pose).world
      for (const foot of ['fl_l_foot', 'fl_r_foot', 'hl_l_foot', 'hl_r_foot']) {
        a.get(foot)!.elements.forEach((n, i) => expect(b.get(foot)!.elements[i]).toBeCloseTo(n, 12))
      }
    }
  })

  it('네발 뛰기는 두 번 뜨고 튀는 높이를 따른다. 전 판으로 만든 뛰기는 그대로 다시 만든다', () => {
    const run = (version: number, bounce: number) => {
      const template = templateById('quadruped-run', version)!
      return templateMotion(template, { ...defaultValues(template), bounce }, DEFAULT_BASIS.quadruped)
    }
    const flying = (doc: ReturnType<typeof run>) => doc.cuts.map((_, i) => cutInAir(doc.cuts[i], cutPose(doc, i)))
    const gallop = run(4, 0.06)
    const fit = previewFit({ template: 'quadruped', templateVersion: 1 }, { azimuth: 270, elevation: 0 })
    const span = (i: number) => {
      const { world } = posedModel(fit, cutPose(gallop, i))
      const feet = ['fl_l', 'fl_r', 'hl_l', 'hl_r'].map(id => world.get(id + '_foot')!.elements[14])
      return Math.max(...feet) - Math.min(...feet)
    }
    expect(flying(gallop)).toEqual([false, true, false, true])
    expect(span(1)).toBeLessThan(0.25)
    expect(span(3)).toBeGreaterThan(1.6)
    expect(flying(run(3, 0.06))).toEqual([false, true, false, true])
    expect(cutPose(run(3, 0.2), 1)['root.y']).toBe(0.2)
    expect(flying(run(2, 0.06))).toEqual([false, false, false, false])
    expect(followsValues(run(2, 0.06))).toBe(true)
    expect(remadeMotion(run(2, 0.06))!.keys).toEqual(run(2, 0.06).keys)
  })

  it('캐릭터 모형의 다리 길이와 배율로 재고, 맞는 부위 수를 센다', () => {
    const image = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
    const fit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, image), body: { leg: 0.4 } }
    expect(basisOf(fit)).toEqual({ leg: 0.4, scale: fit.scale })
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(fit))
    expect(matchedParts(doc, fit)).toEqual({ match: 12, total: 12, missing: [] })
    const quad = previewFit({ template: 'quadruped', templateVersion: 1 }, fit.view)
    const cross = matchedParts(doc, quad)
    expect(cross).toMatchObject({ match: 1, total: 12 })
    expect(cross.missing).toHaveLength(cross.total - cross.match)
    expect(cross.missing).toContain('왼 위팔')
  })
})

describe('W55b 기본 대기와 공격', () => {
  const made = (id: string, values: Record<string, number> = {}) => {
    const template = templateById(id)!
    return templateMotion(template, { ...defaultValues(template), ...values }, DEFAULT_BASIS[template.plan as 'humanoid'])
  }
  const at = (doc: ReturnType<typeof made>, i: number, part: string) => {
    const fit = previewFit({ template: doc.template, templateVersion: doc.templateVersion }, { azimuth: 270, elevation: 0 }, { leg: DEFAULT_BASIS[doc.template as 'humanoid'].leg })
    return new Vector3().applyMatrix4(posedModel(fit, cutPose(doc, i)).world.get(part)!)
  }

  it('게임이 아는 이름(대기, 공격)으로 만들고, 대기는 반복하고 공격은 한 번 재생한다', () => {
    expect(['humanoid-idle', 'humanoid-attack', 'quadruped-idle', 'quadruped-bite'].map((id) => [made(id).name, made(id).loop]))
      .toEqual([['대기', true], ['공격', false], ['대기', true], ['공격', false]])
    expect(templateById('quadruped-bite')!.label).toBe('네발 공격 (물기)')
    for (const id of ['humanoid-idle', 'humanoid-attack', 'quadruped-idle', 'quadruped-bite']) {
      expect(made(id).travel).toBe(0)
      expect(made(id).cuts).toHaveLength(id === 'humanoid-attack' ? 5 : 4)
      expect(motionLength(made(id).cuts)).toBe(defaultValues(templateById(id)!).speed)
    }
  })

  it('대기와 네발 공격은 디딘 발이 그 자리에 있고, 대기는 몸이 셋째 컷에서 가장 낮다', () => {
    const human = ['foot_l', 'foot_r']
    const quad = ['fl_l_foot', 'fl_r_foot', 'hl_l_foot', 'hl_r_foot']
    for (const [id, feet] of [['quadruped-bite', quad]] as const) {
      const doc = made(id)
      for (const foot of feet) {
        const z = doc.cuts.map((_, i) => at(doc, i, foot).z)
        expect(Math.max(...z) - Math.min(...z)).toBeLessThan(0.01)
      }
    }
    for (const [id, feet, top] of [['humanoid-idle', human, 'pelvis'], ['quadruped-idle', quad, 'spine']] as const) {
      const doc = made(id)
      for (const foot of feet) {
        const z = doc.cuts.map((_, i) => at(doc, i, foot).z)
        expect(Math.max(...z) - Math.min(...z)).toBeLessThan(0.01)
      }
      const hip = doc.cuts.map((_, i) => at(doc, i, top).y)
      expect(hip[2]).toBeLessThan(hip[0] - 0.005)
      // 몸 오르내림 0: the body stays as high.
      const still = made(id, { bob: 0 })
      expect(Math.abs(at(still, 2, top).y - at(still, 0, top).y)).toBeLessThan(0.002)
    }
  })

  it('사람형 공격은 뒤로 힘을 모았다가 오른발을 크게 내디디며 팔을 앞으로 뻗고, 그 컷이 오른팔 타격이다 (W134)', () => {
    const doc = made('humanoid-attack')
    const z = (part: string) => doc.cuts.map((_, i) => at(doc, i, part).z)
    expect(doc.cuts.map((c) => c.label)).toEqual(['준비', '힘 모음', '내디뎌 침', '여운', '돌아옴'])
    expect(doc.hit).toEqual({ cutId: 'c3', chain: 'arm_r' })
    // The left foot never slides; the right one steps out for the blow and stays through 여운.
    expect(Math.max(...z('foot_l')) - Math.min(...z('foot_l'))).toBeLessThan(0.01)
    expect(z('foot_r')[2] - z('foot_r')[0]).toBeGreaterThan(0.15)
    expect(z('foot_r')[3]).toBeCloseTo(z('foot_r')[2], 2)
    // The weight goes back, then forward; the hand reaches furthest ahead on the 타격, with the arm straight.
    expect(z('pelvis')[1]).toBeLessThan(z('pelvis')[0])
    expect(z('pelvis')[2]).toBeGreaterThan(z('pelvis')[0])
    expect(Math.max(...z('hand_r'))).toBe(z('hand_r')[2])
    expect(z('hand_r')[1]).toBeLessThan(z('arm_r_up')[1])
    // What the hand holds follows the forearm: it points back in 힘 모음 and ahead on the 타격.
    expect(z('hand_r')[1]).toBeLessThan(z('arm_r_lo')[1])
    expect(z('hand_r')[2]).toBeGreaterThan(z('arm_r_lo')[2])
    expect(cutPose(doc, 2)['arm_r_lo.bend'] ?? 0).toBe(0)
    const short = made('humanoid-attack', { step: 0 })
    expect(at(short, 2, 'foot_r').z).toBeLessThan(z('foot_r')[2])
    // 닿는 컷이 가장 짧고 여운은 그보다 길다.
    const ms = doc.cuts.map((c) => c.ms)
    expect(Math.min(...ms)).toBe(ms[2])
    expect(ms[3]).toBeGreaterThan(ms[2])
  })

  it('2판 공격으로 만든 동작은 그대로 값을 따르고 다시 만들어도 같다 (W134)', () => {
    const template = templateById('humanoid-attack', 2)!
    expect(templatesFor({ template: 'humanoid', templateVersion: 1 })).not.toContain(template)
    expect(templateById('humanoid-attack')!.version).toBe(4)
    // As W131's library saved it.
    const doc = templateMotion(template, { speed: 520, raise: 150, depth: 70, lean: 12 }, { leg: 0.48, scale: 52.5 })
    expect(doc.cuts).toEqual([
      { id: 'c1', label: '준비', ms: 120 }, { id: 'c2', label: '들어 올림', ms: 140 }, { id: 'c3', label: '내려 벰', ms: 80 }, { id: 'c4', label: '돌아옴', ms: 180 }
    ])
    expect(doc.keys.c3.pose).toEqual({
      'arm_r_up.raise': 20, 'arm_r_up.spread': 15, 'arm_r_lo.bend': 10, 'hand_r.bend': 20, 'torso.bend': 12, 'torso.twist': 15, 'arm_l_up.raise': -15,
      'leg_l_up.raise': 17.5, 'leg_l_lo.bend': 36.7, 'foot_l.bend': 19.2, 'leg_r_up.raise': 17.5, 'leg_r_lo.bend': 36.7, 'foot_r.bend': 19.2
    })
    expect(doc.hit).toEqual({ cutId: 'c3', chain: 'arm_r' })
    expect(followsValues(doc)).toBe(true)
    expect(remadeMotion(doc)).toEqual(doc)
  })

  it('네발 공격(물기)은 웅크렸다가 목을 숙여 물고, 머리 사슬이 없어 타격은 비운다', () => {
    const doc = made('quadruped-bite', { reach: 40 })
    expect(cutPose(doc, 2)['neck.nod']).toBe(40)
    expect(at(doc, 0, 'spine').y).toBeLessThan(at(doc, 3, 'spine').y - 0.005)
    expect(doc.hit).toBeNull()
  })

  it('대기에서는 들고 있는 팔을 그린 자세 그대로 두고, 공격에서는 움직인다', () => {
    expect(holdsArmIn(made('humanoid-idle'))).toBe(true)
    expect(holdsArmIn(made('humanoid-attack'))).toBe(false)
    expect(holdsArmIn(made('humanoid-walk'))).toBe(true)
  })

  it('대기의 컷 수는 1 · 2 · 4이고 기본 4라 컷 수 없이 만든 옛 대기는 그대로 다시 만들어진다 (B9)', () => {
    expect(TEMPLATE_VERSION).toBe(2)
    for (const id of ['humanoid-idle', 'quadruped-idle']) {
      const template = templateById(id)!
      expect(template.values.find((v) => v.id === 'cuts')).toMatchObject({ value: 4, choices: [1, 2, 4] })
      const old = made(id)
      const { cuts: _, ...values } = old.from!.values
      const before = { ...old, from: { ...old.from!, values } }
      const again = remadeMotion(before)!
      expect([again.cuts, again.keys, again.loop, again.travel, again.hit]).toEqual([old.cuts, old.keys, old.loop, old.travel, old.hit])
      expect(followsValues(before)).toBe(true)

      // 서 있기: a copy of 대기 at 1 cut, one key that repeats and stands still for the whole speed.
      const one = made(id, { cuts: 1 })
      expect(one.cuts).toEqual([{ id: 'c1', label: '대기 1/1', ms: defaultValues(template).speed }])
      expect(Object.keys(one.keys)).toEqual(['c1'])
      expect(one.loop).toBe(true)
      expect(one.keys.c1.pose['torso.bend'] ?? one.keys.c1.pose['neck.nod'] ?? 0).toBe(0)
      expect(made(id, { cuts: 2 }).cuts.map((c) => c.label)).toEqual(['대기 1/2', '대기 2/2'])
      expect(made(id, { cuts: 3 }).cuts).toHaveLength(2)
    }
  })

  it('네발 대기의 꼬리는 옆모습에서 보이게 위아래로도 흔든다', () => {
    const doc = made('quadruped-idle')
    const raise = doc.cuts.map((_, i) => cutPose(doc, i)['tail_1.raise'] ?? 0)
    expect(Math.max(...raise) - Math.min(...raise)).toBeGreaterThanOrEqual(20)
  })
})
