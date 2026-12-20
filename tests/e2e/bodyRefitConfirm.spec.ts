import { expect, test } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { confirmPoseTask, preparePose } from '../../src/core/stages/poseTaskWork'
import { versionRef } from '../../src/core/stages/state'
import type { CharacterTaskTarget } from '../../src/shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { tallCopy } from './w81AssetFixture'
import { currentStage, openStage } from './w82Tabs'

test('몸을 처음부터 다시 맞추고 새 손질 판에 연결해 확정한다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('몸 다시 맞추기 확정')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const target: CharacterTaskTarget = { root: asset.lib.root, assetId, taskId: 'pose' }
    // The onboarding copy predates the stored starting cut used by the refit preview.
    const options = { pythonPath: process.env.AIXEL_TEST_PYTHON }
    await preparePose(target, { kind: 'calculate', newCut: true }, options)
    const { pose } = await readCharacterTasks(target)
    if (pose?.recut) {
      await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: pose.recut.sourceHash } }, options)
    }
    const ready = await readCharacterTasks(target)
    const task = ready.tasks.find(({ id }) => id === 'pose')
    expect(task?.confirmHash, task?.confirmWhy ?? '시험용 몸을 확정할 수 있어야 합니다.').toBeTruthy()
    const checks = ready.pose?.confirmReason?.checks
    await confirmPoseTask(target, {
      confirmHash: task!.confirmHash!,
      ...(checks && { note: { reason: '시험용 몸을 확인했습니다.', checks } })
    })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const stages = [MANNEQUIN_STAGE, '05-joints', '06-parts'].map((id) => new StageStore<PixelDocument>(asset, id))
    const versions = () => Promise.all(stages.map((stage) => stage.latestVersion()))
    const previous = await versions()
    const touchVersion = (await touch.latestVersion())!.version + 1
    const touchHash = documentHash((await touch.readDraft()).document)

    await open(async (page) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const next = page.locator('.ws-next')
      await button('톨').first().click()
      await openStage(page, /^손질$/)
      await button('직접 칠하기').click()
      await button('연필').first().click()
      const hit = page.locator('.ed-hit').first()
      const rect = (await hit.boundingBox())!
      await hit.click({ position: { x: rect.width * 27.5 / 64, y: rect.height * 20.5 / 64 } })
      await expect.poll(async () => documentHash((await touch.readDraft()).document)).not.toBe(touchHash)
      await button('픽셀 손질로 돌아가기').click()
      await next.and(button('픽셀 손질 확정')).click()
      await expect.poll(async () => (await touch.latestVersion())?.version).toBe(touchVersion)

      await openStage(page, /^관절$/)
      await button('몸 다시 맞추기').click()
      const dialog = page.getByRole('dialog', { name: '몸 다시 맞추기' })
      await dialog.getByRole('button', { name: '처음부터 다시', exact: true }).click()
      await dialog.getByRole('button', { name: '모형부터 다시', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await openStage(page, /^모형$/)
      await page.locator('.ws-crumb-menu').filter({ hasText: '모형' }).click()
      await page.getByRole('menuitem', { name: '처음 모형 그대로 쓰기', exact: true }).click()
      await expect(currentStage(page)).toHaveText('관절')
      await expect(page.locator('.ws-state')).toHaveText('관절과 부위 계산됨', { timeout: 45_000 })
      expect((await versions()).map((version) => version?.version)).toEqual(previous.map((version) => version?.version))

      await expect(next).toHaveText('부위로')
      await next.click()
      await expect(currentStage(page)).toHaveText('부위')
      const confirm = next.and(button('몸 확인하고 확정'))
      await confirm.click()
      const reason = page.getByRole('textbox', { name: '확정 까닭' })
      await expect(reason.or(page.locator('.ws-state').filter({ hasText: /^자세 확정/ }))).toBeVisible()
      if (await reason.isVisible()) {
        await reason.fill('새 손질 판의 모형과 관절, 부위를 확인했습니다.')
        await confirm.click()
      }
      await expect.poll(async () => (await versions()).map((version) => version?.version)).toEqual(previous.map((version) => version!.version + 1))
      const [model, joints, parts] = await versions()
      const touchRef = versionRef(asset, (await touch.latestVersion())!)
      expect(model!.inputs).toEqual([touchRef])
      expect(joints!.inputs).toEqual([touchRef, versionRef(asset, model!)])
      expect(parts!.inputs).toEqual([versionRef(asset, joints!)])
    })
  } finally {
    await fixture.dispose()
  }
})
