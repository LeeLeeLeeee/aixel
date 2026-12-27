import { join } from 'node:path'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import sample from '../fixtures/motion-polish/quarter.json'
import { writeJsonAtomic } from '../../src/core/fsx'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { guideImage } from '../../src/core/methods/pixel/mannequin'
import { createCharacter } from '../../src/core/stages/character'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import { motionForBody } from '../../src/shared/bodyMotion'
import { footContact } from '../../src/shared/footLock'
import { cameraFor, posedModel, toScreen, type PosedModel } from '../../src/shared/mannequinModel'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { cutFit, poseDirectionFit, type PoseAction } from '../../src/shared/motionPose'
import { templateById, templateMotion } from '../../src/shared/motionTemplates'
import { checkPhysics } from '../../src/shared/motionPhysics'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { seedTouch, confirmTestFit } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

const spread = { 'leg_l_up.spread': 17, 'leg_r_up.spread': 17 }
const fit = { ...sample.fit, rest: { ...sample.fit.rest, ...spread }, view: { azimuth: 0, elevation: 50 } } as MannequinFit

async function topDown(body = fit) {
  const lib = await tempLibrary()
  await writeJsonAtomic(join(lib.root, 'profiles', 'top.json'), {
    schemaVersion: 1, gameId: 'top', version: 1, view: 'top', camera: 'top-down', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '돌쇠', request: '사람', gameId: 'top', partRig: 'biped', mannequin: true })
  await seedTouch(asset, guideImage(body, body.rest, 64, 64, { joints: false }))
  await confirmTestFit(asset, body)
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const pose = (action: PoseAction) => poseSession(target, action, { resourceRoot: process.cwd() })
  return { lib, asset, pose }
}
const poses = (session: Awaited<ReturnType<typeof poseContext>>, dir: 's' | 'e' | 'n') =>
  projectMotion(poseDirectionFit(session, { dir }), session.view!.document as MotionDoc, 0).map(f => f.pose)

const walk = (values: Record<string, number> = {}) => templateMotion(templateById('humanoid-walk', 2)!, values, { leg: 0.4, scale: 50 }, true)
const front: MannequinFit = { ...fit, newWalk: true }
const shown = (doc: MotionDoc, body = front) => projectMotion(body, doc, 0).map(f => f.pose)

describe('기본 동작을 캐릭터에 맞춰 시작하기', () => {
  it.each([[0.30, 0], [fit.body.leg, 17], [0.54, 30]])('구르기와 쓰러지기는 그릴 비율로 바닥을 맞춘다 (다리 %f, 벌림 %i도)', async (leg, wide) => {
    const { pose } = await topDown({ ...fit, body: { ...fit.body, leg }, rest: { ...fit.rest, 'leg_l_up.spread': wide, 'leg_r_up.spread': wide } })
    const roll = await pose({ type: 'create', name: '구르기', request: '', preset: 'humanoid-roll' })
    const fall = await pose({ type: 'create', name: '쓰러지기', request: '', template: 'humanoid-fall' })
    const fallDoc = fall.view!.document as MotionDoc
    expect(fallDoc.cuts.slice(0, 2).map(({ support }) => support)).toEqual([['foot_l', 'foot_r'], ['foot_l', 'foot_r']])
    for (const session of [roll, fall]) {
      const doc = session.view!.document as MotionDoc
      expect(doc.cuts.some(c => c.air)).toBe(true)
      const { checks } = checkPhysics(session.fit, doc, { size: session.size })
      expect(checks.sink).toEqual([])
      expect(checks.slip).toEqual([])
      expect(checks.stretch).toEqual([])
      expect(checks.air).toEqual([])
    }
  })
})

describe('새 걷기의 정면과 옆 (W107)', () => {
  it.each([[40, 0], [50, 17], [61, 9], [72, 30]])('정면은 서 있는 그림의 발 자리와 몸 높이에서 걷는다 (크기 %i, 다리 벌림 %i도)', (scale, wide) => {
    const drawn: MannequinFit = { ...fit, scale, rest: { ...fit.rest, 'leg_l_up.spread': wide, 'leg_r_up.spread': wide } }
    const doc = templateMotion(templateById('humanoid-walk')!, {}, { leg: 0.4, scale }, true)
    const row = (point: Vector3) => toScreen(drawn, cameraFor(drawn.view), point).y
    const root = (model: PosedModel) => row(new Vector3().setFromMatrixPosition(model.world.get('pelvis')!))
    const standing = posedModel(drawn, drawn.rest)
    const floor = row(footContact(standing, 'foot_l'))
    const frames = projectMotion({ ...drawn, newWalk: true }, doc, 0)
    const sunk = frames.map(({ model }) => Math.round(root(model) - root(standing)) + 0)
    expect(Math.min(...sunk)).toBe(0)
    expect(Math.max(...sunk)).toBeGreaterThan(0)
    expect(Math.max(...sunk)).toBeLessThanOrEqual(2)
    for (const { feet, support } of frames) {
      expect(Math.max(...support.map((id) => feet[id].screen.y))).toBeCloseTo(floor, 0)
      for (const foot of Object.values(feet)) expect(foot.screen.y).toBeLessThanOrEqual(floor + 0.5)
    }
    // Standing in place is the look, not a foot that slides.
    expect(frames.flatMap((f) => f.warnings)).toEqual(projectMotion(drawn, doc, 0).flatMap((f) => f.warnings))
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

  it('사람이 고친 각도는 고친 만큼 정면에도 그대로 남는다', () => {
    const doc = walk(), pose = { ...doc.keys.c2.pose, 'leg_l_up.raise': doc.keys.c2.pose['leg_l_up.raise'] + 6, 'arm_l_up.raise': 40 }
    const edited: MotionDoc = { ...doc, keys: { ...doc.keys, c2: { ...doc.keys.c2, pose } } }
    const [a, b] = [motionForBody(doc, front).keys, motionForBody(edited, front).keys]
    expect(b.c2.pose['leg_l_up.raise'] - a.c2.pose['leg_l_up.raise']).toBeCloseTo(6, 9)
    expect(b.c2.pose['arm_l_up.raise']).toBe(40)
    expect({ ...b, c2: null }).toEqual({ ...a, c2: null })
  })

  it('새 걷기만 정면과 옆에서 두 다리를 모으고, 뒤와 앞서 만든 사본은 그대로 둔다', async () => {
    const { lib, asset, pose } = await topDown()
    const fresh = await pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    expect(fresh.directions.map(d => d.dir)).toEqual(['s', 'e', 'n', 'w'])
    for (const dir of ['s', 'e'] as const) for (const p of poses(fresh, dir)) expect(p).toMatchObject({ 'leg_l_up.spread': 0, 'leg_r_up.spread': 0 })

    const { id } = await addLibraryMotion(lib, 'motion-pose', fresh.view!.document as MotionDoc, false, [])
    await writeJsonAtomic(join(asset.dir, 'motion-look.json'), { copies: [...fresh.copies, { id, name: '기존 걷기', request: '' }] })
    const old = await poseContext(asset, id)
    for (const dir of ['s', 'e'] as const) for (const p of poses(old, dir)) expect(p).toMatchObject(spread)
    expect(poses(fresh, 'n')).toEqual(poses(old, 'n'))
  })

  it('새 걷기의 옆은 수평에서 보고, 등록하는 계획은 부위를 나눈 높이를 쓴다', async () => {
    const { pose } = await topDown()
    const fresh = await pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    const { view, sideWalk } = poseDirectionFit(fresh, { dir: 'e' })
    expect([view, sideWalk]).toEqual([{ azimuth: 270, elevation: 0 }, { elevation: 50 }])
    expect(poseDirectionFit(fresh, { dir: 's' }).view.elevation).toBe(50)
    const old = { ...fresh, copies: [] }
    expect(cutFit(poseDirectionFit(fresh, { dir: 'e' }))).toEqual(poseDirectionFit(old, { dir: 'e' }))
    expect(cutFit(poseDirectionFit(fresh, { dir: 's' }))).toEqual(poseDirectionFit(fresh, { dir: 's' }))
    // 옆모습 게임의 기준 방향은 이미 수평에서 그린다.
    const [front, ...rest] = fresh.directions
    expect(poseDirectionFit({ ...fresh, directions: [{ ...front, dir: 'e' }, ...rest] }, { dir: 'e' }).sideWalk).toBeUndefined()
  })

  // W111 left library walks as they were. W125 (리드 결정, 12/22): a reused walk looked unlike a new one on the same
  // character, so copies made from now on have the new look. Copies saved without the mark stay as they are (above).
  it('라이브러리 걷기로 만든 사본도 새로 만든 걷기와 같고, 다른 동작에는 적용하지 않는다', async () => {
    const { lib, pose } = await topDown()
    const fresh = await pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    const { id, version } = await addLibraryMotion(lib, 'mine', fresh.view!.document as MotionDoc, true, [])
    const mine = await pose({ type: 'create', name: '내 걷기', request: '', source: { id, version: version! } })
    const { copies } = await pose({ type: 'create', name: '공격', request: '', template: 'humanoid-attack' })
    expect(copies.map(c => [c.name, !!c.frontWalk, !!c.sideWalk])).toEqual([['걷기', true, true], ['내 걷기', true, true], ['공격', false, false]])
    for (const dir of ['s', 'e', 'n'] as const) expect(poses(mine, dir)).toEqual(poses(fresh, dir))
  })

  it('재사용한 걷기를 다시 저장해 써도 보정은 한 번만 들어간다', async () => {
    const { lib, pose } = await topDown()
    let session = await pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    const first = { s: poses(session, 's'), e: poses(session, 'e'), n: poses(session, 'n') }
    for (const name of ['둘째', '셋째']) {
      const { id, version } = await addLibraryMotion(lib, 'mine', session.view!.document as MotionDoc, true, [])
      session = await pose({ type: 'create', name, request: '', source: { id, version: version! } })
      expect({ s: poses(session, 's'), e: poses(session, 'e'), n: poses(session, 'n') }).toEqual(first)
    }
    // A walk saved with the look already in its keys is not sunk again.
    const sunk = motionForBody(walk(), front)
    const { id, version } = await addLibraryMotion(lib, 'mine', sunk, true, [])
    const again = await pose({ type: 'create', name: '넷째', request: '', source: { id, version: version! } })
    expect(poses(again, 's')).toEqual(shown(sunk, poseDirectionFit(again, { dir: 's' })))
    expect(motionForBody(again.view!.document as MotionDoc, poseDirectionFit(again, { dir: 's' })).keys.c2.pose['root.y']).toBe(sunk.keys.c2.pose['root.y'])
  })
})
