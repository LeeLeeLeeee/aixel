import { expect, type Page } from '@playwright/test'
import { currentStage, expectMotion, openStage } from './w82Tabs'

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
  if (name === '디자인 고르기') return expect(page.locator('[data-workspace-design]')).toBeVisible()
  if (name === '픽셀 손질') return expect(page.locator('[data-workspace-touch]')).toBeVisible()
  const pose = currentStage(page).filter({ hasText: /^자세$/ })
  const heading = page.getByRole('heading', { level: 1, name, exact: true })
  await expect(pose.or(heading)).toBeVisible()
  if (await heading.isVisible()) await expect(taskCard(page, name)).toHaveAttribute('aria-current', 'page')
}

export async function toTaskScreen(page: Page, name: TaskName): Promise<void> {
  const workspace = page.locator('.ws')
  await expect(workspace.or(page.locator('.task-strip')).first()).toBeVisible()
  if (await workspace.isVisible()) {
    const step = name === '디자인 고르기' ? '시안' : name === '픽셀 손질' ? '손질' : '자세'
    await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
    if (!(await currentStage(page).filter({ hasText: new RegExp(`^${step}$`) }).isVisible())) await openStage(page, new RegExp(`^${step}$`))
  } else {
    await taskCard(page, name).click()
  }
  await waitForTaskScreen(page, name)
}

export async function backToTaskScreen(page: Page, name: TaskName): Promise<void> {
  await page.getByRole('button', { name: returnName[name], exact: true }).click()
  await waitForTaskScreen(page, name)
}

export async function openTaskMotion(page: Page, motionName?: string): Promise<void> {
  const card = taskCard(page, '동작 만들기 · 선택')
  if (await card.isVisible()) await card.click()
  else if (await page.locator('.stage-title h1').isVisible()) {
    await page.getByRole('button', { name: '동작', exact: true }).click()
  } else {
    await openStage(page, /^동작$/)
  }
  await expect(currentStage(page)).toHaveText('동작')
  if (!motionName) return
  const menu = page.locator('.ws-crumb-menu').first()
  await menu.click()
  await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: motionName, exact: true }).click()
  await expectMotion(page, motionName)
}

export async function openTaskSend(page: Page, rowName = '기준 그림'): Promise<void> {
  await expect(page.locator('.ws').or(page.locator('.task-strip')).first()).toBeVisible()
  if (await page.locator('.task-strip').isVisible()) await taskCard(page, '게임에 보내기').click()
  else {
    if (!(await page.locator('[data-workspace-touch]').isVisible())) await toTaskScreen(page, '픽셀 손질')
    await openStage(page, /^보내기$/)
  }
  await expect(page.getByRole('heading', { level: 1, name: '게임에 보내기', exact: true })).toBeVisible()
  const plan = page.getByRole('table', { name: '보낼 판', exact: true })
  const row = plan.getByRole('button', { name: `${rowName} 비교 보기`, exact: true })
  await row.click()
  await expect(row).toHaveAttribute('aria-pressed', 'true')
}

/** Opens the explicit stage screen and optionally moves to another stage in its strip. */
export async function toStageScreen(page: Page, label?: string): Promise<void> {
  const title = page.locator('.stage-title h1')
  const view = page.getByRole('button', { name: '보기', exact: true })
  const task = page.locator('.task-screen')
  await expect(title.or(view).or(task).first()).toBeVisible()
  if (!(await title.isVisible())) {
    if (await page.locator('.ed-canvas-area').isVisible()) await toTaskScreen(page, '픽셀 손질')
    const summary = task.locator('summary', { hasText: '단계 화면으로 열기' })
    await expect(view.or(summary).first()).toBeVisible()
    if (await view.isVisible()) {
      await view.click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
    } else {
      const stageId = await task.getAttribute('data-stage')
      await summary.click()
      const stages = task.locator('.task-stages button')
      const here = task.locator(`.task-stages button[data-stage="${stageId}"]`)
      await ((await here.count()) ? here : stages.first()).click()
    }
  }
  await expect(title).toBeVisible()
  if (label && (await title.textContent()) !== label) {
    await page.locator(`.strip-box[title="${label}"]`).click()
    await expect(title).toHaveText(label)
  }
}
