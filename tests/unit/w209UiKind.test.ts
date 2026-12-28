import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import type { AssetHandle } from '../../src/core/asset'
import { publishedFile, readPublishedBundle } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import { libraryPaths, type Library } from '../../src/core/library'
import { createUiAsset, editUi } from '../../src/core/methods/ui'
import { cellsImage } from '../../src/core/methods/ui/picture'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { openStage } from '../../src/core/stages'
import { summarizeAssets } from '../../src/core/summary'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import {
  barCells, basicUiParts, blankUiPart, changedParts, changedUiPictures, withSlice, packPicture, paintPicture, parseUiDocument, pictureOf, resizedPicture, sliced, UI_PARTS, UI_PICTURE_KEYS, UI_STAGE, uiColors, uiPartsInPalette,
  unpackPicture, withPicture, type UiCells, type UiDocument, type UiPart, type UiParts, type UiRunDetail
} from '../../src/shared/ui'
import { tempDir, tempLibrary } from './helpers'

const runners: Runner[] = []
afterEach(async () => { await Promise.all(runners.splice(0).map((runner) => runner.stopAll('test ended'))) })

/** One letter a pixel, `.` empty: a picture small enough to read in the test. */
const letters = (rows: string[]): UiCells => ({ width: rows[0].length, height: rows.length, cells: rows.flatMap((row) => [...row].map((c) => c === '.' ? null : c)) })
const text = ({ width, height, cells }: UiCells): string[] => Array.from({ length: height }, (_, y) => cells.slice(y * width, (y + 1) * width).map((c) => c ?? '.').join(''))

const made = async (lib: Library, palette: string[] | null = null): Promise<AssetHandle> =>
  createUiAsset(lib, { name: '돌 UI', request: '이끼 낀 돌', parts: UI_PARTS, profile: null, palette: palette && { colors: palette } })
const store = (asset: AssetHandle) => new StageStore<UiDocument>(asset, UI_STAGE)

it('모서리는 그대로 두고 변과 가운데를 왼쪽 위부터 되풀이해 깔고 남으면 자른다', () => {
  const picture = letters(['A12B', '3xy4', '5zw6', 'C78D'])
  expect(text(sliced(picture, [1, 1, 1, 1], 7, 5))).toEqual(['A12121B', '3xyxyx4', '5zwzwz6', '3xyxyx4', 'C78787D'])
  expect(text(sliced(picture, [1, 1, 1, 1], 1, 1))).toEqual(['A1B', '3x4', 'C7D'])
})

it('막대는 채움을 가득 찬 폭으로 깐 뒤 남은 비율만큼 왼쪽부터 보인다', () => {
  const [k, a, b, c] = ['#000000', '#111111', '#222222', '#333333']
  const bar = {
    frame: { picture: packPicture({ width: 3, height: 3, cells: Array(9).fill(k) }), slice: [1, 1, 1, 1] as [number, number, number, number] },
    fill: { picture: packPicture({ width: 3, height: 1, cells: [a, b, c] }), slice: [1, 0, 1, 0] as [number, number, number, number] },
    inset: [1, 1, 1, 1] as [number, number, number, number]
  }
  const middle = (ratio: number) => barCells(bar, 10, ratio).cells.slice(10, 20)
  expect(middle(1)).toEqual([k, a, b, b, b, b, b, b, c, k])
  expect(middle(0.5)).toEqual([k, a, b, b, b, k, k, k, k, k])
  expect(middle(0.001)).toEqual([k, a, k, k, k, k, k, k, k, k])
  expect(middle(0)).toEqual(Array(10).fill(k))
  expect(barCells(bar, 10, 1).height).toBe(3)
  // Higher than its picture: the middle row of the frame and of the fill repeats.
  const high = barCells(bar, 10, 0.5, 5)
  expect(high.height).toBe(5)
  for (const y of [1, 2, 3]) expect(high.cells.slice(y * 10, (y + 1) * 10)).toEqual(middle(0.5))
})

it('팔레트가 있으면 기본 한 벌을 팔레트 색만으로 만들고 어두운 차례를 지킨다', async () => {
  const palette = ['#f4f4e0', '#0b1020', '#3a5a40', '#7fa36b', '#c83c3c', '#203040']
  const parts = basicUiParts(palette)
  expect(uiColors(parts).every((color) => palette.includes(color))).toBe(true)
  const light = (hex: string): number => [1, 3, 5].reduce((sum, i) => sum + Number.parseInt(hex.slice(i, i + 2), 16), 0)
  const at = (x: number, y: number): string => unpackPicture(parts.window.picture).cells[y * 24 + x]!
  // Outline, body, metal and highlight of the window stay apart from dark to light.
  const [outline, body, metal, highlight] = [at(0, 5), at(12, 12), at(12, 2), at(1, 1)].map(light)
  expect(outline).toBeLessThanOrEqual(body)
  expect(body).toBeLessThan(metal)
  expect(metal).toBeLessThan(highlight)
  const [normal, hover, pressed] = [parts.button.normal, parts.button.hover, parts.button.pressed].map((picture) => light(unpackPicture(picture).cells[8 * 24 + 12]!))
  expect(pressed).toBeLessThan(normal)
  expect(normal).toBeLessThan(hover)
})

it('크기를 바꾸면 모서리가 남고 단추 세 그림의 크기가 함께 바뀐다', () => {
  const parts = resizedPicture(basicUiParts(null), 'button-hover', 40, 20)
  for (const key of ['button-normal', 'button-hover', 'button-pressed'] as const) expect(pictureOf(parts, key)).toMatchObject({ width: 40, height: 20 })
  expect(resizedPicture(basicUiParts(null), 'window', 2, 2).window!.picture).toMatchObject({ width: 15, height: 15 })
  expect(parseUiDocument({ version: 1, parts })).toEqual({ version: 1, parts })
})

it.each<[string, (parts: UiParts) => unknown, string]>([
  ['맞닿은 모서리', (parts) => ({ ...parts, window: { ...parts.window, slice: [12, 7, 12, 7] } }), '1px 이상'],
  ['크기가 다른 단추', (parts) => ({ ...parts, button: { ...parts.button, hover: basicUiParts(null).window.picture } }), '크기를 같게'],
  ['아래 테두리에 가려진 꼬리', parts => ({ bubble: { ...parts.bubble, slice: [4, 4, 4, 10] } }), '꼬리'],
  ['너무 큰 표시', parts => ({ pointer: parts.dialog!.picture }), '12×12'],
  ['색이 아닌 값', (parts) => ({ ...parts, dialog: { ...parts.dialog, picture: { ...parts.dialog!.picture, colors: ['red'] } } }), '확인해 주세요']
])('%s 문서는 열지 않는다', (_name, change, message) => {
  expect(() => parseUiDocument({ version: 1, parts: change(basicUiParts(null)) })).toThrow(message)
})

it('편집을 정확히 되돌리고, 부분을 빼고 더한 것도 되돌린다', async () => {
  const asset = await made(await tempLibrary())
  const stage = store(asset)
  const start = await stage.readDraft()
  const hash = async () => documentHash((await stage.readDraft()).document)
  const { window } = start.document.parts
  const painted = { ...window!, picture: paintPicture(window!.picture, [{ x: 12, y: 12 }], '#00ff00') }
  await editUi(asset, { type: 'edit', reason: '창 칠하기', hash: await hash(), parts: { window: painted } })
  await editUi(asset, { type: 'edit', reason: '막대 빼기', hash: await hash(), parts: { bar: null } })
  const after = await stage.readDraft()
  expect(after.document.parts.window).toEqual(painted)
  expect(after.document.parts.bar).toBeUndefined()
  for (const id of [...after.history.done].reverse()) await editUi(asset, { type: 'undo', id, hash: await hash() })
  expect((await stage.readDraft()).document).toEqual(start.document)
  for (const id of after.history.done) await editUi(asset, { type: 'redo', id, hash: await hash() })
  expect((await stage.readDraft()).document).toEqual(after.document)
  await expect(editUi(asset, { type: 'edit', reason: '옛 화면', hash: documentHash(start.document), parts: { bar: null } })).rejects.toThrow()
})

it('팔레트 밖의 색이나 빈 그림이 있으면 확정하지 않는다', async () => {
  const palette = ['#101010', '#404040', '#808080', '#c0c0c0', '#f0f0f0', '#a03030']
  const asset = await made(await tempLibrary(), palette)
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: UI_STAGE }
  const edit = async (parts: UiParts) => editUi(asset, { type: 'edit', reason: '시험', hash: (await openStage(target)).draft!.documentHash, parts })
  expect(await openStage(target)).toMatchObject({ confirmWhy: null, ui: { palette, undoId: null } })
  const { document } = await store(asset).readDraft()
  const off = withPicture(document.parts, 'dialog', paintPicture(document.parts.dialog!.picture, [{ x: 9, y: 9 }], '#00ff00'))
  await edit({ dialog: off.dialog })
  expect((await openStage(target)).confirmWhy).toBe('팔레트에 없는 색이 1개 있습니다.')
  await edit({ dialog: uiPartsInPalette(off, palette).dialog })
  expect((await openStage(target)).confirmWhy).toBeNull()
  await edit({ window: blankUiPart('window') })
  expect((await openStage(target)).confirmWhy).toBe('창 그림이 비었습니다.')
})

it('보낸 묶음이 게임과 약속한 모양이고 그림이 1배 그대로다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '기본 UI', request: '', gameId: null, method: 'ui', settings: { kind: 'ui', ui: { parts: ['window', 'bar', 'button'] } } })
  await store(asset).commitVersion('human')
  await sendToGame(lib, asset.meta.assetId, 1)
  const bundle = (await readPublishedBundle(asset))!
  expect(bundle.exportJson).toMatchObject({ version: 2, kind: 'ui', motions: {}, rig: { body: null, weaponPart: false, hasPartRig: false } })
  const pictures = ['bar-fill.png', 'bar-frame.png', 'button-hover.png', 'button-normal.png', 'button-pressed.png', 'window.png']
  expect(Object.keys(bundle.exportJson.files).sort()).toEqual(['asset.json', ...pictures])
  expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString())).toEqual({
    version: 1, kind: 'ui', parts: {
      window: { file: 'window.png', slice: [7, 7, 7, 7] },
      bar: { frame: { file: 'bar-frame.png', slice: [3, 3, 3, 3] }, fill: { file: 'bar-fill.png', slice: [3, 2, 1, 2] }, inset: [3, 2, 3, 2] },
      button: { normal: { file: 'button-normal.png' }, hover: { file: 'button-hover.png' }, pressed: { file: 'button-pressed.png' }, slice: [5, 5, 5, 6] }
    }
  })
  for (const key of UI_PICTURE_KEYS.filter((key) => pictures.includes(`${key}.png`))) {
    expect(decodePng(await publishedFile(bundle, `${key}.png`)).data).toEqual(cellsImage(unpackPicture(pictureOf(basicUiParts(null), key)!)).data)
  }
  const [row] = await summarizeAssets(lib)
  expect(row).toMatchObject({ kind: 'ui', name: '기본 UI', problem: null })
  expect(row.previewPng).not.toBeNull()
})

// game-workbench carries the same pictures: tell it when this changes.
it('기본 한 벌의 그림이 바뀌지 않았다', () => {
  const { window, dialog, bar, button } = basicUiParts(null)
  expect(sha256(JSON.stringify({ window, dialog, bar, button }))).toMatchInlineSnapshot(`"7f5833fdbf4eb57773f8ab2b318443b08f69f33262bcbcb58cd4b3f386de91fa"`)
})

function boxed(width: number, height: number, area: [number, number, number, number], color: string): Rgba {
  const image = blankImage(width, height)
  for (let y = area[1]; y <= area[3]; y++) for (let x = area[0]; x <= area[2]; x++) setPixel(image, x, y, color)
  return image
}

async function aiRun(cuts: Rgba[]) {
  const asset = await made(await tempLibrary())
  const dir = await tempDir()
  await Promise.all(cuts.map((image, i) => writeFile(join(dir, `cut-${i + 1}.png`), encodePng(image))))
  const program = join(dir, 'codex')
  await writeFile(program, `#!/usr/bin/env node
const fs = require('node:fs')
for (let n = 1; n <= ${cuts.length}; n++) fs.copyFileSync(${JSON.stringify(dir)} + '/cut-' + n + '.png', 'out/cut-' + n + '.png')
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'one' }))
console.log(JSON.stringify({ type: 'turn.completed' }))
`)
  await chmod(program, 0o755)
  const refuse = async (): Promise<never> => { throw new Error('픽셀 경로를 탔습니다') }
  const runner = createRunner({ bridge: { prepare: refuse, withStageAcceptance: refuse }, keys: new KeyRing(), mcpUrl: async () => 'http://127.0.0.1:9/mcp', toolPaths: { codex: program, claude: program, agy: program }, stopGraceMs: 100 })
  runners.push(runner)
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: UI_STAGE }
  const start = async (part: string, tool: 'codex' | 'agy' = 'codex') => runner.start({
    target, seenDraftHash: documentHash((await store(asset).readDraft()).document),
    task: { kind: 'method', payload: { kind: 'ui-draw', part, request: '이끼 낀 초록 돌로' } }, worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }
  })
  return { asset, runner, start }
}

it('AI가 그린 막대를 견주어 보고 받으면 그 부분만 바뀌고 한 번에 되돌린다', async () => {
  const { asset, runner, start } = await aiRun([boxed(24, 14, [0, 0, 23, 13], '#204020'), boxed(24, 14, [3, 2, 20, 11], '#40c040')])
  const before = (await store(asset).readDraft()).document
  const started = await start('bar')
  if (!started.ok) throw new Error(started.error)
  const { runId } = started.run
  const run = await runner.settled(runId)
  expect(run).toMatchObject({ state: 'done', decision: 'waiting' })
  const work = join(asset.dir, 'runs', runId, 'work')
  const prompt = await readFile(join(work, 'prompt.txt'), 'utf8')
  for (const words of ['이끼 낀 초록 돌로', '막대 틀', '막대 채움', '한계 x 3~20, y 2~11', 'now.png', 'set.png']) expect(prompt).toContain(words)
  expect(prompt).not.toMatch(/\{\{|undefined/)
  // Asking changes nothing by itself.
  expect((await store(asset).readDraft()).document).toEqual(before)
  const result = (await runner.result(runId))!
  const detail = result.detail as UiRunDetail
  expect(detail).toMatchObject({ part: 'bar', changedSince: false })
  expect(result.afterPreview).not.toBe(result.beforePreview)
  const accepted = await runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], detail })
  expect(accepted).toMatchObject({ ok: true })
  const { document, history } = await store(asset).readDraft()
  expect(document.parts).toEqual(changedParts(before.parts, { bar: detail.value as UiParts['bar'] }))
  expect(document.parts.bar!.fill.picture).toMatchObject({ width: 18, height: 10, colors: ['#40c040'] })
  expect(pixelAt(cellsImage(barCells(document.parts.bar!, 40, 0.5)), 4, 4)).toBe('#40c040')
  await editUi(asset, { type: 'undo', id: history.done.at(-1)!, hash: documentHash(document) })
  expect((await store(asset).readDraft()).document).toEqual(before)
})

it('AI 그림이 자리를 다 채우지 않으면 알리고, 그사이 손으로 고쳤으면 그렇다고 한다', async () => {
  const { asset, runner, start } = await aiRun([boxed(24, 24, [2, 0, 23, 23], '#204020')])
  const started = await start('window')
  if (!started.ok) throw new Error(started.error)
  const { document } = await store(asset).readDraft()
  await editUi(asset, { type: 'edit', reason: '창 칠하기', hash: documentHash(document), parts: { window: { ...document.parts.window!, slice: [8, 8, 8, 8] } } })
  const run = await runner.settled(started.run.runId)
  expect(run?.message).toContain('자리의 왼쪽 끝 줄이 비어 있음')
  expect(await runner.result(started.run.runId)).toMatchObject({ detail: { part: 'window', changedSince: true } })
})

it('격자에 그리지 못하는 agy에는 맡기지 않는다', async () => {
  const { start } = await aiRun([])
  expect(await start('window', 'agy')).toMatchObject({ ok: false, error: expect.stringContaining('agy는') })
})

it('받는 게임의 프로필이 없으면 말풍선이 든 한 벌을 보내지 않고 까닭을 알린다', async () => {
  const lib = await tempLibrary()
  const profile = { schemaVersion: 1, version: 1, gameId: 'gone', name: 'Gone', view: 'side', tileSize: null, palette: null, style: null, referenceHeight: null, characters: [], items: [], uiExtras: true }
  const path = join(libraryPaths.profiles(lib.root), 'gone.json')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(profile))
  const send = async (parts: UiPart[]) => {
    const { asset } = await createKindAsset({ root: lib.root, name: parts.join(), request: '', gameId: 'gone', method: 'ui', settings: { kind: 'ui', ui: { parts } } })
    await store(asset).commitVersion('human')
    return () => sendToGame(lib, asset.meta.assetId, 1)
  }
  const plain = await send(['window']), extra = await send(['bubble'])
  await rm(path)
  await plain()
  await expect(extra()).rejects.toThrow('최신 게임 앱')
})

it('같은 그림의 사본은 무시하고 공통 모서리와 채움 자리를 편집한 그림으로 센다', () => {
  const parts = basicUiParts(null)
  expect(changedUiPictures(parts, structuredClone(parts))).toEqual([])
  expect(changedUiPictures(parts, withSlice(parts, 'button-normal', [1, 1, 1, 1]))).toEqual(['button-normal', 'button-hover', 'button-pressed'])
  expect(changedUiPictures(parts, { ...parts, bar: { ...parts.bar, inset: [1, 1, 1, 1] } })).toEqual(['bar-frame'])
})
