import { expect, type Locator, type Page } from '@playwright/test'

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

/** W112: 그림에서 부품을 골라 그 값을 적는 칸(오른쪽 칸이나 손잡이 곁)을 엽니다. 마우스로 누르는 것과 같은 일을 키보드로 합니다. */
export async function openPart(page: Page, part: string): Promise<void> {
  await page.locator(`.new-stage [data-s="${part}"][tabindex="0"]`).first().focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.new-stage-panel, .new-beside').first()).toBeVisible()
}

/** 왼쪽 위 「픽셀 ▾」에서 그림 방식을, 「만드는 법 ▾」에서 이펙트를 만드는 법을 고릅니다. */
export async function pickMethod(page: Page, name: string, menu: '그림 방식' | '만드는 법' = '그림 방식'): Promise<void> {
  await page.getByRole('button', { name: menu, exact: true }).click()
  await page.getByRole('group', { name: menu }).getByRole('button', { name, exact: true }).click()
}

/** 왼쪽 아래 「시작할 그림」 칸을 엽니다. 다른 곳을 누르면 닫힙니다. */
export async function openStart(page: Page): Promise<void> {
  if (await page.locator('#new-start-menu').isVisible()) return
  await page.getByRole('button', { name: '시작할 그림 고르기' }).click()
  await expect(page.locator('#new-start-menu')).toBeVisible()
}

/** 오른쪽 칸의 단추. 그림 위에도 같은 이름의 고르기가 있을 수 있습니다. */
export const inPanel = (page: Page, name: string): Locator => page.locator('.new-stage-panel').getByRole('button', { name, exact: true })

/** 그림에서 부품을 고른 뒤 오른쪽 칸의 단추를 누릅니다. */
export async function pickIn(page: Page, part: string, name: string): Promise<void> {
  await openPart(page, part)
  await inPanel(page, name).click()
}

/** 몸 틀 띠의 「더 보기」에서 고릅니다. */
export async function pickOtherBody(page: Page, name: string): Promise<void> {
  const others = page.getByRole('group', { name: '몸 틀 선택' })
  if (!await others.isVisible()) await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '더 보기' }).click()
  await others.getByRole('button', { name, exact: true }).click()
}

/** 만들기 단추 옆 「▾」에서 시안을 그릴 AI를 고르고 닫습니다. */
export async function pickTool(page: Page, tool: string): Promise<void> {
  await page.locator('.new-go').getByRole('button', { name: 'AI와 모델 고르기' }).click()
  await page.locator('#new-tool').selectOption(tool)
  await page.keyboard.press('Escape')
}
