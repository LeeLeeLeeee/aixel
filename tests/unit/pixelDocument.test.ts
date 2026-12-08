import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { PIXEL_SCHEMA_VERSION, parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { pixelMethod } from '../../src/core/methods/pixel'
import { cutCleanupSource, renderFrame } from '../../src/core/methods/pixel/render'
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
