import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { bodyPlan, builtInBodyPlanSource, readBodyPlan, registerBodyPlans, sameBody } from '../../src/shared/bodyPlan'
import { editStructure, toParts } from '../../src/shared/bodyPlanEdit'
import { bodyValues, partMask, posedModel, rawGeometry, surfaceDepth, templateGeometry, type PosedModel } from '../../src/shared/mannequinModel'
import { bendPoint } from '../../src/shared/partCurl'
import { poseKeys, resolvePose, type MannequinFit, type MannequinPose } from '../../src/shared/mannequin'
import { flipPose } from '../../src/shared/mannequinMotion'

const fitOf = (template: string, templateVersion: number, rest: MannequinPose = {}): MannequinFit =>
  ({ template, templateVersion, body: {}, joints: {}, extras: [], rest, view: { azimuth: 270, elevation: 0 }, scale: 60, ground: { x: 48, y: 84 } })
const at = (model: PosedModel, id: string): Vector3 => new Vector3().setFromMatrixPosition(model.world.get(id)!)
const user = (id: string, document: Record<string, unknown>) => {
  registerBodyPlans([readBodyPlan({ ...document, id, version: 1 }, id)])
  return id
}

describe('벤드 저장', () => {
  it('사람형 2판은 몸통만 벤드가 켜져 있고 나머지는 1판과 같다', () => {
    const two = bodyPlan('humanoid', 2)!
    expect(two.parts.filter((p) => p.curl).map((p) => p.id)).toEqual(['torso'])
    expect(two.geometry).toBe('humanoid-v1')
    expect(sameBody({ template: 'humanoid', templateVersion: 1 }, { template: 'humanoid', templateVersion: 2 })).toBe(true)
    expect(poseKeys(two).filter(({ key }) => key.includes('curl')).map(({ key, label, mirror }) => [key, label, mirror.sign]))
      .toEqual([['torso.curl', '앞으로 벤드', 1], ['torso.curl_side', '왼쪽으로 벤드', -1]])
    expect(poseKeys(bodyPlan('humanoid', 1)!).some(({ key }) => key.includes('curl'))).toBe(false)
  })

  it('옛 앱이 모르는 모양 계산 이름을 적고, 이름과 표시가 어긋난 문서는 거절한다', () => {
    const raw = builtInBodyPlanSource('humanoid', 2)!
    expect(raw.geometry).toBe('humanoid-v1+curl')
    expect(() => readBodyPlan({ ...raw, geometry: 'humanoid-v1' }, '문서')).toThrow('벤드와 모양 계산 이름이 맞지 않습니다')
  })

  it('켜고 끄면 좌우 짝이 함께 바뀌고 부위 목록으로 풀지 않으며, 벤드를 쓰던 조절값도 정리한다', () => {
    const raw = builtInBodyPlanSource('humanoid', 1)!
    const on = editStructure(raw, { type: 'curl', part: 'arm_r_up', on: true })
    expect(on.document.geometry).toBe('humanoid-v1+curl')
    const plan = readBodyPlan(on.document, '문서')
    expect(plan.parts.filter((p) => p.curl).map((p) => p.id)).toEqual(['arm_l_up', 'arm_r_up'])
    const held = editStructure(on.document, { type: 'control', id: 'roll_l', label: '팔 벤드', pair: true, pose: { 'arm_l_up.curl': 90 } })
    const off = editStructure(held.document, { type: 'curl', part: 'arm_l_up', on: false })
    expect(off.reason).toContain('함께 고침: 조절값 팔 벤드')
    expect(off.document).toEqual(raw)
    const parts = toParts(on.document)
    expect(parts.geometry).toBe('parts+curl')
    expect(readBodyPlan(parts, '문서').parts.filter((p) => p.curl)).toHaveLength(2)
  })

  it('조절값과 직접 적은 벤드를 더해 범위에서 멈춘다', () => {
    const raw = editStructure(builtInBodyPlanSource('humanoid', 2)!, { type: 'control', id: 'ball', label: '둥글게', pair: false, pose: { 'torso.curl': 120 } })
    expect(resolvePose(readBodyPlan(raw.document, '문서'), { '@ball': 1, 'torso.curl': 100 })['torso.curl']).toBe(180)
  })
})

describe('휘기', () => {
  it('앱이 코드로 재는 몸은 부위가 실제로 뻗는 쪽으로 만다', () => {
    for (const id of ['humanoid', 'quadruped']) {
      const source = builtInBodyPlanSource(id, 1)!
      const curls = readBodyPlan({ ...source, geometry: `${String(source.geometry)}+curl`, parts: (source.parts as object[]).map((p) => ({ ...p, curl: true })) }, id)
      const written = readBodyPlan(toParts({ ...source, geometry: `${String(source.geometry)}+curl`, parts: (source.parts as object[]).map((p) => ({ ...p, curl: true })) }), id)
      for (const part of curls.parts) expect([part.id, part.curl]).toEqual([part.id, written.parts.find((p) => p.id === part.id)!.curl])
      expect(Object.values(rawGeometry(curls, bodyValues(curls, {}))).every(({ tip }) => tip.length() > 0)).toBe(true)
    }
  })

  it('말지 않은 자세는 1판과 완전히 같다', () => {
    const pose = { 'torso.bend': 30, 'arm_l_up.raise': 70 }
    const [one, two] = [1, 2].map((version) => posedModel(fitOf('humanoid', version), pose))
    expect(two.parts).toEqual(one.parts)
    expect([...two.world]).toEqual([...one.world])
  })

  it('길이를 지키며 둥글게 말리고, 머리와 팔이 휜 자리에 붙어 함께 돈다', () => {
    const straight = posedModel(fitOf('humanoid', 2), {}, 'none')
    const model = posedModel(fitOf('humanoid', 2), { 'torso.curl': 90 }, 'none')
    const length = straight.parts.find(({ id }) => id === 'torso')!.tip.length()
    const radius = length / (Math.PI / 2)
    const neck = at(model, 'neck').sub(at(model, 'torso'))
    expect(neck.z).toBeCloseTo(radius, 6)
    expect(neck.y).toBeCloseTo(radius, 6)
    expect(new Vector3(0, 1, 0).transformDirection(model.world.get('neck')!).z).toBeCloseTo(1, 6)
    const bend = model.parts.find(({ id }) => id === 'torso')!.bend!
    let walked = 0
    for (let i = 0; i < 200; i++) {
      const point = (k: number): Vector3 => bendPoint(bend, bend.d.clone().multiplyScalar(length * k / 200))
      walked += point(i).distanceTo(point(i + 1))
    }
    expect(walked).toBeCloseTo(length, 4)
    // The two shoulders keep their distance and stay level.
    expect(at(model, 'arm_l_up').distanceTo(at(model, 'arm_r_up'))).toBeCloseTo(at(straight, 'arm_l_up').distanceTo(at(straight, 'arm_r_up')), 6)
    expect(at(model, 'arm_l_up').y).toBeCloseTo(at(model, 'arm_r_up').y, 6)
  })

  it('숙이기와 함께 쓰면 말린 몸통이 통째로 더 돈다', () => {
    const poses: MannequinPose[] = [{ 'torso.curl': 60 }, { 'torso.curl': 60, 'torso.bend': 30 }]
    const [curl, both] = poses.map((pose) => posedModel(fitOf('humanoid', 2), pose, 'none'))
    const lean = (model: PosedModel): number => Math.atan2(at(model, 'neck').z - at(model, 'torso').z, at(model, 'neck').y - at(model, 'torso').y) * 180 / Math.PI
    expect(lean(curl)).toBeCloseTo(30, 5)
    expect(lean(both)).toBeCloseTo(60, 5)
  })

  it('좌우로 뒤집은 자세는 거울에 비친 몸이다', () => {
    const id = user('curly_arms', editStructure(builtInBodyPlanSource('humanoid', 2)!, { type: 'curl', part: 'arm_l_up', on: true }).document)
    const pose = { 'torso.curl': 50, 'torso.curl_side': 40, 'arm_l_up.curl': 80, 'arm_l_up.curl_side': 35 }
    const fit = fitOf(id, 1)
    const model = posedModel(fit, pose, 'none')
    const flipped = posedModel(fit, flipPose(fit, pose), 'none')
    for (const [left, right] of [['hand_l', 'hand_r'], ['head', 'head'], ['hand_r', 'hand_l']]) {
      const [a, b] = [at(model, left), at(flipped, right)]
      expect(b.x).toBeCloseTo(-a.x, 6)
      expect(b.y).toBeCloseTo(a.y, 6)
      expect(b.z).toBeCloseTo(a.z, 6)
    }
  })

  it('조금 만 몸은 곧은 몸과 거의 같은 칸을 칠하고, 겉면에 틈이 없다', () => {
    const fit = { ...fitOf('humanoid', 2), scale: 200, ground: { x: 128, y: 230 } }
    const straight = partMask(fit, posedModel(fit, {}), 256, 256)
    const nearly = partMask(fit, posedModel(fit, { 'torso.curl': 0.01 }), 256, 256)
    expect(nearly.cells.reduce((n, cell, i) => n + (cell === straight.cells[i] ? 0 : 1), 0)).toBeLessThan(8)
    const model = posedModel(fit, { 'torso.curl': 150, 'torso.curl_side': 40 })
    const depth = surfaceDepth(fit, model, 256)
    // Every row of a slice across the back is one unbroken run or the inside of the arc: no single missing cells.
    let pinholes = 0
    for (let j = 257; j < 255 * 256; j++) {
      const on = (k: number): boolean => Number.isFinite(depth('torso', k))
      if (!on(j) && on(j - 1) && on(j + 1) && on(j - 256) && on(j + 256)) pinholes++
    }
    expect(pinholes).toBe(0)
  })

  it('캡슐, 원통, 공, 납작 모양도 휜 관을 따라간다', () => {
    const shapes = ['capsule', 'cylinder', 'sphere', 'flat', 'box'] as const
    for (const shape of shapes) {
      let document = builtInBodyPlanSource('quadruped', 1)!
      if (shape !== 'capsule') document = editStructure(document, { type: 'shape', part: 'tail_1', shape }).document
      document = editStructure(document, { type: 'curl', part: 'tail_1', on: true }).document
      const id = user(`tail_${shape}`, document)
      const model = posedModel(fitOf(id, 1), { 'tail_1.curl': 120 })
      const tail = model.parts.find((p) => p.id === 'tail_1')!
      const [mesh] = tail.prims
      expect(mesh.kind).toBe('mesh')
      const rest = templateGeometry(bodyPlan(id, 1)!, {}).find((p) => p.id === 'tail_1')!
      expect(tail.tip.distanceTo(new Vector3())).toBeLessThan(rest.tip.length())
      expect(at(model, 'tail_2').distanceTo(tail.tip.clone().applyMatrix4(model.world.get('tail_1')!))).toBeLessThan(1e-9)
      if (mesh.kind === 'mesh') expect(mesh.points.every((p) => p.toArray().every(Number.isFinite))).toBe(true)
    }
  })
})
