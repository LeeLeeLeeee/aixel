import { _electron as electron, expect, test } from '@playwright/test'
import { writeClassicSettings, writeTestSettings } from './taskFixture'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { takeUnderlay } from '../../src/core/underlay'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import type { AixelRunsApi, RunStartRequest } from '../../src/shared/runs'
import { toStageScreen } from './stageScreen'

const DARK = '#14121a'
const RED = '#c0602e'
const GREEN = '#8ea26a'

test('컷 2에서 받은 밑바탕은 컷 2에서만 보이고 따라 칠할 수 있다', async () => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-underlay-cut-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(24, 16)
    for (let x = 4; x < 12; x++) setPixel(image, x, 8, DARK)
    setPixel(image, 5, 8, RED)
    setPixel(image, 12, 8, RED)
    const input = join(temp, 'source.png')
    await writeFile(input, encodePng(image))
    const { assetId } = await importPicture(lib, input, { name: '두 컷 시험' })
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const original = await touch.readDraft()
    const copy = duplicateFrame(original.document, 'f1')
    await touch.applyEdit({ author: 'human', reason: '컷 복제', baseHash: documentHash(original.document), changes: copy.changes })

    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    await writeFile(plan, JSON.stringify({ edits: [[{ x: 5, y: 8, before: RED, after: DARK }]] }))
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)
    await writeClassicSettings(join(temp, 'userdata'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'userdata')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const preview = (cut: number) => page.locator(`canvas[aria-label="1배 미리보기 · 컷 ${cut}"]`)
    const at = async (x: number, y: number): Promise<[number, number]> => {
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('편집 칸이 보이지 않습니다')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      return [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
    }
    const bodyCells = async (frameId: string) => {
      const { document: doc } = await touch.readDraft()
      const body = doc.layers.find((layer) => layer.id === 'body')
      if (!body) throw new Error('몸 레이어가 없습니다')
      return (await layerGrid(doc, { blobs: touch.asset.blobs }, body, frameId)).cells.slice(8 * 24 + 4, 8 * 24 + 6)
    }
    await button('두 컷 시험').click()
    await toStageScreen(page)
    await button('직접 고치기').click()
    await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
    await button('다음 컷 보기').click()
    await expect(preview(2)).toBeVisible()
    await button(RED).click()
    await page.mouse.click(...await at(4, 8))
    await expect.poll(() => bodyCells(copy.frameId)).toEqual([RED, RED])
    await button('사각형 선택').click()
    await page.mouse.move(...await at(5, 8))
    await page.mouse.down()
    await page.mouse.move(...await at(6, 9))
    await page.mouse.up()
    await button('AI에게 다시 요청').click()
    const dialog = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
    await expect(dialog.getByLabel('범위').locator('option:checked')).toHaveText('고른 곳만')
    await dialog.getByLabel('고칠 이유').fill('컷 2에서 고른 칸을 어둡게')
    await dialog.locator('.run-choice .run-pick select').first().selectOption('codex')
    await dialog.getByRole('button', { name: '다시 요청', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await button('단계 화면으로').click()
    const accept = button('밑바탕으로 받기')
    await expect(accept).toBeVisible({ timeout: 40_000 })
    await accept.click()
    await expect(accept).toHaveCount(0)
    await button('편집기에서 따라 칠하기').click()
    await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
    await expect(preview(2)).toBeVisible()
    const highlight = page.getByText('밑바탕과 다른 픽셀 1개', { exact: true })
    await expect(highlight).toBeVisible()
    const shots = process.env.AIXEL_E2E_SHOTS
    if (shots) await page.screenshot({ path: join(shots, 'reopened-cut2.png'), scale: 'css' })
    const runs = await page.evaluate(({ root, assetId }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      return aixelRuns.assetRuns(root, assetId)
    }, { root: lib.root, assetId })
    const accepted = runs.find((run) => run.decision === 'accepted')
    expect(accepted).toBeDefined()
    await expect(button(`AI 결과 · 실행 ${accepted?.number}`)).toBeVisible()
    const pixels = await page.locator('canvas.ed-layer').evaluate((canvas: HTMLCanvasElement) => {
      const zoom = canvas.width / 24
      const ctx = canvas.getContext('2d')
      return [1, Math.floor(zoom / 2)].map((offset) => Array.from(ctx?.getImageData(5 * zoom + offset, 8 * zoom + offset, 1, 1).data ?? []))
    })
    expect(pixels).toEqual([[115, 241, 255, 255], [192, 96, 46, 255]])

    await button('이전 컷 보기').click()
    await expect(preview(1)).toBeVisible()
    await expect(highlight).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^위 그림 옅게/ })).toBeDisabled()
    await expect(page.getByText('컷 2 밑바탕', { exact: true })).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'other-cut1.png'), scale: 'css' })
    await button('연필').click()
    await button(RED).click()
    await page.keyboard.press('u')
    await page.mouse.click(...await at(4, 8))
    await expect(page.locator('.ed-msg')).toContainText('컷 2 밑바탕')
    await expect(button('밑바탕 색 (U)')).toHaveAttribute('aria-pressed', 'true')

    await button('다음 컷 보기').click()
    await expect(preview(2)).toBeVisible()
    await button(RED).click()
    await page.mouse.click(...await at(5, 8))
    await expect.poll(() => bodyCells(copy.frameId)).toEqual([RED, DARK])
    expect(await bodyCells('f1')).toEqual([DARK, RED])
    expect((await touch.readDraft()).document.layers.find((layer) => layer.kind === 'reference')).toMatchObject({ frameId: copy.frameId })
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('AI 결과를 밑바탕으로 받고 U 또는 단추로 따라 칠하기를 켜고 끈다', async () => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-underlay-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(24, 16)
    for (let x = 4; x < 12; x++) setPixel(image, x, 8, DARK)
    setPixel(image, 12, 8, RED)
    setPixel(image, 13, 8, GREEN)
    const input = join(temp, 'source.png')
    await writeFile(input, encodePng(image))
    const { assetId } = await importPicture(lib, input, { name: '밑바탕 시험' })
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    await writeFile(plan, JSON.stringify({ edits: [[{ x: 5, y: 8, before: DARK, after: RED }]] }))
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)
    await writeClassicSettings(join(temp, 'userdata'))
    const launch = () => electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'userdata')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    app = await launch()
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '밑바탕 시험', exact: true }).click()
    await toStageScreen(page, '손질')
    await page.getByRole('tab', { name: '칠한 곳만 다시' }).click()
    const area = await page.locator('.pic-paint').boundingBox()
    if (!area) throw new Error('no stage paint area')
    await page.mouse.click(area.x + (5.5 / 24) * area.width, area.y + (8.5 / 16) * area.height)
    await page.locator('.run-choice .run-pick select').first().selectOption('codex')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('칠한 칸 다시')
    await page.getByRole('button', { name: 'Codex에 다시 요청', exact: true }).click()
    const accept = page.getByRole('button', { name: '밑바탕으로 받기' })
    await expect(accept).toBeVisible({ timeout: 40_000 })
    // M20 5: the three ways sit side by side at the top of 「할 일」, each with what it does; the card below has none.
    const next = page.locator('.todo-next')
    await expect(next.locator('.todo-next-choices li')).toHaveText(['받기그림에 넣음', '밑바탕으로 받기따라 칠할 밑바탕으로 둠', '버리기기록만 남김'])
    await expect(accept).toHaveCount(1)
    expect((await accept.boundingBox())?.y ?? 900).toBeLessThan(500)
    const shots = process.env.AIXEL_E2E_SHOTS
    if (shots) await page.screenshot({ path: join(shots, 'm20-5-underlay-choices.png') })
    await accept.click()
    await expect(accept).toHaveCount(0)
    await expect(next).toContainText('밑바탕으로 받음')
    if (shots) await page.screenshot({ path: join(shots, 'm20-5-underlay-taken.png') })
    let draft = await touch.readDraft()
    const body = draft.document.layers.find((layer) => layer.id === 'body')
    if (!body) throw new Error('no body layer')
    expect((await layerGrid(draft.document, { blobs: touch.asset.blobs }, body, 'f1')).cells[8 * 24 + 5]).toBe(DARK)
    expect(draft.document.layers.filter((layer) => layer.kind === 'reference').map((layer) => layer.name)).toEqual([expect.stringContaining('칠한 곳만 다시')])

    await expect(next.getByRole('button', { name: '직접 고치기', exact: true })).toHaveCount(0)
    await next.getByRole('button', { name: '편집기에서 따라 칠하기' }).click()
    const highlight = page.getByText('밑바탕과 다른 픽셀 1개', { exact: true })
    await expect(highlight).toBeVisible()
    await expect(page.getByText('켜고 따라 칠하기', { exact: true })).toBeVisible()
    const underlayView = page.getByRole('button', { name: /^위 그림 옅게/ })
    await underlayView.click()
    await expect(underlayView).toHaveAttribute('aria-pressed', 'true')
    const opacity = page.getByRole('slider', { name: '위 그림' })
    await expect(opacity).toHaveValue('50')
    if (shots) await page.screenshot({ path: join(shots, 'pixel-underlay.png') })
    await opacity.fill('0')
    const underlayShot = decodePng(await page.locator('canvas.ed-layer').screenshot({ scale: 'css' }))
    const shownX = Math.floor(5.5 * underlayShot.width / 24)
    const shownY = Math.floor(8.5 * underlayShot.height / 16)
    expect(underlayShot.data[(shownY * underlayShot.width + shownX) * 4]).toBeGreaterThan(150)
    await underlayView.click()
    await expect(highlight).toBeVisible()
    await expect(highlight).toHaveCount(0, { timeout: 7000 })
    await page.getByRole('button', { name: '단계 화면으로' }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    await expect(highlight).toHaveCount(0)
    await page.getByRole('button', { name: '단계 화면으로' }).click()

    // A second image exercises nearest-palette mapping, transparent cells, and an image above the AI result.
    const reference = blankImage(24, 16)
    setPixel(reference, 0, 1, '#96a662')
    setPixel(reference, 2, 1, GREEN)
    setPixel(reference, 5, 8, GREEN)
    const swatch = { id: 'swatch', name: 'swatch', kind: 'reference' as const, visible: false, image: await touch.asset.blobs.put(encodePng(reference), 'png'), x: 0, y: 0 }
    await touch.applyEdit({ author: 'tool:test', reason: '단계 밑그림', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers'], before: draft.document.layers as never, after: [...draft.document.layers, swatch] as never }] })
    draft = await touch.readDraft()
    await takeUnderlay({ stage: touch, ctx: { blobs: touch.asset.blobs }, png: encodePng(reference), draftHash: documentHash(draft.document), source: '시험', runId: 'r-test' })
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('h1')).toContainText('손질 · 편집기')
    const removeReference = page.getByRole('button', { name: '밑바탕 지우기' })
    await page.getByRole('button', { name: 'swatch', exact: true }).click()
    await expect(removeReference).toBeDisabled()
    await expect(page.locator('.ed-layer-why')).toHaveText('단계에서 쓰는 밑바탕은 지울 수 없습니다')
    await page.getByRole('button', { name: '밑바탕 · 시험 · 실행 r-test', exact: true }).click()
    await expect(removeReference).toBeEnabled()
    await expect(page.getByRole('button', { name: '밑바탕 깔기' })).toBeVisible()
    await page.getByRole('button', { name: '몸', exact: true }).click()
    const eyes = page.locator('button.ed-eye').and(page.getByRole('button', { name: /^(밑바탕 · |AI 결과 · 실행 )/ }))
    await expect(eyes).toHaveCount(2)
    const art = page.locator('canvas.ed-layer')
    const alphaAt = (x: number, y: number) => art.evaluate((canvas: HTMLCanvasElement, point) => {
      const zoom = canvas.width / 24
      return canvas.getContext('2d')?.getImageData(Math.floor((point.x + 0.5) * zoom), Math.floor((point.y + 0.5) * zoom), 1, 1).data[3]
    }, { x, y })
    await expect.poll(() => alphaAt(0, 1)).toBeGreaterThan(0)
    await underlayView.click()
    await expect(underlayView).toHaveAttribute('aria-pressed', 'true')
    for (const look of ['실루엣', '흑백']) {
      await page.getByRole('button', { name: look, exact: true }).click()
      await expect(underlayView).toBeDisabled()
      await expect.poll(() => alphaAt(0, 1)).toBe(0)
      await expect.poll(() => alphaAt(5, 8)).toBe(255)
    }
    await page.getByRole('button', { name: '그대로', exact: true }).click()
    await expect(underlayView).toHaveAttribute('aria-pressed', 'true')
    await underlayView.click()
    await expect(underlayView).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => alphaAt(0, 1)).toBeGreaterThan(0)
    for (let i = 0; i < 2; i++) {
      await eyes.nth(i).click()
      await expect(eyes.nth(i)).toHaveAttribute('aria-pressed', 'false')
    }
    await page.keyboard.press('u')
    await expect(page.locator('.ed-msg')).toContainText('밑바탕 없음')
    await page.keyboard.press('u')
    for (let i = 0; i < 2; i++) {
      await eyes.nth(i).click()
      await expect(eyes.nth(i)).toHaveAttribute('aria-pressed', 'true')
    }
    await page.getByRole('button', { name: RED, exact: true }).click()
    const box = await page.locator('.ed-hit').boundingBox()
    if (!box) throw new Error('no editor canvas')
    const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
    await page.getByRole('button', { name: '스포이트' }).click()
    await page.mouse.click(...at(5, 8))
    await expect(page.getByRole('button', { name: DARK, exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: '연필', exact: true }).click()
    await page.getByRole('button', { name: RED, exact: true }).click()
    const history = await page.locator('.ed-history-row').count()
    await page.mouse.move(...at(0, 1))
    const toggle = page.getByRole('button', { name: '밑바탕 색 (U)' })
    await toggle.click()
    await page.mouse.move(...at(0, 1))
    await expect(page.getByLabel(`밑바탕 색 ${GREEN}`)).toBeVisible()
    await page.keyboard.press('u')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByLabel(`밑바탕 색 ${GREEN}`)).toHaveCount(0)
    await page.mouse.move(...at(0, 1))
    await page.keyboard.press('u')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByLabel(`밑바탕 색 ${GREEN}`)).toBeVisible()
    await page.mouse.down()
    await page.mouse.move(...at(2, 1))
    await page.keyboard.press('u')
    await page.mouse.move(...at(4, 1))
    await page.mouse.up()
    await expect(page.locator('.ed-history-row')).toHaveCount(history + 1)
    draft = await touch.readDraft()
    const edited = draft.document.layers.find((layer) => layer.id === 'body')
    if (!edited) throw new Error('no body layer after painting')
    expect((await layerGrid(draft.document, { blobs: touch.asset.blobs }, edited, 'f1')).cells.slice(24, 29)).toEqual([GREEN, null, GREEN, RED, RED])
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect(page.locator('.ed-history-row')).toHaveCount(history)
    draft = await touch.readDraft()
    const undone = draft.document.layers.find((layer) => layer.id === 'body')
    if (!undone) throw new Error('no body layer after undo')
    expect((await layerGrid(draft.document, { blobs: touch.asset.blobs }, undone, 'f1')).cells.slice(24, 29)).toEqual([null, null, null, null, null])

    // The editor's reason request also returns through the shared underlay acceptance path.
    const requestButton = page.getByRole('button', { name: 'AI에게 다시 요청', exact: true })
    await requestButton.click()
    const dialog = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
    const reason = dialog.getByLabel('고칠 이유')
    await reason.fill('편집기에서 요청')
    await reason.press('Escape')
    await expect(dialog).toBeHidden()
    await requestButton.click()
    await expect(reason).toHaveValue('편집기에서 요청')
    await page.locator('h1').click()
    await expect(dialog).toBeHidden()
    await requestButton.click()
    await dialog.locator('.run-choice .run-pick select').first().selectOption('codex')
    await dialog.getByRole('button', { name: '다시 요청' }).click()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: '단계 화면으로' }).click()
    await expect(accept).toBeVisible({ timeout: 40_000 })
    await accept.click()
    await expect(accept).toHaveCount(0)
    draft = await touch.readDraft()
    expect(draft.document.layers.filter((layer) => layer.kind === 'reference')).toHaveLength(4)

    // An attempted change outside the rectangle is rejected, while a cell inside changes.
    await writeFile(plan, JSON.stringify({ edits: [[{ x: 4, y: 8, before: DARK, after: RED }], [{ x: 5, y: 8, before: DARK, after: RED }]] }))
    await page.getByRole('button', { name: '편집기에서 따라 칠하기' }).click()
    await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    await page.mouse.move(...at(5, 8))
    await page.mouse.down()
    await page.mouse.move(...at(6, 9))
    await page.mouse.up()
    await expect(page.locator('.ed-sel')).toBeVisible()
    await page.getByRole('button', { name: 'AI에게 다시 요청', exact: true }).click()
    const scope = dialog.getByLabel('범위')
    await expect(scope.locator('option:checked')).toHaveText('고른 곳만')
    await scope.selectOption('reason')
    await expect(dialog.getByText(/범위: 그림 전체/)).toBeVisible()
    await scope.selectOption('painted')
    await expect(dialog.getByText(/고른 곳 4픽셀 · 지금 컷 · 몸 레이어/)).toBeVisible()
    await dialog.getByLabel('고칠 이유').fill('고른 헬멧 칸 하나를 붉게')
    await dialog.getByRole('button', { name: '다시 요청' }).click()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: '단계 화면으로' }).click()
    await expect(accept).toBeVisible({ timeout: 40_000 })
    await expect(page.getByText(/바뀐 픽셀 1개 · (고른|칠한) 곳 밖 0개/)).toBeVisible()
    const selected = await page.evaluate(async ({ root, assetId }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      const run = (await aixelRuns.assetRuns(root, assetId)).find(({ decision }) => decision === 'waiting')
      if (!run) throw new Error('기다리는 실행이 없습니다')
      return { runId: run.runId, reply: await aixelRuns.runResult(run.runId) }
    }, { root: lib.root, assetId })
    expect(selected.reply).toMatchObject({
      ok: true,
      result: { aiCells: [{ frameId: 'f1', layerId: 'body', x: 5, y: 8, ai: RED }], outsidePainted: [] }
    })
    const { request } = JSON.parse(await readFile(join(touch.asset.dir, 'runs', selected.runId, 'run.json'), 'utf8')) as { request: RunStartRequest }
    expect(request.editorSelection).toEqual({ frameId: 'f1', layerId: 'body' })
    expect(request.task).toMatchObject({ kind: 'redo', redo: { kind: 'painted', cells: [{ x: 5, y: 8 }, { x: 6, y: 8 }, { x: 5, y: 9 }, { x: 6, y: 9 }] } })
    await accept.click()
    await expect(accept).toHaveCount(0)
    await writeFile(plan, JSON.stringify({ edits: [[{ x: 5, y: 8, before: DARK, after: RED }]] }))

    // Reopen a fresh run record: the server refuses it as an underlay, so the button must stay hidden.
    await page.getByRole('tab', { name: '이유만 적고 다시' }).click()
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('다시 열 결과')
    await page.getByRole('button', { name: 'Codex에 다시 요청', exact: true }).click()
    await expect(accept).toBeVisible({ timeout: 40_000 })
    await app.close()
    app = undefined
    const runsDir = join(touch.asset.dir, 'runs')
    const records = await Promise.all((await readdir(runsDir)).map(async (id) => {
      const file = join(runsDir, id, 'run.json')
      const record = JSON.parse(await readFile(file, 'utf8')) as { view: { decision: string }; fresh: boolean }
      return { file, record }
    }))
    const waiting = records.find(({ record }) => record.view.decision === 'waiting')
    if (!waiting) throw new Error('기다리는 실행이 없습니다')
    waiting.record.fresh = true
    await writeFile(waiting.file, JSON.stringify(waiting.record))
    app = await launch()
    const reopened = await app.firstWindow()
    await reopened.getByRole('button', { name: '밑바탕 시험', exact: true }).click()
    await toStageScreen(reopened, '손질')
    await expect(reopened.getByRole('button', { name: '받기', exact: true })).toBeEnabled()
    await expect(reopened.getByRole('button', { name: '밑바탕으로 받기' })).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('밑바탕 받기가 거절된 뒤 같은 결과를 일반 수락하면 밑바탕 안내가 없다', () => takeAfterRefusal(false))
test('W87 작업 화면에서 일반 수락한 그림을 열면 밑바탕이 없다', () => takeAfterRefusal(true))

async function takeAfterRefusal(workspace: boolean): Promise<void> {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-underlay-refused-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(24, 16)
    for (let x = 4; x < 12; x++) setPixel(image, x, 8, DARK)
    setPixel(image, 12, 8, RED)
    const input = join(temp, 'source.png')
    await writeFile(input, encodePng(image))
    const { assetId } = await importPicture(lib, input, { name: '밑바탕 거절 시험' })
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    await writeFile(plan, JSON.stringify({ edits: [[{ x: 5, y: 8, before: DARK, after: RED }]] }))
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)
    const userData = join(temp, 'userdata')
    await (workspace ? writeTestSettings(userData) : writeClassicSettings(userData))
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    // The first take as an underlay is refused, as when the draft changed after the result was shown.
    const patched = await app.evaluate(({ ipcMain }) => {
      const map = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const original = map.get('runs:accept')
      if (!original) return false
      let refused = false
      ipcMain.removeHandler('runs:accept')
      ipcMain.handle('runs:accept', (...args) => {
        const request = args[1] as { destination?: string }
        if (request.destination === 'underlay' && !refused) {
          refused = true
          return { ok: false, error: '결과를 본 뒤 작업본이 바뀌었습니다. 결과를 다시 보고 받아들여 주세요' }
        }
        return original(...args)
      })
      return true
    })
    expect(patched).toBe(true)
    await page.getByRole('button', { name: '밑바탕 거절 시험', exact: true }).click()
    await toStageScreen(page, '손질')
    await page.getByRole('tab', { name: '칠한 곳만 다시' }).click()
    const area = await page.locator('.pic-paint').boundingBox()
    if (!area) throw new Error('no stage paint area')
    await page.mouse.click(area.x + (5.5 / 24) * area.width, area.y + (8.5 / 16) * area.height)
    await page.locator('.run-choice .run-pick select').first().selectOption('codex')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('칠한 칸 다시')
    await page.getByRole('button', { name: 'Codex에 다시 요청', exact: true }).click()
    const next = page.locator('.todo-next')
    const take = next.getByRole('button', { name: '밑바탕으로 받기' })
    await expect(take).toBeVisible({ timeout: 40_000 })
    await take.click()
    await expect(page.getByText('결과를 본 뒤 작업본이 바뀌었습니다', { exact: false }).first()).toBeVisible()
    await expect(take).toBeVisible()
    await next.getByRole('button', { name: '받기', exact: true }).click()
    await expect(take).toHaveCount(0)
    await expect(next).not.toContainText('밑바탕으로 받음')
    await expect(next.getByRole('button', { name: '편집기에서 따라 칠하기' })).toHaveCount(0)
    const draft = await touch.readDraft()
    const body = draft.document.layers.find((layer) => layer.id === 'body')
    if (!body) throw new Error('no body layer')
    expect((await layerGrid(draft.document, { blobs: touch.asset.blobs }, body, 'f1')).cells[8 * 24 + 5]).toBe(RED)
    expect(draft.document.layers.filter((layer) => layer.kind === 'reference')).toHaveLength(0)
    if (workspace) {
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      await expect(page.locator('.ws-canvas-area .ed-hit')).toBeVisible()
      await page.keyboard.press('u')
      await expect(page.locator('.ws-note')).toContainText('밑바탕 없음')
    }
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
}
