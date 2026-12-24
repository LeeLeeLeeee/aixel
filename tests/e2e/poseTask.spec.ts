import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { hiddenCells, paintShape, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, pickCandidate } from '../../src/core/stages'
import { createCharacter, DESIGN, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { rigLayer } from '../../src/core/stages/rigStages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { openTaskMotion, toStageScreen, toTaskScreen } from './stageScreen'
import { backToLibrary, button, expectHitHeight, lnFixture, onboarding } from './w74LnFixture'
import { currentStage, expectNewMotion } from './w82Tabs'
import { colorsOf } from '../fixtures/rigCharacter'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

// W74 2차 B6p: 자세 확인 on the task screen. 첫 진입 → 모형 편집기에 갔다가 「자세 확인으로 돌아가기」 → 처음 모형 그대로
// 쓰기 (앱이 관절과 부위를 계산) → 자세 확인 확정. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON

test('녹 병정 · 디자인을 다시 골라 손질한 뒤 자세 확인 검사', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(180_000)
  const f = await lnFixture('녹 병정 자세 검사', onboarding)
  await f.ai.setPlan({ style: { pixelize: {} } })
  try {
    await f.settings({ pythonPath })
    const asset = await openAsset(f.library, 'b5a4151c-9944-4dde-be3b-ee7cdc84c614')
    const design = new StageStore<PixelDocument>(asset, DESIGN)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await f.run(async (page) => {
      await button(page, '녹 병정').click()
      await toTaskScreen(page, '디자인 고르기')
      await button(page, '시안 1').click()
      const confirmDesign = button(page, '시안 1로 확정')
      await expect(confirmDesign).toBeEnabled({ timeout: 60_000 })
      await confirmDesign.click()
      await button(page, '건너뛰기').click()
      await button(page, '픽셀화 요청 · AI').click()
      await button(page, '받기 · 손질로').click({ timeout: 60_000 })
      await expect.poll(async () => (await design.latestVersion())?.version, { timeout: 60_000 }).toBe(2)
      await toTaskScreen(page, '픽셀 손질')
      const pixel = button(page, '픽셀 손질 확정')
      await expect(pixel).toBeEnabled({ timeout: 60_000 })
      await pixel.click()
      await expect.poll(async () => (await touch.latestVersion())?.version).toBe(1)
      await page.locator('.ws-map [data-tab=blocks]').click()
      await expect(currentStage(page)).toHaveText('모형')
      const callsBeforeModel = (await f.calls()).length
      await shot(page, 'touch-to-first-model')
      await page.getByRole('group', { name: '만드는 방법' }).getByRole('button', { name: 'AI로 모형 맞추기 · AI', exact: true }).click({ timeout: 45_000 })
      const aiCard = page.getByRole('dialog', { name: 'AI 모형 맞추기' })
      await expect(aiCard.getByRole('button', { name: '모형 맞추기 요청 · AI', exact: true })).toBeVisible()
      await expect(aiCard).toContainText('6분 이상')
      await aiCard.getByRole('button', { name: '그만두기' }).click()
      const modelMenu = page.locator('.ws-crumb-menu').filter({ hasText: '모형' })
      await modelMenu.click()
      await page.getByRole('menuitem', { name: '처음 모형 그대로 쓰기' }).click()
      await expect(aiCard).toBeHidden()
      expect(await f.calls()).toHaveLength(callsBeforeModel)
      await expect(currentStage(page)).toHaveText('관절', { timeout: 90_000 })
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('부위로')
      await next.click()
      const reason = page.getByLabel('확정 까닭', { exact: true })
      const readyToConfirm = async () => {
        await expect(next).toHaveText('몸 확인하고 확정', { timeout: 90_000 })
        await expect(next).toBeEnabled()
      }
      await readyToConfirm()
      const readTodos = () => page.evaluate(({ root, assetId }) => window.aixelStages.characterTodos({ root, assetId }),
        { root: f.library.root, assetId: 'b5a4151c-9944-4dde-be3b-ee7cdc84c614' })
      expect((await readTodos()).rows.filter((row) => row.stageId === PARTS && row.group?.key === 'check:recompose')).toEqual([])
      expect((await readTodos()).rows.map(({ problem }) => problem)).not.toEqual(
        expect.arrayContaining([expect.stringContaining('관절 판에서 사용한 손질 기준 그림이 없습니다.')])
      )

      await page.locator('.ws-map [data-tab=blocks]').click()
      await page.getByRole('group', { name: '만드는 방법' }).getByRole('button', { name: '모형 맞추기', exact: true }).click()
      const returnToModel = button(page, '모형 칸으로')
      await expect(returnToModel).toBeEnabled({ timeout: 60_000 })
      await button(page, '몸 전체').click()
      const ground = button(page, '바닥 기준점')
      await expect(ground).toBeVisible({ timeout: 30_000 })
      await ground.press('ArrowRight')
      await expect(page.locator('.mq-history')).toContainText('바닥 기준점')
      await returnToModel.click()
      await expect(next).toHaveText('모형만 확정')
      expect((await readTodos()).rows.map(({ problem }) => problem)).not.toEqual(
        expect.arrayContaining([expect.stringContaining('손질 기준 그림이 없습니다.')])
      )
      await button(page, '관절로').click()
      await expect(next).toHaveText('부위로', { timeout: 90_000 })
      await next.click()
      await readyToConfirm()
      await next.click()
      await expect(reason.or(page.locator('.ws-map [data-tab=pose]').filter({ hasText: '끝 · 1판' }))).toBeVisible()
      if (await reason.isVisible()) {
        await reason.fill('시험 그림의 자세를 확인했습니다.')
        await next.click()
      }
      await expect(page.locator('.ws-map [data-tab=pose]')).toContainText('끝 · 1판')
      await expect.poll(async () => (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())?.version).toBe(1)
    })
  } finally {
    await f.dispose()
  }
})

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `pose-${name}.png`), fullPage: true })
}

/** 병정: a biped with a model and parts, its 손질 confirmed as a picture the first model already fits. */
async function withFirstPose(root: string, name: string, partRig: 'biped' | 'quadruped' = 'biped') {
  const { asset } = await createCharacter(root, { name, request: name, gameId: null, partRig, mannequin: true })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit(partRig === 'biped' ? 'humanoid' : 'quadruped', { azimuth: 270, elevation: 0 }, box)
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(pixelDocument(64, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png')), 'human')
  await touch.commitVersion('human')
  return asset
}

test('R01a · 자세 확인에서 AI 실패 뒤 처음 모형으로 확정하고 동작으로 이동', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app\'s scripts')
  test.setTimeout(240_000)
  const f = await lnFixture('자세 확인 시험')
  try {
    await f.settings({ pythonPath })
    await f.ai.setPlan({ exitCode: 1 })
    const asset = await withFirstPose(f.library.root, '병정')
    await f.run(async (page) => {
      const press = (name: string) => button(page, name)
      const card = (name: string) => page.locator('.task-card', { has: page.locator('.task-card-name', { hasText: new RegExp(`^${name}`) }) })
      await press('병정').click()
      await card('자세 확인').click()

      // 첫 진입: the 손질 그림 alone and three ways to fit the model; nothing is sent.
      await expect(page.locator('.task-head h1')).toHaveText('자세 확인')
      await expect(page.locator('.pose-label')).toHaveText('손질 그림 · 픽셀 손질 1판 · 모형은 아직 없음')
      await expect(press('처음 모형 그대로 쓰기')).toBeEnabled()
      await shot(page, '1-first')

      // 직접 맞추기 closes the unsent AI card and opens the 모형 editor.
      const aiCard = page.getByRole('region', { name: 'AI로 모형 맞추기' })
      await press('AI로 모형 맞추기').click()
      await expect(aiCard.getByRole('button', { name: '보내기', exact: true })).toBeVisible()
      await press('모형 직접 맞추기').click()
      await expect(press('자세 확인으로 돌아가기')).toBeVisible({ timeout: 30_000 })
      await expect(press('판 확정')).toHaveCount(0)
      await press('자세 확인으로 돌아가기').click()
      await expect(page.locator('.task-head h1')).toHaveText('자세 확인')
      // Nothing was changed in the editor: still the first step.
      await expect(press('처음 모형 그대로 쓰기')).toBeEnabled()
      await expect(aiCard).toBeHidden()
      expect(await f.calls()).toHaveLength(0)

      const now = page.getByRole('region', { name: '지금 할 일' })
      await press('AI로 모형 맞추기').click()
      await aiCard.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(now).toContainText(/실행.*끝 코드 1/, { timeout: 30_000 })
      expect(await f.calls()).toHaveLength(1)

      // The first model fits: the app works out the joints and parts from it.
      await press('처음 모형 그대로 쓰기').click()
      await expect(press('자세 확인 확정')).toBeVisible({ timeout: 120_000 })
      await expect(now).toContainText('끝 코드 1')
      await expect(page.getByRole('region', { name: '부위', exact: true })).toBeVisible({ timeout: 60_000 })
      for (const id of [JOINTS, PARTS]) expect(await new StageStore(asset, id).hasDraft()).toBe(true)
      await expect(press('부위 색 · 켬')).toBeVisible()
      // The one picture with its views comes first; the comparison with the 손질 그림 waits to be turned on.
      await expect(page.locator('.pose-stack')).toBeVisible()
      await expect(press('밀어 보기 · 끔')).toBeVisible()
      await expect(press('밝음')).toHaveCSS('height', '36px')
      await expect(press('밀어 보기 · 끔')).toHaveCSS('height', '36px')
      await shot(page, '2-review')
      // 2차 화면 리뷰 3: the part chips are buttons, 36px high at least.
      const chip = page.getByRole('group', { name: '부위 고르기' }).getByRole('button').first()
      expect((await chip.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(36)
      // 리뷰 5: the picked background is the pose picture's too.
      await expect(press('체크')).toHaveAttribute('aria-pressed', 'true')
      await press('밝음').click()
      await expect(page.locator('.pose-picture')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
      await press('어두움').click()
      await expect(page.locator('.pose-picture')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
      // 리뷰 4: while comparing, the views over the picture say 끔 and cannot be pressed.
      await press('밀어 보기 · 끔').click()
      await expect(press('모형 · 끔')).toBeDisabled()
      await press('밀어 보기 · 켬').click()
      await expect(press('모형 · 켬')).toBeEnabled()
      const reason = page.locator('.pose-reason input')
      if (await reason.count()) await reason.fill('시험 그림이라 넘어갑니다')
      await expect(press('자세 확인 확정')).toBeEnabled()
      await press('자세 확인 확정').click()
      await expect(card('자세 확인')).toContainText('확정함 · 1판', { timeout: 30_000 })
      await expect(now).not.toContainText('끝 코드 1')
      await shot(page, '3-confirmed')
      // 리뷰 2: 게임에 보내기 and 동작 say which 손질 and 자세 versions they stand on.
      await expect(card('게임에 보내기')).toContainText('픽셀 손질 1판 기준')
      await expect(card('동작 만들기')).toContainText('자세 확인 1판 기준')
      const parts = await new StageStore<PixelDocument>(asset, PARTS).readVersion(1)
      const joints = await new StageStore<PixelDocument>(asset, JOINTS).readVersion(1)
      const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readVersion(1)
      expect(parts.inputs).toEqual(expect.arrayContaining([expect.objectContaining({ stageId: JOINTS, version: joints.version })]))
      expect(joints.inputs).toEqual(expect.arrayContaining([expect.objectContaining({ stageId: MANNEQUIN_STAGE, version: model.version })]))
      await toStageScreen(page, '모형')
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId),
        { root: f.library.root, assetId: asset.meta.assetId })
      expect(runs).toContainEqual(expect.objectContaining({
        state: 'failed', target: expect.objectContaining({ stageId: MANNEQUIN_STAGE }),
        failure: expect.objectContaining({ reason: expect.stringContaining('끝 코드 1') })
      }))
      const oldNow = page.getByRole('region', { name: '할 일', exact: true })
      if ((await oldNow.innerText()).includes('끝 코드 1')) {
        test.info().annotations.push({ type: '앱 흠', description: '자세 확정 뒤 옛 모형 단계의 할 일에 이전 AI 실패가 남습니다.' })
      }
      await openTaskMotion(page)
      await expectNewMotion(page)
    })
  } finally {
    await f.dispose()
  }
})

test('R02 · 두발과 네발에서 부위 고르기, 표시 전환과 비교', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(180_000)
  const f = await lnFixture('몸별 자세 시험')
  try {
    await f.settings({ pythonPath })
    const bodies = [
      { name: '병정', rig: 'biped', part: '왼 위팔', joint: '왼 팔꿈치' },
      { name: '생쥐', rig: 'quadruped', part: '왼 앞다리 위', joint: '왼 앞 무릎' }
    ] as const
    const assets = await Promise.all(bodies.map(({ name, rig }) => withFirstPose(f.library.root, name, rig)))
    await f.run(async (page) => {
      for (const [i, { name, part, joint }] of bodies.entries()) {
        await button(page, name).click()
        await toTaskScreen(page, '자세 확인')
        await expect(page.locator('.pose-layer:visible')).toHaveCount(1)
        await button(page, '처음 모형 그대로 쓰기').click()
        const pick = page.getByRole('group', { name: '부위 고르기' })
        // W76hover: a part covered all over says 「가려짐」 in its chip.
        const chip = pick.getByRole('button', { name: new RegExp(`^${part}( · (가려짐|비어 있음))?$`) })
        await chip.click({ timeout: 60_000 })
        await expectHitHeight(chip)
        await expect(chip).toHaveAttribute('aria-pressed', 'true')
        const stack = page.locator('.pose-stack')
        await expect(stack.getByAltText('그림 위에 겹친 모형')).toBeVisible()
        const before = await stack.boundingBox()
        await button(page, '부위 색 · 켬').click()
        await expect(stack.getByAltText('부위마다 다른 색으로 칠한 그림')).toBeHidden()
        await button(page, '부위 색 · 끔').click()
        await expect(stack.getByAltText('부위마다 다른 색으로 칠한 그림')).toBeVisible()
        expect(await stack.boundingBox()).toEqual(before)
        // W75plans-3: a joint dot shows its name (the 관절 편집기's) on keyboard focus and on the mouse; nothing moves.
        const viewButton = button(page, '관절 점 · 켬')
        const viewBox = await viewButton.boundingBox()
        const names = stack.getByRole('group', { name: '관절 점 이름' })
        await names.getByRole('img', { name: joint }).focus()
        await expect(stack.locator('.pose-joint-name')).toContainText(joint)
        await names.getByRole('img', { name: joint }).blur()
        await expect(stack.locator('.pose-joint-name')).toHaveCount(0)
        await names.getByRole('img').first().hover({ force: true })
        await expect(stack.locator('.pose-joint-name')).toBeVisible()
        expect(await stack.boundingBox()).toEqual(before)
        expect(await viewButton.boundingBox()).toEqual(viewBox)
        await page.mouse.move(0, 0)
        // W76hover: the mouse on a part of the picture (a cell its chip lights) lights it and names it beside the
        // mouse, and its chip looks hovered; an empty cell lights nothing; a click picks it. Nothing moves.
        await viewButton.click()
        await chip.click()
        await expect(chip).toHaveAttribute('aria-pressed', 'false')
        const underChip = pick.getByRole('button').filter({ hasNotText: /가려짐|비어 있음/ }).first()
        await underChip.hover()
        const cell = (await stack.locator('.pose-part-mark rect').first().boundingBox())!
        await page.mouse.move(0, 0)
        await expect(stack.locator('.pose-part-mark')).toHaveCount(0)
        const on = { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 }
        await page.mouse.move(on.x, on.y)
        const partName = stack.locator('.pose-part-name')
        await expect(partName).toHaveText((await underChip.textContent())!)
        await expect(underChip).toHaveClass(/pose-part-hover/)
        await expect(stack.locator('.pose-part-mark rect').first()).toBeAttached()
        expect(await stack.boundingBox()).toEqual(before)
        await page.mouse.move(before!.x + 1, before!.y + 1)
        await expect(partName).toHaveCount(0)
        await expect(stack.locator('.pose-part-mark')).toHaveCount(0)
        await expect(underChip).not.toHaveClass(/pose-part-hover/)
        await page.mouse.click(on.x, on.y)
        await expect(underChip).toHaveAttribute('aria-pressed', 'true')
        // 리뷰: picked with its chip (the chip keeps focus), a click on its part drops the pick and the part under the
        // mouse stays lit, its chip looking hovered.
        await underChip.click()
        await underChip.click()
        await expect(underChip).toHaveAttribute('aria-pressed', 'true')
        await page.mouse.move(on.x, on.y)
        await expect(partName).toHaveText((await underChip.textContent())!)
        await page.mouse.click(on.x, on.y)
        await expect(underChip).toHaveAttribute('aria-pressed', 'false')
        await expect(partName).toHaveText((await underChip.textContent())!)
        await expect(stack.locator('.pose-part-mark rect').first()).toBeAttached()
        await expect(underChip).toHaveClass(/pose-part-hover/)
        await page.mouse.move(0, 0)
        await expect(partName).toHaveCount(0)
        // 리뷰: a joint dot takes the click itself; no part is picked under it.
        await button(page, '관절 점 · 끔').click()
        await stack.getByRole('group', { name: '관절 점 이름' }).getByRole('img').first().click({ force: true })
        await expect(pick.locator('[aria-pressed="true"]')).toHaveCount(0)
        await page.mouse.move(0, 0)
        await chip.click()
        await expect(chip).toHaveAttribute('aria-pressed', 'true')
        await button(page, '밀어 보기 · 끔').click()
        await expect(button(page, '모형 · 끔')).toBeDisabled()
        await button(page, '밀어 보기 · 켬').click()
        await expect(chip).toHaveAttribute('aria-pressed', 'true')
        await expect(button(page, '모형 · 켬')).toBeEnabled()
        await backToLibrary(page)

        const parts = new StageStore<PixelDocument>(assets[i], PARTS)
        const draft = await parts.readDraft()
        const layer = rigLayer(draft.document)!
        const partWithPivot = layer.parts.find(({ pivot }) => pivot)!
        const from = partWithPivot.pivot!
        await parts.saveEdit({
          author: 'human', reason: '관절 점만 옮기기', baseHash: documentHash(draft.document),
          changes: setPartPoint(draft.document, layer.id, partWithPivot.id, 'pivot', {
            before: from, after: { ...from, x: from.x + 1 }, keepDrawn: true
          })
        })
        await button(page, name).click()
        await toTaskScreen(page, '자세 확인')
        await expect(page.locator('.task-compare-line')).toContainText('관절 점 1개 옮김')
        await button(page, '밀어 보기 · 끔').click()
        await expect(button(page, '전후 비교 선')).toBeVisible()
        await button(page, '밀어 보기 · 켬').click()
        await underChip.hover()
        const reloadedCell = (await stack.locator('.pose-part-mark rect').first().boundingBox())!
        await page.mouse.move(reloadedCell.x + reloadedCell.width / 2, reloadedCell.y + reloadedCell.height / 2)
        await expect(partName).toHaveText((await underChip.textContent())!)
        // The upstream change refreshes the view while the same parts draft remains on screen.
        const touch = new StageStore<PixelDocument>(assets[i], TOUCH)
        const touchDraft = await touch.readDraft()
        await touch.saveEdit({ author: 'human', reason: '팔레트에 한 색 추가', baseHash: documentHash(touchDraft.document),
          changes: [{ type: 'value', path: ['palette'], before: touchDraft.document.palette, after: [...touchDraft.document.palette, '#ff00ff'] }] })
        await touch.commitVersion('human')
        await expect(page.getByText(/픽셀 손질 1판 기준 · 최신 2판/)).toBeVisible()
        await expect(partName).toHaveText((await underChip.textContent())!)
        await expect(underChip).toHaveClass(/pose-part-hover/)
        await expect(stack.locator('.pose-part-mark rect').first()).toBeAttached()
        await backToLibrary(page)
      }
    })
  } finally {
    await f.dispose()
  }
})

const DARK = '#000000'
const RED = '#c0602e'
const LIGHT = '#f0c09a'
const WHITE = '#ffffff'
const W = 32
const H = 24

/** A small 네발 rig with the 3D model's part ids (`fl_l_up`), so every name on screen comes from an id. */
function quadrupedRigJson(): RigFolderJson {
  const bone = (name: string, parent: string | null, pivot: [number, number], part: string) => ({ name, parent, pivot, radius: 1, part })
  return {
    version: 1,
    char: 'test',
    body: 'quadruped',
    canvas: [W, H],
    ground_y: 22,
    height: 20,
    bones: [
      bone('spine', null, [8, 10], 'spine'),
      bone('chest', 'spine', [20, 10], 'spine'),
      bone('neck', 'chest', [22, 8], 'head'),
      bone('head', 'neck', [24, 6], 'head'),
      bone('tail_1', 'spine', [6, 9], 'tail_1'),
      bone('fl_l_up', 'chest', [19, 13], 'fl_l_up'),
      bone('fl_l_lo', 'fl_l_up', [19, 17], 'fl_l_lo'),
      bone('hl_l_thigh', 'spine', [8, 13], 'hl_l_thigh'),
      bone('hl_l_shin', 'hl_l_thigh', [8, 17], 'hl_l_shin')
    ],
    ik: { fl_l: { bones: ['fl_l_up', 'fl_l_lo'], end: [19, 21], bend: -1 }, hl_l: { bones: ['hl_l_thigh', 'hl_l_shin'], end: [8, 21], bend: 1 } },
    slots: ['tail_1', 'hl_l_thigh', 'hl_l_shin', 'spine', 'fl_l_up', 'fl_l_lo', 'head'].map((name) => ({
      name, bone: name === 'head' ? 'neck' : name, part: name, bones: name === 'spine' ? ['spine', 'chest'] : name === 'head' ? ['neck', 'head'] : [name]
    })),
    tips: { head: [27, 4], tail_1: [2, 8] },
    rest: null,
    thickness: {},
    edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT, '4': WHITE },
    base: 'base.png'
  } as unknown as RigFolderJson
}

const rows = (w: number, h: number, c: string): string[] => Array.from({ length: h }, () => c.repeat(w))
const QUADRUPED_PARTS: Record<string, { at: [number, number]; rows: string[] }> = {
  spine: { at: [6, 8], rows: Array.from({ length: 5 }, () => '1111111111444444') },
  head: { at: [22, 3], rows: rows(6, 6, '2') },
  tail_1: { at: [2, 8], rows: rows(4, 2, '1') },
  fl_l_up: { at: [18, 13], rows: rows(2, 4, '3') },
  fl_l_lo: { at: [18, 17], rows: rows(2, 5, '3') },
  hl_l_thigh: { at: [7, 13], rows: rows(2, 4, '3') },
  hl_l_shin: { at: [7, 17], rows: rows(2, 5, '3') }
}

async function legacyQuadruped(lib: Library, temp: string): Promise<AssetHandle> {
  const png = join(temp, 'base.png')
  const picture = blankImage(W, H)
  const colors: Record<string, string> = { '1': DARK, '2': RED, '3': LIGHT, '4': WHITE }
  const palette = Object.values(colors)
  for (const { at, rows: lines } of Object.values(QUADRUPED_PARTS)) {
    lines.forEach((line, y) => [...line].forEach((c, x) => { if (colors[c]) setPixel(picture, at[0] + x, at[1] + y, colors[c]) }))
  }
  await writeFile(png, encodePng(picture))
  const { assetId } = await importPicture(lib, png, { name: '네발 시험', palette })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped' }))
  const asset = await openAsset(lib, assetId)
  const designTarget = { root: lib.root, assetId, stageId: DESIGN }
  const [candidate] = await appendDesignCandidates(designTarget, [{ bytes: encodePng(picture) }])
  await pickCandidate(designTarget, candidate.id)
  const { layer } = await readRigFolder({ rig: quadrupedRigJson(), parts: QUADRUPED_PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const base = { schemaVersion: PIXEL_SCHEMA_VERSION, width: W, height: H, palette, frames: [{ id: 'f1', durationMs: 100 }], tags: [] }
  const picLayer = { id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels: { f1: { image: await asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0, z: 0 } } }
  const jointsLayer: RigPartLayer = { id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, skeleton: layer.skeleton }
  const joints = new StageStore<PixelDocument>(asset, '05-joints')
  await joints.createDraft({ ...base, layers: [picLayer, jointsLayer] } as PixelDocument, 'tool:test')
  const parts = new StageStore<PixelDocument>(asset, '06-parts')
  await parts.createDraft({ ...base, layers: [layer] } as PixelDocument, 'tool:test')
  // The parts check as Python writes it: part ids in the words (사용성 20).
  const check = (id: string, label: string, text: string) => ({ id, label, level: 'notice', ok: false, text, amount: '', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null })
  const judged = documentHash((await parts.readDraft()).document)
  await mkdir(join(parts.dir, 'checks'), { recursive: true })
  await writeFile(join(parts.dir, 'checks', `${judged}.json`), JSON.stringify({ documentHash: judged, proposals: [], checks: [
    check('offPicture', '그림 밖 관절', '그림 밖 관절: fl_l_lo (19, 17)'),
    check('misassigned', '부위 배정', '잘못 배정 의심: fl_l_up 3칸, hl_l_shin 2칸')
  ] }))

  return asset
}

test('R02 · 옛 네발 리그의 뼈 선, 관절 이름과 부위 검사 이름', async () => {
  const f = await lnFixture('네발 리그 이름')
  try {
    await f.settings()
    const asset = await legacyQuadruped(f.library, join(f.userData, '..'))
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    await f.run(async (page) => {
      const named = (name: string) => button(page, name)
      await named('네발 시험').click()

      // 1. 옛 PNG 자료의 저장된 관절도 새 작업 화면에서 고친다.
      await page.locator('.strip').getByTitle('관절', { exact: true }).click()
      await named('직접 고치기').click()
      const hit = page.locator('.ed-hit')
      const tools = page.getByRole('navigation', { name: '도구' })
      const jointTool = tools.getByRole('button', { name: '관절', exact: true })
      await expect(hit).toBeVisible()
      await expect(jointTool).toHaveAttribute('aria-pressed', 'true')
      const box = await hit.boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = box.width / W
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      const savedPivot = async (id: string) => {
        const rig = (await joints.readDraft()).document.layers.find((l) => l.kind === 'rig-part')
        return rig?.skeleton?.bones.find((bone) => bone.id === id)?.pivot
      }
      await expect(page.locator('.ed-joint-stroke line')).toHaveCount(12)
      const viewOption = async (name: string) => {
        await named('보기').click()
        await page.getByRole('menuitemcheckbox', { name, exact: true }).click()
      }
      const floor = page.locator('.ed-ground')
      await viewOption('격자')
      const acrossSpine = async (column: number): Promise<number[]> => {
        const [x, y] = at(column, 10)
        const clip = { x: Math.floor(x), y: Math.floor(y) - 3, width: 1, height: 7 }
        const { data } = decodePng(await page.screenshot({ clip, scale: 'css' }))
        return Array.from(data.filter((_, i) => i % 4 === 0))
      }
      for (const paper of ['밝음', '어두움', '체크']) {
        await named('보기').click()
        await page.getByRole('menuitemradio', { name: paper, exact: true }).click()
        const darkArt = await acrossSpine(13)
        const lightArt = await acrossSpine(18)
        expect(darkArt[0]).toBe(0)
        expect(lightArt[0]).toBe(255)
        expect.soft(Math.max(...darkArt), `${paper} 배경 · 검은 그림 위 연결선`).toBeGreaterThan(150)
        // A 1.5px stroke can straddle two screenshot rows and leave each partly white.
        expect.soft(Math.min(...lightArt), `${paper} 배경 · 흰 그림 위 연결선`).toBeLessThan(128)
        if (paper === '밝음') await expect(floor).toHaveCSS('background-color', /rgba?\(0, 0, 0/)
      }
      await expect(floor).toHaveCSS('background-color', /rgba?\(255, 255, 255/)
      await viewOption('격자')
      await page.mouse.move(...at(19, 17))
      await expect(page.locator('.ed-joint-name')).toHaveText('왼 앞 무릎')
      await page.mouse.move(...at(8, 13))
      await expect(page.locator('.ed-joint-name')).toHaveText('왼 뒷다리 고관절')
      const before = documentHash((await joints.readDraft()).document)
      await page.mouse.move(...at(19, 17))
      await page.mouse.down()
      await page.mouse.move(...at(20, 17), { steps: 4 })
      await page.mouse.up()
      await expect.poll(() => savedPivot('fl_l_lo')).toEqual({ x: 20, y: 17 })
      const undo = named('되돌리기')
      await undo.click()
      await expect.poll(async () => documentHash((await joints.readDraft()).document)).toBe(before)

      // 목과 목 밑의 가운데에서는 이름표가 가리킨 관절이 움직인다.
      await page.mouse.move(...at(23, 7))
      await expect(page.locator('.ed-joint-name')).toHaveText('목')
      await page.mouse.down()
      await page.mouse.move(...at(23, 8), { steps: 4 })
      await expect(page.locator('.ed-point-strong + .ed-mark-label')).toHaveText('목 (23, 8)')
      await page.mouse.up()
      await expect.poll(() => savedPivot('head')).toEqual({ x: 23, y: 8 })
      expect(await savedPivot('neck')).toEqual({ x: 22, y: 8 })
      await expect(page.locator('.ed-joint-name')).toHaveText('목')
      await undo.click()
      await expect.poll(async () => documentHash((await joints.readDraft()).document)).toBe(before)
      expect(JSON.parse(await readFile(join(asset.dir, 'meta.json'), 'utf8')).mannequin).toBeUndefined()

      // 2. 관절 작업 화면에서 저장된 부위 검사로 옮겨 사람이 읽는 이름과 손질 행동을 확인한다.
      await page.getByRole('group', { name: '관절과 부위' }).getByRole('button', { name: '부위', exact: true }).click()
      const reference = tools.getByRole('button', { name: '시안', exact: true })
      const referenceWindow = page.getByRole('region', { name: '시안 창' })
      await expect(referenceWindow).toBeVisible()
      await reference.click()
      await expect(referenceWindow).toHaveCount(0)
      await page.locator('.ws-checks-btn').click()
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      await expect(checks.getByText('그림 밖 관절: 왼 앞다리 아래 (19, 17)', { exact: true })).toBeVisible()
      await expect(checks.getByText('잘못 배정 의심: 왼 앞다리 위 3픽셀, 왼 뒷다리 정강이 2픽셀', { exact: true })).toBeVisible()
      expect(await page.locator('.ws').innerText()).not.toMatch(/\b(?:fl|hl)_l_/)
      await checks.getByRole('button', { name: '편집기에서 손질' }).click()
      await expect(checks).toHaveCount(0)
      await expect(tools.getByRole('button', { name: '부위 고르기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await named('자세 확인으로').click()
      await expect(referenceWindow).toBeVisible()
      await reference.click()
      await expect(referenceWindow).toHaveCount(0)
      const savedViews = await page.evaluate(() => Object.keys(localStorage)
        .filter((key) => key.startsWith('aixel:design-reference:') && JSON.parse(localStorage[key]).open === false)
        .map((key) => JSON.parse(key.slice('aixel:design-reference:'.length))[2]).sort())
      expect(savedViews).toEqual(['rig-parts', 'rig-pose'])
    })
  } finally {
    await f.dispose()
  }
})

test('R04 · 톨에서 옮기지 못한 가려진 칸을 보고 취소하거나 새로 자르기', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(180_000)
  const f = await lnFixture('톨 부위 다시 자르기', onboarding)
  try {
    const options = { pythonPath }
    await f.settings({ ...options })
    const assetId = '00723f12-9a8b-412b-bc1b-18983ca3c78c'
    const target = { root: f.library.root, assetId, taskId: 'pose' } as const
    const asset = await openAsset(f.library, assetId)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const confirmed = await Promise.all([model, joints, parts].map((store) => store.latestVersion()))
    expect(confirmed.every(Boolean)).toBe(true)

    // Give the onboarding copy a known cut, then paint one covered cell a colour absent from the source.
    await preparePose(target, { kind: 'model' }, options)
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, options)
    const ask = (await readCharacterTasks(target)).pose?.recut
    if (ask) await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: ask.sourceHash } }, options)
    const draft = await parts.readDraft()
    const layer = rigLayer(draft.document)!
    const ctx = { blobs: asset.blobs }
    const frame = draft.document.frames[0].id
    const color = '#ff00ff'
    expect(draft.document.palette).not.toContain(color)
    const withColor = { ...draft.document, palette: [...draft.document.palette, color] }
    let painted = false
    for (const { shapeId } of layer.frames[frame]) {
      const shape = layer.shapes.find(({ id }) => id === shapeId)!
      const image = decodePng(await asset.blobs.get(shape.image))
      const hidden = await hiddenCells(draft.document, ctx, layer, frame, shapeId)
      const cell = [...hidden].map((key) => key.split(',').map(Number)).find(([x, y]) => pixelAt(image, x, y))
      if (!cell) continue
      const [x, y] = cell
      const changes = await paintShape(withColor, ctx, layer.id, shapeId, [{ x, y, before: pixelAt(image, x, y), after: color }], { mode: 'setup' })
      await parts.saveEdit({ author: 'human', reason: '가려진 칸 칠하기', baseHash: documentHash(draft.document), changes: [
        { type: 'value', path: ['palette'], before: draft.document.palette, after: withColor.palette },
        ...changes
      ] })
      painted = true
      break
    }
    expect(painted).toBe(true)
    const before = await parts.readDraft()
    const current = await model.readDraft()
    const { index, layer: { mannequin: fit } } = mannequinLayer(current.document)!
    await model.saveEdit({ author: 'human', reason: '모형 옮기기', baseHash: documentHash(current.document), changes: [{
      type: 'value', path: ['layers', index, 'mannequin', 'ground', 'x'], before: fit.ground.x, after: fit.ground.x + 1
    }] })

    await f.run(async (page) => {
      await button(page, '톨').click()
      await toTaskScreen(page, '자세 확인')
      const state = page.locator('.ws-state')
      const next = page.locator('.ws-next')
      const fresh = button(page, '새로 자르기 · 가려진 픽셀 1개 버림')
      const cancel = next.and(button(page, '취소 · 직전 결과 유지'))
      const seeConflict = async (calculate: string) => {
        await expect(next).toHaveText(calculate)
        await next.click()
        await expect(state).toContainText('칠한 가려진 픽셀 1개', { timeout: 60_000 })
        await expect(next).toHaveText('유지하며 자르기')
        await next.click()
        await expect(state).toContainText('가려진 픽셀 1개', { timeout: 60_000 })
        await expectHitHeight(fresh)
        await expectHitHeight(cancel)
      }
      await seeConflict('관절과 부위 계산')
      await cancel.click()
      await expect(fresh).toHaveCount(0)
      expect((await parts.readDraft()).document).toEqual(before.document)
      await seeConflict('다시 계산')
      await fresh.click()
      await expect(fresh).toHaveCount(0, { timeout: 60_000 })
      await expect(next).toHaveText('몸 확인하고 확정')
      const after = await parts.readDraft()
      expect(after.document.palette).not.toContain(color)
      expect(documentHash(after.document)).not.toBe(documentHash(before.document))
      expect(await Promise.all([model, joints, parts].map((store) => store.latestVersion()))).toEqual(confirmed)
    })
  } finally {
    await f.dispose()
  }
})
