import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { hiddenCells, paintShape, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { rigLayer } from '../../src/core/stages/rigStages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { openTaskMotion, toStageScreen, toTaskScreen } from './stageScreen'
import { backToLibrary, button, expectHitHeight, lnFixture, onboarding } from './w74LnFixture'
import { colorsOf } from '../fixtures/rigCharacter'

// W74 2차 B6p: 자세 확인 on the task screen. 첫 진입 → 모형 편집기에 갔다가 「자세 확인으로 돌아가기」 → 처음 모형 그대로
// 쓰기 (앱이 관절과 부위를 계산) → 자세 확인 확정. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON

test('녹 병정 · 디자인을 다시 골라 손질한 뒤 자세 확인 검사', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(180_000)
  const f = await lnFixture('녹 병정 자세 검사', onboarding)
  try {
    await f.settings({ pythonPath })
    await f.run(async (page) => {
      await button(page, '녹 병정').click()
      await toTaskScreen(page, '디자인 고르기')
      await button(page, '이 시안 고르기').first().click()
      const design = button(page, /^시안 \d+(로|으로) 확정$/)
      await expect(design).toBeEnabled({ timeout: 60_000 })
      await design.click()
      await expect(page.locator('.task-card[aria-current="page"]')).toContainText('확정함 · 2판', { timeout: 60_000 })
      await toTaskScreen(page, '픽셀 손질')
      const pixel = button(page, '픽셀 손질 확정')
      await expect(pixel).toBeEnabled({ timeout: 60_000 })
      await pixel.click()
      await expect(page.locator('.task-card[aria-current="page"]')).toContainText('확정함 · 1판')
      await toTaskScreen(page, '자세 확인')
      await button(page, '처음 모형 그대로 쓰기').click()
      const confirm = button(page, '자세 확인 확정')
      await expect(confirm).toBeVisible({ timeout: 90_000 })
      const reason = page.getByPlaceholder('까닭', { exact: true })
      if (await reason.count()) await reason.fill('시험 그림의 자세를 확인했습니다.')
      await expect(confirm).toBeEnabled()
      const todos = page.getByRole('region', { name: '할 일', exact: true })
      const readTodos = () => page.evaluate(({ root, assetId }) => window.aixelStages.characterTodos({ root, assetId }),
        { root: f.library.root, assetId: 'b5a4151c-9944-4dde-be3b-ee7cdc84c614' })
      expect((await readTodos()).rows.filter((row) => row.stageId === PARTS && row.group?.key === 'check:recompose')).toEqual([])
      await expect(todos).not.toContainText('관절 판에서 사용한 손질 기준 그림이 없습니다.')

      await button(page, '모형 다시 맞추기').click()
      await button(page, '바닥 기준점').press('ArrowRight')
      await expect(page.locator('.mq-history')).toContainText('바닥 기준점')
      await button(page, '자세 확인으로 돌아가기').click()
      const prepareAgain = button(page, '관절과 부위 준비')
      await expect(prepareAgain).toBeEnabled()
      await expect(confirm).toHaveCount(0)
      expect((await readTodos()).rows.map(({ problem }) => problem)).not.toEqual(
        expect.arrayContaining([expect.stringContaining('손질 기준 그림이 없습니다.')])
      )
      await expect(todos).not.toContainText('관절 판에서 사용한 손질 기준 그림이 없습니다.')
      await prepareAgain.click()
      await expect(confirm).toBeVisible({ timeout: 90_000 })
      if (await reason.count()) await reason.fill('시험 그림의 자세를 확인했습니다.')
      await expect(confirm).toBeEnabled()
      await confirm.click()
      await expect(page.locator('.task-card[aria-current="page"]')).toContainText('확정함 · 1판')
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

      // 직접 맞추기 opens the 모형 editor, which goes back to 자세 확인 instead of confirming the model alone.
      await press('모형 직접 맞추기').click()
      await expect(press('자세 확인으로 돌아가기')).toBeVisible({ timeout: 30_000 })
      await expect(press('판 확정')).toHaveCount(0)
      await press('자세 확인으로 돌아가기').click()
      await expect(page.locator('.task-head h1')).toHaveText('자세 확인')
      // Nothing was changed in the editor: still the first step.
      await expect(press('처음 모형 그대로 쓰기')).toBeEnabled()

      const now = page.getByRole('region', { name: '지금 할 일' })
      await press('AI로 모형 맞추기').click()
      await page.getByRole('region', { name: 'AI로 모형 맞추기' }).getByRole('button', { name: '보내기', exact: true }).click()
      await expect(now).toContainText(/실행.*끝 코드 1/, { timeout: 30_000 })
      expect(await f.calls()).toHaveLength(1)

      // The first model fits: the app works out the joints and parts from it.
      await press('처음 모형 그대로 쓰기').click()
      await expect(press('자세 확인 확정')).toBeVisible({ timeout: 120_000 })
      await expect(page.getByRole('region', { name: '부위', exact: true })).toBeVisible()
      for (const id of [JOINTS, PARTS]) expect(await new StageStore(asset, id).hasDraft()).toBe(true)
      await expect(press('부위 색 · 켬')).toBeVisible()
      // The one picture with its views comes first; the comparison with the 손질 그림 waits to be turned on.
      await expect(page.locator('.pose-stack')).toBeVisible()
      await expect(press('밀어 보기 · 끔')).toBeVisible()
      await shot(page, '2-review')
      // 2차 화면 리뷰 3: the part chips are buttons, 36px high at least.
      const chip = page.getByRole('group', { name: '부위 고르기' }).getByRole('button').first()
      expect((await chip.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(36)
      // 리뷰 5: the picked background is the pose picture's too.
      await press('밝은').click()
      await expect(page.locator('.pose-picture')).toHaveClass(/pose-bg-light/)
      await press('어두운').click()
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
      await openTaskMotion(page)
      await expect(page.getByRole('region', { name: '기본 동작' })).toBeVisible()
      await toTaskScreen(page, '자세 확인')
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
      { name: '병정', rig: 'biped', part: '왼 위팔' },
      { name: '생쥐', rig: 'quadruped', part: '왼 앞다리 위' }
    ] as const
    const assets = await Promise.all(bodies.map(({ name, rig }) => withFirstPose(f.library.root, name, rig)))
    await f.run(async (page) => {
      for (const [i, { name, part }] of bodies.entries()) {
        await button(page, name).click()
        await toTaskScreen(page, '자세 확인')
        await expect(page.locator('.pose-layer:visible')).toHaveCount(1)
        await button(page, '처음 모형 그대로 쓰기').click()
        const pick = page.getByRole('group', { name: '부위 고르기' })
        const chip = pick.getByRole('button', { name: part, exact: true })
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
        await backToLibrary(page)
      }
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
    await f.settings(options)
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
      const now = page.getByRole('region', { name: '지금 할 일' })
      const warning = page.getByRole('region', { name: '다시 자르기 전 물음' })
      const action = (name: string) => now.getByRole('button', { name, exact: true })
      const seeConflict = async () => {
        await action('관절과 부위 준비').click()
        await expect(warning).toContainText('칠해 둔 가려진 칸 1칸이 걸립니다', { timeout: 60_000 })
        await action('유지하며 자르기').click()
        await expect(warning).toContainText('옮기지 못한 것: 가려진 칸 1칸', { timeout: 60_000 })
        await expect(action('관절과 부위 준비')).toHaveCount(0)
        await expectHitHeight(action('새로 자르기'))
        await expectHitHeight(action('취소'))
      }
      await seeConflict()
      await action('취소').click()
      await expect(warning).toHaveCount(0)
      expect((await parts.readDraft()).document).toEqual(before.document)
      await seeConflict()
      await action('새로 자르기').click()
      await expect(warning).toHaveCount(0)
      await expect(action('자세 확인 확정')).toBeVisible()
      const after = await parts.readDraft()
      expect(after.document.palette).not.toContain(color)
      expect(documentHash(after.document)).not.toBe(documentHash(before.document))
      expect(await Promise.all([model, joints, parts].map((store) => store.latestVersion()))).toEqual(confirmed)
    })
  } finally {
    await f.dispose()
  }
})
