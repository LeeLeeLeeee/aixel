import { expect, test } from '@playwright/test'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng } from '../../src/core/png'
import { createCharacter, openStage } from '../../src/core/stages'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { pixelDocument } from '../../src/core/stages/pictures'
import { confirmPoseTask, preparePose } from '../../src/core/stages/poseTaskWork'
import { EDITOR_IPC } from '../../src/shared/api'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { StageStore } from '../../src/core/stage'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { motionStageId } from '../../src/core/stages/motions'
import { colorsOf } from '../fixtures/rigCharacter'
import { tallCopy } from './w81AssetFixture'
import { pauseIpc, prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, pixelReady, spirit, workDir } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding', 'python')

for (const { camera, base, waiting } of [
  { camera: 'side', base: '오른쪽', waiting: '' },
  { camera: 'top-down', base: '아래쪽(정면)', waiting: '오른쪽 · 위쪽(뒷면) 방향 기다림' },
  { camera: 'quarter', base: '오른쪽 아래', waiting: '오른쪽 위 방향 기다림' }
] as const) {
  test(`B9 · ${camera} · 서 있기 한 컷 확정`, async () => {
    test.setTimeout(120_000)
    const { fixture, assetId, open, planCalls } = await tallCopy(`B9 ${camera}`)
    try {
      const asset = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(asset)
      await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera, view: camera === 'side' ? 'side' : 'top' } })
      asset.meta.initialPose = 't'
      asset.meta.directionSet = camera === 'side' ? undefined : camera
      asset.meta.directionParts = []
      await saveAssetMeta(asset)
      await open(async (page, app) => {
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        const next = page.locator('.ws-next')
        const step = page.locator('button.ws-tab[data-tab="stand"]')
        await expect(step).toContainText('필요')
        const cuts = page.getByRole('combobox', { name: '컷 수', exact: true })
        if (camera === 'side') {
          await page.locator('.ws-map [data-tab=new]').click()
          await page.locator('.ws-crumb-menu').first().click()
          await page.getByRole('menuitemcheckbox', { name: '새 동작 · 대기', exact: true }).click()
          await page.getByText('틀 ▾', { exact: true }).click()
          await expect(cuts).toHaveValue('4')
          await page.getByText('틀 ▾', { exact: true }).click()
          await page.locator('.ws-map [data-tab=touch]').click()
          await expect(next).toHaveText('서 있기 만들기')
          const restore = await pauseIpc(app, EDITOR_IPC.open, { all: true })
          try {
            await next.click()
            await restore.wait()
            await expect(page.getByText('작업본 읽는 중…', { exact: true })).toBeVisible()
            await expect(page.getByLabel('동작 이름', { exact: true })).toBeHidden()
          } finally {
            await restore.resume()
          }
        } else {
          await step.click()
        }
        const name = page.getByLabel('동작 이름', { exact: true })
        const request = page.getByLabel('자세 요청', { exact: true })
        const tilt = page.getByText('틀 ▾', { exact: true })
        const showCuts = async () => {
          if (!await cuts.isVisible()) await tilt.click()
          await expect(cuts).toBeVisible()
        }
        if (camera === 'side') {
          await name.fill('임시 서 있기')
          await request.fill('임시 요청')
          await showCuts()
          await cuts.selectOption('2')
          await page.locator('.ws-crumb-menu').first().click()
          await page.getByRole('menuitemcheckbox', { name: '새 동작 · 걷기', exact: true }).click()
          await expect(name).toHaveValue('걷기')
          await expect(request).toHaveValue('')
          await step.click()
          await expect(name).toHaveValue('서 있기')
          await expect(request).toHaveValue('')
          await showCuts()
          await expect(cuts).toHaveValue('1')
          await name.fill('다른 이름')
          await request.fill('다른 요청')
          await cuts.selectOption('4')
          await page.locator('.ws-map [data-tab=touch]').click()
          await step.click()
        }
        await expect(name).toHaveValue('서 있기')
        await expect(request).toHaveValue('')
        await expect(next).toHaveText('자세 만들기')
        await showCuts()
        await expect(cuts).toHaveValue('1')
        expect(await cuts.locator('option').allTextContents()).toEqual(['1컷', '2컷', '4컷'])
        await next.click()
        const pose = page.locator('.motion-pose')
        await expect(pose).toContainText('서 있기 / 자세')
        await expect(pose.locator('nav > button').first()).toContainText(`${base} ·`)
        await expect(pose.locator('.mp-cuts article')).toHaveCount(1)
        if (camera === 'side') {
          const back = pose.getByRole('button', { name: '‹ 동작', exact: true })
          const poseCuts = pose.getByRole('combobox', { name: '컷 수', exact: true })
          const cutRows = pose.locator('.mp-cuts article')
          await back.click()
          await expect(next).toHaveText('자세 열기')
          await showCuts()
          await expect(cuts).toHaveValue('1')
          await cuts.selectOption('2')
          await expect(cuts).toHaveValue('2')
          await next.click()
          await expect(cutRows).toHaveCount(2)
          await pose.getByText('틀 ▾', { exact: true }).click()
          await poseCuts.selectOption('1')
          await pose.getByRole('button', { name: '값으로 다시 만들기' }).click()
          await expect(cutRows).toHaveCount(1)

          const timer = await pose.getByRole('button', { name: '1번 시간 끌기' }).boundingBox()
          expect(timer).not.toBeNull()
          await page.mouse.move(timer!.x + timer!.width / 2, timer!.y + timer!.height / 2)
          await page.mouse.down()
          await page.mouse.move(timer!.x + timer!.width / 2 + 20, timer!.y + timer!.height / 2)
          await page.mouse.up()
          await expect(cutRows.first()).toContainText('잠금')
          await back.click()
          await showCuts()
          await expect(cuts).toHaveValue('1')
          await expect(cuts).toBeDisabled()
          await expect(page.getByText('그린 컷이 있어 자세 화면에서 바꿉니다', { exact: true })).toBeVisible()
          await next.click()
          await expect(cutRows).toHaveCount(1)
          await expect(cutRows.first()).toContainText('잠금')
        }
        await expect(pose.getByText(/계획 요청|컷 줄이기|걷기 알림/)).toHaveCount(0)
        await expect(pose.locator('.mp-images img').first()).toBeVisible({ timeout: 30_000 })
        await pose.getByText('▶ 원래 속도').click()
        await pose.locator('button.primary').click()
        await expect(pose.getByRole('status')).toContainText('자세 정함', { timeout: 30_000 })
        const polish = page.locator('.motion-polish')
        if (camera === 'top-down') {
          // 자세만 정한 서 있기는 확정이 아니라 「그림 필요」이고, 그 칸에서 그림을 만들러 간다.
          await pose.getByRole('button', { name: '‹ 동작', exact: true }).click()
          const posed = page.locator('.ws-map [data-tab^="motion-"]')
          await expect(posed).toContainText('그림 필요')
          await posed.click()
          await expect(polish.locator('header')).toContainText('자세 정함 · 그림 전')
          await polish.getByRole('button', { name: /^다듬기 · 1컷/ }).first().click()
        } else await pose.getByRole('button', { name: '다듬기 · AI', exact: true }).click()
        await polish.getByRole('button', { name: /1컷 받기/ }).click({ timeout: 60_000 })
        const group = polish.getByRole('region', { name: '검토와 확정' })
        if (waiting) await expect(group).toContainText(waiting)
        else await expect(group).not.toContainText('방향 기다림')
        await group.getByRole('button', { name: '검토 요청 · AI', exact: true }).click()
        await expect(group).toContainText('그림 검토 ·', { timeout: 30_000 })
        const reason = group.getByRole('textbox', { name: '확정 까닭' })
        const confirm = group.locator('button.primary')
        await expect.poll(async () => await reason.isVisible() || await confirm.isEnabled()).toBe(true)
        if (await reason.isVisible()) {
          await expect(confirm).toBeDisabled()
          await reason.fill('사본의 자세와 바닥 위치를 확인했습니다.')
        }
        await expect(confirm).toBeEnabled()
        await confirm.click()
        await expect(polish.locator('header')).toContainText('1판 확정')
        expect(await planCalls()).toEqual([])
        const saved = await openAsset(fixture.library, assetId)
        expect(Object.keys(saved.meta.motions)).toEqual(['서 있기'])
        const stage = new StageStore<PixelDocument>(saved, motionStageId(saved.meta.motions['서 있기']))
        expect((await stage.readVersion(1)).document.frames).toHaveLength(1)
        await polish.getByRole('button', { name: '‹ 동작', exact: true }).click()
        const stand = page.locator(`.ws-map [data-tab="${stage.stageId}"]`)
        await expect(stand).toContainText('끝 · 1판')
        if (camera === 'side') {
          await page.locator('.ws-map [data-tab=new]').click()
          await page.getByRole('toolbar', { name: '도구 값과 보기' }).getByRole('button', { name: '서 있기', exact: true }).click()
          await expect(polish.locator('header')).toContainText('1판 확정')
          expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual(saved.meta.motions)
        }
      })
    } finally {
      await fixture.dispose()
    }
  })
}

test('B9 · 몸이 없으면 모형으로 가고 대기 틀이 없는 몸은 잠근다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('B9 몸 없음')
  try {
    const { asset } = await spirit(fixture.library.root, '서 있기 연습', 'biped')
    asset.meta.initialPose = 't'
    asset.meta.goal = 'stand'
    await saveAssetMeta(asset)
    const { asset: fish } = await createCharacter(fixture.library.root, {
      name: '물고기 연습', request: '물고기', gameId: null, partRig: 'custom', bodyPlan: { id: 'fish', version: 1 }, mannequin: true
    })
    const view = { azimuth: 90, elevation: 0 }
    const fit = initialFit({ template: 'fish', templateVersion: 1 }, view, blankImage(96, 96))
    const picture = guideImage(fit, fit.rest, 96, 96, { joints: false })
    const touch = new StageStore<PixelDocument>(fish, '04-touch')
    const document = pixelDocument(96, 96, colorsOf(picture), await fish.blobs.put(encodePng(picture), 'png'))
    await new StageStore<PixelDocument>(fish, '02-pixel').createDraft(document, 'human')
    await touch.createDraft(document, 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const target = { root: fixture.library.root, assetId: fish.meta.assetId, taskId: 'pose' as const }
    await openStage({ ...target, stageId: MANNEQUIN_STAGE })
    await preparePose(target, { kind: 'calculate' }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
    const ready = await readCharacterTasks(target)
    const task = ready.tasks.find(({ id }) => id === 'pose')
    expect(task?.confirmHash, task?.confirmWhy ?? '물고기 몸을 확정할 수 있어야 합니다.').toBeTruthy()
    const checks = ready.pose?.confirmReason?.checks
    await confirmPoseTask(target, { confirmHash: task!.confirmHash!, ...(checks && { note: { reason: '시험용 물고기 몸을 확인했습니다.', checks } }) })

    const fake = await prepareFakeAi(workDir(fixture))
    const app = await launchTaskApp(fixture.userData, fixture.library.root, fake.env, { agyDraw: false })
    try {
      const page = await openPage(app)
      await button(page, '서 있기 연습').click()
      await pixelReady(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('픽셀 손질 확정')
      await next.click()
      await expect(next).toHaveText('서 있기 만들기')
      await next.click()
      await expect(page.locator('.ws-map [data-tab=blocks]')).toHaveAttribute('aria-current', 'step')
      await expect(page.getByText('서 있기는 모형 자세로 그립니다. 모형, 관절, 부위를 먼저 확정해 주세요.')).toBeVisible()
      expect((await openAsset(fixture.library, asset.meta.assetId)).meta.motions).toEqual({})
      await button(page, '라이브러리').click()
      await button(page, '물고기 연습').click()
      await page.locator('.ws-map [data-tab=new]').click()
      const chip = page.getByRole('button', { name: '서 있기', exact: true })
      await expect(chip).toBeDisabled()
      await expect(chip).toHaveAttribute('title', '이 몸에는 대기 틀이 없습니다')
      expect((await openAsset(fixture.library, fish.meta.assetId)).meta.motions).toEqual({})
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
