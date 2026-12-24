import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { versionRef } from '../../src/core/stages/state'
import { STAGE_IPC } from '../../src/shared/stages'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import { pixelDocument } from '../../src/core/stages/pictures'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { TEST_MAP_FILE, saveTestMap } from '../../src/core/kinds/tileTestMap'
import { tileClasses, tilesetComposed } from '../../src/core/kinds/tileReferences'
import { emptyTestMap, quarterMapPoint, testMapChanged, testMapPiece, testMapShape, type TestMapFile } from '../../src/shared/tileTestMap'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { pauseIpc, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { openStage } from './w82Tabs'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'

const shots = process.env.AIXEL_TILE_AREA_SHOTS
const shotSheet = process.env.AIXEL_TILE_AREA_SHOT_SHEET
const name = '성벽 지형'
const upper = '#8c9b60', ink = '#dfb591'
const rows = [
  '0000000000000000', '0000000000000000', '0000011100000000', '0001111111000000', '0001110011100000',
  '0000000000000000', '0000000000000000', '1110000000000111', '1111111111111111', '1111111111111111'
]

async function fixtureFor(quarter: boolean) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  const { root } = fixture.library
  const lower = quarter ? '#416f88' : '#625449'
  const plain = (color: string) => {
    const image = blankImage(32, 32)
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) setPixel(image, x, y, color)
    return image
  }
  const gameId = quarter ? 'quarter-water' : null
  if (gameId) await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
    schemaVersion: 1, gameId, name: '물길', version: 1, view: 'top', camera: 'quarter',
    tileSize: { width: 32, height: 16 }, floorThickness: 5, palette: [upper, lower, ink],
    style: null, referenceHeight: null, characters: [], items: []
  })
  const assetInputs: AssetInputChoice[] = []
  const material = async (slot: 'upper' | 'lower', description: string, color: string): Promise<TilesetSettings['upper']> => {
    if (!quarter) return { source: 'words', description }
    const { asset } = await createKindAsset({ root, name: description, request: description, gameId,
      settings: { kind: 'material', material: { tileSize: 32, view: 'quarter', repeat: 'both', variants: 1 } } })
    const stage = new StageStore<PixelDocument>(asset, '05-material')
    await stage.createDraft({ ...pixelDocument(32, 32, [upper, lower, ink], await asset.blobs.put(encodePng(plain(color)), 'png')),
      finish: { kind: 'material', route: 'drafts', swatch: null } }, 'human')
    const version = await stage.commitVersion('human')
    assetInputs.push({ slot, assetId: asset.meta.assetId, version: versionRef(asset, version) })
    return { source: 'asset', assetId: asset.meta.assetId }
  }
  const tileset: TilesetSettings = { tileSize: 32, view: quarter ? 'quarter' : 'top-down', layout: 16,
    upper: await material('upper', '풀밭', upper), lower: await material('lower', quarter ? '샘물' : '흙길', lower),
    ...(quarter && { motion: 'scroll' }) }
  const { asset } = await createKindAsset({ root, name, request: name, gameId, assetInputs, settings: { kind: 'tileset', tileset } })
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const { image } = tilesetComposed(tileset, plain(upper), plain(lower))
  await touch.createDraft(pixelDocument(image.width, image.height, [upper, lower], await asset.blobs.put(encodePng(image), 'png')), 'human')
  await touch.commitVersion('human')
  const doc = pixelDocument(32, quarter ? 16 : 32, [upper, lower, ink])
  const body = doc.layers[0]
  if (body.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
  const texture = !quarter && shotSheet ? decodePng(await readFile(shotSheet)) : null
  const palette = new Set(doc.palette)
  for (let n = 0; n < 16; n++) {
    const tile = blankImage(doc.width, doc.height)
    const shape = quarter ? tileClasses(tileset, n) : testMapShape(n, 32).map((b) => b ? 1 : 2)
    for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) {
      const kind = shape[y * tile.width + x]
      const color = texture ? pixelAt(texture, n % 8 * 32 + x, Math.floor(n / 8) * 32 + y) : kind === 1 ? upper : kind === 2 ? lower : null
      if (color) palette.add(color)
      setPixel(tile, x, y, color)
    }
    const id = `p${n}`
    doc.frames[n] = { id, durationMs: 100 }
    body.cels[id] = { image: await asset.blobs.put(encodePng(tile), 'png'), x: 0, y: 0, z: 0 }
  }
  doc.palette = [...palette]
  doc.finish = { kind: 'tileset', tiles: doc.frames.map(({ id }) => id), variants: { upper: [], lower: [] },
    lower: null, weights: { upper: [1], lower: [1] }, harmonized: null }
  const finish = new StageStore<PixelDocument>(asset, '05-tileset')
  await finish.createDraft(doc, 'human')

  const file = emptyTestMap()
  const map = await saveTestMap(root, asset.meta.assetId, testMapChanged(file, { ...file, cells: rows.join('') })!, file)
  const readMap = async () => JSON.parse(await readFile(join(asset.dir, TEST_MAP_FILE), 'utf8')) as TestMapFile
  await mkdir(fixture.userData)
  await writeTestSettings(fixture.userData, { agyDraw: false })
  const open = async () => {
    const app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole('button', { name, exact: true }).click()
    await openStage(page, '맵 칠하기')
    return { app, page }
  }
  return { fixture, asset, finish, map, readMap, open }
}

async function select(page: Page, quarter: boolean, from: [number, number], to: [number, number]) {
  const img = page.getByRole('img', { name: quarter ? '쿼터뷰 시험 맵' : '시험 맵', exact: true })
  await expect(img).toBeVisible()
  const { box, width, height } = await img.evaluate((canvas: HTMLCanvasElement) => ({
    box: canvas.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number },
    width: canvas.width, height: canvas.height
  }))
  const at = ([x, y]: [number, number]) => {
    const p = quarter ? quarterMapPoint(x + 0.5, y + 0.5, 10, 32) : { x: (x + 0.5) * 32, y: (y + 0.5) * 32 }
    return { x: box.x + p.x / width * box.width, y: box.y + p.y / height * box.height }
  }
  const a = at(from), b = at(to)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 3 })
  await page.mouse.up()
}

async function shot(page: Page, name: string) {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: join(shots, `${name}.png`) })
}

for (const quarter of [false, true]) {
  test(`W203 · ${quarter ? '쿼터뷰 흐르는 물' : '탑다운'} 자리 모으기, 되돌리기와 확정 전 비교`, async () => {
    const { fixture, asset, finish, map, readMap, open } = await fixtureFor(quarter)
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined
    try {
      let { app: opened, page } = await open()
      app = opened
      const collect = () => page.getByRole('button', { name: '자리 모으기' })
      const keep = page.getByRole('button', { name: '모아 두기', exact: true })
      const strip = () => page.getByRole('region', { name: '모아 둔 자리' })
      const card = () => strip().getByRole('article', { name: '자리 1' })
      await collect().click()
      await select(page, quarter, [8, 3], [10, 4])
      await keep.click()
      await expect(card()).toContainText('그대로')
      await expect.poll(async () => (await readMap()).savedAreas?.length).toBe(1)
      const [saved] = (await readMap()).savedAreas!
      expect(saved.map.cells).toBe(map.cells)
      expect(saved.rect).toEqual({ x: 8, y: 3, width: 3, height: 2 })
      expect(saved.quarter).toBe(quarter)
      const before = await card().getByRole('img', { name: '고치기 전' }).getAttribute('src')
      if (quarter) {
        const captured = decodePng(await asset.blobs.get(saved.before))
        expect(captured.width).toBe(80)
        expect(saved.sides?.thickness).toBe(5)
        expect(captured.height).toBe(45)
        expect(pixelAt(captured, 0, 0)).toBeNull()
        expect(pixelAt(captured, 40, 20)).toBeTruthy()
        await shot(page, '04-quarter-water')
      }
      const undo = strip().getByRole('button', { name: '되돌리기' })
      await undo.click()
      await expect(card()).toHaveCount(0)
      await expect.poll(async () => (await readMap()).savedAreas?.length ?? 0).toBe(0)
      await page.getByRole('button', { name: '다시 하기' }).click()
      await expect(card()).toContainText('그대로')
      await card().getByRole('button', { name: '자리 1 빼기' }).click()
      await expect(card()).toHaveCount(0)
      await undo.click()
      await expect(card().getByRole('img', { name: '고치기 전' })).toHaveAttribute('src', before!)
      if (!quarter) {
        const upload = await pauseIpc(app, STAGE_IPC.putTestMapAreaPng)
        await select(page, false, [2, 2], [5, 3])
        await keep.click()
        await upload.wait()
        try {
          await select(page, false, [12, 6], [15, 7])
        } finally {
          await upload.resume()
        }
        await expect.poll(async () => (await readMap()).savedAreas?.length).toBe(2)
        await expect(keep).toBeEnabled()
        await keep.click()
        await expect.poll(async () => (await readMap()).savedAreas?.[2]?.rect).toEqual({ x: 12, y: 6, width: 4, height: 2 })
        await expect(strip().getByRole('article')).toHaveCount(3)
        await select(page, false, [5, 6], [8, 7])
        await expect(keep).toBeVisible()
        await shot(page, '01-collect')
      }

      await page.getByRole('button', { name: '붓', exact: true }).click()
      await select(page, quarter, [0, 0], [2, 0])
      await expect.poll(async () => (await readMap()).cells.slice(0, 3)).toBe('111')
      await page.getByRole('button', { name: '시험 맵 크기 · 16 × 10칸' }).click()
      const size = page.getByRole('dialog', { name: '시험 맵 크기' })
      await size.getByLabel('가로 칸').fill('7')
      await size.getByRole('button', { name: '적용' }).click()
      await expect.poll(async () => (await readMap()).cols).toBe(7)
      const keptMap = await readMap()
      expect(keptMap.savedAreas?.[0]).toEqual(saved)
      await expect(card().getByRole('img', { name: '고치기 전' })).toHaveAttribute('src', before!)
      await app.close()
      app = undefined
      ;({ app: opened, page } = await open())
      app = opened
      await expect(card()).toContainText('그대로')
      await expect(card().getByRole('img', { name: '고치기 전' })).toHaveAttribute('src', before!)

      await app.close()
      app = undefined
      const { document } = await finish.readDraft()
      const layer = document.layers[0]
      if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
      const tile = `p${testMapPiece(saved.map, 9, 4)}`
      const cel = layer.cels[tile]
      const changed = decodePng(await asset.blobs.get(cel.image))
      for (let y = 0; y < changed.height; y++) for (let x = 0; x < changed.width; x++) {
        if (pixelAt(changed, x, y) && (quarter || (x >= 5 && x < 25 && y >= 6 && y < 24))) setPixel(changed, x, y, ink)
      }
      const after = await asset.blobs.put(encodePng(changed), 'png')
      await finish.applyEdit({ author: 'human', baseHash: documentHash(document),
        changes: [{ type: 'value', path: ['layers', 0, 'cels', tile, 'image'], before: { ...cel.image }, after: { ...after } }] })
      if (!quarter && !shots) await unlink(asset.blobs.path(keptMap.savedAreas![1].before))
      if (shots && !quarter) await saveTestMap(fixture.library.root, asset.meta.assetId, testMapChanged(keptMap, map)!, keptMap)
      ;({ app: opened, page } = await open())
      app = opened
      await expect(card()).toContainText(/픽셀 달라짐/)
      await expect(card().getByRole('img', { name: '고치기 전' })).toHaveAttribute('src', before!)
      await expect(card().getByRole('img', { name: '고친 뒤' })).not.toHaveAttribute('src', before!)
      if (!quarter) {
        await collect().click()
        await shot(page, '02-before-after')
      }

      await openStage(page, '마무리')
      const confirm = page.getByRole('button', { name: /^1판으로 확정/ })
      const reason = '물 조각의 이음새를 확인했습니다.'
      if (quarter) {
        await expect(confirm).toBeDisabled()
        await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
        await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
        const settings = page.getByRole('dialog', { name: '작업 값·실행' })
        await settings.getByLabel('검사 결과를 보고 확정하는 까닭').fill(reason)
        await settings.getByRole('button', { name: '닫기', exact: true }).click()
      }
      await expect(confirm).toBeEnabled()
      await confirm.click()
      const review = page.getByRole('dialog', { name: /모아 둔 자리 .*곳 중 .*곳이 달라졌어요/ })
      await expect(review.getByRole('article', { name: '자리 1' })).toContainText('픽셀 달라짐')
      if (!quarter && !shots) await expect(review.getByRole('article', { name: '자리 2' })).toContainText('견주지 못함')
      await expect(review.getByRole('button', { name: '보고 확정하기' })).toHaveCSS('background-color', 'rgb(251, 121, 77)')
      if (!quarter) await shot(page, '03-before-confirm')
      await review.getByRole('button', { name: '더 고치기' }).click()
      await expect(review).toBeHidden()
      expect(await finish.listVersions()).toHaveLength(0)
      await confirm.click()
      await review.getByRole('button', { name: '보고 확정하기' }).click()
      await expect(review).toBeHidden()
      await expect.poll(() => finish.listVersions()).toEqual([1])
      if (quarter) expect((await finish.readVersion(1)).confirmNote?.reason).toBe(reason)
      expect((await readMap()).savedAreas?.[0]).toEqual(saved)
    } catch (error) {
      if (app) {
        const page = await app.firstWindow()
        await test.info().attach('tile-area-screen', { body: await page.locator('body').ariaSnapshot(), contentType: 'text/plain' })
      }
      throw error
    } finally {
      await app?.close()
      await fixture.dispose()
    }
  })
}
