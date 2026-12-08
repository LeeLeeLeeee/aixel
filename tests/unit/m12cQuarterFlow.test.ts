import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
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
    expect(before.graph).toMatchObject({ mannequinAddable: true, mannequinNeedsBody: true, partRigAddable: false })
    await expect(addMannequin(target(TOUCH))).rejects.toThrow('몸 구조를 골라')
    await expect(addMannequin(target(TOUCH), { id: 'humanoid', version: 99 })).rejects.toThrow('이 앱에 없는 몸 틀')

    await addMannequin(target(TOUCH), plan('humanoid'))
    const meta = (await reopen()).meta
    expect(meta).toMatchObject({ mannequin: true, bodyPlan: plan('humanoid') })
    expect(meta.partRig).toBeUndefined()
    const { graph } = await listStages(target(TOUCH))
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', MANNEQUIN_STAGE])
    expect(graph.exportStage).toBe(TOUCH)
    expect(graph).toMatchObject({ mannequinAddable: false, partRigAddable: true })

    // The 모형 draft reads the chosen plan; its ground stands under the feet, not the middle of feet and book.
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await new StageStore<PixelDocument>(await reopen(), MANNEQUIN_STAGE).readDraft()
    const fit = mannequinLayer(draft.document)!.layer.mannequin
    expect(fit.template).toBe('humanoid')
    const picture = figureWithBook()
    expect(fit.ground.x).toBeCloseTo(fitToBox(fit, opaqueBox(picture)!).ground.x - 7, 3)
  })

  it('부위 리그 더하기는 모형의 몸으로 05, 06을 넣고, 06을 확정하기 전에는 04 동작과 내보내기를 바꾸지 않는다', async () => {
    const { asset, target, reopen } = await rigless()
    const { stageId } = await createMotion(target(TOUCH), { name: '걷기', description: '천천히 걷기', frameCount: 2, loop: true })
    await expect(addPartRig(target(TOUCH))).rejects.toThrow('몸 구조를 먼저')
    await addMannequin(target(TOUCH), plan('humanoid'))
    await addPartRig(target(TOUCH))

    const after = await reopen()
    expect(after.meta).toMatchObject({ partRig: 'biped', partRigAdded: true, mannequin: true })
    expect(after.meta.bodyPlan).toBeUndefined()
    const { graph } = await listStages(target(TOUCH))
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', MANNEQUIN_STAGE, '05-joints', '06-parts'])
    expect(graph.partRigAddable).toBe(false)
    expect(await exportStageOf(after)).toBe(TOUCH)
    const motion = (await listMotions(target(TOUCH))).motions.find((item) => item.stageId === stageId)
    expect(motion?.upstreamChanged).toBe(false)
    await expect(addPartRig(target(TOUCH))).rejects.toThrow('이미 부위 리그가')

    // The first confirmed 06 takes over the bundle.
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    await parts.createDraft(pixelDocument(64, 64, [RED]), 'human', { inputs: [], startedFrom: null })
    await parts.commitVersion('human')
    expect(await exportStageOf(await reopen())).toBe('06-parts')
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

describe('M12c 바닥 기준', () => {
  it('바닥 기준 가로는 칠한 칸 전체가 아니라 아래 줄의 발 가운데다', () => {
    const picture = figureWithBook()
    const box = opaqueBox(picture)!
    expect((box.left + box.right + 1) / 2).toBe(39)
    expect(footCenter(picture, box)).toBe(32)
  })

  it('04에 맞추기는 키와 바닥 줄을 맞추고 가로는 모형 가운데를 발 가운데에 둔다', () => {
    const picture = figureWithBook()
    const base = { template: 'humanoid', templateVersion: plan('humanoid').version, body: {}, joints: {}, extras: [], rest: {}, view: { azimuth: 315, elevation: 30 }, scale: 40, ground: { x: 0, y: 0 } }
    const box = opaqueBox(picture)!
    const old = fitToBox(base, box)
    const placed = fitToPicture(base, picture)!
    // The box's middle is 39, the feet's 32: the model moves 7 cells left; its height and floor stay.
    expect(placed.ground.x).toBeCloseTo(old.ground.x - 7, 3)
    expect(placed.ground.y).toBe(old.ground.y)
    expect(placed.scale).toBe(old.scale)
    // Feet in the box's middle: the same as before.
    const plain = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(plain, x, y, RED)
    expect(fitToPicture(base, plain)).toEqual(fitToBox(base, opaqueBox(plain)!))
    expect(fitToPicture(base, blankImage(8, 8))).toBeNull()
  })
})
