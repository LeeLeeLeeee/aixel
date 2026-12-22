import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import sample from '../fixtures/motion-polish/quarter.json'
import { writeJsonAtomic } from '../../src/core/fsx'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { guideImage } from '../../src/core/methods/pixel/mannequin'
import { createCharacter } from '../../src/core/stages/character'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { poseDirectionFit, type PoseAction } from '../../src/shared/motionPose'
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

describe('새 걷기의 정면 (W107)', () => {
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
