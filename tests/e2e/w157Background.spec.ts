import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { publishedFile, readPublishedBundle } from '../../src/core/exportBundle'
import { createLibrary, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { BACKGROUND_PAINT_STAGE, type PaintDocument } from '../../src/shared/paint'
import { openNewAsset, openStart } from './newAsset'

function skyline(width: number, height: number): Buffer {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ridge = Math.round(height * (0.62 + 0.15 * Math.cos(x * 4 * Math.PI / (width - 1))))
      const color = y === ridge - 1 ? [183, 99, 61, 130] : y >= ridge ? [36, 57, 72, 255] : [24 + Math.floor(y / 4), 42, 65, 255]
      image.data.set(color, (y * width + x) * 4)
    }
  }
  image.data.set([173, 44, 29, 3], 4)
  return encodePng(image)
}

test('배경의 기준 크기, 가로 이음새, 확정과 보내기', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w157-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '배경 시험')
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'user-data')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('배경').click()
      await expect(button('1920×1080')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('textbox', { name: '요청 글' })).toHaveCount(0)
      await openStart(page)
      const png = skyline(640, 300)
      await page.locator('.new-file input').setInputFiles({ name: '노을.png', mimeType: 'image/png', buffer: png })
      await page.keyboard.press('Escape')
      await button('기준 크기 · 640×300').click()
      await page.screenshot({ path: info.outputPath('background-size.png') })
      await button('에셋 만들기').click()
      await button('2D 편집기 열기').click()
      const seam = button('가로 이음새 보기')
      await expect(seam).toBeEnabled()
      await seam.click()
      const paired = page.getByLabel('배경 두 장을 이은 미리 보기')
      await expect(paired).toBeVisible()
      expect(await paired.evaluate((canvas: HTMLCanvasElement) => {
        const context = canvas.getContext('2d')!
        const first = context.getImageData(0, 0, canvas.width / 2, canvas.height).data
        const second = context.getImageData(canvas.width / 2, 0, canvas.width / 2, canvas.height).data
        return first.some((value, i) => i % 4 === 3 && value > 0) && first.every((value, i) => value === second[i])
      })).toBe(true)
      await page.screenshot({ path: info.outputPath('background-seam.png') })
      await button('편집으로 돌아가기').click()
      await expect(page.locator('.pe-canvas')).toBeVisible()
      await expect(button('판 확정')).toBeEnabled()
      await button('판 확정').click()
      await expect(button('판 확정')).toBeDisabled()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      expect(asset.meta).toMatchObject({ kind: 'background', method: 'paint' })
      const store = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
      await expect.poll(() => store.listVersions()).toEqual([1])
      const version = await store.readVersion(1)
      expect(version.document.canvas).toEqual({ width: 640, height: 300 })
      expect(version.document).not.toHaveProperty('repeat')
      await button('단계 화면으로').click()
      await button('2D 편집기 열기').click()
      await expect(seam).toHaveAttribute('aria-pressed', 'false')
      await button('단계 화면으로').click()
      await button('게임에 보내기').click()
      const send = page.getByRole('dialog', { name: /게임에 보내기|확인 칸/ })
      if (await send.isVisible()) await send.getByRole('button', { name: /^(게임에 )?보내기$/ }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      expect(bundle.exportJson).toMatchObject({ kind: 'background', version: 2, motions: {} })
      expect(Object.keys(bundle.exportJson.files).sort()).toEqual(['asset.json', 'background.png'])
      expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString())).toEqual({ kind: 'background', version: 1 })
      const exported = decodePng(await publishedFile(bundle, 'background.png'))
      expect([exported.width, exported.height]).toEqual([640, 300])
      expect(Array.from(exported.data.subarray(4, 8))).toEqual([173, 44, 29, 3])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
