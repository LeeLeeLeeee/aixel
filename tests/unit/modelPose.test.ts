import { describe, expect, it } from 'vitest'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelPlan, type ModelRig } from '../../src/core/methods/pixel/modelPose'
import { solveSkeleton } from '../../src/core/methods/pixel/rigSolve'
import type { RigSkeleton } from '../../src/core/methods/pixel/document'
import { blankImage, setPixel } from '../../src/core/png'
import { defaultMotions } from '../../src/shared/mannequinMotion'
import type { MannequinFit } from '../../src/shared/mannequin'

function box() {
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

const fitFor = (azimuth: number): MannequinFit => ({ ...initialFit('humanoid', { azimuth, elevation: 0 }, box()), rest: {} })
const walk = () => defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc

function rigOf(fit: MannequinFit, edit: (sk: RigSkeleton) => RigSkeleton = (sk) => sk): ModelRig {
  const skeleton = edit(skeletonFromModel(fit, 'biped', guideImage(fit, fit.rest, 64, 64, { joints: false })))
  return { skeleton, parts: skeleton.bones.map((b) => ({ id: b.id, parent: b.parent })) }
}

/** Every IK target of every cut is within its chain's reach once the bones above it are posed. */
function outOfReach(rig: ModelRig, plan: ReturnType<typeof modelPlan>): number[] {
  const { skeleton } = rig
  const pivot = new Map(skeleton.bones.map((b) => [b.id, b.pivot]))
  return plan.cuts.flatMap((c) => Object.entries(c.pose.ik).map(([name, t]) => {
    const chain = skeleton.ik[name]
    const [a, m] = [pivot.get(chain.bones[0])!, pivot.get(chain.bones[1])!]
    const reach = Math.hypot(m.x - a.x, m.y - a.y) + Math.hypot(chain.end.x - m.x, chain.end.y - m.y)
    const from = solveSkeleton(skeleton, { ...c.pose, ik: {} }).get(chain.bones[0])!.pivot
    return Math.hypot(t.x - from.x, t.y - from.y) - reach
  })).filter((over) => over > 0.01)
}

describe('모형 동작을 리그 자세로 (M10d)', () => {
  it('옆모습 걷기: 컷마다 디딘 다리가 있고, 디딘 발은 이동 값만큼 뒤로 가며, 목표는 다리 길이 안이다', () => {
    const fit = fitFor(270)
    const rig = rigOf(fit)
    const plan = modelPlan(fit, walk(), rig)
    expect(plan.cuts).toHaveLength(6)
    expect(plan.travel).toBeGreaterThan(0)
    expect(plan.cuts.every((c) => c.standing.length > 0)).toBe(true)
    expect(outOfReach(rig, plan)).toEqual([])
    // A foot standing in two cuts in a row goes back by exactly the travel.
    const runs = plan.cuts.flatMap((c, i) => {
      const next = plan.cuts[(i + 1) % plan.cuts.length]
      return c.standing.filter((name) => next.standing.includes(name) && c.pose.ik[name] && next.pose.ik[name])
        .map((name) => Math.round((next.pose.ik[name].x - c.pose.ik[name].x) * 10) / 10)
    })
    expect(runs).toContain(-plan.travel)
  })

  it('손으로 무릎을 옮긴 05여도 목표는 다리 길이 안이다', () => {
    const fit = fitFor(270)
    const rig = rigOf(fit, (sk) => ({
      ...sk,
      bones: sk.bones.map((b) => b.id === 'leg_l_lo' || b.id === 'leg_r_lo' ? { ...b, pivot: { x: b.pivot.x + 1, y: b.pivot.y - 2 } } : b)
    }))
    expect(outOfReach(rig, modelPlan(fit, walk(), rig))).toEqual([])
  })

  it('정면에서는 제자리 이동 검사를 하지 않는다고 알린다', () => {
    const fit = fitFor(0)
    const plan = modelPlan(fit, walk(), rigOf(fit))
    expect(plan.travel).toBe(0)
    expect(plan.notes).toContain('이 방향은 제자리 이동 검사를 하지 않습니다')
  })

  it('틀이 다른 동작은 받지 않는다', () => {
    const fit = fitFor(270)
    const quad = defaultMotions('quadruped').find(({ id }) => id === 'quadruped-walk')!.doc
    expect(() => modelPlan(fit, quad, rigOf(fit))).toThrow('틀이고 캐릭터 모형은')
  })
})
