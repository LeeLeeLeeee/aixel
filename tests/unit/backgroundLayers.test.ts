import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BlobStore } from '../../src/core/blobs'
import { backgroundInput, readBackgroundLayers } from '../../src/core/methods/paint/backgroundLayers'
import { applyPaintChange } from '../../src/core/methods/paint/changes'
import { dotBackground, replaceDepth } from '../../src/core/methods/paint/depthRun'
import { seamProblem } from '../../src/core/methods/paint/pixelBackground'
import { paintDocumentFromImage, paintTilesFromImage } from '../../src/core/methods/paint/tiles'
import { checkDepth } from '../../src/core/methods/paint/checks'
import { compositePaint } from '../../src/core/methods/paint/composite'
import { parsePaintDocument } from '../../src/core/methods/paint/document'
import { blankImage, encodePng } from '../../src/core/png'
import { reviewsDraft } from '../../src/renderer/stage/stageModel'
import { exportPaintFiles } from '../../src/core/methods/paint/export'
import { createKindAsset } from '../../src/core/stages/kinds'
import { BACKGROUND_PAINT_STAGE, standingRow } from '../../src/shared/paint'
import { tempDir, tempLibrary } from './helpers'

it('reviews a layer result even on the candidate screen', () => {
  expect(reviewsDraft(true, { kind: 'method', payload: { kind: 'paint-depth', action: 'draw' } })).toBe(true)
  expect(reviewsDraft(true, { kind: 'method', payload: { kind: 'paint-design' } })).toBe(false)
})

it('keeps the visible dot pixels and blocks a hole beneath the ridge', async () => {
  const dir = await tempDir()
  const blobs = new BlobStore(join(dir, 'blobs'))
  const image = blankImage(16, 9)
  image.data.fill(255)
  const marks = blankImage(16, 9)
  for (let i = 0; i < 144; i++) {
    marks.data[i * 4 + 3] = 255
    if (i >= 64) marks.data[i * 4] = 1
    image.data[i * 4] = i % 5
  }
  const input = backgroundInput(image, true)
  expect(input.canvas.width).toBe(32)
  const sky = blankImage(32, 9)
  sky.data.fill(255)
  const hill = blankImage(32, 9)
  hill.data[32 * 4 + 3] = 255
  await writeFile(join(dir, 'layers.json'), JSON.stringify([
    { id: 'sky', name: '하늘', distance: '아주 멂', repeat: true },
    { id: 'hill', name: '언덕', distance: '멂', repeat: true }
  ]))
  for (const [name, bitmap] of Object.entries({ sky, hill, marks })) await writeFile(join(dir, name + '.png'), encodePng(bitmap))
  const doc = await readBackgroundLayers(dir, input, true, blobs)
  const result = await compositePaint(doc, blobs)
  for (let y = 0; y < 9; y++) {
    const start = (y * 32 + 8) * 4
    expect(result.data.slice(start, start + 64)).toEqual(image.data.slice(y * 64, y * 64 + 64))
  }
  expect(await checkDepth(doc, blobs)).toContainEqual(expect.objectContaining({ id: 'holes-hill', level: 'block' }))
  expect(() => parsePaintDocument({ ...doc, schemaVersion: 1 })).toThrow()
})

it('fills a translucent gap and the uncovered inside of a single building, preserving its exterior', async () => {
  const blobs = new BlobStore(await tempDir())
  const sky = blankImage(8, 4)
  sky.data.fill(255)
  sky.data[3] = 128
  const house = blankImage(8, 4)
  const front = blankImage(8, 4)
  for (let y = 0; y < 4; y++) house.data.fill(255, y * 32 + 8, y * 32 + 24)
  house.data[11 * 4 + 3] = 0
  front.data.fill(255, 8 * 4, 13 * 4)
  const base = await paintDocumentFromImage(sky, blobs, '하늘')
  const layers = await Promise.all([sky, house, front].map(async (img, i) => ({
    ...base.layers[0], id: ['sky', 'house', 'front'][i], depth: { repeat: !i, speed: i / 2, front: i === 2 },
    tiles: await paintTilesFromImage(img, blobs)
  })))
  const doc = parsePaintDocument({ ...base, schemaVersion: 2, layers })
  const redraw = parsePaintDocument(await replaceDepth(doc, 'front', blankImage(8, 4), false, blobs))
  const issues = await checkDepth(redraw, blobs)
  expect(issues.find(c => c.id === 'holes-house')?.marks).toEqual([{ x: 3, y: 1, width: 1, height: 1 }])
  expect(issues.some(c => c.id === 'holes-sky')).toBe(true)
  const fill = () => {
    const img = blankImage(8, 4)
    for (let k = 3; k < img.data.length; k += 4) img.data[k] = 255
    return img
  }
  const repaired = await replaceDepth(await replaceDepth(redraw, 'house', fill(), true, blobs), 'sky', fill(), true, blobs)
  expect((await checkDepth(repaired, blobs)).filter(c => c.id.startsWith('holes-'))).toEqual([])
  const result = await compositePaint({ ...repaired, layers: [repaired.layers[1]] }, blobs)
  expect([result.data[3], result.data[8], result.data[47]]).toEqual([0, 255, 255])
})

it('takes and undoes pixel mode with the drawing', async () => {
  const blobs = new BlobStore(await tempDir())
  const image = blankImage(8, 4)
  image.data.fill(255)
  const before = await paintDocumentFromImage(image, blobs, '사진')
  const change = { type: 'paint-background', before, after: await dotBackground(image, blobs) }
  const { doc } = await applyPaintChange(before, change, blobs, 'forward')
  expect(backgroundInput(image, !!doc.pixel).precise).toBe(true)
  expect((await applyPaintChange(doc, change, blobs, 'backward')).doc).toEqual(before)
})

it('detects a broken seam on a thin strip and in a continuous gradient', () => {
  const strip = blankImage(64, 20)
  strip.data.fill(255, 0, 64 * 4)
  strip.data[0] = 0
  expect(seamProblem(strip)).toHaveLength(1)
  const photo = blankImage(64, 16)
  photo.data.fill(255)
  for (let i = 0; i < 64 * 16; i++) photo.data[i * 4] = (i % 64) * 4
  expect(seamProblem(photo, false)).toHaveLength(1)
})

it('keeps the standing line on its own back layer and undoes it with the speed without touching the PNGs', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '모래', request: '', gameId: null, method: 'paint',
    settings: { kind: 'background', background: { size: { width: 640, height: 360 }, pixel: true } } })
  const image = blankImage(1280, 360)
  image.data.fill(255)
  const base = await paintDocumentFromImage(image, asset.blobs, '하늘')
  image.data.fill(0, 0, image.width * 310 * 4)
  const sky = { ...base.layers[0], id: 'sky', depth: { front: false, speed: 0, repeat: true } }
  const path = { ...sky, id: 'path', name: '모래', depth: { ...sky.depth, speed: 0.8 }, tiles: await paintTilesFromImage(image, asset.blobs) }
  const doc = parsePaintDocument({ ...base, schemaVersion: 2, layers: [sky, path] })
  const before = doc.layers.map(({ tiles: _, ...settings }) => settings)
  const after = [before[0], { ...before[1], standingY: 310, depth: { ...path.depth, speed: 1 } }]
  const change = { type: 'paint-layers', before, after }
  const edited = await applyPaintChange(doc, change, asset.blobs, 'forward')
  expect((await applyPaintChange(edited.doc, edited.recorded, asset.blobs, 'backward')).doc).toEqual(doc)
  const ctx = { blobs: asset.blobs, stage: { asset, id: BACKGROUND_PAINT_STAGE } }
  const original = await exportPaintFiles(doc, ctx)
  const bundle = await exportPaintFiles(parsePaintDocument(edited.doc), ctx)
  expect(JSON.stringify(original.assetJson)).not.toContain('standingY')
  expect(bundle.assetJson.layers).toMatchObject([{ id: 'sky', speed: 0 }, { id: 'path', speed: 1, standingY: 310 }])
  expect(bundle.files).toEqual(original.files)
  for (const standingY of [-1, 1.5, 360]) {
    const invalid = { ...change, after: [before[0], { ...after[1], standingY }] }
    await expect(applyPaintChange(doc, invalid, asset.blobs, 'forward')).rejects.toThrow('서는 선')
  }
  expect(() => parsePaintDocument({ ...doc, layers: [sky, { ...path, standingY: 0, depth: { ...path.depth, front: true, speed: 1 } }] })).toThrow('서는 선')
})

it('stores a line in a format older apps refuse, and goes back to the old one without it', async () => {
  const blobs = new BlobStore(await tempDir())
  const image = blankImage(16, 9)
  image.data.fill(255)
  const base = await paintDocumentFromImage(image, blobs, '하늘')
  const sky = { ...base.layers[0], id: 'sky', depth: { front: false, speed: 0.1, repeat: true } }
  const doc = parsePaintDocument({ ...base, schemaVersion: 2, layers: [sky, { ...sky, id: 'land', depth: { ...sky.depth, speed: 0.8 } }] })
  expect(doc.schemaVersion).toBe(2)
  const before = doc.layers.map(({ tiles: _, ...settings }) => settings)
  const lined = { ...before[1], standingY: 3, speedBeforeLine: 0.8, depth: { ...before[1].depth!, speed: 1 } }
  const add = { type: 'paint-layers', before, after: [before[0], lined] }
  const added = (await applyPaintChange(doc, add, blobs, 'forward')).doc
  expect(added.schemaVersion).toBe(3)
  expect(parsePaintDocument(added)).toEqual(added)
  expect((await applyPaintChange(added, { ...add, before: add.after, after: before }, blobs, 'forward')).doc).toEqual(doc)

  const lower = blankImage(16, 9)
  lower.data.fill(255, 6 * 64)
  const redrawn = await replaceDepth(added, 'land', lower, false, blobs)
  expect(redrawn.layers[1]).toMatchObject({ standingY: 6, speedBeforeLine: 0.8 })
  expect((await replaceDepth(added, 'sky', lower, false, blobs)).layers[1].standingY).toBe(3)
  expect((await replaceDepth(added, 'land', lower, true, blobs)).layers[1].standingY).toBe(3)
  const taken = { type: 'paint-background', before: added, after: redrawn }
  expect((await applyPaintChange(redrawn, taken, blobs, 'backward')).doc).toEqual(added)
})

it('finds the same row as Paint', () => {
  const image = blankImage(100, 20)
  const row = (y: number, count: number, alpha: number) => { for (let x = 0; x < count; x++) image.data[(y * 100 + x) * 4 + 3] = alpha }
  row(4, 84, 255)
  row(6, 100, 180)
  expect(standingRow(image)).toBeUndefined()
  row(9, 85, 181)
  expect(standingRow(image)).toBe(9)
})
