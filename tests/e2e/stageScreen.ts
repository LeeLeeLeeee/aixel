import { expect, type Page } from '@playwright/test'
import { openSheetSource, currentStage, expectMotion, openStage } from './w82Tabs'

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
  const pose = page.getByRole('button', { name: '숨긴 부위 모두 보이기', exact: true })
  const heading = page.getByRole('heading', { level: 1, name, exact: true })
  await expect(pose.or(heading).first()).toBeVisible()
  if (await pose.isVisible()) return
  if (await heading.isVisible()) await expect(taskCard(page, name)).toHaveAttribute('aria-current', 'page')
}

export async function toTaskScreen(page: Page, name: TaskName): Promise<void> {
  const workspace = page.locator('.ws')
  await expect(workspace.or(page.locator('.task-strip')).first()).toBeVisible()
  if (await workspace.isVisible()) {
    const step = name === '디자인 고르기' ? '시안' : name === '픽셀 손질' ? '손질' : await page.locator('.ws-map').count() ? '부위' : '자세'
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
  const stageTitle = page.locator('.stage-title h1')
  await expect(card.or(stageTitle).or(page.locator('.ws-tab, .ws-task').first()).first()).toBeVisible()
  if (await page.locator('.ws-map').count()) {
    const choices = page.locator('.ws-map [aria-label="동작"] .ws-tab[data-locked="false"]')
    await (motionName ? choices.filter({ has: page.locator('.ws-tab-name', { hasText: motionName }) }) : choices).first().click()
    if (motionName) await expectMotion(page, motionName)
    else await expect(page.locator('.ws-map [aria-label="동작"] [aria-current]')).toBeVisible()
    return
  }
  if (await card.isVisible()) await card.click()
  else if (await stageTitle.isVisible()) {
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

/**
 * W99 k4: a 기본 동작 is planned by the AI first (「계획 요청」); the former build from the 모형's own poses stays in the
 * 「동작 ▾」 menu. Tests that only need a built motion take it there.
 */
export async function makeFromModel(page: Page): Promise<void> {
  await openSheetSource(page)
  await page.locator('.ws-crumb-menu').first().click()
  await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '모형 자세 그대로 만들기(예전 방식)', exact: true }).click()
}

/** W99 k4: 「계획 요청」 → the plan as it came → 「그림 만들기」 → 「받기」: the motion's first drawn cuts. */
export async function planAndDraw(page: Page, name: string): Promise<void> {
  await openSheetSource(page)
  const next = page.locator('.ws-next')
  await expect(next).toHaveText('계획 요청 · AI')
  await next.click()
  await expect(page.locator('.ws-crumb-menu').first()).toContainText(name, { timeout: 60_000 })
  await expect(page.locator('.ws-state')).toHaveText(/^계획 확인 · /, { timeout: 60_000 })
  await expect(next).toHaveText('그림 만들기 · AI')
  await next.click()
  await expect(next).toHaveText('받기', { timeout: 90_000 })
  await next.click()
  await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
}

export async function buildMotionSource(page: Page, clip: string): Promise<void> {
  await openSheetSource(page)
  await page.locator('.ws-crumb-menu').first().click()
  const source = new RegExp(`^(새 동작|내 동작) · ${clip}( · |$)`)
  await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: source }).first().click()
  await page.getByRole('textbox', { name: '만들 동작 이름' }).fill(clip)
  const cleanup = page.getByRole('button', { name: /^✓?자동 정리$/ })
  if (await cleanup.getAttribute('aria-pressed') === 'true') await cleanup.click()
  const next = page.locator('.ws-next')
  await expect(next).toHaveText(new RegExp(`^(계획 요청|${clip} 만들기) · AI$`))
  if (await next.innerText() === '계획 요청 · AI') await makeFromModel(page)
  else await next.click()
  await expectMotion(page, clip, 180_000, { timeline: false })
}

export async function reviewBuiltMotion(page: Page, name: string): Promise<string | null> {
  const next = page.locator('.ws-next')
  const take = next.and(page.getByRole('button', { name: '받기', exact: true }))
  // W89 a1: a failed or stopped drawing is said 「실행 실패」/「그만둠」 with 「다시 요청」.
  await expect(next).toHaveText(/^검토 요청 · AI$|^동작 만들기( · AI)?$|^받기$|^이어서 만들기 · |^다시 요청$/, { timeout: 60_000 })
  if (/^동작 만들기( · AI)?$/.test(await next.innerText())) {
    await next.click()
    await expect(next).toHaveText(/^검토 요청 · AI$|^받기$|^이어서 만들기 · |^다시 요청$/, { timeout: 90_000 })
  }
  if (await take.isVisible()) {
    await take.click({ timeout: 30_000 })
    await expect(next).toHaveText(/^검토 요청 · AI$|^이어서 만들기 · |^다시 요청$/, { timeout: 30_000 })
  }
  if (/^(?:이어서 만들기|다시 요청)/.test(await next.innerText())) return page.locator('.ws-state').innerText()
  await expect(page.locator('.ws-timeline')).toBeVisible()
  await next.click()
  const confirm = page.getByRole('button', { name: `${name} 확정`, exact: true })
  const blocked = page.getByRole('button', { name: '막힌 곳 보기', exact: true })
  await expect(confirm.or(blocked)).toBeVisible({ timeout: 90_000 })
  if (await blocked.isVisible()) return page.locator('.ws-state').innerText()
  await confirm.click()
  await expect(next).toHaveText('게임에 보내기', { timeout: 30_000 })
  return null
}

export async function sendBuiltMotion(page: Page): Promise<void> {
  if (!(await page.locator('.ws-map').count())) {
    await page.locator('.ws-next').click()
    const dialog = page.getByRole('dialog', { name: '확인 칸' })
    await dialog.getByRole('button', { name: '보내기', exact: true }).click()
    await expect(dialog).toContainText(/\d+번째 묶음/)
    await dialog.getByRole('button', { name: '닫기', exact: true }).click()
    return
  }
  const label = (await currentStage(page).textContent())?.trim()
  await page.locator('.ws-next').click()
  const send = page.getByRole('region', { name: '게임에 보내기', exact: true })
  await expect(send).toBeVisible()
  await page.locator('.ws-next').filter({ hasText: /^보내기$/ }).click()
  await expect(send.getByRole('region', { name: '보낸 묶음' })).toContainText(/\d+번째 묶음/)
  if (label) await openStage(page, label)
}

export async function openTaskSend(page: Page, rowName = '기준 그림'): Promise<void> {
  await expect(page.locator('.ws').or(page.locator('.task-strip')).first()).toBeVisible()
  if (await page.locator('.task-strip').isVisible()) {
    await taskCard(page, '게임에 보내기').click()
    await expect(page.getByRole('heading', { level: 1, name: '게임에 보내기', exact: true })).toBeVisible()
    const row = page.getByRole('table', { name: '보낼 판' }).getByRole('button', { name: `${rowName} 비교 보기`, exact: true })
    await row.click()
    await expect(row).toHaveAttribute('aria-pressed', 'true')
    return
  }
  await openStage(page, /^보내기$/)
  const send = page.getByRole('region', { name: '게임에 보내기', exact: true })
  await expect(send).toBeVisible()
  const row = send.getByRole('region', { name: '보낼 것' }).getByRole('button', { name: new RegExp(`^${rowName} ·`) })
  await row.click()
  await expect(row).toHaveAttribute('aria-pressed', 'true')
}

/** Opens the explicit stage screen and optionally moves to another stage in its strip. */
export async function toStageScreen(page: Page, label?: string): Promise<void> {
  const title = page.locator('.stage-title h1')
  const view = page.getByRole('button', { name: '보기', exact: true })
  const task = page.locator('.task-screen')
  const summary = task.locator('summary', { hasText: '단계 화면으로 열기' })
  // W125: with no motion yet the character opens on the motions to start from, which has no 「보기」; 손질 has it.
  const motions = page.getByRole('region', { name: '내 동작', exact: true })
  await expect(title.or(view).or(task).or(motions).first()).toBeVisible()
  if (!(await title.isVisible())) {
    if (await page.locator('.ed-canvas-area, .ws-map [data-tab=pose][aria-current]').or(motions).first().isVisible()) await toTaskScreen(page, '픽셀 손질')
    await expect(view.or(summary).first()).toBeVisible()
    if (await view.isVisible()) {
      await view.click()
      await page.getByRole('menuitem', { name: /^단계 화면(?:으로 열기)?$/ }).click()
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
    if (await page.locator('.ws-map').count()) await page.locator('.ws-internal-stages summary').click()
    await page.locator(`.strip-box[title="${label}"]`).click()
    await expect(title.and(page.getByRole('heading', { name: label, exact: true })).or(summary)).toBeVisible()
    if (await summary.isVisible()) {
      await summary.click()
      await task.getByRole('button', { name: `${label} 단계 화면`, exact: true }).click()
    }
    await expect(title).toHaveText(label)
  }
}
