import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'

// M26 P2 리뷰 1–4: the editor's own handling, against a small palette backend set in the main process (the handlers
// are replaced, so the screen sees exactly these answers): palette `p` with #010203 and #123456, two assets whose
// request copies hold #010203 but only one paints it, and a save that answers after 900 ms.
async function open(): Promise<{ app: ElectronApplication; page: Page; temp: string }> {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-'))
  const lib = await createLibrary(join(temp, 'lib'), '시험')
  await writeTestSettings(join(temp, 'user-data'))
  const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await app.evaluate(({ ipcMain }) => {
    const state = { palette: { schemaVersion: 1, paletteId: 'p', name: '시험 팔레트', version: 1, colors: ['#010203', '#123456'], updatedAt: '' }, exports: 0 }
    ;(globalThis as unknown as { paletteTest: typeof state }).paletteTest = state
    const ok = (value: unknown): unknown => ({ ok: true, value })
    const assets = [
      { assetId: 'a1', name: '기사', version: 1, colors: ['#010203', '#123456'] },
      { assetId: 'a2', name: '마법사', version: 1, colors: ['#010203', '#123456'] }
    ]
    const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_e, ...args) => fn(...args))
    }
    handle('palettes:list', () => ok([{ ...state.palette, assetCount: 2, profiles: [] }]))
    handle('palettes:read', () => ok(state.palette))
    handle('palettes:usage', () => ok({ assets, profiles: [], colorAssetCounts: { '#010203': 1, '#123456': 2 } }))
    handle('palettes:preview-save', () => ok({ fromVersion: 1, toVersion: 2, changedColors: 1, assetCount: 2 }))
    handle('palettes:save', async (_root, _id, edit) => {
      await new Promise((r) => setTimeout(r, 900))
      const { name, colors } = edit as { name: string; colors: string[] }
      state.palette = { ...state.palette, name, colors, version: state.palette.version + 1 }
      return ok(state.palette)
    })
    handle('palettes:export-gpl', () => { state.exports += 1; return ok('/tmp/p.gpl') })
  })
  await page.reload()
  await page.getByRole('tab', { name: '팔레트', exact: true }).click()
  await page.getByRole('region', { name: '팔레트', exact: true }).getByRole('button', { name: '시험 팔레트' }).click()
  await expect(page.locator('h1')).toHaveText('시험 팔레트')
  return { app, page, temp }
}

const swatches = (page: Page): Promise<string[]> =>
  page.getByRole('region', { name: '색 목록', exact: true }).locator('button.ed-swatch:not(.pal-add)').evaluateAll((list) => list.map((b) => b.getAttribute('aria-label') ?? ''))

test('리뷰 1: typing a color one key at a time never keeps a half-typed color, and a duplicate blocks saving', async () => {
  const { app, page, temp } = await open()
  try {
    await page.getByRole('button', { name: '#010203' }).click()
    const value = page.getByLabel('색 값')
    await value.fill('')
    await value.pressSequentially('#123456')
    await expect(value).toHaveValue('#123456')
    expect(await swatches(page)).toEqual(['#010203', '#123456'])
    await expect(page.locator('button.pal-save')).toBeDisabled()
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('리뷰 2: editing is closed while a save runs, so nothing typed then is lost', async () => {
  const { app, page, temp } = await open()
  try {
    await page.getByRole('button', { name: '#010203' }).click()
    await page.getByLabel('색 값').fill('#abcdef')
    const save = page.locator('button.pal-save')
    await save.click()
    await expect(page.locator('.pal-note')).toContainText('1판 → 2판')
    await save.click()
    await expect(page.getByLabel('색 값')).toBeDisabled()
    await expect(page.getByLabel('팔레트 이름')).toBeDisabled()
    await expect(page.getByRole('button', { name: '색 더하기' })).toBeDisabled()
    await expect(page.locator('.sub:visible')).toContainText('2판 · 2색')
    await expect(page.getByLabel('색 값')).toBeEnabled()
    expect(await swatches(page)).toEqual(['#abcdef', '#123456'])
    await page.locator('.crumb-link').filter({ hasText: /^팔레트$/ }).click()
    await expect(page.getByRole('tabpanel', { name: '팔레트', exact: true })).toBeVisible()
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('리뷰 3: .gpl export with unsaved edits is refused with why, so the file never holds other colors than the screen', async () => {
  const { app, page, temp } = await open()
  try {
    await page.getByRole('button', { name: '#010203' }).click()
    await page.getByLabel('색 값').fill('#abcdef')
    await expect(page.getByRole('button', { name: '.gpl 내보내기' })).toBeDisabled()
    expect(await app.evaluate(() => (globalThis as unknown as { paletteTest: { exports: number } }).paletteTest.exports)).toBe(0)
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('리뷰 4: 「이 색을 쓰는 에셋」 counts assets that paint the color, not request copies that list it', async () => {
  const { app, page, temp } = await open()
  try {
    await page.getByRole('button', { name: '#010203' }).click()
    await expect(page.getByRole('region', { name: '고른 색' })).toContainText('쓰는 에셋 1개')
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('저장 전에는 취소와 위 막대에서 변경을 버릴지 묻는다', async () => {
  const { app, page, temp } = await open()
  try {
    const name = page.getByLabel('팔레트 이름')
    await name.fill('고친 팔레트')
    for (const leave of [
      page.getByRole('button', { name: '취소', exact: true }),
      page.locator('.crumb-link').filter({ hasText: /^라이브러리$/ }),
      page.locator('.crumb-link').filter({ hasText: /^팔레트$/ })
    ]) {
      await Promise.all([
        page.waitForEvent('dialog').then(async (dialog) => {
          await dialog.dismiss()
          expect(dialog.message()).toBe('저장하지 않은 팔레트 변경을 버릴까요?')
        }),
        leave.click()
      ])
      await expect(name).toHaveValue('고친 팔레트')
    }
    page.once('dialog', (dialog) => void dialog.accept())
    await page.getByRole('button', { name: '취소', exact: true }).click()
    await expect(page.getByRole('tabpanel', { name: '팔레트', exact: true })).toBeVisible()
  } finally {
    await app.close()
    await rm(temp, { recursive: true, force: true })
  }
})
