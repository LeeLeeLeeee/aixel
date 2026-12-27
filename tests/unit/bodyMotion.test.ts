import { describe, expect, it } from 'vitest'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelPlan } from '../../src/core/methods/pixel/modelPose'
import { shortPose } from '../../src/core/stages/shortShapes'
import { modelMotionNotes } from '../../src/core/stages/motions'
import { blankImage } from '../../src/core/png'
import { keptPose, motionFit, motionForBody, motionMatch, motionPose, rootCellsPerUnit, wheelRadius } from '../../src/shared/bodyMotion'
import { bodyDefaultsFor, bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { bodyPlanFor, builtInBodyPlanSource, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { editStructure, type BodyPlanStructureEdit } from '../../src/shared/bodyPlanEdit'
import { cutPose, defaultMotions, plantedParts, previewFit } from '../../src/shared/mannequinMotion'
import vehicle from '../../src/shared/bodies/vehicle.v1.json'
import fish from '../../src/shared/bodies/fish.v1.json'
import seal from '../../src/shared/bodies/examples/seal.json'
import { partLowest, posedModel } from '../../src/shared/mannequinModel'
import { resolvePose } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import type { ModelSource } from '../../src/shared/motions'

function builtInMotion(id: string): MotionDoc {
  return bodyMotionDefaults([{
    id, label: id, version: 1, builtIn: true, problem: null, from: null, parts: 0,
    confirmed: { label: id, parts: 0 }, broken: []
  }]).at(-1)!.doc
}

function modelFit(template: string, azimuth: number) {
  return { ...initialFit({ template, templateVersion: 1 }, { azimuth, elevation: 0 }, blankImage(96, 96)),
    ground: { x: 48, y: 72 }, scale: 42 }
}

function project(fit: ReturnType<typeof modelFit>, motion: MotionDoc, cutOffset?: number) {
  const skeleton = skeletonFromModel(fit, 'custom', guideImage(fit, fit.rest, 96, 96, { joints: false }))
  return modelPlan(fit, motion, { skeleton, parts: skeleton.bones.map(({ id, parent }) => ({ id, parent })) }, cutOffset)
}

describe('M50 기본 동작이 모형 자세를 지킵니다', () => {
  it('팔 벌리기로 시작한 사람형의 그림용 축만 내리고 다리 벌림과 동작 키는 보존한다', () => {
    const walk = defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc
    const fit = { ...modelFit('humanoid', 270), rest: { 'arm_l_up.spread': 71, 'arm_r_up.spread': 103, 'leg_l_up.spread': 8 } }
    const armsOut = motionFit(fit, 't')
    expect(armsOut.rest).toEqual(fit.rest)
    expect(motionFit(fit, { base: 't', angles: fit.rest })).toEqual(armsOut)
    const [first, second] = Object.keys(walk.keys)
    const keys = { ...walk.keys, [first]: { ...walk.keys[first], pose: { ...walk.keys[first].pose, 'arm_l_up.spread': 45 } } }
    const out = motionForBody({ ...walk, keys }, armsOut)
    expect(out.keys[first].pose).toMatchObject({ 'arm_l_up.spread': 45, 'arm_r_up.spread': 0, 'leg_l_up.spread': 8 })
    expect(out.keys[second].pose['arm_l_up.spread']).toBeUndefined()
    expect(motionFit(fit, 'down')).toBe(fit)
    const asymmetric = { ...fit, rest: { ...fit.rest, 'arm_r_up.spread': 30 } }
    const draggedDown = motionFit(asymmetric, { base: 'down', angles: asymmetric.rest })
    expect(draggedDown.rest).toEqual(asymmetric.rest)
    const walking = motionForBody(walk, draggedDown)
    walking.cuts.forEach((_, i) => {
      expect(cutPose(walking, i)['arm_l_up.spread'] ?? 0).toBe(0)
      expect(cutPose(walking, i)['arm_r_up.spread']).toBe(30)
    })
    expect(motionFit(fit, { description: '횃불을 든다' })).toBe(fit)
    const four = modelFit('quadruped', 270)
    expect(motionFit(four, 't')).toBe(four)
  })

  it('팔을 옆으로 30° 벌린 사람형 모형에 기본 걷기를 지으면 모든 컷의 팔 옆 벌림이 30°이고, 다리 들기는 걷기 키 값 그대로입니다', () => {
    const walk = defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc
    const used = new Set(Object.values(walk.keys).flatMap(({ pose }) => Object.keys(pose)))
    expect(used.has('arm_r_up.spread')).toBe(false)
    const fit = { ...modelFit('humanoid', 270), rest: { 'arm_r_up.spread': 30, 'leg_l_up.raise': 10 } }
    const out = motionForBody(walk, fit)
    walk.cuts.forEach((_, i) => {
      const pose = cutPose(out, i)
      expect(pose['arm_r_up.spread']).toBe(30)
      expect(pose['leg_l_up.raise'] ?? 0).toBe(cutPose(walk, i)['leg_l_up.raise'] ?? 0)
    })
  })
})

describe('물개 기어가기', () => {
  const body = readBodyPlan({ ...seal, id: 'motion2-seal', version: 1 }, '물개')
  registerBodyPlans([body])
  const crawl = bodyDefaultsFor({ template: body.id, templateVersion: 1 }).find(({ doc }) => doc.name === '기어가기')!.doc
  const fit = modelFit(body.id, 270)

  it('앞 지느러미를 번갈아 움직이며 모든 컷에서 배가 바닥에 닿는다', () => {
    const belly = ['body_1', 'body_2', 'body_3']
    crawl.cuts.forEach((_, i) => {
      const model = posedModel(fit, motionPose(fit, crawl, i), 'floor')
      expect(Math.min(...belly.map((part) => partLowest(model, part)!))).toBeCloseTo(0, 2)
      const left = partLowest(model, 'flip_l_lo')!
      const right = partLowest(model, 'flip_r_lo')!
      expect(left <= 0.02).toBe(i === 0)
      expect(right <= 0.02).toBe(i === 2)
    })
  })

  it('제자리 동작은 모형 디딤 이동 알림을 붙이지 않는다', () => {
    const pull = {
      ...crawl, travel: 0, loop: false,
      cuts: crawl.cuts.slice(0, 2),
      keys: {
        c1: { ease: 'step' as const, pose: { 'flip_l_up.raise': 34, 'flip_r_up.raise': 34, 'flip_l_lo.bend': -32, 'flip_r_lo.bend': -32 } },
        c2: { ease: 'step' as const, pose: { 'flip_l_up.raise': -28, 'flip_r_up.raise': -28, 'flip_l_lo.bend': 24, 'flip_r_lo.bend': 24 } }
      }
    }
    const notes = (motion: MotionDoc) => project(fit, motion).notes.join(' ')
    expect(notes({ ...pull, travel: 0.35 })).toContain('모형의 디딤 부위는 컷마다')
    expect(notes(pull)).not.toContain('모형의 디딤 부위는 컷마다')
  })

  it('저장된 제자리 동작의 디딤 이동 알림도 숨기고, 사람형에는 그대로 보인다', () => {
    const travelNote = '모형의 디딘 발은 컷마다 4.2칸 움직입니다'
    const otherNote = '다른 모형 알림'
    const model: ModelSource = {
      motionId: 'crawl', version: 1, hash: 'motion',
      mannequin: { assetId: 'seal', stageId: 'mannequin', version: 1, hash: 'fit' },
      cutIds: [], cutNotes: {}, notes: [travelNote, otherNote]
    }
    expect(modelMotionNotes(model, body, 0)).toEqual([otherNote])
    expect(modelMotionNotes(model, body, 4)).toHaveLength(2)
    expect(modelMotionNotes(model, bodyPlanFor({ template: 'humanoid', templateVersion: 1 }), 0)).toEqual(model.notes)
  })
})

describe('몸에 맞는 기본 동작', () => {
  it('같은 틀의 동작: 동작이 움직이지 않는 관절만 캐릭터 기준 자세를 깔고, 움직이는 관절의 빈 값은 0 (M12d 검토 1-3)', () => {
    const fishMotion = builtInMotion('fish')
    // M50: the app's own plans read the rest pose the same way as a plan of the person's own.
    const builtIn = motionForBody(fishMotion, { ...modelFit(fishMotion.template, 270), rest: { 'tail.unmoved': 7 } })
    for (const [id, key] of Object.entries(builtIn.keys)) expect(key.pose).toEqual({ 'tail.unmoved': 7, ...fishMotion.keys[id].pose })
    registerBodyPlans([readBodyPlan({ ...fish, id: 'own-fish', version: fishMotion.templateVersion }, '내 물고기')])
    const source = { ...fishMotion, template: 'own-fish' }
    const moved = new Set(Object.values(source.keys).flatMap(({ pose }) => Object.keys(pose)))
    const used = [...moved][0]
    const fit = { ...modelFit(source.template, 270), rest: { [used]: 12, 'tail.unmoved': 7 } }
    expect(moved.has('tail.unmoved')).toBe(false)
    const out = motionForBody(source, fit)
    for (const [id, key] of Object.entries(out.keys)) {
      expect(key.pose).toEqual({ 'tail.unmoved': 7, ...source.keys[id].pose })
    }
    expect(motionForBody(source, { ...fit, rest: { [used]: 12 } })).toBe(source)
  })

  it('다른 틀의 같은 부위와 축만 옮기고, 빠진 각도는 기준 자세를 유지한다', () => {
    const target = readBodyPlan({ ...fish, id: 'motion-compatibility-fish' }, '시험 물고기')
    const body = target.parts.find(({ id }) => id === 'body_2')!
    body.angles.find(({ name }) => name === 'bend')!.sign *= -1
    registerBodyPlans([target])
    const fit = { ...modelFit(target.id, 270), rest: { 'body_2.bend': 12, 'body_3.side': -9 } }
    const source = builtInMotion('fish')
    source.keys = { c1: { ...source.keys.c1, pose: { 'body_2.bend': 18, 'body_2.side': 5 } } }
    expect(motionMatch(source, fit)).toMatchObject({ problem: null, matched: 1, total: 1 })
    expect(motionForBody(source, fit).keys.c1.pose).toEqual({ 'body_2.bend': 12, 'body_2.side': 5, 'body_3.side': -9 })
    expect(motionMatch(source, modelFit('vehicle', 270)).problem).toContain('사슬 몸이 없습니다')
  })

  it('맞는 부위가 하나도 없는 동작은 막고, 일부가 맞거나 몸만 움직이면 옮긴다', () => {
    const fit = modelFit('quadruped', 270)
    const wave: MotionDoc = {
      kind: 'motion', name: '손 흔들어 인사', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '인사', ms: 100 }], loop: false, travel: 0, hit: null,
      keys: { c1: { ease: 'step', pose: { 'arm_l_up.raise': 45, 'arm_l_lo.bend': 90, 'hand_l.tilt': 15 } } }
    }
    expect(motionMatch(wave, fit)).toMatchObject({ matched: 0, total: 3, problem: '이 캐릭터에는 이 동작과 맞는 부위가 없습니다.' })
    expect(() => motionForBody(wave, fit)).toThrow('이 캐릭터에는 이 동작과 맞는 부위가 없습니다.')
    const partial = { ...wave, keys: { c1: { ...wave.keys.c1, pose: { 'neck.nod': 10, 'head.nod': 15, 'arm_l_up.raise': 45 } } } }
    expect(motionMatch(partial, fit)).toMatchObject({ matched: 2, total: 3, problem: null })
    const rootOnly = { ...wave, keys: { c1: { ...wave.keys.c1, pose: { 'root.y': 0.1 } } } }
    expect(motionMatch(rootOnly, fit)).toMatchObject({ matched: 0, total: 0, problem: null })
  })

  it('물결은 컷 시각과 마디에 따라 달라지고, 바닥 없는 계획은 물고기를 받치거나 잠그지 않는다', () => {
    const fit = modelFit('fish', 270)
    const swim = builtInMotion('fish')
    const a = motionPose(fit, swim, 0)
    const b = motionPose(fit, swim, 1)
    const height = (i: number, part: string) => posedModel(fit, motionPose(fit, swim, i), 'none').world.get(part)!.elements[13]
    expect(height(1, 'head')).toBeGreaterThan(height(4, 'head'))
    expect(height(1, 'tail_fin')).toBeLessThan(height(4, 'tail_fin') - 0.2)
    expect(a['body_1.side']).toBe(0)
    expect(a['body_2.side']).not.toBe(0)
    expect(b['body_1.side']).not.toBe(0)
    const plan = project(fit, swim)
    expect(plan.ground).toBe('none')
    expect(plan.support).toBeUndefined()
    expect(plan.cuts.every(({ standing, free }) => !standing.length && !free.length)).toBe(true)
    expect(partLowest(posedModel(fit, { ...a, 'root.y': 0.3 }, 'none'), 'body_1')! -
      partLowest(posedModel(fit, a, 'none'), 'body_1')!).toBeCloseTo(0.25)
  })

  it('다른 판의 같은 조절값을 옮기고 물결과 합친 각도를 마지막에 자른다', () => {
    const id = 'test-fish-control'
    const v1 = readBodyPlan({ ...fish, id }, id)
    const key = 'body_2.side'
    const control = { id: 'curl', label: '말기', min: 0, max: 1, at: { [key]: 20 } }
    const v2 = { ...v1, version: 2, controls: [control] }
    const v3 = { ...v2, version: 3, controls: [{ ...control, at: { [key]: 25 } }] }
    registerBodyPlans([{ ...v1, controls: [control] }, v2, v3])
    const fit = { ...modelFit(id, 270), templateVersion: 2, rest: { '@curl': 1 } }
    const min = v2.parts.find(({ id }) => id === 'body_2')!.angles.find(({ name }) => name === 'side')!.min
    const swim = { ...builtInMotion('fish'), template: id }
    swim.keys = { c1: { ...swim.keys.c1, pose: { [key]: min, '@curl': 1 } } }
    swim.waves = swim.waves?.map(wave => ({ ...wave, amplitude: 15 }))
    const match = motionMatch(swim, fit)
    expect(match).toMatchObject({ problem: null, matched: 1, total: 1, omitted: [] })
    expect(motionMatch(swim, { ...fit, templateVersion: 3 }).omitted).toEqual(['말기'])
    const raw = motionPose(fit, motionForBody(swim, fit, match), 0)
    expect(raw[key]).toBeLessThan(min)
    const resolved = resolvePose(v2, raw)
    expect(resolved[key]).toBeCloseTo(raw[key] + 20)
    const withControl = posedModel(fit, raw, 'none')
    const withAngles = posedModel({ ...fit, rest: resolvePose(v2, fit.rest) }, resolved, 'none')
    expect(withControl.world.get('body_2')?.elements).toEqual(withAngles.world.get('body_2')?.elements)
  })

  it('몸에 가렸던 날개 막은 드러나는 컷에만 새 모양을 붙인다', () => {
    const id = 'test-reveal-wing'
    const origin = { x: 0, y: 0, z: 0 }
    const part = { kind: 'fixed', joint: origin, tip: { ...origin, z: 0.15 } }
    registerBodyPlans([readBodyPlan({ kind: 'body', geometry: 'parts', id, label: '날개', version: 1,
      ground: 'none', body: [], chains: [], contacts: [], parts: [
        { ...part, id: 'torso', label: '몸통', parent: null, shapes: [{ kind: 'sphere', center: origin, r: 0.5 }] },
        { ...part, id: 'wing', label: '날개 뼈', parent: 'torso', move: 1, shapes: [{ kind: 'sphere', center: origin, r: 0.05 }] },
        { ...part, id: 'web', label: '날개 막', parent: 'wing', shapes: [{ kind: 'flat', thick: 0.02,
          points: [origin, { ...origin, x: 0.25 }, { ...origin, z: 0.25 }] }] }
      ] }, id)])
    const fit = { ...modelFit(id, 135), view: { azimuth: 135, elevation: 25 } }
    const motion = { ...builtInMotion('fish'), template: id, waves: [], requires: [],
      cuts: [{ id: 'c1', label: '접힘', ms: 100 }, { id: 'c2', label: '펼침', ms: 100 }],
      keys: { c1: { pose: {}, ease: 'step' }, c2: { pose: { 'wing.y': 0.75 }, ease: 'step' } } } satisfies MotionDoc
    const canvas = { width: 96, height: 96 }
    const skeleton = skeletonFromModel(fit, 'custom', guideImage(fit, fit.rest, canvas.width, canvas.height, { joints: false }))
    const parts = skeleton.bones.filter(({ id }) => id !== 'web').map(({ id, parent }) => ({ id, parent }))
    const plan = modelPlan(fit, motion, { skeleton, canvas, parts })
    const group = plan.shapes.find(({ reveal }) => reveal?.modelPart === 'web')!
    expect(group).toMatchObject({ bone: 'wing', part: 'web', cutIds: ['c2'], reveal: { parent: 'wing' } })
    const shape = { id: 'web.reveal', partId: 'web', name: '날개 막', image: { hash: 'test', ext: 'png' } }
    const attachments = plan.cuts.map(({ pose }, index) => shortPose(skeleton, parts as never, pose,
      group.cutIds.includes(motion.cuts[index].id) ? [{ group, shape }] : []).pose.attach.web)
    expect(attachments).toEqual([undefined, shape.id])
  })

  it.each([0, 2, 3] as const)('무늬 %i장: 옆모습에서만 무늬를 바꾸고 바퀴 뼈는 돌리지 않는다', (phases) => {
    const id = `test-vehicle-${phases}`
    registerBodyPlans([readBodyPlan({ ...vehicle, id, chains: vehicle.chains.map((chain) => chain.kind === 'wheel' ? { ...chain, phases } : chain) }, id)])
    const fit = modelFit(id, 270)
    const roll = builtInMotion(id)
    const wheel = 'wheel_l_f'
    roll.travel = wheelRadius(fit).get(wheel)! * (2 * Math.PI / 4 / Math.max(1, phases))
    const plan = project(fit, roll)
    expect(plan.ground).toBe('floor')
    expect(plan.slide).toEqual(expect.arrayContaining([wheel]))
    expect(plan.support).toEqual(plan.slide)
    expect(plan.cuts.every(({ pose }) => pose.rot[wheel] === undefined)).toBe(true)
    expect(new Set(plan.shapes.flatMap(({ wheel: shape }) => shape ? [shape.phase] : []))).toEqual(new Set(phases === 0 ? [] : phases === 2 ? [1] : [1, 2]))
    for (const group of plan.shapes.filter(({ wheel }) => !!wheel)) {
      for (const cutId of group.cutIds) {
        const index = roll.cuts.findIndex(({ id }) => id === cutId)
        expect(plan.cuts[index].cut.wheelPatterns?.[group.part]).toBe(group.wheel?.phase)
      }
    }
    expect(project(modelFit(id, 90), roll).shapes.some(({ wheel }) => !!wheel)).toBe(phases > 0)
    expect(project(modelFit(id, 315), roll).shapes.some(({ wheel }) => !!wheel)).toBe(false)
    expect(plan.cuts[3].pose.move.chassis?.y).toBe(-1)
    // Not the first cut's height: drawn alike, the two would stop the loop for a cut.
    expect(plan.cuts.at(-1)?.pose.move.chassis?.y).toBe(-1)
    const bigger = { ...fit, scale: 70, view: { azimuth: 315, elevation: 30 } }
    expect(project(bigger, roll).cuts[3].pose.move.chassis?.y).toBe(-1)
    expect(motionPose(fit, roll, 1)[`${wheel}.spin`]).toBeGreaterThan(0)
    expect(motionPose(fit, roll, 1, undefined, false)[`${wheel}.spin`]).toBe(0)
    const selected = roll.cuts[1]
    const one: MotionDoc = { ...roll, cuts: [selected], loop: false, rootYCells: undefined,
      keys: { [selected.id]: { pose: motionPose(fit, roll, 1, undefined, false), ease: 'step' } } }
    expect(project(fit, one, 1).cuts[0].cut.wheelPatterns).toEqual(plan.cuts[1].cut.wheelPatterns)
    if (phases) {
      roll.keys.c2 = { ease: 'step', pose: { [`${wheel}.steer`]: 45 } }
      const shapes = project(fit, roll).shapes.filter((group) => group.bone === wheel && group.cutIds.includes('c2'))
      expect(shapes).toHaveLength(1)
      expect(shapes[0].wheel).toBeUndefined()
    }
  })
})

describe('다리 많은 몸의 기본 걷기 (M12d 설계 9-4)', () => {
  it('네발에 가운데 다리 한 쌍을 더한 여섯 다리 몸: 걷기가 생기고, 컷마다 디딘 발이 셋 이상이며 세 발씩 두 무리가 번갈아 딛는다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    const edits: BodyPlanStructureEdit[] = [
      { type: 'addPart', part: { parent: 'spine', id: 'ml_l_up', label: '가운데다리 위', shape: 'capsule', kind: 'ball', length: 0.22, thick: 0.05, way: 'down', attach: 0.5, pair: true, bind: null } },
      { type: 'addPart', part: { parent: 'ml_l_up', id: 'ml_l_lo', label: '가운데다리 아래', shape: 'capsule', kind: 'bend', length: 0.22, thick: 0.04, way: 'down', attach: 1, pair: true, bind: null } },
      { type: 'chain', chain: { kind: 'limb', name: 'ml_l', parts: ['ml_l_up', 'ml_l_lo'], web: [], spread: 'even', pair: true } },
      { type: 'contact', part: 'ml_l_lo', way: 'plant' }
    ]
    for (const e of edits) doc = editStructure(doc, e).document
    const plan = readBodyPlan({ ...doc, id: 'six-legs', version: 1, label: '여섯 다리' }, '여섯 다리')
    registerBodyPlans([plan])
    const [walk] = bodyMotionDefaults([{ id: 'six-legs', label: '여섯 다리', version: 1, builtIn: false, problem: null, from: null, parts: 0,
      confirmed: { label: '여섯 다리', parts: 0 }, broken: [] }]).filter(({ id }) => id.startsWith('six-legs'))
    expect(walk.doc.name).toBe('걷기')
    expect(walk.doc.requires).toHaveLength(6)
    const fit = previewFit({ template: 'six-legs', templateVersion: 1 }, { azimuth: 270, elevation: 0 })
    const planted = walk.doc.cuts.map(({ id }) => plantedParts(fit, walk.doc.keys[id].pose).sort())
    for (const feet of planted) expect(feet.length).toBeGreaterThanOrEqual(3)
    // The two groups: each side's front and back legs with the other side's middle leg.
    expect(planted.map((feet) => feet.join())).toEqual(expect.arrayContaining(['fl_l_foot,hl_l_foot,ml_r_lo', 'fl_r_foot,hl_r_foot,ml_l_lo']))
  })
})

// M23 fix: a handle drag saves only what it moved, back in the key's own units (cells for a rootYCells height).
describe('keptPose', () => {
  const fit = previewFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: 270, elevation: 0 })
  const perUnit = rootCellsPerUnit(fit)
  const motion: MotionDoc = {
    kind: 'motion', name: 't', template: 'humanoid', templateVersion: 1, cuts: [{ id: 'c1', label: '1', ms: 100 }],
    keys: { c1: { pose: { 'root.y': 1.5, 'leg_l_lo.bend': 30 }, ease: 'linear' } }, loop: false, rootYCells: true, travel: 0, hit: null
  }
  const kept = motion.keys.c1.pose
  const shown = motionPose(fit, motion, 0)
  const root = ['root.x', 'root.y', 'root.z']
  const r3 = (n: number) => Math.round(n * 1000) / 1000

  it('keeps an axis the drag did not move, even after the handles rounded it, and leaves absent ones absent', () => {
    expect(shown['root.y']).toBeCloseTo(1.5 / perUnit)
    const moved = { ...shown, 'root.x': 0.2, 'root.y': r3(shown['root.y']), 'root.z': 0 }
    expect(keptPose(kept, shown, moved, root, perUnit)).toEqual({ pose: { 'root.y': 1.5, 'leg_l_lo.bend': 30, 'root.x': 0.2 }, stopped: false })
  })

  it('turns a moved height into cells once, within the key\'s 0–2 cells', () => {
    const up = (by: number) => keptPose(kept, shown, { ...shown, 'root.y': shown['root.y'] + by }, root, perUnit)
    expect(up(0.2 / perUnit).pose['root.y']).toBeCloseTo(1.7, 3)
    expect(up(0.2 / perUnit).stopped).toBe(false)
    expect(up(0.1)).toEqual({ pose: { 'root.y': 2, 'leg_l_lo.bend': 30 }, stopped: true })
    expect(keptPose({}, {}, { 'root.y': 0.5 / perUnit }, root, perUnit).pose).toEqual({ 'root.y': 0.5 })
  })

  it('leaves automatic angles out of the key and moves a waved value by the turn only', () => {
    const screen = { 'body_2.side': -14.9, 'root.x': 0 }
    expect(keptPose({}, screen, { ...screen, 'root.x': 0.2 }, root, null).pose).toEqual({ 'root.x': 0.2 })
    expect(keptPose({ 'body_2.side': 5 }, { 'body_2.side': -9.9 }, { 'body_2.side': 0 }, ['body_2.side'], null).pose).toEqual({ 'body_2.side': 14.9 })
  })

  it('saves a motion without automatic values as the handles gave it', () => {
    expect(keptPose({ 'root.y': 0.2 }, { 'root.y': 0.2 }, { 'root.x': 0.216, 'root.y': 0.292, 'root.z': 0.181 }, root, null).pose)
      .toEqual({ 'root.x': 0.216, 'root.y': 0.292, 'root.z': 0.181 })
    expect(keptPose({ 'arm_l_up.x': 0.03 }, { 'arm_l_up.x': 0.03 }, {}, ['arm_l_up.x', 'arm_l_up.y', 'arm_l_up.z'], null).pose).toEqual({})
  })
})

describe('기어가는 몸', () => {
  const crawl = builtInMotion('crawler')
  const fit = modelFit('crawler', 270)

  it('앞을 뻗고 가운데를 들고 뒤를 당기며, 등 짐은 한 컷 뒤에 솟는다', () => {
    expect(crawl.name).toBe('기어가기')
    const models = crawl.cuts.map((_, i) => posedModel(fit, motionPose(fit, crawl, i), 'floor'))
    const peak = (id: string, axis: number) => {
      const values = models.map((model) => model.world.get(id)!.elements[axis])
      return values.indexOf(Math.max(...values))
    }
    expect(peak('belly_front', 14)).toBeLessThan(peak('belly_mid', 13))
    expect(peak('belly_mid', 13)).toBeLessThan(peak('belly_back', 14))
    expect(peak('pack', 13)).toBe(peak('belly_mid', 13) + 1)
    for (const model of models) {
      expect(partLowest(model, 'belly_front')).toBeCloseTo(0)
      expect(partLowest(model, 'belly_back')).toBeCloseTo(0)
    }
  })

  it('등 짐을 떼어도 나머지 부위로 기어간다', () => {
    const { document } = editStructure(builtInBodyPlanSource('crawler', 1)!, { type: 'removePart', part: 'pack', children: false })
    const bare = readBodyPlan({ ...document, id: 'bare-crawler' }, '민몸')
    expect(bare.body.some(({ id }) => id === 'load')).toBe(false)
    registerBodyPlans([bare])
    const bareCrawl = builtInMotion(bare.id)
    expect(bareCrawl.cuts).toEqual(crawl.cuts)
    expect(cutPose(bareCrawl, 4)).not.toHaveProperty(['pack.y'])
    expect(cutPose(bareCrawl, 4)['belly_front.y']).toBe(-0.1)
  })
})
