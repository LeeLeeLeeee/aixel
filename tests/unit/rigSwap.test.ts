import { join } from 'node:path'
import { readFile, rm } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { assetPaths, configurationRoot, openAsset, saveAssetGoal, saveAssetMeta } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { bundleHistory, readPublishedBundle, writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { registerBuiltinMethods } from '../../src/core/methods'
import { pixelDocument } from '../../src/core/stages/pictures'
import { readAssetInputVersion } from '../../src/core/stages/assetInputs'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'

import { hasSavedBlocks } from '../../src/core/stages/blocks'
import { snapshot } from '../../src/core/stages/poseTaskWork'
import { bundleExportedAs, exportedAs, readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { addDirections, createCharacter, readCharacterSpec } from '../../src/core/stages/character'
import { listRigConfigurations, switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { createMotion, discardMotionDraft, listMotions } from '../../src/core/stages/motions'
import { confirmedRedraw } from '../../src/core/stages/designRedraw'
import { versionRef } from '../../src/core/stages/state'
import { seedTouch } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

registerBuiltinMethods()

async function seedParts(asset: Awaited<ReturnType<typeof openAsset>>) {
  const touch = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!
  const joints = new StageStore<PixelDocument>(asset, '05-joints')
  await joints.createDraft(touch.document, 'human', { inputs: [versionRef(asset, touch)], startedFrom: null })
  const joint = await joints.commitVersion('human')
  const parts = new StageStore(asset, '06-parts')
  const shape = blankImage(1, 1)
  setPixel(shape, 0, 0, '#2d4258')
  const image = await asset.blobs.put(encodePng(shape), 'png')
  const frameId = touch.document.frames[0].id
  const rig: PixelDocument = { ...touch.document, layers: [{
    id: 'rig', kind: 'rig-part', visible: true, name: '부위',
    parts: [{ id: 'torso', name: '몸통', parent: null, pivot: { x: 0, y: 0 }, anchor: { x: 8, y: 12 } }],
    shapes: [{ id: 'body', partId: 'torso', name: '몸통', image }],
    frames: { [frameId]: [{ partId: 'torso', shapeId: 'body', x: 8, y: 12, z: 0, swap: {} }] }
  }] }
  await parts.createDraft(rig, 'human', { inputs: [versionRef(asset, joint)], startedFrom: null })
  await parts.commitVersion('human')
  return { touch, joint }
}

const origin = { inputs: [], startedFrom: null }
const newBody = { expected: 1, body: { partRig: 'quadruped' as const }, initialPose: { description: '네 발로 서기' } }
const motionRequest = { name: '걷기', description: '걸어가기', frameCount: 1, loop: true }

describe('몸 설정 전환', () => {
  it('옛 설정을 읽을 때 쓰지 않고, 바꾼 뒤 이전 판과 손수정 작업본을 복원한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '시험 캐릭터', request: '사람', partRig: 'biped', initialPose: 't',
      composition: { range: 'full', face: 'absent' }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const metaPath = assetPaths.meta(asset.dir)
    const oldMeta = await readFile(metaPath, 'utf8')
    expect((await listRigConfigurations(target)).active).toBe(1)
    expect(await readFile(metaPath, 'utf8')).toBe(oldMeta)
    await switchRigConfiguration(target, { expected: 1, body: { partRig: 'biped' }, initialPose: 't', reuseBasis: false })
    expect(await readFile(metaPath, 'utf8')).toBe(oldMeta)
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, "#2d4258")
    await seedTouch(asset, image, ['#2d4258'])
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const before = (await touch.latestVersion())!
    const later = new StageStore<PixelDocument>(asset, '05-joints')
    await later.createDraft(before.document, 'human', { inputs: [versionRef(asset, before)], startedFrom: null })
    const draft = await later.readDraft()
    const mode = { touch: versionRef(asset, before), kind: 'fresh' }
    await writeJsonAtomic(join(asset.dir, '.pose-choices.json'), { mode })
    await writeJsonAtomic(join(asset.dir, 'blocks', 'v1', before.version + '-' + before.documentHash, 'book.json'), { items: [], sheets: {} })

    const change = { expected: 1, body: { partRig: 'quadruped' as const }, initialPose: { description: '네 발' }, reuseBasis: true }
    const runPath = join(asset.dir, 'runs', 'waiting', 'run.json')
    await writeJsonAtomic(runPath, { view: { state: 'done', decision: 'waiting', target: {} } })
    await expect(switchRigConfiguration(target, change)).rejects.toThrow('받은 결과를 선택하거나 버린 뒤')
    await rm(runPath)
    await switchRigConfiguration(target, change)
    await expect(later.commitVersion('human')).rejects.toThrow('몸 설정이 바뀌었습니다.')
    const changed = await openAsset(lib, target.assetId)
    expect(changed.meta.partRig).toBe('quadruped')
    expect(changed.meta.composition).toEqual(asset.meta.composition)
    expect((await new StageStore(changed, '04-touch').latestVersion())?.documentHash).toBe(before.documentHash)
    expect(await new StageStore(changed, '05-joints').hasDraft()).toBe(false)
    expect((await snapshot(changed)).choices).toEqual({})
    expect(await hasSavedBlocks(changed)).toBe(false)

    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    const restored = await openAsset(lib, target.assetId)
    expect(restored.meta.initialPose).toBe('t')
    expect(restored.meta.composition).toEqual(asset.meta.composition)
    expect(await new StageStore<PixelDocument>(restored, '05-joints').readDraft()).toEqual(draft)
    expect((await snapshot(restored)).choices.mode).toEqual(mode)
    expect(await hasSavedBlocks(restored)).toBe(true)
    await expect(later.commitVersion('human')).rejects.toThrow('몸 설정이 바뀌었습니다.')
    await expect(saveAssetMeta(asset)).rejects.toThrow('몸 설정이 바뀌었습니다.')
    await expect(switchRigConfiguration(target, { ...change, expectedRevision: 0 })).rejects.toThrow('몸 설정이 바뀌었습니다.')
  })
  it.each([
    { camera: 'top-down', view: 'top', oldBase: 's', newBase: 'e' },
    { camera: 'side', view: 'side', oldBase: 'e', newBase: 'e' },
    { camera: 'quarter', view: 'top', oldBase: 'se', newBase: 'se' }
  ] as const)('$camera: 이전 06 입력과 보내기 그림을 복원하고 묶음 번호를 이어 쓴다', async ({ camera, view, oldBase, newBase }) => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'test.json'), {
      schemaVersion: 1, gameId: 'test', version: 1, view, camera, referenceHeight: 16,
      tileSize: null, palette: null, style: null, characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, {
      gameId: 'test', name: '기준 그림 시험', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const assetId = asset.meta.assetId
    const target = { root: lib.root, assetId }
    const oldImage = blankImage(16, 16)
    setPixel(oldImage, 8, 12, '#2d4258')
    await seedTouch(asset, oldImage)
    const { touch, joint } = await seedParts(asset)
    expect(await listRigConfigurations(target)).toMatchObject({ active: 1, camera, basis: oldBase })
    const first = await writeExportBundle(lib, assetId)
    expect(first.exportJson.exportVersion).toBe(1)
    const firstBytes = await readFile(join(first.dir, 'export.json'))
    const change = { expected: 1, body: { partRig: 'quadruped' as const }, initialPose: { description: '네 발로 서기' } }
    if (oldBase !== newBase) {
      await expect(switchRigConfiguration(target, { ...change, reuseBasis: true })).rejects.toThrow('기준 그림의 방향')
    }
    await switchRigConfiguration(target, { ...change, reuseBasis: oldBase === newBase })
    const active = await openAsset(lib, assetId)
    expect(await new StageStore(active, '06-parts').latestVersion()).toBeNull()
    const newImage = blankImage(16, 16)
    setPixel(newImage, 4, 11, '#da8553')
    const activeTouch = new StageStore<PixelDocument>(active, '04-touch')
    if (await activeTouch.hasDraft()) {
      const picture = await asset.blobs.put(encodePng(newImage), 'png')
      await activeTouch.replaceDraft(pixelDocument(16, 16, ['#da8553'], picture), 'human',
        { inputs: [], startedFrom: null }, await activeTouch.readDraft())
      await activeTouch.commitVersion('human')
    } else {
      await seedTouch(active, newImage)
    }
    expect(await listRigConfigurations(target)).toMatchObject({ active: 2, camera, basis: newBase })
    if (oldBase !== newBase) {
      await expect(switchRigConfiguration(target, {
        expected: 2, body: { partRig: 'biped' }, initialPose: 'down', reuseBasis: true
      })).rejects.toThrow('기준 그림의 방향')
    }
    const pinned = await readAssetInputVersion(lib, versionRef(asset, joint))
    expect(pinned.version.documentHash).toBe(joint.documentHash)
    const pinnedRef = versionRef(asset, joint)
    await expect(readAssetInputVersion(lib, { ...pinnedRef, version: joint.version + 1 }))
      .rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readAssetInputVersion(lib, { ...pinnedRef, hash: '0'.repeat(64) }))
      .rejects.toThrow('입력 판의 기록과 그림 해시가 다릅니다')
    const second = await writeExportBundle(lib, assetId)
    expect(second.exportJson).toMatchObject({ exportVersion: 2, rigConfiguration: 2 })
    expect(second.exportJson.files).not.toEqual(first.exportJson.files)
    expect(await readFile(join(asset.dir, 'sent-bundles', '1', 'bundle', 'export.json'))).toEqual(firstBytes)

    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    const restored = await openAsset(lib, assetId)
    const restoredParts = (await new StageStore(restored, '06-parts').latestVersion())!
    expect(restoredParts.inputs).toEqual([versionRef(asset, joint)])
    expect((await new StageStore<PixelDocument>(restored, '05-joints').readVersion(joint.version)).inputs).toEqual([versionRef(asset, touch)])
    const restoredStage = new StageStore(restored, '06-parts')
    expect(await exportedAs(restoredStage, restoredParts.version)).toBe(1)
    expect(await bundleExportedAs(restoredStage, restoredParts.version, true)).toBeNull()
    expect(await sendToGame(lib, assetId, restoredParts.version)).toMatchObject({ exportVersion: 3 })
    expect((await readPublishedBundle(restored))?.exportJson).toMatchObject({
      exportVersion: 3, rigConfiguration: 1, files: first.exportJson.files
    })
    expect(await bundleExportedAs(restoredStage, restoredParts.version, true)).toBe(3)
    expect((await bundleHistory(restored, await readPublishedBundle(restored))).map(row => row.exportVersion)).toEqual([3, 2, 1])
  })

  it('쿼터뷰 서 있기 목표에서 몸 틀이 있는 설정만 열고 설정별 크기를 복원한다', async () => {
    const lib = await tempLibrary()
    const whale = await startBodyPlan(lib, { example: 'whale' }, '')
    await actBodyPlan(lib, whale, { type: 'confirm', hash: (await openBodyPlan(lib, whale)).hash })
    await writeJsonAtomic(join(lib.root, 'profiles', 'quarter.json'), {
      schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 40,
      tileSize: null, palette: null, style: null, characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, {
      name: '고래', request: '고래', gameId: 'quarter', partRig: 'custom', bodyPlan: { id: whale, version: 1 },
      directionSet: 'quarter', mannequin: true
    })
    await saveAssetGoal(asset.dir, 'stand')
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const old = await readCharacterSpec(asset)
    expect(old.defaults.bodySize).toMatchObject({ measure: 'length', times: 4, personHeight: 40, cells: 160 })
    await expect(switchRigConfiguration(target, {
      expected: 1, body: { partRig: 'custom' }, initialPose: { description: '기본 자세' }, reuseBasis: false
    })).rejects.toThrow('몸 틀을 골라')
    expect((await listRigConfigurations(target)).active).toBe(1)
    await switchRigConfiguration(target, {
      expected: 1, body: { partRig: 'biped' }, initialPose: 'down', reuseBasis: false
    })
    const active = await openAsset(lib, target.assetId)
    expect(active.meta).toMatchObject({ mannequin: true, partRig: 'biped', directionSet: 'quarter', initialPose: 'down', goal: 'stand' })
    expect(active.meta.partRigAdded).toBeUndefined()
    expect((await readCharacterSpec(active)).defaults).toMatchObject({ characterHeight: 40 })
    expect((await readCharacterSpec(active)).defaults.bodySize).toBeUndefined()
    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    expect(await readCharacterSpec(await openAsset(lib, target.assetId))).toEqual(old)
  })

  it('같은 설정에서 따로 연 저장은 각자 바꾼 필드와 동작만 합친다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '저장 시험', request: '사람', partRig: 'biped', initialPose: 't'
    })
    const first = await openAsset(lib, asset.meta.assetId)
    const second = await openAsset(lib, asset.meta.assetId)
    first.meta.heldArm = 'left'
    first.meta.motions = { 걷기: 'motion-walk' }
    second.meta.partRigAdded = true
    second.meta.motions = { 뛰기: 'motion-run' }
    await Promise.all([saveAssetMeta(first), saveAssetMeta(second)])
    expect((await openAsset(lib, asset.meta.assetId)).meta).toMatchObject({
      heldArm: 'left', partRigAdded: true, motions: { 걷기: 'motion-walk', 뛰기: 'motion-run' }
    })
  })

  it('이전 동작이 빠지는 보내기는 확인을 요구하고 같은 이름을 다시 보내면 동작 ID를 유지한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '동작 보내기', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    const picture = await asset.blobs.put(encodePng(image), 'png')
    const doc = pixelDocument(16, 16, ['#2d4258'], picture)
    const frame = doc.frames[0].id
    const tagged = { ...doc, tags: ['기준그림', '걷기'].map(name => ({ name, from: frame, to: frame, direction: 'forward' as const, repeat: 0 })) }
    const old = new StageStore<PixelDocument>(asset, '04-touch')
    const origin = { inputs: [], startedFrom: null }
    await old.createDraft(tagged, 'human', origin)
    await old.commitVersion('human')
    const first = await writeExportBundle(lib, target.assetId)
    const motion = first.exportJson.motions['걷기']
    expect(motion).toBeDefined()

    await switchRigConfiguration(target, { expected: 1, body: { partRig: 'quadruped' }, initialPose: { description: '네 발로 서기' }, reuseBasis: false })
    const active = await openAsset(lib, target.assetId)
    await seedTouch(active, image)
    const preview = await readExportPreview(lib, target.assetId)
    expect(preview.omittedPriorMotions).toEqual(['걷기'])
    await expect(writeExportBundle(lib, target.assetId)).rejects.toThrow('빠진 동작을 확인')
    expect((await readPublishedBundle(active))?.exportJson.exportVersion).toBe(1)
    const second = await writeExportBundle(lib, target.assetId, { expectedVersions: preview.expectedVersions, allowOmittedPriorMotions: true })
    expect(second.exportJson.exportVersion).toBe(2)
    expect(second.exportJson.motions['걷기']).toBeUndefined()
    const current = new StageStore<PixelDocument>(active, '04-touch')
    await current.replaceDraft(tagged, 'human', origin, await current.readDraft())
    await current.commitVersion('human')
    const third = await writeExportBundle(lib, target.assetId)
    expect(third.exportJson.exportVersion).toBe(3)
    expect(third.exportJson.motions['걷기']?.motionId).toBe(motion?.motionId)
  })
  it('가져온 애니메이션에서 기준 컷만 이어 쓰고 옛 설정의 동작과 작업본을 복원한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '가져온 그림', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    const doc = pixelDocument(16, 16, ['#2d4258'], await asset.blobs.put(encodePng(image), 'png'))
    const basis = doc.frames[0].id
    const walk = 'walk'
    doc.frames.unshift({ id: walk, durationMs: 100 })
    doc.tags = [['기준그림', basis], ['걷기', walk]].map(([name, from]) => ({ name, from, to: from, direction: 'forward', repeat: 0 }))
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    await stage.createDraft(doc, 'human', origin)
    const original = await stage.commitVersion('human')
    await switchRigConfiguration(target, { ...newBody, reuseBasis: true })
    const active = await openAsset(lib, target.assetId)
    const current = new StageStore<PixelDocument>(active, '04-touch')
    expect((await current.latestVersion())?.document.frames.map(({ id }) => id)).toEqual([basis])
    expect((await current.readDraft()).document.tags.map(({ name }) => name)).not.toContain('걷기')
    expect((await writeExportBundle(lib, target.assetId)).exportJson.motions).not.toHaveProperty('걷기')
    await seedParts(active)
    expect(await createMotion(target, motionRequest)).toHaveProperty('stageId')

    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    const restored = new StageStore(await openAsset(lib, target.assetId), '04-touch')
    expect(await restored.latestVersion()).toEqual(original)
  })

  it('같은 이름의 동작을 다른 설정에서 보냈어도 새 설정의 초안을 버릴 수 있다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '동작 초안 시험', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    await seedTouch(asset, image)
    const { touch } = await seedParts(asset)
    const old = await createMotion(target, motionRequest)
    const stage = new StageStore<PixelDocument>(asset, old.stageId)
    await stage.createDraft(touch.document, 'human', origin)
    await stage.commitVersion('human')
    expect((await writeExportBundle(lib, target.assetId)).exportJson.motions).toHaveProperty('걷기')
    await switchRigConfiguration(target, { ...newBody, reuseBasis: true })
    await seedParts(await openAsset(lib, target.assetId))
    const next = await createMotion(target, motionRequest)
    expect(next.stageId).toBe(old.stageId)
    expect((await listMotions(target)).motions).toContainEqual(expect.objectContaining({ stageId: next.stageId, canDiscard: true }))
    await discardMotionDraft({ ...target, stageId: next.stageId }, async () => {})
    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    expect(await new StageStore(await openAsset(lib, target.assetId), old.stageId).latestVersion()).not.toBeNull()
  })

  it('기준 그림을 이어 쓸 때 시안 특징과 받은 픽셀화 기록도 함께 읽는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '특징 있는 그림', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    await seedTouch(asset, image)
    const fitted = { ...await asset.blobs.put(encodePng(image), 'png'), width: 16, height: 16 }
    const used = { runId: 'pixel', candidateId: 'picked', fitted }
    const record = { schemaVersion: 1, candidates: { picked: { features: [{ id: 'hat', name: '모자', note: '보라색' }], removed: [],
      use: 'redraw', running: null, last: null, received: null, pixelization: { received: { runId: 'pixel', result: fitted } } } },
    versions: { 1: used } }
    await writeJsonAtomic(join(asset.dir, 'design-redraw.json'), record)
    expect(await confirmedRedraw(asset, 1)).toMatchObject({ runId: 'pixel' })
    await switchRigConfiguration(target, { ...newBody, reuseBasis: true })
    const next = await openAsset(lib, target.assetId)
    expect(await confirmedRedraw(next, 1)).toMatchObject({ runId: 'pixel' })
    expect(JSON.parse(await readFile(join(configurationRoot(next), 'design-redraw.json'), 'utf8'))).toEqual(record)
  })

  it('전환이 메타를 읽은 뒤 추가한 방향 세트를 양쪽 설정에 기록한다', async () => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'top.json'), {
      schemaVersion: 1, gameId: 'top', version: 1, view: 'top', camera: 'top-down', referenceHeight: 16,
      tileSize: null, palette: null, style: null, characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, {
      gameId: 'top', name: '동시 저장', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    expect(asset.meta.directionSet).toBeUndefined()
    await switchRigConfiguration(target, { ...newBody, reuseBasis: false }, async () => {
      await addDirections(target, 'top-down')
      return false
    })
    expect((await openAsset(lib, target.assetId)).meta.directionSet).toBe('top-down')
    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    expect((await openAsset(lib, target.assetId)).meta.directionSet).toBe('top-down')
  })

  it('다른 설정의 보내기로 보관된 묶음도 종료 전 누락된 판 표식을 복구한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '보내기 복구', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    await seedTouch(asset, image)
    const interrupted = () => { throw new Error('발행 직후 종료') }
    await expect(writeExportBundle(lib, target.assetId, { afterPublish: interrupted })).rejects.toThrow('발행 직후 종료')
    await switchRigConfiguration(target, { ...newBody, reuseBasis: true })
    expect((await writeExportBundle(lib, target.assetId)).exportJson.exportVersion).toBe(2)
    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    const restored = await openAsset(lib, target.assetId)
    const stage = new StageStore<PixelDocument>(restored, '04-touch')
    expect(await exportedAs(stage, 1)).toBe(1)
    await stage.commitVersion('human')
    expect((await writeExportBundle(lib, target.assetId)).exportJson.exportVersion).toBe(3)
    expect(JSON.parse(await readFile(join(stage.dir, 'exported', 'v1.json'), 'utf8'))).toMatchObject({ exportVersion: 1 })
  })

})
