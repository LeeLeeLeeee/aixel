import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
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
    await form.getByLabel('위 재질 (땅)').selectOption({ label: '돌바닥 · 1판' })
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
    await page.getByRole('button', { name: '왼쪽', exact: true }).click()
    await preview.scrollIntoViewIfNeeded()
    await shot('5-material-repeat')
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('tileset sheet: picking a tile keeps the layout and the lower fill is not turned', async () => {
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-sheet-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '타일 시험')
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
    await touch.commitVersion('human')
    const ids = Array.from({ length: 48 }, (_, i) => `t${i}`)
    const cels = Object.fromEntries(await Promise.all(ids.map(async (id, i) => [id, { image: await tile(i), x: 0, y: 0, z: 0 }] as const)))
    const doc = {
      ...pixelDocument(16, 16, colors), frames: ids.map((id) => ({ id, durationMs: 100 })),
      layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel' as const, cels }],
      finish: { kind: 'tileset' as const, tiles: ids.slice(0, 47), lower: ids[47], variants: { upper: [], lower: [] }, weights: null, harmonized: null }
    }
    await new StageStore(asset, '05-tileset').replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, null)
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
    await expect(card).toContainText('돌리거나 뒤집을 타일을 시트에서 골라 주세요.')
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
    await expect(card).toContainText('아래 바탕과 변형은 돌리거나 뒤집지 않습니다.')
    expect(await offset()).toBe(before)
    await shot('8-tileset-sheet-lower')
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})
