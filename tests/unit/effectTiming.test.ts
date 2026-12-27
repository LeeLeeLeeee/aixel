import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareEffectWorkspace, setCutDurations, setEffectCutMark, shrinkEffectCuts } from '../../src/core/effectFrames'
import { prepareKindStageCli } from '../../src/core/kinds/draw'
import { effectCutChanges, effectCutCountChanges, extendEffectCuts, protectEffectCuts } from '../../src/core/kinds/effectBetween'
import { lockedTimes, parseTiming } from '../../src/core/kinds/effectTiming'
import { effectPlacementPrompt } from '../../src/core/kinds/firstDraw'
import { cutAt, sceneFoot } from '../../src/renderer/effects/previewScene'
import { hitOffset } from '../../src/shared/effectStage'
import { effectAnchor } from '../../src/shared/kinds'
import { registerBuiltinMethods } from '../../src/core/methods'
import { designInputs } from '../../src/core/methods/paint/runDesign'
import { defaultPaintLayout, paintFitDefaults } from '../../src/core/methods/paint/script'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareStageRun, acceptFreshDocument } from '../../src/core/stages/runs'
import { requirePrereqs } from '../testPrereqs'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

requirePrereqs('python')

const proposal = { durations: [40, 30, 30, 120, 80, 120], peak: 4, reasons: ['모임', '터짐', '흩어짐'] }

it('시간 제안은 컷별 한도와 합계, 개수, 정점, 잠금 중 하나라도 어기면 전체를 버린다', () => {
  const read = (value: unknown) => parseTiming(value, 6, new Map())
  expect(read(proposal)).toEqual(proposal)
  expect(read({ ...proposal, peak: null })).toBeTruthy()
  for (const durations of [[19, 30, 30, 120, 80, 120], [501, 30, 30, 120, 80, 120], Array(6).fill(400), [60]]) {
    expect(read({ ...proposal, durations })).toBeNull()
  }
  expect(read({ ...proposal, peak: 7 })).toBeNull()
  expect(parseTiming(proposal, 6, new Map([[0, 100]]))).toBeNull()
})

it('직접 잠근 800ms는 한도와 합계에서 빼되 제안으로 바꿀 수 없다', () => {
  const read = (first: number, second: number) => parseTiming({
    ...proposal, durations: [first, second, 400, 400, 400, 400]
  }, 6, new Map([[0, 800]]))
  expect(read(800, 400)?.durations[0]).toBe(800)
  expect(read(801, 400)).toBeNull()
  expect(read(800, 401)).toBeNull()
})

async function newDraft() {
  registerBuiltinMethods()
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '별', request: '별이 터져 흩어진다', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 6, durationMs: 100, loop: false, suggestTiming: true, placement: 'rise' } } })
  const image = blankImage(16, 16)
  setPixel(image, 7, 7, RED)
  const first = new StageStore<PixelDocument>(asset, '02-pixel')
  await first.createDraft(pixelDocument(16, 16, [DARK, RED], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await first.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: '04-frames' }
  const stage = new StageStore<PixelDocument>(asset, target.stageId)
  await prepareEffectWorkspace(target)
  return { asset, stage, target }
}

it('자동으로 잠근 첫 그림을 지키며 추가 컷을 받고 빈 컷을 줄였다 다시 늘린다', async () => {
  const { asset, stage, target } = await newDraft()
  const read = async () => (await stage.readDraft()).document
  const first = (await read()).frames[0].id
  const add = async () => {
    const base = await read()
    const id = randomUUID()
    const extended = extendEffectCuts(base, [id])
    const candidate = structuredClone(extended)
    for (const layer of candidate.layers) {
      if (layer.kind === 'pixel' && layer.cels[first]) layer.cels[id] = layer.cels[first]
    }
    const drawings = await effectCutChanges(asset, extended, candidate, [id])
    await stage.saveEdit({ author: 'run:test', reason: '추가 컷 받기', baseHash: documentHash(base),
      changes: [...effectCutCountChanges(base, extended), ...drawings] })
    expect(await read()).toEqual(candidate)
  }
  await add()
  expect((await read()).frames).toHaveLength(7)
  await stage.undoEdit() // 그린 컷은 지울 수 없어 후보를 받기 전으로 돌아간다.
  await shrinkEffectCuts(target, 4, documentHash(await read()))
  expect((await read()).frames).toHaveLength(4)
  await add()
  const after = await read()
  expect(after.frames).toHaveLength(5)
  expect(after.effectCuts?.[first]?.pictureOnly).toBe(true)
})

it('첫 그림은 자동 잠금 상태로 시간만 받으며 직접 잠그면 시간도 유지한다', async () => {
  const { stage, target } = await newDraft()
  const draft = (await stage.readDraft()).document
  const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }
  const prepared = await prepareStageRun({ target, worker, seenDraftHash: documentHash(draft),
    task: { kind: 'redo', redo: { kind: 'restart', reason: '별을 그려 주세요.' } } }, { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON })
  const folder = await tempDir()
  await prepareKindStageCli(prepared, folder)
  const prompt = await readFile(join(folder, 'prompt.txt'), 'utf8')
  expect(prompt).toContain('바닥에서 솟음')
  expect(prompt).not.toMatch(/100ms|600ms/)
  expect(prompt).toContain('첫 컷 시간도 자유롭게')
  const candidate = { ...draft, frames: draft.frames.map((frame, i) => ({ ...frame, durationMs: proposal.durations[i] })) }
  expect(protectEffectCuts(draft, { ...candidate, layers: [] }).blockedWhy).toBeTruthy()
  await acceptFreshDocument(prepared, candidate, 'test')
  const saved = (await stage.readDraft()).document
  expect(saved.frames.map(frame => frame.durationMs)).toEqual(proposal.durations)
  const id = saved.frames[0].id
  await setCutDurations(target, { [id]: 80 }, documentHash(saved))
  await setEffectCutMark(target, id, 'locked', false, documentHash((await stage.readDraft()).document))
  await setEffectCutMark(target, id, 'locked', true, documentHash((await stage.readDraft()).document))
  const locked = (await stage.readDraft()).document
  await expect(setCutDurations(target, { [id]: 90 }, documentHash(locked))).rejects.toThrow('잠긴 컷의 시간')
  expect(lockedTimes(locked).get(0)).toBe(80)
  expect(protectEffectCuts(locked, draft).document.frames[0].durationMs).toBe(80)
})

it('이펙트 자리와 시점에 맞춰 첫 컷 지시와 기준점을 정한다', () => {
  for (const [view, shape, y] of [['side', '납작', 24], ['top-down', '위에서 본 원', 12], ['quarter', '가로가 세로의 두 배', 12]] as const) {
    expect(effectPlacementPrompt('ground', view)).toContain(shape)
    expect(effectAnchor(32, 24, 'ground', view)).toEqual({ x: 16, y })
    expect(effectAnchor(32, 24, 'rise', view)).toEqual({ x: 16, y: 24 })
    expect(effectAnchor(32, 24, 'hit', view)).toEqual({ x: 16, y: 12 })
  }
  expect(effectPlacementPrompt()).toBe('')
  expect(effectAnchor(32, 24)).toEqual({ x: 16, y: 12 })
})

it('2D 그림도 고른 자리로 요청하고 가로로 긴 그림을 바닥에 맞춘다', async () => {
  registerBuiltinMethods()
  const { root } = await tempLibrary()
  const effect = { frameWidth: 64, frameHeight: 48, frameCount: 1, durationMs: 100, loop: false }
  const settings = { kind: 'effect' as const, effect: { ...effect, placement: 'rise' as const } }
  const { asset } = await createKindAsset({ root, name: '번개', request: '번개가 솟는다', gameId: null, method: 'paint', settings, viewpoint: 'side' })
  const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const ctx = { blobs: asset.blobs, stage: { asset, id: target.stageId } }
  const { prompt } = await designInputs({
    ...ctx, directory: await tempDir(), resourceRoot: process.cwd(), inputs: [],
    run: { runId: 'r', target, worker: { type: 'app', job: 'script', name: '' }, baseHash: null }
  }, { kind: 'paint-design', count: 1, fromCandidate: null, reason: null })
  expect(prompt).toContain('바닥에서 솟음')
  const image = blankImage(64, 48)
  setPixel(image, 4, 3, RED)
  setPixel(image, 15, 3, RED)
  const fit = await paintFitDefaults(await paintDocumentFromPng(encodePng(image), asset.blobs), ctx)
  const bottom = { kind: 'effect', anchor: { x: 32, y: 48 } }
  const center = { kind: 'effect', anchor: { x: 32, y: 24 } }
  expect(fit.layout).toEqual(bottom)
  expect(fit.destination.y + fit.destination.height).toBe(48)
  const ground = { ...settings, effect: { ...effect, placement: 'ground' as const } }
  expect(defaultPaintLayout(ground, fit.canvas, 'side')).toEqual(bottom)
  expect(defaultPaintLayout(ground, fit.canvas, 'quarter')).toEqual(center)
  expect(defaultPaintLayout({ kind: 'effect', effect }, fit.canvas, 'side')).toEqual(center)
})

it('동작이 더 길어도 이펙트만 되풀이하고 맞은 자리에서 발까지의 높이를 반영한다', () => {
  const durations = Array(6).fill(100)
  expect(cutAt(durations, -1, 'loop')).toBeNull()
  expect(cutAt(durations, 600, 'loop')).toBe(0)
  expect(cutAt(durations, 1300, 'loop')).toBe(1)
  expect(cutAt(durations, 600, 'once')).toBeNull()
  const point = { x: 20, y: 24 }
  expect(sceneFoot(point, 64, true, hitOffset(null, 40), false)).toEqual({ anchor: { x: 20, y: 46 }, heroX: 20 })
  expect(sceneFoot(point, 64, true, hitOffset({ heightCells: 60 }, 40), true)).toEqual({ anchor: { x: 20, y: 57 }, heroX: 44 })
})
