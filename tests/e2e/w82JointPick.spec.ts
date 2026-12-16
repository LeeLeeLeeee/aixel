import { expect, test } from '@playwright/test'
import { tallCopy } from './w81AssetFixture'
import { openStage } from './w82Tabs'
import { StageStore, documentHash } from '../../src/core/stage'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { join } from 'node:path'

test('W82 I6 관절과 부위 고르기 · 울타리 충돌과 자르기', async () => {
  const { fixture, assetId, open } = await tallCopy('W82 I6')
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '06-parts')
      const hash = async () => documentHash((await stage.readDraft()).document)
      const shot = async (name: string) => {
        await expect(page.locator('.ws-timeline')).toHaveCount(0)
        expect(await page.locator('.ws-bar-tools, .ws-palette, .ws-tools').evaluateAll(nodes =>
          nodes.filter(n => n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth).map(n => n.className))).toEqual([])
        if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, name + '.png') })
      }
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^관절/)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const picked = page.locator('.wa-pick-row[data-picked=true] b')
      const point = await page.locator('.ed-point').first().boundingBox()
      await page.mouse.click(point!.x + point!.width / 2, point!.y + point!.height / 2)
      await shot('JointPick')
      await expect(picked).toHaveCount(1)
      await button('부위').click()
      const canvas = page.locator('.ws-canvas-area canvas').first()
      await expect(page.locator('.wa-picks strong').first()).toContainText('부위')
      const box = (await canvas.boundingBox())!
      const x = (v: number) => box.x + (v + .5) * box.width / 64
      const y = (v: number) => box.y + (v + .5) * box.height / 64
      await page.mouse.click(x(27), y(19))
      await shot('PartPick')
      await expect(picked).toHaveText('머리')
      const before = await hash()
      for (const kind of ['원통', '원']) {
        await button('울타리 ' + kind).click()
        await page.mouse.move(x(23), y(15))
        await page.mouse.down()
        await page.mouse.move(x(32), y(24))
        await page.mouse.up()
        await expect(page.locator('.ed-guide-handle').first()).toBeVisible()
        await button('마지막 울타리 지우기').click()
        await expect(page.locator('.ed-guide-handle')).toHaveCount(0)
      }
      await button('울타리 사각형').click()
      await page.mouse.move(x(23), y(15))
      await page.mouse.down()
      await page.mouse.move(x(32), y(24))
      await page.mouse.up()
      await shot('PartFence')
      await page.locator('.ws-next').click()
      await expect(page.locator('.ed-msg-refused')).toContainText(/머리 · (다른 부위와 경계|손으로 고친)/)
      await shot('FenceConflict')
      expect(await hash()).toBe(before)
      await button('울타리 닫기').click()
      await page.locator('.wa-pick-group', { hasText: '몸통' }).click()
      await expect(picked).toHaveText('골반')
      await button('울타리 사각형').click()
      await button('가려진 픽셀까지').click()
      await page.mouse.move(x(21), y(38))
      await page.mouse.down()
      await page.mouse.move(x(27), y(43))
      await page.mouse.up()
      await page.locator('.ws-next').click()
      await expect.poll(hash).not.toEqual(before)
      await shot('FenceApplied')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(hash).toEqual(before)
      await openStage(page, /^자세$/)
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      await shot('Pose')
    })
  } finally {
    await fixture.dispose()
  }
})
