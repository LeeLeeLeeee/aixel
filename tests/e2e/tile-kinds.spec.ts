import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'
import { swatchLayerBlob } from '../../src/core/kinds/tileRun'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareFakeAi, prepareTaskFixture, writeClassicSettings } from './taskFixture'
import { toStageScreen } from './stageScreen'
import { openNewAsset } from './newAsset'

test('tile settings and the pinned material version', async () => {
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-tiles-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '타일 시험')
    const material = await createKindAsset({
      root: lib.root, name: '돌바닥', request: '밝은 회색 돌바닥', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    })
    const store = new StageStore(material.asset, '05-material')
    const publish = async (color: string) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, color)
      const doc = pixelDocument(16, 16, [color], await material.asset.blobs.put(encodePng(image), 'png'))
      doc.finish = { kind: 'material', route: 'drafts', swatch: null }
      const previous = await store.hasDraft() ? await store.readDraft() : null
      await store.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, previous)
      await store.commitVersion('human')
    }
    await publish('#a6a091')
    await writeClassicSettings(join(folder, 'user-data'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(folder, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    await openNewAsset(page)
    const form = page.locator('.new-screen')
    await form.getByRole('button', { name: '재질', exact: true }).click()
    await expect(form.getByLabel('반복 방향')).toBeVisible()
    // M15c: 한 칸 크기 is picked from common sizes; the game's default comes first.
    const size = form.getByRole('group', { name: '한 칸 크기' })
    await size.getByRole('button', { name: '32px', exact: true }).click()
    await expect(size).toContainText('한 칸 32×32px')
    await size.getByRole('button', { name: /^게임 기본/ }).click()
    await expect(size).toContainText('한 칸 16×16px')
    await form.getByLabel('반복 방향').scrollIntoViewIfNeeded()
    await shot('1-material')
    await form.getByRole('button', { name: '벽 세트', exact: true }).click()
    await expect(form.getByLabel('견본 방의 캐릭터')).toBeVisible()
    await form.getByLabel('견본 방의 캐릭터').scrollIntoViewIfNeeded()
    await shot('2-wall')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    await form.locator('#new-request').fill('돌바닥이 진흙을 둘러싼 섬')
    // U7: the name is under 「더 정하기」.
    await form.locator('.new-more > summary').click()
    await form.locator('#new-name').fill('돌섬')
    await form.getByLabel('시점', { exact: true }).selectOption('top-down')
    await form.getByLabel('타일 구성').selectOption('16')
    await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption({ label: '돌바닥 · 1판' })
    await form.getByLabel('아래 재질 설명').fill('짙은 진흙')
    await form.getByLabel('아래 재질 설명').scrollIntoViewIfNeeded()
    await shot('3-tileset')
    await publish('#827b73')
    // The 01 run goes to Codex alone: the default 「Codex와 agy 둘 다」 would also start the installed agy.
    await page.locator('#new-tool').selectOption('codex')
    await form.getByRole('button', { name: '에셋 만들기 · Codex', exact: true }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('디자인')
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
    await writeClassicSettings(join(folder, 'user-data'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(folder, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    await page.getByRole('button', { name: '돌섬', exact: true }).click()
    const card = page.locator('section.kind-card', { hasText: '타일셋 조립' })
    const add = card.getByRole('button', { name: '위 변형 더하기' })
    await expect(card).toContainText('고른 타일 없음')
    await expect(card.getByRole('button', { name: '좌우 뒤집기' })).toBeDisabled()
    await expect(card).toContainText('경계 타일 먼저')
    // Measured from the card's top: clicking may scroll the side panel, the card's inside must not move.
    const offset = async () => ((await add.boundingBox())?.y ?? 0) - ((await card.boundingBox())?.y ?? 0)
    const before = await offset()
    await card.getByRole('button', { name: '바꾼 타일 적용' }).scrollIntoViewIfNeeded()
    await shot('6-tileset-sheet-none')
    await card.getByRole('button', { name: '타일 5', exact: true }).click()
    await expect(card).toContainText('타일 5 고름')
    await expect(card.getByRole('button', { name: '좌우 뒤집기' })).toBeEnabled()
    expect(await offset()).toBe(before)
    await card.getByRole('button', { name: '바꾼 타일 적용' }).scrollIntoViewIfNeeded()
    await shot('7-tileset-sheet-tile')
    await card.getByRole('button', { name: '아래 바탕', exact: true }).click()
    await expect(card.getByRole('button', { name: '좌우 뒤집기' })).toBeDisabled()
    await expect(card).toContainText('아래 바탕 고름')
    await expect(card).toContainText('경계 타일만')
    expect(await offset()).toBe(before)
    await shot('8-tileset-sheet-lower')

    const variant = (number: number) => card.getByRole('button', { name: `위 변형 ${number}`, exact: true })
    const remove = card.getByRole('button', { name: '위 변형 지우기', exact: true })
    await add.click()
    await expect(variant(1)).toBeVisible()
    await add.click()
    await expect(variant(2)).toBeVisible()
    expect(await offset()).toBe(before)
    await variant(2).click()
    await expect(card.getByText('지울 변형 · 위 변형 2', { exact: true })).toBeVisible()
    expect(await offset()).toBe(before)
    await remove.click()
    await expect(variant(2)).toHaveCount(0)
    await expect(variant(1)).toBeVisible()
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
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath: process.env.AIXEL_TEST_PYTHON }))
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
    const card = page.locator('section.kind-card', { hasText: '타일셋 조립' })
    const flip = card.getByRole('button', { name: '좌우 뒤집기', exact: true })
    const position = async () => {
      const [control, panel] = await Promise.all([flip.boundingBox(), card.boundingBox()])
      if (!control || !panel) throw new Error('타일 조작 위치를 읽지 못했습니다')
      return { x: control.x - panel.x, y: control.y - panel.y }
    }
    await button('돌섬').click()
    await toStageScreen(page, '마무리')
    await expect(flip).toBeDisabled()
    const origin = await position()
    await button('타일 3').click()
    await button('타일 5').click()
    await expect(card).toContainText('타일 5 고름')
    await expect.poll(position).toEqual(origin)
    await flip.click()
    await expect(card.getByRole('img', { name: '바꾼 타일' })).toBeVisible()
    await button('바꾼 타일 적용').click()
    await expect.poll(async () => (await readCels()).t5.image.hash).not.toBe(before.t5.image.hash)
    await button('아래 바탕').click()
    await expect(flip).toBeDisabled()
    await expect(card).toContainText('경계 타일만')
    await expect.poll(position).toEqual(origin)
    await button('라이브러리').click()
    await button('돌섬').click()
    await toStageScreen(page, '마무리')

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

test('W74 T01a · 이끼 낀 돌벽돌의 견본 크기를 바꿔 버리고 다시 실행해 확정', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '재질 견본을 변환할 Python이 필요합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('재질 견본 시험', resolve('../_lead/w69/kit/온보딩'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await openAsset(fixture.library, '1abf9dfa-b2bb-4988-a095-7f17cd89d23d')
    const design = new StageStore<PixelDocument>(asset, '01-design')
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const source = await design.readVersion(1)
    await mkdir(fixture.userData)
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath: process.env.AIXEL_TEST_PYTHON }))
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('이끼 낀 돌벽돌').click()
    await toStageScreen(page, '픽셀')
    const size = page.locator('.pixel-grid-options')
    const convert = async (swatch: string) => {
      const chip = size.getByRole('button', { name: swatch, exact: true })
      await chip.click()
      await expect(chip).toHaveAttribute('aria-pressed', 'true')
      await button('실행').click()
      await expect(button('받기')).toBeEnabled({ timeout: 30_000 })
    }
    await convert('64×64')
    await button('버리기').click()
    await expect(button('받기')).toHaveCount(0)
    expect(await pixel.hasDraft()).toBe(false)
    await convert('재질 견본 32×32')
    await button('받기').click()
    const confirm = page.locator('.confirm-card').getByRole('button', { name: /^1판으로 확정/ })
    await expect(confirm).toBeEnabled()
    await confirm.click()
    await expect.poll(async () => (await pixel.latestVersion())?.version).toBe(1)
    const saved = await pixel.readVersion(1)
    const swatch = swatchLayerBlob(saved.document)
    if (!swatch) throw new Error('확정한 재질 견본을 읽지 못했습니다')
    expect(decodePng(await asset.blobs.get(swatch))).toMatchObject({ width: 32, height: 32 })
    expect(saved.inputs).toContainEqual(expect.objectContaining({ stageId: '01-design', version: 1, hash: source.documentHash }))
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
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON }))
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    const page = await app.firstWindow()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const form = page.locator('.new-screen')
    const upper = form.getByRole('combobox', { name: '위 재질', exact: true })
    const newTileset = async () => {
      await openNewAsset(page)
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await form.getByLabel('시점', { exact: true }).selectOption('top-down')
      await form.getByLabel('타일 구성').selectOption('16')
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
    await button('라이브러리').click()

    await newTileset()
    await upper.selectOption({ label: '이끼 바닥 · 1판' })
    await form.locator('#new-request').fill('이끼 바닥과 물')
    await form.locator('.new-more > summary').click()
    await form.locator('#new-name').fill('이끼 섬')
    await form.getByLabel('아래 재질 설명').fill('짙은 물')
    await selected.publish('#827b73')
    await form.locator('#new-tool').selectOption('codex')
    await form.getByRole('button', { name: '에셋 만들기 · Codex', exact: true }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('디자인')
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
