import { describe, expect, it } from 'vitest'
import { exists } from '../../src/core/fsx'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openStage, undoFinish } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { applyLayerPaint, openLayerPaint } from '../../src/core/stages/layerPaint'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EditorSession } from '../../src/main/editorService'
import type { KindSettings } from '../../src/shared/kinds'
import { drawLayerLocal } from '../../src/shared/layered/sample'
import type { StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempLibrary } from './helpers'

const settings: KindSettings = {
  kind: 'prop',
  prop: { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, shadow: false, view: 'side', light: null, exitFrame: false }
}

/** A waterfall prop whose 04 손질 is confirmed (32×32, bottom row dark), with 레이어 편집 opened. */
async function opened() {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '폭포', request: '폭포', gameId: null, settings, layered: { template: 'waterfall' } })
  const image = blankImage(32, 32)
  for (let x = 0; x < 32; x++) setPixel(image, x, 31, DARK)
  const blob = await asset.blobs.put(encodePng(image), 'png')
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  if (await touch.hasDraft()) {
    const draft = await touch.readDraft()
    await touch.replaceDraft(pixelDocument(32, 32, [DARK, RED], blob), 'human', draft.origin!, draft)
  } else await touch.createDraft(pixelDocument(32, 32, [DARK, RED], blob), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const stage = await openStage(target('04-layers'))
  return { lib, asset, target, stage }
}

describe('M37f 레이어 그림 직접 그리기', () => {
  it('빈 프레임 레이어를 편집기에서 칠해 넣으면 레이어 컷이 되고, 레이어 편집의 되돌리기로 돌아옵니다', async () => {
    const { lib, asset, target, stage } = await opened()
    const spray = stage.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'spray')!
    if (spray.body.kind !== 'frames') throw new Error('물보라는 프레임 레이어여야 합니다')
    expect(spray.body.cuts).toEqual([])

    const stageId = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'cuts')
    expect(stageId).toBe('layerpaint-cuts-spray')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    const view = await session.view()
    expect([view.width, view.height]).toEqual([spray.body.width, spray.body.height])
    expect(view.timeline).toBe(true)
    expect(view.layers.map(({ id }) => id)).toEqual(['base', 'paint'])
    // 팔레트 밖 색은 지금처럼 막힘.
    await expect(session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 1, y: 1, before: null, after: '#123456' }] })).rejects.toThrow()
    await session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 1, y: 1, before: null, after: RED }] })
    await session.act({ type: 'setDuration', frameId: 'cut-1', ms: 140 })
    session.close()

    const { stage: put, message } = await applyLayerPaint(target(stageId))
    expect(message).toContain('물보라')
    const filled = put.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'spray')!
    if (filled.body.kind !== 'frames') throw new Error('frames')
    expect(filled.body.cuts.map(({ durationMs }) => durationMs)).toEqual([140])
    const cut = decodePng(await asset.blobs.get(filled.body.cuts[0].image))
    expect(pixelAt(cut, 1, 1)?.slice(0, 7)).toBe(RED)
    expect(put.kindPanel!.layered!.images[filled.body.cuts[0].image.hash]).toMatch(/^data:image\/png;base64,/)
    expect(put.kindPanel!.lastFinishEdit).toBe('물보라 그림 직접 그리기')
    expect(await exists(new StageStore(asset, stageId).dir)).toBe(false)

    const undone = await undoFinish(target('04-layers'), put.draft!.documentHash)
    const back = undone.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'spray')!
    expect(back.body.kind === 'frames' && back.body.cuts).toEqual([])
  })

  it('흐르는 그림의 모양은 흰색과 검은색으로만 칠하고, 칠한 대로 보이는 곳이 바뀝니다', async () => {
    const { lib, asset, target, stage } = await opened()
    const stream = stage.kindPanel!.layered!.doc.layers.find(({ body }) => body.kind === 'scroll')!
    if (stream.body.kind !== 'scroll') throw new Error('scroll')
    expect(stream.body.mask).toBeNull()

    const stageId = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, stream.id, 'mask')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    const view = await session.view()
    expect(view.palette).toEqual(['#ffffff', '#000000'])
    // 모양이 없으면 상자 전체가 보임 = 전부 흰색으로 시작.
    expect(view.layers.find(({ id }) => id === 'paint')!.cells.every((cell) => cell === '#ffffff')).toBe(true)
    await expect(session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 0, y: 0, before: '#ffffff', after: RED }] })).rejects.toThrow()
    await session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 0, y: 0, before: '#ffffff', after: '#000000' }] })
    session.close()

    const { stage: put } = await applyLayerPaint(target(stageId))
    const masked = put.kindPanel!.layered!.doc.layers.find(({ id }) => id === stream.id)!
    if (masked.body.kind !== 'scroll' || !masked.body.mask) throw new Error('모양이 들어가야 합니다')
    const mask = decodePng(await asset.blobs.get(masked.body.mask))
    expect([mask.width, mask.height]).toEqual([stream.body.width, stream.body.height])
    expect(mask.data[3]).toBe(0)
    expect(mask.data[7]).toBe(255)
    expect(put.kindPanel!.lastFinishEdit).toBe(`${stream.name} 모양 직접 그리기`)

    // 무늬도 직접 그려(전부 빨강) 흐르는 그림이 보이게 하면, 검게 칠한 (0, 0)만 빠집니다.
    const patternStage = await openLayerPaint(target('04-layers'), put.draft!.documentHash, stream.id, 'pattern')
    const tile = await EditorSession.open(lib.root, asset.meta.assetId, patternStage)
    const { width, height } = await tile.view()
    const cells = Array.from({ length: width * height }, (_, i) => ({ x: i % width, y: Math.floor(i / width), before: null, after: RED }))
    await tile.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells })
    tile.close()
    const { stage: both } = await applyLayerPaint(target(patternStage))
    const flowing = both.kindPanel!.layered!.doc.layers.find(({ id }) => id === stream.id)!
    const pictures = new Map<string, Awaited<ReturnType<typeof decodePng>>>()
    for (const blob of [flowing.body.kind === 'scroll' ? flowing.body.pattern : null, flowing.body.kind === 'scroll' ? flowing.body.mask : null]) {
      if (blob) pictures.set(blob.hash, decodePng(await asset.blobs.get(blob)))
    }
    const drawn = drawLayerLocal(flowing, 0, {
      base: null,
      picture: (blob) => {
        const found = pictures.get(blob.hash)
        return found ? { width: found.width, height: found.height, data: new Uint8ClampedArray(found.data) } : null
      }
    })!
    expect(drawn.image.data[3]).toBe(0)
    expect(drawn.image.data[7]).toBe(255)
  })

  it('작업본이 바뀐 뒤 연 화면이나 값 레이어는 그리지 않습니다', async () => {
    const { target, stage } = await opened()
    await expect(openLayerPaint(target('04-layers'), 'stale', 'spray', 'cuts')).rejects.toThrow('작업본이 바뀌었습니다')
    const values = stage.kindPanel!.layered!.doc.layers.find(({ body }) => body.kind === 'values')!
    await expect(openLayerPaint(target('04-layers'), stage.draft!.documentHash, values.id, 'cuts')).rejects.toThrow()
    await expect(openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'mask')).rejects.toThrow()
  })
})
