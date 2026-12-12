import { drawPose } from '../../src/shared/drawPose'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer, setPlacement } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { createModelMotion, takeModelVersion } from '../../src/core/stages/modelMotion'
import { readMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { readPinned } from '../../src/core/stages/state'
import { buildRigMotion, MODEL_MOTION_NOTICES } from '../../src/core/stages/rigMotion'
import { acceptShortDraw, attachShortShapes, shortShapeId } from '../../src/core/stages/shortShapes'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { confirmTestFit, confirmTestStage, runTestRigStage, seedTouch } from '../fixtures/rigCharacter'
import { tempDir } from './helpers'

// M10e review fixes on a real build (Python): taking a time-only new 판 with shapes attached, a drawing run's result
// taken all or nothing (a failed build keeps the draft, one undo takes it back, cuts the run built are left out), and a
// hand-placed part kept when the shapes are attached again.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

/** A side-view biped whose 04 is its model's own picture, with 모형, 05 and 06 filled from the model and confirmed. */
async function character(lib: Library): Promise<string> {
  const { asset } = await createCharacter(lib.root, { name: '모형 두발', request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true })
  const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  // M50: the 04 picture and the model in the 그리기 자세, so the far leg shows and the leg checks pass.
  const fit: MannequinFit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, box()), rest: drawPose(latestBodyPlan('humanoid')!, { azimuth: 270, elevation: 0 }) }
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  await seedTouch(asset, picture)
  await confirmTestFit(asset, fit)
  for (const id of ['05-joints', '06-parts']) {
    await runTestRigStage(target(id), pythonPath, '관절')
    await confirmTestStage(target(id))
  }
  return asset.meta.assetId
}

const reach = (k: number) => ({ 'arm_r_up.raise': 40 * k, 'arm_r_up.spread': 70 * k, 'arm_l_up.raise': 40 * k, 'arm_l_up.spread': 70 * k })
const reachDoc = (doc: MotionDoc, ms2 = 150): MotionDoc => ({
  ...doc, name: '앞으로 뻗기', loop: false, travel: 0, hit: null,
  cuts: [1, 2, 3, 4].map((n) => ({ id: `c${n}`, label: `컷 ${n}`, ms: n === 2 ? ms2 : 150 })),
  keys: { c1: { pose: {}, ease: 'step' }, c2: { pose: reach(0.5), ease: 'step' }, c3: { pose: reach(1), ease: 'step' }, c4: { pose: { ...reach(1), 'arm_r_up.raise': 45, 'arm_l_up.raise': 45 }, ease: 'step' } }
})

const rigIn = (doc: PixelDocument): RigPartLayer => findRigLayer(doc)!

async function prepareShortMotion(lib: Library) {
  const { root } = lib
  const assetId = await character(lib)
  const motionId = await startMotion(lib, 'humanoid-stand')
  let view = await openLibraryDoc(lib, 'motion', motionId)
  view = await actLibraryDoc(lib, 'motion', motionId, { type: 'edit', hash: view.hash, reason: '시험', document: reachDoc(view.document as MotionDoc) })
  await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: view.hash })
  const made = await createModelMotion({ root, assetId }, { motionId, name: '앞으로 뻗기' }, options)
  const asset = await openAsset(lib, assetId)
  const stage = new StageStore<PixelDocument>(asset, made.stageId)
  const target = { root, assetId, stageId: made.stageId }
  // The first build, as the run does after the pose review.
  const settings = await readMotion(stage)
  const setup = (await readPinned(asset, settings.source)).document
  const document = pixelDocument(setup.width, setup.height, setup.palette)
  document.frames = settings.plan.rows.map(({ durationMs }, i) => ({ id: settings.model!.cutIds[i], durationMs }))
  document.layers = [{ ...structuredClone(rigIn(setup)), frames: {}, poses: {} }]
  document.ramps = setup.ramps
  const dir = await tempDir()
  const first = await buildRigMotion({ asset, setup, document, plan: settings.plan as never, cuts: document.frames.map((f) => f.id), notices: MODEL_MOTION_NOTICES }, dir, options, null)
  await stage.replaceDraft(first.document, 'human', { inputs: [settings.source, settings.model!.mannequin], startedFrom: settings.source }, null)
  expect(settings.model!.shapes!.length).toBeGreaterThan(0)
  await attachShortShapes(target, options)
  return { assetId, stageId: stage.stageId, motionId }
}

/** The run's document: one group shape with a cell painted, and a cut the run built to look at moved. */
async function drawnByRun(asset: AssetHandle, stage: StageStore<PixelDocument>, draft: PixelDocument): Promise<{ document: PixelDocument; part: string; shapeId: string }> {
  const settings = await readMotion(stage)
  const group = settings.model!.shapes![0]
  const document = structuredClone(draft)
  const layer = rigIn(document)
  const shape = layer.shapes.find((s) => s.id === shortShapeId(group))!
  const image = decodePng(await asset.blobs.get(shape.image))
  // A palette colour other than the cell's own, so the drawing really changes.
  const at = (image.width * shape.pivot!.y + shape.pivot!.x) * 4
  const own = `#${[0, 1, 2].map((c) => image.data[at + c].toString(16).padStart(2, '0')).join('')}`
  setPixel(image, shape.pivot!.x, shape.pivot!.y, draft.palette.find((c) => c.toLowerCase() !== own)!)
  shape.image = await asset.blobs.put(encodePng(image), 'png')
  shape.touched = true
  const cut = group.cutIds[0]
  layer.frames[cut] = layer.frames[cut].map((p) => ({ ...p, x: p.x + 5 }))
  return { document, part: group.part, shapeId: shape.id }
}


async function placePartByHand(stage: StageStore<PixelDocument>) {
  const settings = await readMotion(stage)
  const group = settings.model!.shapes![0]
  const cut = group.cutIds[0]
  const draft = (await stage.readDraft()).document
  const layer = rigIn(draft)
  const place = layer.frames[cut].find((p) => p.partId === group.part)!
  const now = { shapeId: place.shapeId, x: place.x, y: place.y, z: place.z }
  const handX = now.x + 2
  await stage.applyEdit({ author: 'human', reason: '손 배치', baseHash: documentHash(draft), changes: setPlacement(draft, layer.id, cut, group.part, { before: now, after: { ...now, x: handX } }) })
  return { part: group.part, cut, handX }
}

async function redrawAndAttach(asset: AssetHandle, stage: StageStore<PixelDocument>, target: Parameters<typeof attachShortShapes>[0]) {
  const draft = (await stage.readDraft()).document
  const { document } = await drawnByRun(asset, stage, draft)
  const index = draft.layers.findIndex((l) => l.kind === 'rig-part')
  const shapes = rigIn(document).shapes
  await stage.saveEdit({ author: 'human', reason: '모양 손질', baseHash: documentHash(draft), changes: [{ type: 'value', path: ['layers', index, 'shapes'], before: rigIn(draft).shapes as never, after: shapes as never }] })
  await attachShortShapes(target, options)
}

describe.skipIf(!pythonPath)('새로 그릴 모양: 받기, 새 판, 손 배치 (M10e 리뷰)', () => {
  const copyBaseline = libraryBaseline(prepareShortMotion)

  async function copyShortMotion() {
    const { lib, ids: { assetId, stageId, motionId } } = await copyBaseline()
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, stageId)
    return { lib, asset, stage, target: { root: lib.root, assetId, stageId }, motionId }
  }

  it('AI 그림 받기: 다시 짓기가 실패하면 작업본이 그대로, 성공하면 편집 한 건이고 AI가 지은 컷은 넣지 않는다', async () => {
    const { asset, stage } = await copyShortMotion()
    const draft = (await stage.readDraft()).document
    const settings = await readMotion(stage)
    const { document, part, shapeId } = await drawnByRun(asset, stage, draft)
    await expect(acceptShortDraw(asset, stage, settings, draft, document, [part], 'run-bad', { ...options, pythonPath: '/no/such/python' })).rejects.toThrow()
    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(draft))
    expect((await readMotion(stage)).model!.shortDrawn).toEqual(settings.model!.shortDrawn)

    const edits = (await stage.readDraft()).history.done.length
    await acceptShortDraw(asset, stage, settings, draft, document, [part], 'run-ok', options)
    const taken = await stage.readDraft()
    expect(taken.history.done.length).toBe(edits + 1)
    const layer = rigIn(taken.document)
    expect(layer.shapes.find((s) => s.id === shapeId)!.image).toEqual(rigIn(document).shapes.find((s) => s.id === shapeId)!.image)
    // The cut the run moved to look at was built again by the app, not taken from the run.
    const cut = settings.model!.shapes![0].cutIds[0]
    expect(layer.frames[cut]).not.toEqual(rigIn(document).frames[cut])

    await stage.undoEdit()
    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(draft))
    expect((await readMotion(stage)).model!.shortDrawn).toEqual(settings.model!.shortDrawn)
    await stage.redo()
  }, 600_000)

  it('다시 붙이기: 바뀐 모양이 없으면 손으로 놓은 부위가 그대로, 모양이 바뀌어도 손으로 놓은 컷은 두고 알린다', async () => {
    const { asset, stage, target } = await copyShortMotion()
    const { part, cut, handX } = await placePartByHand(stage)
    await expect(attachShortShapes(target, options)).rejects.toThrow('바뀐 새 모양이 없어')
    expect(rigIn((await stage.readDraft()).document).frames[cut].find((p) => p.partId === part)!.x).toBe(handX)

    // A person redraws the group's shape: its other cuts are built again, the hand-placed cut stays with a note.
    await redrawAndAttach(asset, stage, target)
    const after = rigIn((await stage.readDraft()).document)
    expect(after.frames[cut].find((p) => p.partId === part)!.x).toBe(handX)
    expect((await readMotion(stage)).model!.cutNotes[cut].some((n) => n.startsWith('손으로 놓은 부위가 있어'))).toBe(true)
  }, 600_000)

  it('모양을 붙인 동작에서 시간만 바꾼 새 판을 받는다', async () => {
    const { lib, asset, motionId, stage, target } = await copyShortMotion()
    const original = (await stage.readDraft()).document
    const settings = await readMotion(stage)
    const { document, part } = await drawnByRun(asset, stage, original)
    await acceptShortDraw(asset, stage, settings, original, document, [part], 'run-ok', options)
    const { cut, handX } = await placePartByHand(stage)
    await redrawAndAttach(asset, stage, target)

    let view = await openLibraryDoc(lib, 'motion', motionId)
    view = await actLibraryDoc(lib, 'motion', motionId, { type: 'edit', hash: view.hash, reason: '컷 2 시간', document: reachDoc(view.document as MotionDoc, 170) })
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: view.hash })
    const before = rigIn((await stage.readDraft()).document)
    const result = await takeModelVersion(target, [], options)
    expect(result.conflicts).toEqual([])
    expect(result.changes).toEqual(['시간만 바뀜 1컷'])
    const draft = (await stage.readDraft()).document
    expect(draft.frames.find((f) => f.id === 'c2')!.durationMs).toBe(170)
    expect(rigIn(draft).frames[cut].find((p) => p.partId === part)!.x).toBe(handX)
    expect(rigIn(draft).frames).toEqual(before.frames)
  }, 600_000)
})
