import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { openNewAsset } from './newAsset'

// M45: 1440×900에서 값 이펙트와 레이어 이펙트의 무대가 칸 안에서 스크롤하지 않고, 무대·재생·장면 설정이 화면 안에 다 보입니다.
// 장면·보기 설정은 무대 위에 겹쳐 열리고, 재생해도 무대 자리는 그대로입니다.
const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('보이지 않습니다')
  return b
}

/** Elements that scroll their own content (the page itself aside). */
const innerScrollers = (page: Page, within: string) => page.evaluate((selector) => Array.from(document.querySelectorAll(`${selector} *`)).filter((el) => {
  const style = getComputedStyle(el)
  return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1
}).map((el) => el.className), within)

async function fitsInWindow(page: Page, locator: Locator): Promise<void> {
  const b = await box(locator)
  expect(b.y).toBeGreaterThanOrEqual(0)
  expect(b.y + b.height).toBeLessThanOrEqual(900)
}

test('M45: 이펙트 무대와 장면 설정이 1440×900에서 스크롤 없이 보임', async () => {
  test.setTimeout(120_000)
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m45-stage-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await writeClassicSettings(join(temp, 'user'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })

    // 값 이펙트: 무대, 재생, 설정 단추와 고른 층의 값이 첫 화면에.
    await openNewAsset(page)
    await button('이펙트').click()
    await button('값으로 만들기').click()
    await button('템플릿에서 시작').click()
    await page.locator('[aria-label="시작 모양"]').getByRole('button').filter({ hasText: '반짝임' }).click()
    await page.getByRole('textbox', { name: '이름', exact: true }).fill('파편')
    await button('값 이펙트 만들기').click()
    await expect(page.getByRole('heading', { name: '파편', exact: true })).toBeVisible()
    for (const part of [page.getByTestId('effect-stage-canvas'), page.locator('.fxs-play'), button('장면·보기 설정'),
      page.getByRole('spinbutton', { name: '수명 ms' }), button('판으로 저장')]) await fitsInWindow(page, part)
    await expect(page.getByTestId('fxs-summary')).toContainText('속도 1× · 배율 2×')
    await button('장면·보기 설정').click()
    await fitsInWindow(page, page.getByLabel('공격자'))
    await page.getByRole('group', { name: '배율' }).getByRole('button', { name: '3×' }).click()
    await expect(page.getByTestId('fxs-summary')).toContainText('배율 3×')
    await button('설정 닫기').click()
    await expect(page.getByLabel('공격자')).toHaveCount(0)

    // 레이어 이펙트: 가운데 무대 칸이 스크롤하지 않고, 무대와 설정이 화면 안에.
    await button('라이브러리').click()
    await openNewAsset(page)
    await button('이펙트').click()
    await button('레이어로 만들기').click()
    await page.getByLabel('이펙트 템플릿').getByRole('button', { name: /^마법진/ }).click()
    await page.getByRole('button', { name: '레이어 이펙트 만들기' }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('레이어 편집')
    const stage = page.getByLabel('이펙트 무대')
    const canvas = stage.getByTestId('effect-stage-canvas')
    await expect(canvas).toBeVisible()
    expect(await innerScrollers(page, '[aria-label="이펙트 무대"]')).toEqual([])
    for (const part of [canvas, stage.locator('.fxs-play'), stage.getByTestId('fxs-summary'), page.getByLabel('기준점 x')]) await fitsInWindow(page, part)
    // W74 wfix-d (5db4f1b): 36px heads and play rows leave the fitted stage 442px wide at 1440×900 (was over 500); it still fits without scrolling.
    expect((await box(canvas)).width).toBeGreaterThan(430)
    await expect(stage.getByRole('button', { name: '멈춤', exact: true })).toBeVisible()
    const before = await box(canvas)
    await page.waitForTimeout(300)
    expect(await box(canvas)).toEqual(before)
    await stage.getByRole('button', { name: '장면·보기 설정' }).click()
    const settings = stage.getByRole('group', { name: '장면·보기 설정' })
    for (const part of [settings.getByLabel('공격자'), settings.getByLabel('붙는 곳'), settings.getByRole('group', { name: '속도' })]) await fitsInWindow(page, part)
    expect(await innerScrollers(page, '[aria-label="장면·보기 설정"]')).toEqual([])
    expect(await box(canvas)).toEqual(before)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
