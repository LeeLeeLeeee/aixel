import { describe, expect, it } from 'vitest'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelPlan, needsShape, type ModelRig } from '../../src/core/methods/pixel/modelPose'
import { turnedFrom } from '../../src/core/methods/pixel/rigFolderIo'
import { rotate, solvedCell, solveSkeleton } from '../../src/core/methods/pixel/rigSolve'
import { pullShape, shortGuide, turnBack } from '../../src/core/methods/pixel/shortShape'
import { shortPose } from '../../src/core/stages/shortShapes'
import type { RigShape } from '../../src/core/methods/pixel/document'
import { blankImage, pixelAt, setPixel } from '../../src/core/png'
import { defaultMotions, type MotionDoc } from '../../src/shared/mannequinMotion'
import type { MannequinFit, MannequinPose } from '../../src/shared/mannequin'

function box() {
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

const sideFit = (rest: MannequinPose = {}): MannequinFit => ({ ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, box()), rest })

function rigOf(fit: MannequinFit): ModelRig {
  const skeleton = skeletonFromModel(fit, 'biped', guideImage(fit, fit.rest, 64, 64, { joints: false }))
  return { skeleton, parts: skeleton.bones.map((b) => ({ id: b.id, parent: b.parent })) }
}

/** A motion of still cuts, one pose each. */
function still(poses: MannequinPose[]): MotionDoc {
  const base = defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc
  const cuts = poses.map((_, i) => ({ id: `c${i + 1}`, label: `컷 ${i + 1}`, ms: 100 }))
  return { ...base, cuts, keys: Object.fromEntries(poses.map((pose, i) => [`c${i + 1}`, { pose, ease: 'step' as const }])), travel: 0, hit: null, loop: false }
}

describe('새로 그릴 모양 판정과 묶음 (M10e)', () => {
  it('카메라 쪽으로 뻗는 팔: 짧아진 컷끼리 한 묶음, 기준 자세 컷은 묶음 밖', () => {
    const fit = sideFit()
    const rig = rigOf(fit)
    const reach = { 'arm_r_up.spread': 60, 'arm_l_up.spread': 60 }
    const plan = modelPlan(fit, still([{}, reach, { ...reach, 'arm_r_up.raise': 10, 'arm_l_up.raise': 10 }]), rig)
    const upper = plan.shapes.filter((g) => g.bone === 'arm_r_up' || g.bone === 'arm_l_up')
    expect(upper.length).toBeGreaterThan(0)
    for (const group of upper) {
      expect(group.cutIds).toEqual(['c2', 'c3'])
      expect(group.step).toBeLessThan(100)
      expect(group.scale).toBeLessThan(1)
    }
    expect(plan.cuts[0].short).toEqual({})
    for (const group of upper) expect(plan.cuts[1].short[group.bone]).toBe(group.key)
    expect(plan.cuts[1].notes.some((n) => n.startsWith('꺾여서 다시 그릴 부위'))).toBe(true)
  })

  it('손끝이 카메라를 향하면(화면 길이 2칸 미만) 카메라 쪽 묶음이고 앞 컷의 각도를 쓴다', () => {
    const fit = sideFit()
    const rig = rigOf(fit)
    const plan = modelPlan(fit, still([{ 'arm_r_up.raise': 30, 'arm_l_up.raise': 30 }, { 'arm_r_up.spread': 90, 'arm_l_up.spread': 90 }]), rig)
    const endOn = plan.shapes.filter((g) => g.endOn)
    expect(endOn.length).toBeGreaterThan(0)
    expect(endOn.every((g) => g.step === 25)).toBe(true)
    const bone = endOn[0].bone
    expect(plan.cuts[1].pose.rot[bone] ?? 0).toBe(plan.cuts[0].pose.rot[bone] ?? 0)
  })

  it('2칸 판정은 같은 단계로 반올림돼도 남고, 한쪽만 2칸 미만이면 새 모양이다 (리뷰 경계 값)', () => {
    expect(needsShape({ cells: 26.75, face: 'side' }, { cells: 24.24, face: 'side' })).toBe(true)
    expect(needsShape({ cells: 2.98, face: 'side' }, { cells: 1.51, face: 'side' })).toBe(true)
    expect(needsShape({ cells: 1.2, face: 'side' }, { cells: 0.4, face: 'side' })).toBe(false)
    expect(needsShape({ cells: 10, face: 'side' }, { cells: 8.5, face: 'side' })).toBe(false)
    expect(needsShape({ cells: 10, face: 'side' }, { cells: 9.5, face: 'front' })).toBe(true)
  })

  it('카메라 쪽 표시는 묶음의 컷 순서와 상관없이 같다', () => {
    const fit = sideFit()
    const rig = rigOf(fit)
    const near = { 'arm_r_up.spread': 75, 'arm_l_up.spread': 75 }
    const end = { 'arm_r_up.spread': 90, 'arm_l_up.spread': 90 }
    const one = modelPlan(fit, still([{}, near, end]), rig).shapes.filter((g) => g.bone === 'arm_r_up' && g.step === 25)
    const two = modelPlan(fit, still([{}, end, near]), rig).shapes.filter((g) => g.bone === 'arm_r_up' && g.step === 25)
    expect(one.length).toBe(1)
    expect(two.length).toBe(1)
    expect(one[0].cutIds.length).toBe(2)
    expect(one[0].endOn).toBe(true)
    expect(two[0].endOn).toBe(true)
  })

  it('기준 자세부터 짧아 보이는 팔: 펴진 컷은 더 긴 모양(100%) 묶음이 된다', () => {
    const fit = sideFit({ 'arm_r_up.spread': 60, 'arm_l_up.spread': 60 })
    const rig = rigOf(fit)
    const plan = modelPlan(fit, still([{ 'arm_r_up.spread': 60, 'arm_l_up.spread': 60 }, {}]), rig)
    const longer = plan.shapes.filter((g) => g.bone === 'arm_r_up' || g.bone === 'arm_l_up')
    expect(longer.length).toBeGreaterThan(0)
    expect(longer.every((g) => g.step === 100 && g.scale > 1.5 && g.cutIds.join() === 'c2')).toBe(true)
    expect(plan.cuts[0].short).toEqual({})
  })

  it('가이드는 그 컷의 모형 부위를 기준 방향으로 돌려 관절에 놓은 실루엣이다', () => {
    const fit = sideFit()
    const rig = rigOf(fit)
    const motion = still([{}, { 'arm_r_up.spread': 60, 'arm_l_up.spread': 60 }])
    const group = modelPlan(fit, motion, rig).shapes.find((g) => g.bone === 'arm_r_up' || g.bone === 'arm_l_up')!
    const mask = shortGuide(fit, motion, rig.skeleton, group, 64, 64)
    const pivot = rig.skeleton.bones.find((b) => b.id === group.bone)!.pivot
    const cells = [...mask].reduce((n, v) => n + v, 0)
    expect(cells).toBeGreaterThan(0)
    // Hanging down from the joint, as the rest arm does: the guide's cells are at or below the joint row.
    const rows = [...mask.keys()].filter((i) => mask[i]).map((i) => Math.floor(i / 64))
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(pivot.y - 2)
  })
})

describe('모양 만들기와 붙이기 (M10e)', () => {
  it('turnBack: 컷에서 90° 돈 막대를 기준 방향으로 되돌린다', () => {
    const mask = new Uint8Array(20 * 20)
    for (let x = 10; x < 16; x++) mask[10 * 20 + x] = 1 // a bar pointing right of (10, 10)
    // In rig2d degrees a bar hanging down turned by +90 points right: turning back puts it under the pivot.
    const back = turnBack(mask, 20, 20, { x: 10, y: 10 }, { x: 4, y: 4 }, 90)
    const cells = [...back.keys()].filter((i) => back[i]).map((i) => ({ x: i % 20, y: Math.floor(i / 20) }))
    expect(cells.every((c) => c.x === 4)).toBe(true)
    expect(cells.map((c) => c.y).sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9])
    expect(rotate({ x: 0, y: 1 }, 90).x).toBeCloseTo(1, 5)
  })

  it('pullShape: 막대를 뼈 방향으로 반만 줄이면 관절은 그대로, 끝 앵커는 반 거리로', () => {
    const image = blankImage(3, 20)
    for (let y = 0; y < 20; y++) for (let x = 0; x < 3; x++) setPixel(image, x, y, x === 1 ? '#c0602e' : '#202020')
    const out = pullShape(image, { x: 1, y: 0 }, { lo: { x: 1, y: 19 } }, { x: 0, y: 1 }, 0.5)
    const filled: number[] = []
    for (let y = 0; y < out.image.height; y++) if (pixelAt(out.image, out.pivot.x, y)) filled.push(y)
    expect(filled.length).toBeGreaterThanOrEqual(9)
    expect(filled.length).toBeLessThanOrEqual(11)
    expect(pixelAt(out.image, out.pivot.x, out.pivot.y)).toBe('#c0602e')
    expect(out.anchors.lo.y - out.pivot.y).toBe(10)
    expect(out.anchors.lo.x).toBe(out.pivot.x)
  })

  it('shortPose: 자식 관절이 새 모양의 끝 앵커로 가고, 그 사슬의 IK는 뺀다', () => {
    const fit = sideFit()
    const rig = rigOf(fit)
    const motion = still([{}, { 'arm_r_up.spread': 60, 'arm_l_up.spread': 60, 'arm_r_up.raise': 40 }])
    const plan = modelPlan(fit, motion, rig)
    const group = plan.shapes.find((g) => g.bone === 'arm_r_up')!
    const { skeleton } = rig
    const bone = skeleton.bones.find((b) => b.id === 'arm_r_up')!
    const child = skeleton.bones.find((b) => b.parent === 'arm_r_up')!
    const restOff = { x: child.pivot.x - bone.pivot.x, y: child.pivot.y - bone.pivot.y }
    const half = { x: Math.round(restOff.x / 2), y: Math.round(restOff.y / 2) }
    const shape: RigShape = { id: 'arm_r_up.short50_side', partId: 'arm_r_up', name: 's', image: { hash: 'x', ext: 'png' } as never, pivot: { x: 5, y: 5 }, anchors: { [child.id]: { x: 5 + half.x, y: 5 + half.y } } }
    const withIk = { ...plan.cuts[1].pose, ik: { ...plan.cuts[1].pose.ik, ...Object.fromEntries(Object.entries(skeleton.ik).filter(([, c]) => c.bones.includes('arm_r_up')).map(([name, c]) => [name, c.end])) } }
    const { pose, notes } = shortPose(skeleton, rig.parts as never, withIk, [{ group, shape }])
    expect(pose.attach.arm_r_up).toBe(shape.id)
    expect(Object.keys(pose.ik).some((name) => skeleton.ik[name].bones.includes('arm_r_up'))).toBe(false)
    expect(notes.length).toBeGreaterThan(0)
    const solved = solveSkeleton(skeleton, pose)
    const at = solved.get('arm_r_up')!
    const want = rotate(half, at.angle)
    const got = solved.get(child.id)!.pivot
    expect(Math.abs(got.x - (at.pivot.x + want.x))).toBeLessThanOrEqual(1)
    expect(Math.abs(got.y - (at.pivot.y + want.y))).toBeLessThanOrEqual(1)
  })

  it('shortPose: 줄인 다리도 원래 디딘 발의 칸과 방향을 유지한다', () => {
    const { skeleton, parts } = rigOf({ ...sideFit(), view: { azimuth: 315, elevation: 24 } })
    const [name, chain] = Object.entries(skeleton.ik).find(([, c]) => c.bones[0] === 'leg_r_up')!
    const upper = skeleton.bones.find(({ id }) => id === chain.bones[0])!
    const lower = skeleton.bones.find(({ id }) => id === chain.bones[1])!
    const foot = skeleton.bones.find(({ parent }) => parent === lower.id)!
    const base = { rot: {}, world: {}, move: {}, order: {}, hide: [], attach: {}, ik: { [name]: chain.end } }
    const group = { key: 'short-leg', bone: upper.id, part: upper.id, step: 75, face: 'side' as const, scale: 0.75,
      endOn: false, cutIds: ['c1'], guideCut: 'c1', turn: 0 }
    const end = { x: Math.round((lower.pivot.x - upper.pivot.x) * 0.75), y: Math.round((lower.pivot.y - upper.pivot.y) * 0.75) }
    const shape: RigShape = { id: `${upper.id}.short`, partId: upper.id, name: '줄인 다리', image: { hash: 'x', ext: 'png' },
      pivot: { x: 0, y: 0 }, anchors: { [lower.id]: end } }
    const { pose, notes } = shortPose(skeleton, parts as never, base, [{ group, shape }], new Set([foot.id]))
    const was = solveSkeleton(skeleton, base).get(foot.id)!
    const solved = solveSkeleton(skeleton, pose)
    expect(solvedCell(solved.get(foot.id)!)).toEqual(solvedCell(was))
    expect(solved.get(foot.id)!.angle).toBeCloseTo(was.angle, 0)
    const hip = solved.get(upper.id)!
    const knee = solved.get(lower.id)!.pivot
    const anchor = rotate(end, hip.angle)
    expect(Math.hypot(knee.x - hip.pivot.x - anchor.x, knee.y - hip.pivot.y - anchor.y)).toBeLessThanOrEqual(1)
    expect(notes).toEqual([])
  })

  it('turnedFrom: 붙인 모양을 돌린 이름에서 원래 모양을 읽는다', () => {
    const hex = Buffer.from('__arm_r_up.short50_side').toString('hex')
    expect(turnedFrom(`p030_0_${hex}`)).toEqual({ part: 'arm_r_up', variant: 'short50_side' })
    expect(turnedFrom(`base_${hex}`)).toEqual({ part: 'arm_r_up', variant: 'short50_side' })
    expect(turnedFrom('p030_0')).toBeNull()
    expect(turnedFrom('short50_side')).toBeNull()
  })
})
