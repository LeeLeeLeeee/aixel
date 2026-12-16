import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptMotion, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { createMotion, findMotions, readMotion, readMotionReview, saveMotionPlan } from '../../src/core/stages/motions'
import type { AixelRunsApi, RunTask } from '../../src/shared/runs'
import { quarterBiped } from '../fixtures/quarterBiped'
import { toStageScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
test.setTimeout(90_000)

const SKIN = '#ecb572'
const BLUE = '#5a88a8'
const PALE = '#e8e0c8'
const worker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const

type Fixture = Awaited<ReturnType<typeof prepareTaskFixture>>
type MotionCase = { page: Page; fixture: Fixture; ai: Awaited<ReturnType<typeof prepareFakeAi>>; stage: StageStore<PixelDocument> }

async function seedPlainMotion(fixture: Fixture, count: number, built: boolean) {
  const { library } = fixture
  const png = join(library.root, 'reference.png')
  const image = blankImage(32, 32)
  for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(image, x, y, y < 15 ? SKIN : BLUE)
  await writeFile(png, encodePng(image))
  const { assetId } = await importPicture(library, png, { name: '인형', palette: [SKIN, BLUE, PALE] })
  const asset = await openAsset(library, assetId)
  await new StageStore(asset, '04-touch').commitVersion('human')
  const target = { root: library.root, assetId }
  const { stageId } = await createMotion(target, { name: '흔들기', description: '몸을 좌우로 흔듭니다.', frameCount: count, loop: true })
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const motion = { ...target, stageId }
  const settings = await readMotion(stage)
  await saveMotionPlan(motion, { kind: 'hold', rows: settings.plan.rows.map((row, index) => ({ ...row, pose: `자세 ${index + 1}` })) })
  if (!built) return stage
  const prepared = await prepareMotionRun({ target: motion, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '한 장 움직이기' }, seenDraftHash: null }, { resourceRoot: process.cwd(), pythonPath })
  const { document } = await runHoldMotion(prepared, join(library.root, 'hold'), {})
  await acceptMotion(prepared, document, 'initial-hold')
  return stage
}

async function motionCase(name: string, count: number, run: (data: MotionCase) => Promise<void>, { tool = 'codex', built = true }: { tool?: 'codex' | 'claude'; built?: boolean } = {}) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const stage = await seedPlainMotion(fixture, count, built)
    const ai = await prepareFakeAi(dirname(fixture.library.root))
    const userData = join(dirname(fixture.library.root), 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...ai.env } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate((tool) => localStorage.setItem('aixel.runTool', tool), tool)
      await page.getByRole('button', { name: '인형', exact: true }).click()
      await toStageScreen(page)
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: /^흔들기/ }).click()
      await expect(page.getByRole('heading', { name: '흔들기', exact: true })).toBeVisible()
      await run({ page, fixture, ai, stage })
    } finally { await app.close() }
  } finally { await fixture.dispose() }
}

for (const action of ['계획 저장', '동작 만들기']) {
  test(`M02 ${action} 뒤 컷 시간, 높이, 각도, 이동, 붙이기와 공중 표시를 저장한다`, async () => {
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture('직접 설계')
    try {
      const { assetId } = await quarterBiped(fixture.library, pythonPath!, { ne: false })
      const ai = await prepareFakeAi(dirname(fixture.library.root))
      const userData = join(dirname(fixture.library.root), 'user')
      await mkdir(userData)
      await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
      const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...ai.env } })
      try {
        const page = await app.firstWindow()
        await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
        await toStageScreen(page)
        await page.getByRole('button', { name: '동작', exact: true }).first().click()
        const form = page.getByRole('form', { name: '동작 직접 설계하기' })
        if (!await form.isVisible()) await page.locator('.motion-request > summary').click()
        await form.getByLabel('새 동작 이름').fill('짧게 뛰기')
        await form.getByLabel('어떻게 움직이나요?').fill('두 번째 컷에서 몸을 위로 올립니다.')
        const count = form.getByRole('group', { name: '컷 수' })
        await count.getByRole('button', { name: '직접 적기' }).click()
        await count.getByLabel('컷 수 직접 적기').fill('2')
        await count.getByLabel('컷 수 직접 적기').press('Enter')
        await form.getByLabel('반복 재생').uncheck()
        await form.getByRole('button', { name: /계획 작성|빈 계획/ }).click()
        for (const [i, ms, height, angle, pose] of [[1, 80, 0, 5, '발을 딛습니다'], [2, 150, 2, 15, '몸을 올립니다']] as const) {
          await page.getByLabel(`컷 ${i} 자세`, { exact: true }).fill(pose)
          await page.getByRole('group', { name: `컷 ${i} 시간` }).getByRole('button', { name: `${ms}ms`, exact: true }).click()
          await page.getByLabel(`컷 ${i} 몸 높이`).fill(String(height))
          await page.getByLabel(`컷 ${i} 부위 각도`).fill(String(angle))
        }
        await expect(page.getByLabel('컷 1 공중')).not.toBeChecked()
        await expect(page.getByLabel('컷 2 공중')).toBeChecked()
        const bone = await page.getByLabel('컷 2 움직일 부위').inputValue()
        await page.getByLabel('컷 2 좌우 이동').fill('1')
        await page.getByLabel('컷 2 위아래 이동').fill('-1')
        await page.getByLabel('컷 2 붙이기').selectOption(action === '계획 저장' ? 'hide' : 'default')
        const planAction = page.getByRole('button', { name: action, exact: true })
        expect((await planAction.boundingBox())?.height).toBe(36)
        await planAction.click()
        const load = async () => (await findMotions(await openAsset(fixture.library, assetId))).find(({ settings }) => settings.request.name === '짧게 뛰기')
        await expect.poll(async () => (await load())?.settings.plan.rows.map(({ durationMs }) => durationMs)).toEqual([80, 150])
        const saved = (await load())!.settings
        expect(saved.request).toMatchObject({ loop: false, frameCount: 2 })
        expect(saved.plan.rig?.cuts.map(({ air }) => !!air)).toEqual([false, true])
        expect(Object.values(saved.plan.rig!.poses[1].move)).toContainEqual({ x: 0, y: -2 })
        expect(saved.plan.rig!.poses[1].move[bone]).toEqual({ x: 1, y: -1 })
        expect(saved.plan.rig!.poses[1].attach[bone]).toBe(action === '계획 저장' ? null : undefined)
        expect(saved.plan.rig!.poses.map(({ rot }) => rot[bone])).toEqual([5, 15])
        if (action === '계획 저장') await expect(page.getByText('컷 계획을 저장했습니다.', { exact: true })).toBeVisible()
        else await expect(page.getByRole('region', { name: '동작 상태' })).toContainText(/실행|만들기|검사/)
      } finally { await app.close() }
    } finally { await fixture.dispose() }
  })
}

test('M02 한 장 움직이기에서 컷의 행을 끌고 바닥에서 멈춘 뒤 제자리로 돌린다', () =>
  motionCase('컷 행 옮기기', 3, async ({ page }) => {
    const hold = page.getByRole('group', { name: '컷 옮기기' })
    await hold.getByRole('group', { name: '맞출 컷' }).getByRole('button', { name: '컷 2' }).click()
    const pad = hold.getByLabel('컷 2 옮기기 그림')
    await pad.focus()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    const padBox = await pad.boundingBox()
    if (!padBox) throw new Error('no pad')
    const zoom = Number(await pad.getAttribute('data-zoom'))
    const last = Number(await pad.getAttribute('data-last'))
    const lineX = padBox.x + padBox.width / 2
    await page.mouse.move(lineX, padBox.y + (last + 1) * zoom)
    await page.mouse.down()
    await page.mouse.move(lineX, padBox.y + 17 * zoom, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator('.motion-plan tbody tr').nth(1)).toContainText('위 2칸 · 0행부터 16행까지')
    // M15c 리뷰 2: with cut 3 moved down, the 아래 행 line stops before the moved rows would cover the floor, and one
    // press takes the whole drag back.
    await hold.getByRole('group', { name: '맞출 컷' }).getByRole('button', { name: '컷 3' }).click()
    const pad3 = hold.getByLabel('컷 3 옮기기 그림')
    await pad3.focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    const floor = Number(await pad3.getAttribute('data-floor'))
    const last3 = Number(await pad3.getAttribute('data-last'))
    await page.mouse.move(lineX, padBox.y + (last3 + 1) * zoom)
    await page.mouse.down()
    await page.mouse.move(lineX, padBox.y + floor * zoom, { steps: 6 })
    await page.mouse.up()
    const stopped = Number(await pad3.getAttribute('data-last'))
    expect(stopped).toBeGreaterThan(last3)
    expect(stopped).toBeLessThan(floor - 1)
    // An arrow move after the drag is not taken back with it: the button waits until the cut is as the drag left it.
    const undoDrag = hold.getByRole('button', { name: '방금 끌기 되돌리기' })
    await expect(undoDrag).toBeEnabled()
    await pad3.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(undoDrag).toBeDisabled()
    await page.keyboard.press('ArrowRight')
    await expect(undoDrag).toBeEnabled()
    await undoDrag.click()
    await expect(page.locator('.motion-plan tbody tr').nth(2)).toContainText('아래 2칸 · 0행부터 허리까지(기본)')
    await hold.getByRole('button', { name: '제자리로' }).click()
    await expect(page.locator('.motion-plan tbody tr').nth(2)).toContainText('그대로 · 0행부터 허리까지(기본)')
  }, { built: false }))

test('M06b 처음 만든 컷을 버린 뒤 같은 계획을 다시 승인해 받는다', () =>
  motionCase('첫 동작 받기', 2, async ({ page, stage }) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const approve = button('동작 만들기')
    const accept = button('받기')
    const discard = button('버리기')
    await approve.click()
    await expect(accept).toBeEnabled({ timeout: 30_000 })
    await button('결과 보기').click()
    await expect(page.locator('[data-motion-section="result"]')).toBeFocused()
    await discard.click()
    await expect(accept).toHaveCount(0)
    await expect(discard).toHaveCount(0)
    expect(await stage.hasDraft()).toBe(false)
    await expect(approve).toBeEnabled()
    await approve.click()
    await expect(accept).toBeEnabled({ timeout: 30_000 })
    await accept.click()
    await expect(accept).toHaveCount(0)
    await expect.poll(async () => (await stage.readDraft()).document.frames.length).toBe(2)
    await button('그림 검토 열기').click()
    await expect(page.locator('[data-motion-section="review"]')).toBeFocused()
    const { document } = await stage.readDraft()
    const body = document.layers.find((layer) => layer.kind === 'pixel')!
    for (const frame of document.frames) {
      const grid = await layerGrid(document, { blobs: stage.asset.blobs }, body, frame.id)
      expect(grid.cells).toContain(SKIN)
    }
  }, { built: false }))

async function runCells({ page, fixture, ai, stage }: MotionCase, conflict: boolean, frameIndex = 0) {
  const { document } = await stage.readDraft()
  const layer = document.layers.find((item) => item.kind === 'pixel')!
  const frameId = document.frames[frameIndex].id
  const gridOf = (doc: PixelDocument, id: string) => layerGrid(doc, { blobs: stage.asset.blobs }, doc.layers.find((item) => item.id === layer.id)!, id)
  const grid = await gridOf(document, frameId)
  const indices = grid.cells.map((color, i) => color === SKIN ? i : -1).filter((i) => i >= 0).slice(0, 2)
  expect(indices).toHaveLength(2)
  const cells = indices.map((i) => ({ x: i % grid.width, y: Math.floor(i / grid.width) }))
  await ai.setPlan({ edits: [cells.map((cell) => ({ ...cell, before: SKIN, after: BLUE }))], waitAfterFirstMs: conflict ? 4000 : 0 })
  const target = { root: fixture.library.root, assetId: stage.asset.meta.assetId, stageId: stage.stageId }
  const task: RunTask = { kind: 'redo', redo: { kind: 'painted', reason: '머리 두 칸에 파랑을 칠합니다', cells } }
  const started = await page.evaluate(({ target, task, worker, seen, editorSelection }) => {
    const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
    return aixelRuns.startRun({ target, task, worker, seenDraftHash: seen, editorSelection })
  }, { target, task, worker, seen: documentHash(document), editorSelection: { frameId, layerId: layer.id } })
  expect(started.ok, JSON.stringify(started)).toBe(true)
  if (conflict) {
    await expect(page.getByRole('region', { name: '실행 중', exact: true })).toBeVisible()
    const change: CellsChange = { type: 'cells', layerId: layer.id, frameId, cells: cells.map((cell) => ({ ...cell, before: SKIN, after: PALE })) }
    await stage.applyEdit({ author: 'human', reason: '머리 두 칸을 손질합니다', baseHash: documentHash(document), changes: [change] })
    await expect(page.getByText('겹친 픽셀 2개 · 2개 선택 필요', { exact: true })).toBeVisible({ timeout: 30_000 })
  }
  const result = page.locator('section.card').filter({ has: page.getByRole('heading', { name: /^실행 \d+ 결과/ }) })
  await expect(result).toBeVisible({ timeout: 30_000 })
  return {
    result, cells,
    colors: async () => {
      const saved = await gridOf((await stage.readDraft()).document, frameId)
      return indices.map((i) => saved.cells[i])
    },
    others: async () => {
      const draft = (await stage.readDraft()).document
      return Promise.all(draft.frames.filter(({ id }) => id !== frameId).map(({ id }) => gridOf(draft, id)))
    }
  }
}

for (const [choice, expected] of [['모두 내 것', PALE], ['모두 AI 것', BLUE]] as const) {
  test(`M06a 2번 컷을 보면서 1번 컷의 겹친 두 칸에 ${choice}을 저장한다`, async () => {
    await motionCase('겹친 칸 고르기', 2, async (data) => {
      const { result, cells, colors, others } = await runCells(data, true)
      const accept = result.getByRole('button', { name: '받기', exact: true })
      await expect(accept).toBeDisabled()
      const otherBefore = await others()
      const preview = data.page.getByRole('region', { name: '동작 미리보기' })
      const jump = data.page.getByRole('button', { name: '1번 컷 보기' })
      await expect(jump).toBeVisible()
      await preview.getByRole('button', { name: '컷 2 보기' }).click()
      await expect(jump).toBeVisible()
      await jump.click()
      await expect(preview.getByRole('button', { name: '컷 1 보기' })).toHaveAttribute('aria-pressed', 'true')
      for (const { x, y } of cells) await expect(result.getByText(new RegExp(`\\(${x}, ?${y}\\)`))).toBeVisible()
      await result.getByRole('button', { name: choice }).click()
      await expect(accept).toBeEnabled()
      await accept.click()
      await expect(result).toHaveCount(0)
      expect(await colors()).toEqual([expected, expected])
      expect(await others()).toEqual(otherBefore)
    })
  })
}

for (const [action, conflict, expected] of [['받기', false, BLUE], ['버리기', true, PALE]] as const) {
  test(`M06b ${action} 뒤 다시 열어도 실제 컷 색이 맞는다`, async () => {
    await motionCase('결과 닫기', 2, async (data) => {
      const { result, colors, others } = await runCells(data, conflict)
      const otherBefore = await others()
      const accept = result.getByRole('button', { name: '받기', exact: true })
      if (conflict) await expect(accept).toBeDisabled()
      else await expect(accept).toBeEnabled()
      await result.getByRole('button', { name: action, exact: true }).click()
      await expect(result).toHaveCount(0)
      const tabs = data.page.getByRole('navigation', { name: '동작 목록' })
      await tabs.getByRole('button', { name: '동작 더 만들기' }).click()
      await tabs.getByRole('button', { name: /^흔들기/ }).click()
      await expect(result).toHaveCount(0)
      expect(await colors()).toEqual([expected, expected])
      expect(await others()).toEqual(otherBefore)
    })
  })
}

test('M13 Claude 그림 검토를 받고 입력 판과 여섯 컷을 1판으로 확정한다', async () => {
  await motionCase('그림 검토 후 확정', 6, async ({ page, ai, stage }) => {
    const report = '요청대로 보입니다.'
    await ai.setPlan({ expectedEffort: 'medium', message: JSON.stringify({ requested: true, natural: true, summary: report, issues: [] }) })
    const confirm = page.getByRole('button', { name: '동작 확정', exact: true })
    await expect(confirm).toBeDisabled()
    await page.getByRole('button', { name: 'Claude에게 검토 요청', exact: true }).click()
    await expect(page.locator('.motion-review')).toContainText(report, { timeout: 45_000 })
    const { source } = await readMotion(stage)
    const hash = documentHash((await stage.readDraft()).document)
    const review = await readMotionReview(stage, hash, source)
    expect(review).toMatchObject({ tool: 'claude', report: expect.stringContaining(report) })
    expect(review?.measurements).toHaveLength(6)
    await confirm.click()
    await expect.poll(() => stage.latestVersion()).toMatchObject({ version: 1, documentHash: hash, inputs: [source] })
    expect((await stage.latestVersion())?.document.frames).toHaveLength(6)
  }, { tool: 'claude' })
})
