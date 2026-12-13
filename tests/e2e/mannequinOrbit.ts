import type { Page } from '@playwright/test'

export const DRAG_ORBIT = { azimuth: 315, elevation: 15 }

/** The diagonal used by the 3D handle tests to keep all three axes on screen. */
export async function orbitForHandles(page: Page): Promise<void> {
  await page.getByRole('button', { name: '앞', exact: true }).click()
  const box = await page.getByLabel('3D 모형 보기').boundingBox()
  if (!box) throw new Error('3D 보기가 없습니다')
  const x = Math.round(box.x + box.width * 0.1)
  const y = Math.round(box.y + box.height * 0.15)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + (360 - DRAG_ORBIT.azimuth) * 2, y + DRAG_ORBIT.elevation * 2)
  await page.mouse.up()
}
