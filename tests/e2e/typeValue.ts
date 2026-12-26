import { expect, type Locator, type Page } from '@playwright/test'

/** W232: types into the number the screen shows (「… 직접 적기」); Enter saves it. */
export async function typeValue(page: Page | Locator, name: string, value: string | number): Promise<void> {
  await page.getByRole('button', { name: `${name} 직접 적기`, exact: true }).click()
  await typeOpen(page, value)
}

/** W232: the same from the keyboard: Enter on the handle opens its number. Enter saves and goes back to the handle. */
export async function typeOn(page: Page, handle: Locator, value: string | number): Promise<void> {
  await expect(handle).not.toHaveAttribute('aria-disabled', 'true')
  await handle.focus()
  await page.keyboard.press('Enter')
  await typeOpen(page, value)
}

async function typeOpen(page: Page | Locator, value: string | number): Promise<void> {
  const field = page.locator('input[type="number"]:focus')
  await field.fill(String(value))
  await field.press('Enter')
}
