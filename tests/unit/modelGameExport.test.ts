import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { bundleHistory, readPublishedBundle, writeExportBundle } from '../../src/core/exportBundle'
import { actLibraryDoc } from '../../src/core/mannequinLibrary'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { motionReferenceImage, motionStageId, readMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { poseSession } from '../../src/core/stages/motionPose'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { topDownPerson } from '../fixtures/topDownPerson'

it('확정 기준 그림과 새 공격 자세의 게임 크기 컷을 v3 묶음에 보낸다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-model-'))
  try {
    registerBuiltinMethods()
    const lib = await createLibrary(join(dir, 'library'), '모형 보내기 시험')
    const { assetId } = await topDownPerson(lib)
    const target = { root: lib.root, assetId }
    const pose = await poseSession(target, { type: 'create', name: '공격', request: '', template: 'humanoid-attack' }, { resourceRoot: resolve('.') })
    const { id, hash, document } = pose.view!
    const sent = await writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id, hash } })
    const manifest = sent.exportJson
    const book = JSON.parse(await readFile(join(sent.dir, 'asset.json'), 'utf8'))
    expect(manifest.version).toBe(3)
    const asset = await openAsset(lib, assetId)
    expect(await bundleHistory(asset, await readPublishedBundle(asset, 't'))).toEqual([])
    expect(asset.meta.motions['공격']).toBeUndefined()
    expect(book.motions['기준그림'].pictureSource).toBeUndefined()
    const doc = document as MotionDoc
    const { cuts } = doc
    for (const name of ['공격', '공격-e', '공격-n']) {
      const layout = book.motions[name]
      expect(layout).toMatchObject({ pictureSource: 'model', frameCount: cuts.length, durations: cuts.map(({ ms }) => ms) })
      expect(manifest.motions[name].cutIds).toEqual(cuts.map(({ id }) => id))
      expect(manifest.files[`${name}.png`]).toBeDefined()
      const png = decodePng(await readFile(join(sent.dir, `${name}.png`)))
      expect([png.width, png.height]).toEqual([layout.frameWidth * cuts.length, layout.frameHeight])
      expect(png.data.some((byte, index) => index % 4 === 3 && byte > 0)).toBe(true)
    }
    const oldAttack = await readFile(join(sent.dir, '공격.png'))
    await actLibraryDoc(lib, 'motion', id, {
      type: 'edit', hash, reason: '컷 시간',
      document: { ...doc, cuts: cuts.map((cut, i) => i ? cut : { ...cut, ms: cut.ms + 50 }) }
    })
    await expect(writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id, hash } })).rejects.toThrow('자세가 바뀌었습니다.')
    const next = await poseSession(target, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, { resourceRoot: resolve('.') })
    const nextSent = await writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id: next.view!.id, hash: next.view!.hash } })
    expect(nextSent.exportJson.exportVersion).toBe(2)
    expect(nextSent.exportJson.motions['공격']).toEqual(manifest.motions['공격'])
    expect(await readFile(join(nextSent.dir, '공격.png'))).toEqual(oldAttack)
    const nextBook = JSON.parse(await readFile(join(nextSent.dir, 'asset.json'), 'utf8'))
    expect(nextBook.motions['공격']).toEqual(book.motions['공격'])
    expect(nextBook.motions['걷기']).toMatchObject({ pictureSource: 'model', strides: expect.arrayContaining([expect.any(Number)]) })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 15_000)

async function confirmPictures(lib: Library, assetId: string, names: string[]) {
  const asset = await openAsset(lib, assetId)
  for (const name of names) {
    const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
    const settings = await readMotion(stage)
    const source = await new StageStore<PixelDocument>(asset, settings.source.stageId).readVersion(settings.source.version)
    const dir = settings.dir
    const image = await motionReferenceImage(asset, source.document, dir)
    const draft = pixelDocument(image.width, image.height, source.document.palette)
    const cuts = settings.aiPlan!.cuts
    draft.frames = cuts.map(({ cutId, durationMs }) => ({ id: cutId, durationMs }))
    const reference = await asset.blobs.put(encodePng(image), 'png')
    draft.layers = [{ id: 'fixture-art', kind: 'pixel', visible: true, name: '확정 그림', cels: Object.fromEntries(
      draft.frames.map(({ id }) => [id, { image: reference, x: 0, y: 0, z: 0 }])
    ) }]
    await stage.createDraft(draft, 'human', { inputs: [settings.source], startedFrom: null })
    await stage.commitVersion('human')
  }
}

it('모형을 보낸 자세를 그리면 바꾼 컷 시간과 기존 ID를 이어받는다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-model-art-'))
  try {
    registerBuiltinMethods()
    const root = join(dir, 'library')
    const lib = await createLibrary(root, '모형 그림 교체 시험')
    const { assetId } = await topDownPerson(lib)
    const target = { root, assetId }
    const options = { resourceRoot: resolve('.') }
    const pose = await poseSession(target, { type: 'create', name: '공격', request: '', template: 'humanoid-attack' }, options)
    const { id, hash, document } = pose.view!
    const before = (await writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id, hash } })).exportJson
    const doc = document as MotionDoc
    const cuts = doc.cuts.map((cut, i) => i ? cut : { ...cut, ms: cut.ms + 50 })
    const edited = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash, reason: '컷 시간', document: { ...doc, cuts } })
    await poseSession(target, { type: 'draw', id, hash: edited.hash }, options)
    const names = ['공격', '공격-e', '공격-n']
    await confirmPictures(lib, assetId, names)
    const sent = await writeExportBundle(lib, assetId, { exportGameId: 't' })
    expect(sent.exportJson.version).toBe(2)
    expect(sent.exportJson.exportVersion).toBe(2)
    const book = JSON.parse(await readFile(join(sent.dir, 'asset.json'), 'utf8'))
    for (const name of names) {
      expect(sent.exportJson.motions[name]).toEqual(before.motions[name])
      expect(book.motions[name].pictureSource).toBeUndefined()
      expect(book.motions[name].durations).toEqual(cuts.map(({ ms }) => ms))
    }
    const reopened = await poseSession(target, { type: 'open', id }, options)
    expect(reopened.modelSendWhy).toContain('이미 그림이 확정된 동작')
    await expect(writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id, hash: reopened.view!.hash } })).rejects.toThrow(reopened.modelSendWhy)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 15_000)
