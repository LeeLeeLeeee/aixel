import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { createAsset } from '../../src/core/asset'
import { createKindAsset } from '../../src/core/stages/kinds'
import { BODY_SKETCH_IPC } from '../../src/shared/bodySketchRuns'
import { MANNEQUIN_LIBRARY_IPC } from '../../src/shared/mannequinLibrary'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { button, lnFixture, rows, tab } from './w74LnFixture'
import { openNewAsset } from './newAsset'

// Hold one reply while the user changes tabs. A successful reply still comes from the real handler on the test library.
async function hold(app: ElectronApplication, channel: string, error?: string) {
  await app.evaluate(({ ipcMain }, { channel, error }) => {
    type Handler = (...args: unknown[]) => unknown
    // Electron has no public accessor for a handler installed by the app.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
    const original = handlers.get(channel)
    if (!original) throw new Error(channel)
    handlers.set(channel, async (...args) => {
      const reply = error ? { ok: false, error } : await original(...args)
      await new Promise<void>((resolve) => ipcMain.once('libtabs:release', () => resolve()))
      return reply
    })
  }, { channel, error })
}
async function release(app: ElectronApplication) {
  await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.emit('libtabs:release'))).toBe(true)
}

const sample = { png: resolve('tests/fixtures/body-sketch/run1.png'), json: resolve('tests/fixtures/body-sketch/run1.json') }

test('에셋 목록은 캐릭터의 첫 단계만 시안으로 표시한다', async () => {
  const fixture = await lnFixture('첫 단계 이름')
  try {
    await createAsset(fixture.library, { kind: 'character', method: 'pixel', name: '로봇' })
    await createKindAsset({
      root: fixture.library.root, name: '수정', request: '작은 수정', gameId: null,
      settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } }
    })
    await fixture.run(async (page) => {
      const robot = rows(page).filter({ has: button(page, '로봇') })
      const item = rows(page).filter({ has: button(page, '수정') })
      await expect(robot.getByText('시안', { exact: true })).toBeVisible()
      await expect(item.getByText('디자인', { exact: true })).toBeVisible()
    })
  } finally { await fixture.dispose() }
})

async function sketch(page: Page) {
  await tab(page, '몸 틀').click()
  await button(page, '그림으로 새 몸 틀').click()
  await page.getByLabel('몸 틀 이름').fill('여섯 발')
  await page.getByLabel('몸 설명').fill('다리가 여섯인 로봇')
}

test('에셋 만드는 동안 실행 목록은 읽을 수 있고 다른 화면으로 떠나지 않는다', async () => {
  const fixture = await lnFixture('만들기와 몸 그림')
  try {
    const gate = resolve(fixture.dir, 'release-sketch')
    await fixture.ai.setPlan({ holdFile: gate, sketch: [sample, sample] })
    await fixture.run(async (page, app) => {
      await sketch(page)
      await button(page, '몸 그림 요청').click()
      await expect(page.getByRole('region', { name: '몸 그림 후보' })).toBeVisible()
      await hold(app, STAGE_SETUP_IPC.createCharacter, '캐릭터 생성 시험 오류')
      await openNewAsset(page)
      await button(page, '여러 개 한꺼번에').click()
      await page.getByLabel('1번째 이름').fill('로봇')
      await page.getByLabel('1번째 요청 글').fill('파란 로봇')
      await button(page, /^1개 만들기/).click()
      await expect(button(page, '라이브러리')).toBeDisabled()
      await page.locator('.top-runs > button').click()
      const menu = page.getByRole('list', { name: '도는 실행' })
      await expect(menu).toContainText('몸 그림')
      const go = menu.getByRole('button', { name: '그 화면으로' })
      await expect(go).toBeDisabled()
      await expect(button(page, '다른 라이브러리 열기')).toBeHidden()
      await release(app)
      await expect(page.locator('.batch-results')).toContainText('캐릭터 생성 시험 오류')
      await expect(go).toBeEnabled()
      await writeFile(gate, '')
    })
  } finally { await fixture.dispose() }
})

test('탭을 바꿔도 몸 그림 입력과 뒤늦게 받은 오류가 남는다', async () => {
  const fixture = await lnFixture('몸 그림 작성')
  try {
    await fixture.run(async (page, app) => {
      await hold(app, BODY_SKETCH_IPC.start, '몸 그림 시험 오류')
      await sketch(page)
      await tab(page, '자세·동작').click()
      await tab(page, '몸 틀').click()
      await expect(page.getByLabel('몸 틀 이름')).toHaveValue('여섯 발')
      await expect(page.getByLabel('몸 설명')).toHaveValue('다리가 여섯인 로봇')
      await button(page, '몸 그림 요청').click()
      await tab(page, '자세·동작').click()
      await tab(page, '몸 틀').click()
      await release(app)
      await expect(page.getByText('몸 그림 요청 실패')).toBeVisible()
      await expect(page.getByLabel('몸 설명')).toHaveValue('다리가 여섯인 로봇')
    })
  } finally { await fixture.dispose() }
})

test('몸 그림 응답이 다른 탭을 가로채지 않고 돌아오면 후보가 보인다', async () => {
  const fixture = await lnFixture('몸 그림 응답')
  try {
    await fixture.ai.setPlan({ sketch: [sample, sample] })
    await fixture.run(async (page, app) => {
      await hold(app, BODY_SKETCH_IPC.start)
      await sketch(page)
      await button(page, '몸 그림 요청').click()
      await tab(page, '자세·동작').click()
      await release(app)
      const choices = page.locator('[aria-label="몸 그림 후보"]')
      await expect(choices).toHaveCount(1)
      await expect(tab(page, '자세·동작')).toHaveAttribute('aria-selected', 'true')
      await tab(page, '몸 틀').click()
      await expect(choices).toBeVisible()
    })
  } finally { await fixture.dispose() }
})

test('늦게 끝난 몸 틀 복사가 먼저 열린 동작 편집기를 바꾸지 않는다', async () => {
  const fixture = await lnFixture('몸 틀과 동작 복사')
  try {
    await fixture.run(async (page, app) => {
      await hold(app, MANNEQUIN_LIBRARY_IPC.startBody)
      await tab(page, '몸 틀').click()
      await button(page, '복사해 새 몸 틀 만들기').click()
      await tab(page, '자세·동작').click()
      await button(page, '복사해 새 동작 만들기').click()
      await expect(page.locator('.ed-title')).toHaveText('내 동작 · 편집기')
      await release(app)
      // Cross the IPC boundary again, then wait for the renderer to paint the released reply.
      await page.evaluate(async () => {
        await window.aixel.currentLibrary()
        await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      })
      await expect(page.locator('.ed-title')).toHaveText('내 동작 · 편집기')
    })
  } finally { await fixture.dispose() }
})
