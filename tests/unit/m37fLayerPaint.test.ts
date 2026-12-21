import * as state from '../../src/core/stages/state'
import { describe, expect, it, vi } from 'vitest'
import { rm } from 'node:fs/promises'
import { exists } from '../../src/core/fsx'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openStage, setLayered, undoFinish } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { applyLayerPaint, openLayerPaint } from '../../src/core/stages/layerPaint'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EditorSession } from '../../src/main/editorService'
import type { KindSettings } from '../../src/shared/kinds'
import { parseLayerPaintStage } from '../../src/shared/layered/paint'
import { drawLayerLocal } from '../../src/shared/layered/sample'
import type { StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempLibrary } from './helpers'

const settings: KindSettings = {
  kind: 'prop',
  prop: { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: false }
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

    const { stageId } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'cuts')
    expect(parseLayerPaintStage(stageId)).toEqual({ layerId: 'spray', part: 'cuts' })
    expect(parseLayerPaintStage('layerpaint-cuts-spray')).toEqual(parseLayerPaintStage(stageId))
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

    const { stageId } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, stream.id, 'mask')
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
    const { stageId: patternStage } = await openLayerPaint(target('04-layers'), put.draft!.documentHash, stream.id, 'pattern')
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

describe('M37f 리뷰 고침', () => {
  it('① [새 레이어]에 칠한 칸도 레이어에 들어갑니다 (밑바탕은 빼고 보이는 그림 레이어를 합침)', async () => {
    const { lib, asset, target, stage } = await opened()
    const { stageId } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'cuts')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    await session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 1, y: 1, before: null, after: RED }] })
    await session.act({ type: 'addLayer', kind: 'pixel', name: '덧칠' })
    const added = (await session.view()).layers.find(({ name }) => name === '덧칠')!
    await session.act({ type: 'cells', layerId: added.id, frameId: 'cut-1', cells: [{ x: 4, y: 2, before: null, after: DARK }] })
    session.close()
    const { stage: put } = await applyLayerPaint(target(stageId))
    const spray = put.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'spray')!
    if (spray.body.kind !== 'frames') throw new Error('frames')
    const cut = decodePng(await asset.blobs.get(spray.body.cuts[0].image))
    expect(pixelAt(cut, 1, 1)?.slice(0, 7)).toBe(RED)
    expect(pixelAt(cut, 4, 2)?.slice(0, 7)).toBe(DARK)
    // 밑바탕(바위 바닥줄)은 들어가지 않음.
    expect([...cut.data].filter((_, i) => i % 4 === 3 && cut.data[i] !== 0)).toHaveLength(2)
  })

  it('② 모양에서는 색 추가·색 고치기를 막고, 흑백 밖 칸이 있으면 넣지 않고 그 칸을 알립니다', async () => {
    const { lib, asset, target, stage } = await opened()
    const stream = stage.kindPanel!.layered!.doc.layers.find(({ body }) => body.kind === 'scroll')!
    const { stageId } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, stream.id, 'mask')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    await expect(session.act({ type: 'addColor', color: RED })).rejects.toThrow('두 색으로만')
    await expect(session.act({ type: 'editColor', from: '#ffffff', to: RED })).rejects.toThrow('두 색으로만')
    session.close()
    // 편집기를 거치지 않고 빨간 칸이 들어간 작업본(예: 옛 판에서 남은 것)도 넣을 때 막힘.
    const scratch = new StageStore<PixelDocument>(asset, stageId)
    const doc = (await scratch.readDraft()).document
    const paint = doc.layers.find(({ id }) => id === 'paint')!
    if (paint.kind !== 'pixel') throw new Error('pixel')
    const picture = decodePng(await asset.blobs.get(paint.cels['cut-1'].image))
    setPixel(picture, 2, 3, RED)
    const red = await asset.blobs.put(encodePng(picture), 'png')
    const tinted: PixelDocument = { ...doc, palette: [...doc.palette, RED], layers: doc.layers.map((layer) => layer.id === 'paint' && layer.kind === 'pixel'
      ? { ...layer, cels: { 'cut-1': { ...layer.cels['cut-1'], image: { hash: red.hash, ext: red.ext } } } } : layer) }
    await rm(scratch.dir, { recursive: true, force: true })
    await scratch.createDraft(tinted, 'human')
    await expect(applyLayerPaint(target(stageId))).rejects.toThrow(`(2, 3) 칸이 ${RED}입니다`)
    const after = await openStage(target('04-layers'))
    const kept = after.kindPanel!.layered!.doc.layers.find(({ id }) => id === stream.id)!
    expect(kept.body.kind === 'scroll' && kept.body.mask).toBeNull()
  })

  it('③ 레이어 컷 시간은 편집기에서 20ms 아래로 내릴 수 없습니다', async () => {
    const { lib, asset, target, stage } = await opened()
    const { stageId } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'cuts')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    await expect(session.act({ type: 'setDuration', frameId: 'cut-1', ms: 10 })).rejects.toThrow('20ms 이상')
    await session.act({ type: 'setDuration', frameId: 'cut-1', ms: 20 })
    expect((await session.view()).frames[0].durationMs).toBe(20)
    session.close()
  })

  it('④ 컷을 지우고 남은 컷을 늘려도 길이가 같으면 시작 어긋남은 그대로입니다', async () => {
    const { lib, asset, target, stage } = await opened()
    const doc = stage.kindPanel!.layered!.doc
    const spray = doc.layers.find(({ id }) => id === 'spray')!
    if (spray.body.kind !== 'frames') throw new Error('frames')
    const { width, height } = spray.body
    const image = blankImage(width, height)
    setPixel(image, 0, 0, RED)
    const blob = await asset.blobs.put(encodePng(image), 'png')
    const cuts = [0, 1, 2].map(() => ({ image: { hash: blob.hash, ext: 'png' as const }, durationMs: 100 }))
    const three = await setLayered(target('04-layers'), stage.draft!.documentHash,
      { ...doc, layers: doc.layers.map((layer) => layer.id === 'spray' && layer.body.kind === 'frames' ? { ...layer, phaseMs: 250, body: { ...layer.body, cuts } } : layer) }, '물보라 세 컷')
    const { stageId } = await openLayerPaint(target('04-layers'), three.draft!.documentHash, 'spray', 'cuts')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    await session.act({ type: 'deleteFrame', frameId: 'cut-3' })
    await session.act({ type: 'setDuration', frameId: 'cut-2', ms: 200 })
    session.close()
    const { stage: put } = await applyLayerPaint(target(stageId))
    const after = put.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'spray')!
    expect(after.body.kind === 'frames' && after.body.cuts.map(({ durationMs }) => durationMs)).toEqual([100, 200])
    expect(after.phaseMs).toBe(250)
  })
})

it('직접 그리기를 연 뒤 부모 그림이 바뀌면 넣지 않고 작업본을 남긴다', async () => {
  const { stage, asset, target } = await opened()
  const doc = stage.kindPanel!.layered!.doc
  const hash = stage.draft!.documentHash
  const { stageId: id } = await openLayerPaint(target('04-layers'), hash, 'spray', 'cuts')
  const changed = await setLayered(target('04-layers'), hash, { ...doc,
    layers: doc.layers.map(layer => layer.id === 'spray' ? { ...layer, name: '바뀐 물보라' } : layer) }, '이름 변경')
  await expect(applyLayerPaint(target(id))).rejects.toThrow(/바뀌/)
  expect(await new StageStore(asset, id).hasDraft()).toBe(true)
  const latest = changed.draft!.documentHash
  await expect(applyLayerPaint(target(id), hash)).rejects.toMatchObject({ retryHash: latest })
  const put = await applyLayerPaint(target(id), latest)
  expect(put.stage.kindPanel!.layered!.doc.layers.find(layer => layer.id === 'spray')?.name).toBe('바뀐 물보라')
})

it('다른 창이 같은 레이어에 넣은 그림은 최신 해시로 다시 적용해도 덮지 않는다', async () => {
  const { stage, asset, target } = await opened()
  const doc = stage.kindPanel!.layered!.doc
  const hash = stage.draft!.documentHash
  const { stageId: id } = await openLayerPaint(target('04-layers'), hash, 'spray', 'cuts')
  const body = doc.layers.find(layer => layer.id === 'spray')!.body
  if (body.kind !== 'frames') throw new Error('frames')
  const image = blankImage(body.width, body.height)
  setPixel(image, 1, 1, RED)
  const blob = await asset.blobs.put(encodePng(image), 'png')
  const cuts = [{ image: { hash: blob.hash, ext: 'png' as const }, durationMs: 100 }]
  const changed = await setLayered(target('04-layers'), hash, { ...doc,
    layers: doc.layers.map(layer => layer.id === 'spray' ? { ...layer, body: { ...body, cuts } } : layer) }, '다른 그림')
  await expect(applyLayerPaint(target(id), changed.draft!.documentHash)).rejects.toMatchObject({ retryHash: null })
  expect((await openStage(target('04-layers'))).draft!.documentHash).toBe(changed.draft!.documentHash)
  expect(await new StageStore(asset, id).hasDraft()).toBe(true)
})

it('두 창에서 한 그림을 칠하면 먼저 넣은 그림과 나중에 충돌한 창의 획이 모두 남습니다', async () => {
  const { lib, asset, target, stage } = await opened()
  const paint = async (x: number) => {
    const { stageId: id } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'cuts')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, id)
    await session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x, y: 1, before: null, after: RED }] })
    session.close()
    return id
  }
  const a = await paint(1)
  const first = new StageStore<PixelDocument>(asset, a)
  const before = await first.readDraft()
  const b = await paint(2)
  expect(await first.readDraft()).toEqual(before)
  expect(b).not.toBe(a)
  const { stage: put } = await applyLayerPaint(target(b))
  await expect(applyLayerPaint(target(a))).rejects.toThrow(/대상 그림/)
  expect(await first.readDraft()).toEqual(before)
  const layer = put.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'spray')!
  if (layer.body.kind !== 'frames') throw new Error('frames')
  const cut = decodePng(await asset.blobs.get(layer.body.cuts[0].image))
  expect(pixelAt(cut, 2, 1)?.slice(0, 7)).toBe(RED)
  expect(pixelAt(cut, 1, 1)).toBeNull()
})

it('앱 종료 뒤 손대지 않은 작업본만 정리하고 되돌린 획은 다시 할 수 있게 남긴다', async () => {
  const { lib, asset, stage, target } = await opened()
  const open = () => openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'spray', 'cuts')
  const blank = await open()
  await blank.release()
  const changed = await open()
  expect(changed.recovered).toBe(false)
  expect(await exists(new StageStore(asset, blank.stageId).dir)).toBe(false)
  const session = await EditorSession.open(lib.root, asset.meta.assetId, changed.stageId)
  await session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 1, y: 1, before: null, after: RED }] })
  await session.undo()
  session.close()
  await changed.release()
  const resumed = await open()
  expect(resumed.recovered).toBe(true)
  expect(resumed.stageId).toBe(changed.stageId)
  const editor = await EditorSession.open(lib.root, asset.meta.assetId, resumed.stageId)
  await editor.redo()
  expect((await editor.view()).layers.find(layer => layer.id === 'paint')?.cells).toContain(RED)
  editor.close()
  await resumed.discard()
  await resumed.release()
  expect(await exists(new StageStore(asset, resumed.stageId).dir)).toBe(false)
})

it('부모 비교 직후 다른 창이 저장해도 다시 적용할 수 있는 충돌로 알린다', async () => {
  const { stage, asset, target } = await opened()
  const doc = stage.kindPanel!.layered!.doc
  const hash = stage.draft!.documentHash
  const { stageId } = await openLayerPaint(target('04-layers'), hash, 'spray', 'cuts')
  const original = state.setLayered
  const race = vi.spyOn(state, 'setLayered').mockImplementationOnce(async (...args) => {
    await original(target('04-layers'), hash, { ...doc,
      layers: doc.layers.map(layer => layer.id === 'spray' ? { ...layer, name: '새 물보라' } : layer) }, '이름 변경')
    return original(...args)
  })
  try {
    await expect(applyLayerPaint(target(stageId))).rejects.toMatchObject({ retryHash: expect.any(String) })
    expect(await new StageStore(asset, stageId).hasDraft()).toBe(true)
  } finally {
    race.mockRestore()
  }
})
