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
import { addReferenceLayer } from '../../src/core/methods/pixel/docChanges'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

const DARK = '#14121a'
const RED = '#c0602e'

// M13a: the palette and tool windows by the mouse, and the selected area's actions (each one edit, one undo).
test('palette and tools open by the mouse; area actions each make one edit that one undo takes back', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-quick-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    // Rows 2–3: a dark block at x 2–5 with one red cell, so flips and moves show.
    const image = blankImage(24, 16)
    for (let x = 2; x < 6; x++) for (let y = 2; y < 4; y++) setPixel(image, x, y, DARK)
    setPixel(image, 2, 2, RED)
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(lib, png, { name: '블록' })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const refImage = blankImage(8, 8)
    setPixel(refImage, 0, 0, DARK)
    const refBlob = await stage.asset.blobs.put(encodePng(refImage), 'png')
    const d0 = await stage.readDraft()
    await stage.applyEdit({ author: 'tool:test', reason: '밑그림', baseHash: documentHash(d0.document), changes: addReferenceLayer(d0.document, refBlob, '밑그림').changes })

    const rows = async (): Promise<string[]> => {
      const d = await stage.readDraft()
      const body = d.document.layers.find((l) => l.id === 'body')
      if (!body) throw new Error('no body layer')
      const g = await layerGrid(d.document, { blobs: stage.asset.blobs }, body, 'f1')
      const out: string[] = []
      for (let y = 0; y < 6; y++) out.push(g.cells.slice(y * 24, y * 24 + 10).map((c) => (c === DARK ? 'd' : c === RED ? 'r' : c ? '?' : '.')).join(''))
      return out
    }
    const original = await rows()
    expect(original.slice(2, 4)).toEqual(['..rddd....', '..dddd....'])

    await writeClassicSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '블록' }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('.ed-history-row')).toHaveCount(1)

    const box = await page.locator('.ed-hit').boundingBox()
    if (!box) throw new Error('no canvas')
    const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const at = (x: number, y: number): [number, number] => [box.x + x * zoom + zoom / 2, box.y + y * zoom + zoom / 2]
    const places = async (): Promise<unknown[]> =>
      Promise.all(['.ed-canvas-area', '.ed-side', '.ed-status', '.ed-tools', '.ed-art'].map((s) => page.locator(s).boundingBox()))
    const still = await places()

    // Hint line names the keys.
    await expect(page.locator('.ed-hint')).toContainText('P 팔레트, T 도구')

    // P opens the palette by the mouse; picking a colour closes it. Nothing else moves.
    await page.mouse.move(...at(12, 8))
    await page.keyboard.press('p')
    const pop = page.getByRole('group', { name: '마우스 옆 팔레트' })
    await expect(pop).toBeVisible()
    const popBox = await pop.boundingBox()
    if (!popBox) throw new Error('no pop')
    expect(popBox.x).toBeGreaterThan(at(12, 8)[0])
    expect(popBox.y).toBeGreaterThan(at(12, 8)[1])
    expect(await places()).toEqual(still)
    if (shots) await page.screenshot({ path: join(shots, 'quick-palette.png') })
    await pop.getByRole('button', { name: RED, exact: true }).click()
    await expect(pop).toHaveCount(0)
    await expect(page.locator('.ed-current .mono')).toHaveText(RED)
    // Esc and a click outside close it too; the outside click does not paint.
    await page.keyboard.press('p')
    await expect(pop).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)
    await page.keyboard.press('p')
    await page.mouse.click(...at(8, 8))
    await expect(pop).toHaveCount(0)
    await expect(page.locator('.ed-history-row')).toHaveCount(1)
    // At the window's corner it stays inside.
    await page.mouse.move(1435, 895)
    await page.keyboard.press('p')
    const edge = await pop.boundingBox()
    if (!edge) throw new Error('no pop')
    expect(edge.x + edge.width).toBeLessThanOrEqual(1440)
    expect(edge.y + edge.height).toBeLessThanOrEqual(900)
    await page.keyboard.press('p')
    await expect(pop).toHaveCount(0)

    // T opens the tools; a click or a tool key picks one and closes it.
    await page.mouse.move(...at(12, 8))
    await page.keyboard.press('t')
    const tools = page.getByRole('group', { name: '마우스 옆 도구' })
    await expect(tools).toBeVisible()
    await expect(tools.getByRole('button')).toHaveCount(7)
    await expect(tools.getByRole('button', { name: '외곽선 그리기', exact: true })).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'quick-tools.png') })
    await tools.getByRole('button', { name: /지우개/ }).click()
    await expect(tools).toHaveCount(0)
    await expect(page.getByRole('button', { name: '지우개', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('t')
    await page.keyboard.press('m')
    await expect(tools).toHaveCount(0)
    await expect(page.getByRole('button', { name: '사각형 선택', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await places()).toEqual(still)

    // Select the block (2,2)–(5,3): the action row appears next to it.
    const select = async (x0: number, y0: number, x1: number, y1: number): Promise<void> => {
      await page.keyboard.press('Escape')
      await page.mouse.move(...at(x0, y0))
      await page.mouse.down()
      await page.mouse.move(...at(x1, y1))
      await page.mouse.up()
    }
    const bar = page.getByRole('toolbar', { name: '고른 영역' })
    await select(2, 2, 5, 3)
    await expect(bar).toBeVisible()
    expect(await places()).toEqual(still)
    if (shots) await page.screenshot({ path: join(shots, 'quick-region.png') })

    let count = 1
    /** One action: one more history row, the expected rows, then one undo puts the picture back. */
    const once = async (label: string, run: (p: Page) => Promise<void>, want: string[]): Promise<void> => {
      await select(2, 2, 5, 3)
      await run(page)
      await expect(page.locator('.ed-history-row'), label).toHaveCount(count + 1)
      await expect.poll(rows, { message: label }).toEqual(want)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(page.locator('.ed-history-row'), label).toHaveCount(count)
      await expect.poll(rows, { message: `${label} 되돌리기` }).toEqual(original)
    }
    const empty = '..........'
    const top = ['..........', '..........']
    const tail = [empty, empty]
    await once('지우기', (p) => p.keyboard.press('Delete'), [...top, empty, empty, ...tail])
    await once('좌우 뒤집기', (p) => p.keyboard.press('Shift+H'), [...top, '..dddr....', '..dddd....', ...tail])
    await once('위아래 뒤집기', () => bar.getByRole('button', { name: /위아래 뒤집기/ }).click(), [...top, '..dddd....', '..rddd....', ...tail])
    await once('색 채우기', (p) => p.keyboard.press('Shift+F'), [...top, '..rrrr....', '..rrrr....', ...tail])
    await once('잘라내기', (p) => p.keyboard.press('ControlOrMeta+x'), [...top, empty, empty, ...tail])
    await once('끌어 옮기기', async (p) => {
      await p.mouse.move(...at(3, 2))
      await p.mouse.down()
      await p.mouse.move(...at(5, 3))
      await p.mouse.up()
    }, [...top, empty, '....rddd..', '....dddd..', empty])
    await once('화살표', (p) => p.keyboard.press('ArrowLeft'), [...top, '.rddd.....', '.dddd.....', ...tail])

    // Copy, then paste with the mouse on (6, 0): the block's top-left lands there.
    await select(2, 2, 5, 3)
    await page.keyboard.press('ControlOrMeta+c')
    await expect(page.locator('.ed-msg')).toContainText('4×2px 복사함')
    await once('붙이기', async (p) => {
      await p.mouse.move(...at(6, 0))
      await p.keyboard.press('ControlOrMeta+v')
    }, ['......rddd', '......dddd', '..rddd....', '..dddd....', ...tail])
    // 「제자리 붙이기」 after a cut puts it back where it was: cut, paste, two rows, two undos.
    await select(2, 2, 5, 3)
    await page.keyboard.press('ControlOrMeta+x')
    await expect(page.locator('.ed-history-row')).toHaveCount(count + 1)
    await bar.getByRole('button', { name: /제자리 붙이기/ }).click()
    await expect(page.locator('.ed-history-row')).toHaveCount(count + 2)
    await expect.poll(rows).toEqual(original)
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.ed-history-row')).toHaveCount(count)

    // Clearing outside: paint one cell outside first, then only the area stays.
    await page.getByRole('button', { name: '연필', exact: true }).click()
    await page.mouse.click(...at(8, 0))
    count += 1
    await expect(page.locator('.ed-history-row')).toHaveCount(count)
    const painted = await rows()
    await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
    await select(2, 2, 5, 3)
    await page.keyboard.press('Shift+Delete')
    await expect(page.locator('.ed-history-row')).toHaveCount(count + 1)
    await expect.poll(rows).toEqual(original)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(rows).toEqual(painted)

    // A locked layer refuses area actions the same way it refuses the pencil.
    await page.getByRole('button', { name: '밑그림', exact: true }).click()
    await select(0, 0, 3, 3)
    await bar.getByRole('button', { name: /^지우기/ }).click()
    await expect(page.locator('.ed-msg')).toContainText('거절함')
    await expect(page.locator('.ed-history-row')).toHaveCount(count)
    expect(await places()).toEqual(still)

    // M14e: in a pane narrower than one row of actions, the row folds onto two lines inside the pane, so the last
    // action (섞기) is still there to click. Picking left of the block puts the row below the area. The window cannot
    // shrink that far here, so a wider side column narrows the pane to about the 650px seen with a 1440 window.
    await page.getByRole('button', { name: '몸', exact: true }).click()
    await page.addStyleTag({ content: '.ed-body { grid-template-columns: 76px minmax(0, 1fr) 700px; }' })
    await page.keyboard.press('Escape')
    const box2 = await page.locator('.ed-hit').boundingBox()
    const pane = await page.locator('.ed-scroll').boundingBox()
    if (!box2 || !pane) throw new Error('no canvas')
    const zoom2 = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const at2 = (x: number, y: number): [number, number] => [box2.x + x * zoom2 + zoom2 / 2, box2.y + y * zoom2 + zoom2 / 2]
    const art = await page.locator('.ed-art').boundingBox()
    await page.mouse.move(...at2(0, 2))
    await page.mouse.down()
    await page.mouse.move(...at2(1, 3))
    await page.mouse.up()
    await expect(bar).toBeVisible()
    await expect(bar).toHaveAttribute('aria-orientation', 'horizontal')
    expect(await page.locator('.ed-art').boundingBox()).toEqual(art)
    const barBox = await bar.boundingBox()
    if (!barBox) throw new Error('no bar')
    expect(pane.width).toBeLessThan(793)
    expect(barBox.height).toBeGreaterThan(40)
    for (const b of await bar.getByRole('button').all()) {
      const r = await b.boundingBox()
      if (!r) throw new Error('no button')
      expect(r.x).toBeGreaterThanOrEqual(pane.x)
      expect(r.x + r.width).toBeLessThanOrEqual(pane.x + pane.width)
    }
    if (shots) await page.screenshot({ path: join(shots, 'quick-region-narrow.png') })
    const dither = bar.getByRole('button', { name: /^섞기/ })
    const d = await dither.boundingBox()
    if (!d) throw new Error('no 섞기')
    await page.mouse.click(d.x + d.width / 2, d.y + d.height / 2)
    await expect(page.getByRole('dialog', { name: '두 색 섞기' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: '두 색 섞기' })).toHaveCount(0)
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// M14e review: in a pane about as tall as the picture, the folded row must not make the pane's scroll bar come and go
// (the measured width fed the row's width back, and React stopped with 「Maximum update depth exceeded」).
test('the area action row settles in a narrow pane as tall as the picture', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-quick-narrow-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(44, 49)
    // Painted all over but rows 21–27, so the row under a selection on rows 19–20 covers nothing and is picked.
    for (let y = 0; y < 49; y++) for (let x = 0; x < 44; x++) if (y < 21 || y > 27) setPixel(image, x, y, (x + y) % 3 ? DARK : RED)
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(image))
    await importPicture(lib, png, { name: '큰 블록' })
    await writeClassicSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    // The review's case: a 664px pane about as tall as the 44×49 picture at 11× (539px), so the row's first, too wide
    // layout brings both scroll bars. The window cannot shrink below 1280px here, so a wider side column narrows the pane.
    // The folded bottom row (U4-1) leaves a taller canvas, so the window is lower to keep the pane about as tall.
    await page.setViewportSize({ width: 1440, height: 777 })
    await page.addStyleTag({ content: '.ed-body { grid-template-columns: 76px minmax(0, 1fr) 700px; }' })
    await page.getByRole('button', { name: '큰 블록' }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    while (Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10) < 11) await page.getByRole('button', { name: '크게 보기' }).click()
    while (Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10) > 11) await page.getByRole('button', { name: '작게 보기' }).click()
    const box = await page.locator('.ed-hit').boundingBox()
    const pane = await page.locator('.ed-scroll').boundingBox()
    if (!box || !pane) throw new Error('no canvas')
    expect([pane.width, box.height]).toEqual([664, 539])
    const zoom = 11
    const at = (x: number, y: number): [number, number] => [box.x + x * zoom + zoom / 2, box.y + y * zoom + zoom / 2]
    await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
    const bar = page.getByRole('toolbar', { name: '고른 영역' })
    for (const [x0, y0, x1, y1] of [[28, 19, 30, 20], [2, 19, 4, 20], [36, 19, 40, 20]]) {
      await page.keyboard.press('Escape')
      await page.mouse.move(...at(x0, y0))
      await page.mouse.down()
      await page.mouse.move(...at(x1, y1))
      await page.mouse.up()
      await expect(bar).toBeVisible()
      await expect(bar).toHaveAttribute('aria-orientation', 'horizontal')
      // A settled row: the same place a moment later, inside the pane.
      const first = await bar.boundingBox()
      await page.waitForTimeout(150)
      expect(await bar.boundingBox()).toEqual(first)
      if (!first) throw new Error('no bar')
      expect(first.x).toBeGreaterThanOrEqual(pane.x)
      expect(first.x + first.width).toBeLessThanOrEqual(pane.x + pane.width)
    }
    expect(errors).toEqual([])
    await expect(page.locator('.ed-hit')).toBeVisible()
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
