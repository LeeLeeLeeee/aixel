import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { BODY_EXAMPLES, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { cutPose, defaultMotions, previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { partLowest, posedModel } from '../../src/shared/mannequinModel'

/**
 * Where each contact touches in each cut of a motion seen from the side, the body held still: a contact on the floor
 * (its lowest point within `FLOOR` of the body's lowest) and its forward place (model z, 키 단위).
 */
const FLOOR = 0.01
function steps(doc: MotionDoc, contacts: string[]): { down: boolean; z: number; low: number }[][] {
  const fit = { ...previewFit(doc, { azimuth: 270, elevation: 0 }), scale: 1 }
  return doc.cuts.map((_, i) => {
    const model = posedModel(fit, cutPose(doc, i), 'none')
    const lows = contacts.map((id) => partLowest(model, id)!)
    const floor = Math.min(...lows)
    return contacts.map((id, k) => ({ down: lows[k] - floor <= FLOOR, z: new Vector3().applyMatrix4(model.world.get(id)!).z, low: lows[k] }))
  })
}

/** For each contact standing in two cuts in a row, how far it moved back less the motion's travel per cut. */
function slips(doc: MotionDoc, contacts: string[]): number[] {
  const all = steps(doc, contacts)
  return all.flatMap((cut, i) => {
    const next = all[(i + 1) % all.length]
    return cut.flatMap((c, k) => (c.down && next[k].down ? [Math.abs(c.z - next[k].z - doc.travel)] : []))
  })
}

describe('M12b 걸음 (발 자리에서 구한 걷기)', () => {
  it('기본 걷기의 디딘 발은 컷마다 이동 값만큼만 뒤로 간다', () => {
    for (const [plan, feet] of [['humanoid', ['foot_l', 'foot_r']], ['quadruped', ['fl_l_foot', 'fl_r_foot', 'hl_l_foot', 'hl_r_foot']]] as const) {
      const walk = defaultMotions(plan).find((m) => m.doc.name === '걷기')!.doc
      const moved = slips(walk, [...feet])
      expect(moved.length).toBeGreaterThan(0)
      for (const slip of moved) expect(slip).toBeLessThan(0.02)
    }
  })

  it('고릴라 주먹 짚고 걷기는 손발이 번갈아 딛고, 디딘 손발은 이동 값만큼만 뒤로 간다', () => {
    const gorilla = BODY_EXAMPLES.find((e) => e.id === 'gorilla')!
    registerBodyPlans([readBodyPlan({ ...gorilla.plan, id: 'gait-gorilla', version: 1 }, gorilla.label)])
    const knuckle = bodyMotionDefaults([{
      id: 'gait-gorilla', label: '고릴라', version: 1, builtIn: false, problem: null, from: null, parts: 0,
      confirmed: { label: '고릴라', parts: 0 }, broken: []
    }]).find((m) => m.id === 'gait-gorilla-v1-knuckle')!.doc
    const contacts = ['foot_l', 'hand_l', 'foot_r', 'hand_r']
    // Each cut one hand or foot is lifted highest, a different one each time.
    const up = steps(knuckle, contacts).map((cut) => cut.reduce((best, c, k) => (c.low > cut[best].low ? k : best), 0))
    expect(new Set(up).size).toBe(4)
    const moved = slips(knuckle, contacts)
    for (const slip of moved) expect(slip).toBeLessThan(0.02)
  })
})
