import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { exportStageOf } from '../../src/core/stages/kinds'
import { writeExportBundle } from '../../src/core/exportBundle'
import { createLibrary, openLibrary, readCharacterElevation, saveCharacterElevation } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { InputRef } from '../../src/core/stage'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideImage, guidePng, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, listStages, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { directionPartsInputs, directionPlacements, directionTargets, flipNotice, nearSides, writeDirectionGuides } from '../../src/core/stages/directionParts'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { findMotions, openMotion, readMotion } from '../../src/core/stages/motions'
import { assetGameState, sendToGame } from '../../src/core/sendToGame'
import { pixelDocument } from '../../src/core/stages/pictures'
import { buildRigMotion, MODEL_MOTION_NOTICES } from '../../src/core/stages/rigMotion'
import { readPinned, versionRef } from '../../src/core/stages/state'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { posedModel, projectJoints, screenBounds } from '../../src/shared/mannequinModel'
import type { Direction } from '../../src/shared/rig'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { DIRECTION_WORDS, directionSetWhy, DIRECTIONS_STAGE, partsStageDirection, withFlips } from '../../src/shared/rig'
import { EditorSession } from '../../src/main/editorService'
import { colorsOf, seedTouch } from '../fixtures/rigCharacter'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

const QUARTER = { azimuth: 315, elevation: 30 }
const quarterFit = (): MannequinFit => ({ ...initialFit('humanoid', QUARTER, box()), rest: {} })

describe('여러 방향의 바탕 (M10f)', () => {
  it('그리지 않은 거울 방향만 뒤집기로 채운다', () => {
    expect(withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} }).flip).toEqual({ sw: 'se', nw: 'ne' })
    expect(withFlips({ set: 'quarter', base: 'se', drawn: {}, flip: { nw: 'ne' } }).flip).toEqual({ sw: 'se' })
    expect(withFlips({ set: 'top-down', base: 'e', drawn: { s: 'a', n: 'b' }, flip: {} }).flip).toEqual({ w: 'e' })
    expect(withFlips({ set: 'top-down', base: 's', drawn: { e: 'a' }, flip: {} }).flip).toEqual({ w: 'e' })
  })

  it('쿼터뷰 부위 캐릭터는 모형이 있을 때만 방향 세트를 붙인다', () => {
    const quarterGame = { view: 'top' as const, camera: 'quarter' as const }
    expect(directionSetWhy(quarterGame, true, 'quarter')).toContain('모형 단계')
    expect(directionSetWhy(quarterGame, true, 'quarter', true)).toBeNull()
    expect(partsStageDirection('08-parts-ne')).toBe('ne')
    expect(partsStageDirection('08-parts-up')).toBeNull()
    expect(partsStageDirection('06-parts')).toBeNull()
  })

  it('모형을 방향으로 돌리면 방위각만 바뀐다', () => {
    const fit = quarterFit()
    expect(fitFacing(fit, 'se', 'ne').view).toEqual({ azimuth: 225, elevation: 30 })
    expect(fitFacing(fit, 'se', 'sw').view).toEqual({ azimuth: 45, elevation: 30 })
    expect(fitFacing({ ...fit, view: { azimuth: 300, elevation: 40 } }, 'se', 'ne').view).toEqual({ azimuth: 210, elevation: 40 })
    expect(fitFacing(fit, 'se', 'ne').scale).toBe(fit.scale)
  })

  it('방향 그림의 키와 발 줄은 투영이 바뀐 만큼 기준 그림에서 바뀐다', () => {
    const fit = { ...initialFit('quadruped', { azimuth: 270, elevation: 50 }, box()), rest: {} }
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const targets = directionTargets(fit, 'e', ['e', 's', 'n'], picture)
    // The base keeps its own box.
    let top = 64, bottom = -1
    for (let i = 0; i < 64 * 64; i++) if (picture.data[i * 4 + 3]) { top = Math.min(top, Math.floor(i / 64)); bottom = Math.max(bottom, Math.floor(i / 64)) }
    expect(targets.e).toMatchObject({ height: bottom - top + 1, bottom: bottom + 1 })
    // Seen end-on at 50°, the long body runs up the screen, so s and n differ from the side view.
    expect(targets.s!.height).not.toBe(targets.e!.height)
    expect(targets.n!.height).not.toBe(targets.e!.height)
  })

  it('방향을 돌려 투영이 커져도 위아래에 한 줄씩 비운다', () => {
    const picture = blankImage(64, 64)
    for (let y = 1; y < 63; y++) for (let x = 26; x < 38; x++) setPixel(picture, x, y, '#c0602e')
    const fit = { ...initialFit('quadruped', { azimuth: 270, elevation: 50 }, picture), rest: {} }
    const targets = directionTargets(fit, 'e', ['s', 'n', 'e'], picture)
    expect(targets.e).toMatchObject({ height: 62, bottom: 63 })
    for (const target of [targets.s!, targets.n!]) {
      expect(target.bottom).toBeLessThanOrEqual(63)
      expect(target.bottom - target.height).toBeGreaterThanOrEqual(1)
    }
  })

  it('윗줄이 모자란 쿼터뷰는 기존 발 줄에서 키를 줄인다', () => {
    const picture = blankImage(64, 64)
    for (let y = 1; y <= 30; y++) for (let x = 26; x <= 37; x++) setPixel(picture, x, y, '#c0602e')
    const fit = initialFit('humanoid', QUARTER, picture)
    expect(directionTargets(fit, 'se', ['ne'], picture).ne).toMatchObject({ height: 29, bottom: 30 })
  })

  it('경계에서 잘리던 사족 모형을 방향 그림, 가이드와 부위에 같은 자리로 맞춘다', async () => {
    const picture = blankImage(64, 64)
    for (let y = 33; y <= 62; y++) for (let x = 1; x <= 58; x++) setPixel(picture, x, y, '#c0602e')
    const model = { ...initialFit('quadruped', { azimuth: 270, elevation: 50 }, picture), scale: 26, ground: { x: 32, y: 60 } }
    const turned = fitFacing(model, 'e', 's')
    expect(projectJoints(turned, posedModel(turned)).some(({ y }) => y === 68)).toBe(true)
    const { target, fit } = directionPlacements(model, 'e', ['s'], picture).s!
    expect(target).toMatchObject({ height: 62, bottom: 63 })
    const posed = posedModel(fit)
    const projected = screenBounds(fit, posed)
    expect(projected.top).toBeCloseTo(target.bottom - target.height)
    expect(projected.bottom).toBeCloseTo(target.bottom)
    expect((projected.left + projected.right) / 2).toBeCloseTo(target.cx)
    expect(projectJoints(fit, posed).every(({ x, y }) => x >= 1 && x <= 62 && y >= 1 && y <= 62)).toBe(true)

    const root = await mkdtemp(join(tmpdir(), 'aixel-direction-bounds-'))
    try {
      registerBuiltinMethods()
      await createLibrary(root)
      const { asset } = await createCharacter(root, { name: '사족', request: '오른쪽을 보는 사족', gameId: null, partRig: 'quadruped', mannequin: true })
      await seedTouch(asset, picture)
      const modelStore = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      await openStage({ root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
      const draft = await modelStore.readDraft()
      const found = mannequinLayer(draft.document)!
      await modelStore.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: model as never }] })
      const modelVersion = await modelStore.commitVersion('human')
      const baseStore = new StageStore<PixelDocument>(asset, '06-parts')
      const baseDoc = pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(picture), 'png'))
      await baseStore.createDraft(baseDoc, 'human', { inputs: [versionRef(asset, modelVersion)], startedFrom: null })
      const baseVersion = await baseStore.commitVersion('human')
      const turnedPicture = guideImage(fit, fit.rest, 64, 64, { joints: false })
      const turnedDoc = pixelDocument(64, 64, colorsOf(turnedPicture), await asset.blobs.put(encodePng(turnedPicture), 'png'))
      turnedDoc.directions = withFlips({ set: 'top-down', base: 'e', drawn: { s: 'f1' }, flip: {} })
      const directionStore = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
      await directionStore.createDraft(turnedDoc, 'human', { inputs: [versionRef(asset, baseVersion)], startedFrom: null })
      const directionVersion = await directionStore.commitVersion('human')

      const { images } = await writeDirectionGuides(root, model, 'e', ['s'], picture, 1)
      expect(await readFile(images[0])).toEqual(guidePng(fit, fit.rest, 64, 64, { joints: true, zoom: 4 }))
      const parts = await directionPartsInputs(asset, [versionRef(asset, directionVersion), versionRef(asset, modelVersion)], 's')
      expect(parts.fit).toEqual(fit)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('가까운 쪽 팔다리를 투영 깊이로 말한다', () => {
    const fit = quarterFit()
    expect(nearSides(fitFacing(fit, 'se', 'se'))).toEqual(['오른팔(오른 위팔)', '오른다리(오른 허벅지)'])
    expect(nearSides(fitFacing(fit, 'se', 'sw'))).toEqual(['왼팔(왼 위팔)', '왼다리(왼 허벅지)'])
  })
})

const walk = (doc: MotionDoc): MotionDoc => ({
  ...doc, name: '걷기', loop: true, travel: 0, hit: null,
  cuts: [1, 2].map((n) => ({ id: `c${n}`, label: `컷 ${n}`, ms: 120 + n * 10 })),
  keys: { c1: { pose: { 'arm_r_up.raise': 20, 'arm_l_up.raise': -20 }, ease: 'step' }, c2: { pose: { 'arm_r_up.raise': -20, 'arm_l_up.raise': 20 }, ease: 'step' } }
})

const rigIn = (doc: PixelDocument): RigPartLayer => findRigLayer(doc)!

/**
 * A quarter-view biped whose 04 is its model's own picture at se: 모형, 05 and 06 from the model, a 07 whose ne picture is
 * the model turned to ne (as a drawing would be), then 08 부위(ne), a model motion in both directions and the export.
 */
describe.skipIf(!pythonPath)('쿼터뷰 두발: 07 → 08 → 방향 동작 → 내보내기 (M10f)', () => {
  let root: string
  let assetId: string
  const target = (stageId: string) => ({ root, assetId, stageId })

  beforeAll(async () => {
    registerBuiltinMethods()
    root = await mkdtemp(join(tmpdir(), 'aixel-m10f-'))
    await createLibrary(root)
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    const { asset } = await createCharacter(root, { name: '쿼터 두발', request: '오른쪽 아래를 보는 사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
    assetId = asset.meta.assetId
    const fit = quarterFit()
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const colors = new Set<string>()
    for (const p of [picture, guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })]) {
      for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
    }
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await model.readDraft()
    const found = mannequinLayer(draft.document)!
    await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
    await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
    for (const id of ['05-joints', '06-parts']) {
      const prepared = await prepareStageRun({ target: target(id), worker: { type: 'app', job: 'script', name: '관절' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
      const dir = await mkdtemp(join(tmpdir(), `aixel-m10f-${id}-`))
      await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${id}`)
      await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
    }
  }, 600_000)

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('07을 확정하면 그린 방향마다 부위가 생기고, 08은 07 그림을 칸 그대로 나눈다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = await new StageStore<PixelDocument>(asset, '06-parts').latestVersion()
    const fit = quarterFit()
    const ne = guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })
    const doc = pixelDocument(64, 64, parts!.document.palette)
    doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
    doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
    const store = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await store.createDraft(doc, 'human', { inputs: [versionRef(asset, parts!)], startedFrom: null })
    await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
    expect((await openAsset(await openLibrary(root), assetId)).meta.directionParts).toEqual(['ne'])
    const listed = await listStages({ root, assetId })
    expect(listed.graph.stages.at(-1)).toMatchObject({ id: '08-parts-ne', label: '부위(오른쪽 위)', inputs: [DIRECTIONS_STAGE, MANNEQUIN_STAGE] })

    const prepared = await prepareStageRun({ target: target('08-parts-ne'), worker: { type: 'app', job: 'script', name: '부위' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await mkdtemp(join(tmpdir(), 'aixel-m10f-08-'))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), 'r-08')
    const view = await openStage(target('08-parts-ne'))
    const recompose = view.checks!.checks.find(({ id }) => id === 'recompose')!
    expect(recompose).toMatchObject({ ok: true, amount: '0픽셀' })
    const layer = rigIn((await new StageStore<PixelDocument>(asset, '08-parts-ne').readDraft()).document)
    // Joints come from the model turned to ne. Facing ne, the right side points se, toward the camera.
    expect(layer.skeleton!.bones.find(({ id }) => id === 'arm_r_up')!.side).toBe('near')
    expect(layer.skeleton!.bones.find(({ id }) => id === 'arm_l_up')!.side).toBe('far')
    expect(layer.parts.length).toBeGreaterThan(8)
    const again = await prepareStageRun({ target: target('08-parts-ne'), worker: prepared.worker, task: { kind: 'stage' }, seenDraftHash: view.draft!.documentHash }, { pythonPath })
    const old = rigIn(again.draft!.document).skeleton!
    old.groundY = layer.skeleton!.groundY - 1
    old.bones.find(({ id }) => id === 'arm_r_up')!.pivot.x++
    const rebuilt = await runPixelStage(again, await mkdtemp(join(root, 'rebuild-')))
    expect(rigIn(rebuilt.document).skeleton!.bones).toEqual(old.bones)
    expect(rigIn(rebuilt.document).skeleton!.groundY).toBe(layer.skeleton!.groundY)
    const stage = new StageStore<PixelDocument>(asset, '08-parts-ne')
    const session = await EditorSession.open(root, assetId, stage.stageId)
    const original = (await stage.readDraft()).document
    const foot = layer.parts.find(({ joint }) => joint === 'foot_l')!
    const leg = layer.skeleton!.ik.leg_l
    expect(leg.end).toEqual(foot.pivot)
    const after = { x: foot.anchor.x + 4, y: foot.anchor.y - 2 }
    const move = { type: 'rigPoint' as const, partId: foot.id, before: foot.anchor, after }
    await session.act({ ...move, which: 'both' })
    const edited = (await stage.readDraft()).document
    const editedRig = rigIn(edited)
    const bones = layer.skeleton!.bones.map((bone) => bone.id === foot.joint ? { ...bone, pivot: after } : bone)
    const ik = { ...layer.skeleton!.ik, leg_l: { ...leg, end: after } }
    expect(editedRig.skeleton).toEqual({ ...layer.skeleton, bones, ik })
    expect(editedRig.parts.find(({ id }) => id === foot.id)).toMatchObject({ anchor: after, pivot: after })
    expect(editedRig.shapes.map(({ image, dither }) => ({ image, dither })))
      .toEqual(layer.shapes.map(({ image, dither }) => ({ image, dither })))
    expect(editedRig.frames).toEqual(layer.frames)
    await session.undo()
    expect((await stage.readDraft()).document).toEqual(original)
    await session.redo()
    expect((await stage.readDraft()).document).toEqual(edited)

    await session.undo()
    await session.act({ ...move, which: 'anchor' })
    const splitRig = rigIn((await stage.readDraft()).document)
    expect(splitRig.parts.find(({ id }) => id === foot.id)).toMatchObject({ anchor: after, pivot: foot.pivot })
    expect(splitRig.skeleton).toEqual(layer.skeleton)
    await session.undo()
    const separateEnd = { x: leg.end.x + 1, y: leg.end.y }
    await session.act({ type: 'rigJoint', kind: 'end', name: 'leg_l', before: leg.end, after: separateEnd })
    await session.act({ ...move, which: 'both' })
    const separateRig = rigIn((await stage.readDraft()).document)
    expect(separateRig.skeleton!.bones).toEqual(bones)
    expect(separateRig.skeleton!.ik.leg_l.end).toEqual(separateEnd)
    await session.undo()
    await session.undo()
    await session.act({ ...move, which: 'both' })

    const reopened = await EditorSession.open(root, assetId, stage.stageId)
    const reopenedView = await reopened.view()
    expect(reopenedView.docHash).toBe(documentHash(edited))
    expect(reopenedView.rig?.parts.find(({ id }) => id === foot.id)).toMatchObject({ anchor: after, pivot: after })
    expect(reopenedView.rig?.joints.find(({ kind, name }) => kind === 'pivot' && name === foot.joint)).toMatchObject(after)
    expect(reopenedView.rig?.joints.find(({ kind, name }) => kind === 'end' && name === 'leg_l')).toMatchObject(after)

    const check = await prepareStageRun({
      target: target(stage.stageId), worker: prepared.worker, task: { kind: 'check', question: '옮긴 관절 다시 검사' }, seenDraftHash: reopenedView.docHash
    }, { pythonPath })
    const checkDir = await mkdtemp(join(root, 'recheck-'))
    const checked = await runPixelStage(check, checkDir)
    const checkInput: RigFolderJson = JSON.parse(await readFile(join(checkDir, 'rig.json'), 'utf8'))
    expect(checkInput.bones.find(({ name }) => name === foot.joint)?.pivot).toEqual([after.x, after.y])
    expect(checkInput.ik.leg_l.end).toEqual([after.x, after.y])
    const flex = checked.checks.find(({ id }) => id === 'flex')
    expect(flex?.picture).toBeTruthy()
    expect(flex?.picture).not.toBe(view.checks!.checks.find(({ id }) => id === 'flex')?.picture)
    expect(checked.document).toEqual(edited)
    await confirmStage(target(stage.stageId), documentHash(edited))
  }, 600_000)

  it('모형 동작은 방향마다 리그 동작이 되고, 내보내기에 of와 dir이 붙는다', async () => {
    const motionId = await startMotion(await openLibrary(root), 'humanoid-stand')
    let doc = await openLibraryDoc(await openLibrary(root), 'motion', motionId)
    doc = await actLibraryDoc(await openLibrary(root), 'motion', motionId, { type: 'edit', hash: doc.hash, reason: '시험', document: walk(doc.document as MotionDoc) })
    await actLibraryDoc(await openLibrary(root), 'motion', motionId, { type: 'confirm', hash: doc.hash })
    await createModelMotion({ root, assetId }, { motionId, name: '걷기' }, options)
    const asset = await openAsset(await openLibrary(root), assetId)
    const motions = await findMotions(asset)
    expect(motions.map(({ settings }) => [settings.request.name, settings.dir ?? null, settings.of ?? null, settings.source.stageId]).sort()).toEqual([
      ['걷기', null, null, '06-parts'], ['걷기-ne', 'ne', '걷기', '08-parts-ne']
    ])
    // Each motion's model is the one turned to its direction.
    const turned = motions.find(({ settings }) => settings.dir === 'ne')!
    expect(turned.settings.model!.mannequin.stageId).toBe(MANNEQUIN_STAGE)
    for (const { stage } of motions) {
      const settings = await readMotion(stage)
      const setup = (await readPinned(asset, settings.source)).document
      const document = pixelDocument(setup.width, setup.height, setup.palette)
      document.frames = settings.plan.rows.map(({ durationMs }, i) => ({ id: settings.model!.cutIds[i], durationMs }))
      document.layers = [{ ...structuredClone(rigIn(setup)), frames: {}, poses: {} }]
      document.ramps = setup.ramps
      const dir = await mkdtemp(join(tmpdir(), 'aixel-m10f-build-'))
      const built = await buildRigMotion({ asset, setup, document, plan: settings.plan as never, cuts: document.frames.map((f) => f.id), notices: MODEL_MOTION_NOTICES }, dir, options, null)
      await stage.replaceDraft(built.document, 'human', { inputs: [settings.source, settings.model!.mannequin], startedFrom: settings.source }, null)
      await stage.commitVersion('human')
    }
    expect(await exportStageOf(asset)).toBe('06-parts')
    const written = await writeExportBundle(await openLibrary(root), assetId, options)
    const assetJson = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(assetJson.directions).toEqual({ set: 'quarter', base: 'se', drawn: ['se', 'ne'], flip: { sw: 'se', nw: 'ne' }, groundY: { se: expect.any(Number), ne: expect.any(Number) } })
    expect(assetJson.motions['걷기-ne']).toMatchObject({ of: '걷기', dir: 'ne', frameCount: 2, durations: [130, 140], loop: true })
    for (const name of ['걷기', '걷기-ne']) {
      expect(assetJson.motions[name].partRig.frames).toHaveLength(2)
      expect(assetJson.motions[name].hand.frames).toHaveLength(2)
    }
    expect(assetJson.motions['걷기']).not.toHaveProperty('of')
    expect(written.exportJson.motions['걷기-ne'].cutIds).toEqual(['c1', 'c2'])
    expect(Object.keys(written.exportJson.files)).toEqual(expect.arrayContaining(['걷기.png', '걷기-ne.png', '기준그림-ne.png']))
    expect(written.olderSourceMotions).toEqual([])
    // M10f fix: the height angle of the confirmed 모형 is kept for the game.
    expect(await readCharacterElevation(await openLibrary(root), 'q')).toBe(30)
  }, 600_000)

  /** Commits `doc` as the next version of `stageId`, on `inputs` (the draft is replaced first). */
  async function commit(stageId: string, doc: PixelDocument, inputs: InputRef[]): Promise<void> {
    const asset = await openAsset(await openLibrary(root), assetId)
    const store = new StageStore<PixelDocument>(asset, stageId)
    await store.replaceDraft(doc, 'human', { inputs, startedFrom: null }, await store.hasDraft() ? await store.readDraft() : null)
    await store.commitVersion('human')
  }

  async function directionsDoc(drawn: Direction[]): Promise<PixelDocument> {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const fit = quarterFit()
    const doc = pixelDocument(64, 64, parts.document.palette)
    doc.frames = drawn.map((d) => ({ id: `dir-${d}`, durationMs: 100 }))
    doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: Object.fromEntries(await Promise.all(drawn.map(async (d) =>
      [`dir-${d}`, { image: await asset.blobs.put(encodePng(guideImage(fitFacing(fit, 'se', d), fit.rest, 64, 64, { joints: false })), 'png'), x: 0, y: 0, z: 0 }]))) }]
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: Object.fromEntries(drawn.map((d) => [d, `dir-${d}`])), flip: {} })
    return doc
  }

  it('06의 레이어 이름만 바꾼 새 판으로 보내도 방향 그림, 뒤집기, 방향 동작이 함께 간다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const doc = structuredClone(parts.document)
    rigIn(doc).name = '이름만 바꾼 부위'
    await commit('06-parts', doc, parts.inputs)
    expect((await openStage(target('06-parts'))).sendWhy).toBeNull()
    // W65 리뷰 1: 부위 is 2판 and the ne 부위 1판; the ne motion screen sends 부위 2판, the stage the bundle goes out from.
    const ne = (await findMotions(await openAsset(await openLibrary(root), assetId))).find(({ settings }) => settings.dir === 'ne')!
    const view = await openMotion({ root, assetId, stageId: ne.stage.stageId })
    expect([view.latestSourceVersion, view.sendVersion]).toEqual([1, 2])
    await expect(sendToGame(await openLibrary(root), assetId, view.latestSourceVersion, options)).rejects.toThrow('2판이 확정됐습니다')
    expect(await sendToGame(await openLibrary(root), assetId, view.sendVersion!, options)).toMatchObject({ version: 2 })
    // 리뷰 4: the last bundle is read part by part, the direction's motion with its own 판.
    expect((await assetGameState(await openLibrary(root), assetId)).exported).toMatchObject({
      parts: [{ label: '기준 그림', version: 2 }, { label: '걷기', version: 1 }, { label: `걷기 · ${DIRECTION_WORDS.ne}`, version: 1 }], newer: []
    })
    const written = { dir: join(root, 'exports', assetId) }
    const assetJson = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(assetJson.directions).toEqual({ set: 'quarter', base: 'se', drawn: ['se', 'ne'], flip: { sw: 'se', nw: 'ne' }, groundY: { se: expect.any(Number), ne: expect.any(Number) } })
    expect(assetJson.motions['걷기-ne']).toMatchObject({ of: '걷기', dir: 'ne' })
  }, 600_000)

  it('06 그림이 바뀌면 07을 다시 확정할 때까지 보내기를 막고 07에서 그린 방향을 말한다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const doc = structuredClone(parts.document)
    const dot = blankImage(64, 64)
    setPixel(dot, 1, 1, doc.palette[0])
    doc.layers.push({ id: 'dot', kind: 'pixel', visible: true, name: '점', cels: { [doc.frames[0].id]: { image: await asset.blobs.put(encodePng(dot), 'png'), x: 0, y: 0, z: 0 } } })
    await commit('06-parts', doc, parts.inputs)
    const why = (await openStage(target('06-parts'))).sendWhy
    expect(why).toMatch(/방향 단계에서 그린 방향\(ne\)/)
    await expect(writeExportBundle(await openLibrary(root), assetId, options)).rejects.toThrow(/방향 단계에서 그린 방향\(ne\)/)
  }, 600_000)

  it('08은 다른 방향만 바뀐 07에는 막히지 않고, 제 방향이 빠지면 그렇다고 말한다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    await commit(DIRECTIONS_STAGE, await directionsDoc(['ne', 'nw']), [versionRef(asset, parts)])
    let view = await openStage(target('08-parts-ne'))
    expect(view.upstream).toEqual([])
    expect(view.redoWhy).toBeNull()
    const written = await writeExportBundle(await openLibrary(root), assetId, options)
    expect(JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8')).directions.drawn).toEqual(['se', 'ne', 'nw'])

    await commit(DIRECTIONS_STAGE, await directionsDoc(['nw']), [versionRef(asset, parts)])
    view = await openStage(target('08-parts-ne'))
    expect(view.upstream).toMatchObject([{ stageId: DIRECTIONS_STAGE, note: '새 방향 그림 판에는 ne 방향 그림이 없습니다' }])
    expect(view.redoWhy).toBe('바뀐 앞 판을 어떻게 쓸지 골라 주세요.')
    // The 07 that goes to the game no longer draws ne: 걷기-ne stays out, and the game turns 걷기 for ne.
    const again = JSON.parse(await readFile(join((await writeExportBundle(await openLibrary(root), assetId, options)).dir, 'asset.json'), 'utf8'))
    expect(again.directions.drawn).toEqual(['se', 'nw'])
    expect(again.motions).not.toHaveProperty('걷기-ne')
  }, 600_000)
})

describe('방향 세트의 모형과 뒤집기 알림 (M10f 고침)', () => {
  let root: string
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('게임에 고른 높이각이 다음 모형의 기본이 되고, 모형을 확정하기 전에는 07을 시작하지 않는다', async () => {
    registerBuiltinMethods()
    root = await mkdtemp(join(tmpdir(), 'aixel-m10f-fix-'))
    const lib = await createLibrary(root)
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    expect(await readCharacterElevation(lib, 'q')).toBeNull()
    await saveCharacterElevation(lib, 'q', 40)
    const { asset } = await createCharacter(root, { name: '두 번째', request: '사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
    const target = (stageId: string) => ({ root, assetId: asset.meta.assetId, stageId })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    await openStage(target(MANNEQUIN_STAGE))
    const model = mannequinLayer((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()).document)!
    expect(model.layer.mannequin.view).toEqual({ azimuth: 315, elevation: 40 })

    // An older 06 (made before the 모형) does not open 07.
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    await parts.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
    await parts.commitVersion('human')
    const why = '모형 단계를 확정하면 방향 그림을 그릴 수 있습니다.'
    expect((await openStage(target(DIRECTIONS_STAGE))).redoWhy).toBe(why)
    await expect(prepareStageRun({ target: target(DIRECTIONS_STAGE), worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath }))
      .rejects.toThrow(why)

    // Confirming the 모형 keeps its angle for the game.
    await saveCharacterElevation(lib, 'q', 10)
    await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
    expect(await readCharacterElevation(lib, 'q')).toBe(40)
  })

  it('뒤집는 방향이 있으면 든 물건을 찾지 못해도 쓰는 손이 바뀐다고 알린다', async () => {
    const doc = pixelDocument(8, 8, [])
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: {}, flip: {} })
    const check = await flipNotice(undefined as never, doc, [])
    expect(check).toMatchObject({ level: 'notice', amount: '뒤집기 1개' })
    expect(check!.text).toContain('든 물건과 쓰는 손이 반대 손으로 갑니다')
  })
})
