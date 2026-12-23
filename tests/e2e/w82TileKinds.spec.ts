import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tilesetComposed } from '../../src/core/kinds/tileReferences'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tilesetCanvas, wallSlots, type TilesetSettings, type WallSettings } from '../../src/shared/tileKinds'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

// W82 Tkind: the five boards of the tile kinds (재질, 타일셋 조각 격자, 결과 없음, 벽 막힘, 벽 구멍 메우기 비교), each at
// 1280 × 760 with nothing clipped, 36px controls, and nothing moving when a choice is made.

const colors = ['#a0a0a0', '#808080', '#606060']
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shots = process.env.AIXEL_E2E_SHOTS

async function workspace(fixture: Awaited<ReturnType<typeof prepareTaskFixture>>, env?: Record<string, string>, pythonPath = process.env.AIXEL_TEST_PYTHON) {
  await mkdir(fixture.userData)
  await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, pythonPath }))
  return electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...env } })
}

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: join(shots, `${name}.png`) })
}

/** Nothing leaves the 1280 × 760 window, and no words in the given parts are cut. */
async function fits(page: Page, parts: string): Promise<void> {
  expect(await page.evaluate((selector) => {
    const out: string[] = []
    const root = document.documentElement
    if (root.scrollWidth > innerWidth || root.scrollHeight > innerHeight) out.push('page scrolls')
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(`.ws-bar *, ${selector}`))) {
      const box = element.getBoundingClientRect()
      if (!box.width) continue
      const name = `${element.tagName}.${element.className} ${element.textContent?.slice(0, 20) ?? ''}`
      if (box.left < -0.5 || box.right > innerWidth + 0.5 || box.bottom > innerHeight + 0.5) out.push(`outside: ${name}`)
      if (element.matches('span, strong') && element.scrollWidth > element.clientWidth + 1) out.push(`cut: ${name}`)
    }
    return out
  }, parts)).toEqual([])
}

async function heights(locators: Locator[]): Promise<void> {
  for (const locator of locators) await expect(locator).toHaveCSS('height', '36px')
}

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('보이지 않습니다.')
  return box
}

test('KindMaterial · 1×1 반복 보기, 변형 고르기와 변형 더하기(다섯 장까지)', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('재질 판')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '잔디 바닥', request: '잔디', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 2 } } })
    const tile = (inner: string) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, x > 4 && x < 11 && y > 4 && y < 11 ? inner : colors[0])
      return image
    }
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(tile(colors[0])), 'png')), 'human')
    await touch.commitVersion('human')
    const doc = pixelDocument(16, 16, colors)
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
    for (const [i, inner] of [colors[1], colors[2]].entries()) {
      const id = `v${i + 1}`
      doc.frames[i] = { id, durationMs: 100 }
      layer.cels[id] = { image: await asset.blobs.put(encodePng(tile(inner)), 'png'), x: 0, y: 0, z: 0 }
    }
    doc.finish = { kind: 'material', route: 'drafts', swatch: null }
    const finish = new StageStore<PixelDocument>(asset, '05-material')
    await finish.createDraft(doc, 'human')

    app = await workspace(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    await button(page, '잔디 바닥').click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openStage(page, /^마무리/)
    const repeat = page.getByLabel('반복 보기')
    const variant = page.getByLabel('변형', { exact: true })
    const add = button(page, '변형 더하기')
    await expect(repeat).toHaveValue('3')
    await expect(page.getByLabel('재질 3×3 반복')).toBeVisible()
    await expect(repeat.locator('option')).toHaveText(['1 × 1 반복', '2 × 2 반복', '3 × 3 반복'])
    await expect(page.locator('.ws-info')).toHaveText('48×48 · 5배 · 3 × 3 반복')
    await heights([repeat, variant, add])
    await fits(page, '.ws-canvas *')
    await shot(page, 'w82Tkind-material')

    // 1×1 shows the one tile; the second line stays where it was.
    const before = await boxOf(variant)
    await repeat.selectOption('1')
    const canvas = page.getByLabel('재질 1×1 반복')
    await expect(canvas).toBeVisible()
    expect((await boxOf(canvas)).width).toBe(80)
    expect(await boxOf(variant)).toEqual(before)

    // 변형 더하기 copies the picked variant to the end, up to five.
    await expect(variant.locator('option')).toHaveText(['변형 1', '변형 2'])
    await variant.selectOption({ label: '변형 2' })
    await add.click()
    await expect(variant.locator('option')).toHaveText(['변형 1', '변형 2', '변형 3'])
    await expect.poll(async () => (await finish.readDraft()).document.frames.length).toBe(3)
    const saved = (await finish.readDraft()).document
    const cels = saved.layers[0].kind === 'pixel' ? saved.layers[0].cels : {}
    expect(cels[saved.frames[2].id]?.image).toEqual(cels.v2?.image)
    await add.click()
    await expect(variant.locator('option')).toHaveCount(4)
    await add.click()
    await expect(variant.locator('option')).toHaveCount(5)
    await expect(add).toBeDisabled()
    expect(await boxOf(variant)).toEqual(before)
    await button(page, '되돌리기').click()
    await expect(variant.locator('option')).toHaveCount(4)
    await expect(add).toBeEnabled()
    await fits(page, '.ws-canvas *')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('KindTileset · 조각을 8열 격자로, 고른 조각의 견본 방 쓰임', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 격자 판')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const tileset: TilesetSettings = { tileSize: 32, view: 'top-down', layout: 47,
      upper: { source: 'words', description: '풀' }, lower: { source: 'words', description: '모래' } }
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '잔디길', request: '풀과 모래', gameId: null,
      settings: { kind: 'tileset', tileset } })
    const piece = (color: string, n = 0) => {
      const image = blankImage(32, 32)
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) setPixel(image, x, y, (x + y + n) % 9 === 0 ? colors[2] : color)
      return image
    }
    const { image: island } = tilesetComposed(tileset, piece(colors[0]), piece(colors[1]))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(island.width, island.height, colors, await asset.blobs.put(encodePng(island), 'png')), 'human')
    await touch.commitVersion('human')
    const sheet = pixelDocument(32, 32, colors)
    const layer = sheet.layers[0]
    if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
    for (let i = 1; i <= 48; i++) {
      const id = `f${i}`
      sheet.frames[i - 1] = { id, durationMs: 100 }
      layer.cels[id] = { image: await asset.blobs.put(encodePng(piece(colors[i % 2], i)), 'png'), x: 0, y: 0, z: 0 }
    }
    sheet.finish = { kind: 'tileset', tiles: sheet.frames.slice(0, 47).map(({ id }) => id), lower: 'f48',
      variants: { upper: [], lower: [] }, weights: null, harmonized: null }
    await new StageStore<PixelDocument>(asset, '05-tileset').createDraft(sheet, 'human')

    app = await workspace(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    await button(page, '잔디길').click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openStage(page, /^마무리/)
    const room = page.getByLabel('타일셋 견본 방')
    const grid = page.getByRole('group', { name: '조각 격자' })
    await expect(room).toBeVisible()
    await expect(grid.getByRole('button')).toHaveCount(48)
    await expect(page.locator('.tw-piece-grid > strong')).toHaveText('조각 47장 · 8 × 6칸 · 빈칸 1개')
    await expect(page.locator('.tw-list')).toHaveCount(0)
    // The room fits beside the grid (맞춰 보기), the grid is 8 pieces wide and all of it is in the window.
    const { width } = tilesetCanvas(tileset)
    const roomBox = await boxOf(room)
    expect(roomBox.width).toBeLessThan(width)
    expect((await boxOf(grid)).width).toBe(8 * 48)
    expect((await boxOf(grid)).x).toBeGreaterThan(roomBox.x + roomBox.width)
    await expect(grid.getByRole('button', { name: '빈칸 · 아래 바탕' })).toBeInViewport({ ratio: 1 })
    await heights([button(page, '견본 방'), button(page, '타일 보기')])

    // Picking a piece: the line under the grid says where it is used, the room outlines those places, nothing moves.
    const at = await boxOf(grid)
    const seven = grid.getByRole('button', { name: '조각 7' })
    await seven.click()
    await expect(seven).toHaveAttribute('aria-pressed', 'true')
    const uses = /방에서 (\d+)곳/.exec((await seven.getAttribute('title')) ?? '')?.[1]
    expect(Number(uses)).toBeGreaterThan(0)
    await expect(page.locator('.tw-piece-line')).toHaveText(`조각 7 · 방에서 ${uses}곳`)
    await expect.poll(() => room.evaluate((element) => {
      const { data } = (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, (element as HTMLCanvasElement).width, (element as HTMLCanvasElement).height)
      let orange = 0
      for (let i = 0; i < data.length; i += 4) if (data[i] === 255 && data[i + 1] === 122 && data[i + 2] === 61) orange++
      return orange
    })).toBeGreaterThan(0)
    expect(await boxOf(grid)).toEqual(at)
    await expect(page.locator('.ws-info')).toContainText(`쓰임 ${uses}곳`)
    await fits(page, '.tw-piece-grid, .tw-piece-grid *')
    await shot(page, 'w82Tkind-tileset')

    // 타일 보기 keeps the grid; the picked piece is drawn alone.
    await button(page, '타일 보기').click()
    await expect(page.getByLabel('픽셀 작업 캔버스')).toBeVisible()
    expect(await boxOf(grid)).toEqual(at)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('KindTileEmpty · 결과가 없을 때 목표 틀과 마지막 실행이 멈춘 까닭', async () => {
  const python = process.env.AIXEL_TEST_PYTHON
  test.skip(!python, '시안 그림과 픽셀 실행에 Python이 필요합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('결과 없는 타일셋')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const pictures = dirname(fixture.userData)
    execFileSync(python!, ['python/tests/w82_ai_pictures.py', pictures])
    const { root } = fixture.library
    const upper = await confirmedMaterial(root, '풀밭', 'upper', 16, '#5aa050')
    const lower = await confirmedMaterial(root, '호수', 'lower', 16, '#3c64b4')
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 47,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
    await createKindAsset({ root, name: '숲길', request: '호수에 둘러싸인 풀밭', gameId: null, assetInputs: [upper, lower], nativeTiles: true,
      settings: { kind: 'tileset', tileset: settings } })
    // The app joins the two materials itself, so its 시안 always fits: the pixel run is given another picture to fail on.
    const failing = join(pictures, 'failing-python.sh')
    await writeFile(failing, `#!/bin/sh\nif [ "$#" -eq 3 ]; then cp "${join(pictures, 'bad.png')}" "$3/input.png"; fi\nexec "${python}" "$@"\n`)
    await chmod(failing, 0o755)
    const fake = await prepareFakeAi(pictures)
    await fake.setPlan({ nativeBoundary: true })
    app = await workspace(fixture, fake.env, failing)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    await button(page, '숲길').click()
    await button(page, '시안 1').click({ timeout: 30_000 })
    await button(page, '시안 1로 확정').click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
    await button(page, '실행').click()

    await expect(page.locator('.ws-state')).toHaveText('결과 없음 · 마지막 실행 실패', { timeout: 60_000 })
    const { width, height } = tilesetCanvas(settings)
    const goal = page.locator('.tw-goal')
    await expect(goal).toContainText('결과 없음')
    await expect(goal).toContainText(`목표 ${width} × ${height} px · ${width / 16} × ${height / 16}칸`)
    await expect(goal).toHaveCSS('border-top-style', 'dashed')
    await expect(page.locator('.ws-info')).toHaveText(`목표 ${width} × ${height} px`)
    const side = page.locator('.tw-failed-side')
    await expect(side.locator('strong')).toHaveText('마지막 실행이 멈춘 까닭')
    await expect(side.locator('.tw-failed-reason')).toContainText('시안의 격자 크기가 다릅니다.')
    const stage = (await currentStage(page).innerText()).split('\n')[0].trim()
    await expect(side).toContainText(`· 시안 1 · ${stage}`)
    const runDesign = side.getByRole('img', { name: '그 실행의 시안' })
    await expect(runDesign).toBeVisible()
    const runDesignSrc = await runDesign.getAttribute('src')
    const other = side.getByRole('button', { name: '다른 시안 고르기' })
    await heights([other, side.getByRole('button', { name: '시안 다시 요청' })])
    await fits(page, '.tw-goal, .tw-goal *, .tw-failed-side, .tw-failed-side *')
    await shot(page, 'w82Tkind-empty')
    await other.click()
    await expect(currentStage(page)).not.toContainText('픽셀')

    // W82 Tfix3: another 시안 asked for and picked but not confirmed: back on 픽셀, the failure still shows 시안 1.
    await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
    await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
    const dialog = page.getByRole('dialog', { name: '작업 값·실행' })
    await dialog.getByRole('button', { name: '경계 다듬기', exact: true }).click()
    await dialog.getByRole('button', { name: '닫기' }).click()
    await button(page, '시안 2').click({ timeout: 30_000 })
    await expect(button(page, '시안 2')).toHaveAttribute('aria-pressed', 'true')
    await openStage(page, /^픽셀/)
    await expect(side).toContainText(`· 시안 1 · ${stage}`)
    await expect(runDesign).toHaveAttribute('src', runDesignSrc!)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('KindWall · KindWallEdit · 벽 조각 윤곽 막힘 안내와 구멍 메우기 전후 비교', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '벽 검사에 Python이 필요합니다')
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('벽 판')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const wall: WallSettings = { view: 'quarter', tileSize: 16, height: 1, layout: 6, actor: null }
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '돌담', request: '회색 돌담', gameId: null, settings: { kind: 'wall', wall } })
    const { width, height, boxes } = wallSlots(wall)
    const image = blankImage(width, height)
    for (const [px, py] of boxes) for (let x = 0; x < 16; x++) {
      const first = Math.max(0, 3 - Math.floor(Math.min(x, 15 - x) / 2))
      const last = 7 - first
      for (let y = first; y <= last + 16; y++) setPixel(image, px + x, py + y, colors[y <= last ? 0 : x < 8 ? 1 : 2])
    }
    // Two holes in the third piece's front.
    const [hx, hy] = boxes[2]
    setPixel(image, hx + 3, hy + 12, null)
    setPixel(image, hx + 4, hy + 12, null)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(width, height, colors, await asset.blobs.put(encodePng(image), 'png')), 'human')
    await touch.commitVersion('human')
    app = await workspace(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    await button(page, '돌담').click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openStage(page, /^마무리/)
    await button(page, '실행').click()
    await expect(page.locator('.ws-state')).toHaveText('결과 확인', { timeout: 30_000 })

    // KindWall: on the sheet, the blocking check's piece, its red cells and what to do instead.
    await button(page, '조각 시트').click()
    const guide = page.getByRole('complementary', { name: '막힘 안내' })
    await expect(guide).toBeVisible()
    await expect(guide.locator('strong').first()).toContainText(/^막힘 · .+\d+칸$/)
    await expect(guide).toContainText(/빨간 칸 \d+/)
    await expect(guide.locator('strong').nth(1)).toHaveText('조각 3')
    await expect(guide.getByRole('img', { name: '막힌 조각' })).toBeVisible()
    // The result is the sheet itself, its cells marked and the piece outlined (orange).
    const sheet = page.getByLabel('픽셀 작업 캔버스')
    await expect(sheet).toBeVisible()
    await expect.poll(() => sheet.evaluate((element) => {
      const { data } = (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, (element as HTMLCanvasElement).width, (element as HTMLCanvasElement).height)
      let orange = 0
      for (let i = 0; i < data.length; i += 4) if (data[i] === 255 && data[i + 1] === 122 && data[i + 2] === 61) orange++
      return orange
    })).toBeGreaterThan(0)
    const again = guide.getByRole('button', { name: '시안 다시 요청' })
    if (await again.count()) {
      await expect(guide).toContainText('색과 무관 · 손질보다 시안을 다시')
      await heights([again])
    }
    await fits(page, '.tw-side, .tw-side *')
    await shot(page, 'w82Tkind-wall')

    // KindWallEdit: 구멍 메우기 on the candidate, then one piece before and after, by sliding or laid over.
    await button(page, '문제 칸 손질').click({ timeout: 30_000 })
    await expect(page.locator('.ws-state')).toHaveText('후보 손질 중')
    // W82 Tfix3: one hole mended by hand and one drawn cell recoloured first; 구멍 메우기 then fills the other hole, and
    // the comparison starts from just before it and counts that one hole only.
    const [runId] = (await readdir(join(asset.dir, 'runs'))).filter((value) => /^\d{14}-/.test(value))
    const aiHash = async () => {
      const read = await page.evaluate((id) => window.aixelRuns.runResult(id), runId)
      return read.ok ? read.result?.aiHash : null
    }
    for (const [x, y] of [[hx + 3, hy + 12], [hx + 10, hy + 12]]) {
      const hash = await aiHash()
      await button(page, colors[1]).click()
      await sheet.click({ position: { x: x * 5 + 2, y: y * 5 + 2 } })
      await expect.poll(aiHash).not.toBe(hash)
    }
    await button(page, '구멍 메우기').click()
    const compare = page.getByRole('complementary', { name: '조각 비교' })
    await expect(compare.locator('strong')).toHaveText('조각 3 · 구멍 메우기 비교')
    await expect(page.getByLabel('비교할 조각')).toHaveValue('2')
    await expect(compare).toContainText('메우기 전 ↔ 메운 뒤 · 메운 칸 1')
    const frame = compare.locator('.tw-compare-frame')
    const at = await boxOf(frame)
    const slide = compare.getByRole('button', { name: '밀어 보기', exact: true })
    const over = compare.getByRole('button', { name: '겹쳐 보기', exact: true })
    const grip = compare.getByRole('button', { name: '밀어 보기 선' })
    await heights([slide, over, grip, page.getByLabel('비교할 조각')])
    await expect(slide).toHaveAttribute('aria-pressed', 'true')
    const gripAt = await boxOf(grip)
    await page.mouse.move(gripAt.x + 18, gripAt.y + 18)
    await page.mouse.down()
    await page.mouse.move(at.x + at.width * 0.2, gripAt.y + 18)
    await page.mouse.up()
    await expect.poll(async () => (await boxOf(grip)).x).toBeLessThan(gripAt.x)
    await over.click()
    await expect(page.getByLabel('뒤 그림 투명도')).toBeVisible()
    await expect(grip).toHaveCount(0)
    expect(await boxOf(frame)).toEqual(at)
    await fits(page, '.tw-side, .tw-side *')
    await shot(page, 'w82Tkind-wall-edit')
    await page.getByLabel('비교할 조각').selectOption('0')
    await expect(compare.locator('strong')).toHaveText('조각 1 · 구멍 메우기 비교')
    await expect(compare).toContainText('메운 칸 0')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
