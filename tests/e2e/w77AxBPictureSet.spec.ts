import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createAsset } from '../../src/core/asset'
import { PICTURE_SET_METHOD } from '../../src/core/methods/pictureSet'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { chooseFile, lnFixture } from './w74LnFixture'

test('그림 세트 넣기가 PNG와 폴더의 실제 컷 수를 표시한다', async () => {
  const fixture = await lnFixture('그림 세트 넣기')
  try {
    await createAsset(fixture.library, { kind: 'character', method: PICTURE_SET_METHOD, name: '시작 그림' })
    const folder = join(fixture.dir, '그림 모음')
    await mkdir(folder)
    const png = join(folder, 'one.png')
    const image = blankImage(2, 2)
    setPixel(image, 0, 0, '#2a5a7a')
    await writeFile(png, encodePng(image))
    await writeFile(join(folder, 'two.png'), encodePng(image))
    await writeFile(join(folder, 'set.json'), JSON.stringify({
      schemaVersion: 1, view: 'side', baseDirection: 'single', anchor: null, loop: true,
      directions: [{ id: 'single', frames: [{ file: 'one.png', durationMs: 100 }, { file: 'two.png', durationMs: 100 }] }]
    }))

    await fixture.run(async (page, app) => {
      const asset = page.getByRole('button', { name: '시작 그림', exact: true })
      await asset.click()
      const card = page.locator('section.card').filter({ has: page.getByRole('heading', { name: '그림 세트 넣기' }) })
      const status = card.getByRole('status')
      await expect(status).toHaveText('그림 없음')
      await chooseFile(app, png)
      await card.getByRole('button', { name: 'PNG 고르기' }).click()
      await expect(status).toHaveText('가져온 그림 · 방향 1 · 컷 1장')
      await chooseFile(app, folder)
      // 넣은 그림을 바꾸기 전에 묻는다. 취소하면 그대로다.
      const replace = card.getByRole('button', { name: '폴더 고르기' })
      let asked = ''
      page.once('dialog', async (dialog) => { asked = dialog.message(); await dialog.dismiss() })
      await replace.click()
      expect(asked).toBe('작업본의 그림을 바꿀까요?')
      await expect(status).toHaveText('가져온 그림 · 방향 1 · 컷 1장')
      page.once('dialog', (dialog) => dialog.accept())
      await replace.click()
      await expect(status).toHaveText('가져온 그림 · 방향 1 · 컷 2장')
      await page.locator('.top').getByRole('button', { name: '라이브러리' }).click()
      await asset.click()
      await expect(status).toHaveText('가져온 그림 · 방향 1 · 컷 2장')
    })
  } finally {
    await fixture.dispose()
  }
})
