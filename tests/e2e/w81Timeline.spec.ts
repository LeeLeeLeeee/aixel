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
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash } from '../../src/core/stage'
import { EditorSession } from '../../src/main/editorService'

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
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspace: true }))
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
      await expect(page.locator('.ws-info')).toContainText('11배')
      const cut = page.locator('[data-cut-id]').nth(1)
      const selected = cut.locator('.wt-cut')
      await selected.click()
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      const thumbnails = page.locator('.ws-row[aria-selected=true] .wt-cell img')
      await expect(thumbnails).toHaveCount(3)
      expect(new Set(await thumbnails.evaluateAll((images) => images.map((img) => img.getAttribute('src')))).size).toBe(3)
      for (const side of ['앞', '뒤']) {
        const onion = page.getByRole('button', { name: new RegExp(`${side} 컷 겹쳐 보기`) })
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
      const selectors = ['.wt-play', '.wt-speed', '.wt-repeat', '.ws-canvas', '.ed-hit', '.ws-timeline', '.ws-rows-name']
      const before = await boxes(page, selectors)
      expect(before['.wt-play'].width).toBe(76)
      expect(before['.wt-speed'].width).toBe(72)
      await expect(speed).toHaveValue('1')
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

      await page.getByRole('button', { name: /빛의 범위 · 숨김/ }).click()
      await expect(page.getByRole('button', { name: /빛의 범위 · 보임/ })).toBeVisible()
      const alpha = () => art.evaluate((canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(2 * 11 + 1, 2 * 11 + 1, 1, 1).data[3])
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
      await session.act({ type: 'setDuration', frameId: thirdId, ms: 2000 })
      await expect(page.locator('[data-cut-id]').nth(2).locator('.wt-ms')).toHaveText('2000ms')
      await page.locator('.ws-top').getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole('menuitemcheckbox', { name: /위 그림 옅게/ }).click()
      const opacity = page.getByRole('slider', { name: '위 그림', exact: true })
      await opacity.press('Home')
      await expect.poll(center).toEqual([97, 182, 239, 255])
      await repeat.click()
      await play.click()
      await expect.poll(center).toEqual([83, 216, 123, 255])
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await opacity.press('End')
      await expect.poll(center).toEqual([255, 218, 122, 255])
      await play.click()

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
      const frameIds = async () => (await times()).document.frames.map(({ id }) => id)
      await edit.click()
      await page.getByRole('menuitem', { name: '컷 복제', exact: true }).click()
      await expect(page.locator('.wt-cut')).toHaveCount(4)
      const copyId = (await frameIds())[2]
      const copied = page.locator(`[data-cut-id="${copyId}"] .wt-cut`)
      await expect(copied).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(frameIds).toEqual([original, secondId, copyId, thirdId])
      await edit.click()
      await page.getByRole('menuitem', { name: '컷을 뒤로 옮기기', exact: true }).click()
      await expect.poll(frameIds).toEqual([original, secondId, thirdId, copyId])
      await expect(page.locator('.wt-cut').last()).toHaveAttribute('aria-pressed', 'true')
      await edit.click()
      await page.getByRole('menuitem', { name: '컷 삭제', exact: true }).click()
      await expect(page.locator('.wt-cut')).toHaveCount(3)
      await expect.poll(frameIds).toEqual([original, secondId, thirdId])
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
      expect(bounds['.ws-rows-name'].width).toBe(240)
      expect(bounds['.ws-rows-head'].height).toBe(40)
      expect(bounds['.ws-row'].height).toBe(40)
      await page.getByRole('button', { name: '끝 고르기' }).click()
      const end = await boxes(page, ['.ws-rows-head', '.ws-rows-name', '.ws-row[aria-selected=true]', '.wt-column:last-child'])
      expect(end['.ws-rows-head'].y).toBe(bounds['.ws-rows-head'].y)
      expect(end['.ws-rows-name']).toEqual(bounds['.ws-rows-name'])
      const row = end['.ws-row[aria-selected=true]']
      const cut = end['.wt-column:last-child']
      const scroll = bounds['.ws-rows']
      expect(row.y).toBeGreaterThanOrEqual(scroll.y + 40)
      expect(row.y + row.height).toBeLessThanOrEqual(scroll.y + scroll.height)
      expect(cut.x).toBeGreaterThanOrEqual(scroll.x + 240)
      expect(cut.x + cut.width).toBeLessThanOrEqual(scroll.x + scroll.width)
      await expect(page.locator('.wt-cut').last()).toContainText('키컷 · 막힘 · 고름')
      await expect(page.locator('.ws-row[aria-selected=true] .wt-row-name')).toHaveText('레이어 17')
      await shot(page, 'w81b-scroll')
      await page.getByRole('button', { name: '끝 조각을 앞으로' }).click()
      const moved = await boxes(page, ['[data-cut-id="piece-47"]'])
      expect(moved['[data-cut-id="piece-47"]'].x).toBeGreaterThanOrEqual(scroll.x + 240)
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
      await page.getByRole('button', { name: '빈 구간으로 바꾸기' }).click()
      await expect(play).toBeDisabled()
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
