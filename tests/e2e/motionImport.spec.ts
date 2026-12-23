import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import { decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { motionStageId, openMotion } from '../../src/core/stages/motions'
import { prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, spiritImage, workDir } from './w74Tasks'

test('방향별 첫 컷을 보고 PNG를 끌어 순서를 바꾼 뒤 확정한다', async ({}, testInfo) => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('J5 외부 PNG')
  try {
    const png = join(workDir(fixture), '기준.png')
    await writeFile(png, encodePng(spiritImage()))
    const { assetId } = await importPicture(fixture.library, png, { name: '시험 정령' })
    const asset = await openAsset(fixture.library, assetId)
    await new StageStore(asset, '04-touch').commitVersion('human')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '시험 정령').first().click()
      await button(page, '동작').click()
      await page.locator('.ws-stage-nav .ws-task').click()
      await page.getByRole('menuitem', { name: /동작 가져오기/ }).click({ timeout: 8000 })
      const dialog = page.getByRole('dialog', { name: '동작 가져오기' })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('input[type=file]')).toHaveCount(0)
      const files = ['w', 'e', 'n', 's', 'se', 'sw', 'ne', 'nw'].flatMap(dir => Array.from({ length: dir === 'e' ? 8 : 1 }, (_, index) => {
        const image = spiritImage(index === 0 ? [] : [[13, 32 + index]])
        setPixel(image, 3, 3, '#123456')
        image.data[(3 * image.width + 3) * 4 + 3] = 64
        return { name: `날기-${dir}-${index + 1}.png`, bytes: Array.from(encodePng(image)) }
      }))
      const transfer = await page.evaluateHandle(files => {
        const dt = new DataTransfer()
        for (const { name, bytes } of files) dt.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }))
        return dt
      }, files)
      await dialog.dispatchEvent('drop', { dataTransfer: transfer })
      const included = dialog.getByRole('region', { name: '사용할 방향' })
      const omitted = dialog.getByRole('region', { name: '제외할 방향' })
      await expect(included.locator('li')).toHaveText(['e'])
      await expect(included.locator('img')).toHaveCount(1)
      await expect(omitted.locator('li')).toHaveText(['n', 'ne', 'nw', 's', 'se', 'sw', 'w'])
      await expect(omitted.locator('img')).toHaveCount(7)
      await expect.poll(() => dialog.locator('img').evaluateAll(images => images.every(image => image instanceof HTMLImageElement && image.naturalWidth > 0))).toBe(true)
      const cuts = dialog.getByRole('list', { name: '컷 순서' })
      const first = cuts.getByText('날기-e-1.png', { exact: true })
      await first.dragTo(cuts.getByText('날기-e-3.png', { exact: true }))
      await expect(cuts.getByRole('listitem').nth(2)).toHaveText('날기-e-1.png')
      await dialog.getByRole('checkbox', { name: '외곽 부드럽게' }).uncheck()
      const path = process.env.AIXEL_E2E_SHOTS
      await page.screenshot({ path: path ? join(path, 'j5-png-directions.png') : testInfo.outputPath('png-directions.png') })
      await dialog.getByRole('button', { name: '동작으로 확정' }).click()
      await expect(dialog).toBeHidden()
      const { motions } = (await openAsset(fixture.library, assetId)).meta
      expect(Object.keys(motions)).toEqual(['날기'])
      const motion = await openMotion({ root: fixture.library.root, assetId, stageId: motionStageId(motions['날기']) })
      expect(motion.frames.map(({ durationMs }) => durationMs)).toEqual(Array(8).fill(100))
      const preview = decodePng(Buffer.from(motion.frames[0].preview.split(',')[1], 'base64'))
      expect(pixelAt(preview, 13, 33)).not.toBeNull()
      expect(pixelAt(preview, 3, 3)).toBeNull()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
