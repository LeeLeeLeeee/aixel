import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { openStage as readStage } from '../../src/core/stages'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { onboarding, prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { toStageScreen } from './stageScreen'
import { openStage } from './w82Tabs'
import { openNewAsset, openPart, pickIn } from './newAsset'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

test('tile settings and the pinned material version', async () => {
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-tiles-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '타일 시험')
    const makeMaterial = (name: string) => createKindAsset({
      root: lib.root, name, request: name, gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    })
    const material = await makeMaterial('돌바닥')
    const mud = await makeMaterial('진흙')
    const publish = async (color: string, { asset } = material) => {
      const store = new StageStore(asset, '05-material')
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, color)
      const doc = pixelDocument(16, 16, [color], await asset.blobs.put(encodePng(image), 'png'))
      doc.finish = { kind: 'material', route: 'drafts', swatch: null }
      const previous = await store.hasDraft() ? await store.readDraft() : null
      await store.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, previous)
      await store.commitVersion('human')
    }
    await publish('#a6a091')
    await publish('#624735', mud)
    await writeTestSettings(join(folder, 'user-data'))
    const fake = await prepareFakeAi(folder)
    await fake.setPlan({ loginRequired: true })
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(folder, 'user-data')}`],
      env: { ...process.env, ...fake.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    await openNewAsset(page)
    const form = page.locator('.new-screen')
    await form.getByRole('button', { name: '재질', exact: true }).click()
    await openPart(page, 'repeat')
    await expect(form.locator('.new-stage-panel').getByRole('group', { name: '반복 방향' })).toBeVisible()
    // M15c: 한 칸 크기 is picked from common sizes; the game's default comes first.
    await openPart(page, 'tile')
    const size = form.locator('.new-stage-panel')
    await size.getByRole('button', { name: '32px', exact: true }).click()
    await expect(size).toContainText('한 칸 32×32px')
    await size.getByRole('button', { name: /^게임 기본/ }).click()
    await expect(size).toContainText('한 칸 16×16px')
    await shot('1-material')
    await form.getByRole('button', { name: '벽 세트', exact: true }).click()
    await openPart(page, 'actor')
    await expect(form.getByLabel('견본 방의 캐릭터')).toBeVisible()
    await shot('2-wall')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    await form.locator('#new-request').fill('돌바닥이 진흙을 둘러싼 섬')
    await form.locator('#new-name').fill('돌섬')
    await openPart(page, 'view')
    await form.locator('.new-stage-panel').getByRole('button', { name: /^탑다운/ }).click()
    await pickIn(page, 'layout', '47장 · 여덟 이웃')
    await openPart(page, 'upper')
    await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption({ label: '돌바닥 · 1판' })
    await openPart(page, 'lower')
    await form.getByRole('combobox', { name: '아래 재질', exact: true }).selectOption({ label: '진흙 · 1판' })
    await shot('3-tileset')
    await publish('#827b73')
    await form.getByRole('button', { name: /^에셋 만들기/ }).click()
    await toStageScreen(page, '디자인')
    const card = page.locator('section.kind-card', { hasText: '다른 에셋의 입력' })
    await expect(card).toContainText('1판 사용 중 · 최신 2판')
    const keep = card.getByRole('button', { name: '그대로 쓰기' })
    await keep.scrollIntoViewIfNeeded()
    await shot('4-material-update')
    const height = (await card.boundingBox())?.height
    await keep.click()
    await expect(keep).toHaveCount(0)
    expect((await card.boundingBox())?.height).toBe(height)
    await expect(card).toContainText('1판 사용 중 · 최신 2판')
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await page.getByRole('button', { name: '돌바닥', exact: true }).click()
    await toStageScreen(page, '마무리')
    const preview = page.getByRole('img', { name: '반복해서 붙인 재질' })
    await expect(preview).toBeVisible()
    const variants = page.locator('section.tile-kind-card')
    await expect(variants.getByRole('button', { name: '변형 1', exact: true })).toHaveCSS('height', '36px')
    const edge = variants.getByRole('button', { name: '왼쪽', exact: true })
    await expect(edge).toHaveCSS('height', '36px')
    await edge.click()
    await preview.scrollIntoViewIfNeeded()
    await shot('5-material-repeat')
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})

async function tilesetSheet(lib: Library) {
  const { asset } = await createKindAsset({
    root: lib.root, name: '돌섬', request: '돌바닥이 물을 둘러싼 섬', gameId: null,
    settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 47, upper: { source: 'words', description: '돌바닥' }, lower: { source: 'words', description: '물' } } }
  })
  const colors = ['#5b6b7a', '#9aa5b8', '#2f5f8f']
  const tile = (i: number) => {
    const image = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, colors[(x + y + i) % 3])
    return asset.blobs.put(encodePng(image), 'png')
  }
  const touch = new StageStore(asset, '04-touch')
  await touch.replaceDraft(pixelDocument(16, 16, colors, await tile(0)), 'human', { inputs: [], startedFrom: null }, null)
  const version = await touch.commitVersion('human')
  const input = { assetId: asset.meta.assetId, stageId: '04-touch', version: 1, hash: version.documentHash }
  const ids = Array.from({ length: 48 }, (_, i) => `t${i}`)
  const cels = Object.fromEntries(await Promise.all(ids.map(async (id, i) => [id, { image: await tile(i), x: 0, y: 0, z: 0 }] as const)))
  const doc = {
    ...pixelDocument(16, 16, colors), frames: ids.map((id) => ({ id, durationMs: 100 })),
    layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel' as const, cels }],
    finish: { kind: 'tileset' as const, tiles: ids.slice(0, 47), lower: ids[47], variants: { upper: [], lower: [] }, weights: null, harmonized: null }
  }
  const store = new StageStore<PixelDocument>(asset, '05-tileset')
  await store.replaceDraft(doc, 'human', { inputs: [input], startedFrom: input }, null)
  return { asset, store }
}

test('tileset sheet: picking a tile keeps the layout and the lower fill is not turned', async () => {
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-sheet-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '타일 시험')
    await tilesetSheet(lib)
    await writeTestSettings(join(folder, 'user-data'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(folder, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    await page.getByRole('button', { name: '돌섬', exact: true }).click()
    await expect(page.locator('.ws-tab').first()).toBeVisible()
    await openStage(page, /^마무리/)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const grid = page.getByRole('group', { name: '조각 격자' })
    const flip = button('좌우 뒤집기')
    const add = button('위 변형 더하기')
    await expect(grid.getByRole('button')).toHaveCount(48)
    const original = await grid.boundingBox()
    await shot('6-tileset-sheet-none')
    await grid.getByRole('button', { name: '조각 6', exact: true }).click()
    await expect(flip).toBeEnabled()
    expect(await grid.boundingBox()).toEqual(original)
    await shot('7-tileset-sheet-tile')
    await button('아래 기본').click()
    await expect(flip).toBeDisabled()
    expect(await grid.boundingBox()).toEqual(original)
    await shot('8-tileset-sheet-lower')

    await add.click()
    const first = button('위 변형 1')
    await expect(first).toBeVisible()
    await add.click()
    const second = button('위 변형 2')
    await expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(await grid.boundingBox()).toEqual(original)
    await button('지우기').click()
    await expect(second).toHaveCount(0)
    await expect(first).toBeVisible()
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('W74 T02 · 타일 하나를 뒤집어 적용하고 아래 바탕과 재열린 픽셀을 확인', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('비대칭 타일 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { asset, store } = await tilesetSheet(fixture.library)
    await mkdir(fixture.userData)
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON }))
    const readCels = async () => {
      const layer = (await store.readDraft()).document.layers[0]
      if (layer?.kind !== 'pixel') throw new Error('타일 픽셀 레이어를 읽지 못했습니다')
      return layer.cels
    }
    const before = await readCels()
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const grid = page.getByRole('group', { name: '조각 격자' })
    const flip = button('좌우 뒤집기')
    await button('돌섬').click()
    await expect(page.locator('.ws-tab').first()).toBeVisible()
    await openStage(page, /^마무리/)
    await expect(grid.getByRole('button')).toHaveCount(48)
    const origin = await grid.boundingBox()
    await grid.getByRole('button', { name: '조각 4', exact: true }).click()
    await grid.getByRole('button', { name: '조각 6', exact: true }).click()
    expect(await grid.boundingBox()).toEqual(origin)
    await flip.click()
    await button('적용').click()
    await expect.poll(async () => (await readCels()).t5.image.hash).not.toBe(before.t5.image.hash)
    await button('아래 기본').click()
    await expect(flip).toBeDisabled()
    expect(await grid.boundingBox()).toEqual(origin)
    await button('라이브러리').click()
    await button('돌섬').click()
    await expect(page.locator('.ws-tab').first()).toBeVisible()
    await openStage(page, /^마무리/)

    const after = await readCels()
    expect(Object.keys(after).filter((id) => after[id].image.hash !== before[id].image.hash)).toEqual(['t5'])
    const source = decodePng(await asset.blobs.get(before.t5.image))
    const flipped = decodePng(await asset.blobs.get(after.t5.image))
    const lower = decodePng(await asset.blobs.get(after.t47.image))
    expect(pixelAt(source, 1, 0)).not.toBe(pixelAt(source, 14, 0))
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      expect(pixelAt(flipped, x, y)).toBe(pixelAt(source, 15 - x, y))
    }
    expect(lower.data).toEqual(decodePng(await asset.blobs.get(before.t47.image)).data)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 T01a · 옛 이끼 낀 돌벽돌을 한 칸 격자로 다시 그려 버리고 다시 실행해 확정', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '재질 견본을 변환할 Python이 필요합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('재질 견본 시험', onboarding)
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await openAsset(fixture.library, '1abf9dfa-b2bb-4988-a095-7f17cd89d23d')
    const design = new StageStore<PixelDocument>(asset, '01-design')
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const before = await design.readVersion(1)
    const request = await readTileRequest(asset)
    if (request?.settings.kind !== 'material') throw new Error('재질이 아닙니다')
    const { tileSize, variants } = request.settings.material
    const tile = blankImage(tileSize * variants, tileSize)
    const colors = request.defaults.palette ?? ['#606060', '#a0a0a0', '#808080']
    for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) {
      const at = x % tileSize
      const edge = Math.min(at, y, tileSize - 1 - at, tileSize - 1 - y) < 2
      setPixel(tile, x, y, colors[edge ? 0 : y < tileSize / 3 ? 1 : 2])
    }
    const folder = resolve(fixture.userData, '..')
    const file = join(folder, 'one-cell.png')
    await writeFile(file, encodePng(tile))
    const fake = await prepareFakeAi(folder)
    await fake.setPlan({ designFiles: [file, file, file] })
    await writeTestSettings(fixture.userData, { defaultTool: 'codex', agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON })
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    const page = await app.firstWindow()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('이끼 낀 돌벽돌').click()
    // The old design is drawn large: it is not shrunk, and there is no swatch size to choose.
    await openStage(page, /^픽셀/)
    await expect(page.locator('.pixel-grid-options')).toHaveCount(0)
    await button('실행').click()
    await expect(page.getByText(/디자인에서 한 칸 격자로 다시 그려 주세요/).first()).toBeVisible({ timeout: 30_000 })
    expect(await pixel.hasDraft()).toBe(false)

    await openStage(page, /^디자인/)
    const known = (await readStage({ root: fixture.library.root, assetId: asset.meta.assetId, stageId: '01-design' })).design!.candidates.length
    await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
    await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
    const dialog = page.getByRole('dialog', { name: '작업 값·실행' })
    await dialog.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('한 칸 격자로 다시 그려 주세요')
    await dialog.getByRole('button', { name: 'Codex에 다시 요청' }).click()
    await dialog.getByRole('button', { name: '닫기' }).click()
    await button(`시안 ${known + 1}`).click({ timeout: 30_000 })
    await button(`시안 ${known + 1}로 확정`).click()
    await expect.poll(async () => (await design.latestVersion())?.version).toBe(2)

    await toStageScreen(page, '픽셀')
    const convert = async () => {
      await button('실행').click()
      await expect(button('받기')).toBeEnabled({ timeout: 30_000 })
    }
    await convert()
    await button('버리기').click()
    await expect(button('받기')).toHaveCount(0)
    expect(await pixel.hasDraft()).toBe(false)
    await convert()
    await button('받기').click()
    const confirm = page.locator('.confirm-card').getByRole('button', { name: /^1판으로 확정/ })
    await expect(confirm).toBeEnabled()
    await confirm.click()
    await expect.poll(async () => (await pixel.latestVersion())?.version).toBe(1)
    const saved = await pixel.readVersion(1)
    expect(saved.document).toMatchObject({ width: tile.width, height: tile.height })
    const drawn = await design.readVersion(2)
    expect(saved.inputs).toContainEqual(expect.objectContaining({ stageId: '01-design', version: 2, hash: drawn.documentHash }))
    expect((await design.readVersion(1)).documentHash).toBe(before.documentHash)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 T01b · 확정 재질만 골라 타일셋에 넣고 원래 재질 판 유지', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '재질 마무리에 Python이 필요합니다')
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일 재질 참조 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = fixture.library
    const material = async (name: string, tileSize: number) => {
      const { asset } = await createKindAsset({
        root: lib.root, name, request: name, gameId: null,
        settings: { kind: 'material', material: { tileSize, view: 'top-down', repeat: 'both', variants: 1 } }
      })
      const picture = async (color: string) => {
        const image = blankImage(tileSize, tileSize)
        for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) setPixel(image, x, y, color)
        return pixelDocument(tileSize, tileSize, [color], await asset.blobs.put(encodePng(image), 'png'))
      }
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(await picture('#a6a091'), 'human')
      const version = await touch.commitVersion('human')
      const input = { assetId: asset.meta.assetId, stageId: '04-touch', version: 1, hash: version.documentHash }
      const store = new StageStore<PixelDocument>(asset, '05-material')
      const publish = async (color: string) => {
        const doc = await picture(color)
        doc.finish = { kind: 'material', route: 'drafts', swatch: null }
        await store.replaceDraft(doc, 'human', { inputs: [input], startedFrom: input },
          await store.hasDraft() ? await store.readDraft() : null)
        await store.commitVersion('human')
      }
      return { asset, store, publish }
    }
    const selected = await material('이끼 바닥', 16)
    const incompatible = await material('큰 돌바닥', 32)
    await incompatible.publish('#a6a091')
    const fake = await prepareFakeAi(resolve(fixture.userData, '..'))
    await fake.setPlan({ loginRequired: true })
    await mkdir(fixture.userData)
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON }))
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    const page = await app.firstWindow()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const form = page.locator('.new-screen')
    const upper = form.getByRole('combobox', { name: '위 재질', exact: true })
    const newTileset = async () => {
      await openNewAsset(page)
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await openPart(page, 'view')
      await form.locator('.new-stage-panel').getByRole('button', { name: /^탑다운/ }).click()
      await pickIn(page, 'layout', '47장 · 여덟 이웃')
      await openPart(page, 'upper')
    }
    await newTileset()
    await expect(upper.getByRole('option', { name: /이끼 바닥/ })).toHaveCount(0)
    await expect(upper.getByRole('option', { name: /큰 돌바닥/ })).toHaveCount(0)
    await expect(upper.locator('option')).toHaveCount(1)
    await button('그만두기').click()
    await button('이끼 바닥').click()
    await toStageScreen(page, '마무리')
    await expect(button('실행'), await page.locator('.stage-side').innerText()).toBeEnabled({ timeout: 5000 })
    await button('실행').click()
    await expect(button('받기')).toBeEnabled({ timeout: 12_000 })
    await button('받기').click()
    const confirmation = page.locator('.confirm-card')
    const confirm = confirmation.getByRole('button', { name: /^1판으로 확정/ })
    await expect(confirm, await confirmation.innerText()).toBeEnabled()
    await confirm.click()
    await expect.poll(async () => (await selected.store.latestVersion())?.version).toBe(1)
    const water = await material('짙은 물', 16)
    await water.publish('#365e79')
    await button('라이브러리').click()

    await newTileset()
    await upper.selectOption({ label: '이끼 바닥 · 1판' })
    await form.locator('#new-request').fill('이끼 바닥과 물')
    await form.locator('#new-name').fill('이끼 섬')
    await openPart(page, 'lower')
    await form.getByRole('combobox', { name: '아래 재질', exact: true }).selectOption({ label: '짙은 물 · 1판' })
    await selected.publish('#827b73')
    await form.getByRole('button', { name: /^에셋 만들기/ }).click()
    await toStageScreen(page, '디자인')
    const card = page.locator('section.kind-card', { hasText: '다른 에셋의 입력' })
    await expect(card).toContainText('1판 사용 중 · 최신 2판')
    await card.getByRole('button', { name: '그대로 쓰기', exact: true }).click()
    await button('라이브러리').click()
    const row = page.locator('tr.asset-row', { hasText: '이끼 섬' })
    await row.getByRole('button', { name: '이끼 섬', exact: true }).click()
    await toStageScreen(page, '디자인')
    await expect(card).toContainText('1판 사용 중 · 최신 2판')
    const ids = await readdir(libraryPaths.assets(lib.root))
    const saved = (await Promise.all(ids.map((id) => openAsset(lib, id))))
      .find(({ meta }) => meta.name === '이끼 섬')
    if (!saved) throw new Error('만든 타일셋을 읽지 못했습니다')
    expect(await readAssetInputs(saved)).toContainEqual(expect.objectContaining({
      version: expect.objectContaining({ assetId: selected.asset.meta.assetId, stageId: '05-material', version: 1 })
    }))
    expect((await readTileRequest(saved))?.settings).toMatchObject({
      kind: 'tileset', tileset: { upper: { source: 'asset', assetId: selected.asset.meta.assetId } }
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
