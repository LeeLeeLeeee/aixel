import { expect, type Page } from '@playwright/test'

type TaskName = '디자인 고르기' | '픽셀 손질' | '자세 확인'
type TaskCardName = TaskName | '동작 만들기 · 선택' | '게임에 보내기'
const returnName: Record<TaskName, string> = {
  '디자인 고르기': '디자인 고르기로 돌아가기',
  '픽셀 손질': '픽셀 손질로 돌아가기',
  '자세 확인': '자세 확인으로 돌아가기'
}

function taskCard(page: Page, name: TaskCardName) {
  return page.getByRole('navigation', { name: '하는 일', exact: true })
    .getByRole('button').filter({ has: page.locator('.task-card-name', { hasText: new RegExp(`^${name}(?: · 보는 중)?$`) }) })
}

export async function waitForTaskScreen(page: Page, name: TaskName): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible()
  await expect(taskCard(page, name)).toHaveAttribute('aria-current', 'page')
}

export async function toTaskScreen(page: Page, name: TaskName): Promise<void> {
  await taskCard(page, name).click()
  await waitForTaskScreen(page, name)
}

export async function backToTaskScreen(page: Page, name: TaskName): Promise<void> {
  await page.getByRole('button', { name: returnName[name], exact: true }).click()
  await waitForTaskScreen(page, name)
}

export async function openTaskMotion(page: Page, motionName?: string): Promise<void> {
  const card = taskCard(page, '동작 만들기 · 선택')
  await card.click()
  await expect(card).toHaveAttribute('aria-current', 'page')
  const list = page.getByRole('navigation', { name: '동작 목록', exact: true })
  await expect(list).toBeVisible()
  if (!motionName) return
  const name = motionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const motion = list.getByRole('button', { name: new RegExp(`^${name}(?: · |$)`) })
  await motion.click()
  await expect(motion).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`^${name}(?: \\d+판)?$`) })).toBeVisible()
}

export async function openTaskSend(page: Page, rowName = '기준 그림'): Promise<void> {
  const card = taskCard(page, '게임에 보내기')
  await card.click()
  await expect(page.getByRole('heading', { level: 1, name: '게임에 보내기', exact: true })).toBeVisible()
  await expect(card).toHaveAttribute('aria-current', 'page')
  const plan = page.getByRole('table', { name: '보낼 판', exact: true })
  const row = plan.getByRole('button', { name: `${rowName} 비교 보기`, exact: true })
  await row.click()
  await expect(row).toHaveAttribute('aria-pressed', 'true')
}

/**
 * W74: a character's 디자인 고르기 and 픽셀 손질 open on the task screen. Checks of the stage screens go there the way a
 * person does: 「더 보기 · 단계 화면으로 열기」 and the stage's button; from there on the stage screen stays one (strip,
 * editor). `label`: the stage to end on (its strip name, 「픽셀」); without it, the stage the address already holds.
 */
export async function toStageScreen(page: Page, label?: string): Promise<void> {
  const task = page.locator('.task-screen')
  const title = page.locator('.stage-title h1')
  const view = page.getByRole('button', { name: '보기', exact: true })
  await expect(task.or(title).or(view).first()).toBeVisible()
  if (!(await task.count()) && !(await title.count())) {
    await view.click()
    await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
    await expect(title).toBeVisible()
  }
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
