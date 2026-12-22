import { describe, expect, it } from 'vitest'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelPlan, type ModelRig } from '../../src/core/methods/pixel/modelPose'
import { solveSkeleton } from '../../src/core/methods/pixel/rigSolve'
import type { RigSkeleton } from '../../src/core/methods/pixel/document'
import { blankImage, setPixel } from '../../src/core/png'
import { defaultMotions, type MotionDoc } from '../../src/shared/mannequinMotion'
import { cameraFor } from '../../src/shared/mannequinModel'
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

  it('IK 목표는 2D 기준 끝에 모형 끝이 움직인 칸을 더한 곳이고, 컷당 이동은 배율과 투영에 그린 다리 비를 곱한다', () => {
    const fit = fitFor(270)
    const rig = rigOf(fit)
    const still: MotionDoc = { ...walk(), cuts: [{ id: 'c1', label: '기준', ms: 100, air: true }], keys: { c1: { pose: {}, ease: 'step' } }, travel: 0.12, hit: { cutId: 'c1', chain: 'arm_r' } }
    const plan = modelPlan(fit, still, rig)
    const chain = rig.skeleton.ik[plan.hit!.chain]
    const target = plan.cuts[0].pose.ik[plan.hit!.chain]
    // Kept off full stretch by the reach margin at most, and nothing fell short.
    expect(Math.hypot(target.x - chain.end.x, target.y - chain.end.y)).toBeLessThanOrEqual(0.7)
    expect(plan.cuts[0].notes.filter((n) => n.includes('못 미침'))).toEqual([])
    // M12b: times the drawn legs over the model's; a rig drawn from the model itself has them within a cell or so.
    const across = Math.abs(cameraFor(fit.view).r.z)
    expect(Math.abs(plan.travel) / (0.12 * fit.scale * across)).toBeGreaterThan(0.95)
    expect(Math.abs(plan.travel) / (0.12 * fit.scale * across)).toBeLessThan(1.05)
  })

  it('바닥 맞춤은 다리만, 아래 관절을 옮긴 컷의 다리는 빼고 고친다', () => {
    const fit = fitFor(270)
    const rig = rigOf(fit)
    const moved = walk()
    moved.keys.c1 = { ...moved.keys.c1, pose: { ...moved.keys.c1.pose, 'leg_l_lo.x': 0.05 } }
    const plan = modelPlan(fit, moved, rig)
    const legs = Object.keys(rig.skeleton.ik).filter((name) => name.startsWith('leg'))
    expect(plan.cuts.every((c) => c.free.every((name) => legs.includes(name)))).toBe(true)
    expect(plan.cuts[0].free).not.toContain('leg_l')
    expect(plan.cuts[0].pose.ik.leg_l).toBeUndefined()
    expect(plan.cuts[1].free).toEqual(expect.arrayContaining(legs))
  })

  it('기준 자세 그대로 선 다리는 IK 없이 그린 모양을 쓴다', () => {
    const fit = fitFor(270)
    const rig = rigOf(fit)
    const still: MotionDoc = { ...walk(), cuts: [{ id: 'c1', label: '기준', ms: 100 }], keys: { c1: { pose: {}, ease: 'step' } }, travel: 0, hit: null }
    const [cut] = modelPlan(fit, still, rig).cuts
    expect(cut.standing.length).toBe(2)
    expect(cut.pose.ik).toEqual({})
  })

  it('새 걷기의 정면은 어느 컷에서 시작해도 컷마다 각도가 같다: 첫 컷이 마지막 컷에서 이어받는다 (W107)', () => {
    const base: MannequinFit = { ...fitFor(0), view: { azimuth: 0, elevation: 50 }, rest: { 'arm_l_up.spread': 71, 'arm_r_up.spread': 71 }, motionRest: { 'arm_l_up.spread': 0, 'arm_r_up.spread': 0 } }
    const rig = rigOf(base)
    const angles = (fit: MannequinFit, from: number) => {
      const doc = walk()
      const cuts = [...doc.cuts.slice(from), ...doc.cuts.slice(0, from)]
      return Object.fromEntries(modelPlan(fit, { ...doc, cuts }, rig).cuts.map((c, i) => [cuts[i].id, c.pose.rot]))
    }
    const starts = [0, 1, 2, 3, 4, 5]
    const front = { ...base, frontWalk: true }
    for (const from of starts) expect(angles(front, from)).toEqual(angles(front, 0))
    expect(starts.some((from) => JSON.stringify(angles(base, from)) !== JSON.stringify(angles(base, 0)))).toBe(true)
  })

  it('바닥 줄로 올린 칸만큼 몸도 옮긴다 (W107)', () => {
    const fit = fitFor(0)
    const rig = rigOf(fit)
    const root = rig.skeleton.bones.find((b) => b.parent === null)!.id
    const ys = (lift: number) => modelPlan(fit, walk(), rig, 0, undefined, lift).cuts.map((c) => c.pose.move[root]?.y ?? 0)
    expect(ys(-3)).toEqual(ys(0).map((y) => y - 3))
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
