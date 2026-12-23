// W82 공통 틀: 둘째 줄 단계 탭(이름 아래 상태 글자)과, 단계가 7개 이상인 종류의 묶음 단추 메뉴.
import { expect, type Locator, type Page } from '@playwright/test'

/** The name of the tab of the stage shown now. */
export function currentStage(page: Page): Locator {
  return page.locator('.ws-tab[aria-current="step"] .ws-tab-name')
}

/** Opens a stage: its tab when it is in the strip, else from the 묶음 메뉴 (another group, 앞선 판, 동작 목록). */
export async function openStage(page: Page, name: string | RegExp): Promise<void> {
  await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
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

// 새 동작에는 이름 입력란이, 이어 만들기에는 잠긴 자동 정리 설정이 있다.
const making = (page: Page): Locator => page.getByRole('textbox', { name: '만들 동작 이름', exact: true })
  .or(page.getByTitle('처음 만들 때의 설정 그대로', { exact: true }))

/** A motion is open (its cuts on the timeline): tab 「동작」, the path's first menu says its name. */
/** `timeline: false`: a motion with no cuts yet has no timeline. */
export async function expectMotion(page: Page, name: string, timeout?: number, { timeline = true } = {}): Promise<void> {
  await expect(currentStage(page)).toBeVisible({ timeout })
  await expect(currentStage(page)).toHaveText(await page.locator('.ws-map').count() ? name : '동작', { timeout })
  await expect(page.locator('.ws-crumb-menu').first()).toContainText(name, { timeout })
  if (timeline) await expect(page.locator('.ws-timeline')).toBeVisible({ timeout })
  await expect(making(page)).toHaveCount(0, { timeout })
}

// 새 동작의 기본 경로는 자세 사본이다. 부위를 돌려 만드는 시험에서만 동작 메뉴로 전환한다.
export async function openSheetSource(page: Page, timeout?: number): Promise<void> {
  const pose = page.getByRole('textbox', { name: '자세 요청', exact: true })
  await expect(making(page).or(pose)).toBeVisible({ timeout })
  if (!await pose.isVisible()) return
  await page.locator('.ws-crumb-menu').first().click()
  await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '부위를 돌려 만들기(예전 방식)', exact: true }).click()
  await expect(making(page)).toBeVisible({ timeout })
}

/** The place where a motion is made (첫 · 새 · 이어서): tab 「동작」 and its name to make (W87: the source's cuts on the timeline). */
export async function expectNewMotion(page: Page, timeout?: number): Promise<void> {
  await expect(currentStage(page)).toBeVisible({ timeout })
  if (await page.locator('.ws-map').count()) await expect(page.locator('.ws-map [aria-label="동작"] [aria-current="step"]')).toBeVisible({ timeout })
  else await expect(currentStage(page)).toHaveText('동작', { timeout })
  await openSheetSource(page, timeout)
  await expect(making(page)).toBeVisible({ timeout })
}
