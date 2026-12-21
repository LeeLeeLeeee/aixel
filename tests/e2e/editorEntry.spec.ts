import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { rigSlotIds } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { openMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { EditorSession } from '../../src/main/editorService'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { guideSpans } from '../../src/shared/partGuides'
import { DIRECTIONS_STAGE, directionPartsLabel, directionPartsStage, RIG_STAGES, withFlips } from '../../src/shared/rig'
import { toStageScreen, toTaskScreen } from './stageScreen'
import { pauseIpc } from './taskFixture'
import { colorsOf } from '../fixtures/rigCharacter'
import { holdMotion } from './editorMotionFixture'
import { expectMotion, openStage } from './w82Tabs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON

/** 병정: a biped with a model and parts, its 손질 confirmed as a picture the first model already fits. */
async function soldier(root: string, name = '병정'): Promise<string> {
  const { asset } = await createCharacter(root, { name, request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit('humanoid', { azimuth: 270, elevation: 0 }, box)
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(pixelDocument(64, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png')), 'human')
  await touch.commitVersion('human')
  return asset.meta.assetId
}

async function launch(temp: string, root: string) {
  const userData = join(temp, 'user')
  await mkdir(userData)
  await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
}

test('부위 편집기 도구와 단계 메뉴를 1280 폭에서 모두 쓴다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app\'s scripts')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-editor-entry-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const assetId = await soldier(lib.root)
    const asset = await openAsset(lib, assetId)
    await saveAssetMeta({ ...asset, meta: { ...asset.meta, directionSet: 'quarter', directionParts: ['ne'] } })
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('병정').click()
      await expect(page.locator('.ws-tab, .ws-task, .task-screen').first()).toBeVisible()
      if (await page.locator('.task-screen').count()) await toTaskScreen(page, '자세 확인')
      else await openStage(page, /^자세 확인$/)
      await expect(page.getByRole('heading', { name: '자세 확인', exact: true })).toBeVisible()
      await button('처음 모형 그대로 쓰기').click()
      await expect(button('자세 확인 확정')).toBeVisible({ timeout: 90_000 })
      const head = page.getByRole('group', { name: '부위 고르기' }).getByRole('button', { name: /^머리( · (가려짐|비어 있음))?$/ })
      await head.click()
      await new StageStore<PixelDocument>(await openAsset(lib, assetId), PARTS).commitVersion('human')

      await button('편집기로 · 가려진 픽셀 칠하기').click()
      const toolbar = page.getByRole('toolbar', { name: '단계와 도구 값' })
      const request = button('AI에게 다시 요청')
      const steps = toolbar.locator('.ws-task')
      await expect(steps).toBeVisible()
      const dialog = page.getByRole('dialog', { name: 'AI에게 다시 요청', exact: true })
      for (const height of [760, 800]) {
        await page.setViewportSize({ width: 1280, height })
        await expect.poll(() => toolbar.locator('.ws-bar-tools').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
        const current = toolbar.locator('[aria-current="step"]')
        await expect(current).toHaveCount(1)
        await steps.press('Enter')
        const menu = toolbar.getByRole('menu', { name: '단계' })
        await expect(menu).toBeVisible()
        const tabs = await toolbar.locator('.ws-tab').count()
        const menuItems = menu.getByRole('menuitem')
        expect(await menuItems.count()).toBeGreaterThan(tabs)
        await expect(menuItems.filter({ hasText: '부위(오른쪽 위)' })).toBeVisible()
        await menu.locator('button:not(:disabled)').first().press('Escape')
        await expect(steps).toBeFocused()
        await expect(menu).toBeHidden()
        await request.click()
        await expect(dialog).toBeVisible()
        await expect.poll(() => toolbar.locator('.ws-bar-tools').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
        expect(await toolbar.locator('.ws-tab').count()).toBe(tabs)
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
      }
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('R03 · 자세 확인의 부위 단축 단추와 편집기 왕복', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app\'s scripts')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-editor-entry-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const assetId = await soldier(lib.root)
    await soldier(lib.root, '두 번째 병정')
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('병정').click()
      await expect(page.locator('.ws-tab, .ws-task, .task-screen').first()).toBeVisible()
      if (await page.locator('.task-screen').count()) await toTaskScreen(page, '자세 확인')
      else await openStage(page, /^자세 확인$/)
      await expect(page.getByRole('heading', { name: '자세 확인', exact: true })).toBeVisible()
      await button('처음 모형 그대로 쓰기').click()
      await expect(button('자세 확인 확정')).toBeVisible({ timeout: 90_000 })
      const head = page.getByRole('group', { name: '부위 고르기' }).getByRole('button', { name: /^머리( · (가려짐|비어 있음))?$/ })
      await head.click()
      await button('밀어 보기 · 끔').click()
      await button('전후 비교 선').press('ArrowRight')

      await button('편집기로 · 가려진 픽셀 칠하기').click()
      await expect(button('머리 고름')).toBeVisible()
      await expect(page.getByRole('button', { name: /^연필/ })).toHaveAttribute('aria-pressed', 'true')
      await button('보기').click()
      await expect(page.getByRole('menuitemcheckbox', { name: '가려진 곳 보기', exact: true })).toHaveAttribute('aria-checked', 'true')
      await button('자세 확인으로 돌아가기').click()
      await expect(head).toHaveAttribute('aria-pressed', 'true')
      await expect(button('밀어 보기 · 켬')).toBeVisible()
      await expect(page.locator('.pic-line')).toHaveAttribute('style', /left: 52%/)

      const submit = button('자세 확인 확정')
      const now = page.getByRole('region', { name: '지금 할 일', exact: true })
      const readingNote = now.getByText('작업본을 읽는 중입니다…', { exact: true })
      const submitTop = () => submit.evaluate((el) => el.getBoundingClientRect().top - el.closest('.task-action')!.getBoundingClientRect().top)
      await expect(readingNote).toBeHidden()
      const beforeRead = await submitTop()
      await button('편집기로 · 점 옮기기').click()
      const tools = page.getByRole('navigation', { name: '도구' })
      await expect(tools.getByRole('button', { name: '관절', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ed-point-strong')).toHaveCount(1)
      await expect(page.locator('.ed-mark-label')).toHaveText(/^목 \(/)
      const sameRead = await pauseIpc(app, CHARACTER_TASK_IPC.read, { all: true })
      try {
        await button('자세 확인으로 돌아가기').click()
        await sameRead.wait()
        await expect(submit).toBeDisabled()
        await expect(readingNote).toBeVisible()
        expect(await submitTop()).toBe(beforeRead)
      } finally {
        await sameRead.resume()
      }
      await expect(readingNote).toBeHidden()
      expect(await submitTop()).toBe(beforeRead)
      await expect(head).toHaveAttribute('aria-pressed', 'true')

      const hand = page.getByRole('group', { name: '부위 고르기' }).getByRole('button', { name: /^왼 손( · (가려짐|비어 있음))?$/ })
      await hand.click()
      const checks = page.locator('.task-checks .check-row')
      await expect(checks.first()).toBeVisible()
      const beforeChecks = await checks.allTextContents()
      const reason = page.getByPlaceholder('까닭', { exact: true })
      if (await reason.count()) await reason.fill('시험에서 원래 관절 위치를 확인했습니다.')
      await expect(submit).toBeEnabled()
      await button('편집기로 · 점 옮기기').click()
      const mark = page.locator('.ed-point-strong')
      await expect(mark).toHaveCount(1)
      const readJoints = async () => (await (await EditorSession.open(lib.root, assetId, RIG_STAGES[0])).view()).rig!.joints
      const before = await readJoints()
      const wrist = before.find(({ kind, name }) => kind === 'pivot' && name === 'hand_l')!
      const end = before.find(({ kind, name }) => kind === 'end' && name === 'arm_l')!
      expect({ x: wrist.x, y: wrist.y }).toEqual({ x: end.x, y: end.y })
      const { x, y, width, height } = (await mark.boundingBox())!
      const step = (await page.locator('.ed-hit').boundingBox())!.width / 64
      await page.mouse.move(x + width / 2, y + height / 2)
      await page.mouse.down()
      await page.mouse.move(x + width / 2 + step, y + height / 2)
      await page.mouse.up()
      await expect.poll(readJoints).toEqual(before.map((joint) => joint === wrist ? { ...joint, x: wrist.x + 1 } : joint))
      const reading = await pauseIpc(app, CHARACTER_TASK_IPC.read, { all: true })
      await button('자세 확인으로 돌아가기').click()
      try {
        await reading.wait()
        await expect(submit).toBeDisabled()
      } finally {
        await reading.resume()
      }
      await expect(hand).toHaveAttribute('aria-pressed', 'true')
      await expect(button('밀어 보기 · 켬')).toBeEnabled()
      await button('편집기로 · 점 옮기기').click()
      await expect(page.locator('.ed-mark-label')).toHaveText(`왼손 뿌리 (${wrist.x + 1}, ${wrist.y})`)
      const moved = await readJoints()
      const markBox = (await mark.boundingBox())!
      const endX = markBox.x + markBox.width / 2 - step
      const endY = markBox.y + markBox.height / 2
      await page.mouse.move(endX, endY)
      await page.mouse.down()
      await page.mouse.move(endX, endY + step)
      await page.mouse.up()
      await expect.poll(readJoints).toEqual(moved.map((point) =>
        point.kind === 'end' && point.name === end.name ? { ...point, y: end.y + 1 } : point))
      await button('되돌리기').click()
      await expect.poll(readJoints).toEqual(moved)
      await button('되돌리기').click()
      await expect.poll(readJoints).toEqual(before)
      await button('자세 확인으로 돌아가기').click()
      await expect(hand).toHaveAttribute('aria-pressed', 'true')
      await expect(button('밀어 보기 · 켬')).toBeEnabled()
      await expect.poll(() => checks.allTextContents()).toEqual(beforeChecks)
      await submit.click()
      await expect(page.getByRole('region', { name: '지금 할 일' })).toContainText('자세 확인 1판 확정')
      await expect(page.locator('.task-card[aria-current="page"]')).toContainText('1판')
      const asset = await openAsset(lib, assetId)
      const joints = await new StageStore<PixelDocument>(asset, JOINTS).readVersion(1)
      const parts = await new StageStore<PixelDocument>(asset, PARTS).readVersion(1)
      expect(parts.inputs).toContainEqual(versionRef(asset, joints))
      await expect(page.locator('.task-card').filter({ hasText: '동작 만들기' })).toContainText('자세 확인 1판 기준')

      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      await button('두 번째 병정').click()
      await expect(page.locator('.ws-tab, .ws-task, .task-screen').first()).toBeVisible()
      if (await page.locator('.task-screen').count()) await toTaskScreen(page, '자세 확인')
      else await openStage(page, /^자세 확인$/)
      await expect(button('처음 모형 그대로 쓰기')).toBeVisible()
      await expect(hand).toHaveCount(0)
      await expect(submit).toBeDisabled()
      await toTaskScreen(page, '픽셀 손질')
      await expect(button('처음 모형 그대로 쓰기')).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('동작 컷의 순서와 픽셀을 저장하고 다시 열면 편집한 컷과 최신 그림이 보인다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the two cuts are built by the hold script')
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-motion-entry-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const target = await holdMotion(temp, lib, pythonPath!)
    const [first, second] = (await openMotion(target)).frames
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const cut = (id: string) => page.locator(`[data-cut-id="${id}"] .wt-cut`)
      const order = () => page.locator('.wt-cut').evaluateAll((cuts) => cuts.map((node) => node.closest('[data-cut-id]')?.getAttribute('data-cut-id')))
      await button('인형').click()
      const motionButton = button('동작').first()
      await expect(motionButton).toBeVisible()
      await motionButton.click()
      await expectMotion(page, '흔들기')
      await cut(second.id).click()
      await button('편집').click()
      await page.getByRole('menuitem', { name: '컷을 앞으로 옮기기', exact: true }).click()
      await expect.poll(order).toEqual([second.id, first.id])
      await expect(cut(second.id)).toHaveAttribute('aria-pressed', 'true')
      await button('연필').click()
      await button('#c0602e').click()
      const canvas = (await page.locator('.ed-hit').boundingBox())!
      const zoom = canvas.width / 16
      await page.mouse.click(canvas.x + zoom * 1.5, canvas.y + zoom * 1.5)
      await expect.poll(async () => (await openMotion(target)).frames[0].preview).not.toBe(second.preview)
      const saved = (await openMotion(target)).frames
      expect(saved.map(({ id }) => id)).toEqual([second.id, first.id])

      await button('라이브러리').click()
      const editor = await EditorSession.open(lib.root, target.assetId, target.stageId)
      const layer = (await editor.view()).layers.find(({ kind }) => kind === 'pixel')!
      await editor.act({ type: 'cells', frameId: second.id, layerId: layer.id, cells: [
        { x: 2, y: 1, before: null, after: '#c0602e' }
      ] })
      const edited = (await openMotion(target)).frames[0]
      expect(edited.preview).not.toBe(saved[0].preview)
      await button('인형').click()
      if (!(await page.locator('.ws-timeline').count())) await motionButton.click()
      await expectMotion(page, '흔들기')
      await expect(cut(second.id)).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(order).toEqual([second.id, first.id])
      await expect.poll(() => page.locator('canvas.ed-layer').evaluate((canvas: HTMLCanvasElement) => {
        const x = Math.floor(canvas.width * 2.5 / 16)
        const y = Math.floor(canvas.height * 1.5 / 16)
        return Array.from(canvas.getContext('2d')!.getImageData(x, y, 1, 1).data)
      })).toEqual([192, 96, 46, 255])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('G5 · 울타리 도형을 미리 보고 저장하며 한 번에 되돌린다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app’s scripts')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-guides-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const assetId = await soldier(lib.root)
    const asset = await openAsset(lib, assetId)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const readRig = async () => findRigLayer((await parts.readDraft()).document)!
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const tools = page.getByRole('navigation', { name: '도구' })
      await button('병정').click()
      await expect(page.locator('.ws-tab, .ws-task, .task-screen').first()).toBeVisible()
      if (await page.locator('.task-screen').count()) await toTaskScreen(page, '자세 확인')
      else await openStage(page, /^자세 확인$/)
      await expect(page.getByRole('heading', { name: '자세 확인', exact: true })).toBeVisible()
      await button('처음 모형 그대로 쓰기').click()
      await expect(button('자세 확인 확정')).toBeVisible({ timeout: 90_000 })
      await page.getByRole('group', { name: '부위 고르기' }).getByRole('button', { name: /^머리( · (가려짐|비어 있음))?$/ }).click()
      await button('편집기로 · 가려진 픽셀 칠하기').click()
      await button('보기').click()
      for (const name of ['그대로', '실루엣', '흑백']) {
        await expect(page.getByRole('menuitemcheckbox', { name, exact: true })).toBeVisible()
      }
      await page.keyboard.press('Escape')
      await tools.getByRole('button', { name: '울타리', exact: true }).click()
      const panel = page.getByRole('region', { name: '울타리' })
      await expect(panel.getByText('머리', { exact: true })).toBeVisible()
      const listOffset = () => panel.getByRole('heading', { name: '울타리 목록' }).evaluate((heading) =>
        heading.getBoundingClientRect().top - heading.closest('.ed-guide-panel')!.getBoundingClientRect().top)
      const listTop = await listOffset()
      await expect.soft(panel.getByText('그릴 도형 · 원통', { exact: true })).toBeVisible({ timeout: 1000 })
      await expect.soft(panel.getByRole('button', { name: '도형 지우기' })).toBeDisabled({ timeout: 1000 })
      const canvas = page.locator('.ed-hit')
      const dragFrom = async (x: number, y: number, dx = 5, dy = 3) => {
        const box = (await canvas.boundingBox())!
        const zoom = box.width / 64
        await page.mouse.move(box.x + (x + .5) * zoom, box.y + (y + .5) * zoom)
        await page.mouse.down()
        await page.mouse.move(box.x + (x + dx + .5) * zoom, box.y + (y + dy + .5) * zoom, { steps: 4 })
        await expect(page.locator('.ed-guide-preview')).toBeVisible()
      }
      await dragFrom(20, 18)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: '1 · 원통' })).toHaveCount(0)
      await dragFrom(20, 18)
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: '1 · 원통' })).toBeVisible()
      expect.soft(await listOffset()).toBe(listTop)
      await expect(button('돌아가서 다시 자르기')).toBeVisible()
      for (const name of ['연필', '지우개', '채우기', '픽셀 옮기기']) {
        await expect(tools.getByRole('button', { name, exact: true })).toBeDisabled()
      }
      await tools.getByRole('button', { name: '사각형 선택', exact: true }).click()
      const box = (await canvas.boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await expect(page.getByRole('button', { name: /^색 채우기/ })).toBeDisabled()
      await page.keyboard.press('Escape')
      await tools.getByRole('button', { name: '울타리', exact: true }).click()
      await panel.getByRole('button', { name: '관절 밖', exact: true }).click()
      await expect(page.locator('.ed-guide-outside').first()).toBeVisible()

      await panel.getByRole('button', { name: '원', exact: true }).click()
      await dragFrom(31, 24)
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: '2 · 원' })).toBeVisible()
      expect.soft(await listOffset()).toBe(listTop)
      await panel.getByRole('button', { name: '사각형', exact: true }).click()
      await button('보기').click()
      await page.getByRole('menuitemcheckbox', { name: '좌우 뒤집어 보기', exact: true }).click()
      const beforeZoom = (await canvas.boundingBox())!.width
      await canvas.evaluate((hit) => hit.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: -1 })))
      await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(beforeZoom)
      await dragFrom(40, 32)
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: '3 · 사각형' })).toBeVisible()
      for (const [chip, name] of [['1 · 원통', '원통'], ['2 · 원', '원'], ['3 · 사각형', '사각형']]) {
        await panel.getByRole('button', { name: chip, exact: true }).click()
        await expect(panel.getByText(`고른 도형 · ${name}`, { exact: true })).toBeVisible()
        expect(await listOffset()).toBe(listTop)
      }
      const headShapes = async () => (await readRig()).guides?.groups[0].shapes
      const rect = { kind: 'rect', center: { x: 20.5, y: 33.5 }, width: 6, height: 4 }
      expect((await headShapes())?.[2]).toEqual(rect)

      const handle = page.locator('.ed-guide-handle').first()
      const handleBox = (await handle.boundingBox())!
      const x = handleBox.x + handleBox.width / 2, y = handleBox.y + handleBox.height / 2
      const zoom = (await canvas.boundingBox())!.width / 64
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + zoom, y + 2 * zoom, { steps: 3 })
      await page.mouse.up()
      await expect.poll(async () => (await headShapes())?.[2]).toEqual({ ...rect, center: { x: 19.5, y: 35.5 } })
      const rectangleSize = async () => {
        const drawn = (await headShapes())?.[2]
        if (!drawn) return null
        const spans = guideSpans([drawn], 64, 64)
        return [spans[0][2] - spans[0][1] + 1, spans.length]
      }
      for (const [buttonName, label, width, height] of [
        ['너비 늘리기', '너비 7픽셀', 7, 4],
        ['너비 늘리기', '너비 8픽셀', 8, 4],
        ['너비 줄이기', '너비 7픽셀', 7, 4],
        ['높이 줄이기', '높이 3픽셀', 7, 3]
      ] as const) {
        await panel.getByRole('button', { name: buttonName }).click()
        await expect(panel.getByText(label, { exact: true })).toBeVisible()
        await expect.poll(rectangleSize).toEqual([width, height])
      }

      for (const [width, height] of [[7, 4], [8, 4], [7, 4], [6, 4]]) {
        await page.keyboard.press('ControlOrMeta+z')
        await expect.poll(rectangleSize).toEqual([width, height])
      }
      await expect(panel.getByText('너비 6픽셀')).toBeVisible()
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(async () => (await headShapes())?.[2]).toEqual(rect)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(panel.getByRole('button', { name: '3 · 사각형' })).toHaveCount(0)
      await expect(panel.getByRole('button', { name: '2 · 원' })).toBeVisible()
      await button('자세 확인으로 돌아가기').click()
      await button('울타리 그리기').click()
      await expect(panel.getByRole('button', { name: '1 · 원통' })).toBeVisible()
      await expect(panel.getByRole('button', { name: '2 · 원' })).toBeVisible()

      await panel.getByRole('button', { name: '사각형', exact: true }).click()
      for (const [x, y, dx, dy] of [[0, 0, 2, 2], [63, 63, -2, -2], [63, 63, -62, -62]]) {
        await dragFrom(x, y, dx, dy)
        await page.mouse.up()
        await expect(panel.getByRole('button', { name: '3 · 사각형' })).toBeVisible()
        const spans = async () => {
          const shape = (await headShapes())?.[2]
          return shape ? guideSpans([shape], 64, 64) : []
        }
        const count = Math.abs(dx) + 1
        const original = Array.from({ length: count }, (_, row) => [
          Math.min(y, y + dy) + row, Math.min(x, x + dx), Math.max(x, x + dx)
        ])
        expect(await spans()).toEqual(original)
        for (const axis of ['너비', '높이']) {
          await panel.getByRole('button', { name: `${axis} 늘리기` }).click()
          await expect(panel.getByText(`${axis} ${count + 1}픽셀`, { exact: true })).toBeVisible()
          await panel.getByRole('button', { name: `${axis} 줄이기` }).click()
          await expect(panel.getByText(`${axis} ${count}픽셀`, { exact: true })).toBeVisible()
          await expect.poll(spans).toEqual(original)
        }
        await panel.getByRole('button', { name: '도형 지우기' }).click()
        await expect(panel.getByRole('button', { name: '3 · 사각형' })).toHaveCount(0)
      }

      await panel.getByRole('button', { name: '울타리 추가' }).click()
      const singles = panel.getByRole('group', { name: '부위 하나' })
      await expect(singles.getByRole('button', { name: /무기/ })).toHaveCount(0)
      await singles.getByRole('button', { name: '몸통', exact: true }).click()
      await dragFrom(18, 40)
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: '몸통 · 도형 1' })).toBeVisible()

      const beforeOrder = rigSlotIds(await readRig())
      const [headGroup, torsoGroup] = (await readRig()).guides!.groups
      const headSlot = headGroup.parts[0]
      const at = beforeOrder.indexOf(headSlot)
      const headRow = panel.getByRole('button', { name: /^머리 · 도형 2/ })
      await expect.soft(headRow).toHaveText(`머리 · 도형 2 · 뒤에서 ${at + 1}번째`, { timeout: 1000 })
      const direction = at > 0 ? -1 : 1
      const afterOrder = [...beforeOrder]
      afterOrder[at] = beforeOrder[at + direction]
      afterOrder[at + direction] = headSlot
      await panel.getByRole('button', { name: direction === -1 ? '머리 뒤로' : '머리 앞으로' }).click()
      await expect.poll(async () => rigSlotIds(await readRig())).toEqual(afterOrder)
      await expect.soft(headRow).toHaveText(`머리 · 도형 2 · 뒤에서 ${at + direction + 1}번째`, { timeout: 1000 })
      await panel.getByRole('button', { name: direction === -1 ? '머리 앞으로' : '머리 뒤로' }).click()
      await expect.poll(async () => rigSlotIds(await readRig())).toEqual(beforeOrder)

      await panel.getByRole('button', { name: '부위 다시 고르기' }).click()
      await singles.getByRole('button', { name: '머리', exact: true }).click()
      await expect(panel.getByRole('button', { name: '머리 · 도형 2' })).toHaveCount(0)
      await expect(panel.getByRole('button', { name: '머리 · 도형 1' })).toBeVisible()
      expect((await readRig()).guides?.groups).toMatchObject([{ id: torsoGroup.id, parts: [headSlot] }])
      await page.keyboard.press('ControlOrMeta+z')
      await expect(panel.getByRole('button', { name: '머리 · 도형 2' })).toBeVisible()
      await expect(panel.getByRole('button', { name: '몸통 · 도형 1' })).toBeVisible()

      await button('자세 확인으로 돌아가기').click()
      const touch = (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())!
      const directions = structuredClone(touch.document)
      directions.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: directions.frames[0].id }, flip: {} })
      const directionStore = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
      await directionStore.createDraft(directions, 'human')
      await directionStore.commitVersion('human')
      await new StageStore<PixelDocument>(asset, directionPartsStage('ne')).createDraft((await parts.readDraft()).document, 'human')
      await saveAssetMeta({ ...asset, meta: { ...asset.meta, directionSet: 'quarter', directionParts: ['ne'] } })
      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      await button('병정').click()
      await toStageScreen(page, directionPartsLabel('ne'))
      await page.getByRole('button', { name: /^(직접 고치기|편집기에서 손질)$/ }).first().click()
      await expect(tools.getByRole('button', { name: '픽셀 옮기기', exact: true })).toBeVisible()
      await expect(tools.getByRole('button', { name: '울타리', exact: true })).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
