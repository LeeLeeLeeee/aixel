import { _electron as electron, expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PNG } from 'pngjs'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import { openAsset } from '../../src/core/asset'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { prepareTaskFixture } from './taskFixture'

const columns = 31
const rows = 23
const light = '#d8bba3'
const dark = '#302928'

test('pixel grid follows the painted cells in the workspace', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('격자 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const image = blankImage(columns, rows)
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) setPixel(image, x, y, (x + y) % 2 ? light : dark)
    const path = join(dirname(fixture.userData), 'grid.png')
    await writeFile(path, encodePng(image))
    const { assetId } = await importPicture(fixture.library, path, { name: '격자 그림' })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1251, height: 821 })
    await page.evaluate(({ root, assetId }) => {
      localStorage.setItem('aixel.editor.popKeysIntro', '1')
      localStorage.setItem('aixel.workspace.place:' + root + '|' + assetId + '|04-touch',
        JSON.stringify({ assetId, stageId: '04-touch', view: { zoom: 38.375, zoomed: true, scrollLeft: 35, scrollTop: 31 } }))
    }, { root: fixture.library.root, assetId })
    await page.getByRole('button', { name: '격자 그림', exact: true }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('.ed-grid')).toBeVisible()
    const hit = page.locator('.ed-hit')
    const session = await page.context().newCDPSession(page)
    const scroll = page.locator('.ed-scroll')
    const menu = async (name: string, checkbox = false) => {
      await page.getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole(checkbox ? 'menuitemcheckbox' : 'menuitem', { name, exact: true }).click()
    }
    await page.getByRole('button', { name: light, exact: true }).click()
    await page.keyboard.press('b')
    const store = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '04-touch')
    const settings = [[1.25, 1251, 821], [2, 1167, 787], [1, 1201, 805]]
    let flip = false
    for (const mode of ['fractional', 'fit', 'integer']) {
      if (mode === 'fit') await menu('화면에 맞추기')
      if (mode === 'integer') await menu('크게 보기')
      const sizes = mode === 'fractional' ? [...settings, [1.25, 1249, 823]] : settings
      for (const [step, [ratio, width, height]] of sizes.entries()) {
        await page.setViewportSize({ width, height })
        await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: ratio, mobile: false })
        // CDP sets the device scale independently of Electron's screen and resize events.
        await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(ratio)
        await page.evaluate(() => window.dispatchEvent(new Event('resize')))
        if (mode === 'fractional') {
          await scroll.evaluate((element, step) => element.scrollTo(43 + 10 * step, 37 + 10 * step), step)
          await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
          const previous = await scroll.evaluate((element) => element.scrollLeft)
          const frame = (await scroll.boundingBox())!
          await page.mouse.move(frame.x + 250, frame.y + 230)
          await page.mouse.down({ button: 'middle' })
          await page.mouse.move(frame.x + 233, frame.y + 219)
          await page.mouse.up({ button: 'middle' })
          await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(previous)
        }
        if (flip !== (step >= 2)) {
          await menu('좌우 뒤집어 보기', true)
          flip = !flip
        }
        const box = await hit.boundingBox()
        const viewport = await scroll.evaluate((element) => {
          const { x, y } = element.getBoundingClientRect()
          return { x, y, width: element.clientWidth, height: element.clientHeight }
        })
        if (!box || !viewport) throw new Error('Missing paint canvas')
        const zoom = box.width / columns
        if (mode === 'fractional') expect(zoom).toBeCloseTo(38.375, 2)
        else expect(zoom).toBe(Math.round(zoom))
        const left = Math.round(Math.max(box.x, viewport.x - 64) * ratio)
        const top = Math.round(Math.max(box.y, viewport.y - 64) * ratio)
        const right = Math.round(Math.min(box.x + box.width, viewport.x + viewport.width + 64) * ratio)
        const bottom = Math.round(Math.min(box.y + box.height, viewport.y + viewport.height + 64) * ratio)
        await expect.poll(() => page.locator('.ed-grid').evaluate((grid) => {
          const canvas = grid as HTMLCanvasElement
          const { left, top } = canvas.getBoundingClientRect()
          return [left, top].map((offset) => Math.round(offset * devicePixelRatio)).concat(canvas.width, canvas.height)
        })).toEqual([left, top, right - left, bottom - top])
        const screenshot = async () => Buffer.from((await session.send('Page.captureScreenshot', {
          format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }
        })).data, 'base64')
        const gridImage = await screenshot()
        await page.locator('.ed-grid').evaluate((el) => { el.style.visibility = 'hidden' })
        const artPng = await screenshot()
        const artImage = PNG.sync.read(artPng)
        await page.locator('.ed-grid').evaluate((el) => { el.style.visibility = '' })
        const withGrid = PNG.sync.read(gridImage)
        const verifyAxis = (horizontal: boolean) => {
          const origin = horizontal ? box.x : box.y
          const span = horizontal ? box.width : box.height
          const count = horizontal ? columns : rows
          const fixed = Math.round((horizontal ? box.y + box.height / rows * 2.5 : box.x + box.width / columns * 2.5) * ratio)
          const red = (image: PNG, at: number) => image.data[(horizontal ? fixed * image.width + at : at * image.width + fixed) * 4]
          const offsets: number[] = []
          const edges = new Map<number, number>()
          const start = (horizontal ? viewport.x : viewport.y) * ratio
          // Ignore the controls over the bottom of the scroll pane.
          const end = start + (horizontal ? viewport.width : viewport.height - 40) * ratio
          for (let i = 3; i < count - 3; i++) {
            const expected = Math.round((origin + span / count * i) * ratio)
            if (expected - 8 < start || expected + 8 >= end) continue
            const range = Array.from({ length: 13 }, (_, offset) => expected - 6 + offset)
            const edge = range.find((at) => Math.abs(red(artImage, at) - red(artImage, at - 1)) > 80)
            const halfCell = Math.floor(span / count * ratio / 2)
            const colors = [red(artImage, expected - halfCell), red(artImage, expected + halfCell)]
            expect(range.map((at) => red(artImage, at)).filter((red) => !colors.includes(red)),
              `art ${mode} ${horizontal ? 'x' : 'y'} edge ${i}, DPR ${ratio}, flipped ${flip}, colors ${colors}`).toEqual([])
            const rail = range.filter((at) => red(artImage, at) !== red(withGrid, at))
            expect(edge, `art ${horizontal ? 'x' : 'y'} edge ${i}, DPR ${ratio}`).toBeDefined()
            expect(rail.length).toBeGreaterThan(0)
            edges.set(i, edge!)
            offsets.push((rail[0] + rail[rail.length - 1] + 1) / 2 - edge!)
          }
          expect(offsets.length).toBeGreaterThan(8)
          return { offset: Math.max(...offsets.map(Math.abs)), edges }
        }
        const { offset: xOffset, edges: xEdges } = verifyAxis(true)
        const { offset: yOffset, edges: yEdges } = verifyAxis(false)
        if (process.env.AIXEL_GRID_SHOTS) {
          const phase = process.env.AIXEL_GRID_PHASE ?? 'after'
          console.log(`${phase} 04-touch ${mode} ${zoom} ${ratio} ${width}x${height} ${xOffset} ${yOffset}`)
          if (mode === 'fractional' && step === 0) {
            await writeFile(join(process.env.AIXEL_GRID_SHOTS, `grid-editor-${phase}.png`), gridImage)
            await writeFile(join(process.env.AIXEL_GRID_SHOTS, `art-editor-${phase}.png`), artPng)
          }
        }
        expect.soft([xOffset, yOffset], `${mode} on DPR ${ratio}`).toEqual([0, 0])
        if (mode === 'fractional') {
          const screenColumn = 4 + 2 * step
          const x = flip ? columns - 1 - screenColumn : screenColumn
          const y = 4
          await page.mouse.click((xEdges.get(screenColumn)! + 0.5) / ratio, (yEdges.get(y)! + 0.5) / ratio)
          await expect.poll(async () => {
            const { document } = await store.readDraft()
            const layer = document.layers.find((item) => item.kind === 'pixel')
            const cel = layer?.kind === 'pixel' ? Object.values(layer.cels)[0] : undefined
            if (!cel) throw new Error('Missing paint layer')
            const image = decodePng(await store.asset.blobs.get(cel.image))
            return [pixelAt(image, x - cel.x, y - cel.y), pixelAt(image, x - cel.x - 1, y - cel.y - 1)]
              .map((color) => color?.slice(0, 7))
          }).toEqual([light, dark])
        }
      }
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
        JSON.stringify({ assetId, stageId: '04-touch', view: { zoom: 16, zoomed: true, scrollLeft: 15, scrollTop: 11 } }))
    }, { root: fixture.library.root, assetId })
    await page.getByRole('button', { name: '큰 격자 그림', exact: true }).click()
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
      const { data } = canvas.getContext('2d')!.getImageData(edge.x - Math.round(bounds.x) - 2, edge.y - Math.round(bounds.y) + 8, 4, 1)
      return [...data].filter((_, index) => index % 4 === 3).map((alpha) => alpha > 0)
    }, edge)
    await expect.poll(readStrip).toEqual([false, true, true, false])
    await page.keyboard.press('m')
    const selection = page.locator('.ed-sel')
    await page.mouse.click(edge.x - 1, edge.y - 1)
    await expect(selection).toBeVisible()
    expect(await selection.boundingBox()).toEqual({ x: edge.x - 16, y: edge.y - 16, width: 16, height: 16 })
    await page.mouse.click(edge.x, edge.y)
    expect(await selection.boundingBox()).toEqual({ ...edge, width: 16, height: 16 })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
