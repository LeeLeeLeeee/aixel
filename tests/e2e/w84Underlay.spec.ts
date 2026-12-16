// W84 빈 곳 바탕: 아래가 빈 곳인 16조각 타일셋의 맵 칠하기와 경계 모양에서 빈 곳 자리에 체커(기본) · 단색 · 확정 재질을
// 깔아 본다. 탑다운 · 옆뷰 · 쿼터뷰(마름모 투영) 모두, 고른 바탕은 두 화면이 같이 쓰고, 타일셋 파일에는 저장하지 않는다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import type { TileView } from '../../src/shared/tileKinds'
import { emptyTestMap, quarterMapPoint } from '../../src/shared/tileTestMap'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import { frameFaults } from './frameFaults'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage } from './w82Tabs'

const shots = process.env.AIXEL_E2E_SHOTS
const T = 32
const SAND = [0xd9, 0xb9, 0x6a, 255]
const SKY = [0x82, 0xd9, 0xe6, 255]
const COLS = 16, ROWS = 10
// The left six columns are 위 재질; cell (12, 5) is 빈 곳 with only 빈 곳 around it.
const CELLS = Array.from({ length: ROWS }, () => '1'.repeat(6) + '0'.repeat(COLS - 6)).join('')
const EMPTY = { u: 12, v: 5 }

async function openStage(page: Page, name: string): Promise<void> {
  await page.locator('.ws-tab-name').filter({ hasText: new RegExp(`^${name}$`) }).click()
  await expect(currentStage(page)).toHaveText(name)
}

/** Every file in the tileset's folder with its text, to show nothing there changed. */
async function folderText(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    out[path.slice(dir.length)] = await readFile(path, 'utf8')
  }
  return out
}

/** The RGBA of the shown map's canvas at the centre of cell `EMPTY`. */
function emptyPixel(page: Page, view: TileView): Promise<number[]> {
  const quarter = view === 'quarter'
  const name = quarter ? '쿼터뷰 시험 맵' : '시험 맵'
  const at = quarter ? quarterMapPoint(EMPTY.u + 0.5, EMPTY.v + 0.5, ROWS, T) : { x: (EMPTY.u + 0.5) * T, y: (EMPTY.v + 0.5) * T }
  return page.getByRole('img', { name, exact: true }).first().evaluate((el: HTMLCanvasElement, point) =>
    Array.from(el.getContext('2d')!.getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1).data), at)
}

test('W84: 빈 곳 바탕 · 체커 → 재질 → 단색, 맵 칠하기와 경계 모양이 같이 쓰고 타일셋 파일은 그대로 (탑다운 · 옆뷰 · 쿼터뷰)', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('빈 곳 바탕')
  if (shots) await mkdir(shots, { recursive: true })
  const { root } = fixture.library
  await writeTestSettings(fixture.userData)
  const gameId = 'quarter-game'
  await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
    schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'quarter', floorThickness: 6,
    tileSize: { width: 32, height: 16 }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  })
  const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
  await confirmedMaterial(root, '모래 재질', 'lower', T, '#d9b96a')
  // A material of another tile size cannot lie under these cells: it is not offered.
  await confirmedMaterial(root, '작은 돌 재질', 'lower', 16, '#777777')
  const names: Record<TileView, string> = { 'top-down': '탑다운 풀 덮개', side: '옆뷰 풀 발판', quarter: '쿼터뷰 풀 덮개' }
  const dirs = {} as Record<TileView, string>
  for (const view of ['top-down', 'side', 'quarter'] as const) {
    const { asset } = await createKindAsset({ root, name: names[view], request: names[view], gameId: view === 'quarter' ? gameId : null, assetInputs: [upper],
      settings: { kind: 'tileset', tileset: { tileSize: T, view, layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } } } })
    await writeJsonAtomic(join(asset.dir, TEST_MAP_FILE), { ...emptyTestMap(COLS, ROWS), cells: CELLS })
    dirs[view] = asset.dir
  }
  const before = Object.fromEntries(await Promise.all((Object.keys(dirs) as TileView[]).map(async (view) => [view, await folderText(dirs[view])] as const)))

  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const launch = async (): Promise<Page> => {
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    return page
  }
  try {
    let page = await launch()
    for (const view of ['top-down', 'side', 'quarter'] as const) {
      await page.getByRole('button', { name: names[view], exact: true }).click()
      await openStage(page, '맵 칠하기')
      const picker = page.getByRole('combobox', { name: '빈 곳 바탕' })
      const drawing = page.locator('.tm-drawing').first()
      // 기본은 체커: 빈 곳 픽셀은 비고, 그 뒤에 체커가 보인다.
      await expect(picker).toHaveValue('checker')
      await expect(drawing).toHaveAttribute('data-underlay', 'checker')
      await expect.poll(() => emptyPixel(page, view)).toEqual([0, 0, 0, 0])
      if (shots) await page.screenshot({ path: join(shots, `w84-underlay-${view}-checker.png`) })
      await expect(picker.locator('option')).toHaveText(['바탕 · 체커', '바탕 · 단색', '바탕 · 모래 재질 1판', '바탕 · 풀밭 재질 1판'])
      const at = await picker.boundingBox()
      await picker.selectOption({ label: '바탕 · 모래 재질 1판' })
      await expect(drawing).toHaveAttribute('data-underlay', 'material')
      await expect.poll(() => emptyPixel(page, view)).toEqual(SAND)
      expect(await picker.boundingBox()).toEqual(at)
      expect(await frameFaults(page)).toEqual([])
      if (shots) await page.screenshot({ path: join(shots, `w84-underlay-${view}-map.png`) })

      // 경계 모양도 같은 바탕.
      await openStage(page, '경계 모양')
      await expect(page.getByRole('combobox', { name: '빈 곳 바탕' })).toHaveValue(/^material:/)
      await expect.poll(() => emptyPixel(page, view)).toEqual(SAND)
      expect(await frameFaults(page)).toEqual([])
      if (shots) await page.screenshot({ path: join(shots, `w84-underlay-${view}-edge.png`) })
      // 단색은 지금까지의 빈 곳 색을 맵 뒤에 깐다.
      await page.getByRole('combobox', { name: '빈 곳 바탕' }).selectOption('color')
      await expect(page.locator('.tm-drawing').first()).toHaveAttribute('data-underlay', 'color')
      await expect.poll(() => emptyPixel(page, view)).toEqual([0, 0, 0, 0])
      await expect.poll(() => page.locator('.tm-drawing').first().evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(`rgb(${SKY.slice(0, 3).join(', ')})`)
      await openStage(page, '맵 칠하기')
      await expect(page.getByRole('combobox', { name: '빈 곳 바탕' })).toHaveValue('color')
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
    }
    await app!.close()
    app = undefined

    // 보기 설정일 뿐: 파일은 한 글자도 바뀌지 않고, 앱을 다시 열면 체커로 돌아간다.
    for (const view of ['top-down', 'side', 'quarter'] as const) expect(await folderText(dirs[view])).toEqual(before[view])
    page = await launch()
    await page.getByRole('button', { name: names['top-down'], exact: true }).click()
    await openStage(page, '맵 칠하기')
    await expect(page.getByRole('img', { name: '시험 맵', exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('combobox', { name: '빈 곳 바탕' })).toHaveValue('checker')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W84: 아래가 재질인 타일셋에는 빈 곳 바탕 고르기가 없다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('빈 곳 바탕 없음')
  const { root } = fixture.library
  const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
  const lower = await confirmedMaterial(root, '모래 재질', 'lower', T, '#d9b96a')
  const name = '풀밭과 모래'
  await createKindAsset({ root, name, request: name, gameId: null, assetInputs: [upper, lower],
    settings: { kind: 'tileset', tileset: { tileSize: T, view: 'top-down', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } } } })
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await openStage(page, '맵 칠하기')
    await expect(page.getByRole('img', { name: '시험 맵', exact: true })).toBeVisible()
    await expect(page.getByRole('combobox', { name: '빈 곳 바탕' })).toHaveCount(0)
    await expect(page.locator('.tm-drawing').first()).not.toHaveAttribute('data-underlay')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
