import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { itemForProp, propFromItem } from '../../src/core/kinds/propFromItem'
import { libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset, readKindRequest } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { confirmStage, openStage, setAssetFinish } from '../../src/core/stages/state'
import { propFromItemPlan } from '../../src/shared/propFromItem'
import { ITEM_SIZES, propCanvas, type PropJson, type PropView } from '../../src/shared/kinds'
import { requirePrereqs } from '../testPrereqs'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON

let lib: Library
beforeEach(async () => {
  registerBuiltinMethods()
  lib = await tempLibrary()
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'clock.json'), { schemaVersion: 1, gameId: 'clock', version: 1, view: 'side', camera: 'side',
    tileSize: { width: 16, height: 16 }, palette: null, style: null, referenceHeight: null, characters: [], items: [] })
})

/** A 24px spring floating three rows above the bottom of its cell. */
async function spring(anchor?: { x: number; y: number }, edge = DARK) {
  const { asset } = await createKindAsset({ root: lib.root, name: '뛰는 태엽', request: '작은 태엽', gameId: 'clock',
    settings: { kind: 'item', item: { size: 24, held: false, madeFor: null } } })
  const image = blankImage(24, 24)
  for (let y = 5; y < 21; y++) for (let x = 6; x < 17; x++) setPixel(image, x, y, x === 6 || x === 16 || y === 5 || y === 20 ? edge : RED)
  const stage = new StageStore<PixelDocument>(asset, '05-item')
  await stage.createDraft({ ...pixelDocument(24, 24, [DARK, RED], await asset.blobs.put(encodePng(image), 'png')),
    finish: { kind: 'item', grip: null, ...(anchor && { anchor }) } }, 'human')
  const version = await stage.commitVersion('human')
  return { asset, image, version, target: { root: lib.root, assetId: asset.meta.assetId } }
}

it('어느 크기와 시점에서도 아이템 전체가 들어가고 바닥 줄이 맞는다', () => {
  for (const view of ['side', 'top-down', 'quarter'] satisfies PropView[]) for (const size of ITEM_SIZES) for (const tile of [8, 16, 32, 48, 64]) {
    const plan = propFromItemPlan({ size, view, anchor: { x: size / 2, y: size } }, tile)
    if (typeof plan === 'string') throw new Error(`${view} ${size} ${tile}: ${plan}`)
    expect(plan.canvas).toEqual(propCanvas(plan.settings))
    expect(plan.shift.x).toBeGreaterThanOrEqual(0)
    expect(plan.shift.y).toBeGreaterThanOrEqual(0)
    expect(plan.shift.x + size).toBeLessThanOrEqual(plan.canvas.width)
    expect(plan.anchor).toEqual({ x: plan.canvas.width / 2, y: plan.canvas.height })
  }
})

it('확정한 픽셀과 기준점을 그대로 옮긴 소품을 만들고 원본을 기록한다', async () => {
  const { asset, image, version, target } = await spring({ x: 11, y: 22 })
  const before = await readFile(join(asset.dir, 'kind-request.json'), 'utf8')
  const item = await itemForProp(target)
  expect(item).toMatchObject({ version: 1, name: '뛰는 태엽', size: 24, anchor: { x: 11, y: 22 }, view: 'side', tileSize: 16 })
  await expect(propFromItem(target, { version: 2, name: '태엽', tileSize: 16 })).rejects.toThrow('1판이 확정')
  await expect(propFromItem(target, { version: 1, name: ' ', tileSize: 16 })).rejects.toThrow('이름')
  const made = await propFromItem(target, { version: 1, name: '멈춘 태엽', tileSize: 16 })
  const prop = await openAsset(lib, made.assetId)
  expect(prop.meta).toMatchObject({ kind: 'prop', name: '멈춘 태엽', variantOf: { assetId: target.assetId, version: 1 }, profile: { gameId: 'clock', version: 1 } })
  expect((await readKindRequest(prop))?.copiedFrom).toEqual({ name: '뛰는 태엽', anchor: { x: 11, y: 22 }, shift: { x: 4, y: 8 },
    source: { assetId: target.assetId, stageId: '05-item', version: 1, hash: version.documentHash } })
  await sendToGame(lib, made.assetId, 1)
  const out = gameExportDir(lib.root, made.assetId)
  const json = JSON.parse(await readFile(join(out, 'prop.json'), 'utf8')) as PropJson
  expect(json).toMatchObject({ footprint: [2, 1], tileSize: 16, anchor: [15, 30] })
  const png = decodePng(await readFile(join(out, 'prop.png')))
  expect([png.width, png.height]).toEqual([32, 32])
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const inside = x >= 4 && x < 28 && y >= 8
    expect(pixelAt(png, x, y)).toBe(inside ? pixelAt(image, x - 4, y - 8) : null)
  }
  expect(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')).toBe(before)
  expect(await new StageStore(asset, '05-item').listVersions()).toEqual([1])
})

it('마무리 효과까지 보이는 대로 복사한다', async () => {
  const { target, image } = await spring(undefined, RED)
  await setAssetFinish(target, { outline: { neighbors: 4, color: DARK }, shade: false, antialias: false })
  const item = await itemForProp(target)
  const made = await propFromItem(target, { version: 1, name: '태엽', tileSize: 16 })
  await sendToGame(lib, made.assetId, 1)
  const png = decodePng(await readFile(join(gameExportDir(lib.root, made.assetId), 'prop.png')))
  const seen = decodePng(Buffer.from(item.png.split(',')[1], 'base64'))
  expect(Buffer.from(seen.data).equals(Buffer.from(image.data))).toBe(false)
  for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) expect(pixelAt(png, x + 4, y + 8)).toBe(pixelAt(seen, x, y))
})

it.skipIf(!pythonPath)('바닥에서 뜬 사본도 고친 뒤 다시 검사하고 확정할 수 있다', async () => {
  const { asset, target } = await spring()
  const made = await propFromItem(target, { version: 1, name: '태엽', tileSize: 16 })
  const prop = await openAsset(lib, made.assetId)
  const at = { root: lib.root, assetId: made.assetId, stageId: '05-prop' }
  const stage = new StageStore<PixelDocument>(prop, '05-prop')
  const draft = await stage.readDraft()
  if (draft.document.finish?.kind !== 'prop') throw new Error('마무리 값이 없습니다')
  await stage.replaceDraft({ ...draft.document, finish: { ...draft.document.finish, anchor: { x: 15, y: 32 } } }, 'human', draft.origin!, draft)
  const seen = (await openStage(at)).draft!.documentHash
  const run = await prepareStageRun({ target: at, worker: { type: 'app', job: 'script', name: '마무리' }, task: { kind: 'check', question: '다시 검사' }, seenDraftHash: seen },
    { pythonPath })
  await runPixelStage(run, await tempDir())
  const view = await openStage(at)
  expect(view.checks?.checks.filter(({ level, ok }) => level === 'block' && !ok)).toEqual([])
  await confirmStage(at, view.draft!.documentHash)
  expect(await stage.listVersions()).toEqual([1, 2])
  expect(await new StageStore(asset, '05-item').listVersions()).toEqual([1])
})
