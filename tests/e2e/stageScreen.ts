import { expect, type Page } from '@playwright/test'

/**
 * W74: a character's 디자인 고르기 and 픽셀 손질 open on the task screen. Checks of the stage screens go there the way a
 * person does: 「더 보기 · 단계 화면으로 열기」 and the stage's button; from there on the stage screen stays one (strip,
 * editor). `label`: the stage to end on (its strip name, 「픽셀」); without it, the stage the address already holds.
 */
export async function toStageScreen(page: Page, label?: string): Promise<void> {
  const task = page.locator('.task-screen')
  const title = page.locator('.stage-title h1')
  await expect(task.or(title).first()).toBeVisible()
  // A stage screen the address opened (자세 확인, other kinds): its strip leads by address, so a task stage turns
  // into the task screen there.
  if (label && !(await task.count()) && (await title.textContent()) !== label) {
    await page.locator(`.strip-box[title="${label}"]`).click()
    await expect(task.or(title.getByText(label, { exact: true })).first()).toBeVisible()
  }
  if (await task.count()) {
    const stageId = await task.getAttribute('data-stage')
    await task.locator('summary', { hasText: '단계 화면으로 열기' }).click()
    const stages = task.locator('.task-stages button')
    const here = label ? stages.filter({ hasText: new RegExp(`^${label} 단계 화면$`) }) : task.locator(`.task-stages button[data-stage="${stageId}"]`)
    await ((await here.count()) ? here : stages.first()).click()
  }
  await expect(title).toBeVisible()
  if (label && (await title.textContent()) !== label) await page.locator(`.strip-box[title="${label}"]`).click()
  if (label) await expect(title).toHaveText(label)
}
