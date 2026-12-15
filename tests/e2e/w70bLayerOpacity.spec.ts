import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

const DARK = '#14121a'
const RED = '#c0602e'

/** The art canvas's rgba at the middle of a picture cell. */
const seen = (page: Page, x: number, y: number): Promise<number[]> => page.locator('canvas.ed-layer').evaluate((canvas: HTMLCanvasElement, [cx, cy]) => {
  const zoom = canvas.width / 24
  return Array.from(canvas.getContext('2d')?.getImageData(cx * zoom + Math.floor(zoom / 2), cy * zoom + Math.floor(zoom / 2), 1, 1).data ?? [])
}, [x, y])

test('W70b 레이어 투명도: 편집기에서만 옅게 보이고, 칠하는 동안은 진하게, 다시 열어도 남는다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w70b-opacity-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(24, 16)
    for (let x = 4; x < 12; x++) setPixel(image, x, 8, DARK)
    setPixel(image, 5, 8, RED)
    const input = join(temp, 'source.png')
    await writeFile(input, encodePng(image))
    const { assetId } = await importPicture(lib, input, { name: '투명도 시험' })
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const cells = async (): Promise<(string | null)[]> => {
      const { document: doc } = await touch.readDraft()
      const body = doc.layers.find((layer) => layer.kind === 'pixel')
      if (!body) throw new Error('그림 레이어가 없습니다')
      return (await layerGrid(doc, { blobs: touch.asset.blobs }, body, doc.frames[0]!.id)).cells
    }
    await writeClassicSettings(join(temp, 'userdata'))
    const launch = () => electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'userdata')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const open = async (page: Page): Promise<void> => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '투명도 시험', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      await expect(page.locator('canvas.ed-layer')).toBeVisible()
    }

    let app = await launch()
    try {
      const page = await app.firstWindow()
      await open(page)
      const hashBefore = documentHash((await touch.readDraft()).document)
      expect((await seen(page, 5, 8))[3]).toBe(255)
      const slider = page.getByRole('slider', { name: '보기 불투명도' })
      await slider.fill('40')
      await expect(page.locator('.ed-layer-row', { hasText: '고치는 중' }).locator('.ed-layer-note')).toHaveText('보임 40% · 고치는 중')
      await expect(page.locator('.ed-layer-opacity')).toContainText('보기만 옅게 · 결과 그림은 그대로')
      await expect.poll(async () => (await seen(page, 5, 8))[3]).toBe(102)
      // 보기만 바뀌고 작업본은 그대로.
      expect(documentHash((await touch.readDraft()).document)).toBe(hashBefore)

      // 칠하는 동안은 칠하는 칸이 진하게, 손을 떼면 레이어 값으로.
      await page.getByRole('button', { name: '연필', exact: true }).click()
      await page.getByRole('button', { name: RED, exact: true }).click()
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('편집 칸이 보이지 않습니다')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      await page.mouse.move(box.x + 8.5 * zoom, box.y + 8.5 * zoom)
      await page.mouse.down()
      await expect.poll(() => seen(page, 8, 8)).toEqual([192, 96, 46, 255])
      await page.mouse.up()
      await expect.poll(async () => (await cells())[8 * 24 + 8]).toBe(RED)
      await expect.poll(async () => (await seen(page, 8, 8))[3]).toBe(102)
    } finally {
      await app.close()
    }

    app = await launch()
    try {
      const page = await app.firstWindow()
      await open(page)
      await expect(page.getByRole('slider', { name: '보기 불투명도' })).toHaveValue('40')
      await expect.poll(async () => (await seen(page, 5, 8))[3]).toBe(102)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
