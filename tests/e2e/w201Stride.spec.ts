import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintedWalk } from '../fixtures/paintedWalk'
import { requirePrereqs } from './prereqs'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'

requirePrereqs('python')

test('W201 바닥 눈금: 한 바퀴를 끌어 맞추고, 한 번에 되돌리고, 다시 열어도 남고, 그림이 바뀌면 다시 묻는다', async ({}, testInfo) => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W201')
  const { assetId } = await paintedWalk(fixture.library, join(fixture.library.root, '..'), '걷는 사람', 'humanoid', process.env.AIXEL_TEST_PYTHON!)
  await writeTestSettings(fixture.userData)
  const open = async (use: (page: Page) => Promise<void>): Promise<void> => {
    const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env,
      AIXEL_OPEN: JSON.stringify({ library: fixture.library.root, screen: 'motions', assetId, motion: '걷기' }) } })
    const page = await app.firstWindow()
    try {
      page.setDefaultTimeout(15_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '바닥 눈금', exact: true }).click()
      await use(page)
    } catch (error) {
      await page.screenshot({ path: testInfo.outputPath('stopped.png') })
      throw error
    } finally {
      await app.close()
    }
  }
  const says = (page: Page) => page.locator('.st-says')
  const cycle = (page: Page) => page.getByRole('slider', { name: '한 바퀴에 나아가는 거리' })
  const own = (page: Page) => page.getByRole('button', { name: '앱이 잰 거리로', exact: true })
  const still = '컷이 바뀔 때 발이 제자리에 있습니다 · 밀림 0px'
  const slips = '컷이 바뀔 때 발이 최대 3px 뒤로 밀립니다'

  try {
    await open(async (page) => {
      await expect(says(page)).toContainText(still)
      await expect(cycle(page)).toHaveAttribute('aria-valuenow', '24')
      await expect(page.locator('.st-send')).toHaveText('함께 보낼 거리 한 바퀴 24px')
      // The feet of cuts 1 and 4 stand but are too small to be found.
      await expect(page.locator('.ws-rows').locator('.st-none, .st-good')).toHaveText(['못 잼', '디딤', '0px', '못 잼', '디딤', '0px'])

      // Far enough to the left that every cut is at its least, 1px. The words follow the hand before it lets go.
      const pull = async (): Promise<void> => {
        const grip = (await cycle(page).boundingBox())!
        const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x - 150, y, { steps: 5 })
        await expect(says(page)).toContainText(slips)
        await expect(own(page)).toHaveCount(0)
        await page.mouse.up()
        await expect(own(page)).toBeVisible()
        await expect(page.locator('.st-send')).toHaveText('함께 보낼 거리 한 바퀴 6px')
      }
      await pull()
      const undo = page.getByRole('button', { name: /^되돌리기/ })
      await expect(page.getByText('발 맞추기를 저장했습니다')).toBeVisible()
      await undo.click()
      await expect(says(page)).toContainText(still)
      await expect(own(page)).toHaveCount(0)
      await expect(cycle(page)).toHaveAttribute('aria-valuenow', '24')
      await pull()
    })

    await open(async (page) => {
      await expect(says(page)).toContainText(slips)
      await expect(own(page)).toBeVisible()
      await expect(cycle(page)).toHaveAttribute('aria-valuenow', '6')

      await page.locator('.ed-art').click({ position: { x: 10, y: 10 } })
      await expect(says(page)).toContainText('그림이 바뀌었습니다 · 전에 맞춘 한 바퀴 6px')
      await expect(cycle(page)).toHaveAttribute('aria-valuenow', '24')
      await page.getByRole('button', { name: '그대로 쓰기', exact: true }).click()
      await expect(says(page)).toContainText(slips)
      await expect(own(page)).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})
