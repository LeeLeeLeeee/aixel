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
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng, paste, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { addMannequin, createCharacter } from '../../src/core/stages'
import { motionReferenceImage, motionStageId, readMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import { movedPose } from '../../src/core/stages/planCanvas'
import { planPose } from '../../src/core/stages/poseMotion'
import { drawPoses } from '../../src/core/stages/poseSheet'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import type { Direction } from '../../src/shared/rig'
import { confirmTestFit, seedTouch } from '../fixtures/rigCharacter'
import { topDownPerson } from '../fixtures/topDownPerson'
import { writeTestProfile } from './helpers'

async function referenceCuts(asset: Awaited<ReturnType<typeof openAsset>>, id: string, canvas: { width: number; height: number }, wide: number, dir?: Direction) {
  const session = await poseContext(asset, id)
  const { pose, frames, share } = (await planPose(asset, session, 0, dir, 'game'))!
  const fitted = { ...pose, fit: { ...pose.fit, scale: pose.fit.scale * share } }
  return { pose, pictures: await drawPoses(movedPose(fitted, { wide, tall: 0 }), frames, canvas, 1) }
}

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
    const guideSoles = {
      s: [47, 39, 59, 59, 39],
      e: [59, 56, 59, 59, 56],
      n: [59, 59, 58, 57, 59]
    }
    const guideBottoms = {
      s: [47, 44, 59, 59, 51],
      e: [59, 56, 59, 59, 57],
      n: [59, 59, 58, 57, 59]
    }
    for (const dir of ['s', 'e', 'n'] as const) {
      const name = dir === 's' ? '공격' : `공격-${dir}`
      const layout = book.motions[name]
      expect(layout).toMatchObject({ pictureSource: 'model', frameCount: cuts.length, durations: cuts.map(({ ms }) => ms) })
      expect(manifest.motions[name].cutIds).toEqual(cuts.map(({ id }) => id))
      expect(manifest.files[`${name}.png`]).toBeDefined()
      const png = decodePng(await readFile(join(sent.dir, `${name}.png`)))
      expect([png.width, png.height]).toEqual([layout.frameWidth * cuts.length, layout.frameHeight])
      const { pictures } = await referenceCuts(asset, id, { width: layout.frameWidth, height: 64 }, (layout.frameWidth - 64) / 2, dir === 's' ? undefined : dir)
      expect(pictures.map((picture) => opaqueBox(picture)!.bottom)).toEqual(guideBottoms[dir])
      expect(layout.directionGroundY).toBe(59)
      const shifts = guideSoles[dir].map((row) => layout.directionGroundY - row)
      const height = Math.max(64, ...pictures.map((picture, i) => opaqueBox(picture)!.bottom + 1 + shifts[i]))
      expect(layout.frameHeight).toBe(height)
      const expected = blankImage(png.width, height)
      pictures.forEach((picture, i) => paste(expected, picture, i * layout.frameWidth, shifts[i], undefined, true))
      expect(Buffer.from(png.data).equals(Buffer.from(expected.data)), name).toBe(true)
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

it('위에서 본 점프의 공중 컷을 옮기지 않고, 옆모습은 이전 PNG와 바이트가 같다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-model-floor-'))
  try {
    const top = await createLibrary(join(dir, 'top'), '점프 시험')
    const { assetId } = await topDownPerson(top)
    const options = { resourceRoot: resolve('.') }
    // A longer step moves every other cut up from above, and the airborne one would leave the picture.
    const jump = await poseSession({ root: top.root, assetId }, { type: 'create', name: '점프', request: '', template: 'humanoid-attack', values: { step: 0.42 } }, options)
    const { id, hash, document } = jump.view!
    const jumpDoc = document as MotionDoc
    const air = 0
    const airborne = await actLibraryDoc(top, 'motion', id, {
      type: 'edit', hash, reason: '공중 컷',
      document: { ...jumpDoc, cuts: jumpDoc.cuts.map((cut, i) => i === air ? { ...cut, air: true, support: [] } : cut) }
    })
    const topBundle = await writeExportBundle(top, assetId, { exportGameId: 't', modelPose: airborne })
    const topLayout = JSON.parse(await readFile(join(topBundle.dir, 'asset.json'), 'utf8')).motions['점프']
    const { frameWidth } = topLayout
    const png = decodePng(await readFile(join(topBundle.dir, '점프.png')))
    const referenceJump = await referenceCuts(await openAsset(top, assetId), id, { width: frameWidth, height: 64 }, (frameWidth - 64) / 2)
    const airPicture = referenceJump.pictures[air]
    const actual = blankImage(frameWidth, png.height)
    paste(actual, png, -frameWidth * air, 0, undefined, true)
    const expected = blankImage(frameWidth, png.height)
    paste(expected, airPicture, 0, 0, undefined, true)
    expect(referenceJump.pose.support[jumpDoc.cuts[air].id]).toEqual([])
    expect(opaqueBox(airPicture)!.bottom).toBeLessThan(topLayout.directionGroundY)
    expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true)

    const side = await createLibrary(join(dir, 'side'), '옆모습 시험')
    await writeTestProfile(side, 't')
    const { asset } = await createCharacter(side.root, { name: '옆모습', request: '오른쪽을 보는 사람', gameId: 't' })
    const target = { root: side.root, assetId: asset.meta.assetId }
    const box = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
    const sidePose = { 'leg_l_up.raise': 20, 'leg_r_up.raise': -20, 'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15 }
    const fit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, box), rest: sidePose }
    await seedTouch(asset, guideImage(fit, fit.rest, box.width, box.height, { joints: false }))
    await addMannequin(target, { id: fit.template, version: fit.templateVersion })
    await confirmTestFit(asset, fit)
    const attack = await poseSession(target, { type: 'create', name: '공격', request: '', template: 'humanoid-attack' }, options)
    const sideBundle = await writeExportBundle(side, target.assetId, { exportGameId: 't', modelPose: attack.view! })
    const sidePng = await readFile(join(sideBundle.dir, '공격.png'))
    const { width, height } = decodePng(sidePng)
    expect(height).toBe(box.height)
    const sideWidth = width / (attack.view!.document as MotionDoc).cuts.length
    const reference = await referenceCuts(await openAsset(side, target.assetId), attack.view!.id, { width: sideWidth, height: box.height }, (sideWidth - box.width) / 2)
    expect(reference.pose.fit.view.elevation).toBe(0)
    const sheet = blankImage(width, height)
    reference.pictures.forEach((picture, i) => paste(sheet, picture, i * sideWidth, 0, undefined, true))
    expect(sidePng.equals(encodePng(sheet))).toBe(true)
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
