import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import type { AixelRunsApi } from '../../src/shared/runs'
import { STAGE_IPC } from '../../src/shared/stages'
import { toStageScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'

const SRC = resolve('tests/fixtures/m2-design')
const box = (page: Page, label: string) => page.locator('.strip-box', { hasText: label })

async function withCleanStage(
  name: string,
  verify: (page: Page, app: Awaited<ReturnType<typeof electron.launch>>, asset: Awaited<ReturnType<typeof openAsset>>, ai: Awaited<ReturnType<typeof prepareFakeAi>>) => Promise<void>
): Promise<void> {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '기사', request: '빨간 깃털을 단 기사', gameId: null })
    await appendDesignCandidates({ root, assetId: asset.meta.assetId, stageId: '01-design' }, [
      { file: join(SRC, 'cand1.png'), tool: 'codex' },
      { file: join(SRC, 'cand2.png'), tool: 'codex' }
    ])
    const ai = await prepareFakeAi(resolve(fixture.userData, '..'))
    await mkdir(fixture.userData)
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({
      workspaceOptOut: true,
      pythonPath: process.env.AIXEL_TEST_PYTHON, agyDraw: false,
      runDefaults: { codex: { account: ai.env.CODEX_HOME, model: 'test-default-model' } }
    }))
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...ai.env } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (label: string) => page.getByRole('button', { name: label, exact: true })
    await button('기사').click()
    await toStageScreen(page, '디자인')
    await page.locator('.cand').nth(1).click()
    await button('시안 2로 확정').click()
    await box(page, '픽셀').click()
    await button('실행').click()
    await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
    await button('받기').click()
    await button('1판으로 확정').click()
    await box(page, '정리').click()
    await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
    await button('받기').click()
    await button('1판으로 확정').click()
    await expect(box(page, '정리')).toContainText('1판 확정')
    await verify(page, app, asset, ai)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
}

test('P05 같은 픽셀 결과는 새 판을 만들지 않고, 정리는 이전 픽셀 판을 다시 쓸 수 있다', async () => {
  test.setTimeout(180_000)
  await withCleanStage('앞 판 변경과 예전 판 다시 쓰기', async (page, _app, asset) => {
    const button = (label: string) => page.getByRole('button', { name: label, exact: true })
    const accept = button('받기')
    const clean = new StageStore<PixelDocument>(asset, '03-clean')
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const countCleanRuns = () => page.evaluate(async ({ root, id }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      return (await aixelRuns.assetRuns(root, id)).filter((run) => run.target.stageId === '03-clean').length
    }, { root: asset.lib.root, id: asset.meta.assetId })
    await box(page, '손질').click()
    await button('1판으로 확정').click()
    await box(page, '픽셀').click()
    const before = await countCleanRuns()
    await expect(page.getByRole('tab', { name: '처음부터 다시' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tab', { name: '이유만 적고 다시' })).toHaveCount(0)
    await button('픽셀 다시 계산').click()
    await expect(accept).toBeEnabled({ timeout: 60_000 })
    await accept.click()
    await expect(page.locator('.confirm-note')).toContainText('같은 결과라 새 판을 만들지 않았습니다.')
    expect(await pixel.listVersions()).toEqual([1])
    expect(await countCleanRuns()).toBe(before)

    await box(page, '디자인').click()
    await page.locator('.cand').first().click()
    await button('시안 1로 확정').click()
    await box(page, '픽셀').click()
    await page.getByRole('button', { name: /디자인 2판에서 다시 시작/ }).click()
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await button('픽셀 다시 계산').click()
    await expect(accept).toBeEnabled({ timeout: 60_000 })
    await accept.click()
    await button('2판으로 확정').click()
    await box(page, '정리').click()
    await expect(accept).toBeEnabled({ timeout: 60_000 })
    await accept.click()
    await button('2판으로 확정').click()
    await box(page, '손질').click()
    await expect(page.locator('.pic-summary')).toContainText('정리 1판과 2판이 다른 칸')
    await expect(page.locator('.stage-message')).toContainText('정리 1판 → 2판')
    await expect(button('밀어 보기')).toBeDisabled()

    await box(page, '정리').click()
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await page.locator('select', { has: page.locator('option', { hasText: '최신 판' }) }).selectOption('1')
    await expect(page.locator('.card', { hasText: '다시 요청' })).toContainText('픽셀 1판에서 새로')
    await button('정리 다시 계산').click()
    await expect(accept).toBeEnabled({ timeout: 60_000 })
    await accept.click()
    await button('3판으로 확정').click()
    await expect(box(page, '정리')).toContainText('3판 확정')
    const first = await pixel.readVersion(1)
    expect((await clean.readVersion(3)).inputs).toEqual([
      { assetId: asset.meta.assetId, stageId: '02-pixel', version: 1, hash: first.documentHash }
    ])
    await button('라이브러리').click()
    await expect(page.locator('.lib-state .chip')).toHaveText('앞 판 바뀜')
  })
})

test('P08 결과를 받아들인 직후 새 작업본으로 다시 요청하고 취소한다', async () => {
  test.setTimeout(120_000)
  await withCleanStage('받아들인 작업본으로 다시 요청', async (page, app, asset, ai) => {
    const button = (label: string) => page.getByRole('button', { name: label, exact: true })
    await box(page, '손질').click()
    await page.getByRole('tab', { name: '이유만 적고 다시' }).click()
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const old = await touch.readDraft()
    const body = old.document.layers.find((layer) => layer.id === 'body')
    if (!body) throw new Error('몸 그림이 없습니다')
    const grid = await layerGrid(old.document, { blobs: asset.blobs }, body, 'f1')
    const i = grid.cells.findIndex((color) => color !== null)
    expect(i).toBeGreaterThanOrEqual(0)
    const before = grid.cells[i]
    const after = old.document.palette.find((color) => color !== before)
    if (!after) throw new Error('바꿀 색이 없습니다')
    const point = { x: i % grid.width, y: Math.floor(i / grid.width) }
    const reason = page.getByPlaceholder('무엇이 아쉬운지 적어 주세요')
    const redo = page.getByRole('button', { name: /^\S+(와 agy)?에 다시 요청$/ })
    await ai.setPlan({ edits: [[{ ...point, before, after }]] })
    await reason.fill('한 칸의 색을 바꿉니다')
    await redo.click()
    const accept = button('받기')
    await expect(accept).toBeEnabled({ timeout: 40_000 })
    await app.evaluate(({ BrowserWindow }, channel) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      const send = contents.send
      contents.send = function (name, ...args) {
        if (name !== channel) send.call(this, name, ...args)
      }
      const scope = globalThis as typeof globalThis & { resumeStageUpdates?: () => void }
      scope.resumeStageUpdates = () => { contents.send = send }
    }, STAGE_IPC.changed)
    await accept.click()
    await expect(accept).toHaveCount(0)
    const acceptedHash = documentHash((await touch.readDraft()).document)
    expect(acceptedHash).not.toBe(documentHash(old.document))

    await ai.setPlan({ edits: [[{ ...point, before: after, after: before }]], waitAfterFirstMs: 15_000 })
    await reason.fill('다시 한 번 확인합니다')
    await redo.click()
    const cancel = button('실행 취소')
    await expect(cancel).toBeVisible({ timeout: 30_000 })
    const lastRun = () => page.evaluate(async ({ root, id }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      return (await aixelRuns.assetRuns(root, id)).find((run) => run.target.stageId === '04-touch' && run.state !== 'done')
    }, { root: asset.lib.root, id: asset.meta.assetId })
    await expect.poll(async () => (await lastRun())?.baseHash).toBe(acceptedHash)
    await app.evaluate(() => {
      const scope = globalThis as typeof globalThis & { resumeStageUpdates?: () => void }
      scope.resumeStageUpdates?.()
    })
    await cancel.click()
    await expect(page.locator('.stage-message')).toContainText('취소했습니다')
    await expect.poll(async () => (await lastRun())?.state).toBe('canceled')
    await expect(accept).toHaveCount(0)
    expect(documentHash((await touch.readDraft()).document)).toBe(acceptedHash)
    expect(await touch.listVersions()).toEqual([])
  })
})

test('K02 옛 손질 편집기에서 정리 제안을 받고 건너뛴 뒤, 정한 계정과 모델로 요청한다', async () => {
  test.setTimeout(120_000)
  await withCleanStage('옛 손질 편집기', async (page, app, asset, ai) => {
    const button = (label: string) => page.getByRole('button', { name: label, exact: true })
    await box(page, '손질').click()
    await button('직접 고치기').click()
    await expect(page.locator('h1')).toContainText('손질 · 편집기')
    await page.getByRole('button', { name: /^검사/ }).click()
    await page.locator('.ed-check-row').first().click()
    await page.locator('.ed-proposal').getByRole('button', { name: /둘레와 색이 다른 칸 \d+픽셀/ }).click()
    const remaining = async () => Number((await page.locator('.ed-proposal-text').textContent())?.match(/남은 (\d+)픽셀/)?.[1])
    const left = await remaining()
    expect(left).toBeGreaterThan(2)
    for (const [i, action] of ['이 픽셀 받기', '건너뛰기', '이 픽셀 받기'].entries()) {
      await button(action).click()
      await expect.poll(remaining).toBe(left - i - 1)
    }
    await expect(page.locator('.ed-history')).toContainText('둘레에서 가장 많은 색으로 맞춥니다')

    await app.evaluate(() => { delete process.env.CODEX_HOME })
    await ai.setPlan({ edits: [], expectedModel: 'test-editor-model', expectedAccount: ai.env.CODEX_HOME })
    await button('AI에게 다시 요청').click()
    const form = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
    await expect(form.getByRole('combobox', { name: '계정', exact: true })).toHaveValue(ai.env.CODEX_HOME)
    await expect(form.getByLabel('모델', { exact: true })).toHaveValue('test-default-model')
    await form.getByLabel('고칠 이유').fill('손질 작업본을 한 번 확인해 주세요')
    await form.getByLabel('모델', { exact: true }).fill('test-editor-model')
    await form.getByRole('button', { name: '다시 요청', exact: true }).click()
    await button('단계 화면으로').click()
    await expect(button('받기')).toBeEnabled({ timeout: 30_000 })
    const result = page.locator('.card', { has: page.getByRole('heading', { name: /^실행 \d+ 결과/ }) })
    await expect(result).toContainText(`계정 ${ai.env.CODEX_HOME} · 모델 test-editor-model`)
    await button('버리기').click()
    await expect(button('받기')).toHaveCount(0)

    const checks = page.locator('.checks-folded')
    const recheck = button('다시 검사')
    await expect(recheck).toBeEnabled()
    await recheck.click()
    await expect(checks.getByText('검사 최신', { exact: true })).toBeVisible({ timeout: 60_000 })
    await checks.getByRole('button', { name: '펼치기', exact: true }).click()
    const marked = page.getByRole('button', { name: /^\d+ 둘레와 색이 다른 칸/ })
    await marked.click()
    await expect(marked).toHaveAttribute('aria-pressed', 'true')
    await expect(recheck).toBeDisabled()
    expect(await new StageStore(asset, '04-touch').listVersions()).toEqual([])
  })
})
