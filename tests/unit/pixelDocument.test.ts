import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import { PIXEL_SCHEMA_VERSION, parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { pixelMethod } from '../../src/core/methods/pixel'
import { currentCutCleanup, cutCleanupSource, renderFrame } from '../../src/core/methods/pixel/render'
import { findRigLayer, paintShape } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { DARK, RED, tempLibrary } from './helpers'

function dot(width: number, height: number, x: number, y: number, color: string): Buffer {
  const image = blankImage(width, height)
  setPixel(image, x, y, color)
  return encodePng(image)
}

describe('pixel document', () => {
  it('saves and reads all four layer kinds', async () => {
    const lib = await tempLibrary()
    const asset = await createAsset(lib, { kind: 'character', method: 'pixel', name: '넷' })
    const body = await asset.blobs.put(dot(4, 4, 0, 0, DARK), 'png')
    const arm = await asset.blobs.put(dot(2, 2, 0, 0, RED), 'png')
    const trail = await asset.blobs.put(dot(4, 4, 3, 3, RED), 'png')
    const ref = await asset.blobs.put(dot(4, 4, 1, 1, DARK), 'png')
    const doc: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION,
      width: 4,
      height: 4,
      palette: [DARK, RED, '#f0c09a'],
      frames: [{ id: 'f1', durationMs: 120 }, { id: 'f2', durationMs: 80 }],
      tags: [{ name: '동작', from: 'f1', to: 'f2', direction: 'forward', repeat: 0 }],
      layers: [
        { id: 'ref', name: '참고', visible: true, kind: 'reference', image: ref, x: 0, y: 0 },
        { id: 'body', name: '몸', visible: true, kind: 'pixel', cels: { f1: { image: body, x: 0, y: 0, z: 0 } } },
        {
          id: 'rig',
          name: '리그',
          visible: true,
          kind: 'rig-part',
          parts: [
            { id: 'torso', name: '몸통', parent: null, anchor: { x: 1, y: 1 }, pivot: { x: 1, y: 2 } },
            { id: 'arm', name: '팔', parent: 'torso', anchor: { x: 2, y: 1 }, pivot: { x: 0, y: 0 } }
          ],
          shapes: [{ id: 'arm-a', partId: 'arm', name: '팔 기본', image: arm }],
          frames: { f1: [{ partId: 'arm', shapeId: 'arm-a', x: 2, y: 1, z: 1, swap: { [RED]: '#f0c09a' } }] }
        },
        { id: 'fx', name: 'fx.휘두르기', visible: true, kind: 'fx', cels: { f2: { image: trail, x: 0, y: 0, z: 0 } } }
      ]
    }
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    await stage.createDraft(doc, 'human')
    const raw = JSON.parse(await readFile(join(stage.dir, 'draft.json'), 'utf8')) as { schemaVersion: number; document: { layers: { kind: string }[] } }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.document.layers.map((l) => l.kind)).toEqual(['reference', 'pixel', 'rig-part', 'fx'])
    const read = await stage.readDraft()
    expect(read.document).toEqual(doc)

    // Preview leaves out the reference; the rig part is drawn with its colour swap.
    const preview = decodePng((await pixelMethod.renderPreview(read.document, { blobs: asset.blobs }))!)
    expect(pixelAt(preview, 0, 0)).toBe(DARK)
    expect(pixelAt(preview, 1, 1)).toBeNull()
    expect(pixelAt(preview, 2, 1)).toBe('#f0c09a')
  })

  it('renders cleanup only on the recorded cut and drops it when that part moves', async () => {
    const asset = await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '컷 정리' })
    const image = await asset.blobs.put(dot(1, 1, 0, 0, RED), 'png')
    const draw = { partId: 'arm', shapeId: 'arm-a', x: 1, y: 1, z: 0, swap: {} }
    const layer: Extract<PixelDocument['layers'][number], { kind: 'rig-part' }> = {
      id: 'rig', kind: 'rig-part', name: '리그', visible: true,
      parts: [{ id: 'arm', parent: null, name: '팔', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }],
      shapes: [{ id: 'arm-a', partId: 'arm', name: '팔 기본', image }],
      frames: { f1: [draw], f2: [draw] }
    }
    layer.cutCleanup = {
      f1: { source: cutCleanupSource(layer, 'f1'), cells: [{ x: 1, y: 1, before: RED, after: DARK }] }
    }
    const raw: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION, width: 4, height: 4, palette: [DARK, RED],
      frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }], tags: [], layers: [layer]
    }
    const doc = parsePixelDocument(raw)
    const render = (id: string) => renderFrame(doc, { blobs: asset.blobs }, id, ['rig-part'])
    expect(pixelAt(await render('f1'), 1, 1)).toBe(DARK)
    expect(pixelAt(await render('f2'), 1, 1)).toBe(RED)
    expect(pixelAt(decodePng(await asset.blobs.get(image)), 0, 0)).toBe(RED)
    const stored = doc.layers[0]
    if (stored.kind !== 'rig-part') throw new Error('리그가 없습니다')
    stored.frames.f1[0].x = 2
    expect(pixelAt(await render('f1'), 1, 1)).toBeNull()
    expect(pixelAt(await render('f1'), 2, 1)).toBe(RED)
  })

  it('keeps cleanup on every cut that shares a painted shape and gives visible strokes priority', async () => {
    const asset = await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '컷 손질' })
    const ctx = { blobs: asset.blobs }
    const tile = blankImage(2, 1)
    setPixel(tile, 0, 0, RED)
    setPixel(tile, 1, 0, RED)
    const body = await ctx.blobs.put(encodePng(tile), 'png')
    const cover = await ctx.blobs.put(dot(1, 1, 0, 0, RED), 'png')
    const shape = { id: 'torso.base', partId: 'torso', name: '몸통', image: body }
    const draw = { partId: shape.partId, shapeId: shape.id, x: 1, y: 1, z: 0, swap: {} }
    const part = { id: 'torso', parent: null, name: '몸통', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }
    const layer: NonNullable<ReturnType<typeof findRigLayer>> = {
      id: 'rig', kind: 'rig-part', name: '리그', visible: true,
      parts: [part, { ...part, id: 'arm', name: '팔', parent: 'torso' }],
      shapes: [shape, { ...shape, id: 'arm.base', partId: 'arm', image: cover }],
      frames: {
        f1: [draw],
        f2: [{ ...draw, x: 2, y: 2 }, { ...draw, x: 2, y: 2, partId: 'arm', shapeId: 'arm.base' }]
      }
    }
    const patch = (x: number, y: number) => ({ x, y, before: RED, after: DARK })
    layer.cutCleanup = {
      f1: { source: cutCleanupSource(layer, 'f1'), cells: [patch(1, 1), patch(2, 1)] },
      f2: { source: cutCleanupSource(layer, 'f2'), cells: [patch(2, 2), patch(3, 2)] }
    }
    const paintColor = '#f0c09a'
    const doc = parsePixelDocument({
      schemaVersion: PIXEL_SCHEMA_VERSION, width: 4, height: 4, palette: [DARK, RED, paintColor],
      frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }], tags: [], layers: [layer]
    })
    const [stroke] = await paintShape(doc, ctx, layer.id, shape.id, [{ x: 0, y: 0, before: RED, after: paintColor }], { mode: 'motion' })
    if (!stroke || !isValueChange(stroke)) throw new Error('모양 변경 기록이 없습니다')
    const painted = applyValueChange(doc, stroke, 'forward')
    const paintedLayer = findRigLayer(painted)!
    expect(currentCutCleanup(paintedLayer, 'f1')?.cells).toEqual([patch(2, 1)])
    expect(currentCutCleanup(paintedLayer, 'f2')?.cells).toEqual([patch(2, 2), patch(3, 2)])
    expect(paintedLayer.needsRebuild).toBeUndefined()
    const f1 = await renderFrame(painted, ctx, 'f1', ['rig-part'])
    const f2 = await renderFrame(painted, ctx, 'f2', ['rig-part'])
    expect([pixelAt(f1, 1, 1), pixelAt(f1, 2, 1)]).toEqual([paintColor, DARK])
    expect([pixelAt(f2, 2, 2), pixelAt(f2, 3, 2)]).toEqual([DARK, DARK])
    expect(applyValueChange(painted, stroke, 'backward')).toEqual(doc)

    const [erase] = await paintShape(painted, ctx, layer.id, shape.id, [{ x: 1, y: 0, before: RED, after: null }], { mode: 'motion' })
    if (!erase || !isValueChange(erase)) throw new Error('모양 변경 기록이 없습니다')
    const erased = applyValueChange(painted, erase, 'forward')
    expect(currentCutCleanup(findRigLayer(erased)!, 'f1')?.cells).toEqual([])
    expect(currentCutCleanup(findRigLayer(erased)!, 'f2')?.cells).toEqual([patch(2, 2)])
    expect(pixelAt(await renderFrame(erased, ctx, 'f2', ['rig-part']), 3, 2)).toBeNull()
  })

  it('refuses unknown layer kinds, fx names without fx., and parts with missing parents', () => {
    const base = { schemaVersion: 1, width: 2, height: 2, palette: [], frames: [{ id: 'f1', durationMs: 100 }] }
    expect(() => parsePixelDocument({ ...base, layers: [{ id: 'a', name: 'a', visible: true, kind: 'paint' }] })).toThrow('모르는 레이어 종류')
    expect(() => parsePixelDocument({ ...base, layers: [{ id: 'a', name: '궤적', visible: true, kind: 'fx', cels: {} }] })).toThrow('fx.<이름>')
    expect(() =>
      parsePixelDocument({
        ...base,
        layers: [{ id: 'r', name: 'r', visible: true, kind: 'rig-part', parts: [{ id: 'arm', name: '팔', parent: 'torso', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }], shapes: [], frames: {} }]
      })
    ).toThrow('부모 torso')
  })

  it('places check marks on the canvas at the view scale', () => {
    const doc = parsePixelDocument({ schemaVersion: 1, width: 2, height: 2, palette: [], frames: [{ id: 'f1', durationMs: 100 }], layers: [] })
    expect(pixelMethod.placeMarks(doc, [{ x: 3, y: 1, width: 1, height: 2, label: '외톨이 점' }], { scale: 8 })).toEqual([
      { left: 24, top: 8, width: 8, height: 16, label: '외톨이 점' }
    ])
  })
})
