import { Vector3 } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'
import { BODY_EXAMPLES, bodyPlanFor, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { drawPose } from '../../src/shared/drawPose'
import type { MannequinPose } from '../../src/shared/mannequin'
import { parentFrame, posedModel } from '../../src/shared/mannequinModel'
import { previewFit } from '../../src/shared/mannequinMotion'
import { createFootHold, createMannequinReach, reachParts, reachPosition, type ReachPoint } from '../../src/shared/mannequinReach'

beforeAll(() => registerBodyPlans(BODY_EXAMPLES.map(({ id, plan }) => readBodyPlan({ ...plan, id: `reach-${id}`, version: 1 }, id))))

const fitFor = (template: string) => previewFit({ template, templateVersion: 1 }, { azimuth: 315, elevation: 15 })

describe('관절 끝 끌기', () => {
  it.each([
    ['humanoid', 'hand_l', ['hand_l', 'arm_l_lo', 'arm_l_up']],
    ['quadruped', 'fl_l_foot', ['fl_l_foot', 'fl_l_lo', 'fl_l_up']],
    ['reach-dragon', 'wing_l_3', ['wing_l_3', 'wing_l_2', 'wing_l_1']],
    ['fish', 'tail_fin', ['tail_fin', 'body_3', 'body_2', 'body_1']],
    ['vehicle', 'door_l', ['door_l']]
  ] as const)('%s · %s에 닿고 고른 마디만 바꾼다', (templateId, part, ids) => {
    const fit = fitFor(templateId)
    const point: ReachPoint = { part, at: 'tip' }
    const initial = { 'root.x': 0.05 }
    const model = posedModel(fit, initial, 'none')
    const parts = reachParts(model.template, point)
    expect(parts.map(({ id }) => id)).toEqual(ids)
    const changed = { ...initial, ...Object.fromEntries(parts.flatMap(({ id, angles }) => angles.filter(({ name }) => name !== 'spin').map(({ name, min, max }) => [`${id}.${name}`, max > 15 ? 15 : Math.max(min, -15)]))) }
    const target = reachPosition(posedModel(fit, changed, 'none'), point)!
    const reach = createMannequinReach(fit, initial, point, 'none')!
    expect(reach.aim(reach.origin).pose).toEqual(initial)
    expect(target.distanceTo(reach.origin)).toBeGreaterThan(0.005)
    const result = reach.aim(target)
    expect(result.position.distanceTo(target)).toBeLessThan(0.003)
    expect(result.stopped).toBe(false)
    expect(result.pose['root.x']).toBe(initial['root.x'])
    expect(Object.keys(result.pose).every((key) => key === 'root.x' || ids.some((id) => key.startsWith(`${id}.`)))).toBe(true)
  })

  it('곧게 선 다리의 발끝을 몸 높이의 0.15배 올리면 무릎을 굽혀 닿는다', () => {
    const reach = createMannequinReach(fitFor('humanoid'), {}, { part: 'foot_l', at: 'tip' })!
    const target = reach.origin.clone().add(new Vector3(0, 0.15, 0))
    const result = reach.aim(target)
    expect(result.stopped).toBe(false)
    expect(result.position.distanceTo(target)).toBeLessThanOrEqual(0.002)
    expect(result.pose['leg_l_lo.bend']).toBeGreaterThan(30)
  })

  it.each([
    ['humanoid', 'foot_l', { 'leg_l_lo.bend': 45 }, new Vector3(0, 1, 0), 90],
    ['humanoid', 'foot_l', {}, new Vector3(0, 1, 1), 94],
    ['humanoid', 'hand_l', {}, new Vector3(0, 1, -1), 90],
    ['quadruped', 'fl_l_foot', {}, new Vector3(0, 1, 1), 95]
  ] as const)('%s · %s 끝을 0.0025배씩 끌면 한 걸음의 각도가 급변하지 않는다', (template, part, initial, direction, minReached) => {
    const step = direction.clone().normalize().multiplyScalar(0.0025)
    const reach = createMannequinReach(fitFor(template), initial, { part, at: 'tip' })!
    let previous: Record<string, number> = initial
    let maxChange = 0
    let near = 0
    for (let i = 1; i <= 100; i++) {
      const target = reach.origin.clone().addScaledVector(step, i)
      const result = reach.step(target)
      for (const key of Object.keys(result.pose)) {
        maxChange = Math.max(maxChange, Math.abs((previous[key] ?? 0) - result.pose[key]))
      }
      previous = result.pose
      if (result.position.distanceTo(target) <= 0.002) near++
    }
    expect(near).toBeGreaterThanOrEqual(minReached)
    expect(maxChange).toBeLessThanOrEqual(8.000001)
  })

  it.each([0.0025, 0.0049, 0.0051, 0.01])('곧은 다리 · %f 간격으로 올렸다 내리면 같은 목표와 처음 자세에 닿는다', (stride) => {
    const reach = createMannequinReach(fitFor('humanoid'), {}, { part: 'foot_l', at: 'tip' })!
    const target = reach.origin.clone().add(new Vector3(0, 0.25, 0))
    const end = reach.aim(target)
    let previous: Record<string, number> = {}
    let hits = 0
    const frame = (at: Vector3): ReturnType<typeof reach.step> => {
      const next = reach.step(at)
      for (const key of Object.keys({ ...previous, ...next.pose })) {
        expect(Math.abs((next.pose[key] ?? 0) - (previous[key] ?? 0))).toBeLessThanOrEqual(8.000001)
      }
      previous = next.pose
      return next
    }
    for (let y = stride; y < 0.25; y += stride) {
      const at = reach.origin.clone().add(new Vector3(0, y, 0))
      if (frame(at).position.distanceTo(at) <= 0.002) hits++
    }
    if (stride === 0.0025) expect(hits).toBeGreaterThanOrEqual(90)
    for (let i = 0; i < 16; i++) frame(target)
    expect(previous).toEqual(end.pose)
    expect(end.position.distanceTo(target)).toBeLessThanOrEqual(0.002)
    for (let y = 0.25 - stride; y > 0; y -= stride) frame(reach.origin.clone().add(new Vector3(0, y, 0)))
    for (let i = 0; i < 16; i++) frame(reach.origin)
    expect(previous).toEqual({})
  })

  it('왼발을 같은 곳에 두고 몸을 내릴 때 매 프레임의 무릎과 발목은 8도 안에서 움직인다', () => {
    const reach = createMannequinReach(fitFor('humanoid'), { 'leg_l_lo.bend': 18 }, { part: 'foot_l', at: 'tip' }, 'none')!
    let previous: Record<string, number> = { 'leg_l_lo.bend': 18 }
    for (let i = 1; i <= 20; i++) {
      const next = reach.hold(reach.origin, { 'root.y': -i * 0.001 }, previous)
      expect(next.position.distanceTo(reach.origin)).toBeLessThanOrEqual(0.002)
      for (const [key, value] of Object.entries(next.pose)) {
        if (key !== 'root.y') expect(Math.abs(value - (previous[key] ?? 0))).toBeLessThanOrEqual(8.000001)
      }
      previous = next.pose
    }
    expect(previous['root.y']).toBe(-0.02)
  })

  const human = fitFor('humanoid')
  const sideDraw = drawPose(bodyPlanFor(human), { azimuth: 270, elevation: 0 })
  const crouches: { name: string; template: string; parts: string[]; initial: MannequinPose; strides: number[] }[] = [
    { name: '사람형 한 발', template: 'humanoid', parts: ['foot_l'], initial: {}, strides: [0.0025, 0.01, 0.02] },
    { name: '사람형 두 발', template: 'humanoid', parts: ['foot_l', 'foot_r'], initial: {}, strides: [0.0025, 0.01, 0.02] },
    { name: '네발 앞발 둘', template: 'quadruped', parts: ['fl_l_foot', 'fl_r_foot'], initial: {}, strides: [0.0025, 0.01, 0.02] },
    ...[0, 5, 18, 40].map((bend) => ({
      name: `사람형 무릎 ${bend}°`, template: 'humanoid', parts: ['foot_l', 'foot_r'],
      initial: { 'leg_l_lo.bend': bend, 'leg_r_lo.bend': bend }, strides: [0.005, 0.02]
    })),
    { name: '사람형 옆모습 그리기 자세', template: 'humanoid', parts: ['foot_l'], initial: sideDraw, strides: [0.005, 0.02] }
  ]
  it.each(crouches)('$name · 고정한 발을 유지하고 몸을 내렸다가 처음 자세로 돌아온다', ({ template, parts, initial, strides }) => {
    const fit = fitFor(template)
    const modelAt = (pose: Record<string, number>) => posedModel(fit, pose, 'floor')
    const model = modelAt(initial)
    const bodyY = (pose: Record<string, number>) => parentFrame(fit, modelAt(pose), pose, null).elements[13]
    const contact = (pose: Record<string, number>, part: string) => reachPosition(modelAt(pose), { part, at: 'tip' })!
    for (const part of parts) expect(model.template.contacts).toContain(part)
    const markers = new Map(parts.map((part) => [part, contact(initial, part)]))
    for (const stride of strides) {
      const hold = createFootHold(fit, initial, (pose) => pose, 'floor', markers, true)
      let previous: Record<string, number> = initial
      const frame = (y: number): void => {
        const next = hold({ ...initial, 'root.y': y }, previous)
        for (const [part, target] of markers) expect(contact(next, part).distanceTo(target)).toBeLessThanOrEqual(0.002)
        for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
          if (key !== 'root.y') expect(Math.abs((next[key] ?? 0) - (previous[key] ?? 0))).toBeLessThanOrEqual(8.000001)
        }
        previous = next
      }
      for (let step = stride; step < 0.2; step += stride) frame(-step)
      for (let i = 0; i < 40; i++) frame(-0.2)
      expect(bodyY(previous) - bodyY(initial), `down stride ${stride}`).toBeCloseTo(-0.2, 5)
      for (let step = 0.2 - stride; step > 0; step -= stride) frame(-step)
      for (let i = 0; i < 40; i++) frame(0)
      expect(bodyY(previous) - bodyY(initial), `return stride ${stride}`).toBeCloseTo(0, 5)
      for (const key of new Set([...Object.keys(initial), ...Object.keys(previous)])) {
        if (key !== 'root.y') expect(Math.abs((previous[key] ?? 0) - (initial[key] ?? 0))).toBeLessThan(1)
      }
    }
  })

  it('닿지 않는 자리에서 더 가까워지고 한계를 넘지 않는다', () => {
    const fit = fitFor('humanoid')
    const point = { part: 'hand_l', at: 'joint' } as const
    const reach = createMannequinReach(fit, {}, point)!
    const far = reach.origin.clone().add(new Vector3(0.6, 1.6, 0.2))
    const result = reach.aim(far)
    expect(result.stopped).toBe(true)
    expect(result.position.distanceTo(far)).toBeLessThan(reach.origin.distanceTo(far))
    const model = posedModel(fit, result.pose)
    for (const part of reachParts(model.template, point)) {
      for (const { name, min, max } of part.angles) {
        const value = result.pose[`${part.id}.${name}`] ?? 0
        expect(value).toBeGreaterThanOrEqual(min)
        expect(value).toBeLessThanOrEqual(max)
      }
    }
    expect(reach.aim(far).pose).toEqual(result.pose)
  })
})
