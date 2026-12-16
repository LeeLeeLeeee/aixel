// W83 E1 · 경계 모양: 앱 제시 모양 → 값 고치기(맵에 바로) → 무늬 다시 섞기 · 되돌리기 → 조각 붓 → 고정점 바꾸기 확인
// → 다시 열어도 그대로 → 「16조각 요청으로」. 쿼터뷰는 맵 없이 16조각과 값만.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { EDGE_SHAPE_FILE } from '../../src/core/kinds/tileEdgeShape'
import { emptyTestMap } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { TileEdgeFile } from '../../src/shared/tileEdgeShape'
import { prepareTaskFixture } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'
import { frameFaults } from './frameFaults'

const shots = process.env.AIXEL_E2E_SHOTS

async function readShape(dir: string): Promise<TileEdgeFile | null> {
  const text = await readFile(join(dir, EDGE_SHAPE_FILE), 'utf8').catch(() => null)
  return text ? JSON.parse(text) as TileEdgeFile : null
}

/** The shown map's picture; null while the screen has none yet. */
const mapPicture = (page: Page) => page.evaluate(() => (document.querySelector('canvas[aria-label="시험 맵"]') as HTMLCanvasElement | null)?.toDataURL() ?? null)

async function openEdge(page: Page): Promise<void> {
  await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
  await openStage(page, '경계 모양')
  await expect(currentStage(page)).toHaveText('경계 모양')
}

test('W83 E1: 경계 모양 · 앱 제시 → 값 고치기 → 맵 반영 → 붓 → 고정점 확인 → 다시 열기', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('경계 모양')
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'top-down', layout: 16,
        upper: { source: 'words', description: '마른 모래' }, lower: { source: 'words', description: '짧은 풀밭' } } } })
    // A road along row 5 and down column 4: the map uses many pieces.
    const map = emptyTestMap()
    const cells = map.cells.split('')
    for (let x = 0; x < 16; x++) cells[5 * 16 + x] = '1'
    for (let y = 5; y < 10; y++) cells[y * 16 + 4] = '1'
    await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))

    const launch = async () => {
      app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name: '모래길', exact: true }).click()
      return page
    }
    let page = await launch()
    // Tabs: 맵 칠하기 · 경계 모양 · the stages.
    // The stages are the group 「16조각」; 맵 칠하기 and 경계 모양 the group before it (seven steps make the 묶음 단추).
    await expect(page.locator('.ws-task')).toHaveText(/16조각/)
    await page.locator('.ws-task').click()
    const rows = page.getByRole('menu', { name: '단계' }).getByRole('menuitem')
    await expect(rows.nth(0)).toContainText('맵 칠하기')
    await expect(rows.nth(1)).toContainText('경계 모양')
    await expect(rows.nth(1)).toContainText('남음')
    await page.keyboard.press('Escape')
    // 맵 칠하기 before any shape is saved: the straight shape.
    await openStage(page, '맵 칠하기')
    await expect(page.getByRole('img', { name: '시험 맵', exact: true })).toBeVisible()
    const straightMap = await mapPicture(page)
    await openEdge(page)
    const tabNames = page.locator('.ws-tabs .ws-tab .ws-tab-name')
    await expect(tabNames).toHaveText(['맵 칠하기', '경계 모양'])
    await expect(page.locator('.ws-task')).toHaveText(/맵과 경계/)

    // 앱 제시 모양: made at once, nothing saved yet.
    await expect(page.locator('.ws-state')).toHaveText('앱 제시 모양')
    await expect(page.getByRole('group', { name: '16조각' }).getByRole('button')).toHaveCount(16)
    await expect(page.getByRole('slider', { name: '구불거림' })).toHaveAttribute('aria-valuenow', '55')
    await expect(page.getByRole('button', { name: '고정점', exact: true })).toHaveText('16 px')
    expect(await readShape(asset.dir)).toBeNull()
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 'e1-propose')

    // 밀어 보기: 직선 경계 ↔ 앱 제시 모양.
    await page.getByRole('button', { name: '밀어 보기 · 직선 경계와' }).click()
    await expect(page.getByRole('img', { name: '직선 경계' })).toBeVisible()
    await page.getByRole('button', { name: '밀어 보기 · 직선 경계와' }).click()

    // 값 고치기: the map is drawn again at once, the value is saved, 고친 값 1 and 바꿈.
    const before = await mapPicture(page)
    const wobble = page.getByRole('slider', { name: '구불거림' })
    await wobble.focus()
    for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowRight')
    await expect(wobble).toHaveAttribute('aria-valuenow', '80')
    await expect.poll(async () => (await readShape(asset.dir))?.values.wobble).toBe(80)
    await expect(page.locator('.ws-state')).toHaveText('고친 값 1')
    expect(await mapPicture(page)).not.toBe(before)
    // W83 E1fix: 맵 칠하기 draws the same saved shape (two colours), not the straight one.
    await openStage(page, '맵 칠하기')
    await expect.poll(async () => { const now = await mapPicture(page); return now !== null && now !== straightMap }).toBe(true)
    await shot(page, 'e1fix-map-tab')
    await openEdge(page)
    await page.getByRole('button', { name: '무늬 다시 섞기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.seed).toBe(4)
    await expect(page.locator('.ws-state')).toHaveText('고친 값 2')
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.seed).toBe(3)
    await page.getByRole('button', { name: '다시 하기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.seed).toBe(4)
    await shot(page, 'e1-custom')

    // 조각 붓: piece 6 (오른쪽이 위 재질) from the sheet; the brush pushes the upper side left; the map follows.
    await page.getByRole('group', { name: '16조각' }).getByRole('button', { name: '조각 6' }).click()
    await expect(page.getByRole('dialog', { name: '고른 조각' })).toBeVisible()
    await expect(page.getByRole('button', { name: '위 재질 쪽 붓' })).toHaveAttribute('aria-pressed', 'true')
    const piece = (await page.getByRole('img', { name: '조각 픽셀' }).boundingBox())!
    const mapBefore = await mapPicture(page)
    const px = (x: number, y: number) => ({ x: piece.x + (x + 0.5) * piece.width / 32, y: piece.y + (y + 0.5) * piece.height / 32 })
    await page.mouse.move(px(14, 14).x, px(14, 14).y)
    await page.mouse.down()
    for (const [x, y] of [[10, 14], [8, 16], [10, 18], [14, 18]]) await page.mouse.move(px(x, y).x, px(x, y).y, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await readShape(asset.dir))?.brush['6']?.replace(/\./g, '').length ?? 0).toBeGreaterThan(10)
    await expect(page.getByRole('dialog', { name: '고른 조각' })).toContainText(/붓 \d+픽셀/)
    await expect(page.getByRole('group', { name: '16조각' }).getByRole('button', { name: '조각 6' })).toContainText('붓')
    expect(await mapPicture(page)).not.toBe(mapBefore)
    // 경계 없는 조각은 잠김.
    await page.getByRole('group', { name: '16조각' }).getByRole('button', { name: '조각 0' }).click()
    await expect(page.getByRole('dialog', { name: '고른 조각' })).toContainText('잠김')
    await expect(page.getByRole('button', { name: '위 재질 쪽 붓' })).toHaveAttribute('aria-disabled', 'true')
    await shot(page, 'e1-brush')
    await page.getByRole('group', { name: '경계 모양 보기' }).getByRole('button', { name: '맵' }).click()

    // 고정점 바꾸기 확인: a brushed piece asks first; 취소 keeps both, 붓질 지우고 바꾸기 clears the brush, one 되돌리기 brings both back.
    await page.getByRole('button', { name: '고정점', exact: true }).click()
    const range = page.getByRole('slider', { name: '고정점 px' })
    await range.focus()
    await page.keyboard.press('ArrowLeft')
    const confirm = page.getByRole('dialog', { name: '고정점 바꾸기' })
    await expect(confirm).toContainText('16 → 15 px')
    await expect(confirm).toContainText(/붓질 \d+픽셀이 지워짐/)
    await shot(page, 'e1-anchor')
    await confirm.getByRole('button', { name: '취소' }).click()
    expect((await readShape(asset.dir))?.values.anchor).toBe(16)
    await range.focus()
    await page.keyboard.press('ArrowLeft')
    await confirm.getByRole('button', { name: '붓질 지우고 바꾸기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.anchor).toBe(15)
    expect((await readShape(asset.dir))?.brush).toEqual({})
    await page.getByRole('dialog', { name: '고정점' }).getByRole('button', { name: '닫기' }).click()
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.anchor).toBe(16)
    expect(Object.keys((await readShape(asset.dir))?.brush ?? {})).toEqual(['6'])

    // 다시 열기: values and brush are as left.
    await app!.close()
    app = undefined
    page = await launch()
    await openEdge(page)
    await page.getByRole('button', { name: '16조각 요청으로' }).click()
    await expect(currentStage(page)).not.toHaveText('경계 모양')
    await page.locator('.ws-task').click()
    await expect(page.getByRole('menu', { name: '단계' }).getByRole('menuitem').nth(1)).toContainText('끝')
    await page.keyboard.press('Escape')
    await openEdge(page)
    await expect(page.getByRole('slider', { name: '구불거림' })).toHaveAttribute('aria-valuenow', '80')
    await expect(page.locator('.ws-state')).toHaveText('고친 값 2')
    await expect(page.getByRole('group', { name: '16조각' }).getByRole('button', { name: '조각 6' })).toContainText('붓')

    // 「16조각 요청으로」: the first stage.
    await page.getByRole('button', { name: '16조각 요청으로' }).click()
    await expect(currentStage(page)).not.toHaveText('경계 모양')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

/**
 * A material asset whose confirmed 05 holds `png` (its first tile), pinned as the tileset's `slot`. With
 * AIXEL_E2E_EDGE_MATERIALS (a folder with upper.png and lower.png, e.g. the library's 모래 and 풀밭) those pictures,
 * else a small made-up texture.
 */
async function pictureMaterial(root: string, name: string, slot: 'upper' | 'lower', png: Buffer): Promise<AssetInputChoice> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 32, view: 'top-down', repeat: 'both', variants: 1 } } })
  const image = decodePng(png)
  const colours = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) colours.add(c) }
  const doc = pixelDocument(image.width, image.height, [...colours], await asset.blobs.put(encodePng(image), 'png'))
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  await stage.createDraft(doc, 'human')
  const version = await stage.commitVersion('human')
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

function texture(base: [number, number, number], seed: number): Buffer {
  const image = blankImage(32, 32)
  let state = seed
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    state = (state * 1103515245 + 12345) % 2147483648
    const k = state % 3 === 0 ? 24 : state % 3 === 1 ? -16 : 0
    setPixel(image, x, y, `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`)
  }
  return encodePng(image)
}

test('W83 E1fix: 재질 그림이 있으면 맵과 16조각이 두 재질 그림을 모양대로 합성', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('경계 모양 재질 그림')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const from = process.env.AIXEL_E2E_EDGE_MATERIALS
    const upperPng = from ? await readFile(join(from, 'upper.png')) : texture([0xff, 0xce, 0x73], 3)
    const lowerPng = from ? await readFile(join(from, 'lower.png')) : texture([0x43, 0x85, 0x75], 7)
    const pins = [await pictureMaterial(root, '모래', 'upper', upperPng), await pictureMaterial(root, '풀밭', 'lower', lowerPng)]
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null, assetInputs: pins,
      settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'top-down', layout: 16,
        upper: { source: 'asset', assetId: pins[0].assetId }, lower: { source: 'asset', assetId: pins[1].assetId } } } })
    const map = emptyTestMap()
    const cells = map.cells.split('')
    for (let x = 0; x < 16; x++) cells[5 * 16 + x] = '1'
    for (let y = 5; y < 10; y++) cells[y * 16 + 4] = '1'
    for (let y = 1; y < 4; y++) for (let x = 9; x < 14; x++) if (!(y === 2 && x === 11)) cells[y * 16 + x] = '1'
    await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    await openEdge(page)
    await expect(page.getByRole('button', { name: '그림 입혀 보기' })).toHaveAttribute('aria-pressed', 'true')
    // The map's colours: both materials' own pixels and the 테두리 mixed from them, not two flat colours.
    const colours = async () => page.evaluate(() => {
      const canvas = document.querySelector('canvas[aria-label="시험 맵"]') as HTMLCanvasElement
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
      const seen = new Set<number>()
      for (let i = 0; i < data.length; i += 4) seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
      return seen.size
    })
    const material = new Set<string>()
    for (const png of [upperPng, lowerPng]) {
      const image = decodePng(png)
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) material.add(c) }
    }
    await expect.poll(colours).toBeGreaterThan(material.size)
    if (shots) await page.screenshot({ path: join(shots, 'e1fix-pictures.png') })
    await page.getByRole('button', { name: '고정점 보기' }).click()
    if (shots) await page.screenshot({ path: join(shots, 'e1fix-pictures-nodots.png') })
    await page.getByRole('button', { name: '고정점 보기' }).click()
    await page.getByRole('button', { name: '그림 입혀 보기' }).click()
    await expect.poll(colours).toBe(2)
    await page.getByRole('button', { name: '그림 입혀 보기' }).click()
    expect(await frameFaults(page)).toEqual([])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 E1: 쿼터뷰 타일셋도 경계 모양 탭이 열리고 안쪽 모양만', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('경계 모양 쿼터뷰')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    await createKindAsset({ root, name: '풀밭 바닥', request: '풀밭 바닥', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'quarter', layout: 16,
        upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: '흙' } } } })
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '풀밭 바닥', exact: true }).click()
    await openEdge(page)
    await expect(page.locator('[aria-label="16조각 크게"] img')).toHaveCount(16)
    await expect(page.getByRole('group', { name: '경계 모양 보기' })).toHaveCount(0)
    await expect(page.getByRole('slider', { name: '둥글기' })).toHaveAttribute('aria-valuenow', '80')
    expect(await frameFaults(page)).toEqual([])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
