// W82 T1 · 시험 맵(길 칠하기): 16장 타일셋에서 두 색으로 칠하기, 붓 · 연결 채우기 · 지우개 · 되돌리기, 크기 16 × 10 → 40 × 40,
// 맞춰 보기와 확대, 칠한 칸이 한 프레임 안에 그려지는지, 1280×760에서 잘림 · 넘침 0.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { emptyTestMap, testMapUpperCount, type TestMapFile } from '../../src/shared/tileTestMap'
import { prepareTaskFixture } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'

const shots = process.env.AIXEL_E2E_SHOTS

/** Words cut short, controls outside the 1280×720 content, buttons under 36: none in the frame's zones. */
export async function frameFaults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const faults: string[] = []
    const name = (el: Element): string => `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')} 「${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 24)}」`
    for (const zone of Array.from(document.querySelectorAll('.ws-top, .ws-bar, .ws-tools, .ws-status, .ws-palette, [role="dialog"]'))) {
      for (const el of [zone, ...Array.from(zone.querySelectorAll('*'))]) {
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue
        if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
          && getComputedStyle(el).overflowX !== 'visible') faults.push(`잘림 ${name(el)} ${el.scrollWidth}>${el.clientWidth}`)
        if (el.matches('button, select, input')) {
          if (box.right > 1280.5 || box.bottom > 720.5 || box.left < -0.5 || box.top < -0.5) faults.push(`창 밖 ${name(el)}`)
          if (el.matches('button, select') && box.height < 35.5) faults.push(`36 미만 ${name(el)} ${box.height}`)
        }
      }
    }
    return faults
  })
}

async function readMap(dir: string): Promise<TestMapFile> {
  const text = await readFile(join(dir, TEST_MAP_FILE), 'utf8').catch(() => null)
  return text ? JSON.parse(text) as TestMapFile : emptyTestMap()
}

/** The screen point of cell (x, y)'s middle on the shown map. */
async function cellPoint(page: Page, map: { cols: number; rows: number }, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await page.getByRole('img', { name: '시험 맵' }).boundingBox())!
  return { x: box.x + (x + 0.5) * box.width / map.cols, y: box.y + (y + 0.5) * box.height / map.rows }
}

async function drag(page: Page, map: { cols: number; rows: number }, cells: [number, number][]): Promise<void> {
  const first = await cellPoint(page, map, ...cells[0])
  await page.mouse.move(first.x, first.y)
  await page.mouse.down()
  for (const cell of cells.slice(1)) {
    const at = await cellPoint(page, map, ...cell)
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
    await expect(page.locator('.ws-tab').filter({ hasText: '길 칠하기' })).toContainText('남음')
    await openStage(page, '길 칠하기')
    await expect(currentStage(page)).toHaveText('길 칠하기')
    await expect(page.getByRole('button', { name: '시험 맵 크기 · 16 × 10칸' })).toBeVisible()
    await expect(page.locator('.ws-status')).toContainText('16 × 10칸 · 512 × 320 px · 1.75배')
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

    // 크기: the window says what would be lost when shrinking, then grows to 40 × 40 to the right and down.
    await page.getByRole('button', { name: '시험 맵 크기 · 16 × 10칸' }).click()
    const sizing = page.getByRole('dialog', { name: '시험 맵 크기' })
    await sizing.getByLabel('가로 칸').fill('8')
    await expect(sizing).toContainText('밖으로 나가는 위 재질')
    await expect(sizing.getByLabel('가로 px')).toHaveValue('256')
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 't1-size')
    await sizing.getByLabel('가로 칸').fill('40')
    await sizing.getByLabel('세로 px').fill('1280')
    await expect(sizing.getByLabel('세로 칸')).toHaveValue('40')
    await sizing.getByRole('button', { name: '적용' }).click()
    await expect.poll(async () => { const map = await readMap(asset.dir); return `${map.cols}×${map.rows}` }).toBe('40×40')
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
    expect(ms).toBeGreaterThan(0)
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

    // The map is kept: back to a stage and to 길 칠하기 again, the tab says 끝 and the map is the same.
    await page.getByRole('button', { name: '16장 만들기로' }).click()
    await expect(currentStage(page)).not.toHaveText('길 칠하기')
    await expect(page.locator('.ws-tab').filter({ hasText: '길 칠하기' })).toContainText('끝')
    await openStage(page, '길 칠하기')
    await expect(page.getByRole('button', { name: '시험 맵 크기 · 40 × 40칸' })).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
