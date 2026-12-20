import { expect, test, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { StageStore } from '../../src/core/stage'
import { tallCopy } from './w81AssetFixture'
import { onboarding } from './w74LnFixture'
import { expectMotion, openStage } from './w82Tabs'

test.skip(!process.env.AIXEL_TEST_PYTHON || !existsSync(onboarding), '온보딩 사본과 시험용 Python 필요')
test.setTimeout(120_000)

const tools = (page: Page) => page.getByRole('toolbar', { name: '그림 도구' })
const doc = (page: Page) => page.getByRole('group', { name: '판', exact: true })
const version = (page: Page) => tools(page).getByRole('button', { name: /^판 ·/ })
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.W100_B4_SHOTS) await page.screenshot({ path: join(process.env.W100_B4_SHOTS, name + '.png') })
}

const toggle = async (page: Page, name: string): Promise<void> => {
  const button = tools(page).getByRole('button', { name, exact: true })
  const before = await button.getAttribute('aria-pressed')
  expect(before).toMatch(/^(true|false)$/)
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', before === 'true' ? 'false' : 'true')
}

test('B4 동작의 기준 그림 비교, 단축키와 한 미리 보기 창', async () => {
  const { fixture, assetId, open } = await tallCopy('B4 동작', { keepMotions: true })
  try {
    const asset = await openAsset(fixture.library, assetId)
    const name = Object.keys(asset.meta.motions)[0]
    expect(name).toBeTruthy()
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      if (!(await tools(page).isVisible())) await openStage(page, name)
      await expectMotion(page, name)
      const bar = tools(page)
      await toggle(page, '검토 표시')
      await toggle(page, '검토 표시')
      const target = bar.getByRole('button', { name: /견줄 그림 · 기준 그림 2판/ })
      await expect(target).toBeVisible()
      await target.click()
      await bar.getByRole('button', { name: '기준 그림 2판', exact: true }).click()
      await bar.getByRole('button', { name: '밀어 보기', exact: true }).click()
      await expect(page.locator('[aria-label="그림 견주기"]')).toBeVisible()
      await bar.getByRole('button', { name: '겹쳐 보기', exact: true }).click()
      await expect(bar.getByRole('button', { name: '겹쳐 보기' })).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'motion-overlay')
      await page.keyboard.press('c')
      await expect(bar.getByRole('button', { name: '끔', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('c')
      await expect(bar.getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await bar.getByRole('button', { name: '끔', exact: true }).click()
      await version(page).click()
      await doc(page).getByText(/지난 실행/).click()
      await page.keyboard.press('Escape')
      const preview = bar.getByRole('combobox', { name: '미리 보기' })
      const game = page.locator('aside[aria-label="게임 크기"]')
      await expect(game).toContainText('1배')
      await expect(game).toContainText('2배')
      await game.getByRole('button', { name: '재생', exact: true }).click()
      await game.getByRole('button', { name: '멈춤', exact: true }).click()
      await preview.selectOption('base')
      await expect(page.locator('aside[aria-label="기준 그림"] img')).toBeVisible()
      await expect(game).toHaveCount(0)
      await preview.selectOption('design')
      await expect(page.getByRole('region', { name: '시안 창' })).toBeVisible()
      await expect(page.locator('aside[aria-label="기준 그림"]')).toHaveCount(0)
      await preview.selectOption('game')
      await expect(game).toBeVisible()
      await expect(page.getByRole('region', { name: '시안 창' })).toHaveCount(0)
      await shot(page, 'motion-game')
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 옛 손질 그림과 기록을 열고 그 판으로 새 작업본을 만든다', async () => {
  const { fixture, assetId, open } = await tallCopy('B4 옛 판')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const state = await readCharacterTasks({ root: fixture.library.root, assetId })
    const old = state.tasks.find(({ id }) => id === 'pixel')?.versions.find(({ representative }) => representative.version === 1)?.representative.preview
    expect(old).toBeTruthy()
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^손질$/)
      await version(page).click()
      await doc(page).getByText('안에 남은 기록', { exact: false }).first().click()
      await doc(page).getByRole('button', { name: '1판', exact: true }).first().click()
      await expect(version(page)).toContainText('1판')
      await expect.poll(() => page.locator('.ws-canvas .task-picture img').evaluateAll((images, expected) => images.some((image) => image.getAttribute('src') === expected), old)).toBe(true)
      await version(page).click()
      await shot(page, 'history')
      await doc(page).getByRole('button', { name: '이 판으로 새 작업본' }).click()
      await page.locator('.ws-next').filter({ hasText: '보관하고 1판에서 다시 시작' }).click()
      const store = new StageStore(asset, '04-touch')
      await expect.poll(async () => (await store.readDraft()).origin?.startedFrom).toMatchObject({ version: 1 })
      await expect(version(page)).toContainText('작업본')
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 관절과 부위에서 표시와 검사 미리 보기를 바꾼다', async () => {
  const { fixture, open } = await tallCopy('B4 몸')
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^관절$/)
      await toggle(page, '모형')
      await toggle(page, '관절 점')
      await expect(page.locator('aside[aria-label="모형과 손질 그림"]')).toBeVisible()
      await shot(page, 'joints')
      await openStage(page, /^부위$/)
      await toggle(page, '부위 경계')
      await toggle(page, '부위 색')
      await toggle(page, '가려진 픽셀')
      await toggle(page, '관절 점')
      await expect(page.locator('aside[aria-label="꺾어 보기"]')).toBeVisible()
      await shot(page, 'parts')
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 특징 상자 표시를 바꾼다', async () => {
  const { fixture, open } = await tallCopy('B4 특징')
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^남길 특징$/)
      await toggle(page, '특징 상자')
      await toggle(page, '특징 상자')
      await shot(page, 'features')
    })
  } finally {
    await fixture.dispose()
  }
})
