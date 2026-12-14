import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, confirmStage, createCharacter, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { drawPose } from '../../src/shared/drawPose'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import type { PaintDocument, PaintStageId } from '../../src/shared/paint'
import type { AixelRunsApi, RunTask } from '../../src/shared/runs'
import type { PropSettings } from '../../src/shared/kinds'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import type { AixelStagesApi } from '../../src/shared/stages'
import { backToTaskScreen, openTaskSend, toStageScreen, waitForTaskScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { writeJsonAtomic } from '../../src/core/fsx'
import { readCandidates } from '../../src/core/stages/state'

// M22 R1 pin: the stage screen's words and buttons in the states its judgement covers, recorded before the
// refactor (stageSnapshot.json). Run with AIXEL_SNAPSHOT_WRITE=1 to write the record again.
// Besides plain states it holds the two that review 2 names (a confirmable draft while a check run goes; a confirmed
// version while a new run goes) and what 받아들이기, 버리기, 밑바탕으로 받기, 확정 and 게임에 보내기 lead to (review 3).

const DARK = '#14121a'
const RED = '#c0602e'
const RECORD = resolve('tests/e2e/stageSnapshot.json')
const ACTIONS_RECORD = resolve('tests/e2e/stageActions.json')
const pythonPath = process.env.AIXEL_TEST_PYTHON

interface Shot { title: string | null; message: string | null; summary: string | null; side: string; buttons: string[] }

async function picture(dir: string, name: string): Promise<string> {
  const image = blankImage(64, 64)
  for (let y = 16; y < 64 - 1; y++) for (let x = 20; x < 44; x++) setPixel(image, x, y, x === 20 || x === 43 ? DARK : RED)
  const path = join(dir, `${name}.png`)
  await writeFile(path, encodePng(image))
  return path
}

function crate(size: number): Buffer {
  const image = blankImage(size, size)
  for (let y = 12; y < size - 6; y++) for (let x = 10; x < size - 10; x++) setPixel(image, x, y, x < 16 || y < 18 || x >= size - 16 || y >= size - 12 ? DARK : RED)
  return encodePng(image)
}

async function scriptRun(root: string, assetId: string, stageId: string, out: string): Promise<void> {
  const target = { root, assetId, stageId }
  const seen = (await openStage(target)).draft?.documentHash ?? null
  const prepared = await prepareStageRun({ target, worker: { type: 'app', job: 'script', name: '스크립트' }, task: { kind: 'stage' }, seenDraftHash: seen }, { pythonPath })
  await mkdir(out, { recursive: true })
  await acceptPixelStage(prepared, await runPixelStage(prepared, out), `${stageId}-run`)
}

async function confirmDraft(root: string, assetId: string, stageId: string): Promise<void> {
  const target = { root, assetId, stageId }
  const draft = (await openStage(target)).draft
  if (!draft) throw new Error(`${stageId}에 작업본이 없습니다`)
  await confirmStage(target, draft.documentHash)
}

/** An item confirmed up to 05 by the app's scripts; its 04 then gets a second version, so 05 has a new input. */
async function itemWithNewInput(lib: Library, temp: string): Promise<AssetHandle> {
  const { asset } = await createKindAsset({ root: lib.root, name: '상자', request: '나무 상자', gameId: null, settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
  const id = asset.meta.assetId
  const [candidate] = await appendDesignCandidates({ root: lib.root, assetId: id, stageId: '01-design' }, [{ bytes: crate(96), runId: 'design-run', tool: 'codex' }])
  const picked = (await pickCandidate({ root: lib.root, assetId: id, stageId: '01-design' }, candidate.id)).draft
  if (!picked) throw new Error('시안을 고르지 못했습니다')
  await confirmStage({ root: lib.root, assetId: id, stageId: '01-design' }, picked.documentHash)
  for (const stageId of ['02-pixel', '03-clean', '04-touch', '05-item']) {
    if (stageId !== '04-touch') await scriptRun(lib.root, id, stageId, join(temp, `item-${stageId}`))
    await confirmDraft(lib.root, id, stageId)
  }
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const draft = await touch.readDraft()
  const body = draft.document.layers.findIndex((layer) => layer.kind === 'pixel')
  await touch.saveEdit({
    author: 'human', reason: '이름 바꾸기', baseHash: documentHash(draft.document),
    changes: [{ type: 'value', path: ['layers', body, 'name'], before: draft.document.layers[body].name as never, after: '상자 몸' as never }]
  })
  await touch.commitVersion('human')
  return asset
}

/** A biped with 04, its model, 05 and 06 confirmed (as tests/e2e/c-checks.spec.ts makes it). */
async function rigCharacter(lib: Library, temp: string): Promise<AssetHandle> {
  const { asset } = await createCharacter(lib.root, { name: '관절 사람', request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true })
  const id = asset.meta.assetId
  const silhouette = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(silhouette, x, y, RED)
  // M50: the picture and the model in the 그리기 자세 (차렷 from the side hides the far leg and stops confirming).
  const fit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, silhouette), rest: drawPose(latestBodyPlan('humanoid')!, { azimuth: 270, elevation: 0 }) }
  const drawn = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const pixels = Buffer.from(drawn.data)
  const colors = new Set<string>()
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3]) colors.add(`#${pixels.toString('hex', i, i + 3)}`)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(drawn), 'png')), 'human')
  await touch.commitVersion('human')
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await openStage({ root: lib.root, assetId: id, stageId: MANNEQUIN_STAGE })
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)
  if (!found) throw new Error('모형 레이어가 없습니다')
  await model.saveEdit({
    author: 'human', reason: '자세', baseHash: documentHash(draft.document),
    changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }]
  })
  await confirmDraft(lib.root, id, MANNEQUIN_STAGE)
  for (const stageId of ['05-joints', '06-parts']) {
    await scriptRun(lib.root, id, stageId, join(temp, `rig-${stageId}`))
    await confirmDraft(lib.root, id, stageId)
  }
  return asset
}

/** A paint prop whose 04 맞추기 has a draft (as tests/e2e/c-checks.spec.ts makes it). */
async function paintProp(lib: Library): Promise<AssetHandle> {
  const { asset } = await createKindAsset({
    root: lib.root, name: '등불', request: '등불', gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side', shadow: false, light: null, exitFrame: false
    } }
  })
  const store = (id: PaintStageId) => new StageStore<PaintDocument>(asset, id)
  const sample = blankImage(16, 16)
  for (let y = 3; y < 14; y++) for (let x = 0; x < 8; x++) setPixel(sample, x, y, '#dc8d40')
  const doc = await paintDocumentFromPng(encodePng(sample), asset.blobs, '등불')
  await store('01-design').createDraft(doc, 'human')
  await store('01-design').commitVersion('human')
  await confirmDraft(lib.root, asset.meta.assetId, '02-refine')
  const refined = await store('02-refine').readVersion(1)
  const input = { assetId: asset.meta.assetId, stageId: '02-refine', version: 1, hash: refined.documentHash }
  await store('03-remove-background').createDraft(doc, 'human', { inputs: [input], startedFrom: input })
  const picked = await store('03-remove-background').commitVersion('human')
  const fitSource = { assetId: asset.meta.assetId, stageId: '03-remove-background', version: 1, hash: picked.documentHash }
  await store('04-fit').createDraft({
    ...doc, layout: { kind: 'prop', anchor: [4, 14], collision: { x: 0, y: 3, width: 8, height: 11 }, lightAt: null }
  }, 'human', { inputs: [fitSource], startedFrom: fitSource })
  return asset
}

async function foxes(lib: Library): Promise<AssetHandle> {
  await importScene(lib, { file: resolve('tests/fixtures/m9-3d', 'Fox.glb'), name: '여우 모델' })
  const fox = await importScene(lib, { file: resolve('tests/fixtures/m9-3d', 'Fox.glb'), name: '여우 렌더' })
  const model = new StageStore<SceneDocument>(fox, SCENE_STAGES.model)
  const start = await model.readDraft()
  const doc: SceneDocument = { ...start.document, model: { ...start.document.model, scale: 0.01 } }
  await model.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, start)
  await model.commitVersion('human')
  for (const stageId of [SCENE_STAGES.materials, SCENE_STAGES.camera]) {
    const store = new StageStore<SceneDocument>(fox, stageId)
    await store.createDraft(doc, 'human')
    await store.commitVersion('human')
  }
  return fox
}

/** What the stage screen says and offers now. Run times and the run log's lines vary from run to run, so they are left out. */
async function shot(page: Page): Promise<Shot> {
  return page.evaluate(() => {
    const clean = (text: string | null | undefined): string | null => text == null ? null
      : text.replace(/\d+분 \d+초|\d+초|\d+분/g, '#').replace(/\d+월 \d+일/g, '#월 #일').replace(/\s+/g, ' ').trim()
    const side = document.querySelector('.stage-side')?.cloneNode(true) as HTMLElement | undefined
    side?.querySelectorAll('.run-log').forEach((node) => node.remove())
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.stage-side button, .stage-main button'))
      .map((b) => `${clean(b.textContent) ?? ''}${b.disabled ? ' [꺼짐]' : ''}${b.classList.contains('btn-primary') ? ' [주황]' : ''}`)
    return {
      title: clean(document.querySelector('.stage-title .hint')?.textContent),
      message: clean(document.querySelector('.stage-message')?.textContent),
      summary: clean(document.querySelector('.pic-summary')?.textContent),
      side: clean(side?.textContent) ?? '',
      buttons
    }
  })
}

test('M22 R1: 단계 화면의 글과 버튼이 기록과 같다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the item and the rig are made by the app\'s scripts')
  test.setTimeout(400_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-stage-snapshot-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const knight = async (name: string, confirmed = false): Promise<string> => {
      const { assetId } = await importPicture(lib, await picture(temp, name), { name, palette: [DARK, RED] })
      if (confirmed) await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
      return assetId
    }
    const ids = {
      draft: await knight('확정 전 기사'),
      sendable: await knight('보낼 기사', true),
      checking: await knight('검사 중 기사'),
      result: await knight('결과 기사')
    }
    await itemWithNewInput(lib, temp)
    await rigCharacter(lib, temp)
    await paintProp(lib)
    await foxes(lib)
    await createCharacter(lib.root, { name: '새 캐릭터', request: '작은 기사', gameId: null })
    const { asset: designed } = await createCharacter(lib.root, { name: '시안 캐릭터', request: '작은 기사', gameId: null })
    await appendDesignCandidates({ root: lib.root, assetId: designed.meta.assetId, stageId: '01-design' },
      [{ bytes: crate(96), runId: 'design-a', tool: 'codex' }, { bytes: crate(64), runId: 'design-b', tool: 'codex' }])

    const userData = join(temp, 'user-data')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    await writeFile(plan, '{"edits":[]}')
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)
    const runEdit = { edits: [[{ x: 21, y: 20, before: RED, after: DARK }]] }
    const hold = { edits: [[{ x: 22, y: 20, before: RED, after: DARK }]], waitAfterFirstMs: 600_000 }

    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await app.evaluate(({ shell }) => { shell.openPath = async () => '' })
    const shots: Record<string, Shot> = {}
    const title = page.locator('.stage-title .hint')
    const next = page.locator('.todo-next')
    const open = async (asset: string, stage?: string): Promise<void> => {
      if (await page.locator('.stage-title').count()) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await page.locator('tr.asset-row', { hasText: asset }).getByRole('button', { name: asset, exact: true }).click()
      await toStageScreen(page)
      if (stage) await page.locator(`.strip-box[title="${stage}"]`).click()
      if (stage) await expect(page.locator('.stage-title h1')).toHaveText(stage)
    }
    const record = async (name: string): Promise<void> => {
      // Let the stage settle: read results, checks and the export line arrive after the first paint.
      await page.waitForTimeout(1500)
      shots[name] = await shot(page)
    }
    const startRun = async (assetId: string, stageId: string, task: RunTask, steps: object): Promise<void> => {
      await writeFile(plan, JSON.stringify(steps))
      const started = await page.evaluate(async ({ root, assetId, stageId, task }) => {
        const g = globalThis as unknown as { aixelRuns: AixelRunsApi; aixelStages: AixelStagesApi }
        const target = { root, assetId, stageId }
        const opened = await g.aixelStages.openStage(target)
        const seen = opened.ok ? opened.stage.draft?.documentHash ?? null : null
        return g.aixelRuns.startRun({ target, task, worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, seenDraftHash: seen })
      }, { root: lib.root, assetId, stageId, task })
      expect(started.ok, JSON.stringify(started)).toBe(true)
    }
    // A held run would keep the next ones queued: each is stopped once its state is recorded.
    const cancelRuns = async (assetId: string): Promise<void> => {
      await page.evaluate(async ({ root, assetId }) => {
        const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
        for (const run of await aixelRuns.assetRuns(root, assetId)) if (run.state === 'running' || run.state === 'queued') await aixelRuns.cancelRun(run.runId)
      }, { root: lib.root, assetId })
    }
    const reason: RunTask = { kind: 'redo', redo: { kind: 'reason', reason: '가운데를 어둡게' } }

    // ── 픽셀 캐릭터 손질 ──
    await open('확정 전 기사')
    await expect(title).toContainText('확정하면 1판')
    await record('손질 · 확정 전 작업본')
    await next.getByRole('button', { name: '1판으로 확정', exact: true }).click()
    await expect(title).toContainText('1판 확정')
    await record('손질 · 확정 버튼 뒤')

    await open('보낼 기사')
    await expect(next).toContainText('동작을 만들 차례입니다')
    await record('손질 · 보낼 수 있음')
    await next.getByRole('button', { name: '게임에 보내기', exact: true }).click()
    await expect(next).toContainText('게임에 보냈습니다')
    await record('손질 · 게임에 보내기 뒤')
    // Review 2: a confirmed version and a new run going on it.
    await startRun(ids.sendable, '04-touch', reason, hold)
    await expect(next).toContainText('작업 중', { timeout: 20_000 })
    await record('손질 · 확정 판과 새 실행')
    await cancelRuns(ids.sendable)

    // Review 2: a draft that can be confirmed while a check run goes (the run is beside it, not instead of it).
    await open('검사 중 기사')
    await startRun(ids.checking, '04-touch', { kind: 'check', question: '지금 작업본의 그림을 검토합니다' }, hold)
    // The runner leaves check runs out of a stage's active run, so the screen keeps the confirm step; the run goes on.
    await expect.poll(() => page.evaluate(async ({ root, assetId }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      return (await aixelRuns.assetRuns(root, assetId)).map((run) => `${run.task.kind}:${run.state}`)
    }, { root: lib.root, assetId: ids.checking }), { timeout: 20_000 }).toEqual(['check:running'])
    await record('손질 · 확정할 작업본과 검사 실행')
    await cancelRuns(ids.checking)

    // A result waiting, then each way it can go.
    await open('결과 기사')
    await startRun(ids.result, '04-touch', reason, runEdit)
    await expect(next).toContainText('AI 결과가 나왔습니다', { timeout: 40_000 })
    await record('손질 · 결과 기다림')
    await next.getByRole('button', { name: '버리기', exact: true }).click()
    await expect(page.locator('.stage-message')).toContainText('버렸습니다')
    await record('손질 · 버리기 뒤')
    await startRun(ids.result, '04-touch', reason, runEdit)
    await expect(next).toContainText('AI 결과가 나왔습니다', { timeout: 40_000 })
    await next.getByRole('button', { name: '받아들이기', exact: true }).click()
    await expect(next).toContainText('확정할 차례입니다')
    await record('손질 · 받아들이기 뒤')
    await startRun(ids.result, '04-touch', reason, { edits: [[{ x: 23, y: 20, before: RED, after: DARK }]] })
    await expect(next).toContainText('AI 결과가 나왔습니다', { timeout: 40_000 })
    await next.getByRole('button', { name: '밑바탕으로 받기', exact: true }).click()
    await expect(next).toContainText('밑바탕으로 받았습니다')
    await record('손질 · 밑바탕으로 받기 뒤')

    // ── 아이템 (할 일 없음) ──
    await open('상자', '픽셀')
    await record('아이템 · 픽셀')
    await open('상자', '마무리')
    await expect(title).toBeVisible()
    await record('아이템 · 마무리 앞 단계 바뀜')
    await open('상자', '디자인')
    await record('아이템 · 디자인 확정')

    // ── 관절과 부위 ──
    await open('관절 사람', '관절')
    await record('관절 · 확정')
    await open('관절 사람', '부위')
    await record('부위 · 확정')
    await open('관절 사람', '모형')
    await record('모형 · 확정')

    // ── 새 캐릭터와 시안 ──
    await open('새 캐릭터')
    await record('디자인 · 첫 실행 전')
    await open('시안 캐릭터')
    await expect(next).toContainText('시안을 고르세요')
    await record('디자인 · 시안 고르기 전')
    await page.locator('button.cand').first().click()
    await expect(title).toContainText('하나를 골라 확정하면')
    await record('디자인 · 시안 고른 뒤')

    // ── 그림 방식과 3D ──
    await open('등불', '크기 맞춤')
    await record('그림 · 맞추기 작업본')
    await open('여우 모델')
    await record('3D · 모델 작업본')
    await open('여우 렌더', '렌더')
    await expect(next.getByRole('button', { name: '렌더 실행', exact: true })).toBeEnabled({ timeout: 15_000 })
    await record('3D · 렌더할 차례')

    if (process.env.AIXEL_SNAPSHOT_WRITE) await writeFile(RECORD, `${JSON.stringify(shots, null, 2)}\n`)
    const saved = JSON.parse(await readFile(RECORD, 'utf8')) as Record<string, Shot>
    for (const name of Object.keys(saved)) expect(shots[name], name).toEqual(saved[name])
    expect(Object.keys(shots)).toEqual(Object.keys(saved))
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

/** A character whose 01 design is confirmed, so its 02 offers the grid check before the first run. */
async function designedCharacter(lib: Library): Promise<void> {
  const { asset } = await createCharacter(lib.root, { name: '격자 기사', request: '작은 기사', gameId: null })
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
  const [candidate] = await appendDesignCandidates(target, [{ bytes: crate(96), runId: 'design-grid', tool: 'codex' }])
  const picked = (await pickCandidate(target, candidate.id)).draft
  if (!picked) throw new Error('시안을 고르지 못했습니다')
  await confirmStage(target, picked.documentHash)
}

/** A pixel prop made up to its 05 draft by the app's scripts (05 not confirmed). */
async function propAtFinish(lib: Library, temp: string, options?: { name: string; gameId?: string; light?: PropSettings['light'] }) {
  const { asset } = await createKindAsset({
    root: lib.root, name: options?.name ?? '나무 통', request: options?.name ?? '나무 통', gameId: options?.gameId ?? null, settings: { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view: 'side', shadow: false, light: options?.light ?? null, exitFrame: false
    } }
  })
  const id = asset.meta.assetId
  const [candidate] = await appendDesignCandidates({ root: lib.root, assetId: id, stageId: '01-design' }, [{ bytes: crate(96), runId: 'design-prop', tool: 'codex' }])
  const picked = (await pickCandidate({ root: lib.root, assetId: id, stageId: '01-design' }, candidate.id)).draft
  if (!picked) throw new Error('시안을 고르지 못했습니다')
  await confirmStage({ root: lib.root, assetId: id, stageId: '01-design' }, picked.documentHash)
  for (const stageId of ['02-pixel', '03-clean', '04-touch']) {
    if (stageId !== '04-touch') await scriptRun(lib.root, id, stageId, join(temp, `prop-${stageId}`))
    await confirmDraft(lib.root, id, stageId)
  }
  await scriptRun(lib.root, id, '05-prop', join(temp, 'prop-05-prop'))
  return asset
}

// M22 R5 pin: the parts R5 moves out of StageBody that the R1 record leaves alone: 02's grid check and its sizes, and
// 05's finishing values picked on the picture, saved and undone. Recorded before R5.
test('M22 R5: 격자 고르기와 마무리 값 고치기의 글과 버튼이 기록과 같다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the grid check and the prop are the app\'s scripts')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-stage-actions-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await designedCharacter(lib)
    await propAtFinish(lib, temp)
    const userData = join(temp, 'user-data')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const side = page.locator('.stage-side')
    const open = async (asset: string, stage: string): Promise<void> => {
      if (await page.locator('.stage-title').count()) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await page.locator('tr.asset-row', { hasText: asset }).getByRole('button', { name: asset, exact: true }).click()
      await toStageScreen(page)
      await page.locator(`.strip-box[title="${stage}"]`).click()
      await expect(page.locator('.stage-title h1')).toHaveText(stage)
    }
    const shots: Record<string, Shot & { fields: string[]; picture: string }> = {}
    // Typed values and the picture's labels too: picking a point changes a field's value and the picture's label only.
    const record = async (name: string): Promise<void> => {
      await page.waitForTimeout(1500)
      const more = await page.evaluate(() => ({
        fields: Array.from(document.querySelectorAll<HTMLInputElement>('.stage-side input, .stage-side textarea, .stage-side select')).map((field) => field.value),
        picture: (document.querySelector('.pic-area')?.textContent ?? '').replace(/\s+/g, ' ').trim()
      }))
      shots[name] = { ...await shot(page), ...more }
    }
    const button = (name: string) => side.getByRole('button', { name, exact: true })

    // ── 02 격자 ──
    await open('격자 기사', '픽셀')
    await expect(button('시안 격자 검사')).toBeEnabled()
    await record('격자 · 첫 실행 전')
    await button('시안 격자 검사').click()
    await expect(page.locator('.pixel-grid-options .hint')).not.toContainText('검사합니다', { timeout: 30_000 })
    await record('격자 · 검사 뒤')
    await page.locator('.pixel-grid-options button', { hasText: /^32×/ }).first().click()
    await record('격자 · 크기 칩 고름')
    await button('직접 적기').click()
    await page.getByLabel('가로', { exact: true }).fill('0')
    await record('격자 · 직접 적기 틀린 값')
    await page.getByLabel('가로', { exact: true }).fill('24')
    await page.getByLabel('세로', { exact: true }).fill('24')
    await record('격자 · 직접 적기 맞는 값')
    await button('크기 칩으로').click()
    await record('격자 · 크기 칩으로')

    // ── 05 마무리 값 ──
    await open('나무 통', '마무리')
    await record('마무리 · 작업본')
    const pick = side.getByRole('button', { name: '그림에서 찍기' })
    await pick.first().click()
    await record('마무리 · 점 찍는 중')
    const paint = page.locator('.pic-paint')
    const area = await paint.boundingBox()
    if (!area) throw new Error('찍을 그림이 없습니다')
    await page.mouse.click(area.x + area.width * 0.5, area.y + area.height * 0.75)
    await record('마무리 · 점 찍음')
    await button('다 찍음').click()
    // The box field (충돌 영역): a drag from one cell to another.
    await pick.last().click()
    await page.mouse.move(area.x + area.width * 0.3, area.y + area.height * 0.4)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.7, { steps: 6 })
    await page.mouse.up()
    await record('마무리 · 영역 끌어 찍음')
    await button('다 찍음').click()
    await button('마무리 값 저장').click()
    await expect(button('되돌리기')).toBeEnabled({ timeout: 20_000 })
    await record('마무리 · 저장 뒤')
    await button('되돌리기').click()
    await expect(button('되돌리기')).toBeDisabled({ timeout: 20_000 })
    await record('마무리 · 되돌리기 뒤')

    if (process.env.AIXEL_SNAPSHOT_WRITE) await writeFile(ACTIONS_RECORD, `${JSON.stringify(shots, null, 2)}\n`)
    const saved = JSON.parse(await readFile(ACTIONS_RECORD, 'utf8')) as typeof shots
    for (const name of Object.keys(saved)) expect(shots[name], name).toEqual(saved[name])
    expect(Object.keys(shots)).toEqual(Object.keys(saved))
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

const onboarding = resolve('../_lead/w69/kit/온보딩')
const named = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const w74Settings = async (userData: string, python = pythonPath) => {
  await mkdir(userData)
  await writeJsonAtomic(join(userData, 'stage-settings.json'), { pythonPath: python, agyDraw: false })
}
const openedRuns = (page: Page, asset: AssetHandle) => page.evaluate(({ root, id }) => {
  const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
  return aixelRuns.assetRuns(root, id)
}, { root: asset.lib.root, id: asset.meta.assetId })

test('W74 O01 · 문의 시안 3장을 지키며 실패와 취소 뒤 새 시안을 확정', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('문 시안 시험', onboarding)
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await openAsset(fixture.library, 'ca1c98bb-13bb-4f68-961c-ae5ce49f1097')
    const old = await readCandidates(asset)
    expect(old).toHaveLength(3)
    const replacement = await picture(resolve(fixture.userData, '..'), '문-새-시안')
    const fake = await prepareFakeAi(resolve(fixture.userData, '..'))
    await w74Settings(fixture.userData)
    await fake.setPlan({ loginRequired: true })
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    const page = await app.firstWindow()
    await named(page, '쇠창살 문 열림').click()
    await toStageScreen(page, '디자인')
    const candidates = page.locator('button.cand')
    await expect(candidates).toHaveCount(3)
    const request = async () => {
      const redo = page.locator('section.card').filter({ has: page.getByRole('heading', { name: '다시 요청', exact: true }) })
      const previous = new Set((await openedRuns(page, asset)).map((run) => run.runId))
      await redo.getByRole('tab', { name: '처음부터 다시' }).click()
      await redo.getByRole('button', { name: 'Codex에 다시 요청', exact: true }).click()
      return async () => (await openedRuns(page, asset)).find((run) => !previous.has(run.runId))
    }
    const failed = await request()
    await expect.poll(failed).toMatchObject({ state: 'failed' })
    await expect(page.locator('.stage-side')).toContainText('실패')
    expect(await readCandidates(asset)).toEqual(old)

    await fake.setPlan({ waitBeforeOutputMs: 45_000, designFile: replacement })
    const delayed = await request()
    await expect.poll(delayed).toMatchObject({ state: 'running' })
    await named(page, '실행 취소').click()
    await expect.poll(delayed).toMatchObject({ state: 'canceled' })
    await expect(candidates).toHaveCount(3)
    expect(await readCandidates(asset)).toEqual(old)

    await fake.setPlan({ designFile: replacement })
    const completed = await request()
    await expect.poll(completed, { timeout: 15_000 }).toMatchObject({ state: 'done' })
    await expect(candidates).toHaveCount(4)
    const next = await readCandidates(asset)
    expect(next.slice(0, 3)).toEqual(old)
    await candidates.nth(3).click()
    await named(page, '시안 4로 확정').click()
    const design = new StageStore<PixelDocument>(asset, '01-design')
    await expect.poll(async () => (await design.latestVersion())?.version).toBe(1)
    const confirmed = await design.readVersion(1)
    expect(confirmed.candidateId).toBe(next[3].id)
    expect(confirmed.document.layers.filter((layer) => layer.kind === 'reference').map(({ image }) => image.hash)).toEqual([next[3].blob])
    await toStageScreen(page, '픽셀')
    const prepared = await prepareStageRun({
      target: { root: fixture.library.root, assetId: asset.meta.assetId, stageId: '02-pixel' },
      worker: { type: 'app', job: 'script', name: '픽셀 변환' }, task: { kind: 'stage' }, seenDraftHash: null
    }, { pythonPath })
    expect(prepared.inputs).toContainEqual(expect.objectContaining({ stageId: '01-design', version: 1, hash: confirmed.documentHash }))
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 O02 · 횃불 픽셀 재계산 취소와 빛 반지름 저장 및 입력 취소', async () => {
  test.skip(!pythonPath, '픽셀 변환과 마무리 준비에 Python을 사용합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('횃불 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const dir = resolve(fixture.userData, '..')
    const asset = await propAtFinish(fixture.library, dir, { name: '벽 횃불', light: { color: 'warm', range: 'medium' } })
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const saved = await pixel.readVersion(1)
    const working = (await pixel.readDraft()).document
    const wrapper = join(dir, 'slow-python')
    await writeFile(wrapper, '#!/bin/sh\ncase "$2" in */python/stage.py) exec /bin/sleep 45;; esac\nexec "$AIXEL_W74_PYTHON" "$@"\n', { mode: 0o755 })
    await w74Settings(fixture.userData, wrapper)
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, AIXEL_W74_PYTHON: pythonPath ?? '' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await test.step('픽셀 다시 계산을 취소한 뒤 기존 확정 판과 작업본 확인', async () => {
      await named(page, '벽 횃불').click()
      await toStageScreen(page, '픽셀')
      await named(page, '픽셀 다시 계산').click()
      await named(page, '실행 취소').click()
      await expect.poll(async () => (await openedRuns(page, asset)).some((run) => run.state === 'canceled')).toBe(true)
      expect(await pixel.latestVersion()).toMatchObject({ version: 1, documentHash: saved.documentHash })
      expect((await pixel.readDraft()).document).toEqual(working)
    })
    await test.step('빛 84 저장, 70 취소, 재열기와 전송 가능 상태 확인', async () => {
      await toStageScreen(page, '마무리')
      const radius = page.getByLabel('빛 반지름 (px)', { exact: true })
      const finish = new StageStore<PixelDocument>(asset, '05-prop')
      await expect(page.getByText('값을 고치면 저장할 수 있습니다.')).toBeVisible()
      await radius.fill('84')
      await expect(page.getByText('저장 안 한 값: 빛 반지름 (px) 96 → 84')).toBeVisible()
      await named(page, '마무리 값 저장').click()
      await expect(page.getByText(/되돌리기: 「.+」 전으로 돌아갑니다/)).toBeVisible()
      await expect.poll(async () => (await finish.readDraft()).document.finish).toMatchObject({ light: { radius: 84 } })
      await radius.fill('70')
      await named(page, '입력 취소').click()
      await expect(radius).toHaveValue('84')
      await named(page, '라이브러리').click()
      await named(page, '벽 횃불').click()
      await toStageScreen(page, '마무리')
      await expect(radius).toHaveValue('84')
      await page.locator('.confirm-card').getByRole('button', { name: /^1판으로 확정/ }).click()
      await expect(named(page, '게임에 보내기')).toBeEnabled()
      expect((await finish.readVersion(1)).document.finish).toMatchObject({ light: { radius: 84 } })
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 O04 · 소품 묶음을 보내고 폴더 경로와 목록 줄 위치 확인', async () => {
  test.skip(!pythonPath, '소품 마무리 준비에 Python을 사용합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('소품 전송 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const dir = resolve(fixture.userData, '..')
    await writeJsonAtomic(join(libraryPaths.profiles(fixture.library.root), 'q.json'), {
      schemaVersion: 1, gameId: 'q', name: '시험 게임', version: 1, view: 'side', camera: 'side',
      referenceHeight: 32, tileSize: { width: 32, height: 32 }, palette: null, style: null, characters: [], items: []
    })
    const prop = await propAtFinish(fixture.library, dir, { name: '나무 통', gameId: 'q' })
    await confirmDraft(fixture.library.root, prop.meta.assetId, '05-prop')
    const neighbor = await propAtFinish(fixture.library, dir, { name: '다른 통', gameId: 'q' })
    await confirmDraft(fixture.library.root, neighbor.meta.assetId, '05-prop')
    await w74Settings(fixture.userData)
    const running = app = await electron.launch(fixture.launch)
    await running.evaluate(({ shell }) => {
      const state = globalThis as unknown as { w74Opened: string[] }
      state.w74Opened = []
      shell.openPath = async (path: string) => { state.w74Opened.push(path); return '' }
    })
    const page = await running.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const rows = page.locator('tr.asset-row')
    const positions = async () => Promise.all((await rows.all()).map(async (row) => ({
      name: await row.locator('.name-link').innerText(), y: (await row.boundingBox())?.y
    })))
    await expect(rows).toHaveCount(2)
    await expect(rows.getByText('할 일 없음', { exact: true })).toHaveCount(2)
    const before = await positions()
    await named(page, '나무 통').click()
    await toStageScreen(page, '마무리')
    await named(page, '게임에 보내기').click()
    await expect(page.getByText(/game-workbench의 「aixel에서 가져오기」/)).toBeVisible({ timeout: 20_000 })
    const folder = fixture.bundleDir(prop.meta.assetId)
    expect(JSON.parse(await readFile(join(folder, 'asset.json'), 'utf8'))).toMatchObject({ kind: 'prop', version: 1 })
    expect(JSON.parse(await readFile(join(folder, 'prop.json'), 'utf8'))).toMatchObject({ footprint: [1, 1], tileSize: 32 })
    expect(decodePng(await readFile(join(folder, 'prop.png')))).toMatchObject({ width: 32, height: 32 })
    await named(page, '폴더 열기').click()
    await expect.poll(() => running.evaluate(() => (globalThis as unknown as { w74Opened: string[] }).w74Opened)).toEqual([folder])
    await named(page, '라이브러리').click()
    await expect(rows.getByText('할 일 없음', { exact: true })).toHaveCount(2)
    await expect.poll(positions).toEqual(before)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 X01 · 에셋마다 할 일, 단계 이동, 전송 카드가 가리키는 실제 경로', async () => {
  test.skip(!pythonPath, '아이템 준비에 Python이 필요합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('에셋별 할 일 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = fixture.library
    const dir = resolve(fixture.userData, '..')
    await itemWithNewInput(lib, dir)
    await paintProp(lib)
    await foxes(lib)
    const { assetId } = await importPicture(lib, await picture(dir, '보낼 기사'), { name: '보낼 기사', palette: [DARK, RED] })
    const knight = await openAsset(lib, assetId)
    const touch = new StageStore<PixelDocument>(knight, '04-touch')
    const touched = await touch.commitVersion('human')
    const pixel = new StageStore<PixelDocument>(knight, '02-pixel')
    await pixel.createDraft(touched.document, 'human', { inputs: [], startedFrom: null })
    await pixel.commitVersion('human')

    await w74Settings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    const todo = page.getByRole('region', { name: '할 일', exact: true })
    const send = named(page, '게임에 보내기')
    await test.step('캐릭터 일 줄에서 보낼 기준 그림 열기', async () => {
      await named(page, '보낼 기사').click()
      await openTaskSend(page)
      await expect(page.getByRole('table', { name: '보낼 판' })).toContainText('1판')
      await expect(named(page, '묶음 전체 보내기')).toBeEnabled()
    })
    await test.step('아이템은 마무리 자체 카드에서 전송', async () => {
      await named(page, '라이브러리').first().click()
      await named(page, '상자').click()
      await toStageScreen(page, '마무리')
      await expect(todo).toHaveCount(0)
      await expect(page.locator('.confirm-card').getByRole('button', { name: '게임에 보내기', exact: true })).toBeEnabled()
    })
    await test.step('그림 소품의 크기 맞춤 작업본 열기', async () => {
      await named(page, '라이브러리').click()
      await named(page, '등불').click()
      await toStageScreen(page, '크기 맞춤')
      await expect(named(page, '기준점')).toBeEnabled()
      await expect(named(page, '실행')).toBeEnabled()
      await expect(send).toHaveCount(0)
    })
    await test.step('3D 렌더는 할 일에서 실행', async () => {
      await named(page, '라이브러리').click()
      await named(page, '여우 렌더').click()
      await toStageScreen(page, '렌더')
      await expect(todo.getByRole('button', { name: '렌더 실행', exact: true })).toBeEnabled()
      await expect(send).toHaveCount(0)
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 X03 · 일과 옛 단계 복귀, 편집·확정·실행·전송, 마무리 값 되돌리기', async () => {
  test.skip(!pythonPath, '아이템과 마무리 준비에 Python이 필요합니다')
  test.setTimeout(160_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('단계 상태 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = fixture.library
    const dir = resolve(fixture.userData, '..')
    await designedCharacter(lib)
    const { assetId } = await importPicture(lib, await picture(dir, '옛 기사'), { name: '옛 기사', palette: [DARK, RED] })
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const prop = await paintProp(lib)
    const item = await itemWithNewInput(lib, dir)
    const fox = await foxes(lib)
    const finishProp = await propAtFinish(lib, dir)
    await w74Settings(fixture.userData)
    app = await electron.launch(fixture.launch)
    await app.evaluate(({ shell }) => { shell.openPath = async () => '' })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => named(page, name)
    const title = page.locator('.stage-title .hint')
    const open = async (name: string, stage: string) => {
      await button('라이브러리').first().click()
      await button(name).click()
      await toStageScreen(page, stage)
    }
    await test.step('새 픽셀 일에서 옛 픽셀의 격자 검사로 갔다가 같은 일로 복귀', async () => {
      await button('격자 기사').click()
      await waitForTaskScreen(page, '픽셀 손질')
      await toStageScreen(page, '픽셀')
      await expect(button('시안 격자 검사')).toBeEnabled()
      await backToTaskScreen(page, '픽셀 손질')
    })
    await test.step('과도기 캐릭터의 손질 작업본 확정', async () => {
      await open('옛 기사', '손질')
      const draft = await touch.readDraft()
      await expect(title).toContainText('확정하면 1판')
      await page.getByRole('region', { name: '할 일' }).getByRole('button', { name: '1판으로 확정', exact: true }).click()
      await expect(title).toContainText('1판 확정')
      expect((await touch.readVersion(1)).document).toEqual(draft.document)
    })
    await test.step('그림 소품의 크기 맞춤 확정', async () => {
      await open('등불', '크기 맞춤')
      await expect(button('기준점')).toBeEnabled()
      await expect(button('1판으로 확정')).toBeDisabled()
      await page.locator('#confirm-reason').fill('가장자리와 기준점을 확인했습니다')
      const fit = new StageStore<PaintDocument>(prop, '04-fit')
      const draft = await fit.readDraft()
      await button('1판으로 확정').click()
      await expect(title).toContainText('1판 확정')
      expect((await fit.readVersion(1)).document.layout).toEqual(draft.document.layout)
    })
    await test.step('아이템은 손질 새 판을 받고도 기존 마무리 판을 전송', async () => {
      await open('상자', '마무리')
      await expect(page.locator('.stage-message')).toContainText('손질에 새 2판이 생겼습니다')
      await page.locator('.confirm-card').getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(page.locator('.stage-message')).toContainText('보냈습니다.')
      const bundle = JSON.parse(await readFile(join(fixture.bundleDir(item.meta.assetId), 'export.json'), 'utf8'))
      expect(bundle).toMatchObject({ name: '상자', exportVersion: 1, kind: 'item' })
    })
    await test.step('3D 렌더를 실행하고 결과를 작업본으로 받기', async () => {
      await open('여우 렌더', '렌더')
      await page.getByLabel('까닭').fill('렌더 시험')
      await button('렌더 실행').click()
      await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
      await button('받아들이기').click()
      await expect(page.locator('.scene-player .pic-tag').first()).toContainText('작업본 · 확정 전 · 동 e · 컷 1/1')
      const store = new StageStore<SceneDocument>(fox, SCENE_STAGES.render)
      expect((await store.readDraft()).document.render?.cuts).toHaveLength(4)
    })
    await test.step('소품 기준점을 그림에서 찍어 저장하고 되돌리기', async () => {
      await open('나무 통', '마무리')
      const store = new StageStore<PixelDocument>(finishProp, '05-prop')
      const original = (await store.readDraft()).document.finish
      const anchor = page.getByRole('textbox', { name: /^기준점/ })
      const oldValue = await anchor.inputValue()
      await button('그림에서 찍기').first().click()
      const paint = page.locator('.pic-paint')
      const area = await paint.boundingBox()
      if (!area) throw new Error('찍을 그림이 없습니다')
      await page.mouse.click(area.x + area.width * 0.5, area.y + area.height * 0.75)
      await expect(anchor).not.toHaveValue(oldValue)
      await button('다 찍음').click()
      await button('마무리 값 저장').click()
      await expect(button('되돌리기')).toBeEnabled()
      expect((await store.readDraft()).document.finish).not.toEqual(original)
      await button('되돌리기').click()
      await expect(anchor).toHaveValue(oldValue)
      await expect(button('되돌리기')).toBeDisabled()
      expect((await store.readDraft()).document.finish).toEqual(original)
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
