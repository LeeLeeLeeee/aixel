import { _electron as electron, expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PNG } from 'pngjs'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { prepareTaskFixture, writeClassicSettings } from './taskFixture'

const columns = 31
const rows = 23
const light = '#d8bba3'
const dark = '#302928'

for (const classic of [true, false]) test(`pixel grid follows the painted cells in the ${classic ? 'classic editor' : 'workspace'}`, async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('격자 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const image = blankImage(columns, rows)
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) setPixel(image, x, y, (x + y) % 2 ? light : dark)
    const path = join(dirname(fixture.userData), 'grid.png')
    await writeFile(path, encodePng(image))
    const { assetId } = await importPicture(fixture.library, path, { name: '격자 그림' })
    if (classic) await writeClassicSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1251, height: 821 })
    await page.evaluate(({ root, assetId, classic }) => {
      localStorage.setItem('aixel.editor.popKeysIntro', '1')
      if (!classic) localStorage.setItem('aixel.workspace.place:' + root + '|' + assetId + '|04-touch',
        JSON.stringify({ assetId, stageId: '04-touch', view: { zoom: 38.375, scrollLeft: 35, scrollTop: 31 } }))
    }, { root: fixture.library.root, assetId, classic })
    await page.getByRole('button', { name: '격자 그림' }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('.ed-grid')).toBeVisible()
    const hit = page.locator('.ed-hit')
    const session = await page.context().newCDPSession(page)
    const scroll = page.locator('.ed-scroll')
    await page.getByRole('button', { name: light, exact: true }).click()
    await page.keyboard.press('b')
    const store = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '04-touch')
    for (const [step, [ratio, width, height]] of [[1.25, 1251, 821], [2, 1167, 787], [1, 1201, 805]].entries()) {
      await page.setViewportSize({ width, height })
      await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: ratio, mobile: false })
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(ratio)
      // CDP sets the device scale independently of Electron's screen and resize events.
      await page.evaluate(() => window.dispatchEvent(new Event('resize')))
      if (!classic) {
        await scroll.evaluate((element, step) => element.scrollTo(43 + 10 * step, 37 + 10 * step), step)
        await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      }
      const flip = step === 2
      if (flip) {
        if (classic) await page.getByRole('button', { name: /좌우 뒤집어 보기/ }).click()
        else {
          await page.getByRole('button', { name: '보기', exact: true }).click()
          await page.getByRole('menuitemcheckbox', { name: '좌우 뒤집어 보기', exact: true }).click()
        }
      }
      const box = await hit.boundingBox()
      const viewport = await scroll.evaluate((element) => {
        const { x, y } = element.getBoundingClientRect()
        return { x, y, width: element.clientWidth, height: element.clientHeight }
      })
      if (!box || !viewport) throw new Error('Missing paint canvas')
      if (!classic) expect(box.width / columns).toBeCloseTo(38.375, 2)
      if (process.env.AIXEL_GRID_PHASE !== 'before') {
        const left = Math.round(Math.max(box.x, viewport.x - 64) * ratio)
        const top = Math.round(Math.max(box.y, viewport.y - 64) * ratio)
        const right = Math.round(Math.min(box.x + box.width, viewport.x + viewport.width + 64) * ratio)
        const bottom = Math.round(Math.min(box.y + box.height, viewport.y + viewport.height + 64) * ratio)
        await expect.poll(() => page.locator('.ed-grid').evaluate((grid) => {
          const canvas = grid as HTMLCanvasElement
          const { left, top } = canvas.getBoundingClientRect()
          return [left, top].map((offset) => Math.round(offset * devicePixelRatio)).concat(canvas.width, canvas.height)
        })).toEqual([left, top, right - left, bottom - top])
      }
      const screenshot = async () => Buffer.from((await session.send('Page.captureScreenshot', {
        format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }
      })).data, 'base64')
      const gridImage = await screenshot()
      if (process.env.AIXEL_GRID_SHOTS && ratio === 1.25 && classic) {
        await writeFile(join(process.env.AIXEL_GRID_SHOTS, `grid-${process.env.AIXEL_GRID_PHASE}.png`), gridImage)
      }
      await page.locator('.ed-grid').evaluate((el) => { el.style.visibility = 'hidden' })
      const artImage = PNG.sync.read(await screenshot())
      await page.locator('.ed-grid').evaluate((el) => { el.style.visibility = '' })
      const withGrid = PNG.sync.read(gridImage)
      const verifyAxis = (horizontal: boolean) => {
        const origin = horizontal ? box.x : box.y
        const span = horizontal ? box.width : box.height
        const count = horizontal ? columns : rows
        const fixed = Math.round((horizontal ? box.y + box.height / rows * 2.5 : box.x + box.width / columns * 2.5) * ratio)
        const red = (image: PNG, at: number) => image.data[(horizontal ? fixed * image.width + at : at * image.width + fixed) * 4]
        const edges = new Map<number, number>()
        const start = (horizontal ? viewport.x : viewport.y) * ratio
        const end = start + (horizontal ? viewport.width : viewport.height) * ratio
        for (let i = 3; i < count - 3; i++) {
          const expected = Math.round((origin + span / count * i) * ratio)
          if (expected - 8 < start || expected + 8 >= end) continue
          const range = Array.from({ length: 7 }, (_, offset) => expected - 3 + offset)
          const edge = range.find((at) => Math.abs(red(artImage, at) - red(artImage, at - 1)) > 80)
          const line = range.find((at) => red(artImage, at) !== red(withGrid, at))
          expect(edge, `art ${horizontal ? 'x' : 'y'} edge ${i}, DPR ${ratio}, position ${expected}: ${range.map((at) => red(artImage, at))}`).toBeDefined()
          expect(line, `grid edge ${i}, DPR ${ratio}`).toBe(edge)
          edges.set(i, edge!)
        }
        expect(edges.size).toBeGreaterThan(8)
        return edges
      }
      const xOnScreen = 4 + step * 2
      const y = 4
      const edgeX = verifyAxis(true).get(xOnScreen)!
      const edgeY = verifyAxis(false).get(y)!
      await page.mouse.click(edgeX / ratio + 1, edgeY / ratio + 1)
      const x = flip ? columns - 1 - xOnScreen : xOnScreen
      await expect.poll(async () => {
        const { document } = await store.readDraft()
        const layer = document.layers.find((item) => item.kind === 'pixel')
        const cel = layer?.kind === 'pixel' ? Object.values(layer.cels)[0] : undefined
        if (!cel) throw new Error('Missing paint layer')
        return pixelAt(decodePng(await store.asset.blobs.get(cel.image)), x - cel.x, y - cel.y)?.slice(0, 7)
      }).toBe(light)
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('a 512×512 picture at 16× keeps a two-pixel grid and a selection on the drawn cell', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('큰 그림 격자 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const image = blankImage(512, 512)
    setPixel(image, 2, 2, light)
    setPixel(image, 3, 2, dark)
    const path = join(dirname(fixture.userData), 'large-grid.png')
    await writeFile(path, encodePng(image))
    const { assetId } = await importPicture(fixture.library, path, { name: '큰 격자 그림' })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1251, height: 821 })
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1251, height: 821, deviceScaleFactor: 1, mobile: false })
    await page.evaluate(({ root, assetId }) => {
      localStorage.setItem('aixel.editor.popKeysIntro', '1')
      localStorage.setItem('aixel.workspace.place:' + root + '|' + assetId + '|04-touch',
        JSON.stringify({ assetId, stageId: '04-touch', view: { zoom: 16, scrollLeft: 15, scrollTop: 11 } }))
    }, { root: fixture.library.root, assetId })
    await page.getByRole('button', { name: '큰 격자 그림' }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    const grid = page.locator('.ed-grid')
    await expect(grid).toBeVisible()
    const hit = page.locator('.ed-hit')
    const box = (await hit.boundingBox())!
    expect(box.width).toBe(8192)
    expect(Number(await grid.getAttribute('width'))).toBeLessThan(1251)
    const edge = { x: Math.round(box.x) + 32, y: Math.round(box.y) + 32 }
    const readStrip = () => grid.evaluate((element, edge) => {
      const canvas = element as HTMLCanvasElement
      const bounds = canvas.getBoundingClientRect()
      const { data } = canvas.getContext('2d')!.getImageData(edge.x - Math.round(bounds.x) - 1, edge.y - Math.round(bounds.y) + 8, 4, 1)
      return [...data].filter((_, index) => index % 4 === 3).map((alpha) => alpha > 0)
    }, edge)
    await expect.poll(readStrip).toEqual([false, true, true, false])
    await page.keyboard.press('m')
    await page.mouse.click(edge.x + 1, edge.y + 1)
    const selection = page.locator('.ed-sel')
    await expect(selection).toBeVisible()
    expect(await selection.boundingBox()).toEqual({ ...edge, width: 16, height: 16 })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
