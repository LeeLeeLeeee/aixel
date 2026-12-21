import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { KindRequestFile } from '../../src/core/kinds/registry'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { chooseUpstream, confirmStage, listStages, openStage, setLayered, undoFinish } from '../../src/core/stages'
import { assetOutput } from '../../src/core/stages/assetInputs'
import { createKindAsset, exportStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { framePng, runKindPython } from '../../src/core/kinds/run'
import type { KindSettings } from '../../src/shared/kinds'
import type { LayeredDoc, LoopLayer } from '../../src/shared/layered/types'
import type { StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON

const prop = (exitFrame = false): Extract<KindSettings, { kind: 'prop' }> => ({
  kind: 'prop',
  prop: { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame }
})

const door: KindSettings = {
  kind: 'prop',
  prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: true }
}

async function make(template: 'waterfall' | 'empty' = 'waterfall') {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '폭포', request: '바위 틈 폭포', gameId: null, settings: prop(), layered: { template } })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { lib, asset, target }
}

/** 04 손질 확정: 맨 아래 줄을 어둡게 칠한 32×32 바탕. */
async function confirmBase(asset: Awaited<ReturnType<typeof make>>['asset']): Promise<void> {
  const image = blankImage(32, 32)
  for (let x = 0; x < 32; x++) setPixel(image, x, 31, DARK)
  const blob = await asset.blobs.put(encodePng(image), 'png')
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const doc = pixelDocument(32, 32, [DARK, RED], blob)
  if (await touch.hasDraft()) {
    const draft = await touch.readDraft()
    setPixel(image, 0, 0, RED)
    const changed = await asset.blobs.put(encodePng(image), 'png')
    await touch.replaceDraft(pixelDocument(32, 32, [DARK, RED], changed), 'human', draft.origin!, draft)
  } else await touch.createDraft(doc, 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
}

async function dot(asset: Awaited<ReturnType<typeof make>>['asset'], width: number, height: number, x: number, y: number) {
  const image = blankImage(width, height)
  setPixel(image, x, y, RED)
  const { hash } = await asset.blobs.put(encodePng(image), 'png')
  return { hash, ext: 'png' as const }
}

describe('M37b 레이어 소품 단계', () => {
  it('레이어 소품은 손질 → 레이어 편집 → 마무리이고, 한 장 소품은 그대로입니다', async () => {
    const { asset } = await make()
    const { graph } = await listStages({ root: asset.lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '04-layers', '05-prop'])
    expect(graph.stages.find(({ id }) => id === '04-layers')).toMatchObject({ label: '레이어 편집', runner: 'human', inputs: ['04-touch'], editable: true, kindPanel: 'layers' })
    expect(graph.stages.find(({ id }) => id === '05-prop')).toMatchObject({ inputs: ['04-layers'], kindPanel: 'prop' })
    expect(await exportStageOf(asset)).toBe('05-prop')
    const saved = JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')) as KindRequestFile
    expect(saved.layered).toEqual({ template: 'waterfall' })
    expect(asset.meta.method).toBe('pixel')

    const lib = await tempLibrary()
    const { asset: plain } = await createKindAsset({ root: lib.root, name: '돌', request: '돌', gameId: null, settings: prop() })
    const plainGraph = (await listStages({ root: lib.root, assetId: plain.meta.assetId })).graph
    expect(plainGraph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-prop'])
    expect(plainGraph.stages.at(-1)).toMatchObject({ inputs: ['04-touch'] })
    expect(JSON.parse(await readFile(join(plain.dir, 'kind-request.json'), 'utf8'))).not.toHaveProperty('layered')
  })

  it('문틀 소품과 소품 아닌 종류는 레이어로 만들지 않습니다', async () => {
    const lib = await tempLibrary()
    await expect(createKindAsset({ root: lib.root, name: '문', request: '문', gameId: null, settings: door, layered: { template: 'empty' } }))
      .rejects.toThrow('문틀 소품은 레이어로 만들 수 없습니다.')
    await expect(createKindAsset({ root: lib.root, name: '칼', request: '칼', gameId: null, settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } }, layered: { template: 'torch' } }))
      .rejects.toThrow('레이어로 만들기는 소품과 이펙트에서 쓸 수 있습니다.')
  })

  it('레이어 편집은 바탕 위에 템플릿 레이어로 열리고, 고친 것은 되돌릴 수 있는 한 편집입니다', async () => {
    const { asset, target } = await make()
    await confirmBase(asset)
    const opened = await openStage(target('04-layers'))
    const view = opened.kindPanel?.layered
    expect(view?.doc.layers.map(({ name }) => name)).toEqual(['반짝이는 줄', '물안개', '물보라', '아래 거품', '물줄기', '바위'])
    expect(view?.doc.layers.at(-1)).toMatchObject({ base: true, body: { kind: 'still', image: null } })
    expect(view?.kind).toBe('prop')
    expect(view?.kind === 'prop' && view.base.startsWith('data:image/png;base64,')).toBe(true)
    expect(opened.kindPanel?.firstRun).toBe(false)

    const doc = view!.doc
    const next: LayeredDoc = { ...doc, layers: doc.layers.map((layer) => layer.id === 'spray' ? { ...layer, speed: 1.5 } : layer) }
    await expect(setLayered(target('04-layers'), 'stale', next, '물보라 속도')).rejects.toThrow('화면을 연 뒤 작업본이 바뀌었습니다')
    await expect(setLayered(target('05-prop'), opened.draft!.documentHash, next, '물보라 속도')).rejects.toThrow('레이어 편집 단계에서만')
    const bad: LayeredDoc = { ...doc, layers: doc.layers.map((layer) => layer.body.kind === 'values' ? { ...layer, body: { ...layer.body, layers: layer.body.layers.map((v) => ({ ...v, follow: 'anchor' as const })) } } : layer) }
    await expect(setLayered(target('04-layers'), opened.draft!.documentHash, bad, '따라가기')).rejects.toThrow('붙은 곳 따라가기')

    const saved = await setLayered(target('04-layers'), opened.draft!.documentHash, next, '물보라 속도 1 → 1.5배')
    expect(saved.kindPanel?.layered?.doc.layers.find(({ id }) => id === 'spray')?.speed).toBe(1.5)
    const store = new StageStore<PixelDocument>(asset, '04-layers')
    const draft = await store.readDraft()
    const edit = draft.history.done.at(-1)!
    await store.undoEdit({ id: edit, author: 'human', baseHash: documentHash(draft.document) })
    expect((await store.readDraft()).document.layered?.layers.find(({ id }) => id === 'spray')?.speed).toBe(1)
  })

  it('레이어 편집 단계의 [되돌리기]는 잘못 지운 레이어를 살림 (undoFinish가 layered 편집을 받음)', async () => {
    const { asset, target } = await make()
    await confirmBase(asset)
    const opened = await openStage(target('04-layers'))
    const doc = opened.kindPanel!.layered!.doc
    const removed = await setLayered(target('04-layers'), opened.draft!.documentHash, { ...doc, layers: doc.layers.filter(({ id }) => id !== 'spray') }, '물보라 지우기')
    expect(removed.kindPanel?.layered?.doc.layers.some(({ id }) => id === 'spray')).toBe(false)
    expect(removed.kindPanel?.lastFinishEdit).toBe('물보라 지우기')
    const undone = await undoFinish(target('04-layers'), removed.draft!.documentHash)
    expect(undone.kindPanel?.layered?.doc.layers.map(({ id }) => id)).toEqual(doc.layers.map(({ id }) => id))
    expect(undone.kindPanel?.lastFinishEdit).toBeNull()
  })

  it('마무리는 바탕, 정지, 보통 프레임의 첫 컷만 합친 그림을 받고 물안개와 더하기 레이어는 뺍니다', async () => {
    const { asset, target } = await make()
    await confirmBase(asset)
    const opened = await openStage(target('04-layers'))
    const doc = opened.kindPanel!.layered!.doc
    const spray = doc.layers.find(({ id }) => id === 'spray')!
    if (spray.body.kind !== 'frames') throw new Error('물보라는 프레임 레이어여야 합니다')
    const { width, height } = spray.body
    const cut = await dot(asset, width, height, 0, 0)
    const second = await dot(asset, width, height, 1, 1)
    const glow: LoopLayer = { id: 'glow', name: '빛', blend: 'add', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '', body: { kind: 'still', image: await dot(asset, 32, 32, 5, 5), width: 32, height: 32 } }
    const next: LayeredDoc = {
      ...doc,
      layers: [glow, ...doc.layers.map((layer) => layer.id === 'spray' && layer.body.kind === 'frames'
        ? { ...layer, hidden: true as const, body: { ...layer.body, cuts: [{ image: cut, durationMs: 100 }, { image: second, durationMs: 100 }] } } : layer)]
    }
    const saved = await setLayered(target('04-layers'), opened.draft!.documentHash, next, '물보라 두 컷, 빛')
    await confirmStage(target('04-layers'), saved.draft!.documentHash)

    const finish = await openStage(target('05-prop'))
    expect(finish.draft).not.toBeNull()
    const document = (await new StageStore<PixelDocument>(asset, '05-prop').readDraft()).document
    const picture = decodePng(await framePng(asset, document))
    expect(picture.width).toBe(32)
    expect(pixelAt(picture, 3, 31)).toBe(DARK)
    expect(pixelAt(picture, spray.x, spray.y)).toBe(RED)
    expect(pixelAt(picture, spray.x + 1, spray.y + 1)).toBeNull()
    expect(pixelAt(picture, 5, 5)).toBeNull()
    const base = document.layered?.layers.find((layer) => layer.base)
    expect(base?.body.kind === 'still' && base.body.image).toBeTruthy()
    expect(document.layered?.layers.map(({ id }) => id)).toEqual(next.layers.map(({ id }) => id))
    const finishStore = new StageStore<PixelDocument>(asset, '05-prop')
    const confirmed = await finishStore.commitVersion('human')
    const output = await assetOutput(asset, '05-prop', confirmed.document)
    if (output.shape !== 'picture-set') throw new Error('시작할 그림을 받지 못했습니다')
    const chosen = decodePng(await asset.blobs.get(output.set.directions[0].frames[0].blob))
    expect(pixelAt(chosen, 5, 5)).toBeNull()
    expect(chosen).toEqual(picture)
  })

  it('마무리에서 다시 시작하기 전에 바뀐 레이어 그림의 칸 수가 보입니다', async () => {
    const { asset, target } = await make()
    await confirmBase(asset)
    const opened = await openStage(target('04-layers'))
    await confirmStage(target('04-layers'), opened.draft!.documentHash)
    await openStage(target('05-prop'))

    const layerStage = await openStage(target('04-layers'))
    const doc = layerStage.kindPanel!.layered!.doc
    const spray = doc.layers.find(({ id }) => id === 'spray')!
    if (spray.body.kind !== 'frames') throw new Error('물보라는 프레임 레이어여야 합니다')
    const image = await dot(asset, spray.body.width, spray.body.height, 0, 0)
    const saved = await setLayered(target('04-layers'), layerStage.draft!.documentHash, {
      ...doc,
      layers: doc.layers.map((layer) => layer.id === spray.id && layer.body.kind === 'frames'
        ? { ...layer, body: { ...layer.body, cuts: [{ image, durationMs: 100 }] } } : layer)
    }, '물보라 한 칸')
    await confirmStage(target('04-layers'), saved.draft!.documentHash)

    const changed = await openStage(target('05-prop'))
    expect(changed.state).toBe('upstream-changed')
    const change = changed.upstream.find(({ key }) => key === '04-layers')
    expect(change?.changedCells).toHaveLength(1)
    // M52: the comparison shows the layers laid on the base, so the two sides differ where the cell changed (before: both
    // sides were the 04-layers versions' base, the same picture).
    expect(change?.pictures?.used).toMatch(/^data:image\/png;base64,/)
    const sides = [change!.pictures!.used, change!.pictures!.latest].map((url) => decodePng(Buffer.from(url.split(',')[1], 'base64')))
    expect(pixelAt(sides[0], spray.x, spray.y)).not.toBe(pixelAt(sides[1], spray.x, spray.y))
    await chooseUpstream(target('05-prop'), '04-layers', 'restart')
    const { document } = await new StageStore<PixelDocument>(asset, '05-prop').readDraft()
    expect(pixelAt(decodePng(await framePng(asset, document)), spray.x, spray.y)).toBe(RED)
  })

  it('손질이 새 판으로 바뀌어 다시 열어도 레이어는 그대로입니다', async () => {
    const { asset, target } = await make('empty')
    await confirmBase(asset)
    const opened = await openStage(target('04-layers'))
    const doc = opened.kindPanel!.layered!.doc
    expect(doc.layers).toHaveLength(1)
    const extra: LoopLayer = { id: 'spark', name: '반짝임', blend: 'normal', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '', body: { kind: 'still', image: null, width: 8, height: 8 } }
    await setLayered(target('04-layers'), opened.draft!.documentHash, { ...doc, layers: [extra, ...doc.layers] }, '반짝임 더함')
    await confirmBase(asset)
    const changed = await openStage(target('04-layers'))
    expect(changed.state).toBe('upstream-changed')
    const restarted = await chooseUpstream(target('04-layers'), '04-touch', 'restart')
    expect(restarted.kindPanel?.layered?.doc.layers.map(({ id }) => id)).toEqual(['spark', doc.layers[0].id])
  })
})

describe.skipIf(!pythonPath)('M37b 마무리 스크립트', () => {
  it('충돌 제안은 바탕만 보고, 더하기 레이어와 물안개(값 레이어)는 계산에 넣지 않습니다', async () => {
    const { asset, target } = await make()
    // 바탕: 가운데 6칸 폭 × 3줄 받침.
    const image = blankImage(32, 32)
    for (let y = 29; y < 32; y++) for (let x = 13; x < 19; x++) setPixel(image, x, y, DARK)
    const blob = await asset.blobs.put(encodePng(image), 'png')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(32, 32, [DARK, RED], blob), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const opened = await openStage(target('04-layers'))
    const doc = opened.kindPanel!.layered!.doc
    // 바닥 전체를 덮는 더하기 레이어. 들어가면 충돌 제안이 캔버스 폭이 됩니다.
    const wide = blankImage(32, 32)
    for (let y = 28; y < 32; y++) for (let x = 0; x < 32; x++) setPixel(wide, x, y, RED)
    const { hash } = await asset.blobs.put(encodePng(wide), 'png')
    const glow: LoopLayer = { id: 'glow', name: '빛', blend: 'add', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '', body: { kind: 'still', image: { hash, ext: 'png' }, width: 32, height: 32 } }
    const saved = await setLayered(target('04-layers'), opened.draft!.documentHash, { ...doc, layers: [glow, ...doc.layers] }, '빛')
    await confirmStage(target('04-layers'), saved.draft!.documentHash)
    await openStage(target('05-prop'))
    const document = (await new StageStore<PixelDocument>(asset, '05-prop').readDraft()).document
    const result = await runKindPython(await tempDir(), {
      mode: 'prop', sourceHash: documentHash(document), args: {},
      spec: { kind: 'prop', char: 'prop', prop: { footprint: [2, 1], tileSize: 16, heightAllowance: 1, view: 'side' }, criteria: { palette: { colors: [DARK, RED] }, outline: null } }
    }, { 'picture.png': await framePng(asset, document) }, { pythonPath, resourceRoot: process.cwd() })
    expect(result.result.suggestedCollision).toEqual({ x: 13, y: 29, width: 6, height: 3 })
  })
})
