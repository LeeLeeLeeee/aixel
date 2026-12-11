import { describe, expect, it } from 'vitest'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { drawPose, plantChains } from '../../src/shared/drawPose'
import { defaultView, modelView, type MannequinFit, type MannequinPose } from '../../src/shared/mannequin'
import { partMask, posedModel, screenBounds } from '../../src/shared/mannequinModel'
import gorilla from '../../src/shared/bodies/examples/gorilla.json'
import dragon from '../../src/shared/bodies/examples/dragon.json'
import seal from '../../src/shared/bodies/examples/seal.json'
import { readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'

/** Shown cells of each 디딤 chain on a 48×48 canvas, the model 40 cells tall (m50-design stride.test.ts). */
function chainCells(id: string, view: MannequinFit['view'], rest: MannequinPose, template = latestBodyPlan(id)!): Record<string, number> {
  const W = 48, H = 48
  let fit: MannequinFit = { template: template.id, templateVersion: template.version, body: {}, joints: {}, extras: [], rest, view, scale: 20, ground: { x: W / 2, y: H - 4 } }
  const b = screenBounds(fit, posedModel(fit))
  fit = { ...fit, scale: (fit.scale * 40) / (b.bottom - b.top) }
  const b2 = screenBounds(fit, posedModel(fit))
  fit = { ...fit, ground: { x: fit.ground.x + (W / 2 - (b2.left + b2.right) / 2), y: fit.ground.y } }
  const mask = partMask(fit, posedModel(fit), W, H)
  const n = new Map<string, number>()
  for (const c of mask.cells) if (c) n.set(mask.parts[c - 1], (n.get(mask.parts[c - 1]) ?? 0) + 1)
  return Object.fromEntries(plantChains(template).map((c) => [c.label, c.parts.reduce((sum, p) => sum + (n.get(p) ?? 0), 0)]))
}

const VIEWS: [string, MannequinFit['view']][] = [
  ['옆', defaultView('side', undefined)], ['쿼터뷰', defaultView('quarter', undefined)], ['탑다운 정면', modelView('top-down', 'biped')]
]

describe('M50 그리기 자세', () => {
  it('사람형: 옆, 쿼터뷰, 정면 모두 두 다리 사슬이 6칸 이상 보입니다 (차렷 옆은 먼 다리가 0칸)', () => {
    const plan = latestBodyPlan('humanoid')!
    expect(Math.min(...Object.values(chainCells('humanoid', defaultView('side', undefined), {})))).toBeLessThan(6)
    for (const [, view] of VIEWS) {
      const cells = chainCells('humanoid', view, drawPose(plan, view))
      expect(Object.keys(cells)).toEqual(['왼다리', '오른다리'])
      for (const n of Object.values(cells)) expect(n).toBeGreaterThanOrEqual(6)
    }
  })

  it('사람형 옆은 다리를 앞뒤로 엇갈리고, 정면은 옆으로 벌립니다', () => {
    const plan = latestBodyPlan('humanoid')!
    const side = drawPose(plan, defaultView('side', undefined))
    expect(side['leg_l_up.raise']).toBe(10)
    expect(side['leg_r_up.raise']).toBe(-10)
    const front = drawPose(plan, modelView('top-down', 'biped'))
    expect(front['leg_l_up.raise']).toBeUndefined()
    expect(front['arm_l_up.spread']).toBeGreaterThan(0)
  })

  it('네발 옆: 네 다리 사슬이 모두 6칸 이상 보입니다 (차렷은 먼 쪽 두 다리가 0칸)', () => {
    const plan = latestBodyPlan('quadruped')!
    const view = defaultView('side', undefined)
    expect(Math.min(...Object.values(chainCells('quadruped', view, {})))).toBeLessThan(6)
    const cells = chainCells('quadruped', view, drawPose(plan, view))
    expect(Object.keys(cells)).toHaveLength(4)
    for (const n of Object.values(cells)) expect(n).toBeGreaterThanOrEqual(6)
  })

  it('사용자 몸 틀: 디딤 사슬의 첫 마디만 앞뒤로 엇갈리고, 날개와 지느러미는 그대로입니다', () => {
    const plan = readBodyPlan(dragon, 'dragon')
    registerBodyPlans([plan])
    const view = defaultView('side', undefined)
    const pose = drawPose(plan, view)
    expect(Object.keys(pose).sort()).toEqual(['fl_l_up.raise', 'fl_r_up.raise', 'hl_l_thigh.raise', 'hl_r_thigh.raise'].sort())
    expect(pose['fl_l_up.raise']).toBe(-pose['fl_r_up.raise'])
    expect(pose['hl_l_thigh.raise']).toBe(-pose['fl_l_up.raise'])
    for (const n of Object.values(chainCells('dragon', view, pose, plan))) expect(n).toBeGreaterThanOrEqual(6)
    // 고릴라: 손도 디딤이라 팔과 다리 두 쌍이 엇갈립니다.
    const ape = readBodyPlan(gorilla, 'gorilla')
    expect(plantChains(ape).map((c) => c.label).sort()).toEqual(['오른다리', '오른팔', '왼다리', '왼팔'].sort())
    expect(Object.keys(drawPose(ape, view))).toHaveLength(4)
  })

  it('디딤 사슬이 없는 틀(물고기, 탈것)과 바퀴는 차렷 그대로입니다', () => {
    for (const id of ['fish', 'vehicle']) {
      const plan = latestBodyPlan(id)!
      expect(drawPose(plan, defaultView('side', undefined))).toEqual({})
    }
    // 바다표범: 앞지느러미발 한 쌍만 디딤입니다.
    const flips = drawPose(readBodyPlan(seal, 'seal'), defaultView('side', undefined))
    expect(Object.keys(flips).sort()).toEqual(['flip_l_up.raise', 'flip_r_up.raise'])
  })
})
