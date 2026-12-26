// W83 E1 · 경계 모양: 앱 제시 모양 → 값 고치기(맵에 바로) → 무늬 다시 섞기 · 되돌리기 → 조각 붓 → 고정점 바꾸기 확인
// → 다시 열어도 그대로 → 「16조각 요청으로」. 쿼터뷰는 맵 없이 16조각과 값만.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { openAsset } from '../../src/core/asset'
import { listAssetIds } from '../../src/core/library'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { EDGE_SHAPE_FILE } from '../../src/core/kinds/tileEdgeShape'
import { emptyTestMap, type TestMapFile } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { edgeShape, proposedEdge, type TileEdgeFile } from '../../src/shared/tileEdgeShape'
import { prepareTaskFixture } from './taskFixture'
import { currentStage, expectStepStatus, openStage } from './w82Tabs'
import { frameFaults } from './frameFaults'
import { inPanel, openNewAsset, openPart } from './newAsset'
import { backToLibrary, lnFixture } from './w74LnFixture'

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

/** Drags the 고정점 by the white dot in the middle of the map one px toward the upper material. */
async function lessAnchor(page: Page): Promise<void> {
  const dot = page.getByRole('button', { name: '고정점', exact: true })
  const tag = page.getByRole('button', { name: '고정점 직접 적기' })
  await dot.hover()
  const from = parseInt(await tag.innerText())
  const box = (await dot.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.down()
  // Which way the upper material lies depends on the dot: try the four ways until the value drops by one.
  for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    await page.mouse.move(x + dx * 2, y + dy * 2)
    if (parseInt(await tag.innerText()) === from - 1) break
  }
  await expect(tag).toHaveText(`${from - 1} px`)
  await page.mouse.up()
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
    // Tabs (W83 E2): 맵 칠하기 · 경계 모양 · 16조각 (디자인 · 픽셀 · 정리) · 손질 · 마무리, one line without the 묶음 단추.
    const tabNames = page.locator('.ws-tabs .ws-tab .ws-tab-name')
    await expect(tabNames).toHaveText(['맵 칠하기', '경계 모양', '16조각', '손질', '마무리'])
    await expectStepStatus(page, '경계 모양', '남음')
    // 맵 칠하기 before any shape is saved: the straight shape.
    await openStage(page, '맵 칠하기')
    await expect(page.getByRole('img', { name: '시험 맵', exact: true })).toBeVisible()
    const straightMap = await mapPicture(page)
    const canvas = page.getByRole('img', { name: '시험 맵', exact: true })
    const mapBounds = await canvas.boundingBox()
    await openEdge(page)
    await expect.poll(() => canvas.boundingBox()).toEqual(mapBounds)
    await expect(tabNames).toHaveText(['맵 칠하기', '경계 모양', '16조각', '손질', '마무리'])

    // 앱 제시 모양: made at once, nothing saved yet.
    await expect(page.locator('.ws-state')).toHaveText('앱 제시 모양')
    await expect(page.getByRole('group', { name: '16조각' }).getByRole('button')).toHaveCount(16)
    await expect(page.getByRole('slider', { name: '구불거림' })).toHaveAttribute('aria-valuenow', '55')
    await expect(page.getByRole('button', { name: '고정점 직접 적기' })).toHaveText('16 px')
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
    await expect(wobble).toHaveAccessibleDescription('경계가 크게 굽이치는 정도')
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
    await expect(page.getByRole('button', { name: /조각 고르기/ })).toHaveAttribute('aria-pressed', 'true')
    const upperBrush = page.getByRole('button', { name: '위 재질 쪽 붓' })
    await expect(upperBrush).toHaveAttribute('aria-pressed', 'false')
    const pieceCanvas = page.getByRole('img', { name: '조각 픽셀' })
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.25, mobile: false })
    await page.evaluate(() => window.dispatchEvent(new Event('resize')))
    const alignment = () => pieceCanvas.evaluate((canvas: HTMLCanvasElement) => {
      const { left, right } = canvas.parentElement!.getBoundingClientRect()
      return {
        dx: Math.abs(canvas.getBoundingClientRect().left * devicePixelRatio - Math.round(left * devicePixelRatio)),
        width: canvas.width - (Math.round(right * devicePixelRatio) - Math.round(left * devicePixelRatio))
      }
    })
    await expect.poll(alignment).toEqual({ dx: expect.closeTo(0, 1), width: 0 })
    // Move the centered editor as a wider header would, without changing the art's dimensions.
    const dialog = page.getByRole('dialog', { name: '고른 조각' })
    await dialog.evaluate((element) => { element.style.translate = '0.4px' })
    await page.getByRole('button', { name: '고정점 보기' }).click()
    await expect.poll(alignment).toEqual({ dx: expect.closeTo(0, 1), width: 0 })
    await dialog.evaluate((element) => { element.style.translate = '' })
    await page.getByRole('button', { name: '고정점 보기' }).click()
    await expect.poll(alignment).toEqual({ dx: expect.closeTo(0, 1), width: 0 })
    const piece = (await pieceCanvas.boundingBox())!
    const mapBefore = await mapPicture(page)
    const px = (x: number, y: number) => ({ x: piece.x + (x + 0.5) * piece.width / 32, y: piece.y + (y + 0.5) * piece.height / 32 })
    await page.mouse.click(px(14, 14).x, px(14, 14).y)
    await expect(dialog).toContainText('붓 0픽셀')
    expect((await readShape(asset.dir))?.brush['6']).toBeUndefined()
    await upperBrush.click()
    await expect(upperBrush).toHaveAttribute('aria-pressed', 'true')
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
    await lessAnchor(page)
    const confirm = page.getByRole('dialog', { name: '고정점 바꾸기' })
    await expect(confirm).toContainText('16 → 15 px')
    await expect(confirm).toContainText(/붓질 \d+픽셀이 지워짐/)
    await shot(page, 'e1-anchor')
    await confirm.getByRole('button', { name: '취소' }).click()
    expect((await readShape(asset.dir))?.values.anchor).toBe(16)
    await lessAnchor(page)
    await confirm.getByRole('button', { name: '붓질 지우고 바꾸기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.anchor).toBe(15)
    expect((await readShape(asset.dir))?.brush).toEqual({})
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
    await expectStepStatus(page, '경계 모양', '끝')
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

test('W83 E1 리뷰: 첫 저장 되돌리기, 빠른 탭 전환, 같은 재질 붓질, 드래그 보간, 고정점 확인창', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('경계 모양 리뷰')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'top-down', layout: 16,
        upper: { source: 'words', description: '모래' }, lower: { source: 'words', description: '풀' } } } })
    const map = emptyTestMap()
    const cells = map.cells.split('')
    for (let x = 2; x <= 8; x++) cells[3 * map.cols + x] = '1'
    await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    // One line of tabs (W83 E2): wait for it before looking a tab up.
    await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '맵 칠하기' })).toBeVisible()
    await openStage(page, '맵 칠하기')
    const mapCanvas = page.getByRole('img', { name: '시험 맵', exact: true })
    await expect(mapCanvas).toBeVisible()
    const straight = await mapPicture(page)

    await openEdge(page)
    const wobble = page.getByRole('slider', { name: '구불거림' })
    await expect(wobble).toHaveAttribute('aria-valuenow', '55')
    await expect(wobble).not.toHaveAttribute('aria-disabled', 'true')
    // Fire the edit and the tab click in the same browser task, while the file write is queued.
    await wobble.evaluate((slider) => {
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.ws-tab'))
      tabs.find((tab) => tab.textContent?.includes('맵 칠하기'))!.click()
    })
    await expect(currentStage(page)).toHaveText('맵 칠하기')
    await expect.poll(async () => (await mapPicture(page)) === straight ? null : await mapPicture(page)).not.toBeNull()
    await expectStepStatus(page, '경계 모양', '끝')
    await openEdge(page)
    await expect(wobble).toHaveAttribute('aria-valuenow', '56')
    await page.getByRole('button', { name: '되돌리기' }).click()
    await openStage(page, '맵 칠하기')
    await expect.poll(() => mapPicture(page)).toBe(straight)
    expect(await readShape(asset.dir)).toBeNull()
    await expectStepStatus(page, '경계 모양', '남음')

    await openEdge(page)
    await expect(page.locator('.ws-state')).toHaveText('앱 제시 모양')
    await page.getByRole('button', { name: '다시 하기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.wobble).toBe(56)
    await page.getByRole('button', { name: '앱 제시값으로' }).click()
    await expect(page.locator('.ws-state')).toHaveText('저장한 모양')
    await openStage(page, '맵 칠하기')
    const diskShape = (await readShape(asset.dir))!
    await expect.poll(() => mapPicture(page)).not.toBeNull()
    const diskMap = await mapPicture(page)
    await openEdge(page)
    await expect(page.locator('.ws-state')).toHaveText('저장한 모양')
    const changedElsewhere = { ...diskShape, revision: diskShape.revision + 1 }
    await writeFile(join(asset.dir, EDGE_SHAPE_FILE), JSON.stringify(changedElsewhere))
    await wobble.evaluate((slider) => {
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.ws-tab'))
      tabs.find((tab) => tab.textContent?.includes('맵 칠하기'))!.click()
    })
    const edgeFailure = page.getByRole('alert').filter({ hasText: '경계 저장 못 함 · 저장 안 된 모양을 표시 중' })
    await expect(edgeFailure).toContainText('다른 곳에서 바뀌었습니다')
    await expect.poll(async () => (await mapPicture(page)) === diskMap ? null : await mapPicture(page)).not.toBeNull()
    const unsavedMap = await mapPicture(page)
    expect(await readShape(asset.dir)).toEqual(changedElsewhere)
    await openEdge(page)
    await expect(wobble).toHaveAttribute('aria-valuenow', '56')
    await expect(page.locator('.ws-state')).toHaveText('저장 못 함 · 다시 시도')
    await page.getByRole('button', { name: '다시 시도' }).click()
    await openStage(page, '맵 칠하기')
    await expect(edgeFailure).toContainText('다른 곳에서 바뀌었습니다')
    await openEdge(page)
    await expect(page.locator('.ws-state')).toHaveText('저장 못 함 · 다시 시도')
    expect(await readShape(asset.dir)).toEqual(changedElsewhere)
    await page.getByRole('button', { name: '다시 적용' }).click()
    await expect.poll(() => readShape(asset.dir)).toMatchObject({
      revision: changedElsewhere.revision + 1, values: { wobble: 56 }
    })
    await openStage(page, '맵 칠하기')
    await expect(edgeFailure).toHaveCount(0)
    await expect.poll(() => mapPicture(page)).toBe(unsavedMap)
    await openEdge(page)
    await expect(page.locator('.ws-state')).toHaveText('고친 값 1')
    await page.getByRole('button', { name: '앱 제시값으로' }).click()
    await expect(page.locator('.ws-state')).toHaveText('저장한 모양')

    // A new edit in another process must survive an unrelated local change and a discarded change.
    const current = (await readShape(asset.dir))!
    const newer = { ...current, revision: current.revision + 1, values: { ...current.values, round: 43 } }
    await writeFile(join(asset.dir, EDGE_SHAPE_FILE), JSON.stringify(newer))
    await wobble.press('ArrowRight')
    await page.getByRole('button', { name: '다시 적용' }).click()
    const merged = { ...newer, revision: newer.revision + 1, values: { ...newer.values, wobble: 56 } }
    await expect.poll(() => readShape(asset.dir)).toEqual(merged)
    await expect(page.locator('.ws-state')).toHaveText('고친 값 2')
    const external = { ...current, revision: merged.revision + 1 }
    await writeFile(join(asset.dir, EDGE_SHAPE_FILE), JSON.stringify(external))
    await wobble.press('ArrowRight')
    await page.getByRole('button', { name: '최신으로 다시 열기' }).click()
    await expect(wobble).toHaveAttribute('aria-valuenow', '55')
    await expect(page.locator('.ws-state')).toHaveText('저장한 모양')
    expect(await readShape(asset.dir)).toEqual(external)

    const sheet = page.getByRole('group', { name: '16조각' })
    await sheet.getByRole('button', { name: '조각 1', exact: true }).click()
    await page.getByRole('combobox', { name: '붓 크기' }).selectOption('1')
    const work = page.getByRole('img', { name: '조각 픽셀' })
    const box = (await work.boundingBox())!
    const at = (x: number, y: number) => ({ x: box.x + (x + 0.5) * box.width / 32, y: box.y + (y + 0.5) * box.height / 32 })
    const stroke = async (x: number, y: number, endX = x) => {
      const from = at(x, y), to = at(endX, y)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      if (endX !== x) await page.mouse.move(to.x, to.y)
      await page.mouse.up()
    }
    const focusPixel = 4 * 32 + 12
    const grid = { width: 32, height: 32, quarter: false }
    expect(edgeShape(1, grid, proposedEdge(32))[focusPixel]).toBe(0)
    expect(edgeShape(1, grid, { ...proposedEdge(32), seed: 4 })[focusPixel]).toBe(1)
    await page.getByRole('button', { name: '아래 재질 쪽 붓' }).click()
    await stroke(12, 4)
    await expect.poll(async () => (await readShape(asset.dir))?.brush['1']?.[focusPixel]).toBe('0')
    await page.getByRole('button', { name: '무늬 다시 섞기' }).click()
    await expect.poll(async () => (await readShape(asset.dir))?.values.seed).toBe(4)
    const saved = (await readShape(asset.dir))!
    expect(edgeShape(1, grid, saved.values, saved.brush['1'])[focusPixel]).toBe(0)

    await stroke(8, 16, 14)
    await expect.poll(async () => (await readShape(asset.dir))?.brush['1']?.slice(16 * 32 + 8, 16 * 32 + 15)).toBe('0000000')
    await page.getByRole('button', { name: /붓질 지우개/ }).click()
    await stroke(12, 4)
    await expect.poll(async () => (await readShape(asset.dir))?.brush['1']?.[focusPixel]).toBe('.')

    await page.getByRole('button', { name: '위 재질 쪽 붓' }).click()
    for (let m = 2; m <= 8; m++) {
      await sheet.getByRole('button', { name: `조각 ${m}`, exact: true }).click()
      await stroke(16, 16)
    }
    await expect.poll(async () => Object.keys((await readShape(asset.dir))?.brush ?? {}).length).toBe(8)
    await page.getByRole('group', { name: '경계 모양 보기' }).getByRole('button', { name: '맵' }).click()
    await lessAnchor(page)
    const confirm = page.getByRole('dialog', { name: '고정점 바꾸기' })
    await expect(confirm.locator('.es-confirm-row')).toHaveCount(8)
    expect(await confirm.locator('.es-confirm-list').evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true)
    await expect(confirm.getByRole('button', { name: '취소' })).toBeInViewport({ ratio: 1 })
    await expect(confirm.getByRole('button', { name: '붓질 지우고 바꾸기' })).toBeInViewport({ ratio: 1 })
    await confirm.getByRole('button', { name: '취소' }).click()
    expect((await readShape(asset.dir))?.values.anchor).toBe(16)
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
    const colours = async () => page.getByRole('img', { name: '시험 맵', exact: true }).evaluate((canvas: HTMLCanvasElement) => {
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
      const seen = new Set<number>()
      for (let i = 0; i < data.length; i += 4) seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
      return seen.size
    })
    const mapCanvas = page.getByRole('img', { name: '시험 맵', exact: true })
    const sheet = page.getByRole('group', { name: '16조각' })
    for (const { png, mask, at } of [{ png: upperPng, mask: 15, at: [10, 2] }, { png: lowerPng, mask: 0, at: [2, 2] }]) {
      const image = decodePng(png)
      const points = [[8, 7], [13, 10], [20, 18], [24, 23]]
      const expected = points.map(([x, y]) => {
        const i = ((y % image.height) * image.width + x % image.width) * 4
        return Array.from(image.data.slice(i, i + 4))
      })
      const piece = sheet.getByRole('button', { name: `조각 ${mask}`, exact: true }).locator('img')
      await expect.poll(() => piece.evaluate((img: HTMLImageElement, points) => {
        if (!img.complete || !img.naturalWidth) return null
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        return points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data))
      }, points)).toEqual(expected)
      const mapPoints = points.map(([x, y]) => [x + (at[0] - 0.5) * 32, y + (at[1] - 0.5) * 32])
      await expect.poll(() => mapCanvas.evaluate((canvas: HTMLCanvasElement, points) => {
        const ctx = canvas.getContext('2d')!
        return points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data))
      }, mapPoints)).toEqual(expected)
    }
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
    const { asset } = await createKindAsset({ root, name: '풀밭 바닥', request: '풀밭 바닥', gameId: null,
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
    // W85: going on with the 앱 제시 모양 unchanged keeps it, so 경계 모양 is 끝 as when values were changed.
    await expectStepStatus(page, '경계 모양', '지금')
    expect(await readShape(asset.dir)).toBeNull()
    await page.getByRole('button', { name: '16조각 요청으로' }).click()
    await expect(currentStage(page)).not.toHaveText('경계 모양')
    await expect.poll(async () => (await readShape(asset.dir))?.values).toEqual(proposedEdge(32))
    await expectStepStatus(page, '경계 모양', '끝')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 E3: 빈 곳 선택은 AI 타일로, 옛 덮개는 시험 맵 칠하기와 옆뷰의 방향별 값을 저장하고 다시 열기', async () => {
  const fixture = await lnFixture('옆뷰 빈 곳')
  const { library } = fixture
  // W84 덮개 (가): a cover described in words is made as a material first; this test paints a cover of a confirmed one.
  const soil = await pictureMaterial(library.root, '갈색 흙', 'upper', texture([0x8a, 0x5a, 0x30], 4))
  // A cover made on the form is drawn as AI 타일; 시험 맵 and 경계 모양 are the ones of covers made before that.
  const assetNamed = async (name: string) => {
    const assets = await Promise.all((await listAssetIds(library)).map((id) => openAsset(library, id)))
    return assets.find(({ meta }) => meta.name === name)!
  }
  for (const [name, view] of [['흙 발판', 'side'], ['흙 바닥', 'top-down']] as const) {
    await createKindAsset({ root: library.root, name, request: '갈색 흙과 빈 곳', gameId: null, assetInputs: [soil],
      settings: { kind: 'tileset', tileset: { tileSize: 32, view, layout: 16, upper: { source: 'asset', assetId: soil.assetId }, lower: { source: 'empty' } } } })
  }
  const map = (page: Page) => page.getByRole('img', { name: '시험 맵', exact: true })
  // W84: 빈 곳은 맵 그림에서 비고, 그 뒤에 고른 바탕(기본 체커)이 보인다.
  const sky = [0, 0, 0, 0]
  const mapPixel = (page: Page, x: number, y: number) => map(page).evaluate((el: HTMLCanvasElement, point) =>
    Array.from(el.getContext('2d')!.getImageData(Math.floor(el.width * point.x / 16), Math.floor(el.height * point.y / 10), 1, 1).data), { x, y })
  const showMap = async (page: Page) => {
    await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
    await openStage(page, '맵 칠하기')
    await expect(map(page)).toBeVisible()
    await expect.poll(() => mapPixel(page, 0.5, 0.5)).toEqual(sky)
  }
  const startForm = async (page: Page) => {
    await openNewAsset(page)
    const form = page.locator('.new-screen')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    await openPart(page, 'tile')
    await form.locator('.new-stage-panel').getByRole('button', { name: /32px$/ }).click()
    return form
  }
  const make = async (form: Awaited<ReturnType<typeof startForm>>, name: string) => {
    await openPart(form.page(), 'upper')
    await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption({ label: `갈색 흙 · ${soil.version.version}판` })
    await form.locator('#new-request').fill('갈색 흙과 빈 곳')
    await form.locator('#new-name').fill(name)
    await form.getByRole('button', { name: '에셋 만들기', exact: true }).click()
    await expect(form.page().getByRole('button', { name: '타일 한 벌 그리기', exact: true })).toBeVisible()
    return assetNamed(name)
  }
  const edgeValues = { cap: 5, capColor: null, drape: 36, brightness: 66 }
  try {
    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      const form = await startForm(page)
      await openPart(page, 'view')
      await form.locator('.new-stage-panel').getByRole('button', { name: /^옆모습/ }).click()
      await openPart(page, 'upper')
      await expect(form.getByRole('combobox', { name: '위 재질', exact: true })).toBeVisible()
      await openPart(page, 'lower')
      await expect(inPanel(page, '빈 곳')).toHaveAttribute('aria-pressed', 'true')
      await inPanel(page, '재질').click()
      await expect(form.getByLabel('아래 재질 설명')).toBeVisible()
      await inPanel(page, '빈 곳').click()
      await expect(form.getByLabel('아래 재질 설명')).toHaveCount(0)
      const made = await make(form, '새 흙 발판')
      expect(made.meta.nativeTiles).toBe(true)
      expect((await readTileRequest(made))?.settings).toMatchObject({ tileset: { view: 'side', layout: 16, lower: { source: 'empty' } } })
      await backToLibrary(page)
      await page.getByRole('button', { name: '흙 발판', exact: true }).click()
      await showMap(page)
      const asset = await assetNamed('흙 발판')
      await expect(page.getByRole('button', { name: '붓', exact: true })).toBeEnabled()
      const paint = async (x: number, y: number) => {
        const size = (await map(page).boundingBox())!
        await page.mouse.click(size.x + size.width * x / 16, size.y + size.height * y / 10)
      }
      const painted = async () => {
        const saved = await readFile(join(asset.dir, TEST_MAP_FILE), 'utf8').catch(() => null)
        return saved && (JSON.parse(saved) as TestMapFile).cells.slice(68, 70)
      }
      await paint(4.5, 4.5)
      await expect.poll(painted).toBe('10')
      await paint(5.5, 4.5)
      await expect.poll(painted).toBe('11')
      await expect.poll(() => mapPixel(page, 5.5, 4.5)).not.toEqual(sky)
      await page.getByRole('button', { name: '빈 곳 칠하기', exact: true }).click()
      await paint(5.5, 4.5)
      await expect.poll(painted).toBe('10')
      await expect.poll(() => mapPixel(page, 5.5, 4.5)).toEqual(sky)
      await expect.poll(() => mapPixel(page, 4.5, 4.5)).not.toEqual(sky)

      await openEdge(page)
      await expect.poll(() => mapPicture(page)).not.toBeNull()
      const modes = page.getByRole('group', { name: '경계 모양 보기' })
      await modes.getByRole('button', { name: '조각' }).click()
      await expect(page.getByRole('button', { name: /조각 고르기/ })).toHaveAttribute('aria-pressed', 'true')
      await modes.getByRole('button', { name: '맵' }).click()
      const before = await mapPicture(page)
      await page.getByText('기본 모양', { exact: true }).click()
      await expect(page.getByRole('slider', { name: '구불거림' })).toBeVisible()
      await page.getByText('기본 모양', { exact: true }).click()
      await page.getByRole('button', { name: '덮개 두께', exact: true }).press('ArrowDown')
      await page.getByLabel('덮개 출처').selectOption('material')
      const directions = page.getByRole('group', { name: '경계 방향' })
      await directions.getByRole('button', { name: '아래', exact: true }).click()
      await page.getByRole('slider', { name: '드리움 양' }).press('ArrowRight')
      await directions.getByRole('button', { name: '옆', exact: true }).click()
      await page.getByRole('slider', { name: '옆면 밝기' }).press('ArrowRight')
      await expect.poll(async () => (await readShape(asset.dir))?.values.side).toEqual(edgeValues)
      await expect.poll(() => mapPicture(page)).not.toEqual(before)
      await directions.getByRole('button', { name: '위', exact: true }).click()
      await page.getByRole('checkbox', { name: '윗면 덮개' }).uncheck()
      await expect(page.getByRole('button', { name: '덮개 두께', exact: true })).toHaveCount(0)
      await directions.getByRole('button', { name: '아래', exact: true }).click()
      await page.getByRole('checkbox', { name: '밑면 드리움' }).uncheck()
      await expect(page.getByRole('slider', { name: '드리움 양' })).toHaveCount(0)
      await expect.poll(async () => (await readShape(asset.dir))?.values.side).toEqual({
        ...edgeValues, cap: 0, drape: 0, capBeforeOff: 5, drapeBeforeOff: 36
      })
      expect(await frameFaults(page)).toEqual([])
    })

    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name: '흙 발판', exact: true }).click()
      await showMap(page)
      await expect.poll(() => mapPixel(page, 4.5, 4.5)).not.toEqual(sky)
      await expect.poll(() => mapPixel(page, 5.5, 4.5)).toEqual(sky)
      await openEdge(page)
      const cap = page.getByRole('checkbox', { name: '윗면 덮개' })
      await expect(cap).not.toBeChecked()
      await cap.check()
      await expect(page.getByRole('button', { name: '덮개 두께 직접 적기' })).toHaveText('5 px')
      await expect(page.getByLabel('덮개 출처')).toHaveValue('material')
      const directions = page.getByRole('group', { name: '경계 방향' })
      await directions.getByRole('button', { name: '아래', exact: true }).click()
      const drape = page.getByRole('checkbox', { name: '밑면 드리움' })
      await expect(drape).not.toBeChecked()
      await drape.check()
      await expect(page.getByRole('slider', { name: '드리움 양' })).toHaveAttribute('aria-valuenow', '36')
      await directions.getByRole('button', { name: '옆', exact: true }).click()
      await expect(page.getByRole('slider', { name: '옆면 밝기' })).toHaveAttribute('aria-valuenow', '66')
      const asset = await assetNamed('흙 발판')
      await expect.poll(async () => (await readShape(asset.dir))?.values.side).toEqual(edgeValues)

      await backToLibrary(page)
      const form = await startForm(page)
      for (const view of [/^쿼터뷰/, /^탑다운/]) {
        await openPart(page, 'view')
        await form.locator('.new-stage-panel').getByRole('button', { name: view }).click()
        await openPart(page, 'lower')
        await expect(inPanel(page, '재질')).toHaveAttribute('aria-pressed', 'true')
      }
      await inPanel(page, '빈 곳').click()
      const made = await make(form, '새 흙 바닥')
      expect((await readTileRequest(made))?.settings).toMatchObject({ tileset: { view: 'top-down', layout: 16, lower: { source: 'empty' } } })
      await backToLibrary(page)
      await page.getByRole('button', { name: '흙 바닥', exact: true }).click()
      await showMap(page)
      await openEdge(page)
      await expect(directions).toHaveCount(0)
      expect(await frameFaults(page)).toEqual([])
    })
  } finally {
    await fixture.dispose()
  }
})
