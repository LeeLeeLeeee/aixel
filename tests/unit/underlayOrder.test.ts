import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { compareRig, takeRun } from '../../src/core/aiDraft'
import { applyValueChange, isValueChange, type EditChange } from '../../src/core/edits'
import { addLayer, addReferenceLayer, deleteReferenceLayer, moveLayer } from '../../src/core/methods/pixel/docChanges'
import { PIXEL_LAYER_ORDER_SCHEMA_VERSION, PIXEL_SCHEMA_VERSION, parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { drawOrder } from '../../src/core/methods/pixel/grid'
import { pixelMethod } from '../../src/core/methods/pixel'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame, renderPixelLayers } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { readRigMotionChecks, recordRigMotionChecks } from '../../src/core/stages/motions'
import { tempLibrary } from './helpers'

const legacyId = '00000000-0000-4000-8000-000000000001'

async function fixture() {
  const asset = await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '겹침' })
  const dot = async (color: string) => {
    const image = blankImage(1, 1)
    setPixel(image, 0, 0, color)
    return asset.blobs.put(encodePng(image), 'png')
  }
  const red = await dot('#ff0000')
  const blue = await dot('#0000ff')
  const reference = await dot('#ffffff')
  const ref = (id: string, visible: boolean) => ({ id, name: id, visible, kind: 'reference' as const, image: reference, x: 0, y: 0 })
  const doc: PixelDocument = {
    schemaVersion: PIXEL_SCHEMA_VERSION, width: 1, height: 1, palette: ['#ff0000', '#0000ff'],
    frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }], tags: [],
    layers: [
      { id: 'a', name: 'a', visible: true, kind: 'pixel', cels: { f1: { image: red, x: 0, y: 0, z: 2 }, f2: { image: red, x: 0, y: 0, z: 3 } } },
      ref('swatch', false),
      ref(legacyId, true),
      { id: 'b', name: 'b', visible: true, kind: 'pixel', cels: { f1: { image: blue, x: 0, y: 0, z: 0 }, f2: { image: blue, x: 0, y: 0, z: 0 } } }
    ]
  }
  return { doc, reference, asset, ctx: { blobs: asset.blobs } }
}

function apply(doc: PixelDocument, changes: EditChange[]): PixelDocument {
  let current = doc
  for (const change of changes) {
    if (!isValueChange(change)) throw new Error('레이어 편집이 아닙니다')
    current = applyValueChange(current, change, 'forward')
  }
  return parsePixelDocument(current)
}

async function pixels(doc: PixelDocument, ctx: Awaited<ReturnType<typeof fixture>>['ctx']) {
  return Promise.all(doc.frames.flatMap(({ id }) => [BODY_KINDS, PREVIEW_KINDS].map(async (kinds) => pixelAt(await renderFrame(doc, ctx, id, kinds), 0, 0))))
}

describe('underlay layer order', () => {
  it('keeps the original z-order when adding an underlay beside a legacy underlay', async () => {
    const { doc, reference, ctx } = await fixture()
    const before = await pixels(doc, ctx)
    expect(before).toEqual(['#0000ff', '#0000ff', '#ff0000', '#ff0000'])
    const next = apply(doc, addReferenceLayer(doc, reference, '새 밑바탕').changes)
    expect(await pixels(next, ctx)).toEqual(before)
    for (const frame of doc.frames) {
      expect(drawOrder(next, frame.id).filter((id) => id === 'a' || id === 'b')).toEqual(drawOrder(doc, frame.id).filter((id) => id === 'a' || id === 'b'))
    }
  })

  it('keeps artwork unchanged when an underlay crosses it or is deleted', async () => {
    const { doc, ctx } = await fixture()
    const before = await pixels(doc, ctx)
    expect(await pixels(apply(doc, moveLayer(doc, legacyId, 1)), ctx)).toEqual(before)
    expect(await pixels(apply(doc, deleteReferenceLayer(doc, legacyId)), ctx)).toEqual(before)
  })

  it('keeps the confirmed picture and game export unchanged after adding an underlay', async () => {
    const { doc, reference, asset, ctx } = await fixture()
    const next = apply(doc, addReferenceLayer(doc, reference, '새 밑바탕').changes)
    if (!pixelMethod.output) throw new Error('확정 그림을 만들 수 없습니다')
    expect(await pixelMethod.output(next, ctx)).toEqual(await pixelMethod.output(doc, ctx))
    expect(await pixelMethod.exportFiles(next, ctx, asset.meta)).toEqual(await pixelMethod.exportFiles(doc, ctx, asset.meta))
  })

  it('adds new artwork above the existing layers after an underlay changes their slots', async () => {
    const { doc, reference, ctx } = await fixture()
    const withReference = apply(doc, addReferenceLayer(doc, reference, '새 밑바탕').changes)
    const added = addLayer(withReference, 'pixel', '새 그림')
    const next = apply(withReference, added.changes)
    const newLayer = next.layers.find((layer) => layer.id === added.layerId)
    const redLayer = doc.layers.find((layer) => layer.id === 'a')
    if (!newLayer || newLayer.kind !== 'pixel' || !redLayer || redLayer.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
    newLayer.cels.f1 = { ...redLayer.cels.f1, z: 0 }
    expect(pixelAt(await renderFrame(next, ctx, 'f1', PREVIEW_KINDS), 0, 0)).toBe('#ff0000')
  })

  it('keeps the same pixels after saving, undoing and redoing an underlay', async () => {
    const { doc, reference, asset, ctx } = await fixture()
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    await stage.createDraft(doc, 'human')
    const before = await pixels(doc, ctx)
    await stage.saveEdit({ author: 'human', baseHash: documentHash(doc), changes: addReferenceLayer(doc, reference, '새 밑바탕').changes })
    const saved = (await stage.readDraft()).document
    expect(saved.schemaVersion).toBe(PIXEL_LAYER_ORDER_SCHEMA_VERSION)
    expect(await pixels(saved, ctx)).toEqual(before)
    await stage.undo()
    expect(await pixels((await stage.readDraft()).document, ctx)).toEqual(before)
    await stage.redo()
    expect(await pixels((await stage.readDraft()).document, ctx)).toEqual(before)
  })

  it('can accept an AI rig edit after adding an underlay without changing its slot', async () => {
    const { doc, reference, asset, ctx } = await fixture()
    const blue = doc.layers[3]
    if (blue.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
    const shape = { id: 'shape', name: 'shape', partId: 'part', image: blue.cels.f1.image }
    const part = { id: 'part', name: 'part', parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }
    const placement = { partId: 'part', shapeId: 'shape', x: 0, y: 0, z: 0, swap: {} }
    const rig = { id: 'rig', name: 'rig', visible: true, kind: 'rig-part' as const, parts: [part], shapes: [shape], frames: { f1: [placement], f2: [placement] } }
    const base = parsePixelDocument({ ...doc, layers: [...doc.layers.slice(0, 3), rig] })
    const mine = apply(base, addReferenceLayer(base, reference, '새 밑바탕').changes)
    const ai = parsePixelDocument({ ...base, layers: [...base.layers.slice(0, 3), { ...rig, parts: [{ ...part, name: '바뀐 부위' }] }] })
    expect(compareRig(base, ai, mine).blocked).toBeNull()
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    await stage.createDraft(mine, 'human')
    const before = await pixels(mine, ctx)
    await takeRun({ stage, base, ai, ctx, runId: 'r1', draftHash: documentHash(mine), picks: [], reason: 'AI 부위 받기' })
    const saved = (await stage.readDraft()).document
    const savedRig = saved.layers.find((layer) => layer.id === 'rig')
    expect(savedRig?.kind === 'rig-part' && savedRig.parts[0].name).toBe('바뀐 부위')
    expect(await pixels(saved, ctx)).toEqual(before)
  })

  it('keeps the model guide picture the same when its pixel layers are filtered', async () => {
    const { doc, reference, ctx } = await fixture()
    const red = doc.layers[0]
    if (red.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
    red.cels.f1.z = 1
    const before = pixelAt(await renderPixelLayers(doc, ctx, 'f1'), 0, 0)
    const next = apply(doc, addReferenceLayer(doc, reference, '새 밑바탕').changes)
    expect(before).toBe('#ff0000')
    expect(pixelAt(await renderPixelLayers(next, ctx, 'f1'), 0, 0)).toBe(before)
  })

  it('keeps existing motion checks when only a user underlay changes', async () => {
    const { doc, reference, asset } = await fixture()
    const stage = new StageStore<PixelDocument>(asset, 'motion-test')
    const source = { assetId: asset.meta.assetId, stageId: '06-parts', version: 1, hash: 'source' }
    const issues = [{ text: '지적' }]
    await recordRigMotionChecks(stage, doc, source, issues)
    const next = apply(doc, addReferenceLayer(doc, reference, '새 밑바탕').changes)
    expect(await readRigMotionChecks(stage, next, source)).toEqual(issues)
  })
})
