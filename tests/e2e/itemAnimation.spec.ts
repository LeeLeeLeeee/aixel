import { expect, test } from '@playwright/test'
import { cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { button, lnFixture } from './w74LnFixture'
import { openStage } from './w82Tabs'

test('edits, previews and sends a placement animation from the item finish without poses', async ({}, testInfo) => {
  const fixture = await lnFixture('배치 애니메이션 시험')
  try {
    const root = fixture.library.root
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'clock.json'), {
      schemaVersion: 1, gameId: 'clock', name: '태엽 시험', version: 1, view: 'side', camera: 'side', tileSize: null,
      palette: null, style: null, referenceHeight: null, characters: [], items: []
    })
    const { asset } = await createKindAsset({ root, name: '태엽', request: '작은 태엽', gameId: 'clock',
      settings: { kind: 'item', item: { size: 16, held: true, madeFor: null } } })
    const image = blankImage(16, 16)
    const copper = '#c0602e'
    const shadow = '#412b27'
    const spring = ['..cccc..', '.cddddc.', 'cd....dc', 'cd.cc.dc', 'cd.cd.dc', 'cd.cddc.', '.c.ccc..', '..cc....']
    for (const [y, row] of spring.entries()) {
      for (const [x, cell] of [...row].entries()) {
        if (cell !== '.') setPixel(image, x + 4, y + 4, cell === 'c' ? copper : shadow)
      }
    }
    const doc = pixelDocument(16, 16, [copper, shadow], await asset.blobs.put(encodePng(image), 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human')
    const pin = versionRef(asset, await touch.commitVersion('human'))
    const finish = new StageStore<PixelDocument>(asset, '05-item')
    await finish.createDraft({ ...doc, finish: { kind: 'item', grip: { x: 7, y: 10 }, hold: { hand: 'right', layer: 'back' } } },
      'human', { inputs: [pin], startedFrom: pin })
    const original = await finish.commitVersion('human')

    const bundle = fixture.bundleDir(asset.meta.assetId)
    await fixture.run(async (page, app) => {
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      })
      await button(page, '태엽').click()
      await openStage(page, /^마무리$/)
      await button(page, '게임에 보내기').click()
      await expect(button(page, '보냄')).toBeVisible()
      expect(JSON.parse(await readFile(join(bundle, 'item.json'), 'utf8')).animation).toBeUndefined()
      await button(page, '배치 애니메이션').click()
      const confirm = button(page, '애니메이션 확정')
      await expect(confirm).toBeDisabled()
      await button(page, '컷 더하기').click()
      const columns = page.locator('.wt-column')
      await expect(columns).toHaveCount(2)
      const second = columns.nth(1).locator('.wt-cut')
      await second.click()
      await button(page, copper).click()
      const hit = await page.locator('.ed-hit').boundingBox()
      if (!hit) throw new Error('그림 캔버스를 찾을 수 없습니다.')
      await page.mouse.click(hit.x + hit.width * 0.4, hit.y + hit.height * 0.4)
      for (const [index, ms] of [[1, 500], [2, 650]]) {
        await button(page, `컷 ${index} 시간 직접 적기`).click()
        const time = page.getByLabel(`컷 ${index} 시간(ms)`, { exact: true })
        await time.fill(String(ms))
        await time.press('Enter')
        await expect(button(page, `컷 ${index} 시간 직접 적기`)).toHaveText(`${ms}ms`)
      }
      const repeat = button(page, '반복')
      await expect(repeat).toHaveAttribute('aria-pressed', 'true')
      await repeat.click()
      await expect(repeat).toHaveAttribute('aria-pressed', 'false')
      await columns.first().locator('.wt-cut').click()
      await button(page, '재생').click()
      await expect(button(page, '멈춤')).toBeVisible()
      await expect(second).toHaveAttribute('aria-pressed', 'true')
      await expect(button(page, '재생')).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('item-animation.png') })
      await confirm.click()
      await expect(confirm).toBeDisabled()
      await expect(page.getByText('1판으로 확정했습니다', { exact: true })).toBeVisible()
      await button(page, '마무리로 돌아가기').click()
      await button(page, '배치 애니메이션').click()
      await expect(columns).toHaveCount(2)
      await expect(repeat).toHaveAttribute('aria-pressed', 'false')
      await button(page, '마무리로 돌아가기').click()
      await button(page, '게임에 보내기').click()
      await expect(button(page, '보냄')).toBeVisible()
    })

    const item = JSON.parse(await readFile(join(bundle, 'item.json'), 'utf8'))
    expect(item).toEqual({ size: 16, grip: [7, 10], hold: { hand: 'right', layer: 'back' },
      animation: { sheet: 'item.animation.png', frameCount: 2, durations: [500, 650], loop: false } })
    const icon = decodePng(await readFile(join(bundle, 'item.png')))
    const sheetBytes = await readFile(join(bundle, 'item.animation.png'))
    const sheet = decodePng(sheetBytes)
    expect([sheet.width, sheet.height]).toEqual([32, 16])
    expect(icon.data).toEqual(image.data)
    expect(pixelAt(sheet, 6, 6)).toBeNull()
    expect(pixelAt(sheet, 22, 6)).toBe(copper)
    const exported = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
    expect(exported.exportVersion).toBe(2)
    expect(exported.files['item.animation.png']).toBe(sha256(sheetBytes))
    expect((await finish.latestVersion())?.documentHash).toBe(original.documentHash)
    const keep = process.env.AIXEL_ITEM_ANIMATION_EXPORTS
    if (keep) {
      await mkdir(keep, { recursive: true })
      await cp(bundle, join(keep, asset.meta.assetId), { recursive: true, force: false, errorOnExist: true })
    }
  } finally {
    await fixture.dispose()
  }
})
