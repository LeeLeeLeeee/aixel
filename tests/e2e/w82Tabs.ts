// W82 공통 틀: 둘째 줄 단계 탭(이름 아래 상태 글자)과, 단계가 7개 이상인 종류의 묶음 단추 메뉴.
import { expect, type Locator, type Page } from '@playwright/test'

/** The name of the tab of the stage shown now. */
export function currentStage(page: Page): Locator {
  return page.locator('.ws-tab[aria-current="step"] .ws-tab-name')
}

/** Opens a stage: its tab when it is in the strip, else from the 묶음 메뉴 (another group, 앞선 판, 동작 목록). */
export async function openStage(page: Page, name: string | RegExp): Promise<void> {
  const tab = page.locator('.ws-tabs .ws-tab').filter({ has: page.locator('.ws-tab-name', { hasText: name }) })
  if (await tab.count()) return tab.first().click()
  await page.locator('.ws-task').click()
  // The row's name is its second span (✓ · 이름 · 상태).
  await page.getByRole('menu', { name: '단계' }).getByRole('menuitem')
    .filter({ has: page.locator('span:nth-child(2)', { hasText: name }) }).first().click()
}

/** The status word under a step (끝 · 지금 · 남음): its tab when it is in the strip, else its row in the 묶음 메뉴. */
export async function expectStepStatus(page: Page, name: string, status: string): Promise<void> {
  await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
  const tab = page.locator('.ws-tabs .ws-tab').filter({ has: page.locator('.ws-tab-name', { hasText: name }) })
  if (await tab.count()) return expect(tab.first()).toContainText(status)
  await page.locator('.ws-task').click()
  await expect(page.getByRole('menu', { name: '단계' }).getByRole('menuitem').filter({ hasText: name }).first()).toContainText(status)
  await page.keyboard.press('Escape')
}

/** A motion is open (its cuts on the timeline): tab 「동작」, the path's first menu says its name. */
export async function expectMotion(page: Page, name: string, timeout?: number): Promise<void> {
  await expect(currentStage(page)).toHaveText('동작', { timeout })
  await expect(page.locator('.ws-crumb-menu').first()).toContainText(name, { timeout })
  await expect(page.locator('.ws-timeline')).toBeVisible({ timeout })
  // W87: 새 동작 자리도 시간표(원본 동작의 컷)가 있어, 만들 동작 이름 칸이 없는 것으로 가린다.
  await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout })
}

/** The place where a motion is made (첫 · 새 · 이어서): tab 「동작」 and its name to make (W87: the source's cuts on the timeline). */
export async function expectNewMotion(page: Page, timeout?: number): Promise<void> {
  await expect(currentStage(page)).toHaveText('동작', { timeout })
  // W87: 새 동작 자리는 옛 동작 고르기를 옮겨 왔다(둘째 줄 보폭 · 빠르기 · 컷 수 · 이름, 시간표는 원본 동작의 컷).
  // 멈춘 동작을 이어 만드는 자리는 처음 설정 그대로라 이름 칸 없이 「○○ 이어서 만들기」.
  await expect(page.getByRole('textbox', { name: '만들 동작 이름' }).or(page.locator('.ws-next', { hasText: '이어서 만들기' }))).toBeVisible({ timeout })
}
