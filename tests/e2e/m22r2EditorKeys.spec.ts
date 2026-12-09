import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

test('팝업이 Delete를 먼저 받고, 재생을 멈춘 Delete는 떼기 전까지 칸을 지우지 않는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m22r2-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const path = join(temp, 'base.png')
    const red = '#c0602e'
    const image = blankImage(24, 16)
    setPixel(image, 2, 2, red)
    await writeFile(path, encodePng(image))
    const { assetId } = await importPicture(lib, path, { name: '키 순서', palette: [red] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const { document: doc } = await stage.readDraft()
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('no pixel layer')
    await stage.applyEdit({ author: 'tool:test', reason: '두번째 컷', baseHash: documentHash(doc), changes: [
      { type: 'value', path: ['frames'], before: doc.frames as never, after: [...doc.frames, { id: 'f2', durationMs: 120 }] as never },
      { type: 'value', path: ['layers', 0, 'cels'], before: layer.cels as never, after: { ...layer.cels, f2: layer.cels.f1 } as never }
    ] })
    const draftHash = async (): Promise<string> => documentHash((await stage.readDraft()).document)
    const before = await draftHash()
    const userData = join(temp, 'user')
    await mkdir(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(6000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '키 순서', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기' }).click()
      const play = page.locator('.ed-bar').getByRole('button', { name: '재생', exact: true })
      const cut = page.locator('.ed-cut-chip')
      const palette = page.getByLabel('마우스 옆 팔레트', { exact: true })
      const stopped = page.getByText('재생을 멈췄습니다. 고치던 컷에서 다시 눌러 주세요', { exact: true })
      await play.click()
      await expect(cut).toContainText('재생 중')
      await page.keyboard.down('p')
      await expect(palette).toBeVisible()
      await page.keyboard.down('p')
      await page.keyboard.up('p')
      await expect(palette).toBeVisible()
      await page.keyboard.press('Delete')
      await expect(palette).toBeVisible()
      await expect(cut).toContainText('재생 중')
      await page.keyboard.press('Escape')
      await expect(palette).toHaveCount(0)
      await expect(cut).toContainText('재생 중')
      await page.keyboard.press('Delete')
      await expect(cut).not.toContainText('재생 중')
      await expect(stopped).toBeVisible()
      expect(await draftHash()).toBe(before)

      await page.keyboard.press('m')
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      await page.mouse.click(box.x + 2.5 * zoom, box.y + 2.5 * zoom)
      await expect(page.getByRole('toolbar', { name: '고른 영역' })).toBeVisible()
      await play.click()
      await expect(cut).toContainText('재생 중')
      await page.keyboard.down('Delete')
      await expect(cut).not.toContainText('재생 중')
      await page.keyboard.down('Delete')
      await page.keyboard.up('Delete')
      await expect(stopped).toBeVisible()
      expect(await draftHash()).toBe(before)
      await page.keyboard.press('Delete')
      await expect.poll(draftHash).not.toBe(before)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
