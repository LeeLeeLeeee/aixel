import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing, type KeyPermission } from '../../src/core/ai/keys'
import { callTool, type ToolContext } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { versionPath } from '../../src/core/bodyPlanStore'
import { importPicture } from '../../src/core/importPicture'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { hiddenCells, moveCells, paintShape, reorderParts, resetFrameOrder, rigGuideHash, setPartOrder, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { hiddenPartGuides } from '../../src/core/methods/pixel/rigOverlay'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import { rigScope, scopeProblem } from '../../src/core/methods/pixel/rigScope'
import { BODY_KINDS, renderFrame, rigDrawOrder } from '../../src/core/methods/pixel/render'
import { createAiDraft, openAiDraft, takeRun } from '../../src/core/aiDraft'
import type { EditChange } from '../../src/core/edits'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { EditorSession, type RigTurner } from '../../src/main/editorService'
import { readCharacterSpec, stageContext } from '../../src/core/stages/character'
import { listCharacterTodos } from '../../src/core/stages/characterTodos'
import { completeRigDraw, prepareRigDraw } from '../../src/core/stages/rigDraw'
import { rigCheck } from '../../src/core/stages/rigStages'
import { compareRigRedraw, completeRigRedraw, prepareRigRedraw, redrawRigPicture, takeRigRedraw } from '../../src/core/stages/rigRedraw'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { PreparedStageRun } from '../../src/core/stages/runs'
import { countPartEdits, keepHiddenPartEdits, keepSomeHiddenPartEdits } from '../../src/core/stages/partEdits'
import { inspectDrawnCuts, type RigMotionBuild } from '../../src/core/stages/rigMotion'
import { confirmMotion, createMotion, openMotion, readMotion, readRigMotionChecks, recordMotionReview, recordRigMotionChecks, settingsPath } from '../../src/core/stages/motions'
import { writeJsonAtomic } from '../../src/core/fsx'
import { confirmStage, newestInputs, openStage, saveStageArtifacts, setOutline, versionRef } from '../../src/core/stages/state'
import { activePoseInputs, POSE_TASK_CONFIRM_WHY, resolvePoseRigInputs } from '../../src/core/stages/taskInputs'
import { BODY_EXAMPLES } from '../../src/shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const LIGHT = '#f0c09a'

/** A 6×6 two-part rig: body (back) and an arm (front) over the body's cells (2, 2) and (2, 3). */
function rigJson(): RigFolderJson {
  return {
    version: 1,
    char: 'test',
    body: 'biped',
    canvas: [6, 6],
    ground_y: 5,
    height: 6,
    bones: [
      { name: 'root', parent: null, pivot: [2, 4], radius: 2, part: 'torso' },
      { name: 'neck', parent: 'root', pivot: [2, 1], radius: 1, part: 'torso' },
      { name: 'arm_near_up', parent: 'neck', pivot: [2, 2], radius: 1, part: 'arm_near_up' }
    ],
    ik: {},
    slots: [
      { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
      { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
    ],
    tips: { neck: [2, 0] },
    rest: null,
    thickness: { arm_near_up: 1 },
    edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT },
    base: 'base.png'
  }
}

const PARTS = {
  torso: { at: [1, 0] as [number, number], rows: ['22', '11', '11', '11', '11', '1.'] },
  arm_near_up: { at: [2, 2] as [number, number], rows: ['3', '3'] }
}

it('옮겨진 부위 자르기 상자에서도 같은 그림 칸을 쓰고, 드러난 칸이 있으면 유지 결과를 돌려주지 않는다', async () => {
  const { stage } = await rigAsset('06-parts', 'biped')
  const { document } = await stage.readDraft()
  const context = { blobs: stage.asset.blobs }
  const torso = { at: [0, 0] as [number, number], rows: PARTS.torso.rows.map((row) => `.${row}`) }
  const parts = { ...PARTS, torso, arm_near_up: { ...PARTS.arm_near_up, rows: ['3', '.'] } }
  const { layer } = await readRigFolder({ rig: rigJson(), parts }, context, { layerId: 'rig', frameId: 'f1' })
  const cut = { ...document, layers: [layer] }
  const hidden = { partId: 'torso', x: 2, y: 2, before: DARK, after: RED }
  const exposed = { ...hidden, y: 3 }
  expect(await keepHiddenPartEdits(cut, [hidden, exposed], context)).toEqual({ document: null, unkept: [exposed] })
  const kept = await keepHiddenPartEdits(cut, [hidden], context)
  const keptLayer = kept.document?.layers[0]
  if (keptLayer?.kind !== 'rig-part') throw new Error('가려진 칸을 유지하지 못했습니다')
  const shape = keptLayer.shapes.find(({ partId }) => partId === 'torso')!
  const image = decodePng(await context.blobs.get(shape.image))
  expect(pixelAt(image, 2, 2)).toBe(RED)
  expect(pixelAt(image, 1, 2)).toBe(DARK)
})

/** An asset whose `stageId` draft holds only the rig layer; `partRig` goes into meta.json when given. */
async function rigAsset(stageId: string, partRig: string | null, rig = rigJson()) {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, LIGHT] })
  if (partRig) {
    const path = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), partRig }))
  }
  const asset = await openAsset(lib, assetId)
  const { layer } = await readRigFolder({ rig, parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'tool:test')
  return { lib, assetId, stage }
}

async function guidedAsset(torso = PARTS.torso, arm = PARTS.arm_near_up) {
  const { stage } = await rigAsset('06-parts', 'biped')
  const ctx = { blobs: stage.asset.blobs }
  const original = (await stage.readDraft()).document
  const { layer: legacy } = await readRigFolder({
    rig: rigJson(), parts: { torso, arm_near_up: arm }
  }, ctx, { layerId: 'rig', frameId: 'f1' })
  const layer = { ...legacy, guides: {
    v: 1 as const, width: 6, height: 6, direction: 'e' as const, bodyPlan: null,
    touch: { assetId: stage.asset.meta.assetId, stageId: '04-touch' as const, version: 1, hash: 'a'.repeat(64) },
    groups: [{ id: 'torso', parts: ['torso'], shapes: [{ kind: 'rect' as const, center: { x: 2, y: 2 }, width: 1, height: 1 }] }]
  } }
  const base = { ...original, layers: [layer] }
  const shape = layer.shapes.find(({ partId }) => partId === 'torso')!
  const guideState = { stageId: '06-parts', appliedGuideHash: rigGuideHash(layer) }
  return { stage, ctx, base, layer, legacy, shape, guideState }
}

it('울타리 안의 실제 가림만 파츠 원점 밖에서도 칠하고 지울 수 있다', async () => {
  const { ctx, base, layer, shape, guideState } = await guidedAsset({ ...PARTS.torso, at: [3, 0] })
  expect([...await hiddenCells(base, ctx, layer, 'f1', shape.id)]).toEqual(['-1,2'])
  expect(await hiddenPartGuides(base, ctx)).toEqual([{ id: 'torso', spans: [{ x: 2, y: 2, width: 1, painted: false }] }])
  const paint = async (doc: PixelDocument, x: number, before: string | null, after: string | null, y = 2) => {
    const edits = await paintShape(doc, ctx, layer.id, shape.id, [{ x, y, before, after }], { mode: 'setup', guideState })
    return edits.filter(isValueChange).reduce((current, edit) => applyValueChange(current, edit, 'forward'), doc)
  }
  await expect(paint(base, -1, null, RED, 3)).rejects.toThrow('픽셀 (2, 3): 울타리 안의 가려진 픽셀만 바꿀 수 있습니다')
  const painted = await paint(base, -1, null, RED)
  expect(await renderFrame(painted, ctx, 'f1', BODY_KINDS)).toEqual(await renderFrame(base, ctx, 'f1', BODY_KINDS))
  expect(await hiddenPartGuides(painted, ctx)).toEqual([{ id: 'torso', spans: [{ x: 2, y: 2, width: 1, painted: true }] }])
  const erased = await paint(painted, 0, RED, null)
  expect(await hiddenPartGuides(erased, ctx)).toEqual(await hiddenPartGuides(base, ctx))
  expect(await paint(erased, 0, null, RED)).toEqual(painted)
})

it('다시 자른 울타리 안에서만 상자 밖 손칠과 점무늬를 복원한다', async () => {
  const { ctx, base, shape } = await guidedAsset({ ...PARTS.torso, at: [3, 0] })
  const inside = { partId: 'torso', x: 2, y: 2, before: null, after: RED, dither: true as const }
  const outside = { ...inside, y: 3 }
  const result = await keepSomeHiddenPartEdits(base, [inside, outside], ctx)
  expect(result.unkept).toEqual([outside])
  const layer = result.document?.layers[0]
  if (layer?.kind !== 'rig-part') throw new Error('가려진 칸을 유지하지 못했습니다')
  const kept = layer.shapes.find(({ id }) => id === shape.id)!
  const image = decodePng(await ctx.blobs.get(kept.image))
  expect(pixelAt(image, 0, 2)).toBe(RED)
  expect(pixelAt(image, 0, 3)).toBeNull()
  expect(kept.dither).toEqual([{ x: 0, y: 2 }])
})

it('울타리가 칸의 수신 범위를 제한하고 적용 전에는 그리기와 옮기기를 잠근다', async () => {
  const { ctx, base, layer, legacy, shape, guideState } = await guidedAsset()
  const transfer = (y: number, state = guideState) =>
    moveCells(base, ctx, layer.id, 'f1', 'torso', [{ x: 2, y, from: 'arm_near_up' }], state)
  await expect(transfer(2)).resolves.toHaveLength(1)
  await expect(transfer(3)).rejects.toThrow('픽셀 (2, 3)은(는) 받는 부위의 울타리 안에 있어야 합니다')
  await expect(transfer(3, { ...guideState, stageId: '08-parts-w' })).resolves.toHaveLength(1)
  await expect(transfer(2, { ...guideState, appliedGuideHash: null })).rejects.toThrow('울타리 바뀜')
  const stroke = [{ x: 1, y: 2, before: DARK, after: RED }]
  await expect(paintShape({ ...base, layers: [legacy] }, ctx, layer.id, shape.id, stroke,
    { mode: 'setup', guideState })).rejects.toThrow('울타리 바뀜')
  await expect(paintShape(base, ctx, layer.id, shape.id, stroke,
    { mode: 'motion', guideState: { ...guideState, appliedGuideHash: null } })).resolves.toHaveLength(1)
})

it('편집기 울타리 한 동작을 한 번에 되돌리고, 다시 열어도 적용 전에는 픽셀 편집을 막는다', async () => {
  const { stage, base, layer, shape } = await guidedAsset()
  const draft = await stage.readDraft()
  const touch = layer.guides.touch
  await stage.replaceDraft(base, 'human', { inputs: [touch], startedFrom: touch }, draft)
  const open = (stageId = '06-parts') => EditorSession.open(stage.asset.lib.root, stage.asset.meta.assetId, stageId)
  const session = await open()
  expect((await session.view()).rig).toMatchObject({ guidesEditable: true, guidesChanged: true, guideSlots: ['torso', 'arm_near_up'] })
  await session.act({ type: 'rigGuide', edit: { kind: 'addGroup', id: 'arm', parts: ['arm_near_up'] }, shape: {
    kind: 'circle', center: { x: 2, y: 3 }, radius: 1
  } })
  const groups = async () => (await session.view()).rig?.guides?.groups
  expect(await groups()).toHaveLength(2)
  await session.act({ type: 'rigGuide', edit: { kind: 'setParts', id: 'arm', parts: ['torso'] } })
  expect(await groups()).toMatchObject([{ id: 'arm', parts: ['torso'], shapes: [{ kind: 'circle' }] }])
  await session.undo()
  expect(await groups()).toHaveLength(2)
  await session.undo()
  expect(await groups()).toEqual(layer.guides.groups)
  await session.redo()
  expect((await (await open()).view()).rig?.guides?.groups).toHaveLength(2)
  await expect(session.act({ type: 'rigPaint', shapeId: shape.id, cells: [{ x: 1, y: 2, before: DARK, after: RED }] })).rejects.toThrow('울타리 바뀜')
  await expect(session.act({ type: 'rigMoveCells', to: 'torso', cells: [{ x: 2, y: 2, from: 'arm_near_up' }] })).rejects.toThrow('울타리 바뀜')
  await session.act({ type: 'rigGuide', edit: { kind: 'order', id: 'torso', delta: 1 } })
  expect((await session.view()).rig?.guideSlots).toEqual(['arm_near_up', 'torso'])
  await session.undo()
  expect((await session.view()).rig?.guideSlots).toEqual(['torso', 'arm_near_up'])

  const direction = new StageStore<PixelDocument>(stage.asset, '08-parts-w')
  await direction.createDraft(base, 'human')
  const other = await open(direction.stageId)
  expect((await other.view()).rig?.guidesEditable).toBe(false)
  await expect(other.act({ type: 'rigGuide', edit: { kind: 'deleteGroup', id: 'torso' } })).rejects.toThrow('기본 자세')
})

it('울타리 순서는 숨은 부위도 한 자리로 세고 한 번에 되돌린다', async () => {
  const { stage, base, layer } = await guidedAsset()
  const skeleton = layer.skeleton
  if (!skeleton?.slots) throw new Error('리그 부위 순서가 없습니다')
  const [torso, arm] = skeleton.slots
  const hidden = { ...arm, id: 'arm_near_low', bone: 'neck', bones: ['neck'], shown: false }
  const document = { ...base, layers: [{ ...layer, skeleton: { ...skeleton, slots: [torso, hidden, arm] } }] }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
  const session = await EditorSession.open(stage.asset.lib.root, stage.asset.meta.assetId, stage.stageId)
  const slots = async () => (await session.view()).rig?.guideSlots
  expect(await slots()).toEqual(['torso', hidden.id, 'arm_near_up'])
  expect((await session.view()).rig?.guideJoints).toMatchObject({
    [hidden.id]: [{ x: 2, y: 1 }, { x: 2, y: 2 }]
  })
  await session.act({ type: 'rigGuide', edit: { kind: 'order', id: 'torso', delta: 1 } })
  expect(await slots()).toEqual([hidden.id, 'torso', 'arm_near_up'])
  await session.undo()
  expect(await slots()).toEqual(['torso', hidden.id, 'arm_near_up'])
})

it('확정 판에서 부위 편집기를 열면 손질 출처와 울타리 적용 기록을 복원한다', async () => {
  const { stage, base, layer } = await guidedAsset({ ...PARTS.torso, at: [3, 0] })
  const { asset } = stage
  const confirmed = async (stageId: string, document: PixelDocument, inputs: Parameters<typeof stage.commitVersion>[1] = []) => {
    const store = new StageStore<PixelDocument>(asset, stageId)
    const current = await store.hasDraft() ? await store.readDraft() : null
    await store.replaceDraft(document, 'human', { inputs, startedFrom: null }, current)
    const version = await store.commitVersion('human', inputs)
    await store.archiveDraft(await store.readDraft())
    return versionRef(asset, version)
  }
  const touch = await confirmed('04-touch', base)
  const model = await confirmed(MANNEQUIN_STAGE, base, [touch])
  const joints = await confirmed('05-joints', base, [touch, model])
  const document = { ...base, layers: [{ ...layer, guides: { ...layer.guides, touch } }] }
  const appliedGuideHash = rigGuideHash(document.layers[0])
  if (!appliedGuideHash) throw new Error('시험 울타리 해시가 없습니다')
  await stage.replaceDraft(document, 'human', { inputs: [joints], startedFrom: null }, await stage.readDraft())
  const baseline = (await stage.asset.blobs.put(Buffer.from(JSON.stringify(document)), 'json')).hash
  const version = { ...await stage.commitVersion('human', [joints]), partCut: 7, guideRule: 1, appliedGuideHash, baseline }
  await writeJsonAtomic(join(stage.dir, 'versions', 'v1.json'), version)
  await stage.archiveDraft(await stage.readDraft())
  const newer = { ...base, frames: [{ ...base.frames[0], durationMs: 180 }] }
  const laterTouch = await confirmed('04-touch', newer)
  const laterModel = await confirmed(MANNEQUIN_STAGE, newer, [laterTouch])
  await confirmed('05-joints', newer, [laterTouch, laterModel])
  const session = await EditorSession.open(stage.asset.lib.root, stage.asset.meta.assetId, '06-parts')
  expect((await stage.readDraft()).origin).toMatchObject({ inputs: [touch], startedFrom: versionRef(asset, version),
    pose: { touch, drafts: [{ stageId: model.stageId, hash: model.hash }, { stageId: joints.stageId, hash: joints.hash }],
      cut: 7, guideRule: 1, appliedGuideHash, baseline } })
  expect((await session.view()).rig).toMatchObject({ guidesEditable: true, guidesChanged: false })
  const shape = layer.shapes.find(({ partId }) => partId === 'torso')!
  await session.act({ type: 'rigPaint', shapeId: shape.id, cells: [{ x: -1, y: 2, before: null, after: RED }] })
  expect((await session.view()).history).toHaveLength(1)
  const edited = await stage.readDraft()
  const pose = activePoseInputs(stage.stageId, edited.origin)
  expect(pose).toEqual(edited.origin?.pose)
  if (!pose) throw new Error('자세 확인 입력을 사용할 수 없습니다')
  await expect(resolvePoseRigInputs(asset, stage.stageId, pose)).rejects.toThrow('모형 작업본이 바뀌었습니다')
  await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).replaceDraft(base, 'human', { inputs: [touch], startedFrom: model }, null)
  await expect(resolvePoseRigInputs(asset, stage.stageId, pose)).rejects.toThrow('관절 작업본이 바뀌었습니다')
  await expect(confirmStage({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: stage.stageId },
    documentHash(edited.document))).rejects.toThrow(POSE_TASK_CONFIRM_WHY)

  await session.act({ type: 'rigGuide', edit: { kind: 'deleteGroup', id: 'torso' } })
  expect((await session.view()).rig).toMatchObject({ guidesChanged: true, appliedGuideHash, editedGuideHash: null })
  const erase = { type: 'rigPaint' as const, shapeId: shape.id, cells: [{ x: 0, y: 2, before: RED, after: null }] }
  await expect(session.act(erase)).rejects.toThrow('울타리 바뀜')
  await expect(session.act({ type: 'rigPaint', shapeId: shape.id, cells: [{ x: 0, y: 3, before: null, after: RED }] })).rejects.toThrow('울타리 바뀜')
  await expect(session.act({ type: 'rigMoveCells', to: 'torso', cells: [{ x: 2, y: 2, from: 'arm_near_up' }] })).rejects.toThrow('울타리 바뀜')
  await session.undo()
  expect((await session.view()).rig?.guidesChanged).toBe(false)
  await session.act(erase)
})

it('모형 없는 확정 부위를 편집하면 관절 입력을 유지하고 부위만 다시 확정한다', async () => {
  const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
  const draft = await stage.readDraft()
  const touchStage = new StageStore<PixelDocument>(stage.asset, '04-touch')
  const picture = await renderFrame(draft.document, { blobs: stage.asset.blobs }, 'f1', BODY_KINDS)
  const image = await stage.asset.blobs.put(encodePng(picture), 'png')
  await touchStage.replaceDraft(pixelDocument(picture.width, picture.height, draft.document.palette, image),
    'human', { inputs: [], startedFrom: null }, await touchStage.readDraft())
  const touch = versionRef(stage.asset, await touchStage.commitVersion('human', []))
  const jointsStage = new StageStore<PixelDocument>(stage.asset, '05-joints')
  await jointsStage.createDraft(draft.document, 'human')
  const joints = versionRef(stage.asset, await jointsStage.commitVersion('human', [touch]))
  const version = await stage.commitVersion('human', [joints])
  await stage.archiveDraft(draft)

  const session = await EditorSession.open(lib.root, assetId, stage.stageId)
  expect((await stage.readDraft()).origin).toEqual({ inputs: [joints], startedFrom: versionRef(stage.asset, version) })
  const layer = draft.document.layers[0]
  if (layer.kind !== 'rig-part') throw new Error('시험 리그 부위가 없습니다')
  const shape = layer.shapes.find(({ partId }) => partId === 'torso')!
  await session.act({ type: 'rigPaint', shapeId: shape.id, cells: [{ x: 1, y: 2, before: DARK, after: RED }] })
  const edited = (await stage.readDraft()).document
  const target = { root: lib.root, assetId, stageId: stage.stageId }
  await saveStageArtifacts(await stageContext(target), edited, { checks: [rigCheck('crumbs', true, '부스러기 없음', 'block')], proposals: [] })
  await confirmStage(target, documentHash(edited))
  expect(await stage.latestVersion()).toMatchObject({ version: version.version + 1, documentHash: documentHash(edited), inputs: [joints] })
})

it('가림 마스크는 앞 파츠의 투명을 빼고 울타리 없는 문서의 결과를 유지한다', async () => {
  const { ctx, base, layer, legacy, shape } = await guidedAsset(PARTS.torso, { ...PARTS.arm_near_up, rows: ['.', '3'] })
  expect([...await hiddenCells(base, ctx, layer, 'f1', shape.id)]).toEqual([])
  expect(await hiddenPartGuides(base, ctx)).toEqual([])
  const old = { ...base, layers: [legacy] }
  expect([...await hiddenCells(old, ctx, legacy, 'f1', shape.id)]).toEqual(['1,3'])
  expect(await hiddenPartGuides(old, ctx)).toEqual([{ id: 'torso', spans: [{ x: 2, y: 3, width: 1, painted: true }] }])
  expect(rigScope(old, base).whole).toBe(true)
})

it('다시 그린 그림에서 울타리 밖 칸을 버리고 울타리가 바뀌면 결과를 비교하지 않는다', async () => {
  const { stage, ctx, base, layer, legacy, shape } = await guidedAsset()
  const candidate = decodePng(await ctx.blobs.get(shape.image))
  setPixel(candidate, 1, 2, RED)
  setPixel(candidate, 1, 3, RED)
  const proposed = await redrawRigPicture(stage.asset, base, 'torso', candidate)
  const updated = proposed.layers[0]
  if (updated.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
  const image = decodePng(await ctx.blobs.get(updated.shapes.find(({ id }) => id === shape.id)!.image))
  expect([pixelAt(image, 1, 2), pixelAt(image, 1, 3)]).toEqual([RED, DARK])
  const draft = await stage.readDraft()
  expect((await compareRigRedraw(stage, 'torso', base, proposed, {
    ...draft, document: { ...base, layers: [legacy] }
  })).problems).toEqual([expect.stringContaining('울타리')])
  expect((await compareRigRedraw(stage, 'torso', base, proposed, {
    ...draft, document: { ...base, layers: [layer] }
  })).problems).toEqual([expect.stringContaining('울타리 바뀜')])
})

it('울타리 안에서 손칠과 다시 그리기가 모양을 키우면 그림의 같은 칸을 비교한다', async () => {
  const { stage, ctx, base: initial, layer, shape, guideState } = await guidedAsset({ ...PARTS.torso, at: [3, 0] })
  const pose = { touch: layer.guides.touch, drafts: [], appliedGuideHash: guideState.appliedGuideHash }
  await stage.replaceDraft(initial, 'human', { inputs: [], startedFrom: null, pose }, await stage.readDraft())
  const { document: base } = await stage.readDraft()
  const picture = blankImage(3, 6)
  setPixel(picture, 0, 2, LIGHT)
  const ai = await redrawRigPicture(stage.asset, base, 'torso', picture)
  await stage.applyEdit({ author: 'human', baseHash: documentHash(base), changes:
    await paintShape(base, ctx, layer.id, shape.id, [{ x: -1, y: 2, before: null, after: RED }], { mode: 'setup', guideState }) })
  const draft = await stage.readDraft()
  const comparison = await compareRigRedraw(stage, 'torso', base, ai, draft)
  expect(comparison.problems).toEqual([])
  expect(comparison.overlaps).toEqual([{ layerId: 'rig', frameId: 'f1', x: 2, y: 2, base: null, mine: RED, ai: LIGHT }])
  const kept = await takeRigRedraw(stage, 'torso', base, ai, { draftHash: documentHash(draft.document),
    picks: [{ layerId: 'rig', frameId: 'f1', x: 2, y: 2, keep: 'ai' }] }, 'test', '시험', () => {})
  expect(kept?.document).toEqual(ai)
})

it('그림 AI 요청과 반영은 같은 가림을 쓰고 요청 뒤 울타리 변경을 거절한다', async () => {
  const { stage, ctx: method, base, layer, shape, guideState } = await guidedAsset()
  const { asset } = stage
  const visible = await renderFrame(base, method, 'f1', BODY_KINDS)
  const touchStage = new StageStore<PixelDocument>(asset, '04-touch')
  const touchDocument = pixelDocument(visible.width, visible.height, base.palette, await asset.blobs.put(encodePng(visible), 'png'))
  await touchStage.replaceDraft(touchDocument, 'human', { inputs: [], startedFrom: null }, await touchStage.readDraft())
  const touch = versionRef(asset, await touchStage.commitVersion('human'))
  const joints = new StageStore<PixelDocument>(asset, '05-joints')
  await joints.createDraft(base, 'human', { inputs: [touch], startedFrom: null })
  const inputs = [versionRef(asset, await joints.commitVersion('human'))]
  const pose = { touch, drafts: [], appliedGuideHash: guideState.appliedGuideHash }
  await stage.replaceDraft(base, 'human', { inputs, startedFrom: null, pose }, await stage.readDraft())
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: stage.stageId }
  const ctx = await stageContext(target)
  const resourceRoot = await tempDir()
  const python = join(process.cwd(), 'python')
  await mkdir(join(resourceRoot, 'python'))
  await writeFile(join(resourceRoot, 'python', 'rig.py'), `
import runpy, sys
from pathlib import Path

work = Path(sys.argv[2])
root = Path(${JSON.stringify(resourceRoot)})
root.joinpath(sys.argv[1] + '.guides.json').write_bytes(work.joinpath('guides.json').read_bytes())
sys.path.insert(0, ${JSON.stringify(python)})
runpy.run_path(${JSON.stringify(join(python, 'rig.py'))}, run_name='__main__')
`)
  const draw: PreparedStageRun = {
    target, asset, ctx, task: { kind: 'stage', rig: { job: 'draw-hidden', parts: ['torso'] } },
    draft: await stage.readDraft(), baseDocument: base, inputs, latestAtStart: await newestInputs(ctx), aiDraft: null,
    spec: await readCharacterSpec(asset), prompt: '', design: null, resourceRoot,
    worker: { type: 'app', job: 'script', name: '시험' }, pythonPath: process.env.AIXEL_TEST_PYTHON
  }
  const redraw: PreparedStageRun = { ...draw, task: { kind: 'stage', rig: { job: 'redraw-part', parts: ['torso'] } } }
  const [drawDir, redrawDir] = await Promise.all([tempDir(), tempDir()])
  expect(await prepareRigRedraw(redraw, redrawDir)).toMatchObject({ draws: 1, prompt: expect.stringContaining('총 1장까지만') })
  const mask = decodePng(await readFile(join(redrawDir, 'reference-03.png')))
  const scale = mask.width / 2
  expect([pixelAt(mask, scale, 2 * scale), pixelAt(mask, scale, 3 * scale)]).toEqual(['#ffffff', null])
  const claude = { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } } as const
  const hidden = await prepareRigDraw({ ...draw, worker: claude }, drawDir)
  expect(hidden).toMatchObject({ draws: 1, prompt: expect.stringContaining('총 1장까지만') })
  expect(hidden.prompt).toContain(`gen.sh" "${drawDir}" 1 명령을 한 번`)
  expect(await readFile(join(drawDir, 'prompt.txt'), 'utf8')).not.toContain('gen.sh')
  const reference = decodePng(await readFile(join(drawDir, 'reference-01.png')))
  expect(pixelAt(reference, 16, 16)).toMatch(/^#[0-9a-f]{6}$/)
  expect(base.palette).not.toContain(pixelAt(reference, 16, 16))
  expect(pixelAt(reference, 16, 24)).toBeNull()
  for (let y = 16; y < 32; y++) for (let x = 16; x < 24; x++) setPixel(reference, x, y, RED)
  const rejected: string[] = []
  await writeFile(join(drawDir, 'out', 'candidate-1.png'), 'not a PNG')
  await expect(completeRigDraw(draw, drawDir, () => {}, (line) => rejected.push(line))).rejects.toThrow('torso')
  expect(rejected).toEqual([expect.stringContaining('torso')])
  await writeFile(join(drawDir, 'out', 'candidate-1.png'), encodePng(reference))
  const result = await completeRigDraw(draw, drawDir, () => {})
  const drawGuides = await readFile(join(resourceRoot, 'draw-hidden.guides.json'), 'utf8')
  expect(JSON.parse(drawGuides)).toMatchObject({ groups: [{ parts: ['torso'], spans: [[2, 2, 2]] }] })
  expect(await readFile(join(resourceRoot, 'take-drawn.guides.json'), 'utf8')).toBe(drawGuides)
  const updated = result.layers[0]
  if (updated.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
  const image = decodePng(await asset.blobs.get(updated.shapes.find(({ id }) => id === shape.id)!.image))
  expect([pixelAt(image, 1, 2), pixelAt(image, 1, 3)]).toEqual([RED, DARK])
  expect(await renderFrame(result, method, 'f1', BODY_KINDS)).toEqual(visible)
  const reordered = { ...base, layers: [{ ...layer, frames: { f1: layer.frames.f1.map((part) =>
    ({ ...part, z: part.partId === 'torso' ? 1 : 0 })) } }] }
  await stage.replaceDraft(reordered, 'human', { inputs, startedFrom: null, pose }, await stage.readDraft())
  await expect(completeRigRedraw(redraw, redrawDir, () => {})).rejects.toThrow('부위 순서가 바뀌었습니다')
  const changed = { ...base, layers: [{ ...layer, guides: { ...layer.guides, groups: [
    { ...layer.guides.groups[0], shapes: [{ kind: 'rect' as const, center: { x: 2, y: 3 }, width: 1, height: 1 }] }
  ] } }] }
  await stage.replaceDraft(changed, 'human', { inputs, startedFrom: null, pose }, await stage.readDraft())
  await expect(completeRigDraw(draw, drawDir, () => {})).rejects.toThrow('요청 뒤 울타리')
  await expect(completeRigRedraw(redraw, redrawDir, () => {})).rejects.toThrow('요청 뒤 울타리')
  await expect(prepareRigDraw({ ...draw, draft: await stage.readDraft(), baseDocument: changed }, drawDir)).rejects.toThrow('울타리 바뀜')
})

it('한 부위의 가려진 칸만 받고 실행 전후의 손칠은 고르게 한다', async () => {
  const { stage } = await rigAsset('06-parts', 'biped')
  const ctx = { blobs: stage.asset.blobs }
  const initial = (await stage.readDraft()).document
  const layer = initial.layers[0]
  if (layer.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
  const torso = layer.shapes.find(({ partId }) => partId === 'torso')!
  const paint = async (y: number) => {
    const { document } = await stage.readDraft()
    await stage.applyEdit({ author: 'human', baseHash: documentHash(document), changes:
      await paintShape(document, ctx, layer.id, torso.id, [{ x: 1, y, before: DARK, after: RED }], { mode: 'setup' }) })
  }
  await paint(2)
  const base = (await stage.readDraft()).document
  const picture = decodePng(await ctx.blobs.get(torso.image))
  setPixel(picture, 0, 0, LIGHT) // A visible suggestion cannot become an edit.
  setPixel(picture, 1, 2, LIGHT)
  setPixel(picture, 1, 3, LIGHT)
  const ai = await redrawRigPicture(stage.asset, base, 'torso', picture)
  expect(await renderFrame(ai, ctx, 'f1', BODY_KINDS)).toEqual(await renderFrame(initial, ctx, 'f1', BODY_KINDS))
  await paint(3)
  const draft = await stage.readDraft()
  const cmp = await compareRigRedraw(stage, 'torso', base, ai, draft)
  expect(cmp.problems).toEqual([])
  expect(cmp.overlaps.map(({ x, y, mine }) => [x, y, mine])).toEqual([[2, 2, RED], [2, 3, RED]])
  const request = { draftHash: documentHash(draft.document), picks: [] }
  const guard = () => {}
  await expect(takeRigRedraw(stage, 'torso', base, ai, request, 'test', '시험', guard)).rejects.toThrow('겹친 칸')
  const forged: PixelDocument = { ...ai, tags: [{ name: '바꾼 태그', from: 'f1', to: 'f1', direction: 'forward', repeat: 1 }] }
  expect((await compareRigRedraw(stage, 'torso', base, forged, draft)).problems).toHaveLength(1)
  const kept = await takeRigRedraw(stage, 'torso', base, ai, { ...request,
    picks: cmp.overlaps.map(({ layerId, frameId, x, y }) => ({ layerId, frameId, x, y, keep: y === 2 ? 'mine' : 'ai' }))
  }, 'test', '시험', guard)
  expect(kept).toBeTruthy()
  const out = (await stage.readDraft()).document
  expect(await renderFrame(out, ctx, 'f1', BODY_KINDS)).toEqual(await renderFrame(initial, ctx, 'f1', BODY_KINDS))
  const nextLayer = out.layers[0]
  if (nextLayer.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
  const next = nextLayer.shapes.find(({ id }) => id === torso.id)!
  const nextPicture = decodePng(await ctx.blobs.get(next.image))
  expect(nextLayer.shapes.filter(({ id }) => id !== torso.id)).toEqual(layer.shapes.filter(({ id }) => id !== torso.id))
  expect([pixelAt(nextPicture, 1, 2), pixelAt(nextPicture, 1, 3)]).toEqual([RED, LIGHT])
})

it('칠 기록을 알 수 없는 복원 판에는 다시 그린 가려진 칸을 받기 전에 확인을 받는다', async () => {
  const { stage } = await rigAsset('06-parts', 'biped')
  const { document } = await stage.readDraft()
  const layer = document.layers[0]
  if (layer.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
  const torso = layer.shapes.find(({ partId }) => partId === 'torso')!
  const version = await stage.commitVersion('human')
  await stage.replaceDraft(document, 'human', {
    inputs: version.inputs,
    startedFrom: { assetId: stage.asset.meta.assetId, stageId: stage.stageId, version: version.version, hash: version.documentHash }
  }, await stage.readDraft())
  const picture = decodePng(await stage.asset.blobs.get(torso.image))
  setPixel(picture, 1, 2, LIGHT)
  const ai = await redrawRigPicture(stage.asset, document, 'torso', picture)
  const comparison = await compareRigRedraw(stage, 'torso', document, ai, await stage.readDraft())
  expect(comparison.problems).toEqual([])
  expect(comparison.overlaps.map(({ x, y }) => [x, y])).toEqual([[2, 2]])
})

it.skipIf(!process.env.AIXEL_TEST_PYTHON)('그린 컷 검사에서 숨긴 자세를 비교하고 검사 통과와 관계없이 알림을 돌려준다', async () => {
  const { stage } = await rigAsset('06-parts', 'biped')
  const { asset } = stage
  const { document: setup } = await stage.readDraft()
  const document = structuredClone(setup)
  document.layers[0].visible = false
  const picture = blankImage(6, 6)
  setPixel(picture, 5, 0, LIGHT)
  const cel = { image: await asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0, z: 0 }
  const drawn: PixelDocument = { ...document, layers: [...document.layers,
    { id: 'drawn', name: '그린 컷', kind: 'pixel', visible: true, cels: { f1: cel } },
    { id: 'other', name: '다른 그림', kind: 'pixel', visible: true, cels: { f1: { ...cel, y: 1 } } }
  ] }
  const pose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
  const input: RigMotionBuild = { asset, setup, document, cuts: ['f1'], plan: {
    kind: 'rig', rows: [{ pose: '정지', durationMs: 100, x: 0, y: 0 }],
    rig: { poses: [pose], cuts: [{}], loop: false, ground: 'floor', travel: 0, hit: null }
  } }
  const resourceRoot = await tempDir()
  await mkdir(join(resourceRoot, 'python'))
  await writeFile(join(resourceRoot, 'python', 'rig.py'), [
    'import json, sys',
    'from pathlib import Path',
    'root = Path(sys.argv[2])',
    'request = json.loads((root / "in.json").read_text())',
    'check = (root / "fixture.json").read_text()',
    'out = root / "out"',
    'out.mkdir()',
    '(out / "check.json").write_text(check)',
    '(out / "result.json").write_text(json.dumps({"ok": True, "sourceHash": request["sourceHash"], "error": None, "files": ["check.json"]}))'
  ].join('\n'))
  const options = { resourceRoot, pythonPath: process.env.AIXEL_TEST_PYTHON }
  const warning = { frame: 1, rule: 'clean', check: 'drawn', text: '몸 안쪽 외곽선' }
  const clean = { frameId: 'f1', rule: 'clean', check: 'drawn', text: warning.text, notice: true }
  const passing = await tempDir()
  await writeJsonAtomic(join(passing, 'fixture.json'), { pass: true, failures: [], warningDetails: [warning] })
  expect(await inspectDrawnCuts(input, passing, options, drawn)).toEqual({ failures: [clean], skipped: [] })
  const request = JSON.parse(await readFile(join(passing, 'in.json'), 'utf8'))
  expect(request.args).toMatchObject({ profile: 'generated', frames: ['drawn-1.png'], poseFrames: ['pose-1.png'] })
  const guide = decodePng(await readFile(join(passing, 'pose-1.png')))
  const paint = decodePng(await readFile(join(passing, 'drawn-1.png')))
  expect(pixelAt(guide, 2, 2)).toBe(LIGHT)
  expect(pixelAt(guide, 5, 0)).toBeNull()
  expect(pixelAt(paint, 5, 0)).toBe(LIGHT)
  expect(pixelAt(paint, 2, 2)).toBeNull()
  expect(pixelAt(paint, 5, 1)).toBeNull()
  expect(document.layers[0].visible).toBe(false)

  const failing = await tempDir()
  await writeJsonAtomic(join(failing, 'fixture.json'), { pass: false, warningDetails: [warning], failures: [
    { frame: 1, check: 'plan', rule: 'ground', text: '계획 바닥' },
    { frame: 1, check: 'drawn', rule: 'ground', text: '그림 바닥' }
  ] })
  expect((await inspectDrawnCuts(input, failing, options, drawn)).failures).toEqual([
    { frameId: 'f1', check: 'plan', rule: 'ground', text: '계획 바닥', notice: true },
    { frameId: 'f1', check: 'drawn', rule: 'ground', text: '그림 바닥' },
    clean
  ])
})

async function toolSetup(stageId: string, permission: KeyPermission = 'edit', scope: { parts?: string[] } = {}) {
  const { lib, assetId, stage } = await rigAsset(stageId, 'biped')
  const keys = new KeyRing()
  const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId, permission, ...scope })
  const ctx: ToolContext = { key, isLive: () => keys.isLive(key.token) }
  return { stage, ctx }
}

const hashOf = async (stage: StageStore<PixelDocument>): Promise<string> => documentHash((await stage.readDraft()).document)
const rigLayer = async (stage: StageStore<PixelDocument>) => {
  const layer = (await stage.readDraft()).document.layers[0]
  if (layer.kind !== 'rig-part') throw new Error('no rig layer')
  return layer
}

describe('rig AI tools', () => {
  it('reads the part tree and moves a part forward, refusing a stale base', async () => {
    const { stage, ctx } = await toolSetup('06-parts')
    const read = await callTool(ctx, 'rig_read', {})
    expect(read.text).toContain('torso "몸통"')
    expect(read.text).toContain('arm_near_up "가까운 위팔" 부모 torso')
    const base = await hashOf(stage)
    const out = await callTool(ctx, 'rig_set_part', { baseHash: base, reason: '팔을 몸 뒤로', partId: 'arm_near_up', order: { before: 1, after: 0 } })
    expect(out.text).toContain('고쳤습니다')
    expect((await rigLayer(stage)).parts.map((p) => p.id)).toEqual(['arm_near_up', 'torso'])
    await expect(callTool(ctx, 'rig_set_part', { baseHash: base, reason: '다시', partId: 'torso', order: { before: 1, after: 0 } })).rejects.toThrow()
  })

  it('keeps tools to their stage and the key to its parts', async () => {
    const { stage, ctx } = await toolSetup('06-parts', 'edit', { parts: ['torso'] })
    const base = await hashOf(stage)
    await expect(callTool(ctx, 'rig_set_joints', { baseHash: base, reason: '관절', pivots: { neck: { before: { x: 2, y: 1 }, after: { x: 2, y: 2 } } } })).rejects.toThrow(/관절에서만/)
    await expect(callTool(ctx, 'rig_set_part', { baseHash: base, reason: '팔 앵커', partId: 'arm_near_up', anchor: { before: { x: 2, y: 2 }, after: { x: 3, y: 2 } } })).rejects.toThrow()
    expect(await hashOf(stage)).toBe(base)
  })

  it('paints only hidden cells of a 06 shape', async () => {
    const { stage, ctx } = await toolSetup('06-parts')
    const base = await hashOf(stage)
    // torso.base cell (1, 2) is canvas (2, 2), under the arm; (0, 2) is canvas (1, 2), in plain sight.
    await expect(callTool(ctx, 'rig_shape_cells', { baseHash: base, reason: '보이는 칸', shapeId: 'torso.base', cells: [{ x: 0, y: 2, before: DARK, after: RED }] })).rejects.toThrow(/보이는 칸/)
    const out = await callTool(ctx, 'rig_shape_cells', { baseHash: base, reason: '가려진 칸', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: DARK, after: RED }] })
    expect(out.text).toContain('고쳤습니다')
  })

  it('reports ownership, hidden paint and attachment edits with the same composite', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const keys = new KeyRing()
    const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: stage.stageId, permission: 'edit' })
    await callTool({ key, isLive: () => keys.isLive(key.token) }, 'rig_shape_cells', {
      baseHash: await hashOf(stage), reason: '가려진 칸', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: DARK, after: RED }]
    })
    const { document: doc } = await stage.readDraft()
    const rig = await rigLayer(stage)
    const moves = await moveCells(doc, { blobs: stage.asset.blobs }, rig.id, 'f1', 'torso', [{ x: 2, y: 3, from: 'arm_near_up' }])
    await stage.saveEdit({ author: 'human', baseHash: documentHash(doc), changes: moves })
    const edited = (await stage.readDraft()).document
    const before = rig.parts[0].anchor
    await stage.saveEdit({ author: 'human', baseHash: documentHash(edited), changes: setPartPoint(edited, rig.id, 'torso', 'anchor', {
      before, after: { x: before.x + 1, y: before.y }
    }) })

    const opened = await openStage({ root: lib.root, assetId, stageId: '06-parts' })
    expect(opened.partEdits?.draft).toEqual({ moved: 1, hidden: 1, points: 1 })

    await stage.commitVersion('human')
    const target = { root: lib.root, assetId, stageId: '06-parts' }
    const confirmed = await openStage(target)
    expect(confirmed.draft?.startedFrom?.version).toBe(1)
    expect(confirmed.partEdits?.draft).toEqual({ moved: 0, hidden: 0, points: 0 })

    const afterConfirm = (await stage.readDraft()).document
    const nextMove = await moveCells(afterConfirm, { blobs: stage.asset.blobs }, rig.id, 'f1', 'torso', [{ x: 2, y: 2, from: 'arm_near_up' }])
    await stage.saveEdit({ author: 'human', baseHash: documentHash(afterConfirm), changes: nextMove })
    expect((await openStage(target)).partEdits?.draft).toEqual({ moved: 1, hidden: 0, points: 0 })
  })

  it('ignores front-to-back order at an overlapping cell with a recorded move', async () => {
    const { stage } = await rigAsset('06-parts', 'biped')
    const draft = (await stage.readDraft()).document
    const rig = await rigLayer(stage)
    // A legacy rectangular move includes this overlapping cell in its recorded box.
    const withMove = { ...rig, moves: [{ part: 'torso', from: 'arm_near_up', box: [2, 2, 2, 3] as [number, number, number, number] }] }
    const before = { ...draft, layers: [withMove] }
    await stage.replaceDraft(before, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
    await stage.saveEdit({ author: 'human', baseHash: documentHash(before), changes: reorderParts(before, rig.id, 'f1', 'arm_near_up', 0, 'all') })
    const after = (await stage.readDraft()).document
    expect(await countPartEdits(before, after, { blobs: stage.asset.blobs })).toEqual({ moved: 0, hidden: 0, points: 0 })
  })

  it('says rig_pose needs the rig build when the app has not given one', async () => {
    const { stage, ctx } = await toolSetup('motion-walk')
    await expect(callTool(ctx, 'rig_pose', { baseHash: await hashOf(stage), reason: '자세', cuts: [{ frameId: 'f1', before: null, after: { rot: { neck: 10 } } }] })).rejects.toThrow()
  })
})

describe('rig motion checks', () => {
  it.each([true, false])('리뷰 checks: 문구만 남은 몸 중심 검사에서 미끄럼 여부(%s)를 따져 확정한다', async (slides) => {
    const { lib, assetId, stage: base } = await rigAsset('06-parts', 'biped')
    const { document } = await base.commitVersion('human')
    if (slides) {
      const id = 'sliding-body'
      const example = BODY_EXAMPLES.find(({ id }) => id === 'seal')!.plan
      await writeJsonAtomic(versionPath(lib, id, 1), { document: { ...example, id, version: 1, contacts: [{ part: 'body_1', way: 'slide' }] } })
      const metaFile = join(base.asset.dir, 'meta.json')
      await writeJsonAtomic(metaFile, { ...base.asset.meta, partRig: 'custom', bodyPlan: { id, version: 1 } })
    }
    const assetTarget = { root: lib.root, assetId }
    const { stageId } = await createMotion(assetTarget, { name: '움직이기', description: '앞으로 갑니다.', frameCount: 1, loop: false })
    const target = { ...assetTarget, stageId }
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { picture: _drawn, ...turned } = await readMotion(stage)
    await writeJsonAtomic(settingsPath(stage), turned)
    const { source } = turned
    const hash = documentHash(document)
    await stage.createDraft(document, 'tool:test', { inputs: [source], startedFrom: source })
    await recordMotionReview(stage, hash, source, 'claude', '그림을 검토했습니다.', [{ top: 0, bottom: 5, areaPercent: 100 }])
    const weight = '1번: 몸의 중심(3열)이 디딘 곳(0~1열) 앞으로 2칸 벗어났는데 2번에서 받쳐 주는 발도, 계속 넘어지는 움직임도 없음'
    const lastWeight = '1번(마지막): 몸의 중심(3열)이 디딘 곳(0~1열) 밖에서 끝남. 넘어지는 동작이 아니면 받쳐 줄 발이 필요'
    const other = { text: '다른 검사 알림', notice: true }
    const checkedWeight = { text: weight, check: 'plan' as const, rule: 'weight' }
    await recordRigMotionChecks(stage, document, source, [checkedWeight, other])
    expect(await openMotion(target)).toMatchObject({ rigFailures: [checkedWeight, other], canConfirm: false })
    const file = join(stage.dir, 'rig-checks', `v${source.version}-${hash}.json`)
    const saved = [weight, lastWeight, checkedWeight, other]
    await writeJsonAtomic(file, saved)
    expect(await openMotion(target)).toMatchObject({
      rigFailures: slides ? [other] : [{ text: weight }, { text: lastWeight }, checkedWeight, other],
      canConfirm: slides
    })
    if (slides) expect((await confirmMotion(target, hash)).version).toBe(1)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(saved)
  })

  it('reuses required checks with only the outline findings removed, for the motion and its to-do rows', async () => {
    const { lib, assetId, stage: base } = await rigAsset('06-parts', 'biped')
    const { document } = await base.commitVersion('human')
    const assetTarget = { root: lib.root, assetId }
    const { stageId } = await createMotion(assetTarget, { name: '걷기', description: '한 걸음 걷습니다.', frameCount: 1, loop: false })
    const target = { ...assetTarget, stageId }
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    // W71: a new rig motion is drawn; these checks are those of a motion made by turning parts (made before W71).
    const { picture: _drawn, ...turned } = await readMotion(stage)
    await writeJsonAtomic(settingsPath(stage), turned)
    const { source } = await readMotion(stage)
    const hash = documentHash(document)
    await stage.createDraft(document, 'tool:test', { inputs: [source], startedFrom: source })
    await recordMotionReview(stage, hash, source, 'claude', '그림을 검토했습니다.', [{ top: 0, bottom: 5, areaPercent: 100 }])
    const cell = { frameId: 'f1', x: 1, y: 0, partId: 'torso' }
    const placement = { rule: 'placement', text: '몸통이 계획과 어긋납니다.', cell }
    const notice = { rule: 'mass', text: '무게 중심을 봐 주세요.', notice: true }
    const outline = [{ text: '외곽선 지적', rule: 'outline' }, { text: '외곽선 칸 지적', cell }]
    const legacyOutline = '1번: 외곽선 기준 위치(붙은 부위 이음매에 선) 1곳 — 칸(x,y): (1,0)'
    const legacyBlock = '1번 컷: 바뀐 관절이나 부위 배치로 다시 지어 주세요.'
    const recheck = { text: '그림을 다시 검사해 주세요.', check: 'drawn' as const, recheck: true as const }
    const saved = [...outline, placement, notice, legacyOutline, legacyBlock, recheck]
    const requiredFile = join(stage.dir, 'rig-checks', `v${source.version}-${hash}.json`)
    await recordRigMotionChecks(stage, document, source, [])
    await writeFile(requiredFile, JSON.stringify(saved))
    expect((await openMotion(target)).rigFailures).toHaveLength(saved.length)

    await setOutline(assetTarget, false)
    const optionalStage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const optional = await openMotion(target)
    expect(optional.rigFailures).toEqual([placement, notice, { text: '1번 컷 · 다시 만들기 필요' }, recheck])
    expect(optional.canConfirm).toBe(false)
    expect((await listCharacterTodos(assetTarget)).rows.filter((row) => row.stageId === stageId)
      .map(({ problem, status }) => ({ problem, status }))).toEqual([
      { problem: placement.text, status: 'waivable' },
      { problem: notice.text, status: 'notice' },
      { problem: legacyBlock, status: 'block' },
      { problem: recheck.text, status: 'block' }
    ])
    expect(JSON.parse(await readFile(requiredFile, 'utf8'))).toEqual(saved)
    expect(await readRigMotionChecks(optionalStage, { ...document, frames: [{ ...document.frames[0], durationMs: 200 }] }, source)).toBeUndefined()
    expect(await readRigMotionChecks(optionalStage, document, { ...source, version: 2 })).toBeUndefined()

    await recordRigMotionChecks(stage, document, source, outline)
    expect(await openMotion(target)).toMatchObject({ rigFailures: [], canConfirm: true })
    await recordRigMotionChecks(optionalStage, document, source, [notice])
    expect((await openMotion(target)).rigFailures).toEqual([notice])
    await setOutline(assetTarget, true)
    expect(await openMotion(target)).toMatchObject({ rigFailures: outline, canConfirm: false })
    await setOutline(assetTarget, false)
    expect((await confirmMotion(target, hash)).version).toBe(1)
  })
})

describe('editor rig screen', () => {
  it('shows the pinned part setup beside the points even after a newer setup is confirmed', async () => {
    const { lib, assetId, stage: setup } = await rigAsset('06-parts', 'biped')
    const initial = await setup.commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '걷기', description: '한 걸음 걷습니다.', frameCount: 1, loop: false })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { source } = await readMotion(stage)
    await stage.createDraft(initial.document, 'tool:test', { inputs: [source], startedFrom: source })
    await edit(setup, (doc) => reorderParts(doc, 'rig', 'f1', 'arm_near_up', 0, 'all'))
    await setup.commitVersion('human')

    const { rig } = await (await EditorSession.open(lib.root, assetId, stageId)).view()
    const reference = rig?.reference
    if (!reference) throw new Error('no reference picture')
    expect([reference.width, reference.height]).toEqual([6, 6])
    const image = decodePng(Buffer.from(reference.png.split(',')[1], 'base64'))
    expect(pixelAt(image, 2, 2)).toBe(LIGHT)
  })

  it('reorders one cut or every cut as one undoable edit', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const source = (await stage.readDraft()).document
    const second = duplicateFrame(source, 'f1')
    await edit(stage, () => second.changes)
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    const order = async (cut: string) => {
      const layer = await rigLayer(stage)
      return rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[cut]).map((p) => p.partId)
    }
    const back = ['torso', 'arm_near_up']
    const front = ['arm_near_up', 'torso']
    const before = (await session.view()).history.length
    expect((await session.view()).rig?.parts.find((p) => p.id === 'torso')?.turnBones.map((b) => b.id)).toEqual(['root', 'neck'])
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'torso', to: 1, scope: 'frame' })
    expect(await order('f1')).toEqual(front)
    expect(await order(second.frameId)).toEqual(back)
    expect((await session.view()).frames.map((f) => f.rigOrderChanged)).toEqual([true, false])
    expect((await session.view()).history.length).toBe(before + 1)
    await session.undo()
    expect(await order('f1')).toEqual(back)
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'torso', to: 1, scope: 'all' })
    expect(await order('f1')).toEqual(front)
    expect(await order(second.frameId)).toEqual(front)
    expect((await session.view()).history.length).toBe(before + 1)
    await session.undo()
    expect(await order('f1')).toEqual(back)
    expect(await order(second.frameId)).toEqual(back)
  })

  it('writes the right pose order for ordinary and reconstructed motion rebuilds', async () => {
    const { stage } = await rigAsset('06-parts', 'biped')
    const doc = (await stage.readDraft()).document
    const layer = doc.layers[0]
    if (layer.kind !== 'rig-part') throw new Error('no rig layer')
    const withPose: PixelDocument = { ...doc, layers: [{ ...layer, poses: { f1: POSE } }] }
    const changed = (reconstructed: boolean) => {
      const change = reorderParts(withPose, 'rig', 'f1', 'torso', 1, 'frame', reconstructed, true)[0]
      if (change.type !== 'value') throw new Error('expected layer change')
      return (change as unknown as { after: typeof layer }).after
    }
    expect(changed(false).poses?.f1.order).toEqual({ torso: 1, arm_near_up: 0 })
    expect(changed(true).poses?.f1.order).toEqual({ torso: 1, arm_near_up: -1 })
    const moved = changed(false)
    const defaultReversed: PixelDocument = { ...doc, layers: [{ ...moved, parts: [...moved.parts].reverse() }] }
    const reset = resetFrameOrder(defaultReversed, 'rig', 'f1')[0]
    if (reset.type !== 'value') throw new Error('expected layer change')
    expect((reset as unknown as { after: typeof layer }).after.poses?.f1.order).toEqual({ arm_near_up: 0, torso: 1 })
  })

  it('moves past the visible target in the default order even when a cut omits parts', async () => {
    const { stage } = await rigAsset('06-parts', 'biped')
    const doc = (await stage.readDraft()).document
    const layer = doc.layers[0]
    if (layer.kind !== 'rig-part') throw new Error('no rig layer')
    const middle = { ...layer.parts[1], id: 'hidden' }
    const sparse: PixelDocument = { ...doc, layers: [{ ...layer, parts: [layer.parts[0], middle, layer.parts[1]] }] }
    const change = reorderParts(sparse, 'rig', 'f1', 'torso', 1, 'all')[0]
    if (change.type !== 'value') throw new Error('expected layer change')
    const moved = (change as unknown as { after: typeof layer }).after
    expect(moved.parts.map((p) => p.id)).toEqual(['hidden', 'arm_near_up', 'torso'])
    expect(rigDrawOrder(moved.parts.map((p) => p.id), moved.frames.f1).map((p) => p.partId)).toEqual(['arm_near_up', 'torso'])
  })

  it('shows the rig only when meta.partRig is set', async () => {
    const off = await rigAsset('06-parts', null)
    expect((await (await EditorSession.open(off.lib.root, off.assetId, '06-parts')).view()).rig).toBeNull()
    const on = await rigAsset('06-parts', 'biped')
    const rig = (await (await EditorSession.open(on.lib.root, on.assetId, '06-parts')).view()).rig
    expect(rig).toMatchObject({ stage: 'parts', partRig: 'biped' })
    expect(rig?.parts.map((p) => [p.name, p.depth, p.parentName])).toEqual([
      ['몸통', 0, null],
      ['가까운 위팔', 1, '몸통']
    ])
    expect(rig?.owners[2 * 6 + 2]).toBe('arm_near_up')
    expect(rig?.owners[2 * 6 + 1]).toBe('torso')
    expect(rig?.rebuildWhy).toBe('자세는 캐릭터 동작 단계에서 짓습니다')
  })

  it('moves an anchor, changes the order and paints a hidden cell, each one undoable edit', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    await session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'anchor', before: { x: 2, y: 2 }, after: { x: 2, y: 3 } })
    await session.act({ type: 'rigOrder', partId: 'arm_near_up', before: 1, after: 0 })
    await expect(session.act({ type: 'rigPaint', shapeId: 'torso.base', cells: [{ x: 0, y: 2, before: DARK, after: RED }] })).rejects.toThrow(/보이는 칸/)
    const view = await session.view()
    expect(view.history.map((h) => h.reason)).toEqual(['가까운 위팔을 뒤로', '가까운 위팔 붙는 점을 (2, 2)에서 (2, 3)로 옮김'])
    expect((await rigLayer(stage)).parts.find((p) => p.id === 'arm_near_up')?.anchor).toEqual({ x: 2, y: 3 })
    await session.undo()
    expect((await rigLayer(stage)).parts.map((p) => p.id)).toEqual(['torso', 'arm_near_up'])
    // With the arm back in front, torso (1, 2) is hidden again and may be painted.
    await session.act({ type: 'rigPaint', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: DARK, after: RED }] })
    expect((await session.view()).history[0].reason).toBe('몸통 모양 1칸 칠함')
    await session.act({ type: 'rigPaint', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: RED, after: null }] })
    expect((await session.view()).history[0].reason).toBe('몸통 모양 1칸 지움')
  })

  it('adds a ramp and refuses a pose without the rig build', async () => {
    const { lib, assetId } = await rigAsset('motion-walk', 'biped')
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    await session.act({ type: 'rigRamp', name: '피부', before: null, after: [DARK, LIGHT] })
    expect((await session.view()).rig?.ramps).toEqual([{ name: '피부', colors: [DARK, LIGHT] }])
    expect((await session.view()).rig?.rebuildWhy).toBe('리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다')
    await expect(session.act({ type: 'rigPose', frameId: 'f1', rot: { neck: 10 } })).rejects.toThrow('리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다')
  })

  it('turns the chosen part −15°, 0° and +15° through the app turner, and says why when there is none', async () => {
    const { lib, assetId } = await rigAsset('06-parts', 'biped')
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    expect((await session.view()).rig?.turnWhy).toBe('돌려 보기(Python)가 이 창에 아직 연결되지 않았습니다')
    await expect(session.turnPreview('arm_near_up')).rejects.toThrow('돌려 보기(Python)')
    const asked: Parameters<RigTurner>[0][] = []
    session.rigTurner = async (req) => {
      asked.push(req)
      return req.degrees.map(() => new Uint8Array([137, 80, 78, 71]))
    }
    expect((await session.view()).rig?.turnWhy).toBeNull()
    const images = await session.turnPreview('arm_near_up')
    expect(asked.map((r) => [r.bone, r.degrees, r.pose, r.layerId])).toEqual([['arm_near_up', [-15, 0, 15], null, 'rig']])
    expect(images.map((i) => i.label)).toEqual(['가까운 위팔 −15°', '0° · 지금', '가까운 위팔 +15°'])
    expect(images[0].src).toBe('data:image/png;base64,iVBORw==')
    session.rigTurner = async () => [new Uint8Array([1])]
    await expect(session.turnPreview('arm_near_up')).rejects.toThrow('각도 수와 다릅니다')
  })
})

const BLUE = '#2a5a7a'
const POSE = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }

async function edit(stage: StageStore<PixelDocument>, build: (doc: PixelDocument) => EditChange[]): Promise<PixelDocument> {
  const doc = (await stage.readDraft()).document
  const saved = await stage.saveEdit({ author: 'human', reason: '시험', baseHash: documentHash(doc), changes: build(doc) })
  if (!saved) throw new Error('바뀐 것이 없습니다')
  return saved.document
}

describe('M5 review fixes', () => {
  it('reopens a rig draft with fractional move and IK coordinates and preserves its hash', async () => {
    const { stage } = await rigAsset('motion-walk', 'biped')
    const pose = { ...POSE, move: { root: { x: 0.25, y: -1.7 } }, ik: { leg: { x: 2.75, y: 3.5 } } }
    const saved = await edit(stage, () => [{ type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: pose } }])
    expect((await rigLayer(stage)).poses?.f1).toEqual(pose)
    expect(await hashOf(stage)).toBe(documentHash(saved))

    const anchor = (await rigLayer(stage)).parts[0].anchor
    await expect(edit(stage, () => [{
      type: 'value', path: ['layers', 0, 'parts', 0, 'anchor'], before: { ...anchor }, after: { ...anchor, x: 0.25 }
    }])).rejects.toThrow(/anchor\.x.*정수/)
  })

  it('counts a pose change for the parts it moves even when no cell changes', async () => {
    const { stage } = await rigAsset('motion-walk', 'biped')
    const doc = (await stage.readDraft()).document
    const layer = await rigLayer(stage)
    const posed = (rot: Record<string, number>): PixelDocument => ({ ...doc, layers: [{ ...layer, poses: { f1: { ...POSE, rot } } }] })
    const arm = rigScope(posed({}), posed({ arm_near_up: 5 }))
    expect([...arm.parts]).toEqual(['arm_near_up'])
    expect(scopeProblem(doc, arm, { parts: ['torso'] })).toBe('범위 밖 부위가 바뀝니다: arm_near_up')
    // The neck turns the arm hanging from it too.
    expect([...rigScope(posed({}), posed({ neck: 5 })).parts].sort()).toEqual(['arm_near_up', 'torso'])
    expect(scopeProblem(doc, rigScope(posed({}), posed({ nope: 5 })), { parts: ['torso'] })).toContain('어느 부위를 움직이는지 알 수 없어')
  })

  it('takes only the cells when the person changed the rig during the run', async () => {
    const { lib, assetId } = await rigAsset('06-parts', 'biped')
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    const rig = await rigLayer(new StageStore<PixelDocument>(asset, '06-parts'))
    const base = await edit(stage, (d) => [
      { type: 'value', path: ['height'], before: d.height, after: 6 },
      { type: 'value', path: ['layers'], before: d.layers as never, after: [...d.layers, rig] as never }
    ])
    await createAiDraft(asset, '04-touch', 'r1', base)
    const ai = await edit(openAiDraft(asset, '04-touch', 'r1'), (d) => [
      { type: 'value', path: ['palette'], before: d.palette, after: [...d.palette, BLUE] },
      { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: RED }, { x: 0, y: 3, before: null, after: BLUE }] },
      ...setPartPoint(d, 'rig', 'arm_near_up', 'anchor', { before: { x: 2, y: 2 }, after: { x: 3, y: 2 } })
    ])
    const mine = await edit(stage, (d) => setPartOrder(d, 'rig', 'arm_near_up', { before: 1, after: 0 }))
    const input = { stage, base, ai, ctx: { blobs: asset.blobs }, runId: 'r1', draftHash: documentHash(mine), picks: [], reason: '받아들임' }
    await expect(takeRun(input)).rejects.toThrow('칸만 받거나 실행을 다시 하세요')
    const taken = await takeRun({ ...input, cellsOnly: true })
    expect([taken.taken, taken.skipped, taken.rig]).toEqual([1, 1, false])
    const after = (await stage.readDraft()).document
    const body = after.layers.find((l) => l.id === 'body')
    if (body?.kind !== 'pixel') throw new Error('no body layer')
    const picture = decodePng(await asset.blobs.get(body.cels.f1.image))
    expect([pixelAt(picture, 0, 0), pixelAt(picture, 0, 3)]).toEqual([RED, null])
    expect(after.palette).not.toContain(BLUE)
    const kept = after.layers.find((l) => l.id === 'rig')
    expect(kept?.kind === 'rig-part' ? [kept.parts.map((p) => p.id), kept.parts.find((p) => p.id === 'arm_near_up')?.anchor] : null)
      .toEqual([['arm_near_up', 'torso'], { x: 2, y: 2 }])
  })

  it('keeps rig motion cuts in plan order and the rebuild mark on a copied cut', async () => {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped')
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    const why = '컷 수와 순서를 바꾸려면 「새 동작 만들기」에서 원본을 골라 동작 메뉴의 「동작 편집기에서 열기」를 누르세요.'
    expect((await session.view()).cutsWhy).toBe(why)
    await expect(session.act({ type: 'addFrame', after: 'f1' })).rejects.toThrow(why)
    await edit(stage, () => [{ type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: POSE } }])
    const marked = await edit(stage, (d) => setPartPoint(d, 'rig', 'arm_near_up', 'anchor', { before: { x: 2, y: 2 }, after: { x: 2, y: 3 } }))
    const copied = duplicateFrame(marked, 'f1')
    const doc = await edit(stage, () => copied.changes)
    const layer = doc.layers[0]
    expect(layer.kind === 'rig-part' ? layer.needsRebuild : null).toEqual(['f1', copied.frameId])
  })

  it('keeps the existing placements when moving an anchor on a replayed cut', async () => {
    const { stage } = await rigAsset('motion-walk', 'biped')
    const layer = await rigLayer(stage)
    const drawn = layer.frames.f1.map((p) => p.partId === 'arm_near_up' ? { ...p, offset: { x: 0, y: 0 } } : p)
    await edit(stage, () => [
      { type: 'value', path: ['layers', 0, 'frames', 'f1'], before: layer.frames.f1, after: drawn },
      { type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: POSE } }
    ])
    await edit(stage, (doc) => setPartPoint(doc, 'rig', 'arm_near_up', 'anchor', {
      before: { x: 2, y: 2 }, after: { x: 3, y: 2 }, keepDrawn: true
    }))
    const after = await rigLayer(stage)
    expect(after.frames.f1.map(({ x, y }) => [x, y])).toEqual(drawn.map(({ x, y }) => [x, y]))
    expect(after.frames.f1.find(({ partId }) => partId === 'arm_near_up')?.offset).toEqual({ x: -1, y: 0 })
    expect(after.parts.find(({ id }) => id === 'arm_near_up')?.pivot).toEqual({ x: 3, y: 2 })
    expect(after.needsRebuild).toEqual(['f1'])
  })

  it('says the directions of a 07 document without a rig layer', async () => {
    const { lib, assetId, stage } = await rigAsset('07-directions', null)
    await edit(stage, () => [{ type: 'value', path: ['directions'], before: null, after: { set: 'top-down', base: 'e', drawn: { n: 'f1' }, flip: { w: 'e' } } }])
    const view = await (await EditorSession.open(lib.root, assetId, '07-directions')).view()
    expect([view.rig, view.directionsText]).toEqual([null, '기준 e · n(컷 1) · w는 e를 뒤집음'])
  })
})

describe('05 joints moved by hand (흠 17)', () => {
  it('asks for 다시 검사 and blocks until the 05 checks judged this very draft', async () => {
    const { lib, assetId, stage } = await rigAsset('05-joints', 'biped')
    const target = { root: lib.root, assetId, stageId: '05-joints' }
    const view = await openStage(target)
    const row = view.checks?.checks.find(({ id }) => id === 'jointsChecked')
    expect(row).toMatchObject({ level: 'block', ok: false, amount: '다시 검사 필요', label: '관절 검사' })
    await saveStageArtifacts(await stageContext(target), (await stage.readDraft()).document, { checks: [], proposals: [] })
    expect((await openStage(target)).checks?.checks.some(({ id }) => id === 'jointsChecked')).toBe(false)
  })
})

describe('M21 W3 cut order reset follows the motion plan', () => {
  /** A motion-walk draft whose one cut was built with the arm behind the body, as its plan pose says. */
  async function plannedMotion(planOrder: Record<string, number>, reconstructed: boolean, rig = rigJson()) {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped', rig)
    const layer = await rigLayer(stage)
    // The build counts every rig.json slot, a hidden one (no picture yet) too.
    const ids = rig.slots.map((slot) => slot.name)
    // What the rig build writes: rank in the plan order minus the 06 position (python/rig_ops.py).
    const ranked = [...ids].sort((a, b) => (planOrder[a] ?? 0) - (planOrder[b] ?? 0) || ids.indexOf(a) - ids.indexOf(b))
    const built = reconstructed ? layer.frames.f1 : layer.frames.f1.map((p) => ({ ...p, z: ranked.indexOf(p.partId) - ids.indexOf(p.partId) }))
    const pose = { ...POSE, order: planOrder }
    await edit(stage, () => [
      { type: 'value', path: ['layers', 0, 'frames', 'f1'], before: layer.frames.f1, after: built },
      { type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: pose } }
    ])
    await writeJsonAtomic(settingsPath(stage), { plan: { rig: { poses: [pose], cuts: [{}], ...(reconstructed ? { reconstructed: true } : {}) } } })
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    const order = async () => {
      const now = await rigLayer(stage)
      return rigDrawOrder(now.parts.map((p) => p.id), now.frames.f1).map((p) => p.partId)
    }
    const changed = async () => (await session.view()).frames[0].rigOrderChanged
    return { stage, session, order, changed, built, pose }
  }

  it('marks an untouched model cut as unchanged even when its plan puts the arm behind the body', async () => {
    const { order, changed } = await plannedMotion({ arm_near_up: 0, torso: 1 }, false)
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
  })

  it('puts the arm back behind the body, as planned, after it was moved to the front', async () => {
    const { stage, session, order, changed, built, pose } = await plannedMotion({ arm_near_up: 0, torso: 1 }, false)
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'arm_near_up', to: 1, scope: 'frame' })
    expect(await order()).toEqual(['torso', 'arm_near_up'])
    expect(await changed()).toBe(true)
    await session.act({ type: 'rigResetOrder', frameId: 'f1' })
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
    const layer = await rigLayer(stage)
    expect(layer.frames.f1).toEqual(built)
    expect(layer.poses?.f1).toEqual(pose)
  })

  it('counts a hidden slot between the parts the way the build does (리뷰 중간 1)', async () => {
    // Slots [body, hidden, arm], every plan order -1: the build gives the arm z -1, so the arm draws behind the body.
    const base = rigJson()
    const rig: RigFolderJson = {
      ...base,
      bones: [...base.bones, { name: 'tail', parent: 'root', pivot: [2, 4], radius: 1, part: 'tail' }],
      slots: [base.slots[0], { name: 'tail', bone: 'tail', part: null, bones: ['tail'] }, base.slots[1]]
    }
    const { stage, session, order, changed, built, pose } = await plannedMotion({ torso: -1, arm_near_up: -1 }, false, rig)
    expect(built.map((p) => [p.partId, p.z])).toEqual([['torso', 0], ['arm_near_up', -1]])
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'arm_near_up', to: 1, scope: 'frame' })
    expect(await changed()).toBe(true)
    await session.act({ type: 'rigResetOrder', frameId: 'f1' })
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
    const layer = await rigLayer(stage)
    expect(layer.frames.f1).toEqual(built)
    expect(layer.poses?.f1).toEqual(pose)
  })

  it('still resets to the 06 order for a reconstructed motion and a planned cut without its own order', async () => {
    for (const reconstructed of [true, false]) {
      const { session, order, changed } = await plannedMotion({}, reconstructed)
      await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'torso', to: 1, scope: 'frame' })
      expect(await order()).toEqual(['arm_near_up', 'torso'])
      expect(await changed()).toBe(true)
      await session.act({ type: 'rigResetOrder', frameId: 'f1' })
      expect(await order()).toEqual(['torso', 'arm_near_up'])
      expect(await changed()).toBe(false)
    }
  })
})

describe('W70b rebuild every marked cut, and 이 컷 되돌리기 before any version', () => {
  it('rebuilds every cut still marked in one press, each with its own pose, and keeps the rest (35번, 리뷰 8)', async () => {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped')
    const two = duplicateFrame((await stage.readDraft()).document, 'f1')
    await edit(stage, () => two.changes)
    const three = duplicateFrame((await stage.readDraft()).document, 'f1')
    await edit(stage, () => three.changes)
    const [f1, f2, f3] = (await stage.readDraft()).document.frames.map((f) => f.id)
    // Three cuts on three poses; the last one is not marked and keeps its places.
    const poses = { [f1]: { ...POSE, rot: { neck: 5 } }, [f2]: { ...POSE, rot: { neck: -5 } }, [f3]: { ...POSE, rot: { neck: 0 } } }
    await edit(stage, () => [
      { type: 'value', path: ['layers', 0, 'poses'], before: null, after: poses },
      { type: 'value', path: ['layers', 0, 'needsRebuild'], before: null, after: [f1, f2] }
    ])
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    // A painted shape the build must not replace.
    await session.act({ type: 'rigPaint', shapeId: 'arm_near_up.base', cells: [{ x: 0, y: 0, before: LIGHT, after: RED }] })
    const start = await rigLayer(stage)
    const painted = start.shapes.find((s) => s.id === 'arm_near_up.base')
    expect(painted?.touched).toBe(true)
    expect((await session.view()).rig?.rebuildCuts).toEqual([f1, f2])
    const asked: { cuts: string[]; rot: Record<string, number>[] }[] = []
    // A stand-in build: the arm one cell right on a forward lean, one cell left on a back lean.
    session.rigBuilder = async (req) => {
      asked.push({ cuts: req.cuts, rot: req.cuts.map((id) => req.poses[id].rot) })
      const lean = (id: string): number => Math.sign(req.poses[id].rot.neck ?? 0)
      return {
        plan: { poses: req.document.frames.map((f) => req.poses[f.id] ?? POSE), cuts: req.document.frames.map(() => ({})), loop: false, ground: 'floor', travel: 0, hit: null },
        built: {
          parts: { char: 'test', canvas: [6, 6], ground_y: 5, facing: 'right', symbols: { '.': 'transparent', '1': DARK, '2': RED, '3': LIGHT }, layers: [] },
          variants: [
            { part: 'torso', variant: 'base', tile_size: [2, 6], ref: [0, 0], anchors: {}, rows: ['22', '11', '11', '11', '11', '1.'], angle: 0 },
            { part: 'arm_near_up', variant: 'base', tile_size: [1, 2], ref: [0, 0], anchors: {}, rows: ['3', '3'], angle: 0 }
          ],
          motion: { tag: 'm', direction: 'forward', repeat: 0, frames: req.cuts.map((id) => ({ label: id, ms: 100, parts: [
            { part: 'torso', variant: 'base', z: 0, anchor: null, offset: [0, 0], pos: [1, 0] },
            { part: 'arm_near_up', variant: 'base', z: 0, anchor: null, offset: [0, 0], pos: [2 + lean(id), 2] }
          ] })) }
        }
      }
    }
    const expectedHash = (await session.view()).docHash
    await expect(session.act({ type: 'rigRebuildAll', frameIds: [f2], expectedHash: 'stale' })).rejects.toThrow()
    expect(asked).toEqual([])
    await session.act({ type: 'rigRebuildAll', frameIds: [f2, f3], expectedHash })
    expect(asked).toEqual([{ cuts: [f2], rot: [{ neck: -5 }] }])
    expect((await session.view()).rig?.rebuildCuts).toEqual([f1])
    await session.undo()
    asked.length = 0
    await session.act({ type: 'rigRebuildAll' })
    expect(asked).toEqual([{ cuts: [f1, f2], rot: [{ neck: 5 }, { neck: -5 }] }])
    const armAt = (layer: Awaited<ReturnType<typeof rigLayer>>, id: string) => layer.frames[id].find((p) => p.partId === 'arm_near_up')?.x
    const built = await rigLayer(stage)
    expect([armAt(built, f1), armAt(built, f2), armAt(built, f3)]).toEqual([3, 1, armAt(start, f3)])
    expect(built.frames[f3]).toEqual(start.frames[f3])
    expect(built.shapes.find((s) => s.id === 'arm_near_up.base')).toEqual(painted)
    expect(built.needsRebuild).toEqual([])
    const view = await session.view()
    expect(view.history[0].reason).toBe('컷 1, 2 자세를 다시 지음')
    expect(view.rig?.rebuildCuts).toEqual([])
    // One press, one edit: ⌘Z puts both cuts back, and redo builds them again.
    await session.undo()
    expect(await rigLayer(stage)).toEqual(start)
    await session.redo()
    expect(await rigLayer(stage)).toEqual(built)
  })

  it('puts a cut back as last built when nothing is confirmed yet (36번)', async () => {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped')
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    expect((await session.view()).restoreWhy).toBe('이 컷의 칸과 시간이 지은 그대로입니다')
    // A run's edit is part of what was built; the person's edits after it are not.
    const doc = (await stage.readDraft()).document
    await stage.saveEdit({ author: 'run:r1', reason: '짓기', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['frames', 0, 'durationMs'], before: 100, after: 150 }] })
    await session.act({ type: 'setDuration', frameId: 'f1', ms: 300 })
    await session.act({ type: 'setDuration', frameId: 'f1', ms: 400 })
    expect((await session.view()).restoreWhy).toBeNull()
    await session.act({ type: 'restoreFrame', frameId: 'f1' })
    const view = await session.view()
    expect(view.frames[0].durationMs).toBe(150)
    expect(view.history[0].reason).toBe('컷 1을 지은 그대로 되돌림')
    expect(view.restoreWhy).toBe('이 컷의 칸과 시간이 지은 그대로입니다')
  })
})

/** An edit by a run, as an AI rerun saves it. */
async function runEdit(stage: StageStore<PixelDocument>, build: (doc: PixelDocument) => EditChange[], builds?: true): Promise<void> {
  const doc = (await stage.readDraft()).document
  await stage.saveEdit({ author: builds ? 'human' : 'run:r1', reason: '짓기', baseHash: documentHash(doc), changes: build(doc), builds })
}
const timeOf = (id: string) => (doc: PixelDocument): number => doc.frames.find((f) => f.id === id)!.durationMs
const retime = (id: string, ms: number) => (doc: PixelDocument): EditChange[] => {
  const at = doc.frames.findIndex((f) => f.id === id)
  return [{ type: 'value', path: ['frames', at, 'durationMs'], before: doc.frames[at].durationMs, after: ms }]
}

describe('W70b 리뷰 반영: 이 컷 되돌리기 before any version', () => {
  async function twoCuts() {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped')
    const copy = duplicateFrame((await stage.readDraft()).document, 'f1')
    await runEdit(stage, () => copy.changes)
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    return { stage, session, f2: copy.frameId }
  }
  const draft = async (stage: StageStore<PixelDocument>) => (await stage.readDraft()).document

  it('keeps a person\'s edit to cut 1 undoable after a run built cut 2 again (1)', async () => {
    const { stage, session, f2 } = await twoCuts()
    await session.act({ type: 'setDuration', frameId: 'f1', ms: 300 })
    await runEdit(stage, retime(f2, 150))
    await session.act({ type: 'selectFrame', frameId: 'f1' })
    expect((await session.view()).restoreWhy).toBeNull()
    await session.act({ type: 'restoreFrame', frameId: 'f1' })
    expect([timeOf('f1')(await draft(stage)), timeOf(f2)(await draft(stage))]).toEqual([100, 150])
    await session.act({ type: 'selectFrame', frameId: f2 })
    expect((await session.view()).restoreWhy).toBe('이 컷의 칸과 시간이 지은 그대로입니다')
  })

  it('counts a build a person asked for (builds) as built, and only for the cuts it changed (1)', async () => {
    const { stage, session, f2 } = await twoCuts()
    await session.act({ type: 'setDuration', frameId: 'f1', ms: 300 })
    await runEdit(stage, retime(f2, 200), true)
    const last = (await stage.readDraft()).history.done.at(-1)!
    expect((await stage.readEdit(last)).builds).toBe(true)
    await session.act({ type: 'setDuration', frameId: f2, ms: 250 })
    await session.act({ type: 'restoreFrame', frameId: f2 })
    await session.act({ type: 'restoreFrame', frameId: 'f1' })
    expect([timeOf('f1')(await draft(stage)), timeOf(f2)(await draft(stage))]).toEqual([100, 200])
  })

  it('reads a build saved before builds was recorded as built, by the reason the app wrote (리뷰2 4)', async () => {
    const { stage, session, f2 } = await twoCuts()
    const doc = await draft(stage)
    await stage.saveEdit({ author: 'human', reason: '컷 2 자세를 다시 지음', baseHash: documentHash(doc), changes: retime(f2, 200)(doc) })
    await session.act({ type: 'setDuration', frameId: f2, ms: 250 })
    await session.act({ type: 'restoreFrame', frameId: f2 })
    expect(timeOf(f2)(await draft(stage))).toBe(200)
    // A person's own edit with any other reason is still not a build.
    const now = await draft(stage)
    await stage.saveEdit({ author: 'human', reason: '시험', baseHash: documentHash(now), changes: retime(f2, 300)(now) })
    await session.act({ type: 'restoreFrame', frameId: f2 })
    expect(timeOf(f2)(await draft(stage))).toBe(200)
  })

  it('puts a cut back on a shape grown by 외곽선 그리기 without moving it, and ⌘Z moves no other cut (2)', async () => {
    const { stage, session, f2 } = await twoCuts()
    await session.act({ type: 'selectFrame', frameId: f2 })
    await session.act({ type: 'setDuration', frameId: f2, ms: 300 })
    // One cell left of the arm: the shared shape grows by a column and every cut's place moves one cell left.
    await session.act({ type: 'rigPaint', shapeId: 'arm_near_up.base', cells: [{ x: -1, y: 0, before: null, after: DARK }], finish: true })
    const armAt = async (id: string) => (await rigLayer(stage)).frames[id].find((p) => p.partId === 'arm_near_up')?.x
    expect([await armAt('f1'), await armAt(f2)]).toEqual([1, 1])
    await session.act({ type: 'restoreFrame', frameId: f2 })
    expect([await armAt('f1'), await armAt(f2), timeOf(f2)(await draft(stage))]).toEqual([1, 1, 100])
    await session.undo()
    expect([await armAt('f1'), await armAt(f2), timeOf(f2)(await draft(stage))]).toEqual([1, 1, 300])
    await session.redo()
    expect([await armAt('f1'), await armAt(f2)]).toEqual([1, 1])
    // Only the grown shape is left: the press would change nothing, so it says why instead.
    expect((await session.view()).restoreWhy).toBe('이 컷이 다른 컷과 함께 쓰는 가까운 위팔 모양이 바뀌었습니다. 모양은 컷 되돌리기로 돌아가지 않으니 ⌘Z나 편집 기록으로 되돌립니다')
  })

  it('does not move a cut put back after only a point moved (리뷰2 1)', async () => {
    const { stage, session, f2 } = await twoCuts()
    await session.act({ type: 'selectFrame', frameId: f2 })
    await session.act({ type: 'setDuration', frameId: f2, ms: 300 })
    await session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'pivot', before: { x: 2, y: 2 }, after: { x: 2, y: 3 } })
    const arm = async (id: string) => (await rigLayer(stage)).frames[id].find((p) => p.partId === 'arm_near_up')
    const before = [await arm('f1'), await arm(f2)]
    expect((await rigLayer(stage)).shapes.find((s) => s.id === 'arm_near_up.base')?.grown).toBeUndefined()
    await session.act({ type: 'restoreFrame', frameId: f2 })
    expect([(await arm('f1'))?.x, (await arm('f1'))?.y, (await arm(f2))?.x, (await arm(f2))?.y]).toEqual([before[0]?.x, before[0]?.y, before[1]?.x, before[1]?.y])
    expect(timeOf(f2)(await draft(stage))).toBe(100)
  })

  it('records how far a shape grew, apart from its points (리뷰2 1)', async () => {
    const { stage, session } = await twoCuts()
    await session.act({ type: 'rigPaint', shapeId: 'arm_near_up.base', cells: [{ x: -1, y: -1, before: null, after: DARK }], finish: true })
    expect((await rigLayer(stage)).shapes.find((s) => s.id === 'arm_near_up.base')?.grown).toEqual({ x: 1, y: 1 })
  })

  it('says why when only the inside of a shared shape was painted (3)', async () => {
    const { session } = await twoCuts()
    await session.act({ type: 'rigPaint', shapeId: 'arm_near_up.base', cells: [{ x: 0, y: 0, before: LIGHT, after: RED }] })
    expect((await session.view()).restoreWhy).toBe('이 컷이 다른 컷과 함께 쓰는 가까운 위팔 모양이 바뀌었습니다. 모양은 컷 되돌리기로 돌아가지 않으니 ⌘Z나 편집 기록으로 되돌립니다')
  })
})

describe('W70b 붙는 점 하나로: one point while anchor and pivot share a cell', () => {
  const pointsOf = async (stage: StageStore<PixelDocument>) => {
    const arm = (await rigLayer(stage)).parts.find((p) => p.id === 'arm_near_up')
    return { anchor: arm?.anchor, pivot: arm?.pivot }
  }

  it('moves both points with the joined handle, keeps them apart after a split, and joins them again', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    expect(await pointsOf(stage)).toEqual({ anchor: { x: 2, y: 2 }, pivot: { x: 2, y: 2 } })

    await session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'both', before: { x: 2, y: 2 }, after: { x: 2, y: 3 } })
    expect(await pointsOf(stage)).toEqual({ anchor: { x: 2, y: 3 }, pivot: { x: 2, y: 3 } })
    expect((await session.view()).history[0].reason).toBe('가까운 위팔 붙는 점(도는 점 함께) (2, 2)에서 (2, 3)로 옮김')
    await session.undo()
    expect(await pointsOf(stage)).toEqual({ anchor: { x: 2, y: 2 }, pivot: { x: 2, y: 2 } })

    // 도는 점 나누기 then moving the pivot: only the pivot moves.
    await session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'pivot', before: { x: 2, y: 2 }, after: { x: 3, y: 2 } })
    expect(await pointsOf(stage)).toEqual({ anchor: { x: 2, y: 2 }, pivot: { x: 3, y: 2 } })
    await expect(session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'both', before: { x: 2, y: 2 }, after: { x: 2, y: 3 } })).rejects.toThrow(/함께 옮길 수 없습니다/)

    // 도는 점 합치기: the pivot goes back onto the anchor, as one edit.
    await session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'pivot', before: { x: 3, y: 2 }, after: { x: 2, y: 2 }, join: true })
    expect(await pointsOf(stage)).toEqual({ anchor: { x: 2, y: 2 }, pivot: { x: 2, y: 2 } })
    expect((await session.view()).history[0].reason).toBe('가까운 위팔 도는 점을 붙는 점에 합침')
  })
})
