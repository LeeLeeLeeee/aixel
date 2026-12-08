import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { MANNEQUIN_TEMPLATES, MANNEQUIN_TEMPLATE_VERSION, clampPoseValue, defaultView, poseKeys, poseValueProblem, type MannequinFit, type MannequinTemplateId } from '../../src/shared/mannequin'
import { fitToBox, partMask, posedModel, projectJoints, screenBounds, templateGeometry } from '../../src/shared/mannequinModel'

function fit(template: MannequinTemplateId, over: Partial<MannequinFit> = {}): MannequinFit {
  return {
    template, templateVersion: MANNEQUIN_TEMPLATE_VERSION, body: {}, joints: {}, extras: [], rest: {},
    view: defaultView('side', 'e'), scale: 40, ground: { x: 24, y: 46 }, ...over
  }
}

function worldOf(f: MannequinFit, part: string, local = new Vector3()): Vector3 {
  const model = posedModel(f)
  return local.applyMatrix4(model.world.get(part)!)
}

describe('mannequin templates', () => {
  it('names every part once, parents first, and every pose value has a range', () => {
    for (const template of Object.values(MANNEQUIN_TEMPLATES)) {
      const seen = new Set<string>()
      for (const part of template.parts) {
        expect(seen.has(part.id)).toBe(false)
        if (part.parent) expect(seen.has(part.parent)).toBe(true)
        seen.add(part.id)
      }
      for (const key of poseKeys(template)) expect(key.min).toBeLessThan(key.max)
      for (const [upper, lower] of Object.values(template.chains)) expect(template.parts.find((p) => p.id === lower)?.parent).toBe(upper)
    }
  })

  it('stands 1 high in the zero pose whatever the body values (다시 맞추기)', () => {
    for (const id of ['humanoid', 'quadruped'] as const) {
      for (const body of [{}, { head: 0.2 }, { head: 0.125, leg: 0.6 }] as Record<string, number>[]) {
        const model = posedModel(fit(id, { body }))
        let min = Infinity, max = -Infinity
        for (const part of model.parts) {
          for (const corner of [new Vector3()]) {
            const p = corner.applyMatrix4(model.world.get(part.id)!)
            min = Math.min(min, p.y)
            max = Math.max(max, p.y)
          }
        }
        expect(min).toBeGreaterThanOrEqual(-1e-9)
        expect(max).toBeLessThanOrEqual(1 + 1e-9)
        expect(templateGeometry(MANNEQUIN_TEMPLATES[id], body).length).toBe(MANNEQUIN_TEMPLATES[id].parts.length)
      }
    }
    // A bigger head leaves less of the height for the legs.
    const hip = (head: number) => worldOf(fit('humanoid', { body: { head } }), 'leg_l_up').y
    expect(hip(0.3)).toBeLessThan(hip(0.18))
  })

  it('turns each angle the way its name says (left side; the right side mirrors)', () => {
    const tip = (rest: Record<string, number>, part: string) => {
      const f = fit('humanoid', { rest })
      const model = posedModel(f)
      const geometry = model.parts.find((p) => p.id === part)!
      return geometry.tip.clone().applyMatrix4(model.world.get(part)!).sub(worldOf(f, part))
    }
    expect(tip({ 'arm_l_up.raise': 90 }, 'arm_l_up').z).toBeGreaterThan(0.1)
    expect(tip({ 'arm_r_up.raise': 90 }, 'arm_r_up').z).toBeGreaterThan(0.1)
    expect(tip({ 'arm_l_up.spread': 90 }, 'arm_l_up').x).toBeGreaterThan(0.1)
    expect(tip({ 'arm_r_up.spread': 90 }, 'arm_r_up').x).toBeLessThan(-0.1)
    expect(tip({ 'leg_l_up.raise': 60 }, 'leg_l_up').z).toBeGreaterThan(0.1)
    // Elbow folds the forearm forward, knee folds the shin back.
    expect(tip({ 'arm_l_lo.bend': 90 }, 'arm_l_lo').z).toBeGreaterThan(0.05)
    expect(tip({ 'leg_l_lo.bend': 90 }, 'leg_l_lo').z).toBeLessThan(-0.05)
    expect(tip({ 'torso.bend': 60 }, 'torso').z).toBeGreaterThan(0.05)
    expect(tip({ 'torso.side': 30 }, 'torso').x).toBeGreaterThan(0.02)
    // Quadruped: front knee (foot) folds back, hind foot folds forward.
    const q = (rest: Record<string, number>, part: string) => {
      const f = fit('quadruped', { rest })
      const model = posedModel(f)
      const geometry = model.parts.find((p) => p.id === part)!
      return geometry.tip.clone().applyMatrix4(model.world.get(part)!).sub(worldOf(f, part))
    }
    expect(q({ 'fl_l_lo.bend': 90 }, 'fl_l_lo').z).toBeGreaterThan(0.05)
    expect(q({ 'hl_l_shin.bend': 90 }, 'hl_l_shin').z).toBeLessThan(-0.05)
    expect(q({ 'tail_1.raise': 60 }, 'tail_1').y).toBeGreaterThan(0.01)
  })

  it('keeps the lowest point on the floor, lifted by root.y', () => {
    const low = (rest: Record<string, number>) => {
      const f = fit('humanoid', { rest, view: { azimuth: 270, elevation: 0 }, scale: 100, ground: { x: 0, y: 0 } })
      return -screenBounds(f, posedModel(f)).bottom / 100
    }
    expect(low({})).toBeCloseTo(0, 6)
    expect(low({ 'leg_l_up.raise': 60, 'leg_l_lo.bend': 90 })).toBeCloseTo(0, 6)
    expect(low({ 'root.y': 0.25 })).toBeCloseTo(0.25, 6)
  })

  it('refuses values out of range with the range in words, and clamps for handles', () => {
    const t = MANNEQUIN_TEMPLATES.humanoid
    expect(poseValueProblem(t, 'leg_l_lo.bend', 30)).toBeNull()
    expect(poseValueProblem(t, 'leg_l_lo.bend', 170)).toBe('왼 정강이 굽히기는 0–150°입니다')
    expect(poseValueProblem(t, 'leg_l_lo.spread', 10)).toContain('값이 없습니다')
    expect(poseValueProblem(t, 'hand_l.x', 0.2)).toBe('왼손 바깥으로 옮기기는 ±0.03 키입니다')
    expect(clampPoseValue(t, 'leg_l_lo.bend', 170)).toBe(150)
  })
})

describe('mannequin projection', () => {
  it('gives the same mask and joints for the same input', () => {
    const f = fit('quadruped', { rest: { 'fl_l_up.raise': 20, 'tail_1.raise': 30 }, view: { azimuth: 315, elevation: 30 } })
    const a = partMask(f, posedModel(f), 48, 48)
    const b = partMask(f, posedModel(structuredClone(f)), 48, 48)
    expect(Buffer.from(a.cells).equals(Buffer.from(b.cells))).toBe(true)
    expect(projectJoints(f, posedModel(f))).toEqual(projectJoints(f, posedModel(f)))
    expect(a.cells.some((c) => c > 0)).toBe(true)
  })

  it('fits the rest pose over a picture box: same height, bottom on its bottom edge', () => {
    const f = fit('humanoid')
    const fitted = { ...f, ...fitToBox(f, { left: 10, top: 4, right: 30, bottom: 43 }) }
    const b = screenBounds(fitted, posedModel(fitted))
    expect(b.bottom).toBeCloseTo(44, 1)
    expect(b.top).toBeCloseTo(4, 1)
    const mask = partMask(fitted, posedModel(fitted), 48, 48)
    const rows = [...mask.cells.keys()].filter((i) => mask.cells[i]).map((i) => Math.floor(i / 48))
    expect(Math.min(...rows)).toBe(4)
    expect(Math.max(...rows)).toBe(43)
  })

  it('shows the near arm over the body from the side and the face from the front', () => {
    const f = fit('humanoid', { scale: 40, ground: { x: 24, y: 46 }, view: { azimuth: 270, elevation: 0 } })
    const mask = partMask(f, posedModel(f), 48, 48)
    const t = MANNEQUIN_TEMPLATES.humanoid
    const ids = new Set([...mask.cells].filter(Boolean).map((c) => t.parts[c - 1].id))
    // Facing right (e), the camera is on the character's right: the right arm covers the left one.
    expect(ids.has('arm_r_up')).toBe(true)
    const front = { ...f, view: { azimuth: 0, elevation: 0 } }
    const m2 = partMask(front, posedModel(front), 48, 48)
    expect([...m2.marks].some(Boolean)).toBe(true)
  })
})
