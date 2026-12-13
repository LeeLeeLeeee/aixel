import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { libraryPaths } from '../../src/core/library'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { acceptPixelStage, appendDesignCandidates, confirmStage, createCharacter, openStage, pickCandidate, prepareStageRun } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import type { RunResult, RunStartRequest, RunTask } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageView } from '../../src/shared/stages'
import { RED, tempDir, tempLibrary } from './helpers'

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

async function setup(dots = 1) {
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
  await acceptPixelStage(prepared, { document, checks: [], proposals: [] }, 'pixel-run')
  const pixel = await confirmStage(target(PIXEL), draftHash(await openStage(target(PIXEL))))
  const clean = target(CLEAN)
  const callsFile = join(await tempDir(), 'calls.jsonl')
  await writeFile(callsFile, '')
  const fake = (mode = 'ok') => vi.stubEnv('FAKE_PLAN', JSON.stringify({ expectedModel: 'fake-review', cleanup: { mode, callsFile } }))
  fake()
  const mcpUrl = vi.fn(async () => { throw new Error('정리에는 MCP가 없어야 합니다.') })
  const makeRunner = () => {
    const runner = createRunner({
      bridge: stagesBridge(async () => ({ pythonPath }), () => {}), keys: new KeyRing(), mcpUrl,
      stopGraceMs: 20, toolPaths: { codex: resolve('tests/fixtures/fake-cli.mjs') }
    })
    runners.push(runner)
    return runner
  }
  const calls = async () => (await readFile(callsFile, 'utf8')).trim().split('\n').filter(Boolean)
    .map((row) => JSON.parse(row) as { ids: string[]; images: string[] })
  const work = (runId: string) => join(libraryPaths.asset(clean.root, clean.assetId), 'runs', runId, 'work')
  return { clean, pixel, fake, makeRunner, calls, mcpUrl, work }
}

async function start(runner: Runner, target: RunStartRequest['target'], task: RunTask = { kind: 'stage' }) {
  const started = await runner.start({ target, worker, task, seenDraftHash: null })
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

describe.skipIf(!pythonPath)('W72 정리 실행', () => {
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

  it('누락·중복·없는 대안·뒤 묶음 실패는 추천 전체를 보류한다', async () => {
    const { clean, pixel, fake, makeRunner, calls } = await setup(15)
    const runner = makeRunner()
    for (const mode of ['missing', 'duplicate', 'badOption', 'failLater']) {
      fake(mode)
      const runId = await start(runner, clean, ai)
      const { result, review } = await pending(runner, runId)
      expect(review.ai).toMatchObject({ requested: true, status: 'unavailable', outline: null, recommendations: {} })
      expect(review.selection.options).toEqual({})
      expect(result.aiHash).toBe(pixel.versions[0].documentHash)
    }
    expect((await calls()).filter(({ ids }) => ids.length).map(({ ids }) => ids.length)).toEqual([12, 12, 12, 12, 3])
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
