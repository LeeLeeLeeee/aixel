import { expect, type Page } from '@playwright/test'

/**
 * W66 (U6b): the new-asset form is a screen of its own. Opens it from the library list with 「새 에셋 만들기」; a screen
 * already open (a form coming back from 시작 모양 관리, a body plan or a render) is left as it is.
 */
export async function openNewAsset(page: Page): Promise<void> {
  const screen = page.locator('.new-screen')
  if (await screen.isVisible()) return
  await page.locator('.lib-new').click()
  await expect(screen).toBeVisible()
}
