import { join } from 'node:path'
import { readFile, rm } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { assetPaths, openAsset } from '../../src/core/asset'
import { bundleHistory, readPublishedBundle, writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { registerBuiltinMethods } from '../../src/core/methods'
import { pixelDocument } from '../../src/core/stages/pictures'
import { readAssetInputVersion } from '../../src/core/stages/assetInputs'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'

import { createCharacter } from '../../src/core/stages/character'
import { listRigConfigurations, switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { versionRef } from '../../src/core/stages/state'
import { seedTouch } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

registerBuiltinMethods()

describe('몸 설정 전환', () => {
  it('옛 설정을 읽을 때 쓰지 않고, 바꾼 뒤 이전 판과 손수정 작업본을 복원한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      gameId: null, name: '시험 캐릭터', request: '사람', partRig: 'biped', initialPose: 't'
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

    const change = { expected: 1, body: { partRig: 'quadruped' as const }, initialPose: { description: '네 발' }, reuseBasis: true }
    const runPath = join(asset.dir, 'runs', 'waiting', 'run.json')
    await writeJsonAtomic(runPath, { view: { state: 'done', decision: 'waiting', target: {} } })
    await expect(switchRigConfiguration(target, change)).rejects.toThrow('받은 결과를 선택하거나 버린 뒤')
    await rm(runPath)
    await switchRigConfiguration(target, change)
    await expect(later.commitVersion('human')).rejects.toThrow('몸 설정이 바뀌었습니다.')
    const changed = await openAsset(lib, target.assetId)
    expect(changed.meta.partRig).toBe('quadruped')
    expect((await new StageStore(changed, '04-touch').latestVersion())?.documentHash).toBe(before.documentHash)
    expect(await new StageStore(changed, '05-joints').hasDraft()).toBe(false)

    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    const restored = await openAsset(lib, target.assetId)
    expect(restored.meta.initialPose).toBe('t')
    expect(await new StageStore<PixelDocument>(restored, '05-joints').readDraft()).toEqual(draft)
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
    const pinned = await readAssetInputVersion(lib, versionRef(asset, joint))
    expect(pinned.version.documentHash).toBe(joint.documentHash)
    const second = await writeExportBundle(lib, assetId)
    expect(second.exportJson).toMatchObject({ exportVersion: 2, rigConfiguration: 2 })
    expect(second.exportJson.files).not.toEqual(first.exportJson.files)
    expect(await readFile(join(asset.dir, 'sent-bundles', '1', 'bundle', 'export.json'))).toEqual(firstBytes)

    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    const restored = await openAsset(lib, assetId)
    const restoredParts = (await new StageStore(restored, '06-parts').latestVersion())!
    expect(restoredParts.inputs).toEqual([versionRef(asset, joint)])
    expect((await new StageStore<PixelDocument>(restored, '05-joints').readVersion(joint.version)).inputs).toEqual([versionRef(asset, touch)])
    const third = await writeExportBundle(lib, assetId)
    expect(third.exportJson).toMatchObject({ exportVersion: 3, rigConfiguration: 1 })
    expect(third.exportJson.files).toEqual(first.exportJson.files)
    expect((await bundleHistory(restored, await readPublishedBundle(restored))).map(row => row.exportVersion)).toEqual([3, 2, 1])
  })
})
