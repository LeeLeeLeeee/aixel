import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAiDraft } from '../../src/core/aiDraft'
import type { AssetHandle } from '../../src/core/asset'
import { gameExportDir } from '../../src/core/gameExport'
import { completeKindStageCli, prepareKindStageCli } from '../../src/core/kinds/draw'
import { floorShift } from '../../src/core/kinds/propStateDraw'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import { assetOutput } from '../../src/core/stages/assetInputs'
import { createKindAsset, exportStageOf, pictureStageOf, stageGraph } from '../../src/core/stages/kinds'
import { pixelDocument, pngUrl } from '../../src/core/stages/pictures'
import { propPng } from '../../src/core/stages/propStateColors'
import { setPropState } from '../../src/core/stages/propStates'
import { prepareStageRun } from '../../src/core/stages/runs'
import { chooseUpstream, confirmStage, openStage, versionRef } from '../../src/core/stages/state'
import { summarizeAssets } from '../../src/core/summary'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const WOOD = '#c0602e'
const DARK = '#2a1a12'
const python = process.env.AIXEL_TEST_PYTHON ?? 'python3'
const options = { resourceRoot: process.cwd(), pythonPath: python }

let folder: string
let lib: Library
let asset: AssetHandle
beforeEach(async () => {
  registerBuiltinMethods()
  folder = await mkdtemp(join(tmpdir(), 'aixel-w160-states-'))
  lib = await createLibrary(join(folder, 'lib'), '상태')
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** A 32×32 canvas (한 칸 위쪽 여유) with a chest standing on its bottom row. */
function chest(top = 18, left = 8): Rgba {
  const image = blankImage(32, 32)
  for (let y = top; y < 32; y++) for (let x = left; x < left + 16; x++) setPixel(image, x, y, y === top || y === 31 ? DARK : WOOD)
  return image
}

async function finishProp(image: Rgba, anchor = { x: 16, y: 32 }) {
  const doc = { ...pixelDocument(image.width, image.height, [WOOD, DARK], await asset.blobs.put(encodePng(image), 'png')),
    finish: { kind: 'prop' as const, anchor, collision: { x: 8, y: 24, width: 16, height: 8 }, light: null } }
  const stage = new StageStore<PixelDocument>(asset, '05-prop')
  await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

async function prop(more: object = {}, gameId: string | null = null): Promise<{ root: string; assetId: string }> {
  asset = (await createKindAsset({ root: lib.root, name: '상자', request: '나무 상자', gameId, settings: { kind: 'prop', prop: {
    footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: false, ...more } } })).asset
  return { root: lib.root, assetId: asset.meta.assetId }
}

const at = (target: { root: string; assetId: string }) => ({ ...target, stageId: '06-states' })
const seen = async (target: { root: string; assetId: string }) => (await openStage(at(target))).draft?.documentHash ?? null
const request = async () => JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')) as { states?: string[] }

function opened(image: Rgba): Rgba {
  const out = { ...image, data: image.data.slice() }
  for (let y = 10; y < 18; y++) for (let x = 8; x < 24; x++) setPixel(out, x, y, DARK)
  return out
}

describe('상태 그림', () => {
  it('상태가 없는 소품은 요청 파일도 단계도 묶음도 전과 같다', async () => {
    const target = await prop()
    await finishProp(chest())
    const before = await readFile(join(asset.dir, 'kind-request.json'), 'utf8')
    expect((await stageGraph(asset)).stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-prop'])
    await openStage({ ...target, stageId: '05-prop' })
    await sendToGame(lib, target.assetId, 1, options)
    expect(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')).toBe(before)
    const dir = gameExportDir(lib.root, target.assetId)
    expect((await readdir(dir)).sort()).toEqual(['asset.json', 'export.json', 'prop.json', 'prop.png'])
    expect(await readFile(join(dir, 'prop.json'), 'utf8')).toBe(`${JSON.stringify({
      footprint: [1, 1], tileSize: 16, anchor: [16, 32], collision: { x: 8, y: 24, width: 16, height: 8 }
    }, null, 2)}\n`)
  })

  it('지금 모습을 복사해 상태를 더하고 PNG로 바꾸고 확정하면 묶음에 상태 그림이 들어간다', async () => {
    const target = await prop()
    await expect(setPropState(target, 'open', 'present', null)).rejects.toThrow('마무리를 먼저 확정해 주세요.')
    await finishProp(chest())
    expect((await openStage({ ...target, stageId: '05-prop' })).kindPanel?.propStates).toMatchObject({ why: null, cells: [{ state: 'open', frameId: null }, { state: 'broken' }, { state: 'flipped' }] })
    await setPropState(target, 'broken', 'present', null)
    await setPropState(target, 'open', 'present', await seen(target))
    expect((await request()).states).toEqual(['open', 'broken'])
    // Not confirmed yet: the prop alone goes out, and a copy of the present look cannot be confirmed.
    expect(await exportStageOf(asset)).toBe('05-prop')
    const copied = await openStage(at(target))
    expect(copied.confirmWhy).toBeTruthy()
    expect(copied.checks?.checks.filter(({ ok }) => !ok).map(({ id }) => id)).toEqual(['open.drawn', 'broken.drawn'])
    await setPropState(target, 'open', { png: pngUrl(encodePng(opened(chest()))) }, await seen(target))
    await setPropState(target, 'broken', { png: pngUrl(encodePng(chest(26))) }, await seen(target))
    const view = await openStage(at(target))
    expect(view.checks?.checks.filter(({ ok }) => !ok)).toEqual([])
    expect(view.kindPanel?.propStates?.cells.map(({ preview }) => !!preview)).toEqual([true, true, false])
    await confirmStage(at(target), view.draft!.documentHash)
    expect(await exportStageOf(asset)).toBe('06-states')
    expect(await pictureStageOf(asset)).toBe('05-prop')
    await sendToGame(lib, target.assetId, 1, options)
    const dir = gameExportDir(lib.root, target.assetId)
    const json = JSON.parse(await readFile(join(dir, 'prop.json'), 'utf8')) as { states: object }
    expect(json.states).toEqual({ open: { file: 'states/open.png' }, broken: { file: 'states/broken.png' } })
    expect(decodePng(await readFile(join(dir, 'prop.png')))).toEqual(chest())
    expect(decodePng(await readFile(join(dir, 'states/open.png')))).toEqual(opened(chest()))
    const exported = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')) as { files: Record<string, string> | { path: string }[] }
    expect(JSON.stringify(exported.files)).toContain('states/broken.png')
    // The library list and other assets still see the present look.
    const latest = (await new StageStore<PixelDocument>(asset, '05-prop').latestVersion())!
    expect(await assetOutput(asset, await pictureStageOf(asset), latest.document)).toMatchObject({ shape: 'picture-set' })
    expect(decodePng((await summarizeAssets(lib))[0].previewPng!)).toEqual(chest())
  })

  it('색을 고르기 전에는 쓰지 않고, 한 번에 되돌리며 새 마무리와 묶음에도 상태 색을 남긴다', async () => {
    const target = await prop()
    await finishProp(chest())
    await setPropState(target, 'open', { png: pngUrl(encodePng(opened(chest()))) }, null)
    await setPropState(target, 'broken', { png: pngUrl(encodePng(chest(26))) }, await seen(target))
    await confirmStage(at(target), (await seen(target))!)
    await sendToGame(lib, target.assetId, 1, options)
    const dir = gameExportDir(lib.root, target.assetId)
    const untouched = () => Promise.all(['prop.png', 'states/open.png'].map(file => readFile(join(dir, file))))
    const before = await untouched()
    const state = new StageStore<PixelDocument>(asset, '06-states')
    const draft = await state.readDraft()
    const saved = () => Promise.all(['kind-request.json', 'stages/05-prop/versions/v1.json', 'stages/06-states/versions/v1.json']
      .map(file => readFile(join(asset.dir, file))))
    const initial = await saved()
    const image = chest(22)
    setPixel(image, 12, 27, '#093b74')
    setPixel(image, 13, 27, '#c1612f')
    const png = pngUrl(encodePng(image))
    const hash = await seen(target)
    const preview = (await setPropState(target, 'broken', { png }, hash))?.preview
    expect(preview?.added).toEqual(['#093b74'])
    expect(await saved()).toEqual(initial)
    expect(await state.readDraft()).toEqual(draft)
    await expect(setPropState(target, 'broken', { png, choice: 'expanded', stamp: 'old' }, hash)).rejects.toThrow('팔레트가 바뀌었습니다')
    const add = () => setPropState(target, 'broken', { png, choice: 'expanded', stamp: preview!.stamp }, hash)
    await add()
    const colors = [WOOD, DARK, '#093b74']
    expect((await state.readDraft()).document.palette).toEqual(colors)
    await setPropState(target, 'broken', 'undoPng', await seen(target))
    expect((await state.readDraft()).document).toEqual(draft.document)
    await add()
    await finishProp(chest(), { x: 15, y: 32 })
    const kept = await chooseUpstream(at(target), '05-prop', 'keep')
    expect((await state.readDraft()).document.palette).toEqual(colors)
    await confirmStage(at(target), kept.draft!.documentHash)
    await sendToGame(lib, target.assetId, 2, options)
    expect(await saved()).toEqual(initial)
    expect(await untouched()).toEqual(before)
    expect(JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))).toMatchObject({ palette: { file: null, colors } })
    const broken = decodePng(await readFile(join(dir, 'states/broken.png')))
    expect(pixelAt(broken, 12, 27)).toBe('#093b74')
    expect(pixelAt(broken, 13, 27)).toBe(WOOD)
  })

  it('가까운 색은 곧바로 넣고 처음 추가한 상태도 한 번에 되돌린다', async () => {
    const target = await prop()
    await finishProp(chest())
    const image = chest(22)
    setPixel(image, 12, 27, '#c1612f')
    expect(await setPropState(target, 'broken', { png: pngUrl(encodePng(image)) }, null)).toBeUndefined()
    expect((await request()).states).toEqual(['broken'])
    expect(await setPropState(target, 'broken', 'undoPng', await seen(target))).toEqual({ removedLast: true })
    expect((await request()).states).toBeUndefined()
    expect(await exportStageOf(asset)).toBe('05-prop')
  })

  it('게임에서 허용한 색과 256색 한도를 지키며 기본 선택은 마무리 색만 쓴다', async () => {
    await writeFile(join(lib.root, 'profiles/ice.json'), JSON.stringify({ schemaVersion: 1, gameId: 'ice', version: 1, view: 'side',
      tileSize: null, palette: [WOOD, DARK], style: null, referenceHeight: null, characters: [], items: [] }))
    const target = await prop({}, 'ice')
    await finishProp(chest())
    const image = chest(22)
    setPixel(image, 12, 27, '#093b74')
    const png = pngUrl(encodePng(image))
    const preview = (await setPropState(target, 'broken', { png }, null))?.preview
    expect(preview).toMatchObject({ gameCount: 2, expanded: null, added: [] })
    await expect(setPropState(target, 'broken', { png, choice: 'expanded', stamp: preview!.stamp }, null)).rejects.toThrow('더할 색이 없습니다')
    await setPropState(target, 'broken', { png, choice: 'original', stamp: preview!.stamp }, null)
    const state = new StageStore<PixelDocument>(asset, '06-states')
    expect((await state.readDraft()).document.palette).toEqual([WOOD, DARK])
    const base = { width: 32, height: 32, palette: [WOOD, DARK] }
    expect(propPng({ png }, base, base.palette, [WOOD, DARK, '#083c75'])).toMatchObject({ preview: { added: ['#083c75'] } })
    const palette = Array.from({ length: 256 }, (_, i) => '#0000' + i.toString(16).padStart(2, '0'))
    expect(propPng({ png }, { ...base, palette }, palette, null)).toMatchObject({ preview: { full: true, expanded: null, added: [] } })
  })

  it('추가한 게임 색은 다음 상태에서 바로 쓰고, 보낼 때 허용 색이 달라지면 알린다', async () => {
    const profile = (palette: string[]) => writeFile(join(lib.root, 'profiles/ice.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'ice', version: 1, view: 'side', tileSize: null, palette,
      style: null, referenceHeight: null, characters: [], items: [] }))
    await profile([WOOD, DARK, '#083c75'])
    const target = await prop({}, 'ice')
    await finishProp(chest())
    const image = chest(22)
    setPixel(image, 12, 27, '#093b74')
    const png = pngUrl(encodePng(image))
    const preview = (await setPropState(target, 'broken', { png }, null))?.preview
    expect(preview?.added).toEqual(['#083c75'])
    await setPropState(target, 'broken', { png, choice: 'expanded', stamp: preview!.stamp }, null)
    const previous = await seen(target)
    expect(await setPropState(target, 'open', { png }, previous)).toBeUndefined()
    await setPropState(target, 'open', 'undoPng', await seen(target))
    expect(await seen(target)).toBe(previous)
    expect((await request()).states).toEqual(['broken'])
    await confirmStage(at(target), previous!)
    await profile([WOOD, DARK])
    await expect(sendToGame(lib, target.assetId, 1, options)).rejects.toThrow('현재 게임 팔레트에 없습니다')
  })

  it('상태를 지우거나 바꾸면 그 그림만 쓰던 색을 빼고, 다른 상태와 같이 쓰는 색은 남긴다', async () => {
    const profile = (palette: string[]) => writeFile(join(lib.root, 'profiles/ice.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'ice', version: 1, view: 'side', tileSize: null, palette,
      style: null, referenceHeight: null, characters: [], items: [] }))
    const NAVY = '#083c75', GREEN = '#00ff40'
    await profile([WOOD, DARK, NAVY, GREEN])
    const target = await prop({}, 'ice')
    await finishProp(chest())
    const put = async (state: 'open' | 'broken', image: Rgba, hash: string | null) => {
      const png = pngUrl(encodePng(image))
      const preview = (await setPropState(target, state, { png }, hash))?.preview
      if (preview) await setPropState(target, state, { png, choice: 'expanded', stamp: preview.stamp }, hash)
    }
    const dot = (...colors: string[]) => {
      const image = chest(22)
      colors.forEach((color, i) => setPixel(image, 12 + i, 27, color))
      return image
    }
    const store = new StageStore<PixelDocument>(asset, '06-states')
    const palette = async () => (await store.readDraft()).document.palette
    await put('broken', dot(NAVY, GREEN), null)
    await put('open', dot(NAVY), await seen(target))
    const before = (await store.readDraft()).document
    await setPropState(target, 'broken', null, await seen(target))
    expect(await palette()).toEqual([WOOD, DARK, NAVY])
    await store.undo()
    expect((await store.readDraft()).document).toEqual(before)
    await store.redo()
    await put('open', opened(chest()), await seen(target))
    expect(await palette()).toEqual([WOOD, DARK])
    await confirmStage(at(target), (await seen(target))!)
    await profile([WOOD, DARK])
    await sendToGame(lib, target.assetId, 1, options)
    expect(JSON.parse(await readFile(join(gameExportDir(lib.root, target.assetId), 'asset.json'), 'utf8')).palette.colors).toEqual([WOOD, DARK])
  })

  it('색이 수백 개인 PNG도 256색까지만 더하고, 바꾸거나 새 마무리에서 다시 시작하면 자리가 난다', async () => {
    const target = await prop()
    await finishProp(chest())
    const noisy = blankImage(32, 32)
    for (let i = 0; i < 1024; i++) setPixel(noisy, i % 32, Math.floor(i / 32), '#' + ((i % 800) * 2654435 & 0xffffff).toString(16).padStart(6, '0'))
    const put = async (image: Rgba, hash: string | null) => {
      const png = pngUrl(encodePng(image))
      const preview = (await setPropState(target, 'broken', { png }, hash))!.preview!
      await setPropState(target, 'broken', { png, choice: 'expanded', stamp: preview.stamp }, hash)
      return preview
    }
    const store = new StageStore<PixelDocument>(asset, '06-states')
    const size = async () => (await store.readDraft()).document.palette.length
    expect(await put(noisy, null)).toMatchObject({ sourceCount: 800, full: true })
    expect(await size()).toBe(256)
    const other = blankImage(32, 32)
    for (let i = 0; i < 1024; i++) setPixel(other, i % 32, Math.floor(i / 32), '#' + (((i % 800) * 7654321 + 99) & 0xffffff).toString(16).padStart(6, '0'))
    expect((await put(other, await seen(target))).added.length).toBeGreaterThan(200)
    expect(await size()).toBeLessThanOrEqual(256)
    await finishProp(chest(16))
    await chooseUpstream(at(target), '05-prop', 'restart')
    expect(await size()).toBe(2)
  })

  it('소품 자신의 색은 게임 팔레트에 없어도 상태에 그대로 쓴다', () => {
    const base = { width: 32, height: 32, palette: [WOOD, DARK] }
    const result = propPng({ png: pngUrl(encodePng(chest(22))) }, base, base.palette, ['#ffffff'])
    expect('bytes' in result && decodePng(result.bytes)).toEqual(chest(22))
  })

  it('마무리를 다시 확정하면 앞이 바뀜을 알리고, 상태를 새 마무리에 맞춰 다시 확정할 때까지 보내지 않는다', async () => {
    const target = await prop()
    await finishProp(chest())
    await setPropState(target, 'open', { png: pngUrl(encodePng(opened(chest()))) }, null)
    await confirmStage(at(target), (await seen(target))!)
    await finishProp(chest(18), { x: 15, y: 32 })
    const changed = await openStage(at(target))
    expect(changed.state).toBe('upstream-changed')
    expect(changed.upstream).toMatchObject([{ stageId: '05-prop', used: { version: 1 }, latest: { version: 2 }, note: expect.stringContaining('그림은 같고') }])
    expect(changed.sendWhy).toContain('마무리 1판에서 만들어졌습니다')
    await expect(sendToGame(lib, target.assetId, 1, options)).rejects.toThrow('마무리 1판에서 만들어졌습니다')
    const kept = await chooseUpstream(at(target), '05-prop', 'keep')
    expect(kept).toMatchObject({ upstream: [], confirmWhy: null })
    await expect(sendToGame(lib, target.assetId, 1, options)).rejects.toThrow('마무리 1판에서 만들어졌습니다')
    await confirmStage(at(target), kept.draft!.documentHash)
    await sendToGame(lib, target.assetId, 2, options)
    const dir = gameExportDir(lib.root, target.assetId)
    expect(JSON.parse(await readFile(join(dir, 'prop.json'), 'utf8'))).toMatchObject({ anchor: [15, 32], states: { open: {} } })
  })

  it('「새 판에서 다시」는 그림이 바뀌면 새 모습에서, 그림판만 커지면 상태 그림을 함께 옮겨 시작한다', async () => {
    const target = await prop()
    await finishProp(chest())
    await setPropState(target, 'open', { png: pngUrl(encodePng(opened(chest()))) }, null)
    await confirmStage(at(target), (await seen(target))!)
    const taller = blankImage(32, 48)
    paste(taller, chest(), 0, 16)
    await finishProp(taller, { x: 16, y: 48 })
    await expect(chooseUpstream(at(target), '05-prop', 'keep')).rejects.toThrow('그림판 크기가 바뀌어')
    const moved = await chooseUpstream(at(target), '05-prop', 'restart')
    const openedTall = blankImage(32, 48)
    paste(openedTall, opened(chest()), 0, 16)
    expect(decodePng(Buffer.from(moved.kindPanel!.propStates!.cells[0].preview!.split(',')[1], 'base64'))).toEqual(openedTall)
    const other = blankImage(32, 48)
    paste(other, chest(22), 0, 16)
    await finishProp(other, { x: 16, y: 48 })
    const fresh = await chooseUpstream(at(target), '05-prop', 'restart')
    expect(decodePng(Buffer.from(fresh.kindPanel!.propStates!.cells[0].preview!.split(',')[1], 'base64'))).toEqual(other)
    expect(fresh.confirmWhy).toBeTruthy()
  })

  it('지운 상태는 다시 확정하기 전에 나가지 않고, 모두 지우면 상태 없는 묶음으로 돌아간다', async () => {
    const target = await prop()
    await finishProp(chest())
    await setPropState(target, 'open', { png: pngUrl(encodePng(opened(chest()))) }, null)
    await setPropState(target, 'broken', { png: pngUrl(encodePng(chest(26))) }, await seen(target))
    await confirmStage(at(target), (await seen(target))!)
    await setPropState(target, 'broken', null, await seen(target))
    await expect(sendToGame(lib, target.assetId, 1, options)).rejects.toThrow('부서짐 상태를 지운 뒤')
    await setPropState(target, 'open', null, await seen(target))
    expect(await request()).not.toHaveProperty('states')
    await sendToGame(lib, target.assetId, 1, options)
    expect((await readdir(gameExportDir(lib.root, target.assetId))).sort()).toEqual(['asset.json', 'export.json', 'prop.json', 'prop.png'])
    // Coming back does not bring the old pictures along.
    await setPropState(target, 'flipped', 'present', null)
    expect((await openStage(at(target))).kindPanel?.finish).toEqual({ kind: 'states', states: { flipped: expect.any(String) } })
  })

  it('문틀과 레이어 소품에는 상태를 만들지 않는다', async () => {
    const target = await prop({ heightAllowance: 0, exitFrame: true })
    await finishProp(blankImage(16, 16))
    await expect(setPropState(target, 'open', 'present', null)).rejects.toThrow('한 장 그림 소품에서만')
    expect((await openStage({ ...target, stageId: '05-prop' })).kindPanel?.propStates).toBeUndefined()
  })

  it('다른 크기의 PNG를 막고, 그림판 끝에 닿은 그림은 알리기만 한다', async () => {
    const target = await prop()
    await finishProp(chest())
    await expect(setPropState(target, 'open', { png: pngUrl(encodePng(blankImage(16, 16))) }, null)).rejects.toThrow('32×32')
    await setPropState(target, 'open', { png: pngUrl(encodePng(chest(0))) }, null)
    expect((await openStage(at(target))).checks?.checks.find(({ id }) => id === 'open.edge')).toMatchObject({ ok: false, level: 'notice', text: expect.stringContaining('위 끝에 닿습니다') })
    expect((await openStage(at(target))).confirmWhy).toBeNull()
  })
})

describe('AI로 상태 그리기', () => {
  it('지금 모습을 기준으로 붙이고, 어긋나게 받은 그림을 바닥 자리에 맞춘다', async () => {
    const target = await prop()
    const finish = await finishProp(chest())
    await setPropState(target, 'open', 'present', null)
    const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }
    const store = new StageStore<PixelDocument>(asset, '06-states')
    const { document, origin } = await store.readDraft()
    const frameId = document.frames[0].id
    const task = { kind: 'redo' as const, redo: { kind: 'cuts' as const, frameIds: [frameId], reason: '뚜껑을 활짝' } }
    await expect(prepareStageRun({ target: at(target), task: { kind: 'stage' }, worker, seenDraftHash: documentHash(document) }, options)).rejects.toThrow('그릴 상태를 하나 골라')
    const prepared = await prepareStageRun({ target: at(target), task, worker, seenDraftHash: documentHash(document) }, options)
    expect(prepared.inputs).toEqual([versionRef(asset, finish)])
    expect(prepared).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: true, finish: null }, editableCuts: [frameId] })
    const dir = await mkdtemp(join(folder, 'run-'))
    const cli = await prepareKindStageCli(prepared, dir)
    if (!cli || !('followUp' in cli)) throw new Error('바로 그리는 요청이 아님')
    expect(cli).toMatchObject({ write: true, direct: true, images: [join(dir, 'base-big.png')] })
    expect(cli.prompt).toContain('뚜껑을 활짝')
    expect(cli.prompt).toContain('out/cut-1.png · 열림: 바닥 줄 31 · 한계 x 1~30, y 1~31')
    expect(pixelAt(decodePng(await readFile(join(dir, 'base.png'))), 8, 18)).toBe(DARK)
    await expect(prepareKindStageCli({ ...prepared, worker: { type: 'cli', choice: { ...worker.choice, tool: 'agy' } } }, dir)).rejects.toThrow('agy는 큰 그림만')
    // The answer: the opened chest, three cells to the right and two cells up.
    const moved = blankImage(32, 32)
    paste(moved, opened(chest()), 3, -2)
    await mkdir(join(dir, 'out'))
    await writeFile(join(dir, 'out/cut-1.png'), encodePng(moved))
    expect(await cli.followUp()).toContain('바닥 줄(31)보다 2줄 떠 있음')
    await createAiDraft(asset, '06-states', 'draws', document)
    const notes: string[] = []
    const drawn = await completeKindStageCli(prepared, dir, () => {}, 'draws', (note) => notes.push(note))
    const cel = drawn?.layers[0].kind === 'pixel' ? drawn.layers[0].cels[frameId] : null
    expect(decodePng(await asset.blobs.get(cel!.image))).toEqual(opened(chest()))
    expect(notes.at(-1)).toBe('지금 모습이 선 자리에 맞춰 가로 -3칸, 세로 2칸 옮겼습니다.')
    expect((await store.readDraft()).document).toEqual(document)
    expect(origin?.inputs).toEqual(prepared.inputs)
  })

  it('흩어진 조각은 옆으로 끌려가지 않는다', () => {
    const pieces = blankImage(32, 32)
    for (let y = 26; y < 31; y++) for (let x = 2; x < 31; x++) setPixel(pieces, x, y, WOOD)
    expect(floorShift(chest(), pieces)).toEqual({ x: 0, y: 1 })
  })
})
