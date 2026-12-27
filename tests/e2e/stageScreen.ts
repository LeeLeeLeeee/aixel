import { expect, type Page } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import { openLibrary } from '../../src/core/library'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import { basisOf, defaultValues, templateMotion, templatesFor } from '../../src/shared/motionTemplates'
import { registerByParts, seedPartsPick } from '../fixtures/partsPick'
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
  // 단계 지도가 있는 캐릭터의 부위 화면에는 「부위 색」이, 없는 옛 캐릭터의 자세 화면에는 「숨긴 부위 모두 보이기」가 있다.
  const pose = page.getByRole('button', { name: /^(부위 색|숨긴 부위 모두 보이기)$/ }).first()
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

type Target = { root: string; assetId: string }
export const pythonOptions = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }

/** Opens motion `name` of the character again, so the app reads what the test wrote beside it. */
export async function reopenMotion(page: Page, target: Target, name: string): Promise<void> {
  const { meta } = await openAsset(await openLibrary(target.root), target.assetId)
  await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
  await page.getByRole('button', { name: meta.name, exact: true }).first().click()
  const old = page.locator('.stage-title h1')
  await expect(old.or(page.locator('.ws-tab, .ws-task').first()).first()).toBeVisible()
  // The old stage screen opens the character's motion straight from 「동작」. On the map that screen is one of its steps.
  if (await old.isVisible() && !await page.locator('.ws-map').count()) return page.getByRole('button', { name: '동작', exact: true }).click()
  await openStage(page, new RegExp(`^${name}`))
}

/** Registers the pose copy of `name` by 부위, as setting its poses did before W166, and opens it at 「다듬기」. */
export async function registerPose(page: Page, target: Target, name: string): Promise<void> {
  const { copies } = await poseSession(target, { type: 'list' }, pythonOptions)
  await registerByParts(target, copies.find((copy) => copy.name === name)!.id, pythonOptions)
  const back = page.locator('.motion-pose').getByRole('button', { name: '‹ 동작', exact: true })
  if (await back.isVisible()) await back.click()
  await reopenMotion(page, target, name)
  await page.locator('.motion-polish').getByRole('button', { name: '자세', exact: true }).click({ timeout: 30_000 })
  await expect(page.locator('.motion-pose').getByRole('button', { name: /^다듬기( · AI| 열기)$/ })).toBeVisible({ timeout: 30_000 })
}

/**
 * A press of the old way (부위를 모형 자세대로 돌려 붙이기) that stopped before its first cut, opened to go on with.
 * The app starts none (W166). `motion`: a library motion, else the 기본 동작 called `name`.
 */
export async function openStoppedParts(page: Page, target: Target, { name = '걷기', motion, skipCutCleanup }: { name?: string; motion?: { id: string; version: number }; skipCutCleanup?: true } = {}): Promise<void> {
  const { fit, weapon } = await poseContext(await openAsset(await openLibrary(target.root), target.assetId))
  const template = templatesFor(fit).find((t) => t.name === name)
  await seedPartsPick(target, {
    name, ...(skipCutCleanup && { skipCutCleanup }),
    motion: motion ? { kind: 'library', ...motion } : { kind: 'template', doc: templateMotion(template!, defaultValues(template!, weapon), basisOf(fit)) }
  }, pythonOptions)
  await reopenMotion(page, target, name)
  await expect(page.locator('.ws-next')).toHaveText(`${name} 이어서 만들기 · AI`, { timeout: 30_000 })
}

export async function makeFromParts(page: Page, ...args: [Target, { name?: string; motion?: { id: string; version: number }; skipCutCleanup?: true }?]): Promise<void> {
  await openStoppedParts(page, ...args)
  await page.locator('.ws-next').click()
}

/** W166: 「자세 만들기」 → the 기본 동작's poses as they are → 「자세 정하고 그리기」 → 「N컷 받기」: the motion's first drawn cuts. */
export async function poseAndDraw(page: Page, name: string): Promise<void> {
  const next = page.locator('.ws-next')
  await expect(next).toHaveText('자세 만들기')
  await page.getByRole('textbox', { name: '동작 이름', exact: true }).fill(name)
  await next.click()
  const pose = page.locator('.motion-pose')
  await expect(pose).toContainText(`${name} / 자세`)
  await pose.getByText('▶ 원래 속도').click()
  const draw = pose.getByRole('button', { name: /자세 정하고 그리기/ })
  await expect(draw).toBeEnabled({ timeout: 20_000 })
  await draw.click()
  const compare = page.locator('.motion-compare')
  const take = compare.getByRole('button', { name: /^\d+컷 받기$/ })
  await expect(take).toBeEnabled({ timeout: 90_000 })
  await take.click()
  await expect(compare).toHaveCount(0, { timeout: 30_000 })
  await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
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
