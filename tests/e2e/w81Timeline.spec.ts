import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { addReferenceLayer } from '../../src/core/methods/pixel/docChanges'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash } from '../../src/core/stage'
import { EditorSession } from '../../src/main/editorService'
import { EDITOR_IPC, IPC } from '../../src/shared/api'
import { pauseIpc } from './taskFixture'

const recordDir = process.env.W81_TIMELINE_RECORD

async function shot(page: Page, name: string): Promise<void> {
  if (!recordDir) return
  await mkdir(recordDir, { recursive: true })
  await page.screenshot({ path: join(recordDir, `${name}.png`) })
}

async function startClip(page: Page, name: string): Promise<() => Promise<void>> {
  if (!recordDir) return async () => undefined
  const dir = join(recordDir, `.frames-${name}`)
  await mkdir(dir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const frames: Array<{ at: number; data: string }> = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ at: metadata.timestamp ?? Date.now() / 1000, data })
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1280, maxHeight: 720, everyNthFrame: 2 })
  return async () => {
    await cdp.send('Page.stopScreencast')
    await cdp.detach()
    await Promise.all(frames.map(({ data }, index) => writeFile(join(dir, `${index}.jpg`), Buffer.from(data, 'base64'))))
    await writeFile(join(dir, 'times.json'), JSON.stringify(frames.map(({ at }) => at)))
  }
}

async function dragFrom(page: Page, handle: Locator, pixels: number): Promise<void> {
  await expect(handle).toBeVisible()
  const { x, y, width, height } = (await handle.boundingBox())!
  const centerX = x + width / 2
  const centerY = y + height / 2
  await page.mouse.move(centerX, centerY)
  await page.mouse.down()
  await page.mouse.move(centerX + pixels, centerY, { steps: 4 })
}

async function boxes(page: Page, selectors: string[]): Promise<Record<string, NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>>> {
  const all = await Promise.all(selectors.map(async (selector) => [selector, (await page.locator(selector).first().boundingBox())!] as const))
  return Object.fromEntries(all)
}

function paintPicture(offset: number, color: string): Buffer {
  const image = blankImage(32, 32)
  for (let y = 7; y < 28; y++) for (let x = 5; x < 27; x++) {
    const height = y - 16
    if ((x - 15 - offset) ** 2 / 80 + height ** 2 / 105 > 1) continue
    setPixel(image, x, y, height < -2 ? '#2d1c29' : color)
  }
  return encodePng(image)
}

test('W81B: 픽셀 컷의 시간 저장과 선택을 보존하는 재생', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81b-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const palette = ['#2d1c29', '#ee7756', '#feac58', '#ffda7a']
    const picture = join(temp, '불빛.png')
    await writeFile(picture, paintPicture(-4, palette[1]))
    const { assetId } = await importPicture(lib, picture, { name: '불빛', palette })
    const session = await EditorSession.open(lib.root, assetId)
    const { stage } = session
    const initial = (await stage.readDraft()).document
    const layerId = initial.layers[0].id
    const original = initial.frames[0].id
    await session.act({ type: 'setDuration', frameId: original, ms: 380 })
    for (const [i, durationMs] of [320, 460].entries()) {
      const { document } = await stage.readDraft()
      const image = await stage.asset.blobs.put(paintPicture(i * 4, palette[i + 2]), 'png')
      await stage.applyEdit({ author: 'tool:test', reason: `컷 ${i + 2}`, baseHash: documentHash(document),
        changes: addFrame(document, { durationMs, cels: { [layerId]: { image, x: 0, y: 0 } } }).changes })
    }
    const reference = blankImage(32, 32)
    for (let y = 2; y < 30; y++) for (let x = 2; x < 30; x++) {
      if (x === 2 || y === 2 || x === 29 || y === 29) setPixel(reference, x, y, '#61b6ef')
    }
    setPixel(reference, 16, 18, '#61b6ef')
    const refPath = join(temp, '빛의 범위.png')
    await writeFile(refPath, encodePng(reference))
    await session.addReference(refPath)
    const draft = (await stage.readDraft()).document
    const refId = draft.layers.find((layer) => layer.kind === 'reference')!.id
    const secondId = draft.frames[1].id
    await session.act({ type: 'setLayerVisible', layerId: refId, visible: false })

    const userData = join(temp, 'user')
    await mkdir(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const native = await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        window.setSize(1280, 760)
        const bounds = window.getBounds()
        const content = window.getContentBounds()
        return { outer: [bounds.width, bounds.height], content: [content.width, content.height] }
      })
      expect(native.outer).toEqual([1280, 760])
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
      await page.getByRole('button', { name: '불빛', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      await expect(page.locator('.ws-info')).toContainText('12배')
      const cut = page.locator('[data-cut-id]').nth(1)
      const selected = cut.locator('.wt-cut')
      const refreshOnFocus = async () => {
        const refresh = await pauseIpc(app, IPC.currentLibrary)
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await refresh.wait()
        await refresh.resume()
      }
      await selected.click()
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      const thumbnails = page.locator('.ws-row[aria-selected=true] .wt-cell img')
      await expect(thumbnails).toHaveCount(3)
      expect(new Set(await thumbnails.evaluateAll((images) => images.map((img) => img.getAttribute('src')))).size).toBe(3)
      for (const side of ['앞', '뒤']) {
        const onion = page.getByRole('button', { name: `${side} 컷 겹치기`, exact: true })
        await expect(onion).toBeEnabled()
        if (await onion.getAttribute('aria-pressed') !== 'true') await onion.click()
      }
      const play = page.locator('.wt-play')
      const speed = page.locator('.wt-speed')
      const repeat = page.locator('.wt-repeat')
      const head = page.locator('.wt-ruler .wt-playhead')
      const headPosition = () => head.evaluate((item) => (item as HTMLElement).offsetLeft)
      const art = page.locator('canvas.ed-layer').first()
      const center = () => art.evaluate((canvas: HTMLCanvasElement) => {
        const zoom = canvas.width / 32
        return Array.from(canvas.getContext('2d')!.getImageData(16 * zoom + 1, 18 * zoom + 1, 1, 1).data)
      })
      const selectors = ['.wt-play', '.wt-prev', '.wt-next', '.wt-end', '.wt-speed', '.wt-repeat', '.ws-canvas', '.ed-hit', '.ws-timeline', '.ws-rows-name']
      const before = await boxes(page, selectors)
      // W87: 모든 시간표 머리는 재생 40 · 이전 컷 36 · 다음 컷 36 · 속도 60 · 반복 40.
      expect(['.wt-play', '.wt-prev', '.wt-next', '.wt-speed', '.wt-repeat'].map((name) => before[name].width)).toEqual([40, 36, 36, 60, 40])
      await expect(speed).toHaveValue('1')
      const hit = page.locator('.ed-hit')
      const hitBox = await hit.boundingBox()
      if (!hitBox) throw new Error('no canvas')
      const beforeStop = documentHash((await stage.readDraft()).document)
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.down('p')
      const popup = page.getByLabel('마우스 옆 팔레트', { exact: true })
      await expect(popup).toBeVisible()
      await page.keyboard.down('p')
      await page.keyboard.up('p')
      await expect(popup).toBeVisible()
      await page.keyboard.press('Delete')
      await expect(popup).toBeVisible()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await expect(popup).toHaveCount(0)
      await page.keyboard.press('Delete')
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      expect(documentHash((await stage.readDraft()).document)).toBe(beforeStop)
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.click(hitBox.x + hitBox.width / 2, hitBox.y + hitBox.height / 2)
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      expect(documentHash((await stage.readDraft()).document)).toBe(beforeStop)
      await page.keyboard.press('m')
      await page.mouse.move(hitBox.x + hitBox.width / 2 - 15, hitBox.y + hitBox.height / 2 - 15)
      await page.mouse.down()
      await page.mouse.move(hitBox.x + hitBox.width / 2 + 15, hitBox.y + hitBox.height / 2 + 15)
      await page.mouse.up()
      await expect(page.locator('.ed-sel')).toBeVisible()
      await page.clock.install()
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.down('Delete')
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      await page.keyboard.down('Delete')
      await page.keyboard.down('Delete')
      await page.clock.runFor(800)
      await expect(page.locator('.ed-sel')).toBeVisible()
      expect(documentHash((await stage.readDraft()).document)).toBe(beforeStop)
      await page.keyboard.up('Delete')
      await page.keyboard.press('Delete')
      await expect.poll(async () => documentHash((await stage.readDraft()).document)).not.toBe(beforeStop)
      await page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ }).click()
      await expect.poll(async () => documentHash((await stage.readDraft()).document)).toBe(beforeStop)
      await page.keyboard.press('Escape')
      await test.step('W87 이전 컷 · 다음 컷: 저장 없이 고른 컷만 옮기고, 재생 중이면 멈춘다', async () => {
        const next = page.getByRole('button', { name: '다음 컷', exact: true })
        const prev = page.getByRole('button', { name: '이전 컷', exact: true })
        const heads = page.locator('.wt-cut')
        await next.click()
        await expect(heads.nth(2)).toHaveAttribute('aria-pressed', 'true')
        await next.click()
        await expect(heads.first()).toHaveAttribute('aria-pressed', 'true')
        await play.click()
        await expect(play).toHaveAttribute('aria-pressed', 'true')
        await prev.click()
        await expect(play).toHaveAttribute('aria-pressed', 'false')
        await selected.click()
        await expect(selected).toHaveAttribute('aria-pressed', 'true')
        expect(documentHash((await stage.readDraft()).document)).toBe(beforeStop)
        expect(await boxes(page, selectors)).toEqual(before)
      })
      const stopPlayClip = await startClip(page, 'play')
      await shot(page, 'w81b-play-00')
      if (recordDir) await page.waitForTimeout(350)
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(async () => ({ third: await headPosition() > 300, color: await center(), selected: await selected.getAttribute('aria-pressed') }))
        .toEqual({ third: true, color: [255, 218, 122, 255], selected: 'true' })
      const during = await boxes(page, selectors)
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      for (const i of [1, 2, 3, 4, 5]) await shot(page, `w81b-play-0${i}`)
      if (recordDir) await page.waitForTimeout(650)
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      const after = await boxes(page, selectors)
      expect(during).toEqual(before)
      expect(after).toEqual(before)
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'w81b-play-06')
      if (recordDir) await page.waitForTimeout(350)
      await stopPlayClip()
      if (recordDir) await writeFile(join(recordDir, 'w81b-play-bounds.json'), JSON.stringify({ native, viewport: page.viewportSize(), before, during, after }, null, 2))

      await test.step('시간표 단추의 누르는 영역은 36px 이상이며 컷 위치를 유지한다', async () => {
        const cuts = page.locator('.wt-column')
        const cutBoxes = () => cuts.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()))
        const placement = await cutBoxes()
        const eye = page.getByRole('button', { name: /빛의 범위 · 숨김/ })
        const target = cuts.first().locator('.wt-check')
        const view = page.locator('.ws-top').getByRole('button', { name: '보기', exact: true })
        for (const control of [eye, play, speed, repeat, target, view]) {
          await expect(control).toBeVisible()
          const box = (await control.boundingBox())!
          expect(box.width).toBeGreaterThanOrEqual(36)
          expect(box.height).toBeGreaterThanOrEqual(36)
        }
        await refreshOnFocus()
        await eye.click()
        await expect(page.getByRole('button', { name: /빛의 범위 · 보임/ })).toBeVisible()
        expect(await cutBoxes()).toEqual(placement)
        await view.click()
        await page.getByRole('menuitemradio', { name: '밝음' }).click()
        expect(await cutBoxes()).toEqual(placement)
        expect(await page.locator('.ws-timeline').boundingBox()).toEqual(before['.ws-timeline'])
        await view.click()
        await expect(page.getByRole('menuitemradio', { name: '밝음' })).toHaveAttribute('aria-checked', 'true')
        await page.getByRole('menuitemradio', { name: '체크' }).click()

        const tick = page.getByRole('checkbox', { name: '컷 1 고르기' })
        const thumb = page.locator('.ws-row[aria-selected=true] .wt-cell').first()
        const checkBox = (await target.boundingBox())!
        const thumbBox = (await thumb.boundingBox())!
        expect(checkBox.y + checkBox.height).toBeLessThanOrEqual(thumbBox.y)
        await target.click({ position: { x: 2, y: 34 } })
        await expect(tick).toBeChecked()
        await expect(tick).toBeFocused()
        await expect(selected).toHaveAttribute('aria-pressed', 'true')
        await thumb.locator('img').click()
        await expect(thumb).toHaveAttribute('aria-pressed', 'true')
        await expect(tick).toBeChecked()
        await selected.click()
        await tick.uncheck()
        expect(await cutBoxes()).toEqual(placement)
      })
      const alpha = () => art.evaluate((canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(2 * 12 + 1, 2 * 12 + 1, 1, 1).data[3])
      expect(await alpha()).toBeGreaterThan(0)
      await speed.selectOption('0.5')
      await repeat.click()
      await expect(repeat).toHaveAttribute('aria-pressed', 'false')
      const stopHalfClip = await startClip(page, 'half')
      await shot(page, 'w81b-half-00')
      if (recordDir) await page.waitForTimeout(350)
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => head.evaluate((item) => (item as HTMLElement).offsetLeft)).toBeGreaterThan(155)
      expect(await alpha()).toBeGreaterThan(0)
      for (const i of [1, 2, 3, 4, 5, 6]) await shot(page, `w81b-half-0${i}`)
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'w81b-half-07')
      if (recordDir) await page.waitForTimeout(350)
      await stopHalfClip()

      const times = () => stage.readDraft()
      const duration = (document: PixelDocument) => document.frames.find(({ id }) => id === secondId)!.durationMs
      await test.step('A74b: 체크한 컷에서만 여러 컷에 적용하고 한 번에 되돌린다', async () => {
        const tick = (n: number) => page.getByRole('checkbox', { name: `컷 ${n} 고르기` })
        const edit = async (n: number) => {
          await page.getByRole('button', { name: `컷 ${n} 시간 직접 적기` }).click()
          return page.getByRole('textbox', { name: `컷 ${n} 시간(ms)` })
        }
        const apply = page.getByRole('button', { name: /고른 \d+컷에 적용/ })
        const values = page.locator('.wt-column .wt-ms')
        const initial = await values.allTextContents()
        const undo = page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ })
        await tick(1).check()
        const one = await edit(1)
        await expect(apply).toHaveCount(0)
        await one.press('Escape')
        await tick(3).check()
        const other = await edit(2)
        await expect(apply).toHaveCount(0)
        await other.press('Escape')
        await (await edit(1)).fill('110')
        await expect(apply).toHaveText('고른 2컷에 적용')
        await one.press('Enter')
        await expect(values).toHaveText(['110ms', initial[1], initial[2]])
        await undo.click()
        await expect(values).toHaveText(initial)
        await (await edit(3)).fill('120')
        await apply.click()
        await expect(values).toHaveText(['120ms', initial[1], '120ms'])
        await undo.click()
        await expect(values).toHaveText(initial)
        await tick(1).uncheck()
        await tick(3).uncheck()
      })
      const saved = await times()
      const handle = cut.getByRole('slider', { name: '컷 2 시간 끌기' })
      await dragFrom(page, handle, 6)
      await expect(cut.locator('.wt-ms')).toHaveText('350ms')
      expect(duration((await times()).document)).toBe(320)
      await page.mouse.up()
      await expect.poll(async () => duration((await times()).document)).toBe(350)
      expect((await times()).history.done).toHaveLength(saved.history.done.length + 1)
      await page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ }).click()
      await expect(cut.locator('.wt-ms')).toHaveText('320ms')
      expect(duration((await times()).document)).toBe(320)
      await dragFrom(page, handle, 6)
      await expect(cut.locator('.wt-ms')).toHaveText('350ms')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(cut.locator('.wt-ms')).toHaveText('320ms')
      expect((await times()).history.done).toEqual(saved.history.done)

      await dragFrom(page, handle, 6)
      await session.act({ type: 'setDuration', frameId: original, ms: 390 })
      await expect(page.locator('[data-cut-id]').first().locator('.wt-ms')).toHaveText('390ms')
      await page.mouse.up()
      await expect(page.locator('.ws-note')).toContainText('거절함 · 작업본이 바뀜')
      expect(duration((await times()).document)).toBe(320)
      expect((await times()).history.done).toHaveLength(saved.history.done.length + 1)

      const scoped = blankImage(32, 32)
      setPixel(scoped, 16, 18, '#53d87b')
      const thirdId = draft.frames[2].id
      const scopedBlob = await stage.asset.blobs.put(encodePng(scoped), 'png')
      const beforeReference = (await stage.readDraft()).document
      await stage.applyEdit({ author: 'tool:test', reason: '컷 3 참고', baseHash: documentHash(beforeReference),
        changes: addReferenceLayer(beforeReference, scopedBlob, '마지막 컷 참고', thirdId).changes })
      const referenceRow = page.locator('.ws-row').filter({ has: page.getByRole('button', { name: '마지막 컷 참고', exact: true }) })
      await expect(referenceRow.locator('.wt-cell').nth(2).locator('img')).toHaveCount(1)
      await expect(referenceRow.locator('.wt-cell').nth(1).locator('img')).toHaveCount(0)
      await refreshOnFocus()
      await session.act({ type: 'setDuration', frameId: thirdId, ms: 2000 })
      await expect(page.locator('[data-cut-id]').nth(2).locator('.wt-ms')).toHaveText('2000ms')
      await page.locator('.ws-top').getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole('menuitemcheckbox', { name: /위 그림 옅게/ }).click()
      const opacity = page.getByRole('slider', { name: '보기 투명도', exact: true })
      await opacity.press('Home')
      await expect.poll(center).toEqual([97, 182, 239, 255])
      await repeat.click()
      await play.click()
      await expect.poll(center).toEqual([83, 216, 123, 255])
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await opacity.press('End')
      await expect.poll(center).toEqual([255, 218, 122, 255])
      await play.click()

      await test.step('여러 컷을 체크한 상태로 Space 이동과 구간 방향키를 쓴다', async () => {
        const first = page.getByRole('checkbox', { name: '컷 1 고르기' })
        const third = page.getByRole('checkbox', { name: '컷 3 고르기' })
        await first.click()
        await third.click()
        await expect(third).toBeFocused()
        const kept = await times()
        const canvas = page.locator('.ed-art')
        await page.keyboard.down('Space')
        await expect(canvas).toHaveCSS('cursor', 'grab')
        await page.mouse.click(hitBox.x + hitBox.width / 2, hitBox.y + hitBox.height / 2)
        await page.keyboard.up('Space')
        await expect(canvas).toHaveCSS('cursor', 'crosshair')
        await expect(first).toBeChecked()
        await expect(third).toBeChecked()
        await expect(selected).toHaveAttribute('aria-pressed', 'true')
        await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
        await expect(page.getByRole('menuitem', { name: '고른 컷만 다시 요청' })).toHaveCount(0)
        await page.getByRole('menuitem', { name: '컷 구간 이름 붙이기' }).click()
        const range = page.getByRole('dialog', { name: '새 구간' })
        await expect(range.getByLabel('첫 컷')).toHaveValue(original)
        await expect(range.getByLabel('끝 컷')).toHaveValue(thirdId)
        await range.getByLabel('첫 컷').focus()
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('ArrowLeft')
        await range.getByRole('button', { name: '닫기' }).click()
        await expect(range).toHaveCount(0)
        await expect(selected).toHaveAttribute('aria-pressed', 'true')
        expect((await times()).history.done).toEqual(kept.history.done)
        await first.uncheck()
        await third.uncheck()
      })

      await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '컷 구간 이름 붙이기' }).click()
      const tag = page.getByRole('dialog', { name: '새 구간' })
      await expect(tag).toBeInViewport()
      await expect(tag.getByLabel('첫 컷')).toHaveValue(secondId)
      await expect(tag.getByLabel('끝 컷')).toHaveValue(secondId)
      await tag.getByLabel('이름').fill('한 컷')
      await tag.getByRole('button', { name: '만들기' }).click()
      await expect(selected).toHaveAttribute('title', '한 컷')
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(headPosition).toBeGreaterThan(150)
      await session.act({ type: 'setDuration', frameId: original, ms: 5000 })
      await expect(page.locator('[data-cut-id]').first().locator('.wt-ms')).toHaveText('5000ms')
      expect(await headPosition()).toBeGreaterThanOrEqual(150)
      await expect.poll(center).toEqual([254, 172, 88, 255])
      await play.click()

      const edit = page.locator('.ws-top').getByRole('button', { name: '편집', exact: true })
      await test.step('겹치는 구간에 이름을 붙이고 재생할 구간을 고른다', async () => {
        const view = page.locator('.ws-top').getByRole('button', { name: '보기', exact: true })
        await selected.click()
        await expect(selected).toHaveAttribute('aria-pressed', 'true')
        await edit.click()
        await page.getByRole('menuitem', { name: '구간 「한 컷」 편집' }).click()
        const existing = page.getByRole('dialog', { name: '구간 「한 컷」' })
        await existing.getByLabel('끝 컷').selectOption(thirdId)
        await existing.getByRole('button', { name: '한 번', exact: true }).click()
        await existing.getByRole('button', { name: '저장', exact: true }).click()
        await expect.poll(async () => (await times()).document.tags).toEqual([
          { name: '한 컷', from: secondId, to: thirdId, repeat: 1, direction: 'forward' }
        ])

        await edit.click()
        await page.getByRole('menuitem', { name: '컷 구간 이름 붙이기' }).click()
        await expect(tag.getByRole('button', { name: '만들기' })).toBeDisabled()
        const name = tag.getByLabel('이름')
        await name.fill('서')
        await name.press('End')
        await name.press('Space')
        await name.pressSequentially('있기')
        await expect(name).toHaveValue('서 있기')
        await tag.getByRole('button', { name: '만들기' }).click()
        await expect(selected).toHaveAttribute('title', '한 컷 · 서 있기')
        await expect.poll(async () => (await times()).document.tags).toEqual([
          { name: '한 컷', from: secondId, to: thirdId, repeat: 1, direction: 'forward' },
          { name: '서 있기', from: secondId, to: secondId, repeat: 0, direction: 'forward' }
        ])
        await view.click()
        await expect(page.getByRole('menuitemcheckbox', { name: '재생 구간 「한 컷」' })).toBeChecked()
        await page.getByRole('menuitemcheckbox', { name: '재생 구간 「서 있기」' }).click()
        await view.click()
        await expect(page.getByRole('menuitemcheckbox', { name: '재생 구간 「서 있기」' })).toBeChecked()
        await page.getByRole('menuitemcheckbox', { name: '재생 구간 「한 컷」' }).click()
        await speed.selectOption('2')
        if (await repeat.getAttribute('aria-pressed') === 'true') await repeat.click()
        await play.click()
        await expect(play).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(headPosition).toBeGreaterThan(300)
        await expect(play).toHaveAttribute('aria-pressed', 'false')
        await expect(selected).toHaveAttribute('aria-pressed', 'true')

        const undo = page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ })
        await undo.click()
        await expect(selected).toHaveAttribute('title', '한 컷')
        await undo.click()
        await expect.poll(async () => (await times()).document.tags).toEqual([
          { name: '한 컷', from: secondId, to: secondId, repeat: 0, direction: 'forward' }
        ])
      })

      const frameIds = async () => (await times()).document.frames.map(({ id }) => id)
      await edit.click()
      await page.getByRole('menuitem', { name: '컷 복제', exact: true }).click()
      await expect(page.locator('.wt-cut')).toHaveCount(4)
      const copyId = (await frameIds())[2]
      const copied = page.locator(`[data-cut-id="${copyId}"] .wt-cut`)
      await expect(copied).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(frameIds).toEqual([original, secondId, copyId, thirdId])
      await edit.click()
      await page.getByRole('menuitem', { name: '컷을 앞으로 옮기기', exact: true }).click()
      await expect.poll(frameIds).toEqual([original, copyId, secondId, thirdId])
      await expect(copied).toHaveAttribute('aria-pressed', 'true')
      await edit.click()
      await page.getByRole('menuitem', { name: '컷을 뒤로 옮기기', exact: true }).click()
      await expect.poll(frameIds).toEqual([original, secondId, copyId, thirdId])
      await edit.click()
      await page.getByRole('menuitem', { name: '컷을 뒤로 옮기기', exact: true }).click()
      await expect.poll(frameIds).toEqual([original, secondId, thirdId, copyId])
      await expect(page.locator('.wt-cut').last()).toHaveAttribute('aria-pressed', 'true')
      await edit.click()
      await page.getByRole('menuitem', { name: '컷 삭제', exact: true }).click()
      await expect(page.locator('.wt-cut')).toHaveCount(3)
      await expect.poll(frameIds).toEqual([original, secondId, thirdId])

      await test.step('고른 컷과 레이어의 한 칸만 칠하고, 컷 복원과 시간 변경을 역순으로 되돌린다', async () => {
        const paintId = await session.act({ type: 'addLayer', kind: 'pixel', name: '덧칠' })
        await session.act({ type: 'setDuration', frameId: secondId, ms: 150 })
        await expect(cut.locator('.wt-ms')).toHaveText('150ms')
        await stage.commitVersion('human')
        const paintCell = page.getByRole('button', { name: '덧칠 · 컷 2', exact: true })
        await paintCell.click()
        await expect(paintCell).toHaveAttribute('aria-pressed', 'true')
        await expect(selected).toHaveAttribute('aria-pressed', 'true')
        const beforePaint = await times()
        const hash = async () => documentHash((await times()).document)
        const baseline = documentHash(beforePaint.document)
        await page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true }).click()
        await page.locator('.ws-palette').getByRole('button', { name: palette[1], exact: true }).click()
        const hit = (await page.locator('.ed-hit').boundingBox())!
        await page.mouse.move(hit.x + hit.width * 4.5 / 32, hit.y + hit.height * 4.5 / 32)
        await page.mouse.down()
        await page.keyboard.press('.')
        await expect(page.locator('.wt-cut').nth(2)).toHaveAttribute('aria-pressed', 'true')
        await page.mouse.up()
        await expect.poll(hash).not.toBe(baseline)
        const painted = await times()
        expect(painted.history.done).toHaveLength(beforePaint.history.done.length + 1)
        expect(painted.document.frames).toEqual(beforePaint.document.frames)
        expect(painted.document.layers.filter(({ id }) => id !== paintId))
          .toEqual(beforePaint.document.layers.filter(({ id }) => id !== paintId))
        const paintLayer = painted.document.layers.find(({ id }) => id === paintId)
        if (paintLayer?.kind !== 'pixel') throw new Error('덧칠 레이어 없음')
        expect(Object.keys(paintLayer.cels)).toEqual([secondId])
        const cel = paintLayer.cels[secondId]
        const image = decodePng(await stage.asset.blobs.get(cel.image))
        expect(pixelAt(image, 4 - cel.x, 4 - cel.y)).toBe(palette[1])
        const alpha = Array.from(image.data).filter((value, i) => i % 4 === 3 && value !== 0)
        expect(alpha).toHaveLength(1)

        await page.keyboard.press(',')
        await expect(paintCell).toHaveAttribute('aria-pressed', 'true')
        await edit.click()
        const typeTime = async (text: string) => {
          await cut.getByRole('button', { name: '컷 2 시간 직접 적기' }).click()
          const input = cut.getByRole('textbox', { name: '컷 2 시간(ms)' })
          await input.fill(text)
          return input
        }
        const setTime = async (ms: number) => {
          const input = await typeTime(String(ms))
          await input.press('Enter')
          await expect.poll(async () => duration((await times()).document)).toBe(ms)
          await expect(cut.locator('.wt-ms')).toHaveText(`${ms}ms`)
        }
        const restore = await pauseIpc(app, EDITOR_IPC.act)
        try {
          await page.getByRole('menuitem', { name: '이 컷 되돌리기', exact: true }).click()
          await restore.wait()
          expect(await hash()).toBe(baseline)
          await expect(paintCell).toHaveAttribute('aria-pressed', 'true')
          const typed = await typeTime('200')
          await typed.press('End')
          await typed.press('Space')
          await expect(typed).toHaveValue('200 ')
          await typed.press('Enter')
          await expect(typed).toHaveCount(0)
          expect(duration((await times()).document)).toBe(150)
        } finally {
          await restore.resume()
        }
        await expect.poll(async () => duration((await times()).document)).toBe(200)
        await expect(cut.locator('.wt-ms')).toHaveText('200ms')
        const undo = page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ })
        await undo.click()
        await expect.poll(hash).toBe(baseline)
        await undo.click()
        await expect.poll(hash).toBe(documentHash(painted.document))
        await undo.click()
        await expect.poll(hash).toBe(baseline)
        const note = page.locator('.ws-note')
        await expect(note).toHaveText(/^되돌림: .*컷 2 · 손으로 고침$/)

        await setTime(137)
        const held = (await times()).history.done
        const grip = (await handle.boundingBox())!
        const gx = grip.x + grip.width / 2
        const gy = grip.y + grip.height / 2
        await page.mouse.move(gx, gy)
        await page.mouse.down()
        await page.mouse.move(gx, gy - 35, { steps: 4 })
        await expect(handle).toHaveAttribute('aria-valuenow', '137')
        await page.mouse.up()
        await dragFrom(page, handle, 6)
        await expect(handle).toHaveAttribute('aria-valuenow', '167')
        await page.mouse.move(gx, gy, { steps: 4 })
        await expect(handle).toHaveAttribute('aria-valuenow', '137')
        await page.mouse.up()
        expect((await times()).history.done).toEqual(held)
        await setTime(1)
        await setTime(7)
        const short = (await times()).history.done
        await handle.press('ArrowLeft')
        await expect(note).toContainText('끌어 바꾸는 컷 시간은 10–60000ms에서 멈춤')
        await expect(handle).toHaveAttribute('aria-valuenow', '7')
        expect((await times()).history.done).toEqual(short)

        for (const text of ['0', '60001', '1.5']) {
          const input = await typeTime(text)
          await input.press('Enter')
          await expect(note).toHaveText('거절함 · 컷 시간은 1–60000ms 정수로')
          await expect(handle).toHaveAttribute('aria-valuenow', '7')
        }
        const cancelled = await typeTime('300')
        await cancelled.press('Escape')
        await expect(cancelled).toHaveCount(0)
        expect((await times()).history.done).toEqual(short)

        await dragFrom(page, handle, -40)
        await expect(handle).toHaveAttribute('aria-valuenow', '7')
        await page.mouse.up()
        await expect(note).toContainText('끌어 바꾸는 컷 시간은 10–60000ms에서 멈춤')
        expect((await times()).history.done).toEqual(short)
        await handle.press('ArrowRight')
        await expect.poll(async () => duration((await times()).document)).toBe(17)
        await expect(handle).toHaveAttribute('aria-valuenow', '17')
        await handle.press('ArrowLeft')
        await expect.poll(async () => duration((await times()).document)).toBe(10)
        await expect(note).toContainText('끌어 바꾸는 컷 시간은 10–60000ms에서 멈춤')

        // A different session's newer edit still wins, including after our own save.
        const stale = await typeTime('250')
        await session.act({ type: 'setDuration', frameId: secondId, ms: 225 })
        await stale.press('Enter')
        await expect(note).toContainText('작업본이 바뀜')
        await expect(cut.locator('.wt-ms')).toHaveText('225ms')
        expect(duration((await times()).document)).toBe(225)
      })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W81B: 17행·47조각과 레이어 시간 막대', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81b-timeline-'))
  const { createServer } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const server = await createServer({ configFile: false, plugins: [react(), {
    name: 'test-workspace-timeline',
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/__w81_timeline')) return next()
        const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><div id="root"></div><script type="module" src="/tests/e2e/w81TimelineFixture.tsx"></script></html>'
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/__w81_timeline', html))
      })
    }
  }], server: { host: '127.0.0.1', port: 0 } })
  try {
    await server.listen()
    const url = new URL('/__w81_timeline', server.resolvedUrls!.local[0])
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.goto(url.href)
      await expect(page.locator('.ws-row')).toHaveCount(17)
      await expect(page.locator('.wt-cut')).toHaveCount(47)
      const bounds = await boxes(page, ['.ws-rows', '.ws-rows-head', '.ws-rows-name', '.ws-row'])
      expect(bounds['.ws-rows-name'].width).toBe(264)
      expect(bounds['.ws-rows-head'].height).toBe(40)
      expect(bounds['.ws-row'].height).toBe(34)
      await page.getByRole('button', { name: '끝 고르기' }).click()
      const end = await boxes(page, ['.ws-rows-head', '.ws-rows-name', '.ws-row[aria-selected=true]', '.wt-column:last-child', '.wt-end'])
      expect(end['.ws-rows-head'].y).toBe(bounds['.ws-rows-head'].y)
      expect(end['.ws-rows-name']).toEqual(bounds['.ws-rows-name'])
      const row = end['.ws-row[aria-selected=true]']
      const cut = end['.wt-column:last-child']
      const scroll = bounds['.ws-rows']
      expect(row.y).toBeGreaterThanOrEqual(scroll.y + 40)
      expect(row.y + row.height).toBeLessThanOrEqual(scroll.y + scroll.height)
      expect(cut.x).toBeGreaterThanOrEqual(scroll.x + 264)
      // W87: 오른쪽 끝 단추는 스크롤해도 제자리이고, 고른 컷을 가리지 않는다.
      expect(end['.wt-end'].x).toBeGreaterThanOrEqual(scroll.x + scroll.width)
      expect(end['.wt-end'].x + end['.wt-end'].width).toBeLessThanOrEqual(1280)
      expect(cut.x + cut.width).toBeLessThanOrEqual(end['.wt-end'].x + 1)
      await expect(page.locator('.wt-cut').last()).toContainText('키컷 · 막힘 · 고름')
      await expect(page.locator('.ws-row[aria-selected=true] .wt-row-name')).toHaveText('레이어 17')
      await shot(page, 'w81b-scroll')
      await page.getByRole('button', { name: '끝 조각을 앞으로' }).click()
      const moved = await boxes(page, ['[data-cut-id="piece-47"]', '.wt-end'])
      expect(moved['.wt-end']).toEqual(end['.wt-end'])
      expect(moved['[data-cut-id="piece-47"]'].x).toBeGreaterThanOrEqual(scroll.x + 264)
      await expect(page.locator('[data-cut-id="piece-47"] .wt-cut')).toHaveAttribute('aria-pressed', 'true')

      url.searchParams.set('time', '')
      await page.goto(url.href)
      await expect(page.locator('.wt-row-time')).toHaveText('장면 440ms · 레이어 경과 240ms')
      await expect(page.locator('.wt-interval-label')).toHaveText('빛 · 440ms')
      const stopLayerClip = await startClip(page, 'layer')
      await shot(page, 'w81b-layer-00')
      if (recordDir) await page.waitForTimeout(550)
      await dragFrom(page, page.getByRole('slider', { name: '빛 · 끝 끌기' }), 20)
      await expect(page.locator('.wt-interval-label')).toHaveText('빛 · 440 → 480ms · 200ms부터')
      await expect(page.locator('.ws-info')).toHaveText('저장 0번')
      await shot(page, 'w81b-layer-01')
      if (recordDir) await page.waitForTimeout(550)
      await page.mouse.up()
      await expect(page.locator('.wt-interval-label')).toHaveText('빛 · 480ms')
      await expect(page.locator('.ws-info')).toHaveText('저장 1번')
      await shot(page, 'w81b-layer-02')
      if (recordDir) await page.waitForTimeout(550)
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(page.locator('.wt-interval-label')).toHaveText('빛 · 440ms')
      await shot(page, 'w81b-layer-03')
      if (recordDir) await page.waitForTimeout(350)
      await stopLayerClip()

      await page.evaluate(() => {
        const pending = new Map<number, FrameRequestCallback>()
        let id = 0
        let now = 0
        window.requestAnimationFrame = (callback) => {
          pending.set(++id, callback)
          return id
        }
        window.cancelAnimationFrame = (frame) => { pending.delete(frame) }
        document.body.addEventListener('test-frame', () => {
          now += 100
          const callbacks = [...pending.values()]
          pending.clear()
          for (const callback of callbacks) callback(now)
        })
      })
      const clock = page.locator('.wt-row-time')
      const play = page.locator('.wt-play')
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      for (const ms of [440, 540, 640, 740]) {
        await page.locator('body').dispatchEvent('test-frame')
        await expect(clock).toContainText(`장면 ${ms}ms`)
      }
      // 시간 축에는 컷이 없어 40ms씩 넘긴다(옛 무대와 같음): 멈추고 앞뒤 눈금으로.
      const step = (name: string) => page.getByRole('button', { name, exact: true })
      await step('다음 컷').click()
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      await expect(clock).toContainText('장면 760ms')
      await step('이전 컷').click()
      await expect(clock).toContainText('장면 720ms')
      await page.getByRole('button', { name: '빈 구간으로 바꾸기' }).click()
      // 재생할 것이 없으면 다섯 모두 같은 자리에서 흐리게.
      for (const name of ['재생', '이전 컷', '다음 컷', '반복']) await expect(step(name)).toBeDisabled()
      await expect(page.getByLabel('재생 속도')).toBeDisabled()
      await page.getByRole('button', { name: '구간 되돌리기' }).click()
      await expect(play).toBeEnabled()
      await expect(play).toHaveAttribute('aria-pressed', 'false')
    } finally {
      await app.close()
    }
  } finally {
    await server.close()
    await rm(temp, { recursive: true, force: true })
  }
})
