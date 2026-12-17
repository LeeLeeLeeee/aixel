// W87 동작: 옛 동작 고르기(MotionPicker)와 옛 동작 화면의 수습을 캐릭터 작업 화면으로 옮긴 것.
// 1. 새 동작 자리: 경로 「동작 ▾」의 원본 목록, 둘째 줄 보폭 · 빠르기 · 컷 수 · 기본값(기본 동작만) · 이름, 시간표는 원본의 컷,
//    그림 위 모형 안내와 끌기 손잡이, 「이 컷만 시험」(시험 중 표시는 그 컷에 고정, 결과는 그 컷 자리), 고친 이름으로 만들기.
// 2. 수습: 기준 그림이 새 판이 되면 「새 기준 고르기」 · 「옛 기준 그대로 쓰기」(다시 열어도 같은 질문이 남지 않음),
//    옛 편집기의 「고른 컷만 다시 요청」은 새 화면의 컷 재요청으로 열린다.
import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { MOTIONS_IPC } from '../../src/shared/motions'
import { pauseIpc } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, expectNewMotion } from './w82Tabs'

const shots = process.env.AIXEL_E2E_SHOTS
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
}
const crumb = (page: Page) => page.locator('.ws-crumb-menu').first()
const pickMenu = async (page: Page, item: string | RegExp) => {
  await crumb(page).click()
  await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: item }).click()
}

test('W87 동작: 새 동작 자리의 원본 고르기 · 값 · 모형 안내 · 이 컷만 시험 · 이름 바꿔 만들기', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W87 동작 원본')
  try {
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const cuts = page.locator('.wt-cut')
      const name = page.getByRole('textbox', { name: '만들 동작 이름' })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)

      // 원본: 기본 동작 걷기. 경로에 이름 · 컷 수 · 반복, 시간표는 그 컷, 상태는 코드 글자.
      await expect(crumb(page)).toHaveText(/동작 없음 · 걷기 · 6컷 · 반복/)
      await expect(cuts).toHaveCount(6)
      await expect(name).toHaveValue('걷기')
      await expect(state).toHaveText(/^기본 동작 · 6컷 · /)
      await expect(next).toHaveText('걷기 만들기')
      // 새 동작 자리는 그림을 고치지 않는다(도구 없음); 그림 위는 고른 컷의 모형 안내와 손잡이.
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toHaveCount(0)
      await expect(page.locator('.ms-guide-canvas')).toBeVisible()
      await expect(page.locator('.ms-guide-canvas')).toHaveAttribute('data-cut', '0')
      expect(await page.locator('.ms-handle').count()).toBeGreaterThan(0)

      // 기본 동작의 값: 컷 수 4 → 시간표 4컷, 경로 「4컷」; 기본값으로 6컷.
      const count = page.getByRole('combobox', { name: '컷 수' })
      await expect(count).toBeEnabled()
      await expect(page.getByRole('combobox', { name: '보폭' })).toBeEnabled()
      await expect(page.getByRole('combobox', { name: '빠르기' })).toBeEnabled()
      await count.selectOption({ label: '4컷' })
      await expect(cuts).toHaveCount(4)
      await expect(crumb(page)).toHaveText(/걷기 · 4컷 · 반복/)
      await page.getByRole('button', { name: '기본값', exact: true }).click()
      await expect(cuts).toHaveCount(6)
      // 보폭 손잡이(발)를 끌면 보폭 값이 바뀐다.
      const stride = page.getByRole('combobox', { name: '보폭' })
      const before = await stride.getAttribute('title')
      const at = (await page.locator('.ms-handle[aria-label*="보폭"]').first().boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
      await page.mouse.down()
      await page.mouse.move(at.x + at.width / 2 + 60, at.y + at.height / 2, { steps: 6 })
      await page.mouse.up()
      await expect(stride).not.toHaveAttribute('title', before ?? '')
      await page.getByRole('button', { name: '기본값', exact: true }).click()

      // 1280×760에서 둘째 줄이 넘치지 않는다.
      await page.setViewportSize({ width: 1280, height: 760 })
      await expect.poll(() => page.locator('.ws-bar-tools').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await page.setViewportSize({ width: 1280, height: 720 })
      await shot(page, 'w87-motion-source')

      // 경로 「동작 ▾」: 원본 목록(기본 동작들), 동작 편집기 · 직접 설계.
      await crumb(page).click()
      const menu = page.getByRole('menu', { name: '동작' })
      await expect(menu.getByRole('menuitemcheckbox', { name: '새 동작 · 걷기' })).toHaveAttribute('aria-checked', 'true')
      await expect(menu.getByRole('menuitemcheckbox', { name: '새 동작 · 대기' })).toBeVisible()
      // 잡는 팔(팔 둘인 몸): 지금 고른 팔에 표시.
      await expect(menu.getByRole('menuitemcheckbox', { name: /^잡는 팔 · / })).toHaveCount(4)
      await expect(menu.getByRole('menuitem', { name: '동작 편집기에서 열기' })).toBeEnabled()
      await expect(menu.getByRole('menuitem', { name: '동작 직접 설계하기' })).toBeEnabled()
      await page.keyboard.press('Escape')
      // 라이브러리의 동작(내 동작 · 다른 몸 틀): 기본 동작의 값은 흐리고, 다른 몸 틀이면 상태는 움직일 부위와 빠진 부위(코드 값)만.
      const options = (await page.evaluate((target) => window.aixelMotions.list(target), { root: fixture.library.root, assetId })).pick?.options ?? []
      const option = options.find(({ problem }) => !problem)
      expect(option).toBeTruthy()
      await pickMenu(page, new RegExp(`^(?:내 동작|다른 몸 틀) · ${option!.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      await expect(page.getByRole('combobox', { name: '보폭' })).toBeDisabled()
      await expect(page.getByRole('button', { name: '기본값', exact: true })).toBeDisabled()
      await expect(state).toHaveText(/^(?:움직일 부위 \d+개 · 빠진 부위 \d+개|내 동작 · \d+컷 · |.+ · \d+컷 · )/)
      await pickMenu(page, '새 동작 · 걷기')
      await expect(page.getByRole('combobox', { name: '보폭' })).toBeEnabled()

      // 이 컷만 시험: 컷 2를 시험하는 동안 다른 컷을 봐도 「시험 중」은 컷 2에 고정, 결과는 컷 2 자리로.
      await cuts.nth(1).click()
      await expect(page.locator('.ms-guide-canvas')).toHaveAttribute('data-cut', '1')
      const trying = await pauseIpc(app, MOTIONS_IPC.tryCut, { before: true })
      try {
        await page.getByRole('button', { name: '이 컷만 시험', exact: true }).click()
        await trying.wait()
        await expect(cuts.nth(1)).toHaveAttribute('title', '시험 중')
        await expect(state).toHaveText(/^컷 2 시험 중 · \d+초/)
        await cuts.nth(3).click()
        await expect(cuts.nth(1)).toHaveAttribute('title', '시험 중')
        await expect(page.getByRole('button', { name: '이 컷만 시험', exact: true })).toBeDisabled()
        await expect(next).toBeDisabled()
        await shot(page, 'w87-motion-one-cut')
      } finally {
        await trying.resume()
      }
      await expect(cuts.nth(1)).toHaveAttribute('title', '시험함', { timeout: 180_000 })
      await expect(state).toHaveText(/^컷 2 시험 끝 · 알림 \d+/)
      await expect(page.locator('.ms-tried img')).toHaveAttribute('src', /^data:image/)
      await cuts.nth(1).click()
      await expect(page.locator('.ms-caption')).toHaveText(/^AI에 보낼 자세 그림 · 기준 방향 컷 2 · 자동 정리 \d+칸$/)
      await shot(page, 'w87-motion-one-cut-got')

      // 이름을 바꿔 만들기: 「걷기 둘」로 만들어지고 그 동작이 열린다.
      await name.fill('걷기 둘')
      await expect(next).toHaveText('걷기 둘 만들기')
      await expect(crumb(page)).toHaveText(/동작 없음 · 걷기 둘/)
      await next.click()
      await expect(name).toHaveCount(0, { timeout: 300_000 })
      await expectMotion(page, '걷기 둘', 60_000)
      await expect(cuts).toHaveCount(6)
      const handle = await openAsset(fixture.library, assetId)
      expect(Object.keys(handle.meta.motions)).toEqual(['걷기 둘'])

      // 같은 이름은 만들 수 없다.
      await pickMenu(page, '새 동작 · 걷기')
      await expectNewMotion(page)
      await name.fill('걷기 둘')
      await expect(next).toBeDisabled()
      await expect(next).toHaveAttribute('title', '이미 있는 이름')
    })
  } finally {
    await fixture.dispose()
  }
})

test('W87 동작: 기준 그림이 새 판이 되면 새 기준 고르기 · 옛 기준 그대로 쓰기, 옛 편집기의 컷 재요청은 새 화면으로', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W87 동작 수습')
  try {
    await open(async (page) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const cuts = page.locator('.wt-cut')
      const asset = page.getByRole('button', { name: '톨', exact: true }).first()
      const leave = () => page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await asset.click()
      await expectNewMotion(page)
      await next.click()
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expectMotion(page, '걷기', 60_000)
      const handle = await openAsset(fixture.library, assetId)
      const stageId = `motion-${handle.meta.motions['걷기']}`
      const target = { root: fixture.library.root, assetId, stageId }
      const view = () => page.evaluate((t) => window.aixelMotions.open(t), target)
      const first = await view()

      // 옛 편집기(동작 직접 설계 → 옛 동작 화면 → 편집기에서 손질)의 「고른 컷만 다시 요청」은 새 화면의 컷 재요청으로 열린다.
      await crumb(page).click()
      await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '동작 직접 설계하기' }).click()
      await expect(page.locator('.ws')).toHaveCount(0)
      const list = page.getByRole('navigation', { name: '동작 목록', exact: true })
      await list.getByRole('button', { name: /^걷기(?: · |$)/ }).click()
      const touch = page.getByRole('button', { name: '편집기에서 손질', exact: true })
      await touch.click()
      await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      await expect(page.locator('.ws')).toBeVisible()
      await expect(page.getByRole('textbox', { name: '고칠 곳과 이유' })).toBeVisible()
      await expect(page.locator('.ws-bar-tools')).toContainText('컷 3')
      await expect(next).toHaveText('다시 요청 · 1컷')
      await expect(cuts).toHaveCount(6)
      await shot(page, 'w87-motion-redo-route')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()

      // 부위(기준 그림)를 새 판으로: 열면 「새 기준 고르기」, 둘째 줄 「옛 기준 그대로 쓰기」, 그리기 도구는 꺼짐.
      await leave()
      const parts = new StageStore<PixelDocument>(handle, '06-parts')
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('새 기준 고르기')
      await expect(state).toHaveText(/기준 그림 선택 필요|현재 기준 \d+판/)
      await expect(page.locator('.ws-bar-tools')).toContainText(`새 기준 ${first.latestSourceVersion + 1}판`)
      const keep = page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true })
      await expect(keep).toBeEnabled()
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toHaveCount(0)
      await shot(page, 'w87-motion-rescue')
      await keep.click()
      await expect(keep).toHaveCount(0)
      expect((await view()).selectedSourceVersion).toBe(first.selectedSourceVersion)
      // 다시 열어도 같은 질문이 남지 않는다.
      await leave()
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(keep).toHaveCount(0)

      // 새 판을 하나 더: 「새 기준 고르기」로 새 판을 기준으로 삼는다.
      await leave()
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('새 기준 고르기')
      await next.click()
      await expect.poll(async () => { const v = await view(); return v.selectedSourceVersion === v.latestSourceVersion }).toBe(true)

    })
  } finally {
    await fixture.dispose()
  }
})
