import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { prepareEffectWorkspace, setCutDurations } from '../../src/core/effectFrames'
import { writeJsonAtomic } from '../../src/core/fsx'
import { extendEffectCuts } from '../../src/core/kinds/effectBetween'
import { framePng } from '../../src/core/kinds/run'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, openStage, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { EFFECT_FRAMES_STAGE, ITEM_FINISH_STAGE } from '../../src/shared/kinds'
import type { RunStartRequest, RunWorker } from '../../src/shared/runs'
import { toStageScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, pythonPath, workDir } from './w74Tasks'
import { currentStage, openStage as showStage, openRedo } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const cli: RunWorker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const item = { kind: 'item', item: { size: 16, held: false, madeFor: null } } as const
const blue = '#0044cc'

function picture(size: number) {
  const image = blankImage(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(image, x, y, blue)
  return encodePng(image)
}

function materialPattern(size: number) {
  const image = blankImage(size, size)
  const colors = [blue, '#003399', '#2266dd']
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(image, x, y, colors[(Math.floor(x / 4) + Math.floor(y / 4)) % 3])
  return image
}

async function start(page: Page, request: RunStartRequest) {
  const started = await page.evaluate((request) => window.aixelRuns.startRun(request), request)
  if (!started.ok) throw new Error(started.error)
  return started.run
}

async function state(page: Page, run: Awaited<ReturnType<typeof start>>) {
  return page.evaluate(async ({ root, assetId, runId }) => (await window.aixelRuns.assetRuns(root, assetId))
    .find((run) => run.runId === runId), { ...run.target, runId: run.runId })
}

async function take(page: Page, runId: string) {
  return page.evaluate(async (runId) => {
    const reply = await window.aixelRuns.runResult(runId)
    if (!reply.ok || !reply.result) throw new Error('결과가 없습니다.')
    const { aiHash, draftHash } = reply.result
    return window.aixelRuns.acceptRun({ runId, aiHash, draftHash, picks: [] })
  }, runId)
}

test.beforeEach(() => registerBuiltinMethods())

test('전체 이펙트 후보를 새 화면에서 비교하고 받으며, 바뀐 작업본은 보존한다', async () => {
  test.skip(!pythonPath, '이펙트 컷에 Python이 필요합니다.')
  const fixture = await prepareTaskFixture('전체 컷')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '불씨', request: '번지는 불씨', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 4, durationMs: 120, loop: true } } })
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, blue)
    await first.createDraft(pixelDocument(16, 16, [blue], await asset.blobs.put(encodePng(image), 'png')), 'human')
    await first.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    const fake = await prepareFakeAi(workDir(fixture))
    const codex = join(workDir(fixture), 'bin', 'codex')
    const pixelCodex = await readFile(codex, 'utf8')
    const cutsCodex = [
      '#!/bin/sh',
      'set -e',
      'mkdir -p out',
      '"$AIXEL_TEST_PYTHON" - <<\'PYTHON\'',
      'import json',
      'from pathlib import Path',
      'from PIL import Image',
      '# The first new cut is left out: it comes back blank.',
      'for cut in json.loads(Path("job.json").read_text())["cuts"][1:]:',
      '    Image.open("base.png").save(f"out/cut-{cut[\'number\']}.png")',
      'PYTHON',
      'printf \'%s\\n\' \'{"type":"turn.completed"}\''
    ].join('\n') + '\n'
    await writeFile(codex, cutsCodex)
    app = await launchTaskApp(fixture.userData, root, fake.env, { agyDraw: false })
    const page = await openPage(app)
    const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
    const initial = (await prepareEffectWorkspace(target)).draft!
    const restart = (hash: string) => start(page, { target, worker: cli, seenDraftHash: hash, task: { kind: 'redo', redo: { kind: 'restart', reason: null } } })
    const stale = await restart(initial.documentHash)
    await expect.poll(() => state(page, stale), { timeout: 15_000 }).toMatchObject({ state: 'done', decision: 'waiting' })
    const existing = (await frames.readDraft()).document
    const changed = (await setCutDurations(target, { [existing.frames[0].id]: 180 }, initial.documentHash)).draft!
    await button(page, '불씨').click()
    const classicFrames = page.locator('.strip-box[title="프레임"]')
    await expect(page.locator('.ws').or(classicFrames).first()).toBeVisible()
    if (await classicFrames.isVisible()) await classicFrames.click()
    await expect(page.locator('.ws-state')).toHaveText('검사에서 멈춤')
    await expect(page.locator('.ws-next')).toHaveText('고치기')
    await button(page, '버리기').click()
    await expect.poll(() => state(page, stale)).toMatchObject({ decision: 'discarded' })
    expect(documentHash((await frames.readDraft()).document)).toBe(changed.documentHash)

    await button(page, '전체 컷 요청').click()
    const request = page.getByRole('dialog', { name: '전체 컷 요청' })
    await expect(request).toBeVisible()
    await request.getByRole('button', { name: '그리기 요청' }).click()
    await expect(page.locator('.ws-state')).toHaveText('결과 받기 전')
    const candidates = page.locator('.wt-cut').filter({ hasText: '후보' })
    await expect(candidates).toHaveCount(2)
    await candidates.first().click()
    await expect(page.getByRole('slider', { name: '후보와 작업본 비교' })).toBeVisible()
    await expect(page.locator('.ws-next')).toHaveText('받기')
    const generated = () => page.evaluate(({ root, assetId, stageId }) => window.aixelRuns.assetRuns(root, assetId)
      .then((runs) => runs.find((run) => run.target.stageId === stageId)), target)
    await button(page, '받기').click()
    await expect.poll(generated).toMatchObject({ state: 'done', decision: 'accepted', task: { kind: 'redo', redo: { kind: 'restart' } } })
    await expect(candidates).toHaveCount(0)
    const acceptedDraft = (await frames.readDraft()).document
    expect(acceptedDraft.frames).toHaveLength(4)
    expect(acceptedDraft.frames[0].durationMs).toBe(180)
    expect(acceptedDraft.effectCuts?.[acceptedDraft.frames[0].id]).toEqual({ key: true, locked: true })

    const secondId = acceptedDraft.frames[1].id
    await fake.setPlan({ frame: secondId, edits: [[{ x: 6, y: 7, before: null, after: blue }]] })
    await writeFile(codex, pixelCodex)
    await toStageScreen(page)
    await openRedo(page)
    await page.getByRole('tab', { name: '이유만 적고 다시' }).click()
    await page.locator('.run-choice .run-pick select').first().selectOption('codex')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('둘째 컷에 불씨를 더 그려 주세요.')
    await button(page, 'Codex에 다시 요청').click()
    await expect.poll(generated).toMatchObject({ state: 'done', decision: 'waiting', task: { kind: 'redo', redo: { kind: 'reason' } } })
    await button(page, '프레임 작업 화면 열기').click()
    await expect(page.locator('.ws-state')).toHaveText('결과 받기 전')
    await expect(candidates).toHaveCount(1)
    await expect(candidates.first()).toContainText('컷 2')
    await candidates.first().click()
    await expect(page.getByRole('slider', { name: '후보와 작업본 비교' })).toBeVisible()
    await expect(page.locator('.ws-next')).toHaveText('받기')
    await button(page, '받기').click()
    await expect.poll(generated).toMatchObject({ state: 'done', decision: 'accepted', task: { kind: 'redo', redo: { kind: 'reason' } } })
    await expect(candidates).toHaveCount(0)
    const edited = (await frames.readDraft()).document
    expect(pixelAt(decodePng(await framePng(asset, edited, secondId, true)), 6, 7)).toBe(blue)
    const cuts = page.locator('.wt-cut')
    await cuts.nth(1).click()
    await button(page, '잠금').click()
    await expect(button(page, '잠금 해제')).toBeVisible()
    const secondLocked = documentHash((await frames.readDraft()).document)
    await fake.setPlan({ frame: secondId, edits: [[{ x: 5, y: 7, before: null, after: blue }]] })
    const lockedReason = await start(page, { target, worker: cli, seenDraftHash: secondLocked,
      task: { kind: 'redo', redo: { kind: 'reason', reason: '잠긴 둘째 컷에 불씨를 보탭니다.' } } })
    await expect(page.locator('.ws-state')).toHaveText('검사에서 멈춤')
    await expect(page.locator('.ws-note')).toContainText('잠긴 컷 2')
    expect(await take(page, lockedReason.runId)).toMatchObject({ ok: false, error: expect.stringContaining('잠긴 컷 2') })
    expect(documentHash((await frames.readDraft()).document)).toBe(secondLocked)
    await button(page, '버리기').click()
    await expect.poll(() => state(page, lockedReason)).toMatchObject({ decision: 'discarded' })
    await button(page, '잠금 해제').click()
    await expect(button(page, '잠금')).toBeVisible()

    await writeFile(codex, '#!/bin/sh\nexit 1\n')
    const failedStage = await start(page, { target, worker: cli, seenDraftHash: null, task: { kind: 'stage' } })
    await expect.poll(() => state(page, failedStage)).toMatchObject({ state: 'failed' })
    const existingFour = await frames.readDraft()
    const removedIds = [randomUUID(), randomUUID()]
    const six = extendEffectCuts(structuredClone(existingFour.document), removedIds)
    const layer = six.layers.find((layer) => layer.kind === 'pixel')
    if (!layer || layer.kind !== 'pixel') throw new Error('이펙트 그림 레이어가 없습니다.')
    const firstCel = layer.cels[six.frames[0].id]
    for (const id of [six.frames[1].id, ...removedIds]) layer.cels[id] = { ...firstCel }
    for (const id of removedIds) six.effectCuts![id] = { key: true, locked: true }
    await frames.replaceDraft(six, 'human', existingFour.origin!, existingFour)
    await writeFile(codex, cutsCodex)
    const stageRetry = await page.evaluate((runId) => window.aixelRuns.retryRun(runId), failedStage.runId)
    expect(stageRetry).toMatchObject({ ok: true, run: { task: { kind: 'stage' } } })
    if (!stageRetry.ok) throw new Error(stageRetry.error)
    await expect(page.locator('.ws-state')).toHaveText('검사에서 멈춤')
    await expect(page.locator('.ws-note')).toContainText('잠긴 컷 5, 6')
    expect(await take(page, stageRetry.run.runId)).toMatchObject({ ok: false, error: expect.stringContaining('잠긴 컷 5, 6') })
    expect(documentHash((await frames.readDraft()).document)).toBe(documentHash(six))
    await button(page, '버리기').click()
    await expect.poll(generated).toMatchObject({ runId: stageRetry.run.runId, decision: 'discarded' })

    const locked = await restart(documentHash(six))
    await expect.poll(() => state(page, locked), { timeout: 15_000 }).toMatchObject({ state: 'done', decision: 'waiting' })
    await expect(cuts.filter({ hasText: /컷 [56] · 삭제 예정/ })).toHaveCount(2)
    await expect(candidates).toHaveCount(1)
    await expect(cuts.nth(1)).toHaveAttribute('title', /빈 후보/)
    await cuts.nth(1).click()
    const wipe = page.getByRole('slider', { name: '후보와 작업본 비교' })
    await wipe.fill('100')
    await expect(page.getByRole('img', { name: '작업본', exact: true }).locator('..'))
      .toHaveCSS('clip-path', 'inset(0px 0px 0px 100%)')
    await expect(page.locator('.ws-state')).toHaveText('검사에서 멈춤')
    await expect(page.locator('.ws-note')).toContainText('잠긴 컷 5, 6')
    expect(await take(page, locked.runId)).toMatchObject({ ok: false, error: expect.stringContaining('잠긴 컷 5, 6') })
    expect(documentHash((await frames.readDraft()).document)).toBe(documentHash(six))
    await button(page, '버리기').click()
    await expect.poll(() => state(page, locked)).toMatchObject({ decision: 'discarded' })
    for (const index of [4, 5]) {
      await cuts.nth(index).click()
      await button(page, '잠금 해제').click()
      await expect(button(page, '잠금')).toBeVisible()
    }
    const unlocked = await restart(documentHash((await frames.readDraft()).document))
    await expect(page.locator('.ws-state')).toHaveText('결과 받기 전')
    await button(page, '받기').click()
    await expect.poll(() => state(page, unlocked)).toMatchObject({ decision: 'accepted' })
    await expect(cuts).toHaveCount(4)
    const beforeInputChange = documentHash((await frames.readDraft()).document)
    const oldInput = await restart(beforeInputChange)
    await expect.poll(() => state(page, oldInput), { timeout: 15_000 }).toMatchObject({ state: 'done', decision: 'waiting' })
    const firstDraft = await first.readDraft()
    await first.replaceDraft({ ...firstDraft.document, palette: [blue, '#ffffff'] }, 'human',
      firstDraft.origin ?? { inputs: [], startedFrom: null }, firstDraft)
    await first.commitVersion('human')
    const blocked = await page.evaluate((runId) => window.aixelRuns.runResult(runId), oldInput.runId)
    expect(blocked).toMatchObject({ ok: true, result: { effectDrawing: { blockedWhy: expect.stringContaining('앞 판이 바뀌었습니다') } } })
    if (!blocked.ok || !blocked.result) throw new Error('전체 컷 후보를 읽지 못했습니다.')
    const { aiHash, draftHash } = blocked.result
    const refused = await page.evaluate((request) => window.aixelRuns.acceptRun(request), { runId: oldInput.runId, aiHash, draftHash, picks: [] })
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('앞 판이 바뀌었습니다') })
    expect(documentHash((await frames.readDraft()).document)).toBe(beforeInputChange)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('이펙트 프레임은 최근 재요청만 보여 주고 실패하거나 취소한 요청을 다시 보낸다', async () => {
  const fixture = await prepareTaskFixture('이펙트 최근 요청')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '파편', request: '흩어지는 파편', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 120, loop: true } } })
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, blue)
    await first.createDraft(pixelDocument(16, 16, [blue], await asset.blobs.put(encodePng(image), 'png')), 'human')
    await first.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    await prepareEffectWorkspace(target)
    const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
    const { document } = await frames.readDraft()
    const secondId = document.frames[1].id
    const seenDraftHash = documentHash(document)

    const fake = await prepareFakeAi(workDir(fixture))
    await fake.setPlan({ frame: secondId, edits: [[{ x: 5, y: 7, before: null, after: blue }]] })
    app = await launchTaskApp(fixture.userData, root, fake.env, { agyDraw: false })
    const page = await openPage(app)
    const request = (reason: string) => ({ target, worker: cli, seenDraftHash, task: { kind: 'redo', redo: { kind: 'reason', reason } } }) as const
    const latest = () => page.evaluate(({ root, assetId, stageId }) => window.aixelRuns.assetRuns(root, assetId)
      .then((runs) => runs.find((run) => run.target.stageId === stageId)), target)
    const older = await start(page, request('앞선 요청'))
    await expect.poll(() => state(page, older)).toMatchObject({ state: 'done', decision: 'waiting' })
    await button(page, '파편').click()
    const classicFrames = page.locator('.strip-box[title="프레임"]')
    await expect(page.locator('.ws').or(classicFrames).first()).toBeVisible()
    if (await classicFrames.isVisible()) await classicFrames.click()
    const status = page.locator('.ws-state')
    const candidates = page.locator('.wt-cut').filter({ hasText: '후보' })
    await expect(status).toHaveText('결과 받기 전')
    await expect(candidates).toHaveCount(1)

    const newer = request('뒤 요청의 이유를 그대로 보냅니다.')
    await fake.setPlan({ edits: [], exitCode: 1, noEnd: true })
    const failed = await start(page, newer)
    await expect(status).toHaveText('실행 실패')
    await expect(candidates).toHaveCount(0)
    await expect(page.locator('.ws-next')).toHaveText('다시 요청')
    expect(await take(page, older.runId)).toMatchObject({ ok: false, error: expect.stringContaining('더 최근 요청') })

    await fake.setPlan({ edits: [], waitBeforeOutputMs: 15_000 })
    await button(page, '다시 요청').click()
    await expect.poll(latest).toMatchObject({ number: failed.number + 1, worker: failed.worker, task: newer.task })
    await button(page, '그만두기').click()
    await expect(status).toHaveText('그만둠')
    await expect(candidates).toHaveCount(0)
    await expect(page.locator('.ws-next')).toHaveText('다시 요청')
    expect(await take(page, older.runId)).toMatchObject({ ok: false, error: expect.stringContaining('더 최근 요청') })

    await fake.setPlan({ frame: secondId, edits: [[{ x: 6, y: 7, before: null, after: blue }]] })
    await button(page, '다시 요청').click()
    await expect.poll(latest).toMatchObject({ number: failed.number + 2, worker: failed.worker, task: newer.task, decision: 'waiting' })
    await expect(status).toHaveText('결과 받기 전')
    await expect(candidates).toHaveCount(1)
    await expect(candidates.first()).toContainText('컷 2')
    await button(page, '받기').click()
    await expect.poll(latest).toMatchObject({ number: failed.number + 2, decision: 'accepted' })
    const pixels = decodePng(await framePng(asset, (await frames.readDraft()).document, secondId, true))
    expect(pixelAt(pixels, 6, 7)).toBe(blue)
    expect(pixelAt(pixels, 5, 7)).toBeNull()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('처음부터 요청한 한 컷 이펙트도 작업 화면에서 받는다', async () => {
  const fixture = await prepareTaskFixture('한 컷')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '별빛', request: '빛나는 별', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 1, durationMs: 120, loop: true } } })
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    await first.createDraft(pixelDocument(16, 16, [blue], await asset.blobs.put(picture(16), 'png')), 'human')
    await first.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
    app = await launchTaskApp(fixture.userData, root)
    const page = await openPage(app)
    expect(await frames.hasDraft()).toBe(false)
    const run = await start(page, { target, worker: cli, seenDraftHash: null, task: { kind: 'redo', redo: { kind: 'restart', reason: null } } })
    await expect.poll(() => state(page, run)).toMatchObject({ state: 'done', decision: 'waiting' })
    const preparedHash = documentHash((await frames.readDraft()).document)
    await button(page, '별빛').click()
    const classicFrames = page.locator('.strip-box[title="프레임"]')
    await expect(page.locator('.ws').or(classicFrames).first()).toBeVisible()
    if (await classicFrames.isVisible()) await classicFrames.click()
    await expect(page.locator('.ws-state')).toHaveText('결과 받기 전')
    await expect(page.locator('.wt-cut').filter({ hasText: '후보' })).toHaveCount(1)
    expect(documentHash((await frames.readDraft()).document)).toBe(preparedHash)
    await button(page, '받기').click()
    await expect.poll(() => state(page, run)).toMatchObject({ decision: 'accepted' })
    expect((await frames.readDraft()).document.frames).toHaveLength(1)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('아이템 시안에서 명시적인 그림 생성 필터만 짧은 실패 까닭으로 표시한다', async () => {
  const fixture = await prepareTaskFixture('생성 필터')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '물약', request: '작은 물약', gameId: null, settings: item })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const fake = await prepareFakeAi(workDir(fixture))
    const script = join(workDir(fixture), 'bin', 'codex')
    const error = (message: string, stderr?: string, code?: string) => writeFile(script, [
      '#!/bin/sh',
      ...(stderr ? ["printf '%s\\n' '" + stderr + "' '마지막 진단' >&2"] : []),
      "printf '%s\\n' '" + JSON.stringify({ type: 'turn.failed', error: { message, code } }) + "'",
      'exit 1'
    ].join('\n') + '\n')
    app = await launchTaskApp(fixture.userData, root, fake.env, { agyDraw: false })
    const page = await openPage(app)
    const ask = () => start(page, { target, worker: cli, task: { kind: 'stage' }, seenDraftHash: null })
    await error('401 Unauthorized', 'moderation_blocked=false')
    const denied = await ask()
    await expect.poll(() => state(page, denied)).toMatchObject({ state: 'failed', failure: { code: 'login-required' } })
    expect((await state(page, denied))?.failure?.imageModeration).toBeUndefined()
    await button(page, '물약').click()
    await expect(page.locator('.ws-state')).toHaveText('실행 실패')
    await expect(page.locator('.ws-note')).not.toContainText('그림 생성 필터에 막힘')
    await error('그림 요청이 실패했습니다.', 'moderation_blocked: image request rejected')
    const filtered = await ask()
    await expect.poll(() => state(page, filtered)).toMatchObject({ state: 'failed', failure: { code: 'unknown', imageModeration: true } })
    await error('그림 요청이 실패했습니다.', undefined, 'content_policy_violation')
    const structured = await ask()
    await expect.poll(() => state(page, structured)).toMatchObject({ state: 'failed', failure: { code: 'unknown', imageModeration: true } })
    await expect(page.locator('.ws-note')).toContainText('그림 생성 필터에 막힘')
    const errors = await page.evaluate((root) => window.aixelErrors.list(root), root)
    expect(errors.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unknown', count: 2 }),
      expect.objectContaining({ code: 'login-required', count: 1 })
    ]))
    const details = await page.evaluate(({ root, filtered, denied }) => Promise.all(
      [filtered, denied].map((id) => window.aixelErrors.detail(root, id))
    ), { root, filtered: filtered.runId, denied: denied.runId })
    expect(details).toMatchObject([{ action: { kind: 'retry-run', label: '다시 실행' } }, { action: { kind: 'login' } }])
    await button(page, '다시 요청').click()
    await expect(page.locator('.ws-next')).toHaveText('시안 요청 보내기')

    await app.close()
    app = undefined
    const runId = 'legacy-moderation'
    const failure = { code: 'result-missing', reason: '결과 없음', detail: '1단계 이미지 생성에서 중단됐습니다. prompt.txt 전문을 전달했으나 image_gen 안전 필터가 출력을 차단했습니다(moderation_blocked). 생성된 PNG가 없습니다.' }
    await writeJsonAtomic(join(asset.dir, 'runs', runId, 'run.json'), {
      version: 1, view: { ...structured, runId, number: structured.number + 1, state: 'failed', failure },
      request: { target, worker: cli, task: { kind: 'stage' }, seenDraftHash: null }
    })
    app = await launchTaskApp(fixture.userData, root, fake.env, { agyDraw: false })
    const reopened = await openPage(app)
    await button(reopened, '물약').click()
    await expect(reopened.locator('.ws-state')).toHaveText('실행 실패')
    await expect(reopened.locator('.ws-note')).toContainText('그림 생성 필터에 막힘')
    await expect.poll(() => state(reopened, { ...structured, runId })).toMatchObject({ failure })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('재질 칸과 크기가 다른 시안의 실패 옆에서 다른 시안을 골라 다시 실행한다', async () => {
  test.skip(!pythonPath, '재질 격자에 Python이 필요합니다.')
  const fixture = await prepareTaskFixture('재질 격자')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '청색 타일', request: '파란 돌바닥', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
    const target = { root, assetId: asset.meta.assetId, stageId: '02-pixel' }
    const design = { ...target, stageId: '01-design' }
    const [large] = await appendDesignCandidates(design, [{ bytes: picture(32) }, { bytes: encodePng(materialPattern(16)) }])
    await confirmStage(design, (await pickCandidate(design, large.id)).draft!.documentHash)
    app = await launchTaskApp(fixture.userData, root, {}, { agyDraw: false })
    const page = await openPage(app)
    const run = await start(page, { target, worker: { type: 'app', job: 'script', name: '픽셀' }, seenDraftHash: null, task: { kind: 'stage' } })
    await expect.poll(() => state(page, run)).toMatchObject({ state: 'failed', failure: { detail: expect.stringContaining('원인 [design]') } })
    await button(page, '청색 타일').click()
    if (!(await currentStage(page).innerText()).includes('픽셀')) await showStage(page, /^픽셀/)
    await expect(page.locator('.ws-state')).toHaveText('결과 없음 · 마지막 실행 실패')
    const failure = page.getByRole('alert').filter({ hasText: '실행' })
    await expect(failure).toContainText('목표 16 × 16 px')
    await expect(failure).toContainText('16×16 PNG가 필요합니다.')
    await expect(failure.getByRole('button', { name: '다시 실행' })).toHaveCount(0)
    await expect(failure.getByRole('button', { name: '시안 다시 요청' })).toBeEnabled()
    await failure.getByRole('button', { name: '다른 시안 고르기' }).click()
    await button(page, '시안 2').click()
    await button(page, '시안 2로 확정').click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    await showStage(page, /^픽셀/)
    await button(page, '실행').click()
    const latest = () => page.evaluate(({ root, assetId, stageId }) => window.aixelRuns.assetRuns(root, assetId)
      .then((runs) => runs.find((run) => run.target.stageId === stageId)), target)
    await expect.poll(latest, { timeout: 15_000 }).toMatchObject({
      state: 'done', inputs: [{ stageId: design.stageId, version: 2 }]
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('마무리 비교 도구 줄에서 앞 판 변경을 해결한다', async () => {
  const fixture = await prepareTaskFixture('마무리 비교')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '열쇠', request: '작은 열쇠', gameId: null, settings: item })
    const target = { root, assetId: asset.meta.assetId, stageId: ITEM_FINISH_STAGE }
    const doc = pixelDocument(16, 16, [blue], await asset.blobs.put(picture(16), 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human')
    await touch.commitVersion('human')
    const input = versionRef(asset, (await touch.latestVersion())!)
    const finish = new StageStore<PixelDocument>(asset, ITEM_FINISH_STAGE)
    await finish.createDraft(doc, 'human', { inputs: [input], startedFrom: input })
    const before = documentHash((await finish.readDraft()).document)
    const touchDraft = await touch.readDraft()
    await touch.replaceDraft({ ...doc, palette: [blue, '#ffffff'] }, 'human', touchDraft.origin ?? { inputs: [], startedFrom: null }, touchDraft)
    await touch.commitVersion('human')
    app = await launchTaskApp(fixture.userData, root)
    const page = await openPage(app)
    await button(page, '열쇠').click()
    if (await currentStage(page).innerText() !== '마무리') await showStage(page, /^마무리$/)
    const bar = page.locator('.ws-bar-tools')
    const keep = bar.getByRole('button', { name: '그대로 쓰기' })
    await expect(keep).toBeVisible()
    await expect(bar.getByRole('button', { name: '새 판에서 다시' })).toBeEnabled()
    await keep.click()
    await expect(keep).toHaveCount(0)
    expect((await openStage(target)).state).not.toBe('upstream-changed')
    expect(documentHash((await finish.readDraft()).document)).toBe(before)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
