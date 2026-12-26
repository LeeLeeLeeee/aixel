import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { directionsLink } from '../../src/core/exportBundle'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { addMannequin, addPartRig, createCharacter, listStages, openStage } from '../../src/core/stages'
import { exportStageOf } from '../../src/core/stages/kinds'
import { createMotion, listMotions } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { fitToPicture, footCenter, opaqueBox } from '../../src/shared/mannequinHandles'
import { fitToBox } from '../../src/shared/mannequinModel'
import { PIXEL_CHARACTER_BASE, type StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempLibrary } from './helpers'

const TOUCH = PIXEL_CHARACTER_BASE[3]

/** A figure standing on x 26..37 (rows 8..59) holding a book out to its right (x 38..51, rows 24..35). */
function figureWithBook() {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, RED)
  for (let y = 24; y < 36; y++) for (let x = 38; x < 52; x++) setPixel(image, x, y, DARK)
  return image
}

/** A character drawn without a part rig, its 04 confirmed (the steps before it are not needed here). */
async function rigless() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '책 든 사람', request: '책을 든 사람', gameId: null })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const image = await asset.blobs.put(encodePng(figureWithBook()), 'png')
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(pixelDocument(64, 64, [RED, DARK], image), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const reopen = () => openAsset(lib, asset.meta.assetId)
  return { lib, asset, target, reopen }
}

const plan = (id: string) => {
  const found = latestBodyPlan(id)!
  return { id: found.id, version: found.version }
}

describe('M12c 부위 리그 없는 캐릭터의 모형', () => {
  it('몸 구조를 골라 모형 단계만 더하고 04, 동작, 내보내기는 그대로 둔다', async () => {
    const { target, reopen } = await rigless()
    const before = await listStages(target(TOUCH))
    // M12d 이어서: without a 모형 the part rig on offer is 직접 구성.
    expect(before.graph).toMatchObject({ mannequinAddable: true, mannequinNeedsBody: true, partRigAddable: true })
    await expect(addMannequin(target(TOUCH))).rejects.toThrow('몸 틀을 골라')
    await expect(addMannequin(target(TOUCH), { id: 'humanoid', version: 99 })).rejects.toThrow('이 앱에 없는 몸 틀')

    await addMannequin(target(TOUCH), plan('humanoid'))
    const meta = (await reopen()).meta
    expect(meta).toMatchObject({ mannequin: true, bodyPlan: plan('humanoid') })
    expect(meta.partRig).toBeUndefined()
    const { graph } = await listStages(target(TOUCH))
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-layers', MANNEQUIN_STAGE])
    expect(graph.exportStage).toBe(TOUCH)
    expect(graph).toMatchObject({ mannequinAddable: false, partRigAddable: true })

    // The 모형 draft reads the chosen plan; its ground stands under the feet, not the middle of feet and book.
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await new StageStore<PixelDocument>(await reopen(), MANNEQUIN_STAGE).readDraft()
    const fit = mannequinLayer(draft.document)!.layer.mannequin
    expect(fit.template).toBe('humanoid')
    const picture = figureWithBook()
    expect(fit.ground.x).toBeCloseTo(fitToBox(fit, opaqueBox(picture)!).ground.x - 6.5, 3)
  })

  it('부위 리그 더하기는 모형의 몸으로 05, 06을 넣고, 06을 확정하기 전에는 동작과 내보내기를 바꾸지 않는다', async () => {
    const { asset, target, reopen } = await rigless()
    const { stageId } = await createMotion(target(TOUCH), { name: '걷기', description: '천천히 걷기', frameCount: 2, loop: true })
    // A 07 confirmed on 04 before the rig: its directions must not drop out of the 06 bundle unsaid.
    const touchVersion = (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())!
    const turns = new StageStore<PixelDocument>(asset, '07-directions')
    const drawnDoc = pixelDocument(64, 64, [RED])
    await turns.createDraft({ ...drawnDoc, directions: { set: 'quarter', base: 'se', drawn: { ne: drawnDoc.frames[0].id }, flip: {} } }, 'human',
      { inputs: [{ assetId: asset.meta.assetId, stageId: TOUCH, version: touchVersion.version, hash: touchVersion.documentHash }], startedFrom: null })
    await turns.commitVersion('human')
    await addMannequin(target(TOUCH), plan('humanoid'))
    await addPartRig(target(TOUCH))

    const after = await reopen()
    expect(after.meta).toMatchObject({ partRig: 'biped', partRigAdded: true, mannequin: true })
    expect(after.meta.bodyPlan).toBeUndefined()
    const { graph } = await listStages(target(TOUCH))
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-layers', MANNEQUIN_STAGE, '05-joints', '06-parts'])
    expect(graph.partRigAddable).toBe(false)
    expect(await exportStageOf(after)).toBe(TOUCH)
    const motion = (await listMotions(target(TOUCH))).motions.find((item) => item.stageId === stageId)
    expect(motion?.upstreamChanged).toBe(false)
    await expect(addPartRig(target(TOUCH))).rejects.toThrow('이미 부위 리그가')

    // The first confirmed 06 takes over the bundle.
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    await parts.createDraft(pixelDocument(64, 64, [RED]), 'human', { inputs: [], startedFrom: null })
    const firstParts = await parts.commitVersion('human')
    expect(await exportStageOf(await reopen())).toBe('06-parts')
    const link = await directionsLink(await reopen(), firstParts)
    expect(link.directions).toBeNull()
    expect(link.stale).toContain('방향 1판은 손질 1판에서 그렸고, 묶음은 이제 부위 1판에서 나갑니다')
    expect(link.stale).toContain('방향 단계를 부위에서 다시 확정한 뒤 보내 주세요')
  })

  it('사람형, 네발 말고 다른 몸은 직접 구성 리그와 몸 틀을 그대로 쓴다', async () => {
    const { target, reopen } = await rigless()
    await addMannequin(target(TOUCH), plan('quadruped'))
    await addPartRig(target(TOUCH))
    expect((await reopen()).meta).toMatchObject({ partRig: 'quadruped' })

    const other = await rigless()
    await addMannequin(other.target(TOUCH), plan('fish'))
    await addPartRig(other.target(TOUCH))
    expect((await other.reopen()).meta).toMatchObject({ partRig: 'custom', bodyPlan: plan('fish') })
  })
})

describe('M12d 이어서: 모형 없이 직접 구성 부위 리그 (게)', () => {
  it('모형이 없는 캐릭터는 몸 틀 없는 직접 구성 리그로 05, 06을 받고, 모형은 06에서 몸 틀을 만든 뒤에 붙는다', async () => {
    const { target, reopen } = await rigless()
    await addPartRig(target(TOUCH))
    const meta = (await reopen()).meta
    expect(meta).toMatchObject({ partRig: 'custom', partRigAdded: true })
    expect(meta.bodyPlan).toBeUndefined()
    expect(meta.mannequin).toBeUndefined()
    const { graph } = await listStages(target(TOUCH))
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-layers', '05-joints', '06-parts'])
    // The app asks before this: the 모형 button goes away until 06 makes a body plan (리뷰 중간 1).
    expect(graph).toMatchObject({ mannequinAddable: false, partRigAddable: false })
  })
})

describe('M12c 바닥 기준', () => {
  it('바닥 기준 가로는 칠한 칸 전체가 아니라 아래 절반의 몸 가운데다', () => {
    const picture = figureWithBook()
    const box = opaqueBox(picture)!
    expect((box.left + box.right + 1) / 2).toBe(39)
    expect(footCenter(picture, box)).toBe(32.5)
  })

  it('발보다 아래로 내려온 가는 소품은 바닥 기준을 끌고 가지 않는다', () => {
    // Body x 26..37 standing to row 55; a sword held low, x 8..9 down to row 62 (the bottom rows hold only the sword).
    const picture = blankImage(64, 64)
    for (let y = 8; y < 56; y++) for (let x = 26; x < 38; x++) setPixel(picture, x, y, RED)
    for (let y = 40; y < 63; y++) for (let x = 8; x < 10; x++) setPixel(picture, x, y, DARK)
    const center = footCenter(picture, opaqueBox(picture)!)
    expect(center).toBeGreaterThanOrEqual(26)
    expect(center).toBeLessThanOrEqual(38)
  })

  it('04에 맞추기는 키와 바닥 줄을 맞추고 가로는 모형 가운데를 발 가운데에 둔다', () => {
    const picture = figureWithBook()
    const base = { template: 'humanoid', templateVersion: plan('humanoid').version, body: {}, joints: {}, extras: [], rest: {}, view: { azimuth: 315, elevation: 30 }, scale: 40, ground: { x: 0, y: 0 } }
    const box = opaqueBox(picture)!
    const old = fitToBox(base, box)
    const placed = fitToPicture(base, picture)!
    // The box's middle is 39, the body's 32.5: the model moves 6.5 cells left; its height and floor stay.
    expect(placed.ground.x).toBeCloseTo(old.ground.x - 6.5, 3)
    expect(placed.ground.y).toBe(old.ground.y)
    expect(placed.scale).toBe(old.scale)
    // Symmetric across: the same as before.
    const plain = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(plain, x, y, RED)
    expect(fitToPicture(base, plain)).toEqual(fitToBox(base, opaqueBox(plain)!))
    expect(fitToPicture(base, blankImage(8, 8))).toBeNull()
  })
})
