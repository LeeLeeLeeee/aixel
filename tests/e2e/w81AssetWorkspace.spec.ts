// W81 F2 캐릭터 작업 화면: 온보딩 톨의 사본에서 동작을 지우고 연다.
// 1. 동작 0개: 둘째 줄 「첫 동작 만들기」와 「걷기 만들기」. 「자세만 보내기」 확인 칸이 열리면 그림은 남은 폭 824의 가운데,
//    시간표는 그대로. 보내면 동작 없는 묶음.
// 2. 「걷기 만들기」: 옛 「이 캐릭터에 만들기」와 같은 기본 동작(사람형 걷기)을 앱이 자세 그림으로 짓고 가짜 Codex가 컷을 그림.
//    경로가 「걷기 ▾ · 기준 방향 ▾」, 시간표에 6컷. 끝 컷을 누르면 바로 칠하고, 되돌리기 · 다시 하기는 작업본 해시로 확인.
// 3. 라이브러리에 갔다 오면 같은 동작 · 컷 · 배율. 앱을 다시 열어도 같은 동작 · 컷.
// 4. 「걷기 확정」 뒤 다음 행동은 「게임에 보내기」, 묶음에 걷기 6컷(작업본과 같은 컷 순서와 시간).
// 5. 자세 확인: 그림에서 고르기, 붙는 점 · 도는 점, 몸 틀 겹치기, 부위 펼치기. 설정을 끄면 옛 일 화면.
// AIXEL_E2E_SHOTS: 장면을 1280×720으로 찍는다.
import { expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { aiDraftStageId, createAiDraft, openAiDraft } from '../../src/core/aiDraft'
import { readCharacterTasks, restoreVersionAsDraft } from '../../src/core/stages/characterTasks'
import { openAsset } from '../../src/core/asset'
import type { ExportJson } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { finishEdit } from '../../src/core/kinds/finishChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { confirmStage, openStage, readCandidates } from '../../src/core/stages/state'
import { prepareStageRun, runPixelStage, serializePreparedRun } from '../../src/core/stages/runs'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { importScene } from '../../src/core/methods/scene/import'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { paintVersionDocument } from '../../src/core/methods/paint/document'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import type { PaintDocument } from '../../src/shared/paint'
import type { RunStartRequest, RunView } from '../../src/shared/runs'
import { body, pixelDocument } from '../../src/core/stages/pictures'
import { KIND_BUNDLE_FILES, type KindFinish, type KindSettings } from '../../src/shared/kinds'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { drawnLayer } from '../../src/core/stages/drawnCuts'
import { notePickStop, readPick } from '../../src/core/stages/motionPick'
import { recordMotionReview, recordRigMotionChecks } from '../../src/core/stages/motions'
import { MOTIONS_IPC } from '../../src/shared/motions'
import { EDITOR_IPC } from '../../src/shared/api'
import type { EditorAction } from '../../src/shared/editor'
import { pauseIpc } from './taskFixture'
import { onboarding } from './w74LnFixture'
import { tallCopy } from './w81AssetFixture'
import { makeFromModel } from './stageScreen'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { quarterBiped, quarterBipedStages } from '../fixtures/quarterBiped'
import { openSheetSource, currentStage, expectMotion, expectNewMotion, openStage as openTab } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
test.skip(!existsSync(onboarding), '온보딩 라이브러리 원본이 없습니다')

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots) await page.screenshot({ path: join(shots, `w81f2-${name}.png`) })
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox()
  if (!b) throw new Error(`${selector} 없음`)
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
}

async function expectKindLayout(page: Page, timeline = false): Promise<void> {
  const frame = page.locator('.ws').last()
  await expect(frame).toBeVisible()
  await expect(frame.locator('.ws-timeline')).toHaveCount(timeline ? 1 : 0)
  const clipped = await frame.evaluate((element) => {
    const frame = element.getBoundingClientRect()
    return Array.from(element.querySelectorAll<HTMLElement>(
      '.ws-bar button, .ws-bar select, .ws-tools button, .ws-status button, .ws-palette button, .pe-footer button'
    )).filter((control) => {
      const rect = control.getBoundingClientRect()
      if (!rect.width || !rect.height || control.closest('[role="menu"]')) return false
      const bounds = control.closest('.ws-bar-tools, .ws-tools, .ws-palette')?.getBoundingClientRect() ?? frame
      return rect.left < bounds.left - 1 || rect.right > bounds.right + 1
        || rect.bottom > bounds.bottom + 1 || rect.height < 36
    }).map((control) => control.getAttribute('aria-label') ?? control.textContent?.trim())
  })
  expect(clipped).toEqual([])
}

async function openF3Stage(page: Page, label: string): Promise<void> {
  const tabs = page.locator('.ws-tabs')
  const title = page.locator('.stage-title h1')
  await expect(tabs.or(title).first()).toBeVisible()
  if (await tabs.isVisible()) {
    if (!(await currentStage(page).textContent())?.startsWith(label)) await openTab(page, new RegExp(label))
  } else if ((await title.textContent())?.trim() !== label) {
    await page.locator('.strip-box[title="' + label + '"]').click()
  }
  await expect(currentStage(page)).toContainText(label)
}

test('W81 F3: 아이템과 소품의 캔버스 손질을 마무리 판과 묶음에 저장한다', async () => {
  test.setTimeout(180_000)
  const { fixture, assetId: holder, open } = await tallCopy('W81 F3 마무리')
  const { root } = fixture.library
  const temp = dirname(fixture.userData)
  try {
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'f3.json'), {
      schemaVersion: 1, gameId: 'f3', name: '시험 게임', version: 1, view: 'side', camera: 'side',
      referenceHeight: 32, tileSize: { width: 32, height: 32 }, palette: null, style: null, characters: [], items: []
    })
    const colors = ['#14121a', '#c0602e']
    const image = blankImage(32, 32)
    for (let y = 7; y < 28; y++) for (let x = 9; x < 23; x++) setPixel(image, x, y, x === 9 || x === 22 || y === 7 || y === 27 ? colors[0] : colors[1])
    const initialItem: KindFinish = { kind: 'item', grip: { x: 15, y: 20 } }
    const initialProp: KindFinish = { kind: 'prop', anchor: { x: 16, y: 30 }, collision: { x: 10, y: 20, width: 12, height: 10 },
      light: { at: { x: 16, y: 16 }, radius: 96, color: '#ffd78a' } }
    const item = async (name: string, madeFor: string | null) => seed(name, { kind: 'item', item: { size: 32, held: true, madeFor } }, '05-item', initialItem)
    async function seed(name: string, settings: KindSettings, stageId: string, finish?: KindFinish) {
      const { asset } = await createKindAsset({ root, name, request: name, gameId: 'f3', settings })
      const assetId = asset.meta.assetId
      const drawing = settings.kind === 'prop' ? blankImage(32, 32) : image
      if (settings.kind === 'prop') {
        for (let y = 0; y < 28; y++) {
          const row = image.data.subarray(y * 32 * 4, (y + 1) * 32 * 4)
          drawing.data.set(row, (y + 4) * 32 * 4)
        }
      }
      const document = pixelDocument(32, 32, colors, await asset.blobs.put(encodePng(drawing), 'png'))
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(document, 'human')
      const version = await touch.commitVersion('human')
      const pin = { assetId, stageId: '04-touch', version: version.version, hash: version.documentHash }
      const store = new StageStore<PixelDocument>(asset, stageId)
      await store.createDraft(finish ? { ...document, finish } : document, 'human', { inputs: [pin], startedFrom: pin })
      if (!finish) return { asset, store, id: assetId, name }
      const target = { root, assetId, stageId }
      const prepared = await prepareStageRun({
        target, task: { kind: 'check', question: '마무리 검사' },
        worker: { type: 'app', job: 'script', name: '스크립트' },
        seenDraftHash: documentHash((await store.readDraft()).document)
      }, { pythonPath })
      const out = join(temp, assetId)
      await mkdir(out, { recursive: true })
      await runPixelStage(prepared, out)
      await store.commitVersion('human')
      return { asset, store, id: assetId, name }
    }
    const knife = await item('갈색 단검', null)
    const spare = await item('톨의 도구', holder)
    const unmarked = await seed('점 없는 아이템', { kind: 'item', item: { size: 32, held: true, madeFor: null } }, '05-item')
    const prop = await seed('벽 등불', { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view: 'side',
      light: { color: 'warm', range: 'medium' }, exitFrame: false
    } }, '05-prop', initialProp)
    const samples = [knife, prop]
    const recordShot = async (page: Page, name: string) => {
      const dir = process.env.AIXEL_F3_RECORD
      if (dir) await page.screenshot({ path: join(dir, name + '.png') })
    }
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
    const navigate = async (page: Page, name: string) => {
      await button(page, name).click()
      await openF3Stage(page, '마무리')
      await expect(page.locator('.f3-picture')).toBeVisible()
    }
    const chosenItem = { ...initialItem, grip: { x: 17, y: 19 }, anchor: { x: 18, y: 29 } }
    const chosenProp = { ...initialProp, anchor: { x: 17, y: 29 }, collision: { x: 11, y: 19, width: 11, height: 9 },
      light: { ...initialProp.light!, at: { x: 18, y: 15 } } }
    await open(async (page, app) => {
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox })
      await expect(button(page, knife.name)).toBeVisible({ timeout: 30_000 })
      const record = process.env.AIXEL_F3_RECORD
      if (record) await page.screencast.start({ path: join(record, '01-item-prop.webm'), size: { width: 1280, height: 720 } })
      try {
        const drag = async (name: string, dx: number, dy: number) => {
          const handle = button(page, name)
          await expect(handle).toBeEnabled()
          const point = (await handle.boundingBox())!
          const picture = (await page.locator('.f3-picture').boundingBox())!
          const x = point.x + point.width / 2, y = point.y + point.height / 2
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(x + dx * picture.width / 32, y + dy * picture.height / 32, { steps: 8 })
          await page.mouse.up()
        }
        for (const sample of samples) {
          const isItem = sample === knife
          const expected = isItem ? chosenItem : chosenProp
          const finish = async () => (await sample.store.readDraft()).document.finish
          await navigate(page, sample.name)
          await expect(page.getByRole('region', { name: isItem ? '아이템 속성' : '소품 속성' })).toBeVisible()
          await expectKindLayout(page)
          if (isItem) {
            await drag('잡는 점 끌기', 2, -1)
            await expect.poll(finish).toEqual({ ...initialItem, grip: chosenItem.grip })
            await button(page, '기준점').click()
            await drag('기준점 끌기', 2, -3)
            await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 17, 19')
            await button(page, '잡는 점').click()
            await drag('잡는 점 끌기', -2, 1)
            await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 15, 20')
            const undo = page.locator('.ws-status').getByRole('button', { name: '되돌리기', exact: true })
            await undo.click()
            await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 17, 19')
            await openTab(page, /^손질/)
            await expect(page.locator('.stage-title h1')).toHaveText('손질')
            await page.locator('.strip-box[title="마무리"]').click()
            await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 17, 19')
            await undo.click()
            await expect(page.locator('.ws-info')).toContainText('기준점 16, 32 (저장 전) · 잡는 점 17, 19')
            await undo.click()
            await expect(page.locator('.ws-info')).toContainText('기준점 16, 32 (저장 전) · 잡는 점 15, 20')
            await drag('잡는 점 끌기', 2, -1)
            await button(page, '기준점').click()
            await drag('기준점 끌기', 2, -3)
          } else {
            await drag('기준점 끌기', 1, -1)
            await expect.poll(finish).toMatchObject({ anchor: chosenProp.anchor })
            await button(page, '충돌 편집').click()
            await drag('충돌 모양 옮기기', 1, -1)
            await expect.poll(finish).toMatchObject({ collision: { x: 11, y: 19 } })
            await drag('충돌 모양 크기', -1, -1)
            await expect.poll(finish).toMatchObject({ collision: chosenProp.collision })
            await button(page, '빛 위치 편집').click()
            await drag('빛 위치 끌기', 2, -1)
            await expect.poll(finish).toEqual(chosenProp)
            const canvasBounds = await box(page, '.ws-canvas')
            await button(page, '빛 끄기').click()
            await expect.poll(finish).toMatchObject({ light: null })
            await expect(button(page, '빛 위치 편집')).toBeDisabled()
            expect(await box(page, '.ws-canvas')).toEqual(canvasBounds)
            await page.locator('.ws-status').getByRole('button', { name: '되돌리기', exact: true }).click()
          }
          await expect.poll(finish).toEqual(expected)
          await recordShot(page, isItem ? '01-item' : '02-prop')
          await shot(page, isItem ? 'i7a-item' : 'i7a-prop')
          const target = { root, assetId: sample.id, stageId: isItem ? '05-item' : '05-prop' }
          await expect.poll(async () => (await openStage(target)).checks?.checks.find(({ id }) => id === 'finish-run')?.ok ?? true).toBe(true)
          const stage = await openStage(target)
          if (stage.confirmReason) {
            await button(page, '마무리 설정').click()
            await page.getByLabel('검사 결과를 보고 확정하는 까닭').fill('마무리 좌표 검사')
            await button(page, '마무리 설정').click()
          }
          await expect(button(page, '2판으로 확정'), JSON.stringify({ name: sample.name, state: stage.state, why: stage.confirmWhy, held: stage.heldWhy, checks: stage.checks?.checks.filter(({ ok }) => !ok) })).toBeEnabled()
          const expectedHash = documentHash((await sample.store.readDraft()).document)
          await button(page, '2판으로 확정').click()
          await expect.poll(async () => (await sample.store.latestVersion())?.version).toBe(2)
          const version = await sample.store.readVersion(2)
          expect(version).toMatchObject({ documentHash: expectedHash, document: { finish: expected } })
          await button(page, '게임에 보내기').click()
          await expect.poll(async () => existsSync(join(fixture.bundleDir(sample.id), 'export.json')), { timeout: 20_000 }).toBe(true)
          const dir = fixture.bundleDir(sample.id)
          const kind = isItem ? 'item' : 'prop'
          const names = KIND_BUNDLE_FILES[kind]
          const manifest = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')) as ExportJson
          expect(manifest).toMatchObject({ assetId: sample.id, kind, name: sample.name, exportVersion: 1 })
          expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', names.json, names.picture].sort())
          for (const [name, hash] of Object.entries(manifest.files)) expect(sha256(await readFile(join(dir, name)))).toBe(hash)
          expect(JSON.parse(await readFile(join(dir, names.json), 'utf8'))).toMatchObject(isItem
            ? { size: 32, grip: [17, 19] }
            : { anchor: [17, 29], collision: chosenProp.collision, light: { at: [18, 15], radius: 96, color: '#ffd78a' } })
          const picture = decodePng(await readFile(join(dir, names.picture)))
          expect(pixelAt(picture, 16, isItem ? 17 : 21)).toBe(colors[1])
          await button(page, '라이브러리').first().click()
        }
        await navigate(page, unmarked.name)
        const target = { root, assetId: unmarked.id, stageId: '05-item' }
        const draft = await unmarked.store.readDraft()
        expect(draft.document.finish).toBeUndefined()
        const requested = await page.evaluate((request) => window.aixelRuns.startRun(request), {
          target, task: { kind: 'stage' }, seenDraftHash: documentHash(draft.document),
          worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'medium' } }
        } satisfies RunStartRequest)
        expect(requested.ok).toBe(true)
        await expect(page.getByText(/값 없음.*AI 작업본에 저장되지 않은 값/)).toBeVisible({ timeout: 20_000 })
        expect((await unmarked.store.readDraft()).document.finish).toBeUndefined()

        const picture = (await page.getByRole('img', { name: '아이템 작업본' }).boundingBox())!
        const place = (x: number, y: number) =>
          page.mouse.click(picture.x + x * picture.width / 32, picture.y + y * picture.height / 32)
        await button(page, '기준점').click()
        await expect(page.locator('.ws-info')).toContainText('기준점 16, 32 (저장 전)')
        const anchorHandle = button(page, '기준점 끌기')
        await anchorHandle.click()
        await expect(page.locator('.ws-info')).toContainText('기준점 16, 32 · 잡는 점 없음')
        const defaultDraft = await unmarked.store.readDraft()
        expect(defaultDraft.document.finish).toEqual({ kind: 'item', grip: null, anchor: { x: 16, y: 32 } })
        await anchorHandle.click()
        expect((await unmarked.store.readDraft()).history.done).toEqual(defaultDraft.history.done)
        await place(18, 29)
        await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 없음')
        await button(page, '잡는 점').click()
        await place(17.5, 19.5)
        await expect.poll(async () => (await unmarked.store.readDraft()).document.finish).toEqual(chosenItem)
        await expect.poll(async () => (await openStage(target)).checks?.checks.find(({ id }) => id === 'finish-run')?.ok).toBe(true)
        const redo = await page.evaluate((request) => window.aixelRuns.startRun(request), {
          target, task: { kind: 'redo', redo: { kind: 'reason', reason: '점 다시 확인' } },
          seenDraftHash: documentHash((await unmarked.store.readDraft()).document),
          worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'medium' } }
        } satisfies RunStartRequest)
        if (!redo.ok) throw new Error(redo.error)
        await expect.poll(() => page.evaluate(({ target, runId }) => window.aixelRuns.assetRuns(target.root, target.assetId)
          .then((runs) => runs.find((run) => run.runId === runId)), { target, runId: redo.run.runId }), { timeout: 20_000 })
          .toMatchObject({ state: 'failed', failure: { reason: '값 없음' } })
        expect((await unmarked.store.readDraft()).document.finish).toEqual(chosenItem)
        await button(page, '1판으로 확정').click()
        await expect.poll(async () => (await unmarked.store.latestVersion())?.document.finish).toEqual(chosenItem)
        await button(page, '라이브러리').first().click()

        await page.evaluate(({ root, assetId }) => localStorage.setItem(`aixel.workspace.place:${root}|${assetId}|05-item`,
          JSON.stringify({ assetId, stageId: '05-item', itemAnchor: { x: 10, y: 30 } })), { root, assetId: spare.id })
        await navigate(page, spare.name)
        await expect(page.locator('.ws-info')).toContainText('기준점 10, 30 · 잡는 점 15, 20')
        const canvasBounds = await box(page, '.ws-canvas')
        const history = (await spare.store.readDraft()).history.done
        await button(page, '손에 쥔 참고').click()
        await expect(page.getByRole('img', { name: '톨', exact: true })).toBeVisible()
        await expect(page.getByRole('img', { name: '손에 쥔 아이템', exact: true })).toBeVisible()
        await expect(page.getByRole('group', { name: '그리는 순서 바꾸기' })).toBeVisible()
        await expect(button(page, '잡는 점 끌기')).toHaveCount(0)
        expect(await box(page, '.ws-canvas')).toEqual(canvasBounds)
        expect((await spare.store.readDraft()).history.done).toEqual(history)
        await recordShot(page, '03-holder')
        await shot(page, 'i7a-held-preview')
        await button(page, '기준점').click()
        await drag('기준점 끌기', 8, -1)
        await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 15, 20')
        await button(page, '점 빼기').click()
        await expect.poll(async () => (await spare.store.readDraft()).document.finish).toEqual({ ...initialItem, anchor: null })
        await expect(page.locator('.ws-info')).toContainText('기준점 16, 32 (저장 전) · 잡는 점 15, 20')
        await page.locator('.ws-status').getByRole('button', { name: '되돌리기', exact: true }).click()
        await expect.poll(async () => (await spare.store.readDraft()).document.finish).toEqual({ ...initialItem, anchor: { x: 18, y: 29 } })
        await expect(page.locator('.ws-info')).toContainText('기준점 18, 29 · 잡는 점 15, 20')
        await button(page, '라이브러리').first().click()
        await navigate(page, prop.name)
        await page.getByRole('region', { name: '소품 속성' }).getByRole('button', { name: '그림판 크기', exact: true }).click()
        await expect(currentStage(page)).toContainText('손질')
        await expect(page.getByRole('spinbutton', { name: '가로 칸' })).toBeVisible()
        await recordShot(page, '04-resize')
        await page.getByRole('spinbutton', { name: '가로 칸' }).fill('2')
        await button(page, '바꾸고 손질 확정').click()
        const touch = new StageStore<PixelDocument>(prop.asset, '04-touch')
        await expect.poll(async () => {
          const version = await touch.latestVersion()
          return { version: version?.version, width: version?.document.width }
        }).toEqual({ version: 2, width: 64 })
      } finally {
        if (record) await page.screencast.stop()
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F3: 잡는 점이 충돌하면 주 버튼으로 적용할 픽셀만 받는다', async () => {
  const { fixture, open } = await tallCopy('W81 F3 마무리 충돌')
  const { root } = fixture.library
  const color = '#c0602e'
  try {
    // Load completed results from disk to exercise the normal comparison and acceptance IPC.
    // The current grip-only CLI scope could not itself generate the mixed result.
    const cases: { name: string; withPixel: boolean; asset: Awaited<ReturnType<typeof openAsset>>;
      store: StageStore<PixelDocument>; mine: KindFinish }[] = []
    for (const withPixel of [false, true]) {
      const name = withPixel ? '픽셀과 점이 다른 단검' : '점만 다른 단검'
      const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
        settings: { kind: 'item', item: { size: 32, held: true, madeFor: null } } })
      const assetId = asset.meta.assetId
      const target = { root, assetId, stageId: '05-item' }
      const image = blankImage(32, 32)
      setPixel(image, 15, 20, color)
      const icon = pixelDocument(32, 32, [color], await asset.blobs.put(encodePng(image), 'png'))
      const base: PixelDocument = { ...icon, finish: { kind: 'item', grip: { x: 15, y: 20 } } }
      const mine: KindFinish = { kind: 'item', grip: { x: 16, y: 20 } }
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(icon, 'human')
      const version = await touch.commitVersion('human')
      const pin = { assetId, stageId: '04-touch', version: version.version, hash: version.documentHash }
      const store = new StageStore<PixelDocument>(asset, target.stageId)
      await store.createDraft(base, 'human', { inputs: [pin], startedFrom: pin })
      const baseHash = documentHash(base)
      const request: RunStartRequest = { target, task: { kind: 'stage' }, seenDraftHash: baseHash,
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } }
      const prepared = await prepareStageRun(request, { pythonPath })
      const runId = withPixel ? 'f3-grip-with-pixel' : 'f3-grip-only'
      await createAiDraft(asset, target.stageId, runId, base)
      const pixel: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1',
        cells: [{ x: 16, y: 20, before: null, after: color }] }
      await openAiDraft(asset, target.stageId, runId).saveEdit({ author: `run:${runId}`, baseHash, reason: '잡는 점 옮기기',
        changes: [finishEdit(base, { kind: 'item', grip: { x: 17, y: 20 } }), ...(withPixel ? [pixel] : [])] })
      await store.saveEdit({ author: 'human', baseHash, changes: [finishEdit(base, mine)] })
      const now = new Date().toISOString()
      const view: RunView = { runId, number: withPixel ? 2 : 1, target, task: request.task, worker: request.worker,
        state: 'done', stopping: false, ahead: null, queuedAt: now, startedAt: now, endedAt: now, message: null,
        progress: { done: null, total: null, lastLine: '', lastLineAt: null }, failure: null, cancelReason: null,
        decision: 'waiting', baseHash, refused: [], lateResultRefused: false }
      const folder = join(asset.dir, 'runs', runId)
      await mkdir(folder, { recursive: true })
      await writeJsonAtomic(join(folder, 'run.json'), {
        version: 1, view, request, aiDraft: aiDraftStageId(target.stageId, runId), fresh: false, candidateIds: [], owner: null
      })
      await writeJsonAtomic(join(folder, 'prepared.json'), serializePreparedRun(prepared))
      cases.push({ name, withPixel, asset, store, mine })
    }
    await open(async (page) => {
      for (const { name, withPixel, asset, store, mine } of cases) {
        await page.getByRole('button', { name, exact: true }).click()
        await openF3Stage(page, '마무리')
        const take = page.locator('.ws-bar').getByRole('button', { name: '픽셀만 받기', exact: true })
        if (withPixel) {
          await expect(take).toBeEnabled()
          await take.click()
        } else {
          await expect(take).toBeDisabled()
          await expect(take).toHaveAttribute('title', '받을 픽셀 없음')
        }
        await expect.poll(async () => {
          const { document } = await store.readDraft()
          return { finish: document.finish, pixel: pixelAt(await body(asset, document), 16, 20) }
        }).toEqual({ finish: mine, pixel: withPixel ? color : null })
        await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F3: 레이어 소품의 마스크 크기를 바꾸고 그린 마스크를 레이어에 넣는다', async () => {
  const { fixture, open } = await tallCopy('W81 F3 레이어 소품')
  const { root } = fixture.library
  try {
    const { asset } = await createKindAsset({
      root, name: '물줄기 소품', request: '폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2,
        view: 'quarter', light: null, exitFrame: false } }
    })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const rock = blankImage(80, 104)
    setPixel(rock, 40, 80, '#6b625a')
    await touch.createDraft(pixelDocument(rock.width, rock.height, ['#6b625a'], await asset.blobs.put(encodePng(rock), 'png')), 'human')
    await touch.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: '04-layers' }
    await openStage(target)
    const layer = new StageStore<PixelDocument>(asset, target.stageId)
    const stream = async () => (await layer.readDraft()).document.layered?.layers.find(({ id }) => id === 'stream')?.body
    await open(async (page) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('물줄기 소품').click()
      await openF3Stage(page, '레이어 편집')
      await page.getByTestId('layer-row-stream').locator('.layer-pick').click()
      await page.getByLabel('마스크 가로').fill('24')
      await page.getByLabel('마스크 세로').fill('42')
      await button('판 크기 바꾸기').click()
      await expect.poll(stream).toMatchObject({ kind: 'scroll', width: 24, height: 42, mask: null })
      await button('마스크 직접 그리기').click()
      await expect(button('레이어에 넣기')).toBeVisible()
      await button('지우개').click()
      await page.locator('.ed-canvas-area .ed-hit').click()
      const record = process.env.AIXEL_F3_RECORD
      if (record) await page.screenshot({ path: join(record, '07-prop-mask.png') })
      await button('레이어에 넣기').click()
      await expect(currentStage(page)).toContainText('레이어 편집')
      await expect.poll(stream).toMatchObject({ kind: 'scroll', width: 24, height: 42,
        mask: { hash: expect.any(String), ext: 'png' } })
      const body = await stream()
      if (body?.kind !== 'scroll' || !body.mask) throw new Error('저장한 마스크가 없습니다.')
      const mask = decodePng(await asset.blobs.get(body.mask))
      const visible = mask.data.filter((value, index) => index % 4 === 3 && value > 0).length
      expect(visible).toBe(24 * 42 - 1)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F3: 2D 보정 결과를 비교하고 받은 뒤 다듬기로 돌아간다', async () => {
  const { fixture, open } = await tallCopy('W81 F3 2D 보정')
  const root = fixture.library.root
  try {
    const { asset } = await createKindAsset({
      root, name: '붉은 등불', request: '유리 등불', gameId: null, method: 'paint', settings: {
        kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view: 'side',
          light: null, exitFrame: false }
      }
    })
    const image = blankImage(64, 64)
    for (let y = 10; y < 54; y++) for (let x = 12; x < 52; x++) setPixel(image, x, y, '#c0602e')
    const doc = await paintDocumentFromPng(encodePng(image), asset.blobs, '유리')
    const design = new StageStore<PaintDocument>(asset, '01-design')
    await design.createDraft(doc, 'human')
    await design.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: '02-refine' }
    const refine = new StageStore<PaintDocument>(asset, target.stageId)
    const initial = await openStage(target)
    await confirmStage(target, initial.draft!.documentHash)

    const temp = dirname(fixture.userData)
    const script = join(temp, 'recolor.py')
    await writeFile(script, [
      'from PIL import Image',
      'import sys',
      'source = Image.open(sys.argv[1]).convert("RGBA")',
      'recolor = Image.new("RGBA", source.size, (50, 144, 193, 0))',
      'recolor.putalpha(source.getchannel("A"))',
      'recolor.save(sys.argv[2])'
    ].join('\n'))
    const codex = join(temp, 'bin', 'codex')
    const standIn = await readFile(codex, 'utf8')
    await writeFile(codex, standIn.replace('\nFAKE_PLAN=', `
if [ -f "$dir/source-candidate.png" ]; then
  mkdir -p "$dir/out"
  "$AIXEL_TEST_PYTHON" "${script}" "$dir/source-candidate.png" "$dir/out/candidate-1.png" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi
FAKE_PLAN=`))

    await open(async (page) => {
      const record = process.env.AIXEL_F3_RECORD
      if (record) await page.screencast.start({ path: join(record, '02-paint.webm'), size: { width: 1280, height: 720 } })
      try {
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        await button('붉은 등불').click()
        await openF3Stage(page, '다듬기')
        await button('2D 편집기 열기').click()
        await expect(page.locator('.f3-paint')).toBeVisible()
        const canvas = page.locator('.pe-canvas')
        await expect(canvas).toBeVisible()
        const layers = page.getByRole('region', { name: '레이어 목록' })
        await expect(layers).toBeVisible()
        await expectKindLayout(page)
        const workspaceCanvas = await box(page, '.f3-paint .ws-canvas')
        await layers.getByRole('button', { name: '레이어 추가', exact: true }).click()
        await expect(layers.getByRole('button', { name: '레이어 2 · 100%', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await layers.locator('.pe-layer').last().click()
        await page.getByRole('region', { name: '마스크' }).getByRole('button', { name: '마스크 추가', exact: true }).click()
        await expect(button('마스크 붓')).toHaveAttribute('aria-pressed', 'true')
        await page.getByLabel('붓 크기').selectOption('16')
        expect(await box(page, '.f3-paint .ws-canvas')).toEqual(workspaceCanvas)
        const picture = (await canvas.boundingBox())!
        await page.mouse.move(picture.x + picture.width * 0.45, picture.y + picture.height * 0.48)
        await page.mouse.down()
        await page.mouse.move(picture.x + picture.width * 0.55, picture.y + picture.height * 0.52, { steps: 5 })
        await page.mouse.up()
        const current = async () => (await refine.readDraft()).document
        await expect.poll(async () => (await current()).redrawMask?.layerId).toBe(doc.layers[0].id)
        expect((await current()).layers).toHaveLength(2)
        const oldTiles = (await current()).layers[0].tiles
        await shot(page, 'i7a-paint')
        await button('다시 요청 · AI').click()
        await page.getByLabel('수정 이유').fill('유리 가운데를 파랗게')
        await button('다시 그리기 · AI').click()
        const separator = button('전후 비교 선')
        await expect(separator).toBeVisible({ timeout: 45_000 })
        await separator.press('ArrowRight')
        await expect(page.locator('.pic-line')).toHaveAttribute('style', 'left: 52%;')
        if (record) await page.screenshot({ path: join(record, '05-paint-compare.png') })
        expect(await box(page, '.f3-paint .ws-canvas')).toEqual(workspaceCanvas)
        await shot(page, 'i7a-paint-compare')
        await button('받아들이기').click()
        await expect.poll(async () => (await current()).layers[0].tiles).not.toEqual(oldTiles)
        const accepted = documentHash(await current())
        await button('확대').click()
        await expect(page.getByText('64×64px · 125%', { exact: true })).toBeVisible()
        await button('단계 화면으로').click()
        await expect(currentStage(page)).toContainText('다듬기')
        await button('2D 편집기 열기').click()
        await expect(canvas).toBeVisible()
        await expect(page.getByText('64×64px · 125%', { exact: true })).toBeVisible()
        expect(documentHash(await current())).toBe(accepted)
        await button('배경 지우기로').click()
        await expect(page.locator('.f3-paint')).toBeHidden()
        await expect(currentStage(page)).toContainText('배경 지우기')
        const confirmed = await refine.latestVersion()
        expect(confirmed?.version).toBe(2)
        expect(confirmed?.documentHash).toBe(documentHash(paintVersionDocument(await current())))
        await openF3Stage(page, '다듬기')
        await button('2D 편집기 열기').click()
        await button('배경 지우기로').click()
        await expect(page.locator('.f3-paint')).toBeHidden()
        await expect(currentStage(page)).toContainText('배경 지우기')
        expect((await refine.latestVersion())?.version).toBe(2)

        const backgroundEntries = [
          button('배경 지우기 단계'),
          page.locator('.f3-paint .ws-tabs').getByRole('button', { name: /^배경 지우기/ }),
        ]
        for (const [index, entry] of backgroundEntries.entries()) {
          await openF3Stage(page, '다듬기')
          await button('2D 편집기 열기').click()
          await button('붓').click()
          const previousHash = documentHash(await current())
          await canvas.click({ position: { x: 8 + 32 * index, y: 8 } })
          await expect.poll(async () => documentHash(await current())).not.toBe(previousHash)
          await entry.click()
          await expect(page.locator('.f3-paint')).toBeHidden()
          await expect(currentStage(page)).toContainText('배경 지우기')
          expect(await refine.latestVersion()).toMatchObject({
            version: 3 + index, documentHash: documentHash(paintVersionDocument(await current()))
          })
        }
      } finally {
        if (record) await page.screencast.stop()
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F3: 3D 장면에서 고른 방향과 컷을 픽셀 디자인 원본으로 넘긴다', async () => {
  test.setTimeout(180_000)
  const { fixture, open } = await tallCopy('W81 F3 3D 장면')
  const { library } = fixture
  try {
    const asset = await importScene(library, { file: resolve('tests/fixtures/m9-3d/Fox.glb'), name: '여우 모형' })
    const assetId = asset.meta.assetId
    const target = { root: library.root, assetId, stageId: SCENE_STAGES.motion }
    const model = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
    const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
    await camera.createDraft({
      ...model, model: { ...model.model, scale: 0.01 },
      camera: { ...model.camera, projection: { kind: 'orthographic', span: 5 } },
      takes: [...model.takes, { id: 'walk', kind: 'motion', loop: true,
        clip: { modelHash: model.model.blob.hash, clipIndex: 1 },
        frames: [0, 300].map((takenAtMs) => ({ takenAtMs, durationMs: 110 }))
      }]
    }, 'human')
    const v1 = await camera.commitVersion('human')
    const input = { assetId, stageId: SCENE_STAGES.camera, version: v1.version, hash: v1.documentHash }
    const motion = new StageStore<SceneDocument>(asset, target.stageId)
    const ids = await listAssetIds(library)
    await open(async (page) => {
      for (const [stageId, takeId] of [[SCENE_STAGES.render, 'still'], [SCENE_STAGES.motion, 'walk']] as const) {
        const target = { root: library.root, assetId, stageId }
        const request: RunStartRequest = { target, worker: { type: 'app', job: 'render', name: '3D 렌더' },
          task: { kind: 'method', payload: { scope: 'all', takeId, input } }, inputVersion: 1, seenDraftHash: null }
        const started = await page.evaluate((request) => window.aixelRuns.startRun(request), request)
        if (!started.ok) throw new Error(started.error)
        const runId = started.run.runId
        await expect.poll(() => page.evaluate(({ target, runId }) => window.aixelRuns.assetRuns(target.root, target.assetId)
          .then((runs) => runs.find((run) => run.runId === runId)?.state), { target, runId }), { timeout: 45_000 }).toBe('done')
        const reply = await page.evaluate((id) => window.aixelRuns.runResult(id), runId)
        if (!reply.ok || !reply.result) throw new Error(reply.ok ? '렌더 결과 없음' : reply.error)
        const { aiHash, draftHash } = reply.result
        const taken = await page.evaluate((request) => window.aixelRuns.acceptRun(request), { runId, aiHash, draftHash, picks: [] })
        if (!taken.ok) throw new Error(taken.error)
        await confirmStage(target, documentHash((await new StageStore<SceneDocument>(asset, stageId).readDraft()).document))
      }
    })
    const version = await motion.readVersion(1)
    const source = { assetId, stageId: target.stageId, version: version.version, hash: version.documentHash }
    await open(async (page) => {
      const record = process.env.AIXEL_F3_RECORD
      if (record) await page.screencast.start({ path: join(record, '03-scene.webm'), size: { width: 1280, height: 720 } })
      try {
        await page.getByRole('button', { name: '여우 모형', exact: true }).click()
        await openF3Stage(page, '렌더')
        await expect(page.getByText('컷이 하나라 재생 없음')).toBeVisible()
        await expectKindLayout(page, true)
        const stillTimeline = await box(page, '.ws-timeline')
        const stillHead = await box(page, '.wt-controls')
        for (const name of ['재생', '이전 컷', '다음 컷', '반복']) {
          await expect(page.locator('.wt-controls').getByRole('button', { name, exact: true })).toBeDisabled()
        }
        await expect(page.getByLabel('재생 속도')).toBeDisabled()
        await shot(page, 'i7a-scene-still')
        await openF3Stage(page, '동작')
        const directions = page.getByRole('group', { name: '방향', exact: true })
        await expect(directions.getByRole('button')).toHaveCount(4)
        const canvasBounds = await box(page, '.ws-canvas')
        const west = directions.getByRole('button', { name: '서', exact: true })
        await west.click()
        await expect(west).toHaveAttribute('aria-pressed', 'true')
        const anchor = version.document.render?.pictureSet.anchor
        expect(anchor).toBeTruthy()
        await expect(page.locator('.f3-mark-anchor[title="기준점"]')).toBeVisible()
        await expect(page.getByRole('region', { name: '렌더 속성' })).toContainText(`${anchor?.x}, ${anchor?.y}`)
        expect(await box(page, '.ws-canvas')).toEqual(canvasBounds)
        await expectKindLayout(page, true)
        expect(await box(page, '.ws-timeline')).toEqual(stillTimeline)
        expect(await box(page, '.wt-controls')).toEqual(stillHead)
        await test.step('3D 시간표의 두 컷에 그림 전체가 들어간다', async () => {
          const cuts = page.getByRole('button', { name: /^서 · 컷 [12]$/ })
          await expect(cuts.locator('img')).toHaveCount(2)
          await expect.poll(() => cuts.locator('img').evaluateAll((images) => images.map((image) => {
            if (!(image instanceof HTMLImageElement) || !image.parentElement || !image.naturalWidth) return false
            const thumb = image.getBoundingClientRect()
            const cell = image.parentElement.getBoundingClientRect()
            return thumb.width > 0 && thumb.height > 0 && thumb.left >= cell.left && thumb.top >= cell.top &&
              thumb.right <= cell.right && thumb.bottom <= cell.bottom && getComputedStyle(image).objectFit === 'contain'
          }))).toEqual([true, true])
        })
        await page.getByRole('button', { name: '서 · 컷 2', exact: true }).click()
        await expect(page.locator('.ws-info')).toContainText('서 · 컷 2/2')
        await test.step('W87 시간표 머리로 렌더 컷을 넘기고 재생한다: 멈추면 보던 컷에 남는다', async () => {
          const head = page.locator('.wt-controls')
          const press = (name: string) => head.getByRole('button', { name, exact: true }).click()
          const info = page.locator('.ws-info')
          await expect(page.locator('.ws-bar').getByRole('button', { name: /^(재생|멈춤)$/ })).toHaveCount(0)
          await press('다음 컷')
          await expect(info).toContainText('서 · 컷 1/2')
          await press('이전 컷')
          await expect(info).toContainText('서 · 컷 2/2')
          // 멈춰 두지 않으면 누르고 고르는 데 걸린 실제 시간만큼도 재생이 나아간다.
          const now = Date.now()
          await page.clock.install({ time: now })
          await page.clock.pauseAt(now + 60_000)
          await page.getByLabel('재생 속도').selectOption('0.5')
          await press('재생')
          await page.clock.runFor(150)
          await expect(info).toContainText('서 · 컷 2/2')
          await page.clock.runFor(100)
          await expect(info).toContainText('서 · 컷 1/2')
          await press('멈춤')
          await page.clock.runFor(500)
          await expect(info).toContainText('서 · 컷 1/2')
          await expect(info).toContainText('반복 재생')
          await press('반복')
          await expect(info).toContainText('한 번 재생')
          await press('재생')
          await page.clock.runFor(230)
          await expect(info).toContainText('서 · 컷 2/2')
          await page.clock.runFor(230)
          await expect(head.getByRole('button', { name: '재생', exact: true })).toBeVisible()
          await expect(info).toContainText('서 · 컷 2/2')
          // 재생 중 속도나 반복을 바꾸면 보던 컷의 남은 시간만 기다린다(컷 하나 110ms).
          await press('이전 컷')
          await page.getByLabel('재생 속도').selectOption('1')
          await press('재생')
          await page.clock.runFor(90)
          await page.getByLabel('재생 속도').selectOption('0.25')
          await page.clock.runFor(50)
          await expect(info).toContainText('서 · 컷 1/2')
          await page.clock.runFor(50)
          await expect(info).toContainText('서 · 컷 2/2')
          await page.clock.runFor(340)
          await press('반복')
          await expect(info).toContainText('반복 재생')
          await page.clock.runFor(40)
          await expect(info).toContainText('서 · 컷 2/2')
          await page.clock.runFor(80)
          await expect(info).toContainText('서 · 컷 1/2')
          await press('멈춤')
          await press('다음 컷')
          await page.clock.resume()
        })
        await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await page.getByRole('button', { name: '여우 모형', exact: true }).click()
        await openF3Stage(page, '동작')
        await expect(page.locator('.ws-info')).toContainText('서 · 컷 2/2')
        if (record) await page.screenshot({ path: join(record, '06-scene-cut.png') })
        await shot(page, 'i7a-scene-motion')
        await page.getByRole('button', { name: '픽셀 캐릭터 만들기', exact: true }).click()
        await expect(page.getByRole('heading', { name: '새 에셋 만들기' })).toBeVisible()
        await expect(page.locator('.new-design-preview img')).toBeVisible()
        await page.locator('#new-name').fill('서쪽을 보는 여우')
        await page.getByRole('button', { name: '에셋 만들기', exact: true }).click()
        await expect.poll(async () => (await listAssetIds(library)).filter((id) => !ids.includes(id)).length).toBe(1)
        const [created] = (await listAssetIds(library)).filter((id) => !ids.includes(id))
        const pixel = await openAsset(library, created)
        await expect.poll(() => readAssetInputs(pixel)).toMatchObject([{
          slot: 'design', version: source, pick: { design: { direction: 'w', frame: 1 } }
        }])
        const chosen = version.document.render?.pictureSet.directions.find(({ id }) => id === 'w')?.frames[1].blob
        expect(chosen).toBeDefined()
        await openStage({ root: library.root, assetId: created, stageId: '01-design' })
        expect((await readCandidates(pixel)).map(({ blob }) => blob)).toContain(chosen?.hash)
      } finally {
        if (record) await page.screencast.stop()
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F2: 동작 0개 → 자세만 보내기 → 첫 걷기 6컷 → 칠하기 · 복귀 → 걷기 보내기', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W81 F2 걷기')
  try {
    const motionStage = async () => {
      const asset = await openAsset(fixture.library, assetId)
      const id = asset.meta.motions['걷기']
      return new StageStore<PixelDocument>(asset, `motion-${id}`)
    }
    const draftHash = async () => documentHash((await (await motionStage()).readDraft()).document)
    /** Each cut's drawn pixels, by cut id. */
    const cutCels = async () => {
      const doc = (await (await motionStage()).readDraft()).document
      return Object.fromEntries(doc.frames.map(({ id }) => [id, JSON.stringify(drawnLayer(doc)?.cels[id] ?? null)]))
    }
    const bundle = async () => JSON.parse(await readFile(join(fixture.bundleDir(assetId), 'export.json'), 'utf8')) as ExportJson
    let walkPlace = { zoom: '', cut: '' }
    let edited = { before: '', painted: '' }

    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      // 1. No motion: the first motion is the one next action.
      await expectNewMotion(page)
      await expect(next).toHaveText('계획 요청 · AI')
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('동작 없음')
      await expect(page.locator('.ws-next')).toHaveCount(1)
      // W82: 만들 동작과 방향은 경로 메뉴에서 고르고, 고른 이름이 경로에 보인다.
      await expect(page.locator('.ws-crumb-menu').first()).toHaveText(/동작 없음 · 걷기/)
      await expect(page.getByRole('group', { name: '만들 동작' })).toHaveCount(0)
      // 1280×760에서 둘째 줄 도구 값이 넘치지 않는다(가려져 못 누르는 단추 없음).
      await page.setViewportSize({ width: 1280, height: 760 })
      await expect(page.locator('.ws-task')).toHaveCount(0)
      expect((await box(page, '.ws-map')).height).toBe(48)
      expect((await box(page, '.ws-todo')).height).toBe(52)
      expect((await box(page, '.ws-canvas')).height).toBeGreaterThanOrEqual(400)
      await expect.poll(() => page.locator('.ws-bar-tools').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await page.setViewportSize({ width: 1280, height: 720 })
      await shot(page, '1-first-motion')

      // 자세만 보내기는 곁 칸 없이 지도에서 그림 칸만큼 넓게 열린다.
      const wide = await box(page, '.ws-canvas-area')
      const previous = (await currentStage(page).textContent()) ?? '새 동작'
      const sendTab = page.locator('.ws-map [data-tab="send"]')
      await sendTab.focus()
      await page.keyboard.press('Enter')
      const send = page.getByRole('region', { name: '게임에 보내기', exact: true })
      await expect(send).toContainText('동작 없음 · 자세만')
      await expect(sendTab).toBeFocused()
      await expect(page.locator('.ws-side')).toHaveCount(0)
      const area = await box(page, '.send-step')
      expect(area.width).toBeGreaterThanOrEqual(wide.width)
      const picture = await box(page, '.send-step-picture')
      expect(Math.abs(picture.x + picture.width / 2 - (area.x + area.width / 2))).toBeLessThanOrEqual(2)
      await expect(next).toHaveText('보내기')
      await shot(page, '2-pose-send')
      await next.click()
      await expect(send.getByRole('region', { name: '보낸 묶음' })).toContainText('1번째 묶음')
      expect(Object.keys((await bundle()).motions)).toEqual(['기준그림'])
      await openTab(page, previous)
      await expect(send).toHaveCount(0)
      expect(await box(page, '.ws-canvas-area')).toEqual(wide)

      // 2. 걷기 만들기: the app builds the poses, the stand-in Codex draws the six cuts.
      await makeFromModel(page)
      // W87: 새 동작 자리 시간표에도 원본 컷이 있어, 동작이 열려 이름 칸이 사라지기를 먼저 기다린다.
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 300_000 })
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(page.locator('.ws-crumb-menu').nth(1)).toContainText('기준 방향')
      await expectMotion(page, '걷기')
      // New cuts are not reviewed yet: the picture review comes before 「걷기 확정」.
      await expect(next).toHaveText('검토 요청 · AI')
      const draft = (await (await motionStage()).readDraft()).document
      expect(draft.frames).toHaveLength(6)
      await shot(page, '3-walk')

      // Cut 6 at once, no 「편집기에서 손질」: the stroke lands on cut 6 alone; undo and redo by the draft's hash.
      await page.locator('.wt-cut').nth(5).click()
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toContainText('컷 6')
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const before = await draftHash()
      const celsBefore = await cutCels()
      const canvas = await box(page, '.ws-canvas-area canvas')
      const spot = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height * 0.15 }
      // While cut 1 is being shown (its answer held), a stroke is refused, not saved on cut 6.
      const switching = await pauseIpc(app, EDITOR_IPC.act, { before: true })
      await page.locator('.wt-cut').nth(0).click()
      await switching.wait()
      await page.mouse.click(spot.x, spot.y)
      await expect(page.locator('.ws-state, .ws-note').filter({ hasText: '컷 바꾸는 중' }).first()).toBeVisible()
      await switching.resume()
      await expect(page.locator('.wt-cut').nth(0)).toHaveAttribute('aria-pressed', 'true')
      expect(await draftHash()).toBe(before)
      await page.locator('.wt-cut').nth(5).click()
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.click(spot.x, spot.y)
      await expect.poll(draftHash).not.toBe(before)
      const painted = await draftHash()
      const celsPainted = await cutCels()
      expect(Object.keys(celsPainted).filter((id) => celsPainted[id] !== celsBefore[id])).toEqual(['c6'])
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(draftHash).toBe(before)
      await page.getByRole('button', { name: '다시 하기' }).last().click()
      await expect.poll(draftHash).toBe(painted)
      edited = { before, painted }
      walkPlace = { zoom: (await page.locator('.ws-info').textContent()) ?? '', cut: '컷 6' }
      await shot(page, '4-painted')

      // 3. To the library and back: the same motion, cut and zoom.
      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toHaveText(walkPlace.zoom)
      // The painted cut is kept.
      expect(await draftHash()).toBe(edited.painted)
    })

    // The app opened again: the same motion and cut.
    await open(async (page, app) => {
      // The confirm question (지금 작업본을 새 판으로 확정할까요?) answers 「판 확정」.
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toContainText(walkPlace.cut)
      expect(await draftHash()).toBe(edited.painted)
      await shot(page, '5-reopened')
      // Undo still reaches the stroke after reopening; back to the walk as built (the test pixel would get a
      // picture-check note before 걷기 확정).
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('검토 요청 · AI')
      const reading = await pauseIpc(app, MOTIONS_IPC.open)
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(draftHash).toBe(edited.before)
      // While the motion is read again for the undone draft, 걷기 확정 cannot be pressed in place of 검토 요청.
      await reading.wait()
      await expect(next).toBeDisabled()
      await reading.resume()

      // 4. The painted draft asks for a picture review first, then 걷기 확정; 게임에 보내기 is next.
      await expect(next).toHaveText('검토 요청 · AI')
      await expect(page.locator('.ws-state')).toContainText('검토')
      await next.click()
      await expect(next).toHaveText('걷기 확정', { timeout: 120_000 })
      await next.click()
      await expect.poll(async () => (await (await motionStage()).latestVersion())?.version ?? 0, { timeout: 60_000 }).toBe(1)
      await expect(next).toHaveText('게임에 보내기')
      await next.click()
      const send = page.getByRole('region', { name: '게임에 보내기', exact: true })
      await expect(send).toContainText('걷기 · 1판 · 6컷')
      await shot(page, '6-walk-send')
      await next.click()
      await expect(send.getByRole('region', { name: '보낸 묶음' })).toContainText('2번째 묶음')
      const sent = await bundle()
      // As on the old send: the 기준 그림 and the walk.
      expect(Object.keys(sent.motions).sort()).toEqual(['걷기', '기준그림'])
      const version = (await (await motionStage()).latestVersion())!
      expect(version.document.frames.map(({ id }) => id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
      expect(sent.motions['걷기'].cutIds).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])

      // 다시 연 앱에서도 시트 방식의 몸 확정 조건을 검사한다.
      await page.locator('.ws-map [data-tab="new"]').click()
      await openSheetSource(page)
      // 리뷰 1: a pose edit is read again: confirming waits for the pose task's own steps and 새 동작 is held; undoing it
      // brings the confirmed pose back.
      await openTab(page, /^부위$/)
      await expect(currentStage(page)).toHaveText('부위')
      await expect(next).toHaveText('걷기 열기')
      await openTab(page, /^관절/)
      await page.getByRole('button', { name: '부위', exact: true }).click()
      await page.locator('.wa-pick-group', { hasText: '오른팔' }).click()
      await page.locator('.wa-pick-row b', { hasText: '오른 아래팔' }).click()
      await page.getByRole('button', { name: '앞으로', exact: true }).click()
      // W81 joint: the 관절 and 부위 are worked out here, by the person's press (a 부위 edit is not cut away by itself).
      await expect(next).toHaveText('관절과 부위 계산', { timeout: 15_000 })
      await page.locator('.ws-map [data-tab="new"]').click()
      await expect(currentStage(page)).toHaveText('관절')
      await expect(page.locator('.ws-todo')).toContainText('모형을 확정하면 열림')
      await expect(page.locator('.ws-todo')).not.toContainText('모형을 확정하면 열림')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect(next).toHaveText('부위로', { timeout: 15_000 })
      await next.click()
      await expect(next).toHaveText('걷기 열기', { timeout: 15_000 })

      // 리뷰 5: a walk on an older 기준 그림 is asked about before sending, as the old send does (the plan is marked here
      // as the app marks it after a newer 자세 판).
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
        const original = handlers.get(channel)!
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, async (...args) => {
          const reply = await original(...args) as { ok: boolean; preview?: { olderSourceMotions: string[]; blockers: string[]; rows: { kind: string; name: string; olderSource?: boolean }[] } }
          if (!reply.ok || !reply.preview) return reply
          // A newer 자세 판 is a new bundle (not 「이미 보냄」).
          reply.preview.blockers = []
          reply.preview.olderSourceMotions = ['걷기']
          for (const row of reply.preview.rows) if (row.kind === 'motion' && row.name === '걷기') row.olderSource = true
          return reply
        })
      }, 'export:inspect-character-send')
      await openTab(page, /^보내기/)
      await expect(send).toContainText('옛 기준')
      await next.click()
      const oldMotions = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
      await expect(oldMotions).toBeVisible()
      await shot(page, '8-old-pose')
      await oldMotions.getByRole('button', { name: '동작 먼저 고치기' }).click()
      await expectMotion(page, '걷기')
    })

  } finally {
    await fixture.dispose()
  }
})

test('W100 B2: 목표를 바꾸면 모형의 추천과 선택만 바뀐다', async () => {
  const { fixture, assetId, open } = await tallCopy('W100 B2 목표')
  try {
    const asset = await openAsset(fixture.library, assetId)
    for (const id of [MANNEQUIN_STAGE, '05-joints', '06-parts']) {
      await rm(join(asset.dir, 'stages', id), { recursive: true, force: true })
    }
    const target = { root: fixture.library.root, assetId }
    // 몸 판이 없는 톨 사본은 손질 1판을 작업본으로 열고 다시 확정한다.
    const pixel = (await readCharacterTasks(target)).tasks.find((task) => task.id === 'pixel')!
    await restoreVersionAsDraft({ ...target, taskId: 'pixel' }, { version: 1, draftHash: pixel.draftHash })
    await open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.getByRole('button', { name: '픽셀 손질 확정', exact: true })).toBeVisible()
      await page.getByRole('button', { name: '픽셀 손질 확정', exact: true }).click()
      await expect(page.locator('.ws-map [data-tab=touch]')).toHaveAttribute('aria-current', 'step')
      const button = page.getByRole('button', { name: /^이 캐릭터의 목표/ })
      const body = page.locator('.ws-map [data-tab=blocks] .ws-tab-word, .ws-map [data-tab=joints] .ws-tab-word')
      await expect(button).toContainText('서 있기만')
      await expect(body).toHaveText(['선택', '선택'])
      await button.click()
      await page.keyboard.press('ArrowDown')
      await expect(page.getByRole('menuitemradio', { name: /움직임까지/ })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(button).toBeFocused()
      expect((await openAsset(fixture.library, assetId)).meta.goal).toBeUndefined()
      for (const [value, label, status] of [['move', '움직임까지', '추천'], ['stand', '서 있기만', '선택']]) {
        await button.click()
        await page.getByRole('menuitemradio', { name: new RegExp(label) }).click()
        await expect(button).toContainText(label)
        await expect(body).toHaveText([status, '선택'])
        await expect(page.locator('.ws-map [data-tab=pose] .ws-tab-word')).toHaveText('선택')
        expect((await openAsset(fixture.library, assetId)).meta.goal).toBe(value)
      }
      const opened = app.waitForEvent('window')
      await app.evaluate(({ BrowserWindow }, preload) => {
        const first = BrowserWindow.getAllWindows()[0]
        const second = new BrowserWindow({ width: 1280, height: 760, show: false,
          webPreferences: { preload, contextIsolation: true, sandbox: false, backgroundThrottling: false } })
        void second.loadURL(first.webContents.getURL())
      }, resolve('out/preload/index.js'))
      const other = await opened
      await other.getByRole('button', { name: '톨', exact: true }).first().click()
      await other.evaluate((target) => window.aixelMotions.setGoal(target, 'move'), target)
      await expect(button).toContainText('움직임까지')
      await expect(body).toHaveText(['추천', '선택'])
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F2: 자세 확인 · 부위 행, 붙는 점 · 도는 점, 몸 틀 겹치기, 부위 펼치기', async () => {
  test.setTimeout(120_000)
  const { fixture, open } = await tallCopy('W81 F2 자세')
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openTab(page, /^부위$/)
      await expect(currentStage(page)).toHaveText('부위')
      // W82: 도구가 가장 많은 자세 단계도 1280×760에서 도구 칸이 넘치지 않는다.
      await page.setViewportSize({ width: 1280, height: 760 })
      await expect.poll(() => page.locator('.ws-tools').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
      await page.setViewportSize({ width: 1280, height: 720 })
      const timeline = page.getByRole('region', { name: '시간표', exact: true })
      await expect(timeline.getByRole('group', { name: '부위 품질 검사' })).toBeInViewport({ ratio: 1 })
      await expect(page.locator('.wt-cut, .ws-palette')).toHaveCount(0)
      await expect.poll(() => page.locator('.ws-tools').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
      await page.getByRole('button', { name: '도는 점', exact: true }).click()
      await expect(page.getByRole('button', { name: '도는 점', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      expect(await page.locator('.wa-body-lines line').count()).toBeGreaterThan(10)
      await page.getByRole('button', { name: /몸 틀 겹치기/ }).click()
      await expect(page.locator('.wa-body-lines')).toHaveCount(0)
      await page.getByRole('button', { name: /부위 펼쳐 보기/ }).click()
      await expect(page.locator('.ed-rig-layers.is-expanded')).toBeVisible()
      await shot(page, '7-pose')
      for (const control of await page.locator('.ws-bar button').all()) expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(34)
    })
  } finally {
    await fixture.dispose()
  }
})

// W81 F2b: 동작 검사 목록과 「지적 남긴 채 확정」, 「자동 정리」(보정), 「고른 컷만 다시 요청」(둘째 줄 요청 글, 후보를 그 컷에 겹쳐
// 보고 받기), 시간표의 구간 · 컷 그림 · 몸 틀 행, 관절 단계, 부위 숨김, 「지금 부위」 줄은 상태줄에.
test('W81 F2b: 검사 목록 · 자동 정리 · 고른 컷만 다시 요청 · 관절 · 부위 숨김', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W81 F2b')
  try {
    const stageOf = async (stageId: string) => new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), stageId)
    const motionStage = async () => stageOf(`motion-${(await openAsset(fixture.library, assetId)).meta.motions['걷기']}`)
    const hashOf = async (store: Promise<StageStore<PixelDocument>>) => documentHash((await (await store).readDraft()).document)
    const cutCels = async () => {
      const doc = (await (await motionStage()).readDraft()).document
      return Object.fromEntries(doc.frames.map(({ id }) => [id, JSON.stringify(drawnLayer(doc)?.cels[id] ?? null)]))
    }

    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const menu = async (name: RegExp) => {
        await openTab(page, name)
      }
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openSheetSource(page)
      await expect(next).toHaveText('계획 요청 · AI')

      // 보정: 「자동 정리」 off for this walk; the press keeps it.
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await expect(page.getByRole('button', { name: '자동 정리', exact: true })).toHaveAttribute('aria-pressed', 'false')
      await makeFromModel(page)
      // W87: 새 동작 자리 시간표에도 원본 컷이 있어, 동작이 열려 이름 칸이 사라지기를 먼저 기다린다.
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 300_000 })
      const pick = JSON.parse(await readFile(join((await motionStage()).dir, 'pick.json'), 'utf8')) as { job?: { skipCutCleanup?: boolean }; skipCutCleanup?: boolean }
      expect(pick.job?.skipCutCleanup ?? pick.skipCutCleanup).toBe(true)

      // The timeline: each cut's picture, 몸 틀 below (hidden until shown). W82: 구간이 하나뿐인 걷기는 구간 행 없음.
      const rows = page.locator('.ws-timeline .ws-row')
      await expect(page.locator('.ws-timeline .wa-span')).toHaveCount(0)
      await expect(rows.last()).toContainText('몸 틀')
      await expect(rows.first().locator('img')).toHaveCount(6)
      await page.getByRole('button', { name: '몸 틀 · 숨김' }).click()
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      // Every bone of the cut's pose, each joined to its parent (리뷰 9).
      expect(await page.locator('.wa-body-lines line').count()).toBeGreaterThan(15)
      await shot(page, '9-walk-rows')
      await page.getByRole('button', { name: '몸 틀 · 보임' }).click()
      await expect(page.locator('.wa-body-lines')).toHaveCount(0)

      // Real 그림 검사 지적 (리뷰 10): pixels above the head of cuts 1 and 2 make them taller than the plan; the review
      // then finds them, and nothing else blocks.
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const canvas = await box(page, '.ws-canvas-area canvas')
      const z = canvas.width / 64
      const dot = (x: number, y: number) => page.mouse.click(canvas.x + (x + 0.5) * z, canvas.y + (y + 0.5) * z)
      for (const cut of [0, 1]) {
        await page.locator('.wt-cut').nth(cut).click()
        await expect(page.locator('.wt-cut').nth(cut)).toHaveAttribute('aria-pressed', 'true')
        const was = await hashOf(motionStage())
        for (const [x, y] of [[32, 6], [33, 6], [31, 7]]) await dot(x, y)
        await expect.poll(() => hashOf(motionStage())).not.toBe(was)
      }
      // Changing cuts waits for every dot, so the review is asked on the draft they made (an older one is refused).
      for (const cut of [0, 1]) {
        await page.locator('.wt-cut').nth(cut).click()
        await expect(page.locator('.wt-cut').nth(cut)).toHaveAttribute('aria-pressed', 'true')
      }
      await expect(next).toHaveText('검토 요청 · AI')
      await next.click()
      await expect(next).toHaveText('지적 남긴 채 확정', { timeout: 120_000 })
      await expect(page.locator('.ws-checks-btn')).toContainText('막힘 2', { timeout: 15_000 })
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      await expect(next).toHaveText('막힌 곳 보기')
      // Opening the list requests cut 1. Pick 2 while its old picture is still on screen.
      const selections = await app.evaluateHandle(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
        const original = handlers.get(channel)!
        const frames: string[] = []
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, async (event, target: unknown, action: EditorAction) => {
          const reply = await original(event, target, action)
          if (action.type === 'selectFrame') frames.push(action.frameId)
          if (frames.length === 2) {
            ipcMain.removeHandler(channel)
            ipcMain.handle(channel, original)
          }
          return reply
        })
        return frames
      }, EDITOR_IPC.act)
      const firstCut = await pauseIpc(app, EDITOR_IPC.act)
      await next.click()
      await firstCut.wait()
      await expect(page.locator('.ws-todo')).toContainText('손질한 컷만 · 「손질한 컷도」 켜기')
      await expect(page.getByRole('dialog', { name: '검사 목록' })).toBeVisible()
      const list = page.locator('.ws-check')
      await expect(list.first()).toContainText('그림 검사 · 1번: 키가 계획보다')
      await expect(list.nth(1)).toContainText('그림 검사 · 2번: 키가 계획보다')
      await expect(list.nth(1)).toContainText('컷 2')
      await list.nth(1).click()
      const lastCut = await pauseIpc(app, EDITOR_IPC.act)
      await firstCut.resume()
      await lastCut.wait()
      expect(await selections.jsonValue()).toEqual(['c1', 'c2'])
      await expect(page.locator('.ws-info')).toContainText('컷 1')
      await lastCut.resume()
      await expect(page.locator('.wt-cut').nth(1)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toContainText('컷 2')
      await shot(page, '10-motion-checks')
      await list.first().click()
      await expect(page.locator('.wt-cut').nth(0)).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
      // 「지적 남긴 채 확정」: 걷기 1판, with the two notes it was confirmed with.
      await next.click()
      await expect.poll(async () => (await (await motionStage()).latestVersion())?.version ?? 0, { timeout: 30_000 }).toBe(1)
      const v1 = await (await motionStage()).latestVersion()
      expect(v1?.pictureIssueOverride).toMatchObject({ accepted: true, count: 2 })
      await expect(page.locator('.ws-state')).toContainText('걷기 1판 확정 · 그림 검사 지적 2건 남김')

      // 리뷰 1: a check on another cut, then a stroke at once: the stroke never lands on the cut left.
      const atCut1 = await cutCels()
      await page.locator('.ws-checks-btn').click()
      await list.nth(1).click()
      await page.keyboard.press('Escape')
      await dot(10, 40)
      await expect(page.locator('.wt-cut').nth(1)).toHaveAttribute('aria-pressed', 'true')
      expect((await cutCels()).c1).toBe(atCut1.c1)

      // 「고른 컷만 다시 요청」 on cut 3: the request on the second line, its candidate over cut 3, then 받기.
      await page.locator('.wt-cut').nth(2).click()
      await expect(page.locator('.wt-cut').nth(2)).toHaveAttribute('aria-pressed', 'true')
      const clean = await cutCels()
      await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.15)
      await expect.poll(async () => (await cutCels()).c3).not.toBe(clean.c3)
      const painted = await cutCels()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유' })
      await expect(reason).toBeVisible()
      await expect(page.locator('.ws-state')).toContainText('현재 컷 3')
      // Cut 3 was painted by hand: it goes only with 「손질한 컷도」.
      await expect(next).toHaveText('막힌 곳 보기')
      await next.click()
      await expect(page.locator('.ws-todo')).toContainText('손질한 컷만 · 「손질한 컷도」 켜기')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '손질한 컷도' }).click()
      await reason.fill('머리 위 튀어나온 픽셀 정리')
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await shot(page, '11-cut-ask')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled({ timeout: 30_000 })
      // W89 a1: 「결과 받기 전」, which cuts in the bottom line.
      await expect(page.locator('.ws-state')).toHaveText('결과 받기 전')
      await expect(page.locator('.ws-note')).toContainText('후보 · 컷 3')
      // The candidate is the AI's cut 3 over the canvas (리뷰 3).
      await expect(page.locator('.wa-candidate img')).toBeVisible()
      await shot(page, '12-cut-candidate')
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: fixture.library.root, assetId })
      const redo = runs.find(({ task }) => task.kind === 'redo')
      expect(redo?.task.kind === 'redo' && redo.task.redo.kind === 'cuts' ? redo.task.redo.frameIds : null).toEqual(['c3'])
      expect(redo?.task.kind === 'redo' ? redo.task.skipCutCleanup : null).toBe(true)
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('후보를 받음')
      // Cut 3 is the AI's again (the hand pixel gone); every other cut as it was (리뷰 11).
      const taken = await cutCels()
      expect(taken.c3).not.toBe(painted.c3)
      for (const id of Object.keys(taken).filter((id) => id !== 'c3')) expect(taken[id], id).toBe(painted[id])

      // 관절: the joints on the 모형, picked in the rows and dragged on the canvas.
      await menu(/^관절/)
      await expect(currentStage(page)).toContainText('관절')
      // W87: the joints are the timeline's rows, on one still column (not the motion's cuts).
      await expect(page.locator('.wt-cut')).toHaveCount(1)
      // An end point (리뷰 2): picking its row brings it forward, and the drag moves that end alone. The hand bone's
      // turning point has the same name; the arm's end comes after it.
      const endRow = jointRow(page, '오른 손목').last()
      await endRow.click()
      await expect(endRow).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ed-point-strong')).toHaveCount(1)
      const skeletonOf = async () => {
        const doc = (await (await stageOf('05-joints')).readDraft()).document
        const layer = doc.layers.find((l) => l.kind === 'rig-part') as { skeleton?: { bones: { id: string; pivot: unknown }[]; ik: Record<string, { end: unknown }>; tips: Record<string, unknown> } } | undefined
        return layer!.skeleton!
      }
      const before05 = await skeletonOf()
      const joints = await hashOf(stageOf('05-joints'))
      const point = await box(page, '.ed-point-strong')
      const cell = Number(/(\d+)배/.exec((await page.locator('.ws-info').textContent()) ?? '')?.[1] ?? 1)
      await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2)
      await page.mouse.down()
      await page.mouse.move(point.x + point.width / 2 + cell * 2, point.y + point.height / 2, { steps: 4 })
      await page.mouse.up()
      await expect.poll(() => hashOf(stageOf('05-joints'))).not.toBe(joints)
      const after05 = await skeletonOf()
      expect(after05.bones.map((b) => b.pivot)).toEqual(before05.bones.map((b) => b.pivot))
      const moved = [...Object.keys(after05.ik).filter((k) => JSON.stringify(after05.ik[k].end) !== JSON.stringify(before05.ik[k]?.end)),
        ...Object.keys(after05.tips).filter((k) => JSON.stringify(after05.tips[k]) !== JSON.stringify(before05.tips[k]))]
      expect(moved).toHaveLength(1)
      await shot(page, '13-joints')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(() => hashOf(stageOf('05-joints'))).toBe(joints)

      // 부위 숨김은 화면에만 적용한다.
      await page.getByRole('button', { name: '부위', exact: true }).click()
      await page.locator('.wa-pick-group', { hasText: '오른팔' }).click()
      await page.locator('.wa-pick-row b', { hasText: '오른 아래팔' }).click()
      await expect(page.locator('.ws-info')).toContainText('지금 부위: 오른 아래팔')
      await expect(page.locator('.ed-focus-tag')).toHaveCount(0)
      const parts = await hashOf(stageOf('06-parts'))
      // The head cell picks 머리 while it shows; hidden, it no longer can (리뷰 5).
      await page.getByRole('button', { name: /^부위\s*고르기/ }).click()
      const posed = await box(page, '.ws-canvas-area canvas')
      const headAt = { x: posed.x + 27.5 * posed.width / 64, y: posed.y + 19.5 * posed.height / 64 }
      await page.mouse.click(headAt.x, headAt.y)
      await expect(page.locator('.wa-pick-row[data-picked=true] b')).toHaveText('머리')
      await page.getByRole('button', { name: '머리 · 보임' }).click()
      await expect(page.getByRole('button', { name: '머리 · 숨김' })).toBeVisible()
      await page.mouse.click(headAt.x, headAt.y)
      await expect(page.locator('.wa-pick-row[data-picked=true] b')).not.toHaveText('머리')
      await shot(page, '14-part-hidden')
      expect(await hashOf(stageOf('06-parts'))).toBe(parts)

      // 받는 곳: the game the character was made for.
      await menu(/^보내기/)
      await expect(page.getByRole('region', { name: '게임에 보내기', exact: true }).getByText(/^받는 곳 ·/)).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})

/** W87: a joint's row on the 관절 place, in the timeline (by its name, as shown). */
const jointRow = (page: Page, name: string) => page.locator('.ws-timeline .wt-row-name').getByText(name, { exact: true })

/** W81 joint: the stand-in AI fits the 모형 (one arm raised by 5 from the confirmed 모형); its reviews answer as before. */
async function fakeModelFit(libraryRoot: string, model: StageStore<PixelDocument>): Promise<number> {
  const fit = mannequinLayer((await model.latestVersion())!.document)!.layer.mannequin
  const raise = fit.rest['arm_l_up.raise'] ?? 0
  const answer = { ok: true, note: '걷기로 읽힙니다.', requested: true, natural: true, summary: '걷기로 읽힙니다.', issues: [] }
  const modelPose = { values: { 'arm_l_up.raise': { before: fit.rest['arm_l_up.raise'] ?? null, after: raise + 5 } }, reason: '왼팔을 그림에 맞춤' }
  const bin = join(libraryRoot, '..', 'bin')
  for (const tool of ['codex', 'claude']) {
    const script = await readFile(join(bin, tool), 'utf8')
    await writeFile(join(bin, tool), script.replace(/FAKE_PLAN='[^']*'/, `FAKE_PLAN='${JSON.stringify({ message: JSON.stringify(answer), modelPose })}'`))
    await chmod(join(bin, tool), 0o755)
  }
  return raise
}

async function requestModelFit(page: Page, words?: string) {
  await page.getByRole('group', { name: '만드는 방법' })
    .getByRole('button', { name: 'AI로 모형 맞추기 · AI', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'AI 모형 맞추기' })
  if (words) await dialog.getByRole('textbox', { name: '맞출 곳' }).fill(words)
  await dialog.getByRole('button', { name: '모형 맞추기 요청 · AI', exact: true }).click()
}

/** Wait for recalculation, answering the recut question if it appears. */
async function untilConfirm(page: Page, ready: () => Promise<boolean> = async () => true): Promise<number> {
  const next = page.locator('.ws-next')
  const cut = page.getByRole('button', { name: '새로 자르기', exact: true })
  let asked = 0
  await expect.poll(async () => {
    if (await cut.isVisible() && await cut.isEnabled()) {
      expect(await next.textContent()).toBe('취소')
      await cut.click()
      asked++
      return false
    }
    const state = await page.locator('.ws-state').textContent()
    const calculated = state === '관절과 부위 계산됨' || state === '관절과 부위 작업본을 준비했습니다.'
    return calculated && (await next.textContent()) === '부위로' && await next.isEnabled() && await ready()
  }, { timeout: 180_000, intervals: [500] }).toBe(true)
  return asked
}

// W81 joint: 모형에서 몸 틀과 AI 후보를 확인하고, 관절을 끌고 되돌린 뒤 부위를 다시 계산한다.
// 몸 확정 뒤 옛 관절을 쓰는 동작을 알리고, 관절을 다시 고쳐도 확정 판을 보존한다.
test('W81 joint: 마네킹 · AI 모형 맞추기 받기 · 관절 끌기 · 다시 계산 · 자세 확정 · 옛 관절 알림', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W81 joint')
  try {
    const stageOf = async (stageId: string) => new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), stageId)
    const draftHash = async (stageId: string) => {
      const store = await stageOf(stageId)
      return (await store.hasDraft()) ? documentHash((await store.readDraft()).document) : null
    }
    const latest = async (stageId: string) => (await (await stageOf(stageId)).latestVersion())?.version ?? 0
    const raise = await fakeModelFit(fixture.library.root, await stageOf(MANNEQUIN_STAGE))
    const v = { model: await latest(MANNEQUIN_STAGE), joints: await latest('05-joints'), parts: await latest('06-parts') }

    await open(async (page) => {
      const next = page.locator('.ws-next')
      const menu = async (name: RegExp) => {
        await openTab(page, name)
      }
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      // A walk built on the 관절 and 부위 confirmed now.
      await openSheetSource(page)
      await expect(next).toHaveText('계획 요청 · AI')
      await makeFromModel(page)
      // W87: 새 동작 자리 시간표에도 원본 컷이 있어, 동작이 열려 이름 칸이 사라지기를 먼저 기다린다.
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 300_000 })

      await menu(/^모형$/)
      await expect(currentStage(page)).toHaveText('모형')
      await page.locator('.ws-crumb-menu').filter({ hasText: '모형' }).click()
      const modelMenu = page.getByRole('menu', { name: '모형', exact: true })
      const plan = modelMenu.getByRole('menuitem').filter({ hasText: / \d+판$/ })
      await expect(plan).toHaveCount(1)
      await expect(plan).toBeDisabled()
      await expect(modelMenu.getByRole('menuitem', { name: '몸 틀 열기', exact: true })).toBeEnabled()
      await page.keyboard.press('Escape')

      await shot(page, 'j0-model-action')
      await requestModelFit(page, '왼팔을 그림의 팔에 맞춰 주세요')
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled({ timeout: 120_000 })
      await expect(page.locator('.wa-candidate[aria-label="모형 후보"] img')).toBeVisible()
      await shot(page, 'j1-model-candidate')
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: fixture.library.root, assetId })
      const fitRun = runs.find((run) => run.target.stageId === MANNEQUIN_STAGE)
      expect(fitRun?.task.kind === 'redo' && fitRun.task.redo.kind === 'reason' ? fitRun.task.redo.reason : '').toContain('왼팔을 그림의 팔에 맞춰 주세요')
      await next.click()
      await expect.poll(async () => mannequinLayer((await (await stageOf(MANNEQUIN_STAGE)).readDraft()).document)?.layer.mannequin.rest['arm_l_up.raise']).toBe(raise + 5)
      // The 관절 and 부위 are worked out again from the new 모형; then the pose can be confirmed.
      await openTab(page, /^관절$/)
      await expect(currentStage(page)).toHaveText('관절')
      await untilConfirm(page)
      expect(await draftHash('05-joints')).not.toBeNull()
      const parts1 = await draftHash('06-parts')
      expect(parts1).not.toBeNull()

      // 관절 끌기: one drag is one undo step; the 부위 are worked out again after it.
      const pivotRow = jointRow(page, '목 밑')
      await expect(pivotRow).toBeVisible()
      await pivotRow.click()
      await expect(page.locator('.ed-point-strong')).toHaveCount(1)
      const joints1 = await draftHash('05-joints')
      const drag = async () => {
        const point = await box(page, '.ed-point-strong')
        const cell = Number(/(\d+)배/.exec((await page.locator('.ws-info').textContent()) ?? '')?.[1] ?? 1)
        await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2)
        await page.mouse.down()
        await page.mouse.move(point.x + point.width / 2 + cell, point.y + point.height / 2 + cell, { steps: 3 })
        await page.mouse.move(point.x + point.width / 2 + cell * 2, point.y + point.height / 2, { steps: 3 })
        await page.mouse.up()
      }
      await drag()
      await expect.poll(() => draftHash('05-joints')).not.toBe(joints1)
      // Cutting the 부위 again first asks what to do with the cut before (as the pose task did): 「새로 자르기」 goes on.
      const cutAgain = (from: string | null) => untilConfirm(page, async () => await draftHash('06-parts') !== from)
      // W81jointfix: the 부위 no person edited are cut again without the 「처음 자른 부위를 찾지 못함」 question.
      expect(await cutAgain(parts1)).toBe(0)
      const parts2 = await draftHash('06-parts')
      await shot(page, 'j2-joint-dragged')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(() => draftHash('05-joints')).toBe(joints1)
      expect(await cutAgain(parts2)).toBe(0)

      // 자세 확정: 모형, 관절 and 부위 each a new 판; the walk built on the old ones is said.
      await next.click()
      await expect(next).toHaveText('몸 확인하고 확정')
      await next.click()
      await expect.poll(() => latest('06-parts'), { timeout: 30_000 }).toBe(v.parts + 1)
      expect([await latest(MANNEQUIN_STAGE), await latest('05-joints')]).toEqual([v.model + 1, v.joints + 1])
      await expect(page.locator('.ws-state')).toContainText('옛 관절 쓰는 동작 1', { timeout: 15_000 })
      await expect(page.getByRole('region', { name: '시간표', exact: true })
        .getByRole('button', { name: '옛 관절을 쓰는 동작 · 걷기', exact: true })).toBeVisible()
      await shot(page, 'j3-confirmed')

      // A confirmed 판 is not changed: a drag after it makes a new draft.
      const versionFile = join((await stageOf('05-joints')).dir, 'versions', `v${v.joints + 1}.json`)
      const kept = await readFile(versionFile, 'utf8')
      await menu(/^관절/)
      await expect(pivotRow).toBeVisible()
      await pivotRow.click()
      await drag()
      await expect.poll(() => draftHash('05-joints')).not.toBe(joints1)
      expect(await readFile(versionFile, 'utf8')).toBe(kept)
      expect(await latest('05-joints')).toBe(v.joints + 1)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 joint: AI 모형 맞추기와 자세 확정이 모형 · 관절 · 부위 판을 저장한다', async () => {
  test.setTimeout(600_000)
  const stages = [MANNEQUIN_STAGE, '05-joints', '06-parts']
  const confirmed = async (fixture: Awaited<ReturnType<typeof tallCopy>>) => {
    const asset = await openAsset(fixture.fixture.library, fixture.assetId)
    return Promise.all(stages.map(async (id) => {
      const v = await new StageStore<PixelDocument>(asset, id).latestVersion()
      return { version: v?.version ?? 0, hash: v ? documentHash(v.document) : '' }
    }))
  }
  const fresh = await tallCopy('W81 joint 새')
  try {
    const before = await confirmed(fresh)
    await fakeModelFit(fresh.fixture.library.root, new StageStore<PixelDocument>(await openAsset(fresh.fixture.library, fresh.assetId), MANNEQUIN_STAGE))

    // 모형에서 후보를 받고, 관절과 부위를 다시 계산한 뒤 몸을 확정한다.
    await fresh.open(async (page) => {
      const next = page.locator('.ws-next')
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openTab(page, /^모형$/)
      await requestModelFit(page, '왼팔을 조금 올려 주세요')
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled({ timeout: 120_000 })
      await next.click()
      await openTab(page, /^관절$/)
      await expect(currentStage(page)).toHaveText('관절')
      await untilConfirm(page)
      await next.click()
      await expect(next).toHaveText('몸 확인하고 확정')
      await next.click()
      await expect.poll(async () => (await confirmed(fresh))[2].version, { timeout: 30_000 }).toBe(before[2].version + 1)
    })

    const after = await confirmed(fresh)
    expect(after.map(({ version }) => version)).toEqual(before.map(({ version }) => version + 1))
    for (const { hash } of after) expect(hash).toBeTruthy()
  } finally {
    await fresh.fixture.dispose()
  }
})

// W82 I5 (2차 리뷰 6): 덩어리가 몸의 첫 일이라, 관절 없는 캐릭터는 덩어리 탭으로 열리고 자동 계산은 하지 않는다(W81jointfix의
// 스스로 계산해 관절 자리로 가던 흐름을 바꿈). AI 모형 맞추기 실패 이유와 다시 요청은 모형에서 본다.
test('W81jointfix: 관절 없는 캐릭터는 덩어리부터 열고 스스로 계산하지 않음 · AI 실패 이유와 다시 요청', async () => {
  test.setTimeout(300_000)
  const copy = await tallCopy('W81 jointfix 첫 맞춤')
  try {
    // The 모형 is confirmed but there are no 관절 or 부위 yet: the copy puts them aside (brought back below).
    const stagesDir = join(copy.fixture.library.root, 'assets', copy.assetId, 'stages')
    for (const id of ['05-joints', '06-parts']) await rename(join(stagesDir, id), join(stagesDir, `${id}.aside`))
    const bin = join(copy.fixture.library.root, '..', 'bin')
    for (const tool of ['codex', 'claude']) {
      const script = await readFile(join(bin, tool), 'utf8')
      await writeFile(join(bin, tool), script.replace(/FAKE_PLAN='[^']*'/, `FAKE_PLAN='${JSON.stringify({ exitCode: 1 })}'`))
      await chmod(join(bin, tool), 0o755)
    }
    await copy.open(async (page) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const tall = page.getByRole('button', { name: '톨', exact: true }).first()
      await tall.click()
      // 덩어리 opens first; nothing works the 관절 and 부위 out behind it.
      await expect(currentStage(page)).toHaveText('모형', { timeout: 60_000 })
      await expect(page.locator('.bk-picture')).toBeVisible()
      await page.waitForTimeout(3000)
      expect(existsSync(join(stagesDir, '05-joints'))).toBe(false)
      await shot(page, 'jf0-blocks-first')

      // With its 관절 and 부위 back, the character opens on them as before.
      for (const id of ['05-joints', '06-parts']) await rename(join(stagesDir, `${id}.aside`), join(stagesDir, id))
      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await tall.click()
      await openTab(page, '관절')
      await expect(currentStage(page)).toContainText('관절', { timeout: 120_000 })
      await expect(jointRow(page, '골반')).toBeVisible({ timeout: 60_000 })
      await expect(next).toHaveText('부위로', { timeout: 60_000 })
      await expect(next).toBeEnabled()
      await shot(page, 'jf1-joints')

      await openTab(page, /^모형$/)
      await requestModelFit(page)
      await expect(state).toContainText('모형 맞추기 실패', { timeout: 60_000 })
      await expect(next).toHaveText('다시 요청')
      await shot(page, 'jf2-fit-failed')
      await page.getByRole('button', { name: '실패 닫기' }).click()
      await expect(next).toHaveText('관절로')
      await next.click()
      await expect(next).toHaveText('부위로')
    })
  } finally {
    await copy.fixture.dispose()
  }
})

test('W82 동작: 한 컷을 다시 요청한 걷기를 실행 중과 후보 도착 뒤에 다시 연다', async () => {
  test.setTimeout(300_000)
  const { fixture, assetId, open } = await tallCopy('W82 한 컷 다시 열기')
  const { root } = fixture.library
  const gate = join(dirname(root), 'hold-redo')
  const cli = join(dirname(root), 'bin', 'codex')
  try {
    await open(async (page) => {
      const next = page.locator('.ws-next')
      const cuts = page.locator('.wt-cut')
      const asset = page.getByRole('button', { name: '톨', exact: true }).first()
      const readRuns = () => page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root, assetId })
      const leaveAndOpenWalk = async () => {
        await page.getByRole('button', { name: '라이브러리', exact: true }).click()
        await asset.click()
        await openTab(page, /^걷기/)
        await expectMotion(page, '걷기')
        await expect(cuts).toHaveCount(6)
      }
      await asset.click()
      await openSheetSource(page)
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await makeFromModel(page)
      // W87: 새 동작 자리 시간표에도 원본 컷이 있어, 동작이 열려 이름 칸이 사라지기를 먼저 기다린다.
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expect(cuts).toHaveCount(6, { timeout: 120_000 })
      const handle = await openAsset(fixture.library, assetId)
      const stage = new StageStore<PixelDocument>(handle, `motion-${handle.meta.motions['걷기']}`)
      const cels = async () => drawnLayer((await stage.readDraft()).document)?.cels
      expect(await stage.latestVersion()).toBeNull()

      await cuts.nth(2).click()
      // A stroke is refused while the cut is changing (「컷 바꾸는 중」): paint once cut 3 is shown.
      await expect(page.locator('.ws-info')).toContainText('컷 3')
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const clean = await cels()
      const canvas = await box(page, '.ws-canvas-area canvas')
      await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.15)
      await expect.poll(async () => (await cels())?.c3).not.toEqual(clean?.c3)
      const painted = await cels()

      // Hold the stand-in worker while the app reopens the unconfirmed walk.
      await writeFile(gate, '')
      const script = await readFile(cli, 'utf8')
      await writeFile(cli, script.replace('#!/bin/sh\n', `#!/bin/sh\nwhile [ -e "${gate}" ]; do sleep 0.1; done\n`))
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      await page.getByRole('button', { name: '손질한 컷도' }).click()
      await page.getByRole('textbox', { name: '고칠 곳과 이유' }).fill('컷 3의 손질 다시 그리기')
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await next.click()
      try {
        await expect.poll(async () => (await readRuns()).find(({ task }) => task.kind === 'redo')?.state).toBe('running')
        await leaveAndOpenWalk()
        await expect(page.locator('.ws-state')).toHaveText(/^AI 그리는 중 · \d+:\d\d/)
      } finally {
        await rm(gate, { force: true })
      }

      await expect.poll(async () => (await readRuns()).find(({ task }) => task.kind === 'redo')?.decision, { timeout: 120_000 }).toBe('waiting')
      await leaveAndOpenWalk()
      await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.wa-candidate img')).toBeVisible()
      await expect(next).toHaveText('받기')
      const redo = (await readRuns()).find(({ task }) => task.kind === 'redo')
      expect(redo?.task).toMatchObject({ redo: { kind: 'cuts', frameIds: ['c3'] } })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('후보를 받음')
      const taken = await cels()
      expect(taken?.c3).not.toEqual(painted?.c3)
      expect(taken).toEqual({ ...painted, c3: taken?.c3 })
    })
  } finally {
    await fixture.dispose()
  }
})

test('W91/W92 동작: 빠진 컷을 다시 받고 선택·전체 요청 글을 확인한다', async () => {
  test.setTimeout(300_000)
  const { fixture, assetId, open } = await tallCopy('W91 빠진 여섯째 컷')
  const { root } = fixture.library
  const temp = dirname(root)
  try {
    const script = join(temp, 'clear-sixth.py')
    await writeFile(script, [
      'import json, sys',
      'from pathlib import Path',
      'from PIL import Image',
      'folder = Path(sys.argv[1])',
      'spec = json.loads((folder / "motion.json").read_text())',
      'if len(spec["cuts"]) == 6:',
      '    path = folder / "out" / "candidate-1.png"',
      '    sheet = Image.open(path).convert("RGBA")',
      '    side = sheet.width // spec["size"]',
      '    sheet.paste((0, 0, 0, 0), (2 * side, side, 3 * side, 2 * side))',
      '    if "왼쪽에 투명 여백을 두게" in (folder / "prompt.txt").read_text(encoding="utf-8"):',
      '        cell = (2 * side, 0, 3 * side, side)',
      '        picture = sheet.crop(cell)',
      '        bounds = picture.getbbox()',
      '        sheet.paste((0, 0, 0, 0), cell)',
      '        sheet.paste(picture.crop(bounds), (cell[0], bounds[1]))',
      '    sheet.save(path)'
    ].join('\n'))
    const cli = join(temp, 'bin', 'codex')
    const copy = 'cp "$dir/reference-02-pose.png" "$dir/out/candidate-1.png" || exit 1'
    // While this file is there, the drawing waits (a cut is changed while a candidate is made).
    const hold = join(temp, 'hold-drawing')
    await writeFile(cli, (await readFile(cli, 'utf8')).replace(copy,
      `${copy}\n  while [ -f "${hold}" ]; do sleep 0.2; done\n  "$AIXEL_TEST_PYTHON" "${script}" "$dir" || exit 1`))

    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await makeFromModel(page)
      await expect.poll(async () => (await readPick({ root, assetId }, '걷기'))?.stop?.text, { timeout: 120_000 })
        .toContain('빈 컷 1개가 남았습니다')
      await expect(page.locator('.ws-note')).toContainText('빈 컷 1개가 남았습니다', { timeout: 120_000 })
      const asset = await openAsset(fixture.library, assetId)
      const stage = new StageStore<PixelDocument>(asset, `motion-${asset.meta.motions['걷기']}`)
      const draft = await stage.readDraft()
      const source = draft.origin!.inputs[0]
      await recordRigMotionChecks(stage, draft.document, source, [
        { frameId: 'c3', text: '3번: 19칸이 캔버스 밖으로 잘립니다', check: 'drawn', rule: 'fit', notice: true },
        { frameId: 'c3', text: '3번: 가장 낮은 칸이 59행 (바닥 62행)', check: 'drawn', rule: 'ground', notice: true },
        { frameId: 'c3', text: '3번: 팔의 위치 변화가 두드러짐', check: 'drawn', rule: 'jitter', notice: true }
      ])
      await recordMotionReview(stage, documentHash(draft.document), source, 'claude', [
        '1번째 보기 · 요청대로 보임 예 · 자연스러움 예',
        '- 4번 컷 · 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀) (바로 보임)',
        '2번째 보기 · 요청대로 보임 예 · 자연스러움 예',
        '- 4번 컷 · 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀) (바로 보임)'
      ].join('\n'), [], [
        { frame: 3, kind: 'transition', part: '앞팔', note: '2번에서 3번으로 이어질 때 팔 움직임이 갑작스럽습니다', obvious: true },
        { frame: 4, kind: 'silhouette', part: '몸통', note: '몸 너비가 다른 컷보다 작음(11픽셀)', obvious: true }
      ])
      await openTab(page, /^걷기/)
      await expectMotion(page, '걷기')
      const checks = page.locator('.ws-checks-btn')
      await expect(checks).toContainText('막힘 1', { timeout: 120_000 })
      const cels = async () => drawnLayer((await stage.readDraft()).document)!.cels
      const before = await cels()
      expect(Object.keys(before)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5'])

      await checks.click()
      const missing = page.locator('.ws-check').filter({ hasText: '컷 6 그림 없음' })
      await expect(missing).toContainText('막힘')
      await missing.click()
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'w91-missing-sixth')
      await page.keyboard.press('Escape')
      await page.locator('.wt-cut').nth(2).click()
      const third = page.getByRole('checkbox', { name: '컷 3 고르기', exact: true })
      const openPicked = async () => {
        await page.getByRole('button', { name: '편집', exact: true }).click()
        await page.getByRole('menuitem', { name: '고른 컷만 다시 요청', exact: true }).click()
      }
      const pickedReason = page.getByRole('textbox', { name: '고칠 곳과 이유', exact: true })
      const closePicked = page.getByRole('button', { name: '그만두기', exact: true })
      const thirdReason = /^컷 3: 19칸[^\n]+들어오게\n컷 3: 가장 낮은 칸이 59행[^\n]+바닥선에 맞게$/
      await third.check()
      await openPicked()
      await expect(pickedReason).toHaveValue(thirdReason)
      await pickedReason.blur()
      const collapsed = (await pickedReason.boundingBox())!
      const closePosition = await closePicked.boundingBox()
      await pickedReason.click()
      const expanded = (await pickedReason.boundingBox())!
      expect(collapsed.height).toBe(36)
      expect(expanded).toMatchObject({ x: collapsed.x, y: collapsed.y, width: collapsed.width })
      expect(expanded.height).toBeGreaterThan(collapsed.height)
      expect(await pickedReason.evaluate((field) => field.scrollHeight)).toBeLessThanOrEqual(Math.ceil(expanded.height))
      expect(await closePicked.boundingBox()).toEqual(closePosition)
      await shot(page, 'w92-picked-redo')
      await pickedReason.fill('')
      await closePicked.click()
      await openPicked()
      await expect(pickedReason).toHaveValue('')
      await closePicked.click()

      const full = page.getByRole('button', { name: '다시 요청 · AI', exact: true }).and(page.locator('[aria-expanded]'))
      const dialog = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
      const fullReason = dialog.getByRole('textbox', { name: '고칠 까닭 (AI에게 함께 보냄)', exact: true })
      const editedFull = '컷 3: 왼쪽에 투명 여백을 두게\n컷 4: 몸 너비를 앞 컷에 맞게'
      await full.click()
      await expect(dialog.getByText('범위: 고른 컷 3')).toBeVisible()
      // Both entry points restore an edit for the same set of frame IDs.
      await expect(fullReason).toHaveValue('')
      await full.click()
      await third.uncheck()

      const scope = dialog.getByRole('combobox', { name: '범위', exact: true })
      const areaReason = dialog.getByRole('textbox', { name: '고칠 곳과 이유', exact: true })
      const activeCut = async (n: number) => {
        await page.locator('.wt-cut').nth(n - 1).click()
        await expect(page.locator('.ws-info')).toContainText(`컷 ${n}`)
      }
      await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
      const hit = page.locator('.ws-canvas-area .ed-hit')
      const select = async (x: number, y: number) => {
        await page.keyboard.press('Escape')
        await hit.scrollIntoViewIfNeeded()
        const canvas = await box(page, '.ws-canvas-area .ed-hit')
        const pixel = canvas.width / 64
        await hit.hover({ position: { x: (x + 0.5) * pixel, y: (y + 0.5) * pixel } })
        await page.mouse.down()
        await page.mouse.move(canvas.x + (x + 3.5) * pixel, canvas.y + (y + 3.5) * pixel, { steps: 4 })
        await page.mouse.up()
        await expect(page.locator('.ed-sel')).toBeVisible()
      }
      await select(24, 24)
      await full.click()
      await scope.selectOption('painted')
      await expect(dialog.getByText(/고른 곳 \d+픽셀 · 컷 3/)).toBeVisible()
      await expect(areaReason).toHaveValue(thirdReason)
      await areaReason.fill('이 영역 테두리 한 칸 줄이기')
      await full.click()
      await select(36, 36)
      await full.click()
      await scope.selectOption('painted')
      await expect(areaReason).toHaveValue(thirdReason)
      await full.click()
      await activeCut(4)
      await select(24, 24)
      await full.click()
      await scope.selectOption('painted')
      await expect(areaReason).toHaveValue(/^컷 4:[^\n]+11픽셀/)
      await full.click()
      await activeCut(3)
      await select(24, 24)
      await full.click()
      await scope.selectOption('painted')
      await expect(areaReason).toHaveValue('이 영역 테두리 한 칸 줄이기')
      await shot(page, 'w92-region-redo')
      await full.click()
      await page.keyboard.press('Escape')

      await full.click()
      await scope.selectOption('all')
      await expect(dialog.getByText('범위: 모든 컷 1, 2, 3, 4, 5, 6')).toBeVisible()
      await expect(fullReason).toHaveValue(/^컷 3: 19칸[^\n]+\n컷 3: 가장 낮은 칸[^\n]+\n컷 4: [^\n]+11픽셀[^\n]+\n컷 6: 그림 없음[^\n]+$/)
      await shot(page, 'w92-all-redo')
      await fullReason.fill(editedFull)
      await full.click()
      await full.click()
      await scope.selectOption('all')
      await expect(fullReason).toHaveValue(editedFull)
      await full.click()

      const sixth = page.getByRole('checkbox', { name: '컷 6 고르기', exact: true })
      await sixth.check()
      await openPicked()
      await expect(pickedReason).toHaveValue(/^컷 6: 그림 없음/)
      const editedPicked = '컷 6: 왼발은 바닥에 닿고 얼굴은 앞으로 향하게'
      await pickedReason.fill(editedPicked)
      await closePicked.click()
      await openPicked()
      await expect(pickedReason).toHaveValue(editedPicked)
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      const readRuns = () => page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root, assetId })
      const pickedRun = (await readRuns()).find(({ task }) => task.kind === 'redo')
      expect(pickedRun?.task).toMatchObject({ redo: { kind: 'cuts', frameIds: ['c6'], reason: editedPicked } })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('후보를 받음')
      const after = await cels()
      expect(after).toEqual({ ...before, c6: expect.any(Object) })
      await expect(checks).toContainText('막힘 0')
      await shot(page, 'w91-received-sixth')
      await sixth.uncheck()
      await full.click()
      await scope.selectOption('all')
      await expect(fullReason).toHaveValue(editedFull)
      await dialog.getByRole('button', { name: '다시 요청 · AI', exact: true }).click()
      await expect.poll(async () => (await readRuns()).find(({ runId, task }) => task.kind === 'redo' && runId !== pickedRun?.runId)?.task)
        .toMatchObject({ redo: { kind: 'cuts', frameIds: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], reason: editedFull } })
      await expect(page.getByText(/3번 컷 · 받은 시트에서 그림이 칸 가장자리에 닿았습니다/).first()).toBeVisible({ timeout: 120_000 })
      // review-runrace 4: while the discarded candidate's warnings are being read, the request waits for them.
      await app.evaluate(({ ipcMain }) => {
        const name = 'runs:redo-fit-warnings'
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(name)!
        ipcMain.removeHandler(name)
        ipcMain.handle(name, async (...args: unknown[]) => {
          await new Promise<void>((resolve) => ipcMain.once('test-release-fit', () => resolve()))
          return original(...args)
        })
        ipcMain.once('test-restore-fit', () => {
          ipcMain.removeHandler(name)
          ipcMain.handle(name, original)
        })
      })
      await page.getByRole('button', { name: '버리기', exact: true }).click()
      await expect(page.locator('.ws-state')).toContainText('후보를 버림')
      await full.click()
      await scope.selectOption('all')
      await expect(dialog.getByRole('status')).toHaveText('맞춤 경고 읽는 중')
      await expect(dialog.getByRole('button', { name: '다시 요청 · AI', exact: true })).toBeDisabled()
      await app.evaluate(({ ipcMain }) => {
        ipcMain.emit('test-restore-fit')
        ipcMain.emit('test-release-fit')
      })
      await expect(fullReason).toHaveValue(/컷 3: 받은 시트에서 그림이 칸 가장자리에 닿았습니다, 원본 시트 칸 가장자리에 투명 여백을 두게/)
      await full.click()
      // issues-final 35: the discarded candidate's warnings are read from its run, so the screen opened again asks them too.
      await page.reload()
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openTab(page, /^걷기/)
      await expectMotion(page, '걷기')
      await full.click()
      await scope.selectOption('all')
      await expect(fullReason).toHaveValue(/컷 3: 받은 시트에서 그림이 칸 가장자리에 닿았습니다/)
      await full.click()
      // A candidate drawn while a cut was changed: its warnings were of the old draft and are not asked again.
      await full.click()
      await scope.selectOption('all')
      await fullReason.fill(editedFull)
      await writeFile(hold, '')
      await dialog.getByRole('button', { name: '다시 요청 · AI', exact: true }).click()
      await expect.poll(async () => (await readRuns()).filter(({ task }) => task.kind === 'redo').length).toBe(3)
      await activeCut(5)
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const drawing = await cels()
      const area = await box(page, '.ws-canvas-area .ed-hit')
      await hit.click({ position: { x: 10.5 * area.width / 64, y: 7.5 * area.width / 64 } })
      await expect.poll(async () => (await cels()).c5).not.toEqual(drawing.c5)
      await rm(hold)
      await expect(page.getByText(/3번 컷 · 받은 시트에서 그림이 칸 가장자리에 닿았습니다/).first()).toBeVisible({ timeout: 120_000 })
      await page.getByRole('button', { name: '버리기', exact: true }).click()
      await expect(page.locator('.ws-state')).toContainText('후보를 버림')
      await full.click()
      await scope.selectOption('all')
      const changed = documentHash((await stage.readDraft()).document)
      expect(await page.evaluate(({ target, changed }) => window.aixelRuns.redoFitWarnings(target, changed),
        { target: { root, assetId, stageId: stage.stageId }, changed })).toEqual([])
      // The box opens once the screen has the changed draft.
      await expect(fullReason).toBeEnabled()
      await expect(fullReason).not.toHaveValue(/받은 시트에서/)
      await full.click()
      await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
      await third.check()
      await full.click()
      await expect(dialog.getByText('범위: 고른 컷 3')).toBeVisible()
      await fullReason.fill('컷 3: 투명 여백을 두고 그리게')
      await shot(page, 'w92-checked-editor-redo')
      await dialog.getByRole('button', { name: '다시 요청 · AI', exact: true }).click()
      await expect.poll(async () => (await readRuns()).find(({ task }) => task.kind === 'redo' && task.redo.reason === '컷 3: 투명 여백을 두고 그리게')?.task)
        .toMatchObject({ redo: { kind: 'cuts', frameIds: ['c3'], reason: '컷 3: 투명 여백을 두고 그리게' } })
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await page.getByRole('button', { name: '버리기', exact: true }).click()
      await expect(page.locator('.ws-state')).toContainText('후보를 버림')

      await activeCut(4)
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const clean = await cels()
      const canvas = await box(page, '.ws-canvas-area .ed-hit')
      const pixel = canvas.width / 64
      await hit.click({ position: { x: 10.5 * pixel, y: 7.5 * pixel } })
      await expect.poll(async () => (await cels()).c4).not.toEqual(clean.c4)
      const handDraft = await stage.readDraft()
      await recordRigMotionChecks(stage, handDraft.document, source, [
        { frameId: 'c3', text: '3번: 19칸이 캔버스 밖으로 잘립니다', check: 'drawn', rule: 'fit', notice: true },
        { frameId: 'c4', text: '4번: 7칸이 캔버스 밖으로 잘립니다', check: 'drawn', rule: 'fit', notice: true }
      ])
      await openTab(page, /^걷기/)
      await expectMotion(page, '걷기')
      await third.check()
      await page.getByRole('checkbox', { name: '컷 4 고르기', exact: true }).check()
      await openPicked()
      await expect(pickedReason).toHaveValue(/^컷 3: 19칸[^\n]*$/)
      await page.getByRole('button', { name: '손질한 컷도', exact: true }).click()
      await expect(pickedReason).toHaveValue(/^컷 3: 19칸[^\n]*\n컷 4: 7칸[^\n]*$/)
      await closePicked.click()
      await full.click()
      await expect(dialog.getByText('범위: 고른 컷 3')).toBeVisible()
      await expect(fullReason).toHaveValue(/^컷 3: 19칸[^\n]*$/)
      await dialog.getByLabel('손질한 컷도 다시 그리기').check()
      await expect(dialog.getByText('범위: 고른 컷 3, 4')).toBeVisible()
      await expect(fullReason).toHaveValue(/^컷 3: 19칸[^\n]*\n컷 4: 7칸[^\n]*$/)
      await shot(page, 'w92-include-hand-redo')
    })
  } finally {
    await fixture.dispose()
  }
})

test('W82 동작: 부분 작업본의 3번 컷만 재요청하고 다시 열어 받는다', async () => {
  test.setTimeout(300_000)
  const { fixture, assetId, open } = await tallCopy('W82 한 컷 다시 열기')
  const { root } = fixture.library
  const gate = join(dirname(root), 'hold-redo')
  const cli = join(dirname(root), 'bin', 'codex')
  const stopText = '처음 그리기에서 컷 4~6이 비었습니다.'
  try {
    await open(async (page) => {
      const asset = page.getByRole('button', { name: '톨', exact: true }).first()
      const next = page.locator('.ws-next')
      const cuts = page.locator('.wt-cut')
      const leave = () => page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await asset.click()
      await openSheetSource(page)
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await makeFromModel(page)
      // W87: 새 동작 자리 시간표에도 원본 컷이 있어, 동작이 열려 이름 칸이 사라지기를 먼저 기다린다.
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expect(cuts).toHaveCount(6, { timeout: 120_000 })

      const handle = await openAsset(fixture.library, assetId)
      const stageId = `motion-${handle.meta.motions['걷기']}`
      const stage = new StageStore<PixelDocument>(handle, stageId)
      const cels = async () => drawnLayer((await stage.readDraft()).document)?.cels
      expect(await stage.latestVersion()).toBeNull()
      await cuts.nth(2).click()
      // A stroke is refused while the cut is changing (「컷 바꾸는 중」): paint once cut 3 is shown.
      await expect(page.locator('.ws-info')).toContainText('컷 3')
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const clean = await cels()
      const canvas = await box(page, '.ws-canvas-area canvas')
      await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.15)
      await expect.poll(async () => (await cels())?.c3).not.toEqual(clean?.c3)
      await cuts.first().click()
      await expect(cuts.first()).toHaveAttribute('aria-pressed', 'true')
      await leave()
      const draft = await stage.readDraft()
      const document = structuredClone(draft.document)
      const painted = drawnLayer(document)!.cels
      for (const id of ['c4', 'c5', 'c6']) delete painted[id]
      await stage.replaceDraft(document, 'human', draft.origin!, draft)
      expect(Object.keys(painted)).toEqual(['c1', 'c2', 'c3'])
      const target = { root, assetId }
      await notePickStop(target, '걷기', { stageId, text: stopText, at: new Date().toISOString() })

      const redraw = async () => (await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), target))
        .find(({ task }) => task.kind === 'redo')
      const openWalk = async () => {
        await asset.click()
        await expectMotion(page, '걷기')
        await expect(cuts).toHaveCount(6)
      }
      await openWalk()
      await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청', exact: true }).click()
      await page.getByRole('button', { name: '손질한 컷도' }).click()
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')

      await writeFile(gate, '')
      const script = await readFile(cli, 'utf8')
      await writeFile(cli, script.replace('#!/bin/sh\n', `#!/bin/sh\nwhile [ -e "${gate}" ]; do sleep 0.1; done\n`))
      try {
        await next.click()
        await expect.poll(async () => (await redraw())?.state).toBe('running')
        await expect(next).toHaveCount(0)
        await expect(page.locator('.ws-todo').getByRole('button', { name: '멈추기' })).toBeVisible()
        await expect(page.locator('.ws-map .ws-spin')).toHaveCount(1)
        expect((await readPick(target, '걷기'))?.stop?.text).toBe(stopText)
        await leave()
        await openWalk()
        await expect(page.locator('.ws-state')).toHaveText(/^AI 그리는 중 · \d+:\d\d/)
        await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
        await cuts.first().click()
        await expect(cuts.first()).toHaveAttribute('aria-pressed', 'true')
        await leave()
      } finally {
        await rm(gate, { force: true })
      }

      await expect.poll(async () => (await redraw())?.decision, { timeout: 120_000 }).toBe('waiting')
      await openWalk()
      await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.wa-candidate img')).toBeVisible()
      await expect(next).toHaveText('받기')
      expect((await redraw())?.task).toMatchObject({ redo: { kind: 'cuts', frameIds: ['c3'] } })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('후보를 받음')
      const taken = drawnLayer((await stage.readDraft()).document)?.cels
      expect(taken?.c3).not.toEqual(painted.c3)
      expect(taken).toEqual({ ...painted, c3: taken?.c3 })
      expect((await readPick(target, '걷기'))?.stop?.text).toBe(stopText)
    })
  } finally {
    await fixture.dispose()
  }
})

for (const laterFails of [false, true]) test(laterFails
  ? 'W82 동작: 이어 만들기에서 나중 방향의 로그인 실패를 표시한다'
  : 'W82 동작: 뒤늦게 확정한 방향에서 기존 걷기를 이어 만들고 여섯 컷을 연다', async () => {
  test.setTimeout(300_000)
  const { fixture, open } = await tallCopy('W82 방향 이어 만들기')
  try {
    const { root } = fixture.library
    const { assetId, addLateDirections, confirmNe } = await quarterBiped(fixture.library, pythonPath!, { late: true, ne: false })
    const target = { root, assetId }
    const list = (page: Page) => page.evaluate((target) => window.aixelMotions.list(target), target)
    const walkJob = async (page: Page) => (await list(page)).pick?.jobs.find(({ name }) => name === '걷기')
    const task = async (page: Page, name: RegExp) => {
      await openTab(page, name)
    }
    let before: NonNullable<Awaited<ReturnType<typeof walkJob>>>
    let baseHash: string
    await open(async (page) => {
      const next = page.locator('.ws-next')
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await task(page, /^새 동작 만들기/)
      await openSheetSource(page)
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await expect(next).toHaveText('계획 요청 · AI')
      await makeFromModel(page)
      await expectMotion(page, '걷기', 120_000)
      before = (await walkJob(page))!
      const base = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), before.stages[0].stageId)
      baseHash = documentHash((await base.readDraft()).document)
    })

    await addLateDirections()
    await confirmNe()
    if (laterFails) {
      await quarterBipedStages(fixture.library, pythonPath!, assetId).run('08-parts-nw')
      const cli = join(dirname(root), 'bin', 'codex')
      const first = join(dirname(root), 'first-drawn-direction')
      const script = await readFile(cli, 'utf8')
      await writeFile(cli, script.replace('  mkdir -p "$dir/out"', `  if [ -f "${first}" ]; then
    echo '{"type":"turn.failed","error":{"message":"not logged in"}}'
    exit 17
  fi
  touch "${first}"
  mkdir -p "$dir/out"`))
    }
    await open(async (page) => {
      const next = page.locator('.ws-next')
      const dirs = page.locator('.ws-crumb-menu').nth(1)
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      const motions = page.getByRole('button', { name: '동작', exact: true }).first()
      const tabs = page.locator('.ws-tabs')
      await expect(tabs.or(motions).first()).toBeVisible()
      if (!(await tabs.isVisible())) await motions.click()
      await expectMotion(page, '걷기')
      await dirs.click()
      const menu = page.getByRole('menu', { name: '방향' })
      if (!laterFails) await expect(menu.getByRole('menuitemcheckbox', { name: '왼쪽 위', exact: true })).toBeDisabled()
      await menu.getByRole('menuitemcheckbox', { name: '오른쪽 위 이어서 만들기', exact: true }).click()
      await expectNewMotion(page)
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(dirs).toContainText('오른쪽 위')
      await expect(page.locator('.ws-state')).toContainText('남은 방향')
      await expect(next).toHaveText('걷기 이어서 만들기 · AI')
      await next.click()

      if (laterFails) {
        await expect(dirs).toContainText('왼쪽 위', { timeout: 120_000 })
        await expectNewMotion(page)
        await expect(page.getByRole('button', { name: '로그인 도움', exact: true })).toBeVisible()
      } else {
        await expectMotion(page, '걷기', 120_000)
        await expect(dirs).toContainText('오른쪽 위')
        await expect(page.locator('.wt-cut')).toHaveCount(6)
      }
      const job = (await walkJob(page))!
      expect(job.motion).toEqual(before.motion)
      expect(job.skipCutCleanup).toBe(true)
      expect(job.steps?.find(({ dir }) => dir === 'ne')?.state).toBe('built')
      if (laterFails) {
        const stopped = job.steps?.find(({ dir }) => dir === 'nw')
        expect(stopped?.state).toBe('stopped')
        expect(job.stop?.stageId).toBe(stopped?.stageId)
        expect(job.stop?.text).toContain('왼쪽 위')
        await expect(page.locator('.ws-note')).toContainText(job.stop!.text)
      } else {
        expect(job.later).toContain('nw')
      }
      const base = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), before.stages[0].stageId)
      expect(documentHash((await base.readDraft()).document)).toBe(baseHash)
      const turned = job.stages.find(({ dir }) => dir === 'ne')!
      const stage = new StageStore<PixelDocument>(base.asset, turned.stageId)
      const draft = await stage.readDraft()
      expect(draft.origin?.inputs[0]?.stageId).toBe('08-parts-ne')
      expect(Object.keys(drawnLayer(draft.document)?.cels ?? {})).toHaveLength(6)
    })
  } finally {
    await fixture.dispose()
  }
})
