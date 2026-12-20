import { expect, test } from '@playwright/test'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { motionStageId } from '../../src/core/stages/motions'
import { tallCopy } from './w81AssetFixture'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, pixelReady, spirit, workDir } from './w74Tasks'

for (const { camera, base, waiting } of [
  { camera: 'side', base: 'e', waiting: '' },
  { camera: 'top-down', base: 's', waiting: 'e · n 방향 기다림' },
  { camera: 'quarter', base: 'se', waiting: 'ne 방향 기다림' }
] as const) {
  test(`B9 · ${camera} · 서 있기 한 컷 확정`, async () => {
    const { fixture, assetId, open } = await tallCopy(`B9 ${camera}`)
    try {
      const asset = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(asset)
      await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera, view: camera === 'side' ? 'side' : 'top' } })
      asset.meta.initialPose = 't'
      asset.meta.directionSet = camera === 'side' ? undefined : camera
      asset.meta.directionParts = []
      await saveAssetMeta(asset)
      await open(async page => {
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
          await next.click()
        } else {
          await step.click()
        }
        await expect(page.getByLabel('동작 이름', { exact: true })).toHaveValue('서 있기')
        await expect(next).toHaveText('자세 만들기')
        await page.getByText('틀 ▾', { exact: true }).click()
        await expect(cuts).toHaveValue('1')
        expect(await cuts.locator('option').allTextContents()).toEqual(['1컷', '2컷', '4컷'])
        await next.click()
        const pose = page.locator('.motion-pose')
        await expect(pose).toContainText('서 있기 / 자세')
        await expect(pose.locator('nav > button').first()).toHaveText(new RegExp(`^${base} ·`))
        await expect(pose.locator('.mp-cuts article')).toHaveCount(1)
        await expect(pose.getByText(/계획 요청|컷 줄이기|걷기 알림/)).toHaveCount(0)
        await expect(pose.locator('.mp-images img').first()).toBeVisible({ timeout: 30_000 })
        await pose.getByText('▶ 원래 속도').click()
        await pose.locator('button.primary').click()
        await expect(pose.getByRole('status')).toContainText('키 확정', { timeout: 30_000 })
        await pose.getByRole('button', { name: '다듬기 · AI', exact: true }).click()
        const polish = page.locator('.motion-polish')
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
        const saved = await openAsset(fixture.library, assetId)
        expect(Object.keys(saved.meta.motions)).toEqual(['서 있기'])
        const stage = new StageStore<PixelDocument>(saved, motionStageId(saved.meta.motions['서 있기']))
        expect((await stage.readVersion(1)).document.frames).toHaveLength(1)
        await polish.getByRole('button', { name: '‹ 동작', exact: true }).click()
        const stand = page.locator(`.ws-map [data-tab="${stage.stageId}"]`)
        await expect(stand).toContainText('끝 · 1판')
        if (camera === 'side') {
          await page.locator('.ws-map [data-tab=new]').click()
          await page.getByRole('button', { name: '서 있기', exact: true }).click()
          await expect(polish.locator('header')).toContainText('1판 확정')
          expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual(saved.meta.motions)
        }
      })
    } finally {
      await fixture.dispose()
    }
  })
}

test('B9 · 몸이 없으면 서 있기에서 모형으로 간다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('B9 몸 없음')
  try {
    const { asset } = await spirit(fixture.library.root, '서 있기 연습', 'biped')
    asset.meta.initialPose = 't'
    asset.meta.goal = 'stand'
    await saveAssetMeta(asset)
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
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
