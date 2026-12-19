import { _electron as electron, expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, pickCandidate } from '../../src/core/stages'
import { readDesignReference } from '../../src/core/stages/designRedraw'
import { STAGE_IPC } from '../../src/shared/stages'
import { prepareTaskFixture } from './taskFixture'

test('the improved design follows pixels through zoom and pan and remembers its window', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('시안 창 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const colors = ['#88512d', '#c99458', '#486f5a', '#e4d2a4']
    const picture = (width: number, height: number) => {
      const image = blankImage(width, height)
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const index = Math.floor(x / (width / 4)) + Math.floor(y / (height / 4))
        setPixel(image, x, y, colors[(index + (x === y ? 1 : 0)) % colors.length])
      }
      return encodePng(image)
    }
    const path = join(dirname(fixture.userData), 'pixels.png')
    await writeFile(path, picture(80, 64))
    await importPicture(fixture.library, path, { name: '시안 없는 그림' })
    const { assetId } = await importPicture(fixture.library, path, { name: '시안 있는 그림' })
    const target = { root, assetId, stageId: '01-design' }
    const raw = picture(80, 64)
    const [picked] = await appendDesignCandidates(target, [{ bytes: raw }, { bytes: picture(40, 32) }])
    await pickCandidate(target, picked.id)
    const asset = await openAsset(fixture.library, assetId)
    const version = await new StageStore(asset, '01-design').commitVersion('human')
    expect(await readDesignReference(target)).toEqual({ kind: 'design', src: 'data:image/png;base64,' + raw.toString('base64') })
    const improved = picture(96, 80)
    const original = { ...await asset.blobs.put(improved, 'png'), width: 96, height: 80, name: '개선.png' }
    await writeJsonAtomic(join(asset.dir, 'design-redraw.json'), {
      schemaVersion: 1, candidates: { [picked.id]: { improved: { original } } },
      referenceFits: { [version.version]: {
        sourceHash: original.hash, width: 80, height: 64,
        source: { x: 8, y: 8, width: 80, height: 64 }, result: { x: 0, y: 0, width: 80, height: 64 }
      } }
    })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
    const openPicture = async (name: string) => {
      await page.getByRole('button', { name, exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기' }).click()
    }
    await openPicture('시안 있는 그림')
    const button = page.getByRole('button', { name: '시안', exact: true })
    const panel = page.getByRole('region', { name: '시안 창' })
    const preview = panel.getByRole('img', { name: '개선한 시안' })
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(preview).toHaveAttribute('src', 'data:image/png;base64,' + improved.toString('base64'))
    await expect(preview).toHaveCSS('image-rendering', 'pixelated')
    expect(await preview.evaluate((node) => node.style.left)).toBe('-10%')
    await app.evaluate(({ ipcMain }, channel) => {
      let reads = 0
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const read = handlers.get(channel)!
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (...args) => { reads++; return read(...args) })
      Object.defineProperty(ipcMain, 'testReferenceReads', { get: () => reads })
    }, STAGE_IPC.designReference)
    const readCount = () => app!.evaluate(({ ipcMain }) => Reflect.get(ipcMain, 'testReferenceReads') as number)
    const menu = async (name: string, checkbox = false) => {
      await page.getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole(checkbox ? 'menuitemcheckbox' : 'menuitem', { name, exact: true }).click()
    }
    const projectionError = () => page.evaluate(() => {
      const pane = document.querySelector('.ed-scroll')!
      const art = document.querySelector('.ed-art')!.getBoundingClientRect()
      const miniature = document.querySelector('.reference-viewport')!.getBoundingClientRect()
      const projected = document.querySelector<HTMLElement>('.reference-art')!
      const frame = pane.getBoundingClientRect()
      const scale = miniature.width / pane.clientWidth
      return Math.max(
        Math.abs(Number.parseFloat(projected.style.left) - (art.x - frame.x - pane.clientLeft) * scale),
        Math.abs(Number.parseFloat(projected.style.top) - (art.y - frame.y - pane.clientTop) * scale),
        Math.abs(Number.parseFloat(projected.style.width) - art.width * scale),
        Math.abs(Number.parseFloat(projected.style.height) - art.height * scale)
      )
    })
    const shot = async (name: string) => {
      if (process.env.AIXEL_REFVIEW_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_REFVIEW_SHOTS, name), scale: 'css' })
    }
    await menu('화면에 맞추기')
    await expect.poll(projectionError).toBeLessThan(0.5)
    await shot('frame-00.png')
    const scroll = page.locator('.ed-scroll')
    const width = () => page.locator('.ed-art').evaluate((node) => node.getBoundingClientRect().width)
    const fitted = await width()
    const pane = (await scroll.boundingBox())!
    await page.mouse.move(pane.x + 220, pane.y + 220)
    await page.keyboard.down('Control')
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -100)
    await page.keyboard.up('Control')
    await expect.poll(width).toBeGreaterThan(fitted)
    await expect.poll(projectionError).toBeLessThan(0.5)
    await shot('frame-01.png')
    for (const [i, x, y] of [[2, 45, 30], [3, 105, 85], [4, 180, 125]]) {
      await page.mouse.move(pane.x + 300, pane.y + 250)
      await page.mouse.down({ button: 'middle' })
      await page.mouse.move(pane.x + 300 - x, pane.y + 250 - y)
      await page.mouse.up({ button: 'middle' })
      await expect.poll(projectionError).toBeLessThan(0.5)
      await shot(`frame-0${i}.png`)
    }
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft + node.scrollTop)).toBeGreaterThan(80)
    await menu('좌우 뒤집어 보기', true)
    await expect(panel.locator('.reference-art')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)')
    await menu('좌우 뒤집어 보기', true)
    const arrange = page.getByRole('button', { name: '시안 창 위치와 크기 조절' })
    const title = panel.getByRole('button', { name: '시안 창 옮기기' })
    const handle = panel.getByRole('button', { name: '시안 창 크기 조절' })
    await arrange.click()
    const drag = (await title.boundingBox())!
    const oldScroll = await scroll.evaluate((node) => node.scrollLeft + node.scrollTop)
    const windowBeforePan = await panel.boundingBox()
    await page.mouse.move(drag.x + 30, drag.y + 12)
    await page.keyboard.down('Space')
    await page.mouse.down()
    await page.mouse.move(drag.x + 68, drag.y + 30)
    await page.mouse.up()
    await page.keyboard.up('Space')
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft + node.scrollTop)).toBeLessThan(oldScroll)
    expect(await panel.boundingBox()).toEqual(windowBeforePan)
    for (const grip of [title, handle]) {
      const box = (await grip.boundingBox())!
      const beforeZoom = await width()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, 100)
      await page.keyboard.up('Control')
      await expect.poll(width).toBeLessThan(beforeZoom)
    }
    await page.mouse.move(drag.x + 30, drag.y + 12)
    await page.mouse.down()
    await page.mouse.move(drag.x - 130, drag.y + 92)
    await page.mouse.up()
    const moved = (await panel.boundingBox())!
    expect(moved.x).toBeLessThan(drag.x - 140)
    expect(moved.y).toBeGreaterThan(drag.y + 70)
    const resize = (await handle.boundingBox())!
    await page.mouse.move(resize.x + 7, resize.y + 7)
    await page.mouse.down()
    await page.mouse.move(resize.x + 51, resize.y + 39)
    await page.mouse.up()
    const remembered = (await panel.boundingBox())!
    expect(remembered.width).toBeGreaterThan(moved.width + 30)
    expect(remembered.height).toBeGreaterThan(moved.height + 20)
    await arrange.click()
    const touch = new StageStore(asset, '04-touch')
    const stageSaves = await page.evaluateHandle(() => {
      let saves = 0
      window.aixelStages.onStageChanged((stage) => { if (stage.def.id === '04-touch') saves++ })
      return () => saves
    })
    const reads = await readCount()
    for (const grip of [title, handle]) {
      const box = (await grip.boundingBox())!
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains('ed-hit'), point)).toBe(true)
      const before = (await touch.readDraft()).history.done.length
      await page.keyboard.press('e')
      await page.mouse.click(point.x, point.y)
      await expect.poll(async () => (await touch.readDraft()).history.done.length).toBe(before + 1)
    }
    await expect.poll(() => stageSaves.evaluate((count) => count())).toBeGreaterThan(0)
    expect(await readCount()).toBe(reads)
    await shot('touch.png')
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await openPicture('시안 없는 그림')
    await expect(button).toBeDisabled()
    await expect(page.getByText('고른 시안 없음', { exact: true })).toBeVisible()
    await shot('no-design.png')
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await openPicture('시안 있는 그림')
    await expect(panel).toBeVisible()
    expect(await panel.boundingBox()).toEqual(remembered)
    await button.click()
    await expect(panel).toHaveCount(0)
    const closedReads = await readCount()
    const closedSaves = await stageSaves.evaluate((count) => count())
    await page.keyboard.press('Control+z')
    await expect.poll(() => stageSaves.evaluate((count) => count())).toBeGreaterThan(closedSaves)
    expect(await readCount()).toBe(closedReads)
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await openPicture('시안 있는 그림')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await expect(panel).toHaveCount(0)
    await button.click()
    await expect(panel).toBeVisible()
    expect(await readCount()).toBeGreaterThan(closedReads)
    expect(await panel.boundingBox()).toEqual(remembered)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
