import { readFile, readdir } from 'node:fs/promises'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { KindRequestFile } from '../../src/core/kinds/registry'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, openStage } from '../../src/core/stages'
import { prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { sendToGame } from '../../src/core/sendToGame'
import { stageContext } from '../../src/core/stages/character'
import { createKindAsset, readKindRequest } from '../../src/core/stages/kinds'
import { saveStageArtifacts } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import { resizePropCanvas } from '../../src/core/stages/propResize'
import { PROP_LIGHT_COLORS, type KindFinish, type KindSettings, type PropSettings } from '../../src/shared/kinds'
import { propCanvasPlan } from '../../src/shared/propCanvas'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON

const settings: PropSettings = { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: false }
const finish: Extract<KindFinish, { kind: 'prop' }> = {
  kind: 'prop', anchor: { x: 16, y: 32 }, collision: { x: 12, y: 24, width: 8, height: 8 },
  light: { color: PROP_LIGHT_COLORS.warm, radius: 96, at: { x: 16, y: 20 } }
}

/** A 2×1 prop (32×32) with a confirmed 손질 (a 6×4 box on the floor, x 13–18) and, when `finished`, a confirmed 마무리. */
async function prop(finished = true, edge = RED) {
  const lib = await tempLibrary()
  const kind: KindSettings = { kind: 'prop', prop: settings }
  const { asset } = await createKindAsset({ root: lib.root, name: '상자', request: '나무 상자', gameId: null, settings: kind })
  const image = blankImage(32, 32)
  for (let y = 28; y < 32; y++) for (let x = 13; x < 19; x++) setPixel(image, x, y, x === 13 ? edge : DARK)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(32, 32, [DARK, RED], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  const v1 = await touch.commitVersion('human')
  if (finished) {
    const ref = { assetId: asset.meta.assetId, stageId: '04-touch', version: 1, hash: v1.documentHash }
    const done = new StageStore<PixelDocument>(asset, '05-prop')
    await done.createDraft({ ...v1.document, finish }, 'human', { inputs: [ref], startedFrom: null })
    await done.commitVersion('human')
  }
  const target = { root: lib.root, assetId: asset.meta.assetId }
  return { asset, target, touch, seen: v1.documentHash }
}

const request = async (dir: string) => JSON.parse(await readFile(join(dir, 'kind-request.json'), 'utf8')) as KindRequestFile

describe('W61c 소품 그림판 크기 바꾸기', () => {
  it('높이는 위에서, 너비는 고른 쪽에서 바뀌어 그림이 발 자리에 그대로 있습니다', () => {
    const plan = (size: Partial<{ cols: number; rows: number; heightAllowance: number }>, side: 'both' | 'left' | 'right' = 'both') =>
      propCanvasPlan(settings, { cols: 2, rows: 1, heightAllowance: 1, ...size }, side)
    expect(plan({ heightAllowance: 2 })).toMatchObject({ from: { width: 32, height: 32 }, to: { width: 32, height: 48 }, shift: { x: 0, y: 16 } })
    expect(plan({ cols: 3 })).toMatchObject({ to: { width: 48, height: 32 }, shift: { x: 8, y: 0 } })
    expect(plan({ cols: 3 }, 'left')).toMatchObject({ shift: { x: 16, y: 0 } })
    expect(plan({ cols: 3 }, 'right')).toMatchObject({ shift: { x: 0, y: 0 } })
    expect(plan({ cols: 1, heightAllowance: 0 }, 'left')).toMatchObject({ to: { width: 16, height: 16 }, shift: { x: -16, y: -16 } })
    expect(plan({ heightAllowance: 9 })).toBe('위쪽 여유는 0부터 8칸까지로 적어 주세요.')
  })

  it('위쪽 여유를 늘리면 손질 새 판과 요청 값이 바뀌고, 마무리는 점과 영역을 같은 만큼 옮겨 다시 시작합니다', async () => {
    const { asset, target, touch, seen } = await prop()
    const result = await resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 2 }, 'both', seen, false)
    expect(result).toEqual({ kind: 'done', touchVersion: 2, to: { width: 32, height: 48 }, finish: 'moved' })

    const v2 = await touch.readVersion(2)
    expect([v2.document.width, v2.document.height]).toEqual([32, 48])
    const picture = await renderFrame(v2.document, { blobs: asset.blobs }, 'f1', BODY_KINDS, true)
    expect(pixelAt(picture, 13, 47)).toBe(RED)
    expect(pixelAt(picture, 18, 44)).toBe(DARK)
    expect(pixelAt(picture, 13, 43)).toBeNull()

    const saved = await request(asset.dir)
    expect(saved.settings).toMatchObject({ kind: 'prop', prop: { ...settings, heightAllowance: 2 } })
    expect(saved.defaults).toMatchObject({ canvas: { width: 32, height: 48 }, characterHeight: 47 })
    expect(saved.canvasChanges).toEqual([{ touchVersion: 2, from: { width: 32, height: 32 }, to: { width: 32, height: 48 }, shift: { x: 0, y: 16 } }])

    const restarted = await new StageStore<PixelDocument>(asset, '05-prop').readDraft()
    expect(restarted.origin?.inputs).toEqual([{ assetId: asset.meta.assetId, stageId: '04-touch', version: 2, hash: v2.documentHash }])
    expect(restarted.document.finish).toEqual({
      kind: 'prop', anchor: { x: 16, y: 48 }, collision: { x: 12, y: 40, width: 8, height: 8 },
      light: { color: PROP_LIGHT_COLORS.warm, radius: 96, at: { x: 16, y: 36 } }
    })
    const view = await openStage({ ...target, stageId: '04-touch' })
    expect(view.propCanvas).toMatchObject({ size: { cols: 2, rows: 1, heightAllowance: 2 }, width: 32, height: 48, why: null })
  })

  it('줄이면 잘릴 칠한 칸 수를 먼저 묻고, 그래도 바꾸면 잘라 낸 그림을 새 판으로 남깁니다', async () => {
    const { asset, target, touch, seen } = await prop(false)
    const ask = await resizePropCanvas(target, { cols: 1, rows: 1, heightAllowance: 1 }, 'right', seen, false)
    expect(ask).toEqual({ kind: 'ask', cut: 12, to: { width: 16, height: 32 } })
    expect(await touch.listVersions()).toEqual([1])

    const done = await resizePropCanvas(target, { cols: 1, rows: 1, heightAllowance: 1 }, 'right', seen, true)
    expect(done).toEqual({ kind: 'done', touchVersion: 2, to: { width: 16, height: 32 }, finish: 'none' })
    const v2 = await touch.readVersion(2)
    const picture = await renderFrame(v2.document, { blobs: asset.blobs }, 'f1', BODY_KINDS, true)
    expect([picture.width, picture.height]).toEqual([16, 32])
    expect(pixelAt(picture, 13, 31)).toBe(RED)
    expect(pixelAt(picture, 15, 28)).toBe(DARK)
    expect((await request(asset.dir)).settings).toMatchObject({ prop: { footprint: { cols: 1, rows: 1 } } })
  })

  it('확정하지 않은 손질이 있거나 화면이 옛 판이면 바꾸지 않습니다', async () => {
    const { asset, target, touch, seen } = await prop(false)
    await expect(resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 2 }, 'both', 'old', false)).rejects.toThrow('화면을 연 뒤 손질이 바뀌었습니다')
    const draft = await touch.readDraft()
    const image = blankImage(32, 32)
    setPixel(image, 0, 31, DARK)
    await touch.replaceDraft(pixelDocument(32, 32, [DARK, RED], await asset.blobs.put(encodePng(image), 'png')), 'human', draft.origin!, draft)
    expect(documentHash((await touch.readDraft()).document)).not.toBe(seen)
    await expect(resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 2 }, 'both', seen, false)).rejects.toThrow('손질에서 고친 것을 먼저 확정해 주세요')
    expect((await openStage({ ...target, stageId: '04-touch' })).propCanvas?.why).toContain('먼저 확정해 주세요')
  })

  it.skipIf(!pythonPath)('옮겨 다시 시작한 마무리는 새 크기로 검사를 넘고 게임에 새 크기와 옮긴 기준점으로 갑니다', async () => {
    const { asset, target, seen } = await prop(true, DARK)
    await resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 2 }, 'both', seen, false)
    const stage = { ...target, stageId: '05-prop' }
    const opened = await openStage(stage)
    const prepared = await prepareStageRun({ target: stage, worker: { type: 'app', job: 'script', name: '마무리' },
      task: { kind: 'check', question: '마무리를 검사해 주세요.' }, seenDraftHash: opened.draft!.documentHash }, { pythonPath })
    const result = await runPixelStage(prepared, await tempDir())
    expect(result.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ id }) => id)).toEqual([])
    expect(result.checks.filter(({ id }) => ['anchor', 'collision', 'light'].includes(id)).map(({ ok }) => ok)).toEqual([true, true, true])
    const confirmed = await confirmStage(stage, (await openStage(stage)).draft!.documentHash)
    await sendToGame(asset.lib, asset.meta.assetId, confirmed.versions.at(-1)!.version, { pythonPath })
    const sent = JSON.parse(await readFile(join(asset.lib.root, 'exports', asset.meta.assetId, 'prop.json'), 'utf8'))
    expect(sent).toMatchObject({ footprint: [2, 1], tileSize: 16, anchor: [16, 48], collision: { x: 12, y: 40, width: 8, height: 8 }, light: { at: [16, 36] } })
  })

  it('그림판을 바꾼 뒤 새 마무리를 확정하기 전에는 옛 마무리 판을 게임에 보내지 않습니다', async () => {
    const { asset, target, seen } = await prop()
    await resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 2 }, 'both', seen, false)
    await expect(sendToGame(asset.lib, asset.meta.assetId, 1, { pythonPath })).rejects.toThrow('그림판 크기를 바꾼 뒤 마무리를 아직 확정하지 않았습니다')
  })

  it('숨긴 레이어에서 잘릴 칸도 먼저 묻습니다', async () => {
    const { asset, target, touch } = await prop(false)
    const v1 = await touch.readVersion(1)
    const hidden = blankImage(32, 32)
    setPixel(hidden, 5, 2, DARK)
    const base = v1.document.layers[0]
    if (base.kind !== 'pixel') throw new Error('픽셀 레이어가 아닙니다.')
    const layer = { ...base, id: 'hidden', name: '숨김', visible: false, cels: { f1: { ...base.cels.f1, image: await asset.blobs.put(encodePng(hidden), 'png') } } }
    const draft = await touch.readDraft()
    await touch.replaceDraft({ ...v1.document, layers: [...v1.document.layers, layer] }, 'human', draft.origin!, draft)
    const v2 = await touch.commitVersion('human')
    const ask = await resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 0 }, 'both', v2.documentHash, false)
    expect(ask).toEqual({ kind: 'ask', cut: 1, to: { width: 32, height: 16 } })
  })

  it('옛 소품 요청과 마무리 검사에 남은 그림자 값은 무시한다', async () => {
    const { asset, target } = await prop()
    const path = join(asset.dir, 'kind-request.json')
    const request = await readKindRequest(asset)
    if (request?.settings.kind !== 'prop') throw new Error('소품 설정이 필요합니다.')
    expect(request.settings.prop).not.toHaveProperty('shadow')
    await writeJsonAtomic(path, { ...request, settings: { kind: 'prop', prop: { ...request.settings.prop, shadow: true } } })

    const finishStage = { ...target, stageId: '05-prop' }
    const stage = new StageStore<PixelDocument>(asset, finishStage.stageId)
    await saveStageArtifacts(await stageContext(finishStage), (await stage.readDraft()).document, { checks: [], proposals: [] })
    const [check] = await readdir(join(stage.dir, 'checks'))
    const checkPath = join(stage.dir, 'checks', check)
    const saved = await readJson(checkPath) as { propSettings: PropSettings }
    await writeJsonAtomic(checkPath, { ...saved, propSettings: { ...saved.propSettings, shadow: false } })

    expect((await readKindRequest(asset))?.settings).toEqual(request.settings)
    expect((await openStage(finishStage)).checks?.checks.find(({ id }) => id === 'finish-run')?.ok).toBe(true)
    expect(await readJson(path)).toMatchObject({ settings: { prop: { shadow: true } } })
  })

  it('두 번 바꿔 그림이 처음과 같아져도 요청 값이 다르면 옛 마무리 검사를 쓰지 않습니다', async () => {
    const { asset, target, seen } = await prop()
    const finishStage = { ...target, stageId: '05-prop' }
    const before = (await new StageStore<PixelDocument>(asset, '05-prop').readDraft()).document
    await saveStageArtifacts(await stageContext(finishStage), before, { checks: [], proposals: [] })
    const judged = async () => (await openStage(finishStage)).checks?.checks.find(({ id }) => id === 'finish-run')?.ok
    expect(await judged()).toBe(true)
    await resizePropCanvas(target, { cols: 2, rows: 2, heightAllowance: 1 }, 'both', seen, false)
    const middle = (await new StageStore<PixelDocument>(asset, '04-touch').readVersion(2)).documentHash
    await resizePropCanvas(target, { cols: 2, rows: 2, heightAllowance: 0 }, 'both', middle, false)
    const after = (await new StageStore<PixelDocument>(asset, '05-prop').readDraft()).document
    expect(documentHash(after)).toBe(documentHash(before))
    expect(await judged()).toBe(false)
  })
})
