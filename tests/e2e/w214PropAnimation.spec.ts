import { expect, test } from '@playwright/test'
import { cp, mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { button, lnFixture } from './w74LnFixture'
import { openStage } from './w82Tabs'

for (const mode of ['edit', 'send', 'keep draft']) test(`makes a prop and sends goal cuts · ${mode}`, async ({}, testInfo) => {
  const pending = mode === 'send'
  const fixture = await lnFixture('성공 연출 시험')
  try {
    const root = fixture.library.root
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'clock.json'), {
      schemaVersion: 1, gameId: 'clock', name: '태엽 시험', version: 1, view: 'side', camera: 'side', tileSize: { width: 16, height: 16 },
      palette: null, style: null, referenceHeight: null, characters: [], items: []
    })
    const { asset } = await createKindAsset({ root, name: '태엽', request: '작은 태엽', gameId: 'clock',
      settings: { kind: 'item', item: { size: 24, held: false, madeFor: null } } })
    const [copper, shadow] = ['#c0602e', '#412b27']
    const image = blankImage(24, 24)
    for (let y = 5; y < 21; y++) for (let x = 6; x < 17; x++) setPixel(image, x, y, x === 6 || x === 16 || y === 5 || y === 20 ? shadow : copper)
    const doc = pixelDocument(24, 24, [copper, shadow], await asset.blobs.put(encodePng(image), 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human')
    const pin = versionRef(asset, await touch.commitVersion('human'))
    const finish = new StageStore<PixelDocument>(asset, '05-item')
    await finish.createDraft({ ...doc, finish: { kind: 'item', grip: null } }, 'human', { inputs: [pin], startedFrom: pin })
    await finish.commitVersion('human')
    const before = new Set(await readdir(libraryPaths.assets(root)))

    await fixture.run(async (page, app) => {
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      })
      await button(page, '태엽').click()
      await openStage(page, /^마무리$/)
      await expect(button(page, '성공 연출')).toHaveCount(0)
      await button(page, '이 판으로 소품 만들기').click()
      const dialog = page.getByRole('dialog', { name: '이 판으로 소품 만들기' })
      await expect(dialog.getByText('그림판 32×32px · 기준점 16, 32')).toBeVisible()
      await dialog.getByLabel('새 소품 이름').fill('멈춘 태엽')
      await page.screenshot({ path: testInfo.outputPath('prop-from-item.png') })
      await button(page, '소품 만들기').click()
      await expect(dialog).toHaveCount(0)
      await expect(page.getByText('태엽 1판', { exact: true })).toBeVisible()
      await expect(button(page, '배치 애니메이션')).toHaveCount(0)
      // The copy floats above the bottom row and checks itself when it opens.
      await expect(page.getByText('막힘 0')).toBeVisible({ timeout: 20_000 })
      await page.screenshot({ path: testInfo.outputPath('copied-prop.png') })

      await button(page, '성공 연출').click()
      const confirm = button(page, '성공 연출 확정')
      await expect(confirm).toBeDisabled()
      await button(page, '컷 복제').hover()
      await expect(page.getByRole('tooltip')).toContainText('컷 복제')
      await page.screenshot({ path: testInfo.outputPath('copy-cut.png') })
      await button(page, '컷 복제').click()
      const columns = page.locator('.wt-column')
      await expect(columns).toHaveCount(2)
      const second = columns.nth(1).locator('.wt-cut')
      await expect(second).toHaveAttribute('aria-pressed', 'true')
      await page.screenshot({ path: testInfo.outputPath('copied-cut.png') })
      await button(page, shadow).click()
      const hit = await page.locator('.ed-hit').boundingBox()
      if (!hit) throw new Error('그림 캔버스를 찾을 수 없습니다.')
      await page.mouse.click(hit.x + hit.width * 16.5 / 32, hit.y + hit.height * 20.5 / 32)
      if (pending) {
        await app.evaluate(({ dialog }) => {
          dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox
        })
        await confirm.click()
        await expect(confirm).toBeEnabled()
      } else {
        await columns.first().locator('.wt-cut').click()
        await button(page, '재생').click()
        await expect(second).toHaveAttribute('aria-pressed', 'true')
        await expect(button(page, '재생')).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('goal-cuts.png') })
        await confirm.click()
        await expect(confirm).toBeDisabled()
      }
      if (mode === 'keep draft') {
        await button(page, '컷 더하기').click()
        await expect(columns).toHaveCount(3)
        await app.evaluate(({ dialog }) => {
          dialog.showMessageBox = (async (_win: Electron.BrowserWindow, options: Electron.MessageBoxOptions) => {
            const expected = ['지금 것 확정하고 보내기', '확정한 판만 보내기', '그만두기']
            if (options.cancelId !== 2 || options.buttons?.join() !== expected.join()) throw new Error('성공 연출 선택지를 확인하세요')
            return { response: 1, checkboxChecked: false }
          }) as typeof dialog.showMessageBox
        })
      }
      await button(page, '마무리로 돌아가기').click()
      await button(page, '게임에 보내기').click()
      if (pending) {
        await expect(page.getByText(/성공 연출.*확정하지 않았/)).toBeVisible({ timeout: 5000 })
        await app.evaluate(({ dialog }) => {
          dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
        })
        await button(page, '게임에 보내기').click()
      }
      if (mode === 'keep draft') {
        await expect(page.getByText(/보냈습니다/).first()).toBeVisible()
        await button(page, '성공 연출').click()
        await expect(columns).toHaveCount(3)
      } else await expect(button(page, '보냄')).toBeVisible()
    })

    const [made] = (await readdir(libraryPaths.assets(root))).filter((name) => !before.has(name))
    const bundle = fixture.bundleDir(made)
    const prop = JSON.parse(await readFile(join(bundle, 'prop.json'), 'utf8'))
    expect(prop).toMatchObject({ anchor: [16, 32], animation: { sheet: 'prop.animation.png', frameCount: 2, durations: [100, 100], loop: false } })
    const png = decodePng(await readFile(join(bundle, 'prop.png')))
    const sheet = decodePng(await readFile(join(bundle, 'prop.animation.png')))
    expect([sheet.width, sheet.height]).toEqual([64, 32])
    for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) expect(pixelAt(png, x + 4, y + 8)).toBe(pixelAt(image, x, y))
    expect([pixelAt(sheet, 16, 20), pixelAt(sheet, 48, 20)]).toEqual([copper, shadow])
    const keep = process.env.AIXEL_PROP_ANIMATION_EXPORTS
    if (keep) {
      await mkdir(keep, { recursive: true })
      await cp(bundle, join(keep, made), { recursive: true, force: false, errorOnExist: true })
    }
  } finally {
    await fixture.dispose()
  }
})
