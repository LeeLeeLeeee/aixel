// W83 qmap · 쿼터뷰 맵 칠하기: 마름모 칸을 붓 · 빈 곳 · 채우기로 칠하고, 경계 모양이 칠한 맵에 두께 옆면과 밀어 보기를
// 그리며, 자리를 누르면 그 조각과 쓰인 자리를 보이고, 다시 열어도 남는다. 칠하기 전 경계 모양은 「예시 맵」이다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { choiceRef } from '../../src/core/stages/assetInputs'
import { StageStore } from '../../src/core/stage'
import { composedIsland } from '../../src/core/kinds/tileCompose'
import { liveEdge } from '../../src/core/kinds/tileEdgeAsk'
import { blankImage, encodePng } from '../../src/core/png'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { emptyTestMap, quarterMapPoint, testMapPixels, testMapPlaces, testMapPiece, testMapUpperCount, type TestMapFile } from '../../src/shared/tileTestMap'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import { frameFaults } from './frameFaults'
import { prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage } from './w82Tabs'

const shots = process.env.AIXEL_QMAP_SHOTS
const MAP_NAME = '쿼터뷰 시험 맵'

async function openStage(page: Page, name: string): Promise<void> {
  await page.locator('.ws-tab-name').filter({ hasText: new RegExp(`^${name}$`) }).click()
  await expect(currentStage(page)).toHaveText(name)
}

async function readMap(dir: string): Promise<TestMapFile> {
  const text = await readFile(join(dir, TEST_MAP_FILE), 'utf8').catch(() => null)
  return text ? JSON.parse(text) as TestMapFile : emptyTestMap()
}

/** The screen point of cell (u, v)'s centre on the shown quarter map (the picture's top part is the diamonds). */
async function cellPoint(page: Page, map: { cols: number; rows: number }, u: number, v: number, T: number, thickness = 0) {
  const box = (await page.getByRole('img', { name: MAP_NAME, exact: true }).boundingBox())!
  const size = testMapPixels(map, T, true, thickness)
  const at = quarterMapPoint(u + 0.5, v + 0.5, map.rows, T)
  return { x: box.x + at.x * box.width / size.width, y: box.y + at.y * box.height / size.height }
}

async function drag(page: Page, map: { cols: number; rows: number }, cells: [number, number][], T: number): Promise<void> {
  const first = await cellPoint(page, map, ...cells[0], T)
  await page.mouse.move(first.x, first.y)
  await page.mouse.down()
  for (const cell of cells.slice(1)) {
    const at = await cellPoint(page, map, ...cell, T)
    await page.mouse.move(at.x, at.y, { steps: 3 })
  }
  await page.mouse.up()
}

test('W83 qmap: 쿼터뷰 맵 칠하기 → 경계 모양에 같은 맵 · 옆면 → 다시 열어도 남음, 안 칠한 맵은 예시 맵', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('쿼터뷰 맵 칠하기')
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  const gameId = 'quarter-game'
  const { root } = fixture.library
  await writeTestSettings(fixture.userData)
  await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
    schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'quarter', floorThickness: 6,
    tileSize: { width: 32, height: 16 }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  })
  const name = '풀밭 바닥'
  const T = 32
  const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
  const wordsName = '글로 쓴 풀밭 바닥'
  await createKindAsset({ root, name: wordsName, request: wordsName, gameId,
    settings: { kind: 'tileset', tileset: { tileSize: T, view: 'quarter', layout: 16,
      upper: { source: 'words', description: '풀밭' }, lower: { source: 'empty' } } } })
  const { asset } = await createKindAsset({ root, name, request: name, gameId, assetInputs: [upper],
    settings: { kind: 'tileset', tileset: { tileSize: T, view: 'quarter', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } } } })
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const open = async (stage: string) => {
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await openStage(page, stage)
    return page
  }
  try {
    // 안 칠한 쿼터뷰: 경계 모양은 앱의 예시 맵을 「예시 맵」이라 하고 그대로 보인다.
    let page = await open('경계 모양')
    await expect(page.getByText('예시 맵 · 맵 칠하기에서 칠하면 그 맵으로')).toBeVisible()
    await expect(page.locator('.ws-status')).toContainText('예시 맵 · 12 × 8칸')

    // 맵 칠하기: 마름모 칸에 붓으로 길, 빈 곳 칠하기로 구멍, 연결 채우기.
    await openStage(page, '맵 칠하기')
    const map = { cols: 16, rows: 10 }
    const shown = page.getByRole('img', { name: MAP_NAME, exact: true })
    await expect(shown).toBeVisible()
    await expect(page.locator('.ws-status')).toContainText('16 × 10칸 · 416 × 208 px')
    await expect(page.locator('.ws-status')).toContainText('쿼터뷰')
    expect(await frameFaults(page)).toEqual([])

    await page.getByRole('button', { name: /시험 맵 크기/ }).click()
    const sizing = page.getByRole('dialog', { name: '시험 맵 크기' })
    const pxWidth = sizing.getByLabel('그림 가로 px')
    const pxHeight = sizing.getByLabel('그림 세로 px')
    await expect(pxWidth).toHaveValue('416')
    await expect(pxHeight).toHaveValue('208')
    await expect(sizing.getByLabel('늘릴 쪽').locator('option')).toHaveText([
      '오른쪽 아래 · 왼쪽 아래', '왼쪽 위 · 왼쪽 아래', '오른쪽 아래 · 오른쪽 위', '왼쪽 위 · 오른쪽 위'
    ])
    await pxWidth.fill('432')
    await expect(sizing.getByLabel('가로 칸')).toHaveValue('17')
    await expect(pxHeight).toHaveValue('216')
    await pxHeight.fill('224')
    await expect(sizing.getByLabel('세로 칸')).toHaveValue('11')
    await expect(pxWidth).toHaveValue('448')
    await sizing.getByRole('button', { name: '적용' }).click()
    await expect(page.locator('.ws-status')).toContainText('17 × 11칸 · 448 × 224 px')
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect(page.locator('.ws-status')).toContainText('16 × 10칸 · 416 × 208 px')

    await drag(page, map, [[2, 2], [6, 2], [6, 6]], T)
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(9)
    const road = await readMap(asset.dir)
    expect(road.cells.slice(2 * 16 + 2, 2 * 16 + 7)).toBe('11111')
    for (let v = 2; v <= 6; v++) expect(road.cells[v * 16 + 6]).toBe('1')

    await page.getByRole('button', { name: '연결 영역 채우기' }).click()
    const corner = await cellPoint(page, map, 0, 0, T)
    await page.mouse.click(corner.x, corner.y)
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(160)
    await page.getByRole('button', { name: '붓', exact: true }).click()
    await page.getByRole('button', { name: '빈 곳 칠하기' }).click()
    await page.getByLabel('붓 크기').selectOption('2')
    const hole = await cellPoint(page, map, 9, 4, T)
    await page.mouse.click(hole.x, hole.y)
    await page.getByLabel('붓 크기').selectOption('1')
    const front = await cellPoint(page, map, 15, 9, T)
    await page.mouse.click(front.x, front.y)
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(155)
    const painted = await readMap(asset.dir)
    expect([4 * 16 + 9, 4 * 16 + 10, 5 * 16 + 9, 5 * 16 + 10, 9 * 16 + 15].map((i) => painted.cells[i])).toEqual(['0', '0', '0', '0', '0'])
    // The diamonds on screen: the cell under the pointer's centre is the empty one, its neighbour holds grass.
    const pixels = await shown.evaluate((canvas: HTMLCanvasElement, at) => {
      const ctx = canvas.getContext('2d')!
      return at.map(([x, y]) => ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data[3])
    }, [quarterMapPoint(9.5, 4.5, map.rows, T), quarterMapPoint(3.5, 3.5, map.rows, T)].map(({ x, y }) => [x, y]))
    expect(pixels).toEqual([0, 255])
    await shot(page, '01-quarter-map-paint')

    // 경계 모양: the same painted map with the game's 6 px sides, 두께 0 ↔ 게임 두께 밀어 보기.
    await openStage(page, '경계 모양')
    await expect(page.getByText('예시 맵 · 맵 칠하기에서 칠하면 그 맵으로')).toHaveCount(0)
    const thick = page.getByRole('img', { name: MAP_NAME, exact: true })
    await expect(thick).toBeVisible()
    await expect(page.getByRole('img', { name: '두께 0 px', exact: true })).toBeVisible()
    await expect(page.getByText('게임 두께 6 px', { exact: true })).toBeVisible()
    const sides = await page.evaluate(() => {
      const after = document.querySelector<HTMLCanvasElement>('canvas[aria-label="쿼터뷰 시험 맵"]')!
      const before = document.querySelector<HTMLCanvasElement>('canvas[aria-label="두께 0 px"]')!
      const a = after.getContext('2d')!.getImageData(0, 0, after.width, after.height).data
      const b = before.getContext('2d')!.getImageData(0, 0, before.width, before.height).data
      let added = 0
      for (let i = 3; i < a.length; i += 4) if (a[i] && !b[i]) added++
      return { width: after.width, height: after.height, added }
    })
    expect(sides).toMatchObject({ width: 416, height: 214 })
    expect(sides.added).toBeGreaterThan(200)
    await expect(page.locator('.ws-status')).toContainText('16 × 10칸')
    await shot(page, '02-quarter-edge-6px')

    // 자리 누르기 → 그 조각과 쓰인 자리; 붓은 꺼진 까닭을 말한다.
    const place = { x: 9, y: 4 }
    const piece = testMapPiece(painted, place.x, place.y)
    const box = (await thick.boundingBox())!
    const size = testMapPixels(map, T, true, 6)
    await page.mouse.click(box.x + 8, box.y + 8)
    await expect(page.locator('.es-sheet-piece[aria-current="true"]')).toHaveCount(0)
    await expect(page.getByText(/^쓰인 자리 /)).toHaveCount(0)
    const at = quarterMapPoint(place.x, place.y, map.rows, T)
    await page.mouse.click(box.x + at.x * box.width / size.width, box.y + at.y * box.height / size.height)
    await expect(page.getByRole('img', { name: `조각 ${piece}`, exact: true })).toHaveAttribute('aria-current', 'true')
    await expect(page.getByText(`쓰인 자리 ${testMapPlaces(painted, piece).length}곳 · 쿼터뷰는 안쪽 모양만 · 붓 없음`)).toBeVisible()
    expect(await frameFaults(page)).toEqual([])

    // 확대: 4배로 그림이 네 배로 보이고, 밀어 보기의 왼쪽(두께 0)에는 옆면이 비치지 않는다.
    await page.getByRole('group', { name: '경계 모양 보기' }).getByRole('button', { name: '맵', exact: true }).click()
    await page.getByLabel('배율').selectOption('4')
    await expect.poll(async () => Math.round((await thick.boundingBox())!.width)).toBe(1664)
    expect(await thick.evaluate((canvas) => canvas.style.clipPath)).toMatch(/^inset\(0(px)? 0(px)? 0(px)? 50%\)$/)
    await shot(page, '03-quarter-edge-zoom')
    await app?.close()
    app = undefined

    // 다시 열어도 칠한 맵이 남는다.
    page = await open('맵 칠하기')
    await expect(page.locator('.ws-bar')).toContainText('155칸')
    await openStage(page, '경계 모양')
    await expect(page.getByRole('img', { name: MAP_NAME, exact: true })).toBeVisible()
    await expect(page.getByText('예시 맵 · 맵 칠하기에서 칠하면 그 맵으로')).toHaveCount(0)
    await page.getByRole('button', { name: '라이브러리' }).first().click()
    await page.getByRole('button', { name: wordsName, exact: true }).click()
    await openStage(page, '경계 모양')
    await expect(page.locator('.ws-tab-name').filter({ hasText: /^맵 칠하기$/ })).toHaveCount(0)
    await expect(page.getByText('예시 맵', { exact: true })).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 qmap: 그림 재질 맵으로 16조각을 요청하고, 다시 칠한 자리에서 검사한 뒤 받음', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('쿼터뷰 맵 16조각')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const T = 30
    const name = '풀밭과 모래 경계'
    const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
    const lower = await confirmedMaterial(root, '모래 재질', 'lower', T, '#cc9955')
    const tileset: TilesetSettings = { tileSize: T, view: 'quarter', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
    const { asset, defaults } = await createKindAsset({ root, name, request: name, gameId: null, assetInputs: [upper, lower],
      settings: { kind: 'tileset', tileset } })
    const edge = await liveEdge(asset, tileset)
    const island = (await composedIsland(root, tileset, [choiceRef(upper), choiceRef(lower)], undefined, edge, defaults.palette))!
    const files = dirname(fixture.userData)
    const fake = await prepareFakeAi(files)
    const png = join(files, 'edge-ai.png')
    // The image-generation result is enlarged just as the actual tool supplies it.
    const scale = 4
    const image = blankImage(island.image.width * scale, island.image.height * scale)
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const from = (Math.floor(y / scale) * island.image.width + Math.floor(x / scale)) * 4
      image.data.set(island.image.data.subarray(from, from + 4), (y * image.width + x) * 4)
    }
    await writeFile(png, encodePng(image))
    await fake.setPlan({ style: { design: { png } } })
    await writeTestSettings(fixture.userData, { defaultTool: 'codex', agyDraw: false })
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await openStage(page, '맵 칠하기')
    const map = { cols: 16, rows: 10 }
    const shown = page.getByRole('img', { name: MAP_NAME, exact: true })
    const clickCell = async (u: number, v: number) => {
      const at = await cellPoint(page, map, u, v, T)
      await page.mouse.click(at.x, at.y)
    }
    await page.getByRole('button', { name: '연결 영역 채우기' }).click()
    await clickCell(4, 4)
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(160)
    const holes = await shown.evaluate((canvas: HTMLCanvasElement, { tileSize, cols, rows }) => {
      const { width, height } = canvas
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height)
      let gaps = 0
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const diff = (x + 0.5) * 2 / tileSize - rows
        const sum = (y + 0.5) * 4 / tileSize
        const u = (sum + diff) / 2, v = (sum - diff) / 2
        if (u >= 0 && u < cols && v >= 0 && v < rows && !data[(y * width + x) * 4 + 3]) gaps++
      }
      return gaps
    }, { tileSize: T, ...map })
    expect(holes).toBe(0)
    await page.getByRole('button', { name: '붓', exact: true }).click()
    await page.getByRole('button', { name: '칠할 재질 · 모래 재질' }).click()
    await clickCell(5, 3)
    await openStage(page, '16조각')
    const state = page.locator('.ws-state')
    const next = page.locator('button.ws-next')
    await expect(state).toHaveText('요청 전')
    await next.click()
    await expect(state).toHaveText('결과 · 받기 전', { timeout: 20_000 })
    expect(await fake.styleCalls()).toHaveLength(1)
    const piece = (m: number) => page.getByRole('button', { name: `조각 ${m}`, exact: true })
    await expect(piece(0)).toContainText('안 쓰임')
    await expect(piece(7)).not.toContainText('안 쓰임')
    await expect(piece(14)).not.toContainText('안 쓰임')
    await expect(page.locator('.ep-right')).toContainText(/맞닿는 조합\s*\d+쌍/)
    expect(testMapPlaces(await readMap(asset.dir), 14)).toEqual([{ x: 6, y: 4 }])

    await openStage(page, '맵 칠하기')
    await page.getByRole('button', { name: '칠할 재질 · 모래 재질' }).click()
    await page.getByLabel('붓 크기').selectOption('2')
    await clickCell(10, 6)
    await openStage(page, '16조각')
    await expect(state).toHaveText('결과 · 받기 전')
    await expect(piece(0)).not.toContainText('안 쓰임')
    expect(testMapPlaces(await readMap(asset.dir), 14)).toEqual([{ x: 6, y: 4 }, { x: 12, y: 8 }])

    await openStage(page, '경계 모양')
    const added = await cellPoint(page, map, 11.6, 7.6, T)
    await page.mouse.click(added.x, added.y)
    await expect(page.getByText('쓰인 자리 2곳 · 쿼터뷰는 안쪽 모양만 · 붓 없음')).toBeVisible()

    await openStage(page, '16조각')
    await next.click()
    await expect(currentStage(page)).toHaveText('손질', { timeout: 30_000 })
    await openStage(page, '16조각')
    await expect(state).toHaveText('받음')
    await expect(shown).toBeVisible()
    await expect(page.locator('.ep-right')).toContainText('정리에서 확정한 그림')
    expect(await new StageStore(asset, '03-clean').latestVersion()).not.toBeNull()
    expect(testMapUpperCount(await readMap(asset.dir))).toBe(155)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 qmap: 큰 맵에서 여러 붓 이동을 한 프레임에 한 번 그림', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('큰 쿼터뷰 맵')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const name = '큰 풀밭'
    const T = 64
    const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
    const { asset } = await createKindAsset({ root, name, request: name, gameId: null, assetInputs: [upper],
      settings: { kind: 'tileset', tileset: { tileSize: T, view: 'quarter', layout: 16,
        upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } } } })
    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await openStage(page, '맵 칠하기')
    await page.getByRole('button', { name: /시험 맵 크기/ }).click()
    const sizing = page.getByRole('dialog', { name: '시험 맵 크기' })
    await sizing.getByLabel('가로 칸').fill('40')
    await sizing.getByLabel('세로 칸').fill('40')
    await sizing.getByRole('button', { name: '적용' }).click()
    await expect(page.locator('.ws-status')).toContainText('40 × 40칸')
    const bigMap = { cols: 40, rows: 40 }
    const { width, height } = testMapPixels(bigMap, T, true)
    const draws = await page.locator('.tm-drawing').evaluate(async (drawing: HTMLDivElement, points) => {
      const picture = drawing.querySelector('.tm-picture')
      const put = CanvasRenderingContext2D.prototype.putImageData
      const capture = drawing.setPointerCapture
      const rect = drawing.getBoundingClientRect()
      let count = 0
      CanvasRenderingContext2D.prototype.putImageData = function (this: CanvasRenderingContext2D, ...args: [ImageData, number, number]) {
        if (this.canvas === picture) count++
        Reflect.apply(put, this, args)
      }
      drawing.setPointerCapture = () => undefined
      const dispatch = (type: string, point: { x: number; y: number }, buttons: number) => drawing.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 1, pointerType: 'mouse', buttons, clientX: rect.left + rect.width * point.x, clientY: rect.top + rect.height * point.y
      }))
      try {
        for (const [index, point] of points.entries()) dispatch(index === 0 ? 'pointerdown' : 'pointermove', point, 1)
        const before = count
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const after = count
        dispatch('pointerup', points[points.length - 1], 0)
        return { before, after }
      } finally {
        CanvasRenderingContext2D.prototype.putImageData = put
        drawing.setPointerCapture = capture
      }
    }, [4, 14, 24, 34].map((col) => {
      const at = quarterMapPoint(col + 0.5, 20.5, bigMap.rows, T)
      return { x: at.x / width, y: at.y / height }
    }))
    expect(draws).toEqual({ before: 0, after: 1 })
    await expect.poll(async () => testMapUpperCount(await readMap(asset.dir))).toBe(31)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
