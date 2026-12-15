import { _electron as electron, expect, test } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { VALUE_CANDIDATES_IPC } from '../../src/shared/valueCandidates'
import { openNewAsset } from './newAsset'

test('빈 값 이펙트에 층을 추가하고 값을 저장한 뒤 되돌린다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-values-'))
  const name = '첫 충격파'
  try {
    const lib = await createLibrary(join(temp, 'lib'), '값 이펙트 시험')
    await writeClassicSettings(join(temp, 'user'))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await openNewAsset(page)
      await page.getByRole('button', { name: '이펙트', exact: true }).click()
      await page.getByRole('button', { name: '값으로 만들기', exact: true }).click()
      await page.getByRole('textbox', { name: '이름', exact: true }).fill(name)
      await page.getByRole('button', { name: '빈 편집기', exact: true }).click()
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
      await expect(page.getByText('레이어 없음', { exact: false })).toBeVisible()
      const save = page.getByRole('button', { name: '판으로 저장' })
      await expect(save).toBeDisabled()
      await page.getByRole('button', { name: '레이어 추가' }).click()
      const width = page.getByRole('spinbutton', { name: '끝 크기 px' })
      await expect(width).toHaveValue('14')
      await width.fill('22')
      await width.press('Enter')
      await expect(width).toHaveValue('22')
      await save.click()
      await expect(page.getByText('값 이펙트 · 1판', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(width).toHaveValue('14')
      await expect(page.getByText('값 이펙트 · 1판 · 고친 것 있음')).toBeVisible()
      await page.getByRole('button', { name: '다시 하기', exact: true }).click()
      await expect(width).toHaveValue('22')
      await expect(save).toBeDisabled()

      await page.getByRole('combobox', { name: '더할 레이어' }).selectOption({ label: '경로 선' })
      await page.getByRole('button', { name: '레이어 추가', exact: true }).click()
      await page.getByRole('button', { name: '경로 그리기', exact: true }).click()
      await page.getByRole('button', { name: '이펙트 모양', exact: true }).click()
      await page.getByRole('textbox', { name: '경로 이름' }).fill('충격파 경로')
      const canvas = page.getByTestId('path-canvas')
      await canvas.scrollIntoViewIfNeeded()
      const box = (await canvas.boundingBox())!
      await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 8 })
      await page.mouse.up()
      await page.getByRole('button', { name: /^저장하고 .*붙이기$/ }).click()
      await page.getByRole('button', { name: '2. 경로 선', exact: true }).click()
      await expect(page.getByRole('spinbutton', { name: '굵기 px' })).toHaveValue('4')
      await expect(page.getByRole('spinbutton', { name: '펼침 시간 ms' })).toHaveValue('300')
      await page.getByRole('button', { name: '경로 그리기', exact: true }).click()
      await expect(page.getByTestId('path-saved')).toContainText('1판')
      await page.getByRole('button', { name: '돌아가기', exact: true }).click()
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()

      await page.getByRole('combobox', { name: '더할 레이어' }).selectOption({ label: '경로 선' })
      await page.getByRole('button', { name: '레이어 추가', exact: true }).click()
      await page.getByRole('combobox', { name: '붙일 경로', exact: true }).selectOption({ label: '충격파 경로' })
      await expect(page.getByRole('combobox', { name: '붙일 경로 판' })).toHaveValue('1')
      await page.getByRole('button', { name: '경로 붙이기', exact: true }).click()
      await expect(page.getByRole('button', { name: '3. 경로 선', exact: true })).toBeVisible()
      const layers = page.locator('.value-layer')
      await expect(layers).toHaveCount(3)
      const controls = async () => {
        const items = await layers.getByRole('button', { name: /^(보임|복제|지우기)$/ }).all()
        return Promise.all(items.map((button) => button.boundingBox()))
      }
      const secondLayer = layers.nth(1).getByRole('button', { name: /^2\. 경로 선/ })
      const selectedSecond = await secondLayer.getAttribute('aria-pressed') === 'true'
      const firstLayer = layers.first().getByRole('button', { name: /^1\./ })
      const before = await controls()
      await (selectedSecond ? firstLayer : secondLayer).click()
      expect(await controls()).toEqual(before)
      await (selectedSecond ? secondLayer : firstLayer).click()

      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await openNewAsset(page)
      await page.getByRole('button', { name: '이펙트', exact: true }).click()
      await page.getByRole('button', { name: '값으로 만들기', exact: true }).click()
      await page.getByRole('button', { name: '템플릿에서 시작', exact: true }).click()
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        handlers.set(channel, (_event, _root, assetId) => ({
          assetId,
          request: '먼지 시험',
          runs: [3, 2].map((number) => ({
            number, runId: `run-${number}`, state: 'done', progress: { done: 1 },
            task: { kind: 'valueCandidates', reason: '더 멀리' }
          })),
          candidates: [3, 2].map((number) => ({
            id: `candidate-${number}`, runId: `run-${number}`, index: 1, note: '먼지',
            file: { version: 2, id: 'dust', name: '먼지', description: '먼지', layers: [] }
          }))
        }))
      }, VALUE_CANDIDATES_IPC.latest)
      const shapes = page.locator('[aria-label="시작 모양"]').getByRole('button')
      await expect(shapes).toHaveCount(7)
      await shapes.filter({ hasText: '바닥 먼지' }).click()
      await page.getByRole('textbox', { name: '이름', exact: true }).fill('먼지 이펙트')
      await page.getByRole('button', { name: '값 이펙트 만들기', exact: true }).click()
      await expect(page.getByRole('heading', { name: '먼지 이펙트', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '1. 바닥 먼지 · 고름', exact: true })).toBeVisible()
      const candidates = page.getByRole('region', { name: '값 후보' })
      await expect(candidates.getByText('실행 3의 후보 · 다시 요청: 더 멀리')).toBeVisible()
      await candidates.getByRole('button', { name: '◀ 이전 후보' }).click()
      await expect(candidates.getByText('실행 2의 후보 · 다시 요청: 더 멀리')).toBeVisible()
      const candidate = candidates.getByRole('button').filter({ has: page.locator('strong', { hasText: /^후보 1(?: · 비교 중)?$/ }) })
      const endCompare = candidates.getByRole('button', { name: '비교 끝내기', exact: true })
      await candidate.click()
      await expect(candidate).toHaveAttribute('aria-pressed', 'true')
      await endCompare.click()
      await expect(candidate).toHaveAttribute('aria-pressed', 'false')
      await expect(endCompare).toBeDisabled()
      await candidate.click()
      await expect(candidate).toHaveAttribute('aria-pressed', 'true')
      await candidates.getByRole('button', { name: '다음 후보 ▶' }).click()
      await expect(candidates.getByText('실행 3의 후보 · 다시 요청: 더 멀리')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('선을 그려 새 값 이펙트의 첫 경로 선 층을 만든다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-shape-'))
  const name = '별 테두리'
  try {
    const lib = await createLibrary(join(temp, 'lib'), '이펙트 모양 시험')
    await writeClassicSettings(join(temp, 'user'))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await openNewAsset(page)
      await page.getByRole('button', { name: '이펙트', exact: true }).click()
      await page.getByRole('button', { name: '값으로 만들기', exact: true }).click()
      await page.getByRole('button', { name: '템플릿에서 시작', exact: true }).click()
      const drawShape = page.getByRole('button', { name: '선으로 모양 그리기', exact: true })
      await expect(drawShape).toBeHidden()
      await page.getByRole('button', { name: '직접 그리기', exact: true }).click()
      await page.getByRole('textbox', { name: '이름', exact: true }).fill(name)
      await drawShape.click()

      await expect(page.getByRole('button', { name: '이펙트 모양', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('textbox', { name: '경로 이름' })).toHaveValue(name)
      await expect(page.getByRole('button', { name: '열린 선', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: '닫힌 선', exact: true }).click()
      await page.getByRole('combobox', { name: '캔버스', exact: true }).selectOption('64')
      await page.getByRole('button', { name: /^점 잇기/ }).click()
      const canvas = page.getByTestId('path-canvas')
      const box = (await canvas.boundingBox())!
      for (const [x, y] of [[0.4, 0.55], [0.5, 0.4], [0.6, 0.55]]) {
        await canvas.click({ position: { x: box.width * x, y: box.height * y } })
      }
      await expect(page.getByTestId('path-timing')).toHaveText('점 3개 · 닫힌 선')
      await page.getByRole('button', { name: '저장하고 붙이기', exact: true }).click()

      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '1. 경로 선 · 고름', exact: true })).toBeVisible()
      await expect(page.getByRole('spinbutton', { name: '펼침 시간 ms' })).toHaveValue('300')
      await page.getByRole('button', { name: '경로 그리기', exact: true }).click()
      await expect(page.getByRole('combobox', { name: '캔버스', exact: true })).toHaveValue('64')
      await expect(page.getByRole('button', { name: '닫힌 선', exact: true })).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
