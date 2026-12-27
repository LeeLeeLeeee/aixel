import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { colorVariant } from '../../src/core/colorVariant'
import type { ExportJson } from '../../src/core/exportBundle'
import { gameExportDir } from '../../src/core/gameExport'
import { sha256 } from '../../src/core/hash'
import type { Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { readSendParts } from '../../src/core/sendParts'
import { bundleExportedAs, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { resizePropCanvas } from '../../src/core/stages/propResize'
import { setAssetFinish, versionRef } from '../../src/core/stages/state'
import { EditorSession } from '../../src/main/editorService'
import { PROP_ANIMATION_STAGE, type PropJson } from '../../src/shared/kinds'
import { DARK, RED, tempLibrary, writeTestProfile } from './helpers'

let lib: Library
let asset: AssetHandle
beforeEach(async () => {
  registerBuiltinMethods()
  lib = await tempLibrary('first')
  asset = (await createKindAsset({ root: lib.root, name: '괘종시계', request: '괘종시계', gameId: 'first', settings: { kind: 'prop', prop: {
    footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: false } } })).asset
})

const box = (left: number, color = RED) => {
  const image = blankImage(16, 32)
  for (let y = 10; y < 32; y++) for (let x = left; x < left + 6; x++) setPixel(image, x, y, color)
  return image
}
/** Confirms a 04 and a 05 on it. */
async function finish(image = box(5), anchor = { x: 8, y: 32 }) {
  const doc = pixelDocument(16, 32, [DARK, RED], await asset.blobs.put(encodePng(image), 'png'))
  const put = async (stageId: string, document: PixelDocument, inputs: ReturnType<typeof versionRef>[]) => {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await stage.replaceDraft(document, 'human', { inputs, startedFrom: inputs[0] ?? null }, await stage.hasDraft() ? await stage.readDraft() : null)
    return stage.commitVersion('human')
  }
  const touch = await put('04-touch', doc, [])
  return put('05-prop', { ...doc, finish: { kind: 'prop', anchor, collision: { x: 0, y: 16, width: 16, height: 16 }, light: null } }, [versionRef(asset, touch)])
}
const id = () => asset.meta.assetId
const open = () => EditorSession.open(lib.root, id(), PROP_ANIMATION_STAGE)
const hash = async (editor: EditorSession) => (await editor.view(true)).docHash
const read = (name: string, gameId?: string) => readFile(join(gameExportDir(lib.root, id(), gameId), name))
const propJson = async (gameId?: string) => JSON.parse(String(await read('prop.json', gameId))) as PropJson
const files = async () => (await readdir(gameExportDir(lib.root, id()))).sort()
const still = () => new StageStore<PixelDocument>(asset, '05-prop')
/** Two cuts, the second with one dark cell at (6, 12). */
async function swing() {
  const editor = await open()
  await editor.act({ type: 'duplicateFrame', frameId: 'f1' })
  const { frames, layers } = await editor.view(true)
  await editor.act({ type: 'setDuration', frameId: frames[1].id, ms: 170 })
  const stage = new StageStore<PixelDocument>(asset, PROP_ANIMATION_STAGE)
  const draft = await stage.readDraft()
  const image = box(5)
  setPixel(image, 6, 12, DARK)
  const layer = draft.document.layers.find((row) => row.id === layers[0].id)!
  if (layer.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
  const cel = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
  const next = { ...draft.document, layers: [{ ...layer, cels: { ...layer.cels, [frames[1].id]: cel } }] }
  await stage.replaceDraft(next, 'human', draft.origin!, draft)
  return editor
}

it('확정하기 전에는 묶음이 전과 같고, 확정하면 정지 그림 크기의 컷을 한 번 재생으로 보낸다', async () => {
  await writeTestProfile(lib, 'second')
  await finish()
  const editor = await open()
  await expect(editor.commit(await hash(editor))).rejects.toThrow('컷이 두 개 이상')
  await swing()
  await sendToGame(lib, id(), 1)
  const before = await propJson()
  const png = await read('prop.png')
  expect(before).toEqual({ footprint: [1, 1], tileSize: 16, anchor: [8, 32], collision: { x: 0, y: 16, width: 16, height: 16 } })
  expect(await files()).toEqual(['asset.json', 'export.json', 'prop.json', 'prop.png'])

  const view = await editor.view(true)
  expect(view).toMatchObject({ itemAnimationLoop: false, propAnimation: { takeOut: false }, commitWhy: null, stageLabel: '성공 연출' })
  await expect(editor.act({ type: 'setItemAnimationLoop', loop: true })).rejects.toThrow('반복 설정')
  await editor.commit(await hash(editor))
  expect(await bundleExportedAs(still(), 1, true)).toBeNull()
  expect(await sendToGame(lib, id(), 1)).toMatchObject({ exportVersion: 2 })
  expect(await propJson()).toEqual({ ...before, animation: { sheet: 'prop.animation.png', frameCount: 2, durations: [100, 170], loop: false } })
  expect(await read('prop.png')).toEqual(png)
  const sheet = decodePng(await read('prop.animation.png'))
  expect([sheet.width, sheet.height, pixelAt(sheet, 6, 12), pixelAt(sheet, 22, 12)]).toEqual([32, 32, RED, DARK])
  const manifest = JSON.parse(String(await read('export.json'))) as ExportJson
  expect(manifest.files['prop.animation.png']).toBe(sha256(await read('prop.animation.png')))
  await expect(sendToGame(lib, id(), 1)).rejects.toThrow('이미 게임에 보냈습니다')
  await sendToGame(lib, id(), 1, { exportGameId: 'second' })
  expect(await propJson('second')).toEqual(await propJson())
})

it('기준점만 바꾸면 연출이 이어지고, 그림이 바뀌면 다시 확정할 때까지 보내지 않는다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  await finish(box(5), { x: 7, y: 32 })
  await sendToGame(lib, id(), 2)
  expect((await propJson()).animation?.frameCount).toBe(2)

  const retouched = box(5)
  setPixel(retouched, 9, 20, DARK)
  await finish(retouched)
  await expect(sendToGame(lib, id(), 3)).rejects.toThrow('성공 연출을 열어 다시 확정')
  await expect(editor.commit(await hash(editor))).rejects.toThrow('마무리 그림이 바뀌었습니다')
  const again = await open()
  expect((await again.view(true)).stateText).toContain('마무리 그림이 바뀜')
  await again.commit(await hash(again))
  await sendToGame(lib, id(), 3)
  const sheet = decodePng(await read('prop.animation.png'))
  // The retouch is in both cuts, and the cell drawn for the second cut is still there.
  expect([[9, 20], [25, 20], [22, 12], [6, 12]].map(([x, y]) => pixelAt(sheet, x, y))).toEqual([DARK, DARK, DARK, RED])
})

it('그림판을 넓히면 그린 컷도 함께 옮긴다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  const { documentHash } = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!
  const done = await resizePropCanvas({ root: lib.root, assetId: id() }, { cols: 1, rows: 1, heightAllowance: 2 }, 'both', documentHash, false)
  expect(done.kind).toBe('done')
  const { finish: value } = (await still().readDraft()).document
  if (value?.kind !== 'prop') throw new Error('마무리 값이 없습니다')
  await still().commitVersion('human')
  const again = await open()
  const view = await again.view(true)
  expect([view.height, view.frames.length]).toEqual([48, 2])
  await again.commit(await hash(again))
  await sendToGame(lib, id(), 2)
  const sheet = decodePng(await read('prop.animation.png'))
  expect([sheet.width, sheet.height, pixelAt(sheet, 22, 28), pixelAt(sheet, 6, 28)]).toEqual([32, 48, DARK, RED])
})

it('한 컷만 남겨 확정하면 연출을 빼고 다시 보낸다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  await sendToGame(lib, id(), 1)
  await editor.act({ type: 'deleteFrame', frameId: (await editor.view(true)).frames[1].id })
  expect(await editor.view(true)).toMatchObject({ propAnimation: { takeOut: true }, commitWhy: null })
  await editor.commit(await hash(editor))
  await sendToGame(lib, id(), 1)
  expect((await propJson()).animation).toBeUndefined()
  expect(await files()).not.toContain('prop.animation.png')
})

it('에셋의 마무리 효과와 색 변형도 정지 그림과 같이 적용한다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  await setAssetFinish({ root: lib.root, assetId: id() }, { outline: { neighbors: 4, color: DARK }, shade: false, antialias: false })
  asset = await openAsset(lib, id())
  await sendToGame(lib, id(), 1)
  const png = decodePng(await read('prop.png'))
  const sheet = decodePng(await read('prop.animation.png'))
  expect(pixelAt(png, 4, 20)).toBe(DARK)
  for (let y = 0; y < 32; y++) for (let x = 0; x < 16; x++) expect(pixelAt(sheet, x, y)).toBe(pixelAt(png, x, y))

  await setAssetFinish({ root: lib.root, assetId: id() }, { outline: false, shade: false, antialias: false })
  const opened = await colorVariant(lib.root, id(), { kind: 'open' })
  if (!('view' in opened) || !opened.view) throw new Error('색 변형을 열지 못했습니다')
  const made = await colorVariant(lib.root, id(), { kind: 'create', name: '다른 시계', snapshot: opened.view.snapshot, colors: { [RED]: DARK }, kept: {} })
  if (!('assetId' in made) || !made.assetId) throw new Error('색 변형을 만들지 못했습니다')
  await sendToGame(lib, made.assetId, 1)
  expect((JSON.parse(String(await readFile(join(gameExportDir(lib.root, made.assetId), 'prop.json')))) as PropJson).animation?.frameCount).toBe(2)
})

it('레이어 소품과 문틀에는 만들지 않는다', async () => {
  asset = (await createKindAsset({ root: lib.root, name: '문틀', request: '문틀', gameId: 'first', settings: { kind: 'prop', prop: {
    footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: true } } })).asset
  await finish()
  await expect(open()).rejects.toThrow('문틀과 레이어 소품에는')
})

it('보내기 전에 소품 이름과 컷 수를 묻고, 보낼 수 없는 작업본은 묻지 않고 까닭을 알린다', async () => {
  await finish()
  await swing()
  const asked: string[] = []
  const send = (version: number, answer: 'draft' | 'cancel') => sendToGame(lib, id(), version, { confirmProp: async (name, cuts) => { asked.push(`${name} ${cuts}`); return answer } })
  await expect(send(1, 'cancel')).rejects.toThrow('확정하지 않았습니다')
  expect(asked.splice(0)).toEqual(['괘종시계 2'])
  await expect(files()).rejects.toThrow()

  const retouched = box(5)
  setPixel(retouched, 9, 20, DARK)
  await finish(retouched)
  await expect(send(1, 'draft')).rejects.toThrow('2판이 확정됐습니다')
  await expect(send(2, 'draft')).rejects.toThrow('성공 연출을 다시 열어 주세요')
  expect(asked).toEqual([])
  await open()
  await send(2, 'draft')
  expect((await propJson()).animation?.frameCount).toBe(2)
})

it('확정한 성공 연출만 보내면 작업본에 더한 컷이 그대로 남는다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  await editor.act({ type: 'duplicateFrame', frameId: 'f1' })
  const draft = await hash(editor)
  await sendToGame(lib, id(), 1, { confirmProp: async (_, cuts, hasConfirmed) => {
    expect([cuts, hasConfirmed]).toEqual([3, true])
    return 'confirmed'
  } })
  expect((await propJson()).animation?.frameCount).toBe(2)
  expect(await hash(editor)).toBe(draft)
  await sendToGame(lib, id(), 1, { confirmProp: async () => 'draft' })
  expect((await propJson()).animation?.frameCount).toBe(3)
})

it('보낼 판을 고르는 사이 성공 연출이 새로 확정되면 바뀐 판을 보내지 않는다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  await editor.act({ type: 'deleteFrame', frameId: (await editor.view(true)).frames[1].id })
  await expect(sendToGame(lib, id(), 1, { confirmProp: async (_, cuts, hasConfirmed) => {
    expect([cuts, hasConfirmed]).toEqual([1, true])
    await editor.commit(await hash(editor))
    return 'confirmed'
  } })).rejects.toThrow('성공 연출이나 마무리 그림이 바뀌었습니다')
  await expect(files()).rejects.toThrow()
})

it('보낼 판은 그림과 성공 연출을 따로 비교하고 바뀐 연출의 컷 수만 대조한다', async () => {
  await finish()
  const editor = await swing()
  await editor.commit(await hash(editor))
  expect((await readSendParts(lib, id(), 1)).note).toBe('처음 보냄')
  await sendToGame(lib, id(), 1)
  expect((await readSendParts(lib, id(), 1)).note).toBe('달라진 판 없음')
  const again = await open()
  await again.act({ type: 'duplicateFrame', frameId: 'f1' })
  expect((await readSendParts(lib, id(), 1)).note).toContain('작업본 3컷')
  await again.commit(await hash(again))
  expect((await readSendParts(lib, id(), 1)).parts).toEqual([
    { text: '그림 1판', changed: false },
    { text: '성공 연출 2판(2컷 → 3컷)', changed: true }
  ])
  const { stamp } = await readSendParts(lib, id(), 1)
  await again.act({ type: 'duplicateFrame', frameId: 'f1' })
  await again.commit(await hash(again))
  await expect(sendToGame(lib, id(), 1, { expectedParts: stamp })).rejects.toThrow('함께 보낼 판이 바뀌었습니다')
  expect((await propJson()).animation?.frameCount).toBe(2)
  await sendToGame(lib, id(), 1, { expectedParts: (await readSendParts(lib, id(), 1)).stamp })
  expect((await propJson()).animation?.frameCount).toBe(4)
})
