import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { motionIdFor, saveAssetMeta, openAsset, type AssetHandle } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { writeExportBundle } from '../../src/core/exportBundle'
import { readExportPreview } from '../../src/core/sendToGame'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { characterGraph, createCharacter, readCharacterSpec, TOUCH } from '../../src/core/stages/character'
import { faceColors, faceProblems, movedPicture } from '../../src/core/stages/facePicture'
import { completeFaceRun, prepareFaceCli } from '../../src/core/stages/faceRun'
import { changeBook } from '../../src/core/stages/faceStore'
import { faceAction } from '../../src/core/stages/faces'
import { pixelDocument } from '../../src/core/stages/pictures'
import { readCandidates } from '../../src/core/stages/state'
import { prepareStageRun } from '../../src/core/stages/runs'
import type { FaceAction, FaceJob, FaceValues } from '../../src/shared/face'
import { swingEar, tiltHead } from '../../src/shared/faceShape'
import { moveEdge } from '../../src/shared/faceTiming'
import type { CharacterComposition } from '../../src/shared/initialPose'

const resourceRoot = resolve(__dirname, '../..')
const SIZE = 96
const rest: FaceValues = {
  eyes: [
    { upper: [[28, 48], [34, 42], [40, 48]], lower: [[28, 48], [34, 53], [40, 48]], iris: [34, 48, 4, 5], brow: [[26, 36], [34, 33], [42, 36]] },
    { upper: [[54, 48], [60, 42], [66, 48]], lower: [[54, 48], [60, 53], [66, 48]], iris: [60, 48, 4, 5], brow: [[52, 36], [60, 33], [68, 36]] }
  ],
  nose: [47, 54], chin: [47, 72], mouth: [[[42, 61], [47, 63], [52, 61]]], cheeks: [[30, 57, 4, 2], [64, 57, 4, 2]], blush: 1, axis: [[34, 48], [60, 48]],
  teeth: [], tongue: [], drops: [], wrinkle: [], jaw: [[[20, 46], [24, 60], [47, 72]], [[74, 46], [70, 60], [47, 72]]], puff: [0, 0], notes: {},
  ears: [[[22, 34], [14, 22], [12, 10], [22, 16], [34, 26]], [[60, 26], [72, 16], [82, 10], [80, 22], [72, 34]]], head: [0, 0, 0], neck: [[0, 74], [47, 76], [95, 74]], shoulder: 0
}
const SKIN = '#e0b090', LINE = '#402030', EYE = '#3050a0', LIGHT = '#ffffff', CLOTH = '#702860'
function calm(): Rgba {
  const image = blankImage(SIZE, SIZE)
  const box = (x0: number, y0: number, x1: number, y1: number, color: string): void => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) setPixel(image, x, y, color) }
  box(20, 26, 74, 74, SKIN)
  box(16, 75, 78, 95, CLOTH)
  for (const x of [30, 56]) { box(x, 44, x + 8, 51, EYE); box(x + 2, 45, x + 3, 46, LIGHT); box(x - 1, 43, x + 9, 43, LINE) }
  box(42, 61, 52, 61, LINE)
  return image
}

let temp: string, lib: Library, asset: AssetHandle, runs = 0
const target = () => ({ root: lib.root, assetId: asset.meta.assetId })
const act = (action: FaceAction) => faceAction(target(), action)
async function portrait(composition: CharacterComposition): Promise<AssetHandle> {
  const { asset: made } = await createCharacter(lib.root, { name: `얼굴 ${++runs}`, request: '여우 얼굴', gameId: null, composition })
  const one = await openAsset(lib, made.meta.assetId), stage = new StageStore(one, TOUCH), image = calm()
  await stage.createDraft(pixelDocument(SIZE, SIZE, faceColors([image]), await one.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await stage.commitVersion('human', [])
  return one
}
/** Runs a job with `ai` in the AI's place: it is given each request, and what it answers decides nothing. */
async function run(job: FaceJob, ai: (folder: string, prompt: string) => Promise<void>, tool: 'claude' | 'codex' = 'claude'): Promise<string[]> {
  const prepared = await prepareStageRun({ target: { ...target(), stageId: TOUCH }, task: { kind: 'face', job }, seenDraftHash: null,
    worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } } }, { resourceRoot })
  const folder = join(temp, `run-${++runs}`), asked: string[] = []
  await mkdir(folder)
  const cli = await prepareFaceCli(prepared, folder)
  const ask = async (prompt: string): Promise<void> => { asked.push(prompt); await ai(folder, prompt) }
  await ask(cli.prompt)
  if ('next' in cli && cli.next) for (let next = await cli.next(); next; next = await cli.next()) await ask(next)
  const mend = 'followUp' in cli && cli.followUp ? await cli.followUp() : null
  if (mend) await ask(mend)
  await completeFaceRun(prepared, folder, `run-${runs}`, () => undefined)
  return asked
}
const values = (value: unknown) => (folder: string) => writeFile(join(folder, 'values.json'), JSON.stringify(value))
/** Leaves every asked picture as its start, one cell painted at `cell`. */
const paint = (cell?: [number, number, string]) => async (folder: string): Promise<void> => {
  const { cuts } = JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')) as { cuts: string[] }
  for (const cut of cuts) {
    const image = decodePng(await readFile(join(folder, `start-${cut}.png`)))
    if (cell) setPixel(image, ...cell)
    await writeFile(join(folder, 'out', `${cut}.png`), encodePng(image))
  }
}
const angry: FaceValues = { ...rest, ears: [swingEar(rest.ears[0]!, [4, 40]), swingEar(rest.ears[1]!, [90, 40])], mouth: [[[42, 63], [47, 61], [52, 63]]] }
const peakAi = (cell?: [number, number, string]) => async (folder: string, prompt: string) => prompt.includes('첫 단계로') ? values(angry)(folder) : paint(cell)(folder)
async function ready(): Promise<void> {
  asset = await portrait({ range: 'upper', face: 'visible', view: 'angled' })
  await run({ type: 'rest' }, values(rest))
  await act({ type: 'rest-confirm' })
  await run({ type: 'concept', id: 'e-angry' }, (folder) => writeFile(join(folder, 'out/candidate-1.png'), encodePng(calm())), 'codex')
}

beforeAll(async () => {
  registerBuiltinMethods()
  temp = await mkdtemp(join(tmpdir(), 'aixel-w245-'))
  lib = await createLibrary(join(temp, 'lib'), 'W245 표정')
})
beforeEach(ready)
afterAll(() => rm(temp, { recursive: true, force: true }))

describe('W245 표정', () => {
  it('확정한 전신을 얼굴 요청의 참고 그림에만 넣는다', async () => {
    const full = await portrait({ range: 'full', face: 'visible' })
    const version = (await new StageStore(full, TOUCH).latestVersion())!
    const portraitReference = { assetId: full.meta.assetId, stageId: TOUCH, version: version.version, hash: version.documentHash }
    const { asset: face } = await createCharacter(lib.root, {
      name: '여우의 얼굴', request: '여우', gameId: null, portraitReference, composition: { range: 'face', face: 'visible', view: 'front' }
    })
    const { references } = await readCharacterSpec(face)
    expect(references).toHaveLength(1)
    expect(await face.blobs.get(references[0].blob)).toEqual(encodePng(calm()))
    expect(await readCandidates(face)).toEqual([])
    expect(characterGraph(face).faces).toBe(true)
  })

  it('옆모습과 가려진 얼굴에는 표정 단계가 없다', async () => {
    expect(characterGraph(asset).faces).toBe(true)
    for (const composition of [{ range: 'upper', face: 'visible', view: 'side' }, { range: 'face', face: 'covered', view: 'front' }] as const) {
      asset = await portrait(composition)
      expect(characterGraph(asset).faces).toBeUndefined()
      expect((await act({ type: 'open' })).why).toContain('얼굴이 보이는')
    }
  })
  it('안경이라고 적으면 까닭을 알리고 멈춘다', async () => {
    await run({ type: 'rest' }, values({ stop: '안경' }))
    expect(await act({ type: 'open' })).toMatchObject({ why: '안경 때문에 아직 표정을 만들 수 없습니다', rest: null })
  })
  it('시안에서 값을 읽고 이어서 그린 정점을 확정하면 사이 컷 값과 그림 없는 컷이 생긴다', async () => {
    const asked = await run({ type: 'peak', id: 'e-angry' }, peakAi())
    expect(asked).toHaveLength(2)
    expect(asked[0]).not.toMatch(/\{\{|undefined/)
    expect(asked[1]).not.toMatch(/\{\{|undefined/)
    let one = (await act({ type: 'open' })).expressions.find(({ id }) => id === 'e-angry')!
    expect(one.peak).toMatchObject({ values: { mouth: angry.mouth }, checks: [], confirmed: false })
    one = (await act({ type: 'peaks-confirm', ids: ['e-angry'] })).expressions.find(({ id }) => id === 'e-angry')!
    // 평온, the peak, and the cuts that are one of them moved whole.
    expect(Object.keys(one.motion!.pictures).sort()).toEqual(['c1', 'c2', 'c6', 'c7', 'c8'])
    const asks = await run({ type: 'cuts', id: 'e-angry' }, paint())
    expect(asks[0]).not.toMatch(/\{\{|undefined/)
    one = (await act({ type: 'open' })).expressions.find(({ id }) => id === 'e-angry')!
    expect(Object.keys(one.motion!.pictures).sort()).toEqual(Object.keys(one.motion!.values).sort())
  })
  it('값이 틀리면 한 번 고치게 하고, 또 틀리면 받지 않는다', async () => {
    await expect(run({ type: 'peak', id: 'e-angry' }, values({ ...angry, ears: [] }))).rejects.toThrow('ears는 두 개여야')
    expect((await act({ type: 'open' })).expressions.every(({ peak }) => !peak)).toBe(true)
  })
  it('옷이 한 칸 바뀐 정점은 고치게 하고, 그대로면 막혀서 확정할 수 없다', async () => {
    const asked = await run({ type: 'peak', id: 'e-angry' }, peakAi([40, 90, SKIN]))
    expect(asked[2]).toContain('바뀌면 안 되는 곳이 바뀜 1칸 (x 40~40, y 90~90)')
    expect((await act({ type: 'open' })).expressions.find(({ id }) => id === 'e-angry')!.peak!.checks).toMatchObject([{ level: 'block' }])
    await expect(act({ type: 'peaks-confirm', ids: ['e-angry'] })).rejects.toThrow('바뀌면 안 되는 곳')
  })
  it('선을 끌면 확정할 수 없고, 되돌리면 다시 되며, 다시 그리면 그 부위만 요청한다', async () => {
    await run({ type: 'peak', id: 'e-angry' }, peakAi())
    const moved = { ...angry, ears: [swingEar(angry.ears[0]!, [6, 46]), angry.ears[1]!] } as FaceValues
    const peak = async (action: FaceAction) => (await act(action)).expressions.find(({ id }) => id === 'e-angry')!.peak!
    expect((await peak({ type: 'peak-save', id: 'e-angry', values: moved })).edited).toBeDefined()
    await expect(act({ type: 'peaks-confirm', ids: ['e-angry'] })).rejects.toThrow('다시 그린 뒤')
    const { values: drawn } = await peak({ type: 'peak-cancel', id: 'e-angry' })
    expect((await peak({ type: 'peak-save', id: 'e-angry', values: drawn })).edited).toBeUndefined()
    await act({ type: 'peak-save', id: 'e-angry', values: moved })
    const [asked] = await run({ type: 'redraw', id: 'e-angry' }, paint())
    expect(asked).toContain('왼쪽 귀만 다시')
    expect((await peak({ type: 'open' })).edited).toBeUndefined()
  })
  it('동작이 아직 없는 묶음도 얼굴 자리만 바뀌면 다시 보내고, 손질 판이 다르면 자리를 빼고 알린다', async () => {
    motionIdFor(asset.meta, '작업 중')
    await saveAssetMeta(asset)
    await writeExportBundle(lib, asset.meta.assetId)
    await changeBook(asset, book => { book.rest!.values.nose[0] = SIZE - 1 })
    expect((await readExportPreview(lib, asset.meta.assetId)).blockers).toEqual([])
    await changeBook(asset, book => { book.source!.version++ })
    expect((await readExportPreview(lib, asset.meta.assetId)).standNote).toContain('손질 판')
    const { dir } = await writeExportBundle(lib, asset.meta.assetId)
    expect(JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))).not.toHaveProperty('portrait')
  })
  it('끝 정점을 빼도 정점에서 멈춘다', async () => {
    await run({ type: 'peak', id: 'e-angry' }, peakAi())
    const current = (await act({ type: 'peaks-confirm', ids: ['e-angry'] })).expressions.find(e => e.id === 'e-angry')!.motion!
    const next = (await act({ type: 'cut-remove', id: 'e-angry', cut: current.hold[1] })).expressions.find(e => e.id === 'e-angry')!.motion!
    expect(next.hold[1]).toBe(next.cuts.filter(c => (c.same ?? c.id) === next.peak).at(-1)?.id)
  })
  it('모두 그린 표정을 확정하면 재생 순서대로 펼친 동작이 묶음에 들어가고, 첫 컷과 마지막 컷이 평온과 같다', async () => {
    await expect(writeExportBundle(lib, asset.meta.assetId)).rejects.toThrow('PNG로')
    await run({ type: 'peak', id: 'e-angry' }, peakAi())
    await act({ type: 'peaks-confirm', ids: ['e-angry'] })
    await expect(act({ type: 'motions-confirm', ids: ['e-angry'] })).rejects.toThrow('그리지 않은 컷')
    await run({ type: 'cuts', id: 'e-angry' }, paint())
    const { motion } = (await act({ type: 'motions-confirm', ids: ['e-angry'] })).expressions.find(({ id }) => id === 'e-angry')!
    expect(motion).toMatchObject({ confirmed: true, version: 1 })
    expect((await readExportPreview(lib, asset.meta.assetId)).blockers).toEqual([])
    const { dir } = await writeExportBundle(lib, asset.meta.assetId)
    const json = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8')) as { motions: Record<string, object> }
    expect(json).toHaveProperty('portrait.face')
    expect(json.motions.화남).toHaveProperty('hold', motion!.cuts.findIndex(c => c.id === motion!.hold[1]))
    expect((await readExportPreview(lib, asset.meta.assetId)).blockers.join(' ')).toContain('이미 게임에 보냈습니다')
    expect(json.motions).toMatchObject({ 기준그림: { frameCount: 1 }, 화남: { durations: motion!.cuts.map(({ ms }) => ms), loop: false } })
    const sheet = decodePng(await readFile(join(dir, '화남.png'))), base = decodePng(await readFile(join(dir, '기준그림.png')))
    expect(sheet.width).toBe(SIZE * motion!.cuts.length)
    for (const cut of [0, motion!.cuts.length - 1]) for (let y = 0; y < SIZE; y++) {
      const from = (y * sheet.width + cut * SIZE) * 4
      expect(sheet.data.subarray(from, from + SIZE * 4)).toEqual(base.data.subarray(y * SIZE * 4, (y + 1) * SIZE * 4))
    }
    // The same again is the same 판; another time makes the next.
    expect((await act({ type: 'motions-confirm', ids: ['e-angry'] })).expressions.find(({ id }) => id === 'e-angry')!.motion!.version).toBe(1)
    const cuts = moveEdge(motion!.cuts, 0, motion!.cuts[0].ms - 20)
    expect((await act({ type: 'cuts-save', id: 'e-angry', cuts })).expressions.find(({ id }) => id === 'e-angry')!.motion!.confirmed).toBe(false)
    // An unconfirmed timing edit must not change the exported hold or face.
    expect((await readExportPreview(lib, asset.meta.assetId)).blockers.join(' ')).toContain('이미 게임에 보냈습니다')
    expect((await act({ type: 'motions-confirm', ids: ['e-angry'] })).expressions.find(({ id }) => id === 'e-angry')!.motion).toMatchObject({ confirmed: true, version: 2 })
  })
  it('컷의 선을 바꾸면 그림이 빠지고, 되돌리면 앞 그림이 돌아온다', async () => {
    await run({ type: 'peak', id: 'e-angry' }, peakAi())
    await act({ type: 'peaks-confirm', ids: ['e-angry'] })
    await run({ type: 'cuts', id: 'e-angry' }, paint())
    const motion = async (action: FaceAction) => (await act(action)).expressions.find(({ id }) => id === 'e-angry')!.motion!
    const before = await motion({ type: 'open' }), old = before.values.c5
    const changed = await motion({ type: 'cut-values', id: 'e-angry', cut: 'c5', values: { ...old, mouth: angry.mouth } })
    expect(changed.pictures.c5).toBeUndefined()
    expect((await motion({ type: 'cut-values', id: 'e-angry', cut: 'c5', values: old })).pictures.c5).toBe(before.pictures.c5)
  })
})

describe('W245 고개 옮기기와 검사', () => {
  it('고개를 옮긴 그림은 빈칸이 없고 옷이 그대로다', () => {
    const image = calm(), to = tiltHead(rest, [1, -3, 2]), { image: moved, seam } = movedPicture(image, rest, to)
    const outside = seam.map((on) => on ? 0 : 1)
    expect(faceProblems(moved, moved, outside, faceColors([image]), 0)).toEqual([])
    for (let y = 82; y < SIZE; y++) expect(moved.data.subarray(y * SIZE * 4, (y + 1) * SIZE * 4)).toEqual(image.data.subarray(y * SIZE * 4, (y + 1) * SIZE * 4))
    let gap = 0
    for (let x = 24; x < 70; x++) for (let y = 60; y < 90; y++) if (!moved.data[(y * SIZE + x) * 4 + 3]) gap++
    expect(gap).toBe(0)
  })
  it('어깨가 내려가도 목 옆에 보이던 배경은 메우지 않는다', () => {
    const image = calm(), column = 30
    for (let y = 74; y < 82; y++) for (let x = column - 2; x <= column + 2; x++) setPixel(image, x, y, null)
    const { image: moved } = movedPicture(image, rest, { ...rest, shoulder: 3 })
    for (let y = 75; y < 85; y++) expect(moved.data[(y * SIZE + column) * 4 + 3]).toBe(0)
    for (let y = 70; y < 84; y++) expect(moved.data[(y * SIZE + 47) * 4 + 3]).toBe(255)
  })
  it('새 색, 반투명, 빈칸을 잡는다', () => {
    const start = calm(), all = new Uint8Array(SIZE * SIZE).fill(1), image = calm()
    setPixel(image, 40, 40, '#123456')
    setPixel(image, 45, 40, null)
    image.data[(41 * SIZE + 40) * 4 + 3] = 90
    const found = faceProblems(image, start, all, faceColors([start]), 0).join()
    expect(found).toContain('새 색 1개')
    expect(found).toContain('빈칸 1칸')
    expect(found).toContain('반투명 1칸')
  })
})
