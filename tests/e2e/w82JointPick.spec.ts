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
      await expect(picked).toHaveText('오른 고관절')
      const foot = await page.locator('.ed-point').evaluateAll(nodes =>
        nodes.map(n => n.getBoundingClientRect()).sort((a, b) => b.y - a.y)[0])
      await page.mouse.click(foot.x + foot.width / 2, foot.y + foot.height / 2)
      await expect(picked).toHaveText('오른발 끝')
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
      // At 24×, rounding the diagonal thickness handle to half cells misses its centre.
      const zoomBy = async (amount: number) => canvas.evaluate((node, n) => {
        for (let i = 0; i < Math.abs(n); i++) node.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, ctrlKey: true, deltaY: -Math.sign(n)
        }))
      }, amount)
      await button('울타리 원통').click()
      const overlay = page.locator('.ed-guide-overlay')
      const normal = Number(await overlay.getAttribute('width'))
      const steps = 24 - normal / 64
      await zoomBy(steps)
      await expect(overlay).toHaveAttribute('width', String(64 * 24))
      const big = (await overlay.boundingBox())!
      const area = (await page.locator('.ws-canvas-area').boundingBox())!
      const cx = big.x + (Math.floor((area.x + area.width / 2 - big.x) / 24) + .5) * 24
      const cy = big.y + (Math.floor((area.y + area.height / 2 - big.y) / 24) + .5) * 24
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      await page.mouse.move(cx + 24, cy + 24)
      await page.mouse.up()
      const handle = (await page.locator('.ed-guide-handle').last().boundingBox())!
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
      await page.mouse.down()
      await page.mouse.move(handle.x - 24, handle.y + 24)
      await page.mouse.up()
      await expect(page.locator('.ed-guide-line')).toHaveCount(1)
      await button('마지막 울타리 지우기').click()
      await zoomBy(-steps)
      await expect(overlay).toHaveAttribute('width', String(normal))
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
      await page.locator('.wa-pick-group', { hasText: '머리' }).click()
      await button('머리 · 보임').click()
      const arm = page.locator('.wa-pick-group', { hasText: '오른팔' })
      await arm.click()
      await page.locator('.wa-pick-row b', { hasText: '오른 아래팔' }).click()
      await button('울타리 원').click()
      await page.mouse.click(x(27), y(34))
      await arm.click()
      await expect(arm).toHaveAttribute('aria-expanded', 'false')
      await arm.click()
      await expect(picked).toHaveText('오른 아래팔')
      await expect(page.locator('.ed-guide-handle').first()).toBeVisible()
      await button('울타리 닫기').click()
      await page.locator('.ws-next').click()
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      await expect(page.locator('.ws-info')).toContainText('지금 부위: 오른 아래팔')
      await shot('Pose')
      const pose = (await canvas.boundingBox())!
      await page.mouse.click(pose.x + 27.5 * pose.width / 64, pose.y + 19.5 * pose.height / 64)
      await expect(page.locator('.ws-info')).not.toContainText('지금 부위: 머리')
      await page.keyboard.press('b')
      await expect(button('연필')).toHaveAttribute('aria-pressed', 'true')
      await button('지우개').click()
      await expect(button('지우개')).toHaveAttribute('aria-pressed', 'true')
      await shot('PosePaint')

      await openStage(page, /^관절/)
      await expect(page.locator('.ed-point').first()).toBeVisible()
      const joints = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '05-joints')
      const jointHash = async () => documentHash((await joints.readDraft()).document)
      const original = await jointHash()
      await page.mouse.move(point!.x + point!.width / 2, point!.y + point!.height / 2)
      await page.mouse.down()
      await page.mouse.move(foot.x + foot.width / 2, foot.y + foot.height / 2, { steps: 3 })
      await page.mouse.up()
      await expect.poll(jointHash).not.toBe(original)
      await expect(page.locator('.ed-joint-name')).toHaveText('오른 고관절')
      await page.mouse.click(foot.x + foot.width / 2, foot.y + foot.height / 2)
      await expect(picked).toHaveText('오른 고관절')
    })
  } finally {
    await fixture.dispose()
  }
})
