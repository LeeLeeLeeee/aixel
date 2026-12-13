import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { JsonValue } from '../../src/core/json'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { asDrawnDocument, celHash, DRAWN_FILE, ensureDrawnFile, poseHash, type DrawnRecord } from '../../src/core/stages/drawnCuts'
import { settingsPath } from '../../src/core/stages/motions'
import { EditorSession, POSE_LAYER_ON_WHY } from '../../src/main/editorService'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

// W71 묶음 D (design _lead/w71/design.md 4절): the editor on a drawn motion (새로 그리기 동작). The rig layer is the cuts'
// 자세 그림, kept hidden; a person paints the 「그린 컷」 layer. The motion here is made by hand, as bundle A leaves it.
const LIGHT = '#f0c09a'
const STAGE = 'motion-walk'

function rigJson(): RigFolderJson {
  return {
    version: 1, char: 'test', body: 'biped', canvas: [6, 6], ground_y: 5, height: 6,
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
    tips: { neck: [2, 0] }, rest: null, thickness: { arm_near_up: 1 }, edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT }, base: 'base.png'
  }
}
const PARTS = {
  torso: { at: [1, 0] as [number, number], rows: ['22', '11', '11', '11', '11', '1.'] },
  arm_near_up: { at: [2, 2] as [number, number], rows: ['3', '3'] }
}

const draftOf = async (stage: StageStore<PixelDocument>): Promise<PixelDocument> => (await stage.readDraft()).document
const recordOf = async (stage: StageStore<PixelDocument>): Promise<DrawnRecord> => await readJson(join(stage.dir, DRAWN_FILE)) as DrawnRecord
const layersEdit = (doc: PixelDocument, next: PixelDocument['layers']): EditChange[] =>
  [{ type: 'value', path: ['layers'], before: doc.layers as unknown as JsonValue, after: next as unknown as JsonValue }]

/** A two-cut rig motion of a 6×6 picture; `drawn`: made a drawn motion (rig hidden, 「그린 컷」 layer, `drawn.json`). */
async function motion(drawn: boolean) {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, LIGHT] })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'biped' }))
  const asset = await openAsset(lib, assetId)
  const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const one: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const made = duplicateFrame(one, 'f1')
  const stage = new StageStore<PixelDocument>(asset, STAGE)
  await stage.createDraft(one, 'tool:test')
  await stage.applyEdit({ author: 'run:build', reason: '짓기', baseHash: documentHash(one), changes: made.changes })
  const settings = { request: { name: '걷기', description: '', frameCount: 2, loop: true }, plan: { kind: 'rig' }, ...(drawn && { picture: 'drawn' }) }
  await writeJsonAtomic(settingsPath(stage), settings as unknown as JsonValue)
  if (drawn) {
    await ensureDrawnFile(stage)
    const doc = await draftOf(stage)
    await stage.saveEdit({ author: 'run:build', reason: '자세 그림', baseHash: documentHash(doc), changes: layersEdit(doc, asDrawnDocument(doc).layers) })
  }
  return { lib, assetId, asset, stage, f2: made.frameId }
}

/** An AI drawing run's picture of `cutId` taken, as bundle A's acceptDrawnRun saves it: the cel and its record, one edit. */
async function drawCut(stage: StageStore<PixelDocument>, cutId: string, color: string, runId = 'r1'): Promise<void> {
  const doc = await draftOf(stage)
  const picture = blankImage(6, 6)
  for (let y = 1; y < 6; y++) setPixel(picture, 2, y, color)
  const next = structuredClone(doc)
  const layer = next.layers.find(({ id }) => id === 'drawn')
  if (layer?.kind !== 'pixel') throw new Error('no 그린 컷 layer')
  layer.cels[cutId] = { image: await stage.asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0, z: 0 }
  const record = await recordOf(stage)
  const entry = { by: 'ai' as const, pose: poseHash(next, cutId), cel: celHash(next, cutId)!, runId }
  await stage.saveEdit({
    author: `run:${runId}`, reason: '컷 그리기', baseHash: documentHash(doc), changes: layersEdit(doc, next.layers),
    linked: [{ name: DRAWN_FILE, after: { ...record, cuts: { ...record.cuts, [cutId]: entry } } as unknown as JsonValue }]
  })
}

/** Moves the arm one cell in `cutId` (a pose change the way a turn handle or a rebuild makes one, without the build). */
async function movePose(stage: StageStore<PixelDocument>, cutId: string): Promise<void> {
  const doc = await draftOf(stage)
  const next = structuredClone(doc)
  const rig = next.layers.find(({ kind }) => kind === 'rig-part')
  if (rig?.kind !== 'rig-part') throw new Error('no rig layer')
  rig.frames[cutId] = rig.frames[cutId]!.map((p) => p.partId === 'arm_near_up' ? { ...p, x: p.x + 1 } : p)
  await stage.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(doc), changes: layersEdit(doc, next.layers) })
}

describe('W71 편집기: 새로 그리기 동작', () => {
  it('숨긴 자세 그림과 그린 컷 레이어가 있는 동작을 열고, 그린 컷에 칠하면 그 컷에 「손질함」이 붙는다', async () => {
    const { lib, assetId, stage, f2 } = await motion(true)
    await drawCut(stage, 'f1', RED)
    const session = await EditorSession.open(lib.root, assetId, STAGE)
    let view = await session.view()
    expect(view.layers.map(({ name, kind, visible }) => ({ name, kind, visible }))).toEqual([
      { name: '자세 그림', kind: 'rig-part', visible: false },
      { name: '그린 컷', kind: 'pixel', visible: true }
    ])
    expect(view.drawn).toMatchObject({ poseLayerId: 'rig', drawLayerId: 'drawn', model: null, modelWhy: '모형에서 만든 동작이 아니라 모형 그림이 없습니다' })
    expect(view.drawn?.cuts).toEqual({
      f1: { state: 'drawn', handEdited: false, poseChanged: false },
      [f2]: { state: 'missing', handEdited: false, poseChanged: false }
    })
    // The cut pictures show the 그린 컷 alone: the hidden pose picture is not in them.
    expect(view.frames[0].cells.filter(Boolean).length).toBe(5)
    expect(view.frames[1].cells.every((cell) => cell === null)).toBe(true)
    // The rig still answers for the hidden layer (handles and the pose panel work on it).
    expect(view.rig?.stage).toBe('motion')
    expect(view.rig?.parts.map(({ id }) => id)).toEqual(['torso', 'arm_near_up'])

    await session.act({ type: 'cells', layerId: 'drawn', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: LIGHT }] })
    view = await session.view()
    expect(view.drawn?.cuts.f1).toEqual({ state: 'drawn', handEdited: true, poseChanged: false })
    expect(view.history[0].reason).toBe('컷 1 · 손으로 고침')
    await movePose(stage, 'f1')
    expect((await session.view()).drawn?.cuts.f1).toEqual({ state: 'drawn', handEdited: true, poseChanged: true })
  })

  it('새로 그리기 동작에서는 자세 그림 레이어를 눈 아이콘으로 켜지 않는다. 옛 동작은 지금처럼 켠다', async () => {
    const drawn = await motion(true)
    const session = await EditorSession.open(drawn.lib.root, drawn.assetId, STAGE)
    await expect(session.act({ type: 'setLayerVisible', layerId: 'rig', visible: true })).rejects.toThrow(POSE_LAYER_ON_WHY)
    expect((await draftOf(drawn.stage)).layers[0].visible).toBe(false)
    await session.act({ type: 'setLayerVisible', layerId: 'drawn', visible: false })
    await session.act({ type: 'setLayerVisible', layerId: 'drawn', visible: true })
    expect((await draftOf(drawn.stage)).layers[1].visible).toBe(true)

    const old = await motion(false)
    const oldSession = await EditorSession.open(old.lib.root, old.assetId, STAGE)
    const oldView = await oldSession.view()
    expect(oldView.drawn).toBeUndefined()
    expect(oldView.layers[0].name).not.toBe('자세 그림')
    await oldSession.act({ type: 'setLayerVisible', layerId: 'rig', visible: false })
    await oldSession.act({ type: 'setLayerVisible', layerId: 'rig', visible: true })
    expect((await draftOf(old.stage)).layers[0].visible).toBe(true)
  })

  it('확정한 판이 없으면 「이 컷 되돌리기」가 마지막으로 받은 그림과 자세로 돌리고, 두 표시가 사라진다', async () => {
    const { lib, assetId, stage, f2 } = await motion(true)
    await drawCut(stage, 'f1', RED)
    const drawnDoc = await draftOf(stage)
    const session = await EditorSession.open(lib.root, assetId, STAGE)
    expect((await session.view()).restoreWhy).toBe('이 컷의 그림과 자세가 마지막으로 받은 그림 그대로입니다')
    await session.act({ type: 'selectFrame', frameId: f2 })
    expect((await session.view()).restoreWhy).toBe('이 컷은 아직 그린 그림이 없어 되돌릴 곳이 없습니다')
    await session.act({ type: 'selectFrame', frameId: 'f1' })

    await session.act({ type: 'cells', layerId: 'drawn', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: LIGHT }] })
    await movePose(stage, 'f1')
    // Another run drew cut 2 meanwhile: putting cut 1 back leaves it as it is.
    await drawCut(stage, f2, DARK, 'r2')
    expect((await session.view()).restoreWhy).toBeNull()
    await session.act({ type: 'restoreFrame', frameId: 'f1' })
    const view = await session.view()
    expect(view.history[0].reason).toBe('컷 1을 마지막으로 받은 그림대로 되돌림')
    expect(view.drawn?.cuts.f1).toEqual({ state: 'drawn', handEdited: false, poseChanged: false })
    expect(view.drawn?.cuts[f2]).toEqual({ state: 'drawn', handEdited: false, poseChanged: false })
    const now = await draftOf(stage)
    expect(celHash(now, 'f1')).toBe(celHash(drawnDoc, 'f1'))
    expect(poseHash(now, 'f1')).toBe(poseHash(drawnDoc, 'f1'))
    expect((await recordOf(stage)).cuts.f1).toMatchObject({ by: 'ai', runId: 'r1', cel: celHash(drawnDoc, 'f1'), pose: poseHash(drawnDoc, 'f1') })
    expect(view.restoreWhy).toBe('이 컷의 그림과 자세가 마지막으로 받은 그림 그대로입니다')
  })

  it('확정한 판이 있으면 그 판대로 되돌리고 drawn.json을 함께 고치며, ⌘Z 한 번에 그림과 기록이 같이 돌아간다', async () => {
    const { lib, assetId, stage } = await motion(true)
    await drawCut(stage, 'f1', RED)
    const confirmed = await draftOf(stage)
    await stage.commitVersion('human', [], documentHash(confirmed))
    await drawCut(stage, 'f1', DARK, 'r2')
    const before = await recordOf(stage)
    const session = await EditorSession.open(lib.root, assetId, STAGE)
    await session.act({ type: 'cells', layerId: 'drawn', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: LIGHT }] })
    expect((await session.view()).drawn?.cuts.f1.handEdited).toBe(true)
    await session.act({ type: 'restoreFrame', frameId: 'f1' })
    const view = await session.view()
    expect(view.history[0].reason).toBe('컷 1을 확정한 1판대로 되돌림')
    expect(view.drawn?.cuts.f1).toEqual({ state: 'drawn', handEdited: false, poseChanged: false })
    expect(celHash(await draftOf(stage), 'f1')).toBe(celHash(confirmed, 'f1'))
    expect((await recordOf(stage)).cuts.f1).toEqual({ by: 'version', pose: poseHash(confirmed, 'f1'), cel: celHash(confirmed, 'f1') })
    expect(view.restoreWhy).toBe('이 컷의 그림과 자세가 확정한 1판과 같습니다')
    await session.undo()
    expect(await recordOf(stage)).toEqual(before)
    expect((await session.view()).drawn?.cuts.f1.handEdited).toBe(true)
  })

  it('옛 동작을 바꾼 뒤에는 그린 그림이 없는 확정 판 대신 마지막으로 받은 그림으로 되돌린다', async () => {
    const { lib, assetId, stage, f2 } = await motion(false)
    // Confirmed while the cuts were turned parts, then made a drawn motion (as 「새로 그리기로 바꾸기」 leaves it).
    await stage.commitVersion('human', [], documentHash(await draftOf(stage)))
    const settings = await readJson(settingsPath(stage)) as Record<string, JsonValue>
    await writeJsonAtomic(settingsPath(stage), { ...settings, picture: 'drawn' })
    await ensureDrawnFile(stage)
    const parts = await draftOf(stage)
    await stage.saveEdit({ author: 'human', reason: '새로 그리기로 바꾸기', baseHash: documentHash(parts), changes: layersEdit(parts, asDrawnDocument(parts).layers) })
    await drawCut(stage, 'f1', RED)
    const drawnDoc = await draftOf(stage)
    const session = await EditorSession.open(lib.root, assetId, STAGE)
    await session.act({ type: 'cells', layerId: 'drawn', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: LIGHT }] })
    await session.act({ type: 'restoreFrame', frameId: 'f1' })
    const view = await session.view()
    expect(view.history[0].reason).toBe('컷 1을 마지막으로 받은 그림대로 되돌림')
    expect(celHash(await draftOf(stage), 'f1')).toBe(celHash(drawnDoc, 'f1'))
    await session.act({ type: 'selectFrame', frameId: f2 })
    expect((await session.view()).restoreWhy).toBe('확정한 1판에 이 컷의 그린 그림이 없고, 받은 그림도 아직 없어 되돌릴 곳이 없습니다')
  })
})
