import { describe, expect, it } from 'vitest'
import { actionMotions } from '../../src/shared/actionMotions'
import { basicMotions } from '../../src/shared/basicMotions'
import { motionGround } from '../../src/shared/bodyMotion'
import { BODY_EXAMPLES, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { cutPose, libraryDocProblem, previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { partLowest, posedModel } from '../../src/shared/mannequinModel'

type Raw = Record<string, unknown> & { parts: { id: string }[]; chains: { name: string }[]; contacts: { part: string }[] }
const example = (id: string) => structuredClone(BODY_EXAMPLES.find((e) => e.id === id)!.plan) as Raw
const low = (doc: MotionDoc, i: number, parts?: string[]): number => {
  const model = posedModel({ ...previewFit(doc, { azimuth: 270, elevation: 0 }), scale: 1 }, cutPose(doc, i), motionGround(doc))
  return Math.min(...(parts ?? model.template.parts.map(({ id }) => id)).flatMap((id) => partLowest(model, id) ?? []))
}

describe('W154 몸에 맞는 시작 자세', () => {
  const made = Object.fromEntries(actionMotions({ template: 'humanoid', templateVersion: 1 }).map(({ name, doc }) => [name, doc]))

  it('점프는 땅에서 시작해 떴다가 땅에 내리고, 쏘기는 두 발이 땅에 있다', () => {
    const feet = ['foot_l', 'foot_r']
    expect(made['점프'].cuts.map((_, i) => low(made['점프'], i, feet) > 0.03)).toEqual([false, true, true, true, false])
    made['쏘기'].cuts.forEach((_, i) => expect(Math.abs(low(made['쏘기'], i, feet))).toBeLessThan(0.03))
  })

  it('구르기는 한 바퀴 도는 동안 몸의 가장 낮은 곳이 바닥에 닿는다', () => {
    made['구르기'].cuts.forEach((_, i) => expect(Math.abs(low(made['구르기'], i))).toBeLessThan(0.03))
  })

  it('새 자세는 모두 저장할 수 있는 동작이고, 사람형에서 만든 몸에도 있다', () => {
    for (const doc of Object.values(made)) expect(libraryDocProblem(doc)).toBeNull()
    registerBodyPlans([readBodyPlan({ ...example('gorilla'), id: 'action-gorilla', version: 1 }, '고릴라')])
    const own = basicMotions({ template: 'action-gorilla', templateVersion: 1 })
    for (const name of ['점프', '구르기', '쏘기']) expect(libraryDocProblem(own.find((m) => m.name === name)!.doc)).toBeNull()
    expect(actionMotions({ template: 'quadruped', templateVersion: 1 })).toEqual([])
  })

  it('다리 없이 나는 몸은 날갯짓으로 걷고 덮쳐서 공격한다. 다리가 있는 용은 그대로다', () => {
    const raw = example('dragon')
    const leg = /^[fh]l_/
    const bat = readBodyPlan({ ...raw, id: 'action-bat', version: 1, from: undefined, ground: 'none', parts: raw.parts.filter(({ id }) => !leg.test(id)),
      chains: raw.chains.filter(({ name }) => !leg.test(name)), contacts: [] }, '박쥐')
    const dragon = readBodyPlan({ ...raw, id: 'action-dragon', version: 1 }, '용')
    registerBodyPlans([bat, dragon])
    const motions = basicMotions({ template: 'action-bat', templateVersion: 1 })
    expect(motions.map(({ name }) => name)).toEqual(['걷기', '날갯짓', '공격'])
    for (const { doc } of motions) expect(libraryDocProblem(doc)).toBeNull()
    expect(motions[0].doc.keys).toEqual(motions[1].doc.keys)
    expect(motions[2].doc.loop).toBe(false)
    expect(basicMotions({ template: 'action-dragon', templateVersion: 1 }).map(({ name }) => name)).toEqual(['걷기', '뛰기', '대기', '공격', '날갯짓'])
  })
})
