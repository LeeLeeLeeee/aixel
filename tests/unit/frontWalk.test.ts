import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import sample from '../fixtures/motion-polish/quarter.json'
import { writeJsonAtomic } from '../../src/core/fsx'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { guideImage } from '../../src/core/methods/pixel/mannequin'
import { createCharacter } from '../../src/core/stages/character'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import { motionForBody } from '../../src/shared/bodyMotion'
import { projectJoints } from '../../src/shared/mannequinModel'
import { motionAnchors } from '../../src/core/stages/motionPolishPlan'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { poseDirectionFit, posePreview, type PoseAction } from '../../src/shared/motionPose'
import { templateById, templateMotion } from '../../src/shared/motionTemplates'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { seedTouch, confirmTestFit } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

const spread = { 'leg_l_up.spread': 17, 'leg_r_up.spread': 17 }
const fit = { ...sample.fit, rest: { ...sample.fit.rest, ...spread }, view: { azimuth: 0, elevation: 50 } } as MannequinFit

async function topDown() {
  const lib = await tempLibrary()
  await writeJsonAtomic(join(lib.root, 'profiles', 'top.json'), {
    schemaVersion: 1, gameId: 'top', version: 1, view: 'top', camera: 'top-down', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '돌쇠', request: '사람', gameId: 'top', partRig: 'biped', mannequin: true })
  await seedTouch(asset, guideImage(fit, fit.rest, 64, 64, { joints: false }))
  await confirmTestFit(asset, fit)
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const pose = (action: PoseAction) => poseSession(target, action, { resourceRoot: process.cwd() })
  return { lib, asset, pose }
}
const poses = (session: Awaited<ReturnType<typeof poseContext>>, dir: 's' | 'e' | 'n') =>
  projectMotion(poseDirectionFit(session, { dir }), session.view!.document as MotionDoc, 0).map(f => f.pose)

const walk = (values: Record<string, number> = {}) => templateMotion(templateById('humanoid-walk')!, values, { leg: 0.4, scale: 50 }, true)
const front: MannequinFit = { ...fit, frontWalk: true }
const shown = (doc: MotionDoc, body = front) => projectMotion(body, doc, 0).map(f => f.pose)

describe('새 걷기의 정면 (W107)', () => {
  it('발을 바닥 줄로 올린 만큼 골반의 기준점도 옮긴다', () => {
    const [{ model }] = projectMotion(front, walk(), 0)
    const at = (lift: number) => motionAnchors(projectJoints(front, model), 'pelvis', ['foot_l'], -3, undefined, lift)
    expect(at(-3).projected.y).toBe(at(0).projected.y - 3)
    expect(at(-3).anchors.slice(1)).toEqual(at(0).anchors.slice(1))
  })

  it('정면만 몸이 4칸 내려앉고 문서의 키는 바뀌지 않는다', () => {
    const doc = walk(), before = structuredClone(doc)
    expect(shown(doc)).toEqual(shown(walk({ bob: 4 })))
    expect(shown(doc)).not.toEqual(shown(doc, { ...fit, motionRest: { 'leg_l_up.spread': 0, 'leg_r_up.spread': 0 } }))
    expect(doc).toEqual(before)
  })

  it('몸 오르내림을 직접 정한 걷기는 그 값을 쓴다', () => {
    const own = walk({ bob: 1 })
    expect(motionForBody(own, front).keys).toEqual(motionForBody(own, { ...fit, motionRest: { 'leg_l_up.spread': 0, 'leg_r_up.spread': 0 } }).keys)
  })

  it('사람이 고친 각도는 고친 만큼 정면에도 그대로 남고, 끄는 동안과 놓은 뒤가 같다', () => {
    const doc = walk(), pose = { ...doc.keys.c2.pose, 'leg_l_up.raise': doc.keys.c2.pose['leg_l_up.raise'] + 6, 'arm_l_up.raise': 40 }
    const edited: MotionDoc = { ...doc, keys: { ...doc.keys, c2: { ...doc.keys.c2, pose } } }
    const [a, b] = [motionForBody(doc, front).keys, motionForBody(edited, front).keys]
    expect(b.c2.pose['leg_l_up.raise'] - a.c2.pose['leg_l_up.raise']).toBeCloseTo(6, 9)
    expect(b.c2.pose['arm_l_up.raise']).toBe(40)
    expect({ ...b, c2: null }).toEqual({ ...a, c2: null })
    expect(posePreview(front, doc, 1, pose)).toEqual(b.c2.pose)
    expect(posePreview(fit, doc, 1, pose)).toBe(pose)
  })

  it('새 걷기만 정면에서 두 다리를 모으고, 옆과 뒤와 앞서 만든 사본은 그대로 둔다', async () => {
    const { lib, asset, pose } = await topDown()
    const fresh = await pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    expect(fresh.directions.map(d => d.dir)).toEqual(['s', 'e', 'n', 'w'])
    for (const p of poses(fresh, 's')) expect(p).toMatchObject({ 'leg_l_up.spread': 0, 'leg_r_up.spread': 0 })

    const { id } = await addLibraryMotion(lib, 'motion-pose', fresh.view!.document as MotionDoc, false)
    await writeJsonAtomic(join(asset.dir, 'motion-look.json'), { copies: [...fresh.copies, { id, name: '기존 걷기', request: '' }] })
    const old = await poseContext(asset, id)
    for (const p of poses(old, 's')) expect(p).toMatchObject(spread)
    for (const dir of ['e', 'n'] as const) expect(poses(fresh, dir)).toEqual(poses(old, dir))
  })

  it('라이브러리에서 가져온 걷기와 다른 동작에는 적용하지 않는다', async () => {
    const { lib, pose } = await topDown()
    const fresh = await pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    const { id, version } = await addLibraryMotion(lib, 'mine', fresh.view!.document as MotionDoc, true)
    await pose({ type: 'create', name: '내 걷기', request: '', source: { id, version: version! } })
    const { copies } = await pose({ type: 'create', name: '공격', request: '', template: 'humanoid-attack' })
    expect(copies.map(c => [c.name, !!c.frontWalk])).toEqual([['걷기', true], ['내 걷기', false], ['공격', false]])
  })
})
