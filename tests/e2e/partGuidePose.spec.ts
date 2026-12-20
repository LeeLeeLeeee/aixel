import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { DESIGN, PARTS, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { CHARACTER_TASK_IPC, type CharacterTasksResult, type PosePrepareRequest, type PoseTaskView } from '../../src/shared/characterTasks'
import { toTaskScreen } from './stageScreen'
import { button, lnFixture, onboarding } from './w74LnFixture'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const soldierId = 'b5a4151c-9944-4dde-be3b-ee7cdc84c614'

async function prepareSoldier(page: Page, asset: AssetHandle): Promise<void> {
  await button(page, '녹 병정').click()
  await toTaskScreen(page, '디자인 고르기')
  await button(page, '시안 1').click()
  const design = button(page, '시안 1로 확정')
  await expect(design).toBeEnabled({ timeout: 60_000 })
  await design.click()
  await button(page, '건너뛰기').click()
  await button(page, '픽셀화 요청 · AI').click()
  await button(page, '받기 · 손질로').click({ timeout: 60_000 })
  await expect.poll(async () => (await new StageStore<PixelDocument>(asset, DESIGN).latestVersion())?.version).toBe(2)
  await toTaskScreen(page, '픽셀 손질')
  const touch = button(page, '픽셀 손질 확정')
  await expect(touch).toBeEnabled({ timeout: 60_000 })
  await touch.click()
  await expect.poll(async () => (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())?.version).toBe(1)
  await page.locator('.ws-map [data-tab=blocks]').click()
  await page.locator('.ws-crumb-menu').filter({ hasText: '모형' }).click()
  await page.getByRole('menuitem', { name: '처음 모형 그대로 쓰기' }).click()
  const next = page.locator('.ws-next')
  await expect(next).toHaveText('부위로', { timeout: 90_000 })
  await next.click()
  await expect(next).toHaveText('몸 확인하고 확정', { timeout: 90_000 })
}

async function openGuideDetails(page: Page): Promise<void> {
  await page.locator('summary').filter({ hasText: '울타리' }).click()
  await button(page, '울타리 비교와 자르기 기록').click()
}

function poseControls(page: Page) {
  const task = page.locator('section.task-action[aria-label="지금 할 일"]')
  return {
    task,
    action: (name: string) => task.getByRole('button', { name, exact: true }),
    list: page.getByRole('region', { name: '울타리 목록' }),
    panel: page.getByRole('region', { name: '울타리', exact: true }),
    head: page.getByRole('group', { name: '부위 고르기' }).getByRole('button', { name: /^머리(?: · .*)?$/ })
  }
}

async function slot(control: Locator) {
  const box = await control.boundingBox()
  expect(box?.height).toBe(36)
  const card = await control.locator('xpath=ancestor::section[1]').boundingBox()
  expect(card).toBeTruthy()
  return { x: box!.x - card!.x, y: box!.y - card!.y }
}

/** Supply cut outcomes that would otherwise depend on particular combinations of hand edits and fences. */
async function guideReplies(app: ElectronApplication) {
  const setReply = 'test:guide-reply'
  const lastDecision = 'test:guide-decision'
  await app.evaluate(({ ipcMain }, { read, prepare, setReply, lastDecision }) => {
    type Handler = (...args: unknown[]) => Promise<CharacterTasksResult>
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
    const readTasks = handlers.get(read)!
    const preparePose = handlers.get(prepare)!
    let patch: Partial<PoseTaskView> = {}
    let last: PosePrepareRequest | null = null
    ipcMain.handle(setReply, (_event, value: Partial<PoseTaskView>) => { patch = value })
    ipcMain.handle(lastDecision, () => last)
    const withPatch = (result: CharacterTasksResult): CharacterTasksResult =>
      result.ok && result.view.pose ? { ...result, view: { ...result.view, pose: { ...result.view.pose, ...patch } } } : result
    ipcMain.removeHandler(read)
    ipcMain.handle(read, async (...args) => withPatch(await readTasks(...args)))
    ipcMain.removeHandler(prepare)
    ipcMain.handle(prepare, async (event, target, request: PosePrepareRequest) => {
      if (request.kind !== 'calculate' || request.decision?.kind !== 'cancel') return preparePose(event, target, request)
      last = request
      patch = { ...patch, recut: null }
      return withPatch(await readTasks(event, target))
    })
  }, { read: CHARACTER_TASK_IPC.read, prepare: CHARACTER_TASK_IPC.preparePose, setReply, lastDecision })
  return {
    show: (value: Partial<PoseTaskView>) => app.evaluate(({ ipcMain }, { channel, value }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: null, value: Partial<PoseTaskView>) => void> })._invokeHandlers
      handlers.get(channel)!(null, value)
    }, { channel: setReply, value }),
    decision: () => app.evaluate(({ ipcMain }, channel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, () => unknown> })._invokeHandlers
      return handlers.get(channel)!()
    }, lastDecision)
  }
}

test('G6 · 녹 병정 울타리 자르기를 취소하고 편집기에서 돌아와 다시 적용한다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(180_000)
  const f = await lnFixture('녹 병정 울타리', onboarding)
  await f.ai.setPlan({ style: { pixelize: {} } })
  try {
    const wrapper = join(f.dir, 'python')
    const hold = join(f.dir, 'hold-cut')
    const started = join(f.dir, 'cut-started')
    const fail = join(f.dir, 'fail-cut')
    const problems = join(f.dir, 'cut-problems.json')
    await writeFile(wrapper, [
      `#!${pythonPath}`,
      'import json, os, pathlib, sys, time',
      `if len(sys.argv) > 4 and sys.argv[-2] == 'recut' and pathlib.Path(${JSON.stringify(problems)}).exists():`,
      '    folder = pathlib.Path(sys.argv[-1])',
      '    request = json.loads((folder / "in.json").read_text())',
      `    problems = json.loads(pathlib.Path(${JSON.stringify(problems)}).read_text())`,
      '    (folder / "out").mkdir(exist_ok=True)',
      '    (folder / "out" / "result.json").write_text(json.dumps(dict(ok=False, sourceHash=request["sourceHash"], guide_problems=problems)))',
      '    sys.exit(1)',
      `if len(sys.argv) > 4 and sys.argv[-2] == 'recut' and pathlib.Path(${JSON.stringify(hold)}).exists():`,
      `    pathlib.Path(${JSON.stringify(started)}).write_text(str(os.getpid()))`,
      '    time.sleep(45)',
      '    sys.exit(90)',
      `if len(sys.argv) > 4 and sys.argv[-2] == 'recut' and pathlib.Path(${JSON.stringify(fail)}).exists():`,
      '    sys.exit(91)',
      `os.execv(${JSON.stringify(pythonPath)}, [${JSON.stringify(pythonPath)}, *sys.argv[1:]])`
    ].join('\n'), { mode: 0o755 })
    await f.settings({ pythonPath: wrapper })
    const target = { root: f.library.root, assetId: soldierId }
    const asset = await openAsset(f.library, soldierId)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const readPose = async () => (await readCharacterTasks(target)).pose
    await f.run(async (page, app) => {
      const { task, action, list, panel, head } = poseControls(page)
      const confirm = action('자세 확인 확정')
      const editorTool = page.getByRole('navigation', { name: '도구' }).getByRole('button', { name: '울타리', exact: true })
      const guideToggle = page.getByRole('button', { name: /^울타리 · (켬|끔)$/ })
      const returnNormally = button(page, '자세 확인으로 돌아가기')

      await prepareSoldier(page, asset)
      await openGuideDetails(page)
      await expect(list).toHaveCount(0)
      await expect(guideToggle).toHaveCount(0)
      const confirmSlot = await slot(confirm)
      const picked = page.getByRole('region', { name: '고른 부위' })
      const shortcuts = picked.getByRole('button')
      await expect(shortcuts).toHaveCount(5)
      for (const control of await shortcuts.all()) await expect(control).toBeDisabled()
      const unpickedHeight = (await picked.boundingBox())?.height

      await button(page, '울타리 그리기').click()
      await expect(editorTool).toHaveAttribute('aria-pressed', 'true')
      await expect(panel).toBeVisible()
      await returnNormally.click()
      await head.click()
      await expect(shortcuts).toHaveCount(5)
      expect((await picked.boundingBox())?.height).toBe(unpickedHeight)
      const stage = (await readCharacterTasks(target)).stages.find(({ def }) => def.id === PARTS)
      const cells = stage?.partGuide?.find(({ id }) => id === 'head')?.spans ?? []
      expect(cells.length).toBeGreaterThan(0)
      const before = (await parts.readDraft()).document

      await button(page, '울타리 그리기').click()
      await expect(panel.getByText('머리', { exact: true })).toBeVisible()
      await panel.getByRole('button', { name: '사각형', exact: true }).click()
      const canvas = page.locator('.ed-hit')
      const box = (await canvas.boundingBox())!
      const at = (x: number, y: number): [number, number] =>
        [box.x + (x + .5) * box.width / before.width, box.y + (y + .5) * box.height / before.height]
      await page.mouse.move(...at(Math.max(0, Math.min(...cells.map(({ x }) => x)) - 2), Math.max(0, Math.min(...cells.map(({ y }) => y)) - 2)))
      await page.mouse.down()
      await page.mouse.move(...at(Math.min(before.width - 1, Math.max(...cells.map(({ x, width }) => x + width)) + 1),
        Math.min(before.height - 1, Math.max(...cells.map(({ y }) => y)) + 2)), { steps: 4 })
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: '1 · 사각형' })).toBeVisible()

      await returnNormally.click()
      await expect(task.getByText('울타리 바뀜', { exact: true }).last()).toBeVisible()
      expect(await slot(confirm)).toEqual(confirmSlot)
      await expect(confirm).toBeDisabled()
      if (await head.getAttribute('aria-pressed') !== 'true') await head.click()
      await expect(button(page, '가려진 픽셀 다시 받기…')).toBeDisabled()
      await expect(button(page, '편집기로 · 부위 경계 고치기')).toBeDisabled()
      await expect(list).toContainText('머리')
      await expect(list).toContainText('도형 1')
      await expect(list).toContainText(/빠질 픽셀 \d+/)
      await expect(list).toContainText(/가려진 범위 \d+/)
      await expect(page.locator('.pose-guide-line rect')).toBeVisible()
      await expect(page.locator('.pose-guide-focus .pose-guide-line rect')).toBeVisible()
      await guideToggle.click()
      await expect(page.locator('.pose-guide-line rect')).toHaveCount(0)
      await guideToggle.click()

      const pending = await parts.readDraft()
      const apply = action('울타리로 다시 자르기')
      const applySlot = await slot(apply)
      await writeFile(hold, '')
      await apply.click()
      const stop = action('그만두기')
      await expect(stop).toBeEnabled()
      await expect.poll(() => existsSync(started)).toBe(true)
      expect(await slot(stop)).toEqual(applySlot)
      expect(await slot(confirm)).toEqual(confirmSlot)
      await expect(confirm).toBeDisabled()
      await stop.click()
      await expect(apply).toBeEnabled()
      await expect(page.getByText('자르기를 그만뒀습니다.', { exact: true })).toBeVisible()
      expect(documentHash((await parts.readDraft()).document)).toBe(documentHash(pending.document))
      expect((await readPose())?.guidesChanged).toBe(true)
      await rm(hold)

      await writeFile(fail, '')
      await apply.click()
      await expect(task.getByText('자르지 못함', { exact: true }).last()).toBeVisible()
      await expect(task.locator('.pose-guide-status')).toContainText('리그 작업 결과를 읽을 수 없습니다.')
      expect(await slot(apply)).toEqual(applySlot)
      expect(await slot(confirm)).toEqual(confirmSlot)
      await expect(confirm).toBeDisabled()
      await rm(fail)

      await button(page, '울타리 그리기').click()
      const oldTouch = (await touch.latestVersion())!
      // Publish a new touch revision while the editor is still open.
      const touchDraft = await touch.createDraft(oldTouch.document, 'human')
      await touch.commitVersion('human', oldTouch.inputs)
      await touch.archiveDraft(touchDraft)
      await button(page, '돌아가서 다시 자르기').click()
      const keepOld = action('이전 판 그대로')
      await expect(keepOld).toBeEnabled()
      await expect(apply).toBeDisabled()
      await expect(confirm).toBeDisabled()
      expect(await slot(apply)).toEqual(applySlot)
      expect(await slot(confirm)).toEqual(confirmSlot)
      expect((await keepOld.boundingBox())!.y).toBeGreaterThan((await apply.boundingBox())!.y)
      expect((await readPose())?.guidesChanged).toBe(true)
      await keepOld.click()
      await expect(task.getByText('울타리 적용됨', { exact: true }).last()).toBeVisible({ timeout: 60_000 })
      expect((await readPose())?.guidesChanged).toBe(false)
      expect(await slot(confirm)).toEqual(confirmSlot)
      await expect(list).toContainText(/보이는 픽셀 \d+ → \d+/)
      await expect(list).toContainText(/가려진 픽셀 \d+ → \d+/)
      await expect(button(page, '밀어 보기 · 켬')).toBeVisible()
      await expect(button(page, '바뀐 칸만 · 켬')).toBeVisible()
      await button(page, '겹쳐 보기 · 끔').click()
      await expect(button(page, '겹쳐 보기 · 켬')).toBeVisible()
      await expect(page.getByRole('slider')).toBeVisible()

      const applied = await readPose()
      const group = applied?.guides?.groups[0]
      const recolor = (await readCharacterTasks(target)).stages.find(({ def }) => def.id === PARTS)?.draft?.preview
      expect(group).toBeTruthy()
      expect(recolor).toBeTruthy()
      const mock = await guideReplies(app)
      const returnWith = async (patch: Partial<PoseTaskView>) => {
        await button(page, '울타리 그리기').click()
        await mock.show({ guidesChanged: true, guideStatus: '울타리 바뀜', guideAction: '울타리로 다시 자르기', ...patch })
        await returnNormally.click()
      }
      const noOwnerProblem = { kind: 'no-owner', group: '', cells: [[cells[0].x, cells[0].y]] }
      await test.step('멈춤 안내는 울타리 고치기 옆에 있고 다시 자르기 제목을 가린다', async () => {
        await button(page, '울타리 그리기').click()
        await panel.getByRole('button', { name: '1 · 사각형' }).click()
        await panel.getByRole('button', { name: '너비 늘리기' }).click()
        await writeFile(problems, JSON.stringify([noOwnerProblem]))
        await button(page, '돌아가서 다시 자르기').click()
        await expect.poll(async () => (await readPose())?.guideStatus, { timeout: 60_000 }).toBe('멈춤')
        await rm(problems)
        const fix = action('울타리 고치기')
        const stopNotice = task.getByText('멈춤 · 받을 부위 없는 픽셀 1', { exact: true })
        await expect(stopNotice).toBeVisible()
        const fixBox = (await fix.boundingBox())!
        const noticeBox = (await stopNotice.boundingBox())!
        expect.soft(noticeBox.y - (fixBox.y + fixBox.height)).toBeLessThanOrEqual(16)
        await expect.soft(task.getByText('울타리로 다시 자르기', { exact: true })).toHaveCount(0)
        await expect(page.locator('.pose-guide-cells')).toBeVisible()
        expect(await slot(fix)).toEqual(applySlot)
        expect(await slot(confirm)).toEqual(confirmSlot)
        await expect(confirm).toBeDisabled()
      })

      await test.step('울타리를 고치는 동안 멈춤의 문제 픽셀과 수를 보존한다', async () => {
        const fix = action('울타리 고치기')
        const poseMark = page.locator('.pose-guide-cells')
        const posePath = await poseMark.getAttribute('d')
        const poseFill = await poseMark.evaluate((el) => getComputedStyle(el).fill)
        const editorMark = page.locator('.ed-art .pose-guide-cells')
        const editorNotice = page.getByText('받을 부위 없는 픽셀 1', { exact: true })
        await fix.click()
        await expect(panel.getByRole('button', { name: '머리 · 도형 1' })).toHaveAttribute('aria-pressed', 'true')
        await expect.soft(editorNotice).toBeVisible({ timeout: 1_000 })
        await expect.soft(editorMark).toHaveAttribute('d', posePath!, { timeout: 1_000 })
        await expect.soft(editorMark).toHaveCSS('fill', poseFill, { timeout: 1_000 })
        await panel.getByRole('button', { name: '1 · 사각형' }).click()
        await panel.getByRole('button', { name: '너비 줄이기' }).click()
        await expect(button(page, '돌아가서 다시 자르기')).toBeVisible()
        await expect.soft(editorNotice).toBeVisible({ timeout: 1_000 })
        await expect.soft(editorMark).toHaveAttribute('d', posePath!, { timeout: 1_000 })

        await returnNormally.click()
        await expect.poll(async () => (await readPose())?.guideProblems).toEqual([noOwnerProblem])
        await expect(task.getByText('멈춤 · 받을 부위 없는 픽셀 1', { exact: true })).toBeVisible()
        await expect(poseMark).toHaveAttribute('d', posePath!)
        await fix.click()
        await expect(editorNotice).toBeVisible()
        await expect(editorMark).toHaveAttribute('d', posePath!)
        // The previous edit restored the applied width. The stopped draft can still be recut.
        await expect(button(page, '돌아가서 다시 자르기')).toBeVisible()
        const deleteFence = panel.getByRole('button', { name: '머리 울타리 지우기' })
        await deleteFence.click()
        await expect(deleteFence).toHaveCount(0)
        await returnNormally.click()
        await expect.poll(async () => (await readPose())?.guides).toBeUndefined()
        await expect(task.getByText('멈춤 · 받을 부위 없는 픽셀 1', { exact: true })).toBeVisible()
        await expect(page.getByRole('group', { name: '보이는 것' }).getByRole('button', { name: /^울타리 ·/ })).toHaveCount(0)
        await expect(poseMark).toHaveAttribute('d', posePath!, { timeout: 3_000 })
        await button(page, '울타리 그리기').click()
        await expect(editorNotice).toBeVisible()
        await expect(editorMark).toHaveAttribute('d', posePath!)
        await button(page, '되돌리기').click()
        await panel.getByRole('button', { name: '머리 · 도형 1' }).click()
        await panel.getByRole('button', { name: '1 · 사각형' }).click()
        await panel.getByRole('button', { name: '도형 지우기' }).click()
        await button(page, '돌아가서 다시 자르기').click()
        await expect(task.getByText('멈춤 · 머리 울타리 · 비어 있음', { exact: true })).toBeVisible({ timeout: 60_000 })
        await expect(page.locator('.pose-guide-cells')).toHaveCount(0)
        await fix.click()
        await expect(panel.getByRole('button', { name: '머리 · 도형 0' })).toHaveAttribute('aria-pressed', 'true')
        await expect(editorMark).toHaveCount(0)
        await expect(editorNotice).toHaveCount(0)
        await returnNormally.click()
      })
      await test.step('경계 손실은 비교에서 보여 주고 취소하면 작업본을 보존한다', async () => {
        const beforeConflict = documentHash((await parts.readDraft()).document)
        const guideHash = (await readPose())?.guideHash
        await returnWith({ guideProblems: [], recut: { kind: 'conflict', sourceHash: 'guide-test', unkept: 0, unkeptMoves: 2, unkeptPoints: 0, unkeptFx: 0,
          previousPreview: recolor!, cutPreview: recolor! } })
        await expect(task.getByText('옮긴 경계 2픽셀을 가져올 수 없습니다', { exact: true })).toBeVisible()
        await expect.soft(task.getByText('옮길 수 있는 편집 유지', { exact: true })).toBeVisible({ timeout: 1_000 })
        await expect(button(page, '겹쳐 보기 · 켬')).toBeVisible()
        await button(page, '밀어 보기 · 끔').click()
        await expect(button(page, '밀어 보기 · 켬')).toBeVisible()
        await expect(confirm).toBeDisabled()
        const cancelCut = task.getByRole('button', { name: /^취소/ })
        const freshCut = task.getByRole('button', { name: /^새로 자르기/ })
        expect(await slot(cancelCut)).toEqual(applySlot)
        expect(await slot(confirm)).toEqual(confirmSlot)
        await expect.soft(cancelCut).toHaveText('취소 · 직전 결과 유지', { timeout: 1_000 })
        await expect.soft(freshCut).toHaveText('새로 자르기 · 경계 2픽셀 버림', { timeout: 1_000 })
        const cardBox = (await task.boundingBox())!
        const freshBox = (await freshCut.boundingBox())!
        expect.soft(freshBox.height).toBe(36)
        expect.soft(freshBox.y).toBeGreaterThanOrEqual((await cancelCut.boundingBox())!.y + 36)
        expect.soft(freshBox.y + freshBox.height).toBeLessThan(cardBox.y + cardBox.height)
        await cancelCut.click()
        await expect(apply).toBeEnabled()
        expect(await mock.decision()).toEqual({ kind: 'calculate', guideHash,
          decision: { kind: 'cancel', sourceHash: 'guide-test' } })
        expect(documentHash((await parts.readDraft()).document)).toBe(beforeConflict)
      })
      await test.step('마지막 울타리를 지우고 다시 자르면 울타리 상태가 없다', async () => {
        await button(page, '울타리 그리기').click()
        await mock.show({})
        const deleteFence = panel.getByRole('button', { name: '머리 울타리 지우기' })
        await deleteFence.click()
        await expect(deleteFence).toHaveCount(0)
        await button(page, '돌아가서 다시 자르기').click()
        await expect.poll(async () => {
          const pose = await readPose()
          return pose?.recut?.kind ?? pose?.guideStatus ?? (pose?.guidesChanged === false ? 'ready' : undefined)
        }, { timeout: 60_000 }).toMatch(/^(ready|choice|conflict)$/)
        if ((await readPose())?.recut) await task.getByRole('button', { name: /^새로 자르기/ }).click()
        await expect.poll(async () => {
          const pose = await readPose()
          return { guidesChanged: pose?.guidesChanged, guideStatus: pose?.guideStatus, recut: pose?.recut }
        }, { timeout: 60_000 }).toEqual({ guidesChanged: false, guideStatus: null, recut: null })
        expect((await readPose())?.guides).toBeUndefined()
        await expect(page.locator('.task-compare-line')).toContainText('자르기 전 부위 색')
        await expect.soft(task.locator('.pose-guide-status')).toHaveCount(0, { timeout: 1_000 })
      })
    })
  } finally {
    await f.dispose()
  }
})

test('walkfix · 옛 규칙 안내와 단계 지도의 보내기·동작이 1440×900에서 보인다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  const f = await lnFixture('녹 병정 옛 자르기 안내', onboarding)
  await f.ai.setPlan({ style: { pixelize: {} } })
  try {
    await f.settings({ pythonPath })
    const asset = await openAsset(f.library, soldierId)
    await f.run(async (page, app) => {
      await prepareSoldier(page, asset)
      const confirm = page.locator('.ws-next')
      const confirmed = page.locator('.ws-map [data-tab=pose]').filter({ hasText: '끝 · 1판' })
      await confirm.click()
      const reason = page.getByLabel('확정 까닭')
      await expect(reason.or(confirmed)).toBeVisible()
      if (await reason.isVisible()) {
        await reason.fill('시험 그림의 자세를 확인했습니다.')
        await confirm.click()
      }
      await expect(confirmed).toBeVisible({ timeout: 45_000 })
      await expect.poll(async () => (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())?.version).toBe(1)
      const mock = await guideReplies(app)
      await mock.show({ cutRule: { edited: true } })
      await button(page, '라이브러리').click()
      await button(page, '녹 병정').click()
      await page.locator('.ws-map [data-tab=pose]').click()
      await page.locator('.ws-crumb-menu').filter({ hasText: '부위' }).click()
      const menu = page.getByRole('menu', { name: '부위' })
      await expect(menu.getByRole('menuitem', { name: '새 규칙으로 다시 자르기' })).toBeEnabled()
      const text = menu.getByText(/확정한 판/)
      await expect(text).toBeVisible()
      await expect.soft(text).toHaveText('확정한 판 유지 · 「새로 자르기」는 가려진 칠이나 못 옮긴 편집을 버림')
      const lineCount = await text.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size
      })
      expect.soft(lineCount).toBe(1)
      await page.keyboard.press('Escape')
      const map = page.getByRole('navigation', { name: '단계 지도' })
      const send = map.locator('[data-tab=send]')
      const motion = map.locator('[data-tab=new]')
      const mapBox = (await map.boundingBox())!
      for (const control of [send, motion]) {
        await expect(control).toBeInViewport()
        const box = (await control.boundingBox())!
        expect(box.y).toBeGreaterThanOrEqual(mapBox.y)
        expect(box.y + box.height).toBeLessThanOrEqual(mapBox.y + mapBox.height)
      }
      await send.click()
      await expect(map.locator('[data-tab=send]')).toHaveAttribute('aria-current', 'step')
      await motion.click()
      await expect(page.getByRole('textbox', { name: '동작 이름', exact: true })).toBeVisible()
    })
  } finally {
    await f.dispose()
  }
})
