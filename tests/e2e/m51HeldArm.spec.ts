import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tallCopy } from './w81AssetFixture'
import { expectNewMotion } from './w82Tabs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python', 'onboarding')

test.skip(!process.env.AIXEL_TEST_PYTHON, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('M51 동작 고르기에서 들고 있는 팔을 고르면 캐릭터에 남고 화면은 움직이지 않는다', async () => {
  test.setTimeout(300_000)
  const { fixture, assetId, open } = await tallCopy('든 팔 시험')
  try {
    const metaPath = join(fixture.library.root, 'assets', assetId, 'meta.json')
    const meta = async () => JSON.parse(await readFile(metaPath, 'utf8'))
    await writeFile(metaPath, JSON.stringify({ ...await meta(), heldArm: 'none' }))
    await open(async (page) => {
      const build = page.locator('.ws-next')
      const preview = page.locator('.ms-guide-canvas')
      const menu = page.getByRole('menu', { name: '동작' })
      const openMenu = () => page.locator('.ws-crumb-menu').first().click()
      const arm = (name: string) => menu.getByRole('menuitemcheckbox', { name: `잡는 팔 · ${name}`, exact: true })
      const asset = page.getByRole('button', { name: '톨', exact: true })
      const openMotion = async () => {
        await asset.click()
        await expectNewMotion(page)
      }
      await openMotion()
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(build).toHaveText('계획 요청 · AI')
        await expect(preview).toBeVisible()
        const before = [await build.boundingBox(), await preview.boundingBox()]
        await openMenu()
        await expect(arm('없음')).toHaveAttribute('aria-checked', width === 900 ? 'true' : 'false')
        if (width === 1440) await expect(arm('오른팔')).toHaveAttribute('aria-checked', 'true')
        const pick = width === 900 ? '오른팔' : '왼팔'
        await arm(pick).click()
        await expect.poll(async () => (await meta()).heldArm).toBe(width === 900 ? 'right' : 'left')
        await expect(preview).toBeVisible()
        await expect.poll(async () => [await build.boundingBox(), await preview.boundingBox()]).toEqual(before)
        await openMenu()
        await expect(arm(pick)).toHaveAttribute('aria-checked', 'true')
        await page.keyboard.press('Escape')
        if (width === 900) {
          await page.getByRole('button', { name: '라이브러리', exact: true }).click()
          await openMotion()
        }
      }
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'm51-held-arm.png') })
    })
  } finally {
    await fixture.dispose()
  }
})
