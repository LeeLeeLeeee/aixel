import { describe, expect, it } from 'vitest'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelPlan } from '../../src/core/methods/pixel/modelPose'
import { blankImage } from '../../src/core/png'
import { motionForBody, motionMatch, motionPose, wheelRadius } from '../../src/shared/bodyMotion'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import vehicle from '../../src/shared/bodies/vehicle.v1.json'
import fish from '../../src/shared/bodies/fish.v1.json'
import { partLowest, posedModel } from '../../src/shared/mannequinModel'
import type { MotionDoc } from '../../src/shared/mannequinMotion'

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

function project(fit: ReturnType<typeof modelFit>, motion: MotionDoc) {
  const skeleton = skeletonFromModel(fit, 'custom', guideImage(fit, fit.rest, 96, 96, { joints: false }))
  return modelPlan(fit, motion, { skeleton, parts: skeleton.bones.map(({ id, parent }) => ({ id, parent })) })
}

describe('몸에 맞는 기본 동작', () => {
  it('다른 틀의 같은 부위와 축만 옮기고, 빠진 각도는 기준 자세를 유지한다', () => {
    const target = readBodyPlan({ ...fish, id: 'motion-compatibility-fish' }, '시험 물고기')
    const body = target.parts.find(({ id }) => id === 'body_2')!
    body.angles.find(({ name }) => name === 'bend')!.sign *= -1
    registerBodyPlans([target])
    const fit = { ...modelFit(target.id, 270), rest: { 'body_2.bend': 12, 'body_3.side': -9 } }
    const source = builtInMotion('fish')
    source.keys.c1.pose = { 'body_2.bend': 18, 'body_2.side': 5 }
    expect(motionMatch(source, fit)).toMatchObject({ problem: null, matched: 1, total: 1 })
    expect(motionForBody(source, fit).keys.c1.pose).toEqual({ 'body_2.bend': 12, 'body_2.side': 5, 'body_3.side': -9 })
    expect(motionMatch(source, modelFit('vehicle', 270)).problem).toContain('사슬 body')
  })

  it('물결은 컷 시각과 마디에 따라 달라지고, 바닥 없는 계획은 물고기를 받치거나 잠그지 않는다', () => {
    const fit = modelFit('fish', 270)
    const swim = builtInMotion('fish')
    const a = motionPose(fit, swim, 0)
    const b = motionPose(fit, swim, 1)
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
    expect(project(modelFit(id, 90), roll).shapes.some(({ wheel }) => !!wheel)).toBe(phases > 0)
    expect(project(modelFit(id, 315), roll).shapes.some(({ wheel }) => !!wheel)).toBe(false)
    expect(plan.cuts.at(-1)?.pose.move.chassis?.y).toBe(-1)
    const bigger = { ...fit, scale: 70, view: { azimuth: 315, elevation: 30 } }
    expect(project(bigger, roll).cuts.at(-1)?.pose.move.chassis?.y).toBe(-1)
    expect(motionPose(fit, roll, 1)[`${wheel}.spin`]).toBeGreaterThan(0)
    expect(motionPose(fit, roll, 1, undefined, false)[`${wheel}.spin`]).toBe(0)
    if (phases) {
      roll.keys.c2 = { ease: 'step', pose: { [`${wheel}.steer`]: 45 } }
      const shapes = project(fit, roll).shapes.filter((group) => group.bone === wheel && group.cutIds.includes('c2'))
      expect(shapes).toHaveLength(1)
      expect(shapes[0].wheel).toBeUndefined()
    }
  })
})
