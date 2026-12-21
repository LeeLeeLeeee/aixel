import { expect, test } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { actPixelTask, confirmPixelTask } from '../../src/core/stages/taskCleanup'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { encodePng, setPixel } from '../../src/core/png'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { registerBuiltinMethods } from '../../src/core/methods'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { setGoal } from '../../src/core/stages/motionPick'
import { prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, pictureTools, pixelReady, pythonPath, RED, spirit, touchWorkspace } from './w74Tasks'
import { prepareRefitCopy } from './refitFixture'
import { tallCopy } from './w81AssetFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python', 'onboarding')

test.skip(!pythonPath, 'AIXEL_TEST_PYTHON is required for pixel cleanup')

for (const [goal, action] of [['move', '모형 맞추기'], ['stand', '게임에 보내기']] as const) {
  test(`S07a 기준 확정 후 ${action}를 누를 때까지 손질에 머문다`, async () => {
    test.setTimeout(90_000)
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture(`B5-${goal}`)
    try {
      const { asset, target } = await spirit(fixture.library.root)
      await setGoal(target('04-touch'), goal)
      const app = await launchTaskApp(fixture.userData, fixture.library.root)
      try {
        const page = await openPage(app)
        await button(page, '정령').click()
        await pixelReady(page)
        const next = page.locator('.ws-next')
        await expect(next).toHaveText('픽셀 손질 확정')
        await next.click()
        await expect(touchWorkspace(page)).toBeVisible()
        await expect(page.locator('.ws-state')).toHaveText('확정 1판')
        await expect(page.getByRole('region', { name: '정리 후보 검토' })).toBeHidden()
        await expect(next).toHaveText(action)
        const touch = new StageStore<PixelDocument>(asset, '04-touch')
        expect((await touch.latestVersion())?.version).toBe(1)
        await expect(pictureTools(page).getByRole('button', { name: '끔', exact: true })).toHaveAttribute('aria-pressed', 'true')
        if (goal === 'move') {
          await button(page, '모형 없이 동작 추가').click()
          await expect(page.locator('[data-tab=blocks][aria-current=step]')).toBeVisible()
          await expect(page.getByText('동작 자세를 만들려면 먼저 모형을 맞춰 주세요.')).toBeVisible()
          await page.locator('.ws-map [data-tab=touch]').click()
          await expect(next).toHaveText(action)
          await next.click()
          await expect(page.locator('[data-tab=blocks][aria-current=step]')).toBeVisible()
        } else {
          await next.click()
          const send = page.getByRole('region', { name: '게임에 보내기', exact: true })
          const items = send.getByRole('region', { name: '보낼 것', exact: true })
          await expect(items.getByRole('button', { name: '기준 그림 · 1판 · 1컷', exact: true })).toBeVisible()
        }
      } finally {
        await app.close()
      }
    } finally {
      await fixture.dispose()
    }
  })
}

test('S07b 이전 기준의 다섯 픽셀을 표시하고 몸 미리보기를 닫으면 이전 판을 유지한다', async () => {
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('B5-refit')
  try {
    const { asset, image, target } = await spirit(fixture.library.root, '돌쇠 사본', 'biped')
    const assetTarget = target('04-touch')
    await setGoal(assetTarget, 'move')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const pixelTask = { ...assetTarget, taskId: 'pixel' } as const
    const read = () => readCharacterTasks(assetTarget)
    const confirm = async () => {
      const hash = (await read()).tasks.find(({ id }) => id === 'pixel')?.confirmHash
      if (!hash) throw new Error('확정할 손질 그림 없음')
      return confirmPixelTask(pixelTask, { confirmHash: hash })
    }
    await actPixelTask(pixelTask, { kind: 'prepare' }, { pythonPath })
    await confirm()
    const old = versionRef(asset, await touch.readVersion(1))
    await preparePose({ ...assetTarget, taskId: 'pose' }, { kind: 'model' })
    await model.commitVersion('human', [old])
    const oldModel = await model.readDraft()
    for (let x = 14; x < 19; x++) setPixel(image, x, 18, RED)
    const finalHash = (await read()).pixel!.finalHash
    await actPixelTask(pixelTask, { kind: 'edit', finalHash }, { pythonPath })
    const draft = await touch.readDraft()
    const second = pixelDocument(48, 48, draft.document.palette, await asset.blobs.put(encodePng(image), 'png'))
    await touch.replaceDraft(second, 'human', draft.origin ?? { inputs: [old], startedFrom: old }, draft)
    await confirm()
    expect((await read()).pose?.upstream?.used).toEqual(old)

    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '돌쇠 사본').click()
      await page.locator('.ws-map [data-tab=touch]').click()
      await expect(page.locator('.ws-state')).toHaveText('확정 2판 · 1판보다 5픽셀 바뀜')
      await expect(page.locator('.ws-next')).toHaveText('동작 추가')
      const blocks = page.locator('.ws-map [data-tab=blocks]')
      await expect(blocks).toHaveAttribute('data-status', '끝')
      await expect(blocks).toHaveText('모형끝')
      await expect(blocks.getByRole('img')).toBeVisible()
      const tools = pictureTools(page)
      await expect(tools.getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(tools.getByRole('button', { name: '견줄 그림 · 기준 그림 · 1판', exact: true })).toBeVisible()
      await expect(page.locator('.dw-touch-canvas .pic-cell-marks').first()).toBeVisible()
      await page.keyboard.press('c')
      await expect(tools.getByRole('button', { name: '겹쳐 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await button(page, '몸 다시 맞추기').click()
      const refit = page.getByRole('dialog', { name: '몸 다시 맞추기' })
      await expect(refit.getByRole('img', { name: '새 기준에 맞춘 몸' })).toBeVisible()
      await page.keyboard.press('c')
      await refit.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(tools.getByRole('button', { name: '겹쳐 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(touchWorkspace(page)).toBeVisible()
      expect(await touch.listVersions()).toEqual([1, 2])
      expect(await model.listVersions()).toEqual([1])
      expect(await model.readDraft()).toEqual(oldModel)
      expect((await model.readVersion(1)).inputs).toEqual([old])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('S07c 새 손질을 확정한 뒤 몸 화면에서 이전 판을 선택할 수 있다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('B5 몸 선택')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const target = { root: fixture.library.root, assetId, taskId: 'pose' } as const
    await prepareRefitCopy(target)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const latest = await touch.latestVersion()
    if (!latest) throw new Error('톨의 손질 확정판이 없습니다')
    const ref = versionRef(asset, latest)
    const before = await touch.readDraft()
    const document = { ...before.document, palette: [...before.document.palette, '#123456'] }
    await touch.replaceDraft(document, 'human', before.origin ?? { inputs: [ref], startedFrom: ref }, before)
    await touch.commitVersion('human')
    expect((await readCharacterTasks(target)).pose?.upstream?.asking).toBe(true)

    await open(async (page) => {
      await button(page, '톨').first().click()
      await openStage(page, /^관절$/)
      await expect(currentStage(page)).toHaveText('관절')
      await button(page, '몸 다시 맞추기').click()
      for (const label of ['새 판 쓰기 · 편집 유지', '이전 판 그대로', '처음부터 다시']) {
        await expect(button(page, label).first()).toBeVisible()
      }
      await button(page, '이전 판 그대로').first().click()
      await expect(button(page, '새 판 쓰기 · 편집 유지').first()).toBeHidden()
      await expect(page.getByText(`픽셀 손질 ${ref.version}판 기준 · 최신 아님`, { exact: true }).first()).toBeVisible()
      expect((await readCharacterTasks(target)).pose?.upstream).toMatchObject({ used: ref, asking: false })
    })
  } finally {
    await fixture.dispose()
  }
})
