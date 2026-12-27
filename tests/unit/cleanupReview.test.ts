import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { libraryPaths } from '../../src/core/library'
import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, confirmStage, createCharacter, openStage, pickCandidate, prepareStageRun } from '../../src/core/stages'
import { cleanupRecommendations, cleanupReviewStart, judgeCleanup } from '../../src/core/stages/cleanupReview'
import { versionRef } from '../../src/core/stages/state'
import { body, pixelDocument } from '../../src/core/stages/pictures'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import type { CleanupPlan, RunResult, RunStartRequest, RunTask } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageView } from '../../src/shared/stages'
import { RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const [DESIGN, PIXEL, CLEAN] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const worker = { type: 'app', job: 'script', name: '정리' } as const
const ai: RunTask = { kind: 'redo', redo: { kind: 'restart', reason: null }, cleanupAi: { account: null, model: 'fake-review', effort: null } }
const runners: Runner[] = []

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.stopAll('시험 끝')))
  vi.unstubAllEnvs()
})

const draftHash = (view: StageView): string => {
  if (!view.draft) throw new Error('작업본이 없습니다.')
  return view.draft.documentHash
}

async function setup(dots = 1, prepareDocument?: (asset: AssetHandle, document: PixelDocument) => Promise<void>) {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '톨', request: '소년', gameId: null })
  const target = (stageId: string): RunStartRequest['target'] => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const image = blankImage(48, 48)
  for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, RED)
  const design = encodePng(image)
  const [candidate] = await appendDesignCandidates(target(DESIGN), [{ bytes: design, runId: 'design-run', tool: 'codex' }])
  await confirmStage(target(DESIGN), draftHash(await pickCandidate(target(DESIGN), candidate.id)))
  for (let i = 0; i < dots; i++) setPixel(image, 3 + i % 7 * 6, 3 + Math.floor(i / 7) * 6, RED)
  const prepared = await prepareStageRun({ target: target(PIXEL), worker, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
  const document = pixelDocument(image.width, image.height, [RED], await asset.blobs.put(encodePng(image), 'png'))
  await prepareDocument?.(asset, document)
  await acceptPixelStage(prepared, { document, checks: [], proposals: [] }, 'pixel-run')
  const pixel = await confirmStage(target(PIXEL), draftHash(await openStage(target(PIXEL))))
  const clean = target(CLEAN)
  const callsFile = join(await tempDir(), 'calls.jsonl')
  await writeFile(callsFile, '')
  const fake = (mode = 'ok') => vi.stubEnv('FAKE_PLAN', JSON.stringify({ expectedModel: 'fake-review', expectedEffort: 'medium', cleanup: { mode, callsFile } }))
  fake()
  const mcpUrl = vi.fn(async () => { throw new Error('정리에는 MCP가 없어야 합니다.') })
  const calls = async () => (await readFile(callsFile, 'utf8')).trim().split('\n').filter(Boolean)
    .map((row) => JSON.parse(row) as { ids: string[]; images: string[] })
  const work = (runId: string) => join(libraryPaths.asset(clean.root, clean.assetId), 'runs', runId, 'work')
  return { asset, clean, pixel, fake, makeRunner: () => makeRunner(mcpUrl), calls, mcpUrl, work }
}

function makeRunner(mcpUrl: () => Promise<string>) {
  const runner = createRunner({
    bridge: stagesBridge(async () => ({ pythonPath }), () => {}), keys: new KeyRing(), mcpUrl,
    stopGraceMs: 20, toolPaths: { codex: resolve('tests/fixtures/fake-cli.mjs') }
  })
  runners.push(runner)
  return runner
}

for (const range of ['full', 'face'] as const) {
  it(`격자에 바로 그린 캐릭터(${range})는 정리에서 검사만 하고 같은 그림으로 확정한다`, async () => {
    const { root } = await tempLibrary()
    const composition = range === 'full' ? { range, face: 'visible' } as const : { range, face: 'visible', view: 'front' } as const
    const { asset } = await createCharacter(root, { name: '별', request: '별', gameId: null, composition })
    const image = blankImage(48, 48)
    for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, RED)
    setPixel(image, 3, 3, RED)
    const blob = await asset.blobs.put(encodePng(image), 'png')
    const picture = { ...blob, ext: 'png' as const, width: 48, height: 48, name: '별' }
    const document = pixelDocument(48, 48, [RED], blob)
    const design = new StageStore<PixelDocument>(asset, DESIGN)
    if (!await design.hasDraft()) await design.createDraft(document, 'human')
    const pin = versionRef(asset, await design.commitVersion('human', undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
      runId: 'grid', settingsHash: '', targetSize: { kind: 'character', width: 48, height: 48 },
      sourceKind: 'design', source: picture, result: picture, palette: [RED], drawn: true
    }))
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    await pixel.createDraft(document, 'human', { inputs: [pin], startedFrom: pin })
    const original = await pixel.commitVersion('human')
    const clean = { root, assetId: asset.meta.assetId, stageId: CLEAN }
    const runner = makeRunner(async () => { throw new Error('검사에 MCP가 필요하지 않습니다.') })
    const runId = await start(runner, clean)
    const { result, review } = await pending(runner, runId)
    expect(review.plan.candidates).toEqual([])
    expect(await accept(runner, runId, result)).toMatchObject({ ok: true })
    const view = await openStage(clean)
    expect(view.checks?.checks.length).toBeGreaterThan(0)
    expect(view.checks?.documentHash).toBe(original.documentHash)
    const confirmed = await confirmStage(clean, draftHash(view))
    expect(confirmed.versions[0].documentHash).toBe(original.documentHash)

    const redo = await start(runner, clean, {
      kind: 'redo', redo: { kind: 'painted', reason: '고른 점을 확인합니다.', cells: [{ x: 3, y: 3 }] }
    }, draftHash(confirmed))
    expect((await pending(runner, redo)).review.plan.candidates.map(c => c.cells)).toEqual(['3,3,1'])
  })
}

async function start(runner: Runner, target: RunStartRequest['target'], task: RunTask = { kind: 'stage' }, seenDraftHash: string | null = null) {
  const started = await runner.start({ target, worker, task, seenDraftHash })
  if (!started.ok) throw new Error(started.error)
  return started.run.runId
}

async function pending(runner: Runner, runId: string) {
  expect(await runner.settled(runId)).toMatchObject({ state: 'done', decision: 'waiting' })
  const result = await runner.result(runId)
  if (!result?.cleanupReview) throw new Error('정리 후보가 없습니다.')
  return { result, review: result.cleanupReview }
}

function accept(runner: Runner, runId: string, result: RunResult) {
  return runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], previewRevision: result.cleanupReview?.previewRevision })
}

it('인접한 두 자리 후보 번호를 안 겹치게 표시하고 확대 그림에도 같은 번호를 넣는다', async () => {
  const image = blankImage(64, 64)
  const hash = '0'.repeat(64)
  const plan: CleanupPlan = {
    schemaVersion: 1, width: 64, height: 64, palette: [RED], protected: '', manualGaps: '', outline: null,
    source: {
      inputPngHash: hash, inputSpecHash: hash, documentHash: hash, inputs: [], from: 'pinned',
      marked: null, dither: [], settings: { outline: null, skip: [] }
    },
    candidates: ['c10', 'c11'].map((id, i) => {
      const x = 62 + i
      setPixel(image, x, 63, RED)
      const cells = `${x},63,1`
      return { id, cells, options: [{ id: 'o1', rule: 'dots', cells, color: null, requiresOutline: false }] }
    })
  }
  const dir = await tempDir()
  await judgeCleanup(cleanupReviewStart(plan), image, dir, async () => JSON.stringify({
    decisions: plan.candidates.map(({ id }) => ({ id, choice: 'keep', reason: '장식으로 보입니다.' }))
  }))
  const [marked, crop10, crop11] = await Promise.all(['marked-0.png', 'c10-1-0.png', 'c11-1-0.png']
    .map(async (name) => decodePng(await readFile(join(dir, name)))))
  const x = 656, y = 624
  for (const [index, crop] of [crop10, crop11].entries()) {
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 26; col++) {
        expect(pixelAt(marked, x + col, y + index * 14 + row)).toBe(pixelAt(crop, col, row))
      }
    }
  }
  expect(pixelAt(marked, x, y + 12)).toBeNull()
  expect(pixelAt(crop10, 18, 1)).toBe('#ffffff')
  expect(pixelAt(crop11, 18, 1)).toBe('#20202a')
})

it('keeps a usable cleanup decision and identifies the discarded row', () => {
  const group = ['c1', 'c2'].map((id) => ({ id, cells: '1,1,1', options: [] }))
  const raw = JSON.stringify({ decisions: [
    { id: 'c1', choice: 'keep', reason: '장식입니다.' },
    { id: 'c2', choice: 'alternative', optionId: 'o9', reason: '바꿉니다.' }
  ] })
  expect(cleanupRecommendations(raw, group, false)).toMatchObject({
    recommendations: { c1: { optionId: null } }, warnings: [expect.stringContaining('c2')]
  })
})

describe.skipIf(!pythonPath)('W72 정리 실행', () => {
  it('칠한 곳의 수정안만 원래 레이어에 반영하고 나머지 그림을 보존한다', async () => {
    const coveredColor = '#006030'
    const { asset, clean, makeRunner } = await setup(0, async (asset, document) => {
      const pixels = blankImage(8, 3)
      setPixel(pixels, 0, 0, RED)
      setPixel(pixels, 6, 0, RED)
      setPixel(pixels, 7, 2, RED)
      const image = await asset.blobs.put(encodePng(pixels), 'png')
      const cel = { image, x: 3, y: 3, z: 3, dither: [{ x: 7, y: 2 }] }
      const covered = blankImage(1, 1)
      setPixel(covered, 0, 0, coveredColor)
      const underneath = { image: await asset.blobs.put(encodePng(covered), 'png'), x: 3, y: 3, z: -3 }
      document.palette.push(coveredColor)
      document.frames.push({ id: 'f2', durationMs: 140 })
      document.layers.push(
        { kind: 'pixel', id: 'dots', name: '점', visible: true, cels: { f1: cel, f2: cel } },
        { kind: 'pixel', id: 'under', name: '아래 그림', visible: true, cels: { f1: underneath } },
        { kind: 'pixel', id: 'hidden', name: '숨긴 그림', visible: false, cels: { f1: cel } },
        { kind: 'fx', id: 'fx.spark', name: 'fx.불꽃', visible: true, cels: { f1: cel } },
        { kind: 'reference', id: 'ref', name: '참고', visible: true, image, x: 1, y: 1, source: 'user' }
      )
    })
    const runner = makeRunner()
    const initial = await start(runner, clean)
    expect(await accept(runner, initial, (await pending(runner, initial)).result)).toMatchObject({ ok: true })
    const stage = new StageStore<PixelDocument>(asset, CLEAN)
    const before = (await stage.readDraft()).document
    const runId = await start(runner, clean, {
      kind: 'redo', redo: { kind: 'painted', reason: '고른 점을 확인합니다.', cells: [{ x: 3, y: 3 }] }
    }, draftHash(await openStage(clean)))
    const { review } = await pending(runner, runId)
    expect(review.plan.candidates.map(({ cells }) => cells)).toEqual(['3,3,1'])
    const [candidate] = review.plan.candidates
    const change = await runner.previewCleanup({ runId, previewRevision: 0, overrides: { options: { [candidate.id]: candidate.options[0].id } } })
    if (!change.ok) throw new Error(change.error)
    expect(await accept(runner, runId, change.result)).toMatchObject({ ok: true })

    const after = (await stage.readDraft()).document
    const [oldLayer, newLayer] = [before, after].map(({ layers }) => layers[1])
    if (oldLayer?.kind !== 'pixel' || newLayer?.kind !== 'pixel') throw new Error('원래 점 레이어가 없습니다.')
    const expected = decodePng(await asset.blobs.get(oldLayer.cels.f1.image))
    setPixel(expected, 0, 0, null)
    expect(decodePng(await asset.blobs.get(newLayer.cels.f1.image))).toEqual(expected)
    expect(pixelAt(await body(asset, after), 3, 3)).toBe(coveredColor)
    oldLayer.cels.f1.image = newLayer.cels.f1.image
    expect(after).toEqual(before)
  }, 30_000)

  it('기본 실행은 원본을 보존하고 최신 미리보기만 반영하며 이전 결과도 그대로 읽는다', async () => {
    const { clean, pixel, calls, makeRunner, work } = await setup()
    const runner = makeRunner()
    const runId = await start(runner, clean)
    const { result, review } = await pending(runner, runId)
    expect(await calls()).toEqual([])
    expect(review.ai.status).toBe('notRequested')
    expect(result.aiHash).toBe(pixel.versions[0].documentHash)
    expect(result.cleaned?.dots).toBe(0)
    const { id, options } = review.plan.candidates.find(({ options }) => options[0].rule === 'dots')!
    const changed = await runner.previewCleanup({ runId, previewRevision: 0, overrides: { options: { [id]: options[0].id } } })
    if (!changed.ok) throw new Error(changed.error)
    expect(changed.result.cleanedCells?.dots).toBe('3,3,1')
    expect((await openStage(clean)).draft ?? null).toBeNull()
    const invalid = await runner.previewCleanup({ runId, previewRevision: 1, overrides: { options: { [id]: 'o999' } } })
    expect(invalid.ok).toBe(false)
    expect((await runner.result(runId))?.aiHash).toBe(changed.result.aiHash)
    const undo = await runner.previewCleanup({ runId, previewRevision: 1, overrides: { options: {} } })
    if (!undo.ok) throw new Error(undo.error)
    expect(undo.result.aiHash).toBe(result.aiHash)
    expect(await accept(runner, runId, result)).toMatchObject({ ok: false })
    const input = join(work(runId), 'input.png')
    const original = await readFile(input)
    await writeFile(input, '다른 원본')
    expect(await accept(runner, runId, undo.result)).toMatchObject({ ok: false, error: expect.stringContaining('원본') })
    await writeFile(input, original)
    const reopened = makeRunner()
    await reopened.assetRuns(clean.root, clean.assetId)
    expect((await reopened.result(runId))?.cleanupReview?.previewRevision).toBe(2)
    expect(await accept(reopened, runId, undo.result)).toMatchObject({ ok: true })
    expect(draftHash(await openStage(clean))).toBe(pixel.versions[0].documentHash)
    expect((await confirmStage(clean, draftHash(await openStage(clean)))).versions[0].documentHash).toBe(pixel.versions[0].documentHash)

    const resultFile = join(work(runId), 'result.json')
    const legacy = JSON.parse(await readFile(resultFile, 'utf8'))
    delete legacy.cleanupReview
    legacy.cleanedCells = { dots: [{ x: 3, y: 3 }] }
    const bytes = JSON.stringify(legacy)
    await writeFile(resultFile, bytes)
    const legacyRunner = makeRunner()
    await legacyRunner.assetRuns(clean.root, clean.assetId)
    expect((await legacyRunner.result(runId))?.cleanedCells).toEqual(legacy.cleanedCells)
    expect(await readFile(resultFile, 'utf8')).toBe(bytes)
  }, 30_000)

  it('명시적으로 요청하면 그림과 묶음을 보내고 선택한 수정안만 받는다', async () => {
    const { clean, calls, makeRunner, mcpUrl } = await setup(15)
    const runner = makeRunner()
    const prior = await start(runner, clean)
    await pending(runner, prior)
    const runId = await start(runner, clean, ai)
    expect(runner.get(prior)?.decision).toBe('discarded')
    const { result, review } = await pending(runner, runId)
    expect(mcpUrl).not.toHaveBeenCalled()
    const groups = (await calls()).filter(({ ids }) => ids.length)
    expect(groups.map(({ ids }) => ids.length)).toEqual([12, 3])
    expect(groups[0].images.some((file) => file.endsWith('/reference.png'))).toBe(true)
    expect(groups[0].images.some((file) => file.endsWith('/marked-0.png'))).toBe(true)
    expect(review.plan.source.reference).toMatchObject({ stageId: DESIGN, version: 1 })
    expect(review.ai).toMatchObject({ requested: true, status: 'completed', model: 'fake-review' })
    expect(Object.keys(review.ai.recommendations)).toHaveLength(15)
    expect(Object.values(review.ai.recommendations)[0].reason).toBe('몸에서 떨어진 점입니다.')
    expect(result.cleaned?.dots).toBe(15)
    const id = Object.keys(review.selection.options)[0]
    const edit = await runner.previewCleanup({ runId, previewRevision: 0, overrides: { options: { [id]: null } } })
    if (!edit.ok) throw new Error(edit.error)
    expect(edit.result.cleaned?.dots).toBe(14)
    expect(await accept(runner, runId, edit.result)).toMatchObject({ ok: true })
    expect((await runner.result(runId))?.cleaned?.dots).toBe(14)
  }, 30_000)

  it('누락·중복·없는 대안·뒤 묶음 실패가 있어도 유효한 추천을 남긴다', async () => {
    const { clean, fake, makeRunner, calls } = await setup(15)
    const runner = makeRunner()
    for (const mode of ['missing', 'duplicate', 'badOption', 'failLater']) {
      fake(mode)
      const runId = await start(runner, clean, ai)
      const { result, review } = await pending(runner, runId)
      expect(review.ai).toMatchObject({ requested: true, status: 'completed', warnings: expect.any(Array) })
      expect(review.ai.warnings?.length).toBeGreaterThan(0)
      expect(Object.keys(review.ai.recommendations).length).toBeGreaterThan(0)
      expect(result.cleaned?.dots).toBeGreaterThan(0)
    }
    expect((await calls()).filter(({ ids }) => ids.length).map(({ ids }) => ids.length)).toEqual([12, 3, 12, 3, 12, 3, 12, 3])
    expect((await openStage(clean)).draft ?? null).toBeNull()
  }, 30_000)

  it('후보가 없으면 명시 요청도 Codex를 띄우지 않는다', async () => {
    const { clean, calls, makeRunner } = await setup(0)
    const runner = makeRunner()
    const { review } = await pending(runner, await start(runner, clean, ai))
    expect(review.ai.status).toBe('noCandidates')
    expect(await calls()).toEqual([])
  }, 30_000)

  it('Codex를 기다릴 때 취소하면 정리 작업본을 만들지 않는다', async () => {
    const { clean, calls, fake, makeRunner } = await setup()
    fake('wait')
    const runner = makeRunner()
    const runId = await start(runner, clean, ai)
    await vi.waitFor(async () => expect((await calls()).some(({ ids }) => ids.length > 0)).toBe(true), { timeout: 12_000 })
    expect(await runner.cancel(runId)).toMatchObject({ ok: true, run: { state: 'canceled' } })
    expect(await runner.result(runId)).toBeNull()
    expect((await openStage(clean)).draft ?? null).toBeNull()
  }, 30_000)
})
