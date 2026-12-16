// W83 qmap · 쿼터뷰 맵 칠하기: 마름모 칸을 붓 · 빈 곳 · 채우기로 칠하고, 경계 모양이 칠한 맵에 두께 옆면과 밀어 보기를
// 그리며, 자리를 누르면 그 조각과 쓰인 자리를 보이고, 다시 열어도 남는다. 칠하기 전 경계 모양은 「예시 맵」이다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { emptyTestMap, quarterMapPoint, testMapPixels, testMapPlaces, testMapPiece, testMapUpperCount, type TestMapFile } from '../../src/shared/tileTestMap'
import { frameFaults } from './frameFaults'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'

const shots = process.env.AIXEL_QMAP_SHOTS
const MAP_NAME = '쿼터뷰 시험 맵'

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
  const { asset } = await createKindAsset({ root, name, request: name, gameId,
    settings: { kind: 'tileset', tileset: { tileSize: T, view: 'quarter', layout: 16,
      upper: { source: 'words', description: '풀밭' }, lower: { source: 'empty' } } } })
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const open = async (stage: string) => {
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
    await openStage(page, stage)
    await expect(currentStage(page)).toHaveText(stage)
    return page
  }
  try {
    // 안 칠한 쿼터뷰: 경계 모양은 앱의 예시 맵을 「예시 맵」이라 하고 그대로 보인다.
    let page = await open('경계 모양')
    await expect(page.getByText('예시 맵 · 맵 칠하기에서 칠하면 그 맵으로')).toBeVisible()
    await expect(page.locator('.ws-status')).toContainText('예시 맵 · 12 × 8칸')

    // 맵 칠하기: 마름모 칸에 붓으로 길, 빈 곳 칠하기로 구멍, 연결 채우기.
    await openStage(page, '맵 칠하기')
    await expect(currentStage(page)).toHaveText('맵 칠하기')
    const map = { cols: 16, rows: 10 }
    const shown = page.getByRole('img', { name: MAP_NAME, exact: true })
    await expect(shown).toBeVisible()
    await expect(page.locator('.ws-status')).toContainText('16 × 10칸 · 416 × 208 px')
    await expect(page.locator('.ws-status')).toContainText('쿼터뷰')
    expect(await frameFaults(page)).toEqual([])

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
    await expect(currentStage(page)).toHaveText('경계 모양')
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
  } finally {
    await app?.close()
  }
})
