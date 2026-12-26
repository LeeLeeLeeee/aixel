// W84 빈 곳 바탕: 아래가 빈 곳인 16조각 타일셋의 맵 칠하기와 경계 모양에서 빈 곳 자리에 체커(기본) · 단색 · 확정 재질을
// 깔아 본다. 탑다운 · 옆뷰 · 쿼터뷰(마름모 투영) 모두, 고른 바탕은 두 화면이 같이 쓰고, 타일셋 파일에는 저장하지 않는다.
// W84 underlayfix: 무늬는 게임처럼 반 칸 옮긴 조각 원점에서 반복, 쿼터뷰 투영과 두께 옆면, 밀어 보기는 비교선 양쪽에
// 자기 그림만, 바탕을 바꿔도 경계 모양 · 16조각 요청 입력 · 받은 조각은 그대로, 아래가 재질인 타일셋은 W84 전과 같은 그림.
import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import { TILESET_FINISH_STAGE, type TileView } from '../../src/shared/tileKinds'
import { edgePiecePixels } from '../../src/shared/tileEdgeShape'
import { emptyTestMap, quarterMapPoint } from '../../src/shared/tileTestMap'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import { frameFaults } from './frameFaults'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage } from './w82Tabs'

const shots = process.env.AIXEL_E2E_SHOTS
const T = 32
const SKY = [0x82, 0xd9, 0xe6, 255]
const CHECKER_RGB = [[0x29, 0x2a, 0x30], [0x32, 0x34, 0x3b]]
const COLS = 16, ROWS = 10
// The left six columns are 위 재질; everything from column 6 on is 빈 곳.
const CELLS = Array.from({ length: ROWS }, () => '1'.repeat(6) + '0'.repeat(COLS - 6)).join('')
const EMPTY = { u: 12, v: 5 }

/** The 모래 무늬 tile: 16 blocks of 8 × 8 px in different colours, so a shift by half a cell (or any 8 px) shows. */
const blockColour = (x: number, y: number): string => {
  const k = Math.floor(y / 8) * 4 + Math.floor(x / 8)
  return `#${[40 + k * 12, 200 - k * 9, (k * 53) % 256].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}
const TILE = (() => {
  const image = blankImage(T, T)
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) setPixel(image, x, y, blockColour(x, y))
  return image
})()
const rgbaAt = (data: Uint8ClampedArray | Uint8Array, width: number, x: number, y: number): number[] => Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4))
/** Top-down and side: the pure piece at corner (x, y) sits at ((x − ½)T, (y − ½)T) and shows the tile from its (0, 0). */
const patternAt = (mx: number, my: number): number[] => rgbaAt(TILE.data, T, (mx + T / 2) % T, (my + T / 2) % T)
/** Quarter view: one pure diamond, the tile spread over the face (마름모 투영). */
const DIAMOND = edgePiecePixels(new Uint8Array(T * T / 2).fill(1), { width: T, height: T / 2, quarter: true },
  { width: T, height: T, data: TILE.data }, { width: T, height: T, data: TILE.data }, 0, 0)
/** Inside the diamond face of one corner piece (away from its rim). */
const DIAMOND_POINTS = [[16, 8], [10, 6], [22, 9], [16, 4], [13, 11], [19, 7]] as const

async function patternedMaterial(root: string, name: string, slot: 'upper' | 'lower'): Promise<AssetInputChoice> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: T, view: 'top-down', repeat: 'both', variants: 1 } } })
  const palette = [...new Set(Array.from({ length: 16 }, (_, k) => blockColour((k % 4) * 8, Math.floor(k / 4) * 8)))]
  const doc = pixelDocument(T, T, palette, await asset.blobs.put(encodePng(TILE), 'png'))
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  await stage.createDraft(doc, 'human')
  const version = await stage.commitVersion('human')
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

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

const mapCanvas = (page: Page, view: TileView): Locator =>
  page.getByRole('img', { name: view === 'quarter' ? '쿼터뷰 시험 맵' : '시험 맵', exact: true }).first()

/** RGBA of the map canvas at map pixels. */
function canvasPixels(canvas: Locator, points: readonly { x: number; y: number }[]): Promise<number[][]> {
  return canvas.evaluate((el: HTMLCanvasElement, at) => {
    const ctx = el.getContext('2d')!
    return at.map(({ x, y }) => Array.from(ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data))
  }, points)
}

/** The RGBA of the shown map's canvas at the centre of cell `EMPTY`. */
async function emptyPixel(page: Page, view: TileView): Promise<number[]> {
  const at = view === 'quarter' ? quarterMapPoint(EMPTY.u + 0.5, EMPTY.v + 0.5, ROWS, T) : { x: (EMPTY.u + 0.5) * T, y: (EMPTY.v + 0.5) * T }
  return (await canvasPixels(mapCanvas(page, view), [at]))[0]
}

/** Map pixels in the 빈 곳 and what the 모래 무늬 shows there. */
function patternPoints(view: TileView): { at: { x: number; y: number }; want: number[] }[] {
  if (view !== 'quarter') {
    // Cells 8 … 14 across, rows 1 … 8: a spread of offsets within the tile, all far from the 위 재질.
    return [[8 * T + 3, T + 5], [9 * T + 17, 2 * T + 30], [10 * T + 9, 4 * T + 12], [12 * T + 25, 5 * T + 1], [13 * T + 14, 7 * T + 22], [14 * T + 30, 8 * T + 17]]
      .map(([x, y]) => ({ at: { x, y }, want: patternAt(x, y) }))
  }
  // Corner (12, 5): the four cells around it are 빈 곳, so the pure diamond shows whole.
  const left = (12 - 5 + ROWS - 1) * T / 2, top = (12 + 5 - 1) * T / 4
  return DIAMOND_POINTS.map(([i, j]) => ({ at: { x: left + i, y: top + j }, want: rgbaAt(DIAMOND, T, i, j) }))
}

async function expectPattern(page: Page, view: TileView): Promise<void> {
  const points = patternPoints(view)
  // The points must tell a shift apart: several different colours.
  expect(new Set(points.map(({ want }) => want.join())).size).toBeGreaterThanOrEqual(4)
  await expect.poll(() => canvasPixels(mapCanvas(page, view), points.map(({ at }) => at))).toEqual(points.map(({ want }) => want))
}

/** Quarter view: just below the front rims of two 빈 곳 cells, inside the 6 px floor thickness. */
function sidePoints(): { x: number; y: number }[] {
  const a = quarterMapPoint(14.5, ROWS, ROWS, T), b = quarterMapPoint(COLS, 7.5, ROWS, T)
  return [{ x: a.x, y: a.y + 3 }, { x: b.x, y: b.y + 3 }]
}

/** What the request, the 받기 and the 16장 are made from: the edge shape files and the app's pieces. */
async function edgeData(page: Page, target: { root: string; assetId: string }): Promise<unknown> {
  const stageTarget = { ...target, stageId: TILESET_FINISH_STAGE }
  const files = await page.evaluate(async (t) => {
    const stages = (window as unknown as { aixelStages: Record<string, (target: unknown) => Promise<unknown>> }).aixelStages
    return { shape: await stages.readEdgeShape(t), ask: await stages.readEdgeAsk(t), received: await stages.readEdgeReceived(t) }
  }, stageTarget)
  const sheet = await page.locator('.es-sheet-piece img, img.es-sheet-piece').evaluateAll((els) => els.map((el) => (el as HTMLImageElement).src))
  expect(sheet).toHaveLength(16)
  return { files, sheet }
}

test('W84: 빈 곳 바탕 · 체커 → 재질 → 단색, 맵 칠하기와 경계 모양이 같이 쓰고 타일셋 파일은 그대로 (탑다운 · 옆뷰 · 쿼터뷰)', async () => {
  test.setTimeout(360_000)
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
  await patternedMaterial(root, '모래 무늬 재질', 'lower')
  // The same picture under another name: choosing it after the first must still lay it (not fall back to the checker).
  await patternedMaterial(root, '모래 무늬 사본', 'lower')
  // A material of another tile size cannot lie under these cells: it is not offered.
  await confirmedMaterial(root, '작은 돌 재질', 'lower', 16, '#777777')
  const names: Record<TileView, string> = { 'top-down': '탑다운 풀 덮개', side: '옆뷰 풀 발판', quarter: '쿼터뷰 풀 덮개' }
  const dirs = {} as Record<TileView, string>
  const ids = {} as Record<TileView, string>
  for (const view of ['top-down', 'side', 'quarter'] as const) {
    const { asset } = await createKindAsset({ root, name: names[view], request: names[view], gameId: view === 'quarter' ? gameId : null, assetInputs: [upper],
      settings: { kind: 'tileset', tileset: { tileSize: T, view, layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } } } })
    await writeJsonAtomic(join(asset.dir, TEST_MAP_FILE), { ...emptyTestMap(COLS, ROWS), cells: CELLS })
    dirs[view] = asset.dir
    ids[view] = asset.meta.assetId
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
      await expect(picker.locator('option')).toHaveText(['바탕 · 체커', '바탕 · 단색', '바탕 · 모래 무늬 사본 1판', '바탕 · 모래 무늬 재질 1판', '바탕 · 풀밭 재질 1판'])
      const at = await picker.boundingBox()
      await picker.selectOption({ label: '바탕 · 모래 무늬 재질 1판' })
      await expect(drawing).toHaveAttribute('data-underlay', 'material')
      // 무늬는 여러 자리에서 게임과 같은 원점(탑다운 · 옆뷰는 반 칸 옮긴 조각 모서리, 쿼터뷰는 마름모 투영).
      await expectPattern(page, view)
      expect(await picker.boundingBox()).toEqual(at)
      expect(await frameFaults(page)).toEqual([])
      if (shots) await page.screenshot({ path: join(shots, `w84-underlay-${view}-map.png`) })
      if (view === 'top-down') {
        // 그림이 같은 다른 재질로 바꿔도 그 재질이 깔린다.
        await picker.selectOption({ label: '바탕 · 모래 무늬 사본 1판' })
        await expect(drawing).toHaveAttribute('data-underlay', 'material')
        await expectPattern(page, view)
        await picker.selectOption({ label: '바탕 · 모래 무늬 재질 1판' })
        await expect(drawing).toHaveAttribute('data-underlay', 'material')
      }

      // 경계 모양도 같은 바탕.
      await openStage(page, '경계 모양')
      const edgePicker = page.getByRole('combobox', { name: '빈 곳 바탕' })
      await expect(edgePicker).toHaveValue(/^material:/)
      await expect(page.locator('.tm-drawing').first()).toHaveAttribute('data-underlay', 'material')
      await expectPattern(page, view)
      expect(await frameFaults(page)).toEqual([])
      if (shots) await page.screenshot({ path: join(shots, `w84-underlay-${view}-edge.png`) })
      const target = { root, assetId: ids[view] }
      const withMaterial = await edgeData(page, target)
      if (view === 'quarter') {
        // 재질을 깐 빈 곳은 땅: 게임 두께만큼 옆면이 생긴다. 체커에서는 빈 곳 아래가 비어 있다.
        const sides = await canvasPixels(mapCanvas(page, view), sidePoints())
        for (const pixel of sides) expect(pixel[3]).toBe(255)
      }
      // 단색은 지금까지의 빈 곳 색을 맵 뒤에 깐다.
      await edgePicker.selectOption('color')
      await expect(page.locator('.tm-drawing').first()).toHaveAttribute('data-underlay', 'color')
      await expect.poll(() => emptyPixel(page, view)).toEqual([0, 0, 0, 0])
      await expect.poll(() => page.locator('.tm-drawing').first().evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(`rgb(${SKY.slice(0, 3).join(', ')})`)
      // 바탕은 보기만: 경계 모양 · 16조각 요청 입력 · 받은 조각 · 오른쪽 16장 그림이 바탕마다 같다.
      expect(await edgeData(page, target)).toEqual(withMaterial)
      await edgePicker.selectOption('checker')
      await expect(page.locator('.tm-drawing').first()).toHaveAttribute('data-underlay', 'checker')
      expect(await edgeData(page, target)).toEqual(withMaterial)
      if (view === 'quarter') {
        const sides = await canvasPixels(mapCanvas(page, view), sidePoints())
        for (const pixel of sides) expect(pixel[3]).toBe(0)
      }
      await edgePicker.selectOption('color')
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

test('W84: 경계 모양 밀어 보기 · 비교선 왼쪽은 직선 경계만, 오른쪽은 지금 모양만 (체커 · 단색 · 재질)', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('빈 곳 밀어 보기')
  if (shots) await mkdir(shots, { recursive: true })
  const { root } = fixture.library
  await writeTestSettings(fixture.userData)
  const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
  await patternedMaterial(root, '모래 무늬 재질', 'lower')
  const name = '탑다운 풀 덮개'
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null, assetInputs: [upper],
    settings: { kind: 'tileset', tileset: { tileSize: T, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } } } })
  // Islands and holes: plenty of curved rims on both sides of the line.
  const rows = Array.from({ length: ROWS }, (_, y) => Array.from({ length: COLS }, (_, x) => ((x >> 1) + (y >> 1)) % 2 ? '1' : '0').join(''))
  await writeJsonAtomic(join(asset.dir, TEST_MAP_FILE), { ...emptyTestMap(COLS, ROWS), cells: rows.join('') })
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await openStage(page, '경계 모양')
    const now = page.getByRole('img', { name: '시험 맵', exact: true })
    await expect(now).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: '고정점 보기' }).click()
    await page.getByRole('button', { name: '밀어 보기 · 직선 경계와' }).click()
    const straight = page.getByRole('img', { name: '직선 경계', exact: true })
    await expect(straight).toBeVisible()
    // One screen pixel a map pixel, so a sample cannot fall on the row beside it.
    await page.getByRole('combobox', { name: '배율' }).selectOption('1')
    const picker = page.getByRole('combobox', { name: '빈 곳 바탕' })
    for (const under of ['checker', 'color', 'material'] as const) {
      if (under === 'material') await picker.selectOption({ label: '바탕 · 모래 무늬 재질 1판' })
      else await picker.selectOption(under)
      await expect(page.locator('.tm-drawing').first()).toHaveAttribute('data-underlay', under)
      // Both canvases as drawn, then the window as shown.
      const read = (canvas: Locator) => canvas.evaluate((el: HTMLCanvasElement) =>
        ({ width: el.width, height: el.height, data: Array.from(el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data) }))
      // Judged in the page: carrying every pixel out takes seconds on a busy machine.
      await expect.poll(() => straight.evaluate((el: HTMLCanvasElement) =>
        el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data.some((v, i) => i % 4 === 3 && v === 255))).toBe(true)
      const [a, b] = [await read(now), await read(straight)]
      const box = (await now.boundingBox())!
      const line = (await page.locator('.tm-wipe').boundingBox())!.x - box.x
      const scale = box.width / a.width
      const shot = decodePng(await page.screenshot({ clip: box, scale: 'css' }))
      if (shots) await writeFile(join(shots, `w84fix-wipe-${under}.png`), await page.screenshot({ scale: 'css' }))
      const nowData = Uint8ClampedArray.from(a.data), straightData = Uint8ClampedArray.from(b.data)
      const seen = { left: 0, right: 0 }
      for (let y = 2; y < a.height - 2; y += 3) for (let x = 2; x < a.width - 2; x += 3) {
        const sx = Math.floor((x + 0.5) * scale), sy = Math.floor((y + 0.5) * scale)
        // Away from the line, the corner tags and the canvas edge.
        if (Math.abs(sx - line) < 8 || sy < 32 || sy > box.height - 32) continue
        const left = sx < line
        const own = rgbaAt(left ? straightData : nowData, a.width, x, y)
        const other = rgbaAt(left ? nowData : straightData, a.width, x, y)
        if (own.join() === other.join()) continue
        // Only this side's own canvas shows: where it is see-through, the 바탕 (checker or colour), never the other shape.
        // The screenshot goes through the display's colour profile, so it is judged by which of the two it is nearer.
        const shown = rgbaAt(shot.data, shot.width, sx, sy)
        const away = (pixel: number[]): number => (pixel[3] === 255 ? [pixel] : under === 'checker' ? CHECKER_RGB : [SKY])
          .reduce((best, c) => Math.min(best, Math.hypot(c[0] - shown[0], c[1] - shown[1], c[2] - shown[2])), Infinity)
        expect(away(own) < away(other), `${left ? '왼쪽' : '오른쪽'} (${x}, ${y}) 화면 ${shown} · 이쪽 ${own} · 다른 쪽 ${other}`).toBe(true)
        seen[left ? 'left' : 'right']++
      }
      // The two shapes differ on both sides of the line, so both sides were looked at.
      expect(seen.left).toBeGreaterThan(5)
      expect(seen.right).toBeGreaterThan(5)
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

/** sha256 of the canvas pixels, once two reads in a row agree (pictures load after the first draw). */
async function steadyHash(canvas: Locator): Promise<string> {
  const hash = () => canvas.evaluate(async (el: HTMLCanvasElement) => {
    const data = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    const digest = await crypto.subtle.digest('SHA-256', data)
    return `${el.width}x${el.height} ${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`
  })
  let last = await hash()
  for (let i = 0; i < 30; i++) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    const next = await hash()
    if (next === last) return next
    last = next
  }
  return last
}

/**
 * The same tilesets drawn by the build before W84 (main `ba1d8076`, before w84/underlay): the 맵 칠하기 and 경계 모양
 * canvases and the drawing's background. Taken with W84_GOLDEN_OUT on that build.
 */
const BEFORE_W84: Record<string, string> = {
  'top-down 맵 칠하기': '512x320 d430fedbe2126d515df919b199b85c275c902b3ff53d8f9c51470d50eeac3483',
  'top-down 맵 칠하기 바탕': 'rgba(0, 0, 0, 0) none',
  'top-down 경계 모양': '512x320 85f84d94fb388b253037ffd83d7b97d05990e47bb5d71d5147e4e748abdc46e1',
  'top-down 경계 모양 바탕': 'rgba(0, 0, 0, 0) none',
  'top-down 경계 모양 직선 경계': '512x320 2828adc458a43927274477b449159118bd15ab3e8d457a663b4049e85835e123',
  'quarter 맵 칠하기': '416x208 4dba0259f37370ff64d67bc16c32b0a03d3994348631fed0c154a4bb8fa75282',
  'quarter 맵 칠하기 바탕': 'rgba(0, 0, 0, 0) none',
  'quarter 경계 모양': '416x214 adaf59193eac6fece86c01604881aa907647b5d5c6317380fcd494d90de6330d',
  'quarter 경계 모양 바탕': 'rgba(0, 0, 0, 0) none',
  'quarter 경계 모양 두께 0': '416x214 272dfcf1e22a581de65b56fc1af4d315567b864aea78cf76aa6f46d13dc87c5c'
}

test('W84: 아래가 재질인 타일셋은 고르기가 없고 W84 전과 같은 그림 (탑다운 · 쿼터뷰)', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('빈 곳 바탕 없음')
  const { root } = fixture.library
  await writeTestSettings(fixture.userData)
  const gameId = 'quarter-game'
  await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
    schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'quarter', floorThickness: 6,
    tileSize: { width: 32, height: 16 }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  })
  const upper = await confirmedMaterial(root, '풀밭 재질', 'upper', T, '#448866')
  const lower = await patternedMaterial(root, '모래 무늬 재질', 'lower')
  const names = { 'top-down': '풀밭과 모래', quarter: '쿼터뷰 풀밭과 모래' } as const
  for (const view of ['top-down', 'quarter'] as const) {
    const { asset } = await createKindAsset({ root, name: names[view], request: names[view], gameId: view === 'quarter' ? gameId : null, assetInputs: [upper, lower],
      settings: { kind: 'tileset', tileset: { tileSize: T, view, layout: 16,
        upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } } } })
    await writeJsonAtomic(join(asset.dir, TEST_MAP_FILE), { ...emptyTestMap(COLS, ROWS), cells: CELLS })
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    const drawn: Record<string, string> = {}
    const background = () => page.locator('.tm-drawing').first().evaluate((el) => `${getComputedStyle(el).backgroundColor} ${getComputedStyle(el).backgroundImage}`)
    for (const view of ['top-down', 'quarter'] as const) {
      await page.getByRole('button', { name: names[view], exact: true }).click()
      await openStage(page, '맵 칠하기')
      await expect(mapCanvas(page, view)).toBeVisible({ timeout: 30_000 })
      await expect(page.getByRole('combobox', { name: '빈 곳 바탕' })).toHaveCount(0)
      await expect(page.locator('.tm-drawing').first()).not.toHaveAttribute('data-underlay')
      drawn[`${view} 맵 칠하기`] = await steadyHash(mapCanvas(page, view))
      drawn[`${view} 맵 칠하기 바탕`] = await background()
      await openStage(page, '경계 모양')
      await expect(mapCanvas(page, view)).toBeVisible({ timeout: 30_000 })
      await expect(page.getByRole('combobox', { name: '빈 곳 바탕' })).toHaveCount(0)
      drawn[`${view} 경계 모양`] = await steadyHash(mapCanvas(page, view))
      drawn[`${view} 경계 모양 바탕`] = await background()
      if (view === 'quarter') drawn[`${view} 경계 모양 두께 0`] = await steadyHash(page.getByRole('img', { name: '두께 0 px', exact: true }))
      else {
        await page.getByRole('button', { name: '밀어 보기 · 직선 경계와' }).click()
        drawn[`${view} 경계 모양 직선 경계`] = await steadyHash(page.getByRole('img', { name: '직선 경계', exact: true }))
      }
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
    }
    if (process.env.W84_GOLDEN_OUT) {
      await writeFile(process.env.W84_GOLDEN_OUT, JSON.stringify(drawn, null, 2))
      return
    }
    expect(drawn).toEqual(BEFORE_W84)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
