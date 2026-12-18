import { readdir, rm } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { paintMethod } from '../../src/core/methods/paint'
import { checkPaintDocument } from '../../src/core/methods/paint/checks'
import { compositePaint } from '../../src/core/methods/paint/composite'
import { paintDocumentFromPng, putPaintTiles, storePaintTile } from '../../src/core/methods/paint/tiles'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { confirmStage, listStages, openStage } from '../../src/core/stages/state'
import type { PictureSet } from '../../src/shared/assetInputs'
import type { PaintAssetRequest, PaintChange, PaintDocument } from '../../src/shared/paint'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const item = { kind: 'item', item: { size: 16, held: false, madeFor: null } } as const

async function setup() {
  const lib = await tempLibrary()
  const input: PaintAssetRequest = {
    root: lib.root, name: '물약', request: '반투명 병', gameId: null, method: 'paint', settings: item
  }
  const { asset } = await createKindAsset(input)
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '02-refine' as const }
  return { lib, input, asset, target, stage: new StageStore<PaintDocument>(asset, target.stageId) }
}

function rgba(red: number, green: number, blue: number, alpha: number) {
  return { width: 1, height: 1, data: Uint8Array.of(red, green, blue, alpha) }
}

describe('2D 그림 코어', () => {
  it('round-trips translucent pixels across edge tiles and deduplicates normalized uploads', async () => {
    const { asset, target, stage } = await setup()
    const image = blankImage(257, 257)
    image.data.set([153, 67, 49, 89])
    image.data.set([33, 170, 200, 0], 4)
    image.data.set([61, 103, 233, 192], image.data.length - 4)
    const doc = await paintDocumentFromPng(encodePng(image), asset.blobs)
    const [first, edge] = doc.layers[0].tiles
    expect(doc.layers[0].tiles.map(({ x, y }) => [x, y])).toEqual([[0, 0], [1, 1]])
    expect(decodePng(await asset.blobs.get(edge.png))).toMatchObject({ width: 1, height: 1 })
    const draft = await stage.createDraft(doc, 'human')
    const baseHash = documentHash(doc)
    const tile = new PNG({ width: 256, height: 256 })
    tile.data.set(image.data.subarray(0, 8))
    const empty = encodePng(blankImage(1, 256))
    expect(await putPaintTiles({ target, baseHash, tiles: [
      { x: 1, y: 0, png: empty }, { x: 0, y: 0, png: PNG.sync.write(tile, { filterType: 0 }) }
    ] })).toEqual({ tiles: [first, { x: 1, y: 0, png: null }] })

    const blobs = await readdir(asset.blobs.dir)
    tile.data[1] = 55
    await expect(putPaintTiles({ target, baseHash, tiles: [
      { x: 0, y: 0, png: PNG.sync.write(tile) }, { x: 1, y: 0, png: encodePng(blankImage(1, 1)) }
    ] })).rejects.toThrow('1×256px')
    expect(await readdir(asset.blobs.dir)).toEqual(blobs)
    expect(await stage.readDraft()).toEqual(draft)
    image.data.fill(0, 4, 8)
    const roundTrip = decodePng((await paintMethod.renderPreview(doc, { blobs: asset.blobs }))!)
    expect(Buffer.from(roundTrip.data).equals(Buffer.from(image.data))).toBe(true)
  })

  it('rejects the stale window and leaves the draft intact when any tile precondition fails', async () => {
    const { asset, target, stage } = await setup()
    const secondWindow = new StageStore<PaintDocument>(await openAsset(asset.lib, asset.meta.assetId), target.stageId)
    const doc = await paintDocumentFromPng(encodePng(rgba(255, 0, 0, 128)), asset.blobs)
    await stage.createDraft(doc, 'human')
    const baseHash = documentHash(doc)
    const layer = doc.layers[0]
    const before = layer.tiles[0].png
    const blue = await storePaintTile(asset.blobs, doc.canvas, { x: 0, y: 0 }, rgba(0, 0, 255, 128))
    const change = (from: typeof blue, after: typeof blue): PaintChange => ({
      type: 'paint-tiles', layerId: layer.id, operation: 'brush', tiles: [{ x: 0, y: 0, before: from, after }]
    })
    const results = await Promise.allSettled([
      stage.applyEdit({ author: 'human', baseHash, changes: [change(before, blue)] }),
      secondWindow.applyEdit({ author: 'human', baseHash, changes: [change(before, null)] })
    ])
    const saved = await stage.readDraft()
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining('그사이 작업본이 바뀌었습니다') }) })
    expect(saved.history.done).toHaveLength(1)
    await expect(putPaintTiles({ target, baseHash, tiles: [] })).rejects.toThrow('그사이 작업본이 바뀌었습니다')

    const now = saved.document.layers[0].tiles[0]?.png ?? null
    const other = now ? null : blue
    const hash = documentHash(saved.document)
    await expect(stage.applyEdit({ author: 'human', baseHash: hash, changes: [change(now, other), change(now, before)] })).rejects.toThrow('시작 값')
    const selection: PaintChange = { type: 'paint-selection', before: null, after: [{ x: 0, y: 0, png: before }] }
    await expect(stage.applyEdit({ author: 'human', baseHash: hash, changes: [selection] })).rejects.toThrow('마스크의 알파')
    expect(await stage.readDraft()).toEqual(saved)
  })

  it('undoes and redoes a layer deletion with its mask, and confirms only the picture', async () => {
    const { asset, target, stage } = await setup()
    const doc = await paintDocumentFromPng(encodePng(rgba(255, 0, 0, 128)), asset.blobs)
    const top = (await paintDocumentFromPng(encodePng(rgba(0, 0, 255, 128)), asset.blobs, '윗그림')).layers[0]
    doc.layers.push(top)
    const mask = await storePaintTile(asset.blobs, doc.canvas, { x: 0, y: 0 }, rgba(0, 0, 0, 255))
    if (!mask) throw new Error('missing mask')
    doc.redrawMask = { layerId: top.id, tiles: [{ x: 0, y: 0, png: mask }] }
    const initialHash = documentHash(doc)
    await stage.createDraft(doc, 'human')
    expect([...(await compositePaint(doc, asset.blobs)).data]).toEqual([85, 0, 170, 192])
    await confirmStage(target, initialHash)
    expect((await stage.readVersion(1)).document).toEqual({ ...doc, selection: null, redrawMask: null })
    expect((await stage.readDraft()).document).toEqual(doc)
    const removeLayer: PaintChange = { type: 'paint-layer-presence', index: 1, before: top, after: null }
    const deletion = await stage.applyEdit({ author: 'human', baseHash: initialHash, changes: [removeLayer] })
    const removed = await stage.readDraft()
    expect(removed.document.redrawMask).toBeNull()
    expect(deletion?.changes.map(({ type }) => type)).toEqual(['paint-redraw-mask', 'paint-layer-presence'])
    await stage.undo()
    expect(documentHash((await stage.readDraft()).document)).toBe(initialHash)
    await stage.redo()
    expect(await stage.readDraft()).toEqual({
      ...removed,
      history: {
        ...removed.history,
        trace: [
          { id: deletion?.id, direction: 'forward' },
          { id: deletion?.id, direction: 'backward' },
          { id: deletion?.id, direction: 'forward' }
        ]
      }
    })

    await stage.undo()
    const emptySelection: PaintChange = { type: 'paint-selection', before: null, after: [] }
    await stage.applyEdit({ author: 'human', baseHash: initialHash, changes: [emptySelection] })
    const selected = await openStage(target)
    expect(selected).toMatchObject({ state: 'confirmed', confirmWhy: '이미 확정한 판입니다.' })
    await expect(confirmStage(target, selected.draft!.documentHash)).rejects.toThrow('이미 확정한 판')
    expect(await stage.listVersions()).toEqual([1])
  })

  it('reopens pixel and picture-set documents through their original methods', async () => {
    const { lib, asset } = await setup()
    const file = await writeSamplePng(await tempDir())
    const { assetId } = await importPicture(lib, file, { name: '픽셀', palette: [DARK, RED] })
    const pixel = await openAsset(lib, assetId)
    expect(pixel.meta.method).toBe('pixel')
    const pixelStage = new StageStore<PixelDocument>(pixel, '04-touch')
    const before = (await pixelStage.readDraft()).document
    expect(before.palette).toEqual([DARK, RED])
    expect((await openStage({ root: lib.root, assetId, stageId: '04-touch' })).draft?.documentHash).toBe(documentHash(before))

    const imported = await importPictureSet(lib, file, { kind: 'character' })
    const set = await openAsset(lib, imported.meta.assetId)
    const store = new StageStore<PictureSet>(set, '01-import')
    const draft = await store.readDraft()
    const target = { root: lib.root, assetId: set.meta.assetId, stageId: '01-import' }
    expect(set.meta.method).toBe('picture-set')
    await confirmStage(target, documentHash(draft.document))
    expect((await store.readVersion(1)).document).toEqual(draft.document)
    const cut = draft.document.directions[0].frames[0]
    const bytes = await set.blobs.get(cut.blob)
    const copied = await paintDocumentFromPng(bytes, asset.blobs)
    expect(copied.layers).toHaveLength(1)
    expect(await compositePaint(copied, asset.blobs)).toEqual(decodePng(bytes))
  })

  it('위에서 본 그림판 문틀의 아래 가운데 기준점만 확정합니다', async () => {
    const { root } = await tempLibrary()
    const settings = { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 33, heightAllowance: 1, view: 'top-down', shadow: false, light: null, exitFrame: true
    } } as const
    const { asset } = await createKindAsset({ root, name: '문틀', request: '돌 문틀', gameId: null, method: 'paint', settings })
    const stageId = '04-fit'
    const target = { root, assetId: asset.meta.assetId, stageId }
    const stage = new StageStore<PaintDocument>(asset, stageId)
    const image = blankImage(33, 66)
    setPixel(image, 16, 64, DARK)
    const doc = await paintDocumentFromPng(encodePng(image), asset.blobs)
    doc.layout = { kind: 'prop', anchor: [0, 0], collision: { x: 0, y: 33, width: 33, height: 33 }, lightAt: null }
    await stage.createDraft(doc, 'human')
    await expect(confirmStage(target, documentHash(doc))).rejects.toThrow('[16, 66]')
    doc.layout.anchor = [16, 66]
    expect(await checkPaintDocument(doc, asset.blobs, { stageId, settings })).toEqual([])
    await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
    expect((await confirmStage(target, documentHash(doc))).state).toBe('confirmed')
  })

  it('validates kind and fit and shows a missing tile as a confirmation blocker', async () => {
    const { input, asset, target, stage } = await setup()
    expect((await listStages(target)).graph).toMatchObject({
      kind: 'item', method: 'paint', exportStage: '04-fit',
      stages: [{ id: '01-design' }, { id: '02-refine' }, { id: '03-remove-background' }, { id: '04-fit' }]
    })
    await expect(createKindAsset({ ...input, settings: { kind: 'item', item: { ...item.item, held: true } } })).rejects.toThrow('잡는 점과 자세')
    expect((await createKindAsset({ ...input, method: undefined })).asset.meta.method).toBe('pixel')
    const doc = await paintDocumentFromPng(encodePng(rgba(0, 0, 255, 128)), asset.blobs)
    const clipped = [{ x: 1, y: 0, width: 1, height: 1 }]
    expect(await checkPaintDocument(doc, asset.blobs, { stageId: '04-fit', settings: item, clipped })).toMatchObject([
      { id: 'paint-edge', level: 'warn', marks: [{ x: 0, y: 0, width: 1, height: 1 }] },
      { id: 'paint-clipped', level: 'block', marks: clipped },
      { id: 'paint-size', level: 'block' }
    ])
    const prop = { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', shadow: false, light: null, exitFrame: false
    } } as const
    const tall = await paintDocumentFromPng(encodePng({ width: 16, height: 32, data: new Uint8Array(16 * 32 * 4).fill(200) }), asset.blobs)
    tall.layout = { kind: 'prop', anchor: [8, 32], collision: { x: 0, y: 8, width: 16, height: 8 }, lightAt: null }
    expect(await checkPaintDocument(tall, asset.blobs, { stageId: '04-fit', settings: prop })).toContainEqual(expect.objectContaining({
      id: 'paint-collision', text: '소품 충돌 영역은 위쪽 여유 1칸(16px) 아래에 놓아 주세요.'
    }))
    await stage.createDraft(doc, 'human')
    await rm(asset.blobs.path(doc.layers[0].tiles[0].png))
    expect(await openStage(target)).toMatchObject({
      blocked: 1, draft: { preview: null }, confirmWhy: expect.stringContaining('레이어')
    })
  })
})
