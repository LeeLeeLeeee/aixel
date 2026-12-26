// W82 T1 · 시험 맵(맵 칠하기): 16장 타일셋에서 두 색으로 칠하기, 붓 · 연결 채우기 · 지우개 · 되돌리기, 크기 16 × 10 → 40 × 40,
// 맞춰 보기와 확대, 칠한 칸이 한 프레임 안에 그려지는지, 1280×760에서 잘림 · 넘침 0.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { tilesetComposed } from '../../src/core/kinds/tileReferences'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { createKindAsset } from '../../src/core/stages/kinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { BASE_MAP_FILE } from '../../src/core/kinds/tileBaseMap'
import { baseVariant, type BaseMapFile } from '../../src/shared/tileBaseMap'
import { emptyTestMap, testMapPiece, testMapPlaces, testMapShape, testMapUpperCount, type TestMapFile } from '../../src/shared/tileTestMap'
import { STAGE_IPC } from '../../src/shared/stages'
import { pauseIpc, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage, expectStepStatus, openStage } from './w82Tabs'
import { frameFaults } from './frameFaults'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

export { frameFaults }

const shots = process.env.AIXEL_E2E_SHOTS

async function readMap(dir: string): Promise<TestMapFile> {
  const text = await readFile(join(dir, TEST_MAP_FILE), 'utf8').catch(() => null)
  return text ? JSON.parse(text) as TestMapFile : emptyTestMap()
}

/** The screen point of cell (x, y)'s middle on the shown map. */
async function cellPoint(page: Page, map: { cols: number; rows: number }, x: number, y: number, name = '시험 맵'): Promise<{ x: number; y: number }> {
  const box = (await page.getByRole('img', { name, exact: true }).boundingBox())!
  return { x: box.x + (x + 0.5) * box.width / map.cols, y: box.y + (y + 0.5) * box.height / map.rows }
}

async function drag(page: Page, map: { cols: number; rows: number }, cells: [number, number][], name = '시험 맵'): Promise<void> {
  const first = await cellPoint(page, map, ...cells[0], name)
  await page.mouse.move(first.x, first.y)
  await page.mouse.down()
  for (const cell of cells.slice(1)) {
    const at = await cellPoint(page, map, ...cell, name)
    await page.mouse.move(at.x, at.y, { steps: 2 })
  }
  await page.mouse.up()
}

test('W82 T1: 시험 맵 · 칠하기, 채우기, 지우개, 되돌리기, 크기 40 × 40, 맞춰 보기', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('시험 맵')
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'top-down', layout: 16,
        upper: { source: 'words', description: '마른 모래' }, lower: { source: 'words', description: '짧은 풀밭' } } } })
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    await expectStepStatus(page, '맵 칠하기', '건너뜀') // W99 g3 B17: the map is optional
    await openStage(page, '맵 칠하기')
    await expect(currentStage(page)).toHaveText('맵 칠하기')
    await expect(page.getByRole('button', { name: '시험 맵 크기 · 16 × 10칸' })).toBeVisible()
    await expect(page.locator('.ws-status')).toContainText('16 × 10칸 · 512 × 320 px · 1.6배')
    expect(await frameFaults(page)).toEqual([])

    // 붓: one drag is one step (a road along row 5, then down column 4).
    const small = { cols: 16, rows: 10 }
    await drag(page, small, [[0, 5], [3, 5], [7, 5], [10, 5], [10, 2]])
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBeGreaterThanOrEqual(14)
    const road = await readMap(asset.dir)
    expect(road.undo).toHaveLength(1)
    expect(road.cells.slice(5 * 16, 5 * 16 + 11)).toBe('1'.repeat(11))
    await expect(page.locator('.ws-bar')).toContainText(`위 재질 ${testMapUpperCount(road)}칸`)
    await shot(page, 't1-road')

    // 지우개 → 아래 재질.
    await page.getByRole('button', { name: '지우개 · 아래 재질로' }).click()
    await drag(page, small, [[0, 5], [1, 5]])
    await expect.poll(async () => (await readMap(asset.dir)).cells.slice(80, 82)).toBe('00')

    // 연결 채우기: the lower run around the road turns upper, then 되돌리기 brings it back, 다시 하기 again.
    await page.getByRole('button', { name: '연결 영역 채우기' }).click()
    const before = testMapUpperCount(await readMap(asset.dir))
    const at = await cellPoint(page, small, 15, 9)
    await page.mouse.click(at.x, at.y)
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBeGreaterThan(before + 100)
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(before)
    await page.getByRole('button', { name: '다시 하기' }).click()
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBeGreaterThan(before + 100)
    await page.keyboard.press('Meta+z')
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(before)

    const sizeButton = page.getByRole('button', { name: '시험 맵 크기 · 16 × 10칸' })
    const sizing = page.getByRole('dialog', { name: '시험 맵 크기' })
    await test.step('시험 맵 크기 창은 첫 입력 칸에 초점을 두고 Esc로 열기 단추에 돌아온다', async () => {
      await sizeButton.press('Enter')
      await expect(sizing.getByLabel('가로 칸', { exact: true })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(sizing).toBeHidden()
      await expect(sizeButton).toBeFocused()

      await sizeButton.click()
      await page.getByLabel('붓 크기').focus()
      await expect(page.getByLabel('붓 크기')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(sizing).toBeHidden()
      await expect(sizeButton).toBeFocused()
    })

    // 크기: the map's own edges are dragged; the dragged side grows or shrinks, one drag is one step.
    await test.step('맵의 변을 끌면 그쪽 칸이 늘고 줄며, 밖으로 나가는 칸을 끄는 동안 알린다', async () => {
      const kept = await readMap(asset.dir)
      const sizeNow = async () => { const map = await readMap(asset.dir); return `${map.cols}×${map.rows}` }
      const cell = (await page.getByRole('img', { name: '시험 맵', exact: true }).boundingBox())!.width / 16
      const pull = async (label: string, dx: number, dy: number, during?: () => Promise<void>) => {
        const box = (await page.getByRole('button', { name: label, exact: true }).boundingBox())!
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx * cell, y + dy * cell, { steps: 5 })
        await during?.()
        await page.mouse.up()
      }
      await pull('가로 칸 수', -8, 0, () => expect(page.locator('[data-tag="edge-right"]')).toContainText('밖으로 나가는 위 재질'))
      await expect.poll(sizeNow).toBe('8×10')
      expect((await readMap(asset.dir)).cells.slice(0, 8)).toBe(kept.cells.slice(0, 8))
      await page.getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(sizeNow).toBe('16×10')
      await pull('위쪽 세로 칸 수', 0, -1)
      await expect.poll(sizeNow).toBe('16×11')
      expect((await readMap(asset.dir)).cells).toBe('0'.repeat(16) + kept.cells)
      // 키보드: 화살표는 한 칸, Enter는 숫자 적기.
      const left = page.getByRole('button', { name: '왼쪽 가로 칸 수', exact: true })
      await left.press('ArrowLeft')
      await expect.poll(sizeNow).toBe('17×11')
      await left.press('Enter')
      await page.getByLabel('왼쪽 가로 칸', { exact: true }).fill('16')
      await page.keyboard.press('Enter')
      await expect.poll(sizeNow).toBe('16×11')
      for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => (await readMap(asset.dir)).cells).toBe(kept.cells)
    })

    // 크기: the window says what would be lost when shrinking, then grows to 40 × 40 to the right and down.
    await sizeButton.click()
    await sizing.getByLabel('가로 칸').fill('8')
    await expect(sizing).toContainText('밖으로 나가는 위 재질')
    await expect(sizing).toContainText('256 × 320 px')
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't1-size')
    await sizing.getByLabel('가로 칸').fill('40')
    await sizing.getByLabel('세로 칸').fill('40')
    await expect(sizing).toContainText('1280 × 1280 px')
    await sizing.getByRole('button', { name: '적용' }).click()
    await expect.poll(async () => { const map = await readMap(asset.dir); return `${map.cols}×${map.rows}` }).toBe('40×40')
    await expect(page.getByRole('button', { name: '시험 맵 크기 · 40 × 40칸' })).toBeFocused()
    const big = await readMap(asset.dir)
    expect(big.cells.slice(5 * 40, 5 * 40 + 11)).toBe('0011111111' + '1')
    await expect(page.locator('.ws-status')).toContainText('40 × 40칸 · 1280 × 1280 px · 0.44배')
    // 맞춰 보기: the whole map with no scroll; the 게임 칸 lines are hidden and say why.
    const area = page.locator('.tm-area')
    expect(await area.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(page.getByRole('button', { name: '게임 칸 선' })).toHaveAttribute('aria-disabled', 'true')
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't1-40')

    // Painting at 40 × 40 draws the changed pieces within one frame (16 ms).
    await page.getByRole('button', { name: '붓', exact: true }).click()
    const wide = { cols: 40, rows: 40 }
    await drag(page, wide, Array.from({ length: 20 }, (_, i) => [10 + i, 30] as [number, number]))
    const ms = Number(await page.getByRole('img', { name: '시험 맵' }).getAttribute('data-paint-ms'))
    // The renderer's clock steps by about 0.1 ms, so one stroke often reads 0; the whole-map redraw is the ceiling.
    const full = Number(await page.getByRole('img', { name: '시험 맵' }).getAttribute('data-draw-ms'))
    console.log(`T1 40×40 paint ms: ${ms} · whole map ${full}`)
    expect(ms).toBeGreaterThanOrEqual(0)
    expect(full).toBeLessThan(16)
    expect(ms).toBeLessThan(16)
    await expect.poll(async () => (await readMap(asset.dir)).cells.slice(30 * 40 + 10, 30 * 40 + 30)).toBe('1'.repeat(20))

    // 배율: 2배 scrolls, 확대 도구로 끈 영역은 그 영역을 맞춰 봄.
    await page.getByLabel('배율').selectOption('2')
    await expect(page.locator('.ws-status')).toContainText('· 2배')
    expect(await area.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await page.getByLabel('배율').selectOption('fit')
    await page.getByRole('button', { name: '확대 · 끌면 그 영역 맞춰 보기' }).click()
    const from = await cellPoint(page, wide, 8, 28), to = await cellPoint(page, wide, 18, 34)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await page.mouse.up()
    await expect(page.getByLabel('배율')).toHaveValue('area')
    await expect(page.getByRole('button', { name: '게임 칸 선' })).not.toHaveAttribute('aria-disabled', 'true')
    await shot(page, 't1-area')

    // The map is kept: back to a stage and to 맵 칠하기 again, the tab says 끝 and the map is the same.
    await page.getByRole('button', { name: '경계 모양으로' }).click()
    await expect(currentStage(page)).not.toHaveText('맵 칠하기')
    await expectStepStatus(page, '맵 칠하기', '끝')
    await openStage(page, '맵 칠하기')
    await expect(page.getByRole('button', { name: '시험 맵 크기 · 40 × 40칸' })).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W82 T2: 누른 자리 → 조각과 쓰인 곳 수, 이 자리만 바꿔 보기, 픽셀로 고치기, 같은 맵으로 다시 검사', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('조각 손질')
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const UP = '#ffce73', LOW = '#438575', DOT = '#a0522d'
  try {
    const tileset: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'words', description: '마른 모래' }, lower: { source: 'words', description: '짧은 풀밭' } }
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '모래길', request: '모래길', gameId: null,
      settings: { kind: 'tileset', tileset } })
    const plain = (color: string) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, color)
      return image
    }
    const { image: island } = tilesetComposed(tileset, plain(UP), plain(LOW))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(island.width, island.height, [UP, LOW, DOT], await asset.blobs.put(encodePng(island), 'png')), 'human')
    await touch.commitVersion('human')
    // The 16 pieces drawn from their shape (python tile_shape), as 마무리 would cut them.
    const sheet = pixelDocument(16, 16, [UP, LOW, DOT])
    const layer = sheet.layers[0]
    if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
    for (let n = 0; n < 16; n++) {
      const image = blankImage(16, 16)
      const shape = testMapShape(n, 16)
      for (let i = 0; i < 256; i++) setPixel(image, i % 16, Math.floor(i / 16), shape[i] ? UP : LOW)
      const id = `p${n}`
      sheet.frames[n] = { id, durationMs: 100 }
      layer.cels[id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
    }
    sheet.finish = { kind: 'tileset', tiles: sheet.frames.map(({ id }) => id), lower: null,
      variants: { upper: [], lower: [] }, weights: { upper: [1], lower: [1] }, harmonized: null }
    const finish = new StageStore<PixelDocument>(asset, '05-tileset')
    await finish.createDraft(sheet, 'human')

    await mkdir(fixture.userData)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    let page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    await expectStepStatus(page, '맵 칠하기', '건너뜀') // W99 g3 B17: the map is optional
    await openStage(page, '맵 칠하기')
    const small = { cols: 16, rows: 10 }
    // Out past the right edge and back: only the cell at the edge is painted, nothing on the next row.
    await drag(page, small, [[15, 1], [16, 1], [15, 1]])
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(1)
    expect((await readMap(asset.dir)).cells[1 * 16 + 15]).toBe('1')
    // A stroke, the screen left and opened again at once, another stroke: both are saved, in order.
    await drag(page, small, [[0, 0], [2, 0]])
    await openStage(page, '16조각')
    await openStage(page, '맵 칠하기')
    await drag(page, small, [[0, 9], [2, 9]])
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(7)
    expect((await readMap(asset.dir)).undo).toHaveLength(3)
    for (let i = 0; i < 3; i++) await page.keyboard.press('Meta+z')
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(0)
    await drag(page, small, [[0, 5], [10, 5], [10, 2]])
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(14)
    const road = await readMap(asset.dir)

    // 배치: press the road's top-left edge corner → its piece, and how many places use it (counted on the saved map).
    await page.getByRole('group', { name: '시험 맵 모드' }).getByRole('button', { name: '배치' }).click()
    await expect(page.getByRole('button', { name: '조각 그림 입혀 보기' })).toHaveAttribute('aria-pressed', 'true')
    await test.step('배치에서 H와 Z로 도구를 바꾸고 배율 입력에 초점이 있으면 키를 무시한다', async () => {
      const hand = page.getByRole('button', { name: '손 · 끌어 옮기기' })
      const zoom = page.getByRole('button', { name: '확대 · 끌면 그 영역 맞춰 보기' })
      await page.keyboard.press('h')
      await expect(hand).toHaveAttribute('aria-pressed', 'true')
      await page.getByLabel('배율').press('z')
      await expect(hand).toHaveAttribute('aria-pressed', 'true')
      await page.getByLabel('배율').blur()
      await page.keyboard.press('z')
      await expect(zoom).toHaveAttribute('aria-pressed', 'true')
      await page.getByLabel('배율').press('h')
      await expect(zoom).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: '자리 누르기 · 그 조각 고르기' }).click()
    })
    const box = (await page.getByRole('img', { name: '시험 맵' }).boundingBox())!
    const cornerAt = (x: number, y: number) => ({ x: box.x + x * box.width / small.cols, y: box.y + y * box.height / small.rows })
    const place = { x: 3, y: 5 } // corner between rows 4 and 5: the road's top edge
    const piece = testMapPiece(road, place.x, place.y)
    const count = testMapPlaces(road, piece).length
    expect(piece).toBe(4 | 8)
    await page.mouse.click(cornerAt(place.x, place.y).x, cornerAt(place.x, place.y).y)
    const pop = page.getByRole('dialog', { name: `조각 ${piece}` })
    await expect(pop).toContainText(`맵에서 ${count}곳`)
    await expect(page.locator('.ws-bar')).toContainText(`조각 ${piece} · 맵에서 ${count}곳`)
    await expect(page.getByRole('group', { name: '16장에서 고르기' }).getByRole('button', { name: '조각 0' })).toHaveAttribute('title', /맵에서/)
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't2-place')

    // 이 자리만 바꿔 보기: 시험 전용 — the map file does not change.
    await pop.getByRole('button', { name: '이 자리만 바꿔 보기' }).click()
    await page.getByRole('group', { name: '16장에서 고르기' }).getByRole('button', { name: '조각 15' }).click()
    await expect(page.locator('.ws-palette')).toContainText('바꿔 본 자리1 · 시험 전용')
    expect((await readMap(asset.dir)).revision).toBe(road.revision)

    // 픽셀로 고치기: a pixel in the middle of the piece, saved in 마무리's draft (so every place changes).
    await page.mouse.click(cornerAt(place.x, place.y).x, cornerAt(place.x, place.y).y)
    await pop.getByRole('button', { name: '픽셀로 고치기 · 게임에도 반영' }).click()
    await expect(page.getByRole('img', { name: '조각 픽셀' })).toBeVisible()
    await test.step('픽셀에서 I와 B로 도구를 바꾸고 글자를 입력할 때는 키를 무시한다', async () => {
      const picker = page.getByRole('button', { name: '스포이트' })
      const pencil = page.getByRole('button', { name: '연필' })
      await page.keyboard.press('i')
      await expect(picker).toHaveAttribute('aria-pressed', 'true')

      // Pixel mode has no text field. Exercise the window shortcut while a text field receives the key.
      await page.evaluate(() => {
        const input = document.createElement('input')
        input.setAttribute('aria-label', '단축키 시험 입력')
        document.body.append(input)
      })
      const input = page.getByRole('textbox', { name: '단축키 시험 입력' })
      await input.press('b')
      await expect(input).toHaveValue('b')
      await expect(picker).toHaveAttribute('aria-pressed', 'true')
      await input.blur()
      await page.keyboard.press('b')
      await expect(pencil).toHaveAttribute('aria-pressed', 'true')
      await input.fill('')
      await input.press('i')
      await expect(input).toHaveValue('i')
      await expect(pencil).toHaveAttribute('aria-pressed', 'true')
      await input.evaluate((el) => el.remove())
    })
    await page.getByRole('group', { name: '팔레트' }).getByRole('button', { name: DOT }).click()
    const pixels = (await page.getByRole('img', { name: '조각 픽셀' }).boundingBox())!
    // Two quick strokes: the second does not wait for the first to come back, and both are saved.
    await page.mouse.click(pixels.x + 8.5 * pixels.width / 16, pixels.y + 10.5 * pixels.height / 16)
    await page.mouse.click(pixels.x + 9.5 * pixels.width / 16, pixels.y + 10.5 * pixels.height / 16)
    const savedPixels = async () => {
      const draft = await finish.readDraft()
      const body = draft.document.layers[0]
      if (body.kind !== 'pixel') return null
      const image = decodePng(await asset.blobs.get(body.cels[`p${piece}`].image))
      return [pixelAt(image, 8, 10), pixelAt(image, 9, 10)]
    }
    await expect.poll(savedPixels).toEqual([DOT, DOT])
    await expect(page.locator('.ws-bar')).toContainText(`조각 ${piece} · 저장됨`)
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't2-pixel')

    // 같은 맵으로 다시 검사: before ↔ after on the same map, the changed places counted, 마무리 check answered.
    await page.getByRole('button', { name: '같은 맵으로 다시 검사' }).click()
    await expect(page.getByRole('img', { name: '고치기 전' })).toBeVisible()
    await expect(page.locator('.ws-palette')).toContainText(`바뀐 자리${count}`)
    await expect(page.locator('.ws-palette')).toContainText('고친 조각1')
    await expect(page.locator('.ws-bar')).toContainText(/막힘 \d+ · 알림 \d+/, { timeout: 90_000 })
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't2-recheck')
    // 되돌리기 in 픽셀 counts too: both strokes undone → nothing changed, redone → the piece is changed again.
    await page.getByRole('group', { name: '시험 맵 모드' }).getByRole('button', { name: '픽셀' }).click()
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect.poll(savedPixels).toEqual([DOT, UP])
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect.poll(savedPixels).toEqual([UP, UP])
    await expect(page.getByRole('button', { name: '같은 맵으로 다시 검사' })).toBeDisabled()
    await page.getByRole('button', { name: '다시 하기' }).click()
    await expect.poll(savedPixels).toEqual([DOT, UP])
    await expect(page.getByRole('button', { name: '같은 맵으로 다시 검사' })).toBeEnabled()
    await page.getByRole('button', { name: '같은 맵으로 다시 검사' }).click()
    await expect(page.locator('.ws-bar')).toContainText(/막힘 \d+ · 알림 \d+/, { timeout: 90_000 })
    // W82 Tfix2: a fast drag (one pointer move from x 4 to 11) saves every pixel on the line between, and 다시 검사
    // pressed at once checks the draft with that stroke saved.
    await page.getByRole('group', { name: '시험 맵 모드' }).getByRole('button', { name: '픽셀' }).click()
    const grid = (await page.getByRole('img', { name: '조각 픽셀' }).boundingBox())!
    const pixelAt_ = (x: number) => ({ x: grid.x + (x + 0.5) * grid.width / 16, y: grid.y + 7.5 * grid.height / 16 })
    await page.mouse.move(pixelAt_(4).x, pixelAt_(4).y)
    await page.mouse.down()
    const pieceCanvas = page.getByRole('img', { name: '조각 픽셀' })
    await pieceCanvas.evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!
      const clearRect = ctx.clearRect.bind(ctx)
      canvas.dataset.redraws = '0'
      ctx.clearRect = (...args) => {
        canvas.dataset.redraws = String(Number(canvas.dataset.redraws) + 1)
        clearRect(...args)
      }
    })
    await page.mouse.move(pixelAt_(11).x, pixelAt_(11).y, { steps: 1 })
    await expect(pieceCanvas).toHaveAttribute('data-redraws', '1')
    await page.mouse.up()
    await page.getByRole('button', { name: '같은 맵으로 다시 검사' }).click()
    const savedRow = async () => {
      const body = (await finish.readDraft()).document.layers[0]
      if (body.kind !== 'pixel') return null
      const image = decodePng(await asset.blobs.get(body.cels[`p${piece}`].image))
      return Array.from({ length: 8 }, (_, i) => pixelAt(image, 4 + i, 7))
    }
    await expect.poll(savedRow).toEqual(Array(8).fill(DOT))
    await expect(page.locator('.ws-bar')).toContainText(/막힘 \d+ · 알림 \d+/, { timeout: 90_000 })
    // W82 Tfix3 (2차 리뷰 11): the run's state cannot be read → the wait ends 「검사 결과를 읽지 못함 · 다시 검사」, and
    // 마무리로 stays open; 다시 검사 once it can be read answers again.
    const swapBatch = (broken: boolean) => app!.evaluate(({ ipcMain }, broken) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers
      const kept = globalThis as unknown as { batchHandler?: unknown }
      if (broken) {
        kept.batchHandler = handlers.get('runs:batch')
        handlers.set('runs:batch', () => { throw new Error('상태를 읽을 수 없음') })
      } else handlers.set('runs:batch', kept.batchHandler)
    }, broken)
    await swapBatch(true)
    await page.getByRole('group', { name: '시험 맵 모드' }).getByRole('button', { name: '픽셀' }).click()
    await page.getByRole('button', { name: '같은 맵으로 다시 검사' }).click()
    await expect(page.locator('.ws-state')).toHaveText('검사 실패', { timeout: 20_000 })
    await expect(page.locator('.ws-palette')).toContainText('검사 결과를 읽지 못함 · 다시 검사')
    await expect(page.getByRole('button', { name: '마무리로' })).toBeEnabled()
    await swapBatch(false)
    await page.locator('.ws-palette').getByRole('button', { name: '다시 검사' }).click()
    await expect(page.locator('.ws-bar')).toContainText(/막힘 \d+ · 알림 \d+/, { timeout: 90_000 })
    await test.step('픽셀 저장 중 재진입은 먼저 보낸 획을 기다리고 거절된 두 획은 선택할 때까지 남긴다', async () => {
      const pixelMode = () => page.getByRole('group', { name: '시험 맵 모드' }).getByRole('button', { name: '픽셀' })
      const openPixels = async () => {
        await pixelMode().click()
        await page.getByRole('button', { name: `조각 ${piece}`, exact: true }).click()
        await page.getByRole('group', { name: '팔레트' }).getByRole('button', { name: DOT }).click()
      }
      const draw = async (x: number) => {
        const box = (await page.getByRole('img', { name: '조각 픽셀' }).boundingBox())!
        await page.mouse.click(box.x + (x + 0.5) * box.width / 16, box.y + 5.5 * box.height / 16)
      }
      const row = async () => {
        const body = (await finish.readDraft()).document.layers[0]
        if (body.kind !== 'pixel') return null
        const image = decodePng(await asset.blobs.get(body.cels[`p${piece}`].image))
        return [4, 5, 6, 7, 8].map((x) => pixelAt(image, x, 5))
      }
      await openPixels()
      const first = await pauseIpc(app!, STAGE_IPC.editTileWorkspace, { before: true })
      await draw(4)
      await first.wait()
      try {
        await openStage(page, '16조각')
        await openStage(page, '맵 칠하기')
        await expect(page.locator('.ws-state')).toHaveText('픽셀 저장 기다리는 중')
        await expect(pixelMode()).toHaveAttribute('aria-disabled', 'true')
      } finally {
        await first.resume()
      }
      await expect(pixelMode()).not.toHaveAttribute('aria-disabled', 'true')
      await openPixels()
      await draw(5)
      await expect.poll(async () => (await row())?.slice(0, 2)).toEqual([DOT, DOT])
      await expect(page.locator('.ws-state')).toContainText('저장됨')
      const blocked = await pauseIpc(app!, STAGE_IPC.editTileWorkspace, { before: true })
      // The stroke includes a cell already painted DOT. A concurrent change there must survive.
      await drag(page, { cols: 16, rows: 16 }, [[5, 5], [6, 5]], '조각 픽셀')
      await blocked.wait()
      try {
        await draw(7)
        const foreign = await page.evaluate(async ({ target, cut, color, other }) => {
          const work = await window.aixelStages.readTileWorkspace(target)
          return (await window.aixelStages.editTileWorkspace(target, work!.hash, { kind: 'paint', cut, cells: [{ x: 5, y: 5, color: other }, { x: 8, y: 5, color }] })).ok
        }, { target: { root: fixture.library.root, assetId: asset.meta.assetId, stageId: '05-tileset' }, cut: `p${piece}`, color: DOT, other: UP })
        expect(foreign).toBe(true)
      } finally {
        await blocked.resume()
      }
      let alert = page.getByRole('alert').filter({ hasText: '픽셀 2건 저장 못 함' })
      await expect(alert).toContainText('작업본이 바뀌었습니다')
      await openStage(page, '16조각')
      await openStage(page, '맵 칠하기')
      await expect(alert).toBeVisible()
      await expect.poll(async () => (await row())?.map((value) => value === DOT)).toEqual([true, false, false, false, true])
      const folder = join(asset.dir, '.pending-edits')
      const files = async () => (await readdir(folder).catch(() => [])).filter(file => file.startsWith('tile-'))
      await app!.evaluate(({ dialog }) => {
        const state = globalThis as unknown as { tileButtons: string[][] }
        state.tileButtons = []
        dialog.showMessageBox = (async (...args: unknown[]) => {
          state.tileButtons.push((args.at(-1) as { buttons: string[] }).buttons)
          return { response: state.tileButtons.length === 1 ? 0 : 1, checkboxChecked: false }
        }) as typeof dialog.showMessageBox
      })
      const names = await files()
      expect(names).toHaveLength(1)
      const record = JSON.parse(await readFile(join(folder, names[0]), 'utf8'))
      expect(record.hash).toMatch(/^[0-9a-f]{64}$/)
      expect(record.waiting).toHaveLength(2)
      expect(record.before[JSON.stringify([`p${piece}`, 5, 5])]).toBe(DOT)
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      await expect.poll(() => app!.evaluate(() => (globalThis as unknown as { tileButtons: string[][] }).tileButtons))
        .toEqual([['계속 편집', '보관 후 닫기']])
      await expect(alert).toBeVisible()
      const closed = page.waitForEvent('close')
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      await closed
      await app!.close()

      // Open the same library from another profile. Only the asset travels with it.
      const profile = join(fixture.userData, 'second')
      await mkdir(profile)
      await writeTestSettings(profile, { agyDraw: false })
      app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
      page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name: '모래길', exact: true }).click()
      await openStage(page, '맵 칠하기')
      alert = page.getByRole('alert').filter({ hasText: '픽셀 2건 저장 못 함' })
      await expect(alert).toContainText('자산에서 불러왔습니다')
      await alert.getByRole('button', { name: '다시 적용' }).click()
      await expect.poll(row).toEqual([DOT, UP, DOT, DOT, DOT])
      await expect.poll(files).toEqual([])
      await expect(alert).toHaveCount(0)
      await openPixels()
      await page.getByRole('button', { name: '같은 맵으로 다시 검사' }).click()
      await expect(page.locator('.ws-bar')).toContainText(/막힘 \d+ · 알림 \d+/, { timeout: 90_000 })
    })
    await page.getByRole('button', { name: '마무리로' }).click()
    await expect(currentStage(page)).toHaveText('마무리')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W82 T3: 바탕과 장식 · 변형 네 장과 비율, 무늬 찍기와 고정 칸, 다시 섞기, 장식 속성과 찍기, 층별 지우개, 보내기', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('바탕과 장식')
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const COLORS = ['#438575', '#5fa35a', '#e7d36b', '#7a5a3a']
  try {
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '풀밭', request: '풀밭', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 4 } } })
    const sheet = pixelDocument(16, 16, COLORS)
    const layer = sheet.layers[0]
    if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
    for (const [n, color] of COLORS.entries()) {
      const image = blankImage(16, 16)
      for (let i = 0; i < 256; i++) setPixel(image, i % 16, Math.floor(i / 16), (i % 16 + Math.floor(i / 16)) % 7 ? color : '#2f5f4f')
      sheet.frames[n] = { id: `v${n}`, durationMs: 100 }
      layer.cels[`v${n}`] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
    }
    sheet.finish = { kind: 'material', route: 'drafts', swatch: null }
    await new StageStore<PixelDocument>(asset, '05-material').createDraft(sheet, 'human')
    const stonePng = join(fixture.userData, '..', '돌무더기.png')
    const stone = blankImage(16, 16)
    for (let y = 4; y < 13; y++) for (let x = 3; x < 14; x++) if ((x - 8) ** 2 + (y - 9) ** 2 < 22) setPixel(stone, x, y, (x + y) % 3 ? '#9a9a92' : '#6b6b66')
    await writeFile(stonePng, encodePng(stone))
    const read = async (): Promise<BaseMapFile> => JSON.parse(await readFile(join(asset.dir, BASE_MAP_FILE), 'utf8')) as BaseMapFile
    const readOr = async (): Promise<BaseMapFile | null> => read().catch(() => null)

    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, stonePng)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '풀밭', exact: true }).click()
    await expect(page.locator('.ws-tab').filter({ hasText: '바탕과 장식' })).toContainText('남음')
    await openStage(page, '바탕과 장식')
    const map = { cols: 16, rows: 10 }
    const name = '바탕 시험 맵'
    await expect(page.getByRole('img', { name, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '변형 1 비율 직접 적기' })).toHaveText('70%')
    await expect(page.getByRole('button', { name: '변형 4 비율 직접 적기' })).toHaveText('5%')
    expect(await frameFaults(page)).toEqual([])

    // 무늬 찍기: 변형 3 on three cells → three 고정 칸 with variant 2.
    await page.getByRole('button', { name: '찍을 무늬 · 변형 3' }).click()
    await drag(page, map, [[2, 2], [4, 2]], name)
    await expect.poll(async () => (await readOr())?.pins).toEqual({ 34: 2, 35: 2, 36: 2 })
    await expect(page.locator('.ws-bar')).toContainText('고정 칸 3')
    // 고정 칸: pins what the cell shows now; pressing again unpins.
    await page.keyboard.press('p')
    const before = await read()
    const free = baseVariant(before, 10, 6)
    const at = await cellPoint(page, map, 10, 6, name)
    await page.mouse.click(at.x, at.y)
    await expect.poll(async () => (await read()).pins[String(6 * 16 + 10)]).toBe(free)
    await shot(page, 't3-base')

    // 다시 섞기: the seed goes up by one, pins stay.
    await page.getByRole('button', { name: '다시 섞기' }).click()
    await expect.poll(async () => (await read()).seed).toBe(before.seed + 1)
    expect(Object.keys((await read()).pins)).toHaveLength(4)
    await expect(page.getByLabel('시드')).toHaveText(`시드 ${before.seed + 1}`)
    // 비율: a border shares the two beside it, a typed one takes from the next; the sum stays 100.
    const border = page.getByRole('button', { name: '변형 1과 변형 2의 경계' })
    const bar = (await border.boundingBox())!
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
    await page.mouse.down()
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2 - 32, { steps: 4 })
    await expect(page.getByRole('button', { name: '변형 1 비율 직접 적기' })).toHaveText('50%')
    expect((await read()).weights).toEqual([70, 15, 10, 5])
    await page.mouse.up()
    await expect.poll(async () => (await read()).weights).toEqual([50, 35, 10, 5])
    await border.press('ArrowDown')
    await expect.poll(async () => (await read()).weights).toEqual([51, 34, 10, 5])
    await page.getByRole('button', { name: '변형 1 비율 직접 적기' }).click()
    await page.getByLabel('변형 1 비율 %').fill('60')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await read()).weights).toEqual([60, 25, 10, 5])

    // 장식: import a picture, 막힘 turns on 한 칸 충돌 and takes 밟기 away.
    await page.getByRole('group', { name: '바탕과 장식' }).getByRole('button', { name: '장식' }).click()
    await page.getByRole('button', { name: '장식 더하기 · 그림 가져오기' }).click()
    await expect(page.getByLabel('찍을 장식')).toHaveValue(/^d/)
    await expect.poll(async () => (await read()).decos.map(({ name: n }) => n)).toEqual(['돌무더기'])
    await page.getByRole('group', { name: '반응' }).getByRole('button', { name: '조사' }).click()
    await page.getByLabel('동작 키').fill('stone_look')
    await page.getByRole('group', { name: '통행' }).getByRole('button', { name: '막힘' }).click()
    await expect(page.getByRole('group', { name: '충돌' }).getByRole('button', { name: '한 칸' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('group', { name: '반응' }).getByRole('button', { name: '밟기' })).toHaveAttribute('aria-disabled', 'true')
    await expect.poll(async () => (await read()).decos[0]).toMatchObject({ passage: 'blocked', collision: 'cell', reaction: 'inspect', actionKey: 'stone_look' })
    // 찍기 on four cells, then 여러 칸 복사 of two and a stamp of the copy.
    await drag(page, map, [[6, 3], [9, 3]], name)
    await expect.poll(async () => Object.keys((await read()).deco).length).toBe(4)
    await page.keyboard.press('m')
    await drag(page, map, [[6, 3], [7, 3]], name)
    await expect(page.getByRole('button', { name: /찍기 · 복사한 2칸/ })).toHaveAttribute('aria-pressed', 'true')
    const copyAt = await cellPoint(page, map, 1, 8, name)
    await page.mouse.click(copyAt.x, copyAt.y)
    await expect.poll(async () => Object.keys((await read()).deco).sort()).toEqual(['130', '129', '54', '55', '56', '57'].sort())
    await expect(page.locator('.ws-bar')).toContainText('장식 6칸 · 막힘 6')
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't3-deco')

    // 층별 지우개: with 장식 picked it takes decorations only; the 고정 칸 under them stay.
    const pinsBefore = (await read()).pins
    await page.getByRole('button', { name: /^장식\s*\d+칸/ }).click()
    await expect(page.getByRole('button', { name: /^장식\s*\d+칸/ })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('e')
    await drag(page, map, [[2, 2], [9, 3]], name)
    await expect.poll(async () => Object.keys((await read()).deco).length).toBeLessThan(6)
    expect((await read()).pins).toEqual(pinsBefore)
    // 다시 섞기 keeps decorations where they are.
    const decoBefore = (await read()).deco
    await page.getByRole('group', { name: '바탕과 장식' }).getByRole('button', { name: '바탕' }).click()
    await page.getByRole('button', { name: '다시 섞기' }).click()
    await expect.poll(async () => (await read()).seed).toBe(before.seed + 2)
    expect((await read()).deco).toEqual(decoBefore)

    // 40 × 40: one stamped cell drawn within a frame.
    await page.getByRole('button', { name: /시험 맵 크기/ }).click()
    await expect(page.getByLabel('가로 칸', { exact: true })).toBeFocused()
    await page.getByLabel('가로 칸', { exact: true }).fill('40')
    await page.getByLabel('세로 칸', { exact: true }).fill('40')
    await page.getByRole('dialog', { name: '시험 맵 크기' }).getByRole('button', { name: '적용' }).click()
    await expect.poll(async () => (await read()).cols).toBe(40)
    expect((await read()).deco).toEqual(Object.fromEntries(Object.entries(decoBefore).map(([k, v]) => [String(Math.floor(Number(k) / 16) * 40 + Number(k) % 16), v])))
    await page.keyboard.press('b')
    await drag(page, { cols: 40, rows: 40 }, [[20, 20], [30, 20], [30, 30]], name)
    const ms = Number(await page.getByRole('img', { name, exact: true }).getAttribute('data-paint-ms'))
    expect(ms).toBeLessThan(16)
    const full = Number(await page.getByRole('img', { name, exact: true }).getAttribute('data-draw-ms'))
    console.log(`T3 40×40 paint ms: ${ms} · whole map ${full}`)
    expect(full).toBeLessThan(16)

    // 보내기: rows to check, sent with the tileset, not from here, 확정 stays in aixel.
    await page.getByRole('group', { name: '바탕과 장식' }).getByRole('button', { name: '보내기' }).click()
    await expect(page.locator('.tm-send')).toContainText('타일셋과 함께 보내기')
    await expect(page.locator('.tm-send')).toContainText('돌무더기')
    await expect(page.getByRole('button', { name: '게임에 보내기' })).toHaveCount(0)
    await page.getByRole('button', { name: '바탕 · 장식 확정' }).click()
    await expect.poll(async () => (await read()).confirmed).not.toBeNull()
    await expect(page.locator('.ws-bar')).toContainText('확정함')
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't3-send')
    // 고른 무늬 원본 고치기 opens 마무리 on the picked variant.
    await page.getByRole('group', { name: '바탕과 장식' }).getByRole('button', { name: '바탕' }).click()
    await page.getByRole('button', { name: '찍을 무늬 · 변형 4' }).click()
    await page.getByRole('button', { name: '고른 무늬 원본 고치기' }).click()
    await expect(currentStage(page)).toHaveText('마무리')
    await expect(page.getByLabel('변형', { exact: true }).locator('option:checked')).toHaveText('변형 4')
    await expect(page.locator('.ws-tab').filter({ hasText: '바탕과 장식' })).toContainText('끝')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W82 Tfix2: 저장 못 하면 편집을 남기고 다시 시도, 재질을 다시 열면 바탕과 장식이 그대로, 창을 닫아도 남은 저장', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('바탕 저장 실패')
  let child: ChildProcess | undefined
  const COLORS = ['#438575', '#5fa35a']
  let assetDir: string | null = null
  try {
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '자갈밭', request: '자갈밭', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 2 } } })
    assetDir = asset.dir
    const sheet = pixelDocument(16, 16, COLORS)
    const layer = sheet.layers[0]
    if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
    for (const [n, color] of COLORS.entries()) {
      const image = blankImage(16, 16)
      for (let i = 0; i < 256; i++) setPixel(image, i % 16, Math.floor(i / 16), color)
      sheet.frames[n] = { id: `v${n}`, durationMs: 100 }
      layer.cels[`v${n}`] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
    }
    sheet.finish = { kind: 'material', route: 'drafts', swatch: null }
    await new StageStore<PixelDocument>(asset, '05-material').createDraft(sheet, 'human')
    const read = async (): Promise<BaseMapFile | null> => JSON.parse(await readFile(join(asset.dir, BASE_MAP_FILE), 'utf8').catch(() => 'null')) as BaseMapFile | null

    const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const electronProcess = app.process()
    child = electronProcess
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '자갈밭', exact: true }).click()
    await expect(page.locator('.ws-tab').filter({ hasText: '바탕과 장식' })).toContainText('남음')
    await openStage(page, '바탕과 장식')
    const map = { cols: 16, rows: 10 }
    const name = '바탕 시험 맵'
    await page.getByRole('button', { name: '찍을 무늬 · 변형 2' }).click()
    const stamp = async (x: number, y: number) => {
      const at = await cellPoint(page, map, x, y, name)
      await page.mouse.click(at.x, at.y)
    }
    await stamp(1, 1)
    await expect.poll(async () => (await read())?.pins).toEqual({ 17: 1 })

    // The material folder cannot be written: the stamp stays on the map, and the state says so.
    await chmod(asset.dir, 0o555)
    await stamp(2, 1)
    await expect(page.locator('.ws-state')).toHaveText('저장 못 함 · 다시 시도')
    await expect(page.locator('button.ws-next')).toHaveText('다시 시도')
    expect((await read())?.pins).toEqual({ 17: 1 })
    // Leave and open the material again (the folder can be written again, nothing saved since): the map tab and the
    // painted map are there, not the older one on disk.
    await chmod(asset.dir, 0o755)
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await page.getByRole('button', { name: '자갈밭', exact: true }).click()
    await expect(page.locator('.ws-tab').filter({ hasText: '바탕과 장식' })).toContainText('지금')
    await expect(page.getByRole('img', { name, exact: true })).toBeVisible()
    await expect(page.locator('.ws-state')).toHaveText('저장 못 함 · 다시 시도')
    await expect(page.locator('.ws-palette, .ws-canvas').first()).toBeVisible()
    // 다시 시도: both stamps are saved.
    await page.locator('button.ws-next').click()
    await expect.poll(async () => (await read())?.pins).toEqual({ 17: 1, 18: 1 })
    await expect(page.locator('.ws-state')).toHaveText('고정 칸 2')
    expect(await frameFaults(page)).toEqual([])

    const other = (await read())!
    const image = blankImage(16, 16)
    setPixel(image, 8, 8, '#ff0000')
    const picture = await asset.blobs.put(encodePng(image), 'png')
    const foreign = { ...other, revision: other.revision + 1, deco: { 0: 'd1' },
      decos: [{ id: 'd1', name: '돌', picture, passage: 'open', collision: 'none', reaction: 'none', actionKey: '' }] }
    await writeFile(join(asset.dir, BASE_MAP_FILE), JSON.stringify(foreign))
    await stamp(5, 1)
    await page.getByRole('button', { name: '최신으로 다시 열기' }).click()
    await page.getByRole('group', { name: '바탕과 장식' }).getByRole('button', { name: '장식' }).click()
    await expect(page.locator('.tm-deco-head img')).toBeVisible()
    await page.getByRole('group', { name: '바탕과 장식' }).getByRole('button', { name: '바탕' }).click()

    // The second stamp is still in the renderer when the first save is paused and the app is asked to quit twice.
    const paused = await pauseIpc(app, STAGE_IPC.saveBaseMap, { before: true })
    await page.getByRole('button', { name: '찍을 무늬 · 변형 2' }).click()
    await stamp(3, 1)
    await stamp(4, 1)
    await paused.wait()
    await app.evaluate(({ app }) => {
      app.quit()
      app.quit()
    })
    await new Promise((resolve) => setTimeout(resolve, 10_200))
    expect(electronProcess.exitCode).toBeNull()
    expect((await read())?.pins).toEqual({ 17: 1, 18: 1 })
    await paused.resume()
    await expect.poll(() => electronProcess.exitCode, { timeout: 5000 }).toBe(0)
    expect((await read())?.pins).toEqual({ 17: 1, 18: 1, 19: 1, 20: 1 })
  } finally {
    if (assetDir) await chmod(assetDir, 0o755).catch(() => undefined)
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    }
    await fixture.dispose()
  }
})
