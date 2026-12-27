import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { button, lnFixture } from './w74LnFixture'

test('방향 단계에서 필요한 기본 모형을 확정하고 그리기로 이어 간다', async () => {
  const fixture = await lnFixture('방향 모형')
  try {
    const root = fixture.library.root
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    })
    const { asset } = await createCharacter(root, { name: '모루', request: '사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
    const box = blankImage(64, 64)
    for (let y = 8; y < 56; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box), 'png')), 'human')
    await pixel.commitVersion('human')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box), 'png')), 'human')
    await touch.commitVersion('human')
    await fixture.run(async page => {
      await button(page, '모루').click()
      const step = (id: string) => page.locator(`.ws-map .ws-tab[data-tab="${id}"]`)
      await expect(step('blocks')).toHaveAttribute('data-status', '필요')
      await step('directions').click()
      await expect(step('blocks')).toHaveAttribute('data-status', '필요')
      await expect(page.locator('.ws-todo')).toContainText('몸의 비율')
      await button(page, '기본 모형 확정').click()
      await expect(step('blocks')).toHaveAttribute('data-status', '끝')
      await expect(page.locator('.ws-next')).toContainText('그리기')
    })
  } finally {
    await fixture.dispose()
  }
})
