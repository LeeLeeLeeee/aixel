// W84 써 보기 고침 · aixel 덮개 흐름 (가): 「말로 설명」 위 재질 + 빈 곳은 재질부터 만들고(디자인 시안 실행 없이 덮개를
// 그리지 않음), 재질 마무리를 확정하면 「덮개 타일셋 만들기」로 맵 칠하기에 들어감 · 16조각 요청 글은 새 에셋 요청 글에서,
// 빈 곳은 체커 · 마무리 「결과 확인」은 조각 시트를 체커 위에.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { listAssetIds } from '../../src/core/library'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage as readStage } from '../../src/core/stages'
import { askEdge } from '../../src/core/stages/edgePieces'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { emptyTestMap } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { TilesetSettings, TileView } from '../../src/shared/tileKinds'
import { frameFaults } from './frameFaults'
import { openNewAsset } from './newAsset'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { lnFixture } from './w74LnFixture'
import { currentStage, openStage } from './w82Tabs'

const shots = process.env.AIXEL_E2E_SHOTS
const python = process.env.AIXEL_TEST_PYTHON

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: join(shots, `${name}.png`) })
}

function texture(base: [number, number, number], seed: number, size = 16): Buffer {
  const image = blankImage(size, size)
  let state = seed
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    state = (state * 1103515245 + 12345) % 2147483648
    const k = state % 3 === 0 ? 24 : state % 3 === 1 ? -16 : 0
    setPixel(image, x, y, `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`)
  }
  return encodePng(image)
}

/** Confirms `asset`'s 05 마무리 with `png` (the material's own runs are not what this test is about). */
async function confirmMaterial(asset: AssetHandle, png: Buffer): Promise<AssetInputChoice> {
  const { assetId } = asset.meta
  const image = decodePng(png)
  const colours = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) colours.add(c) }
  const doc = pixelDocument(image.width, image.height, [...colours], await asset.blobs.put(encodePng(image), 'png'))
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  await stage.createDraft(doc, 'human')
  const version = await stage.commitVersion('human')
  return { slot: 'upper', assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

const CASES: { view: TileView; label: string; words: string; request: string }[] = [
  { view: 'top-down', label: '탑다운', words: '푸른 물', request: '물결 가장자리, 바깥은 투명' },
  { view: 'side', label: '옆모습', words: '흰 구름', request: '뭉게구름 가장자리' }
]

test('W84 덮개 (가): 말로 설명 + 빈 곳 → 재질부터 → 마무리 확정 → 「덮개 타일셋 만들기」 → 맵 칠하기 · 16조각 요청 글과 체커', async () => {
  test.setTimeout(240_000)
  const fixture = await lnFixture('말로 설명 덮개')
  const { root } = fixture.library
  await fixture.settings({ defaultTool: 'codex', pythonPath: python })
  const candidate = join(fixture.dir, 'candidate.png')
  await writeFile(candidate, texture([0x40, 0x80, 0xd0], 5, 64))
  await fixture.ai.setPlan({ designFiles: [candidate, candidate, candidate] })
  try {
    // ── 새 에셋: 타일셋 · 16장 · 아래쪽 빈 곳 · 위 재질 말로 설명 → 「재질부터 만들기」 ──
    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (const [i, { view, words, request }] of CASES.entries()) {
        if (i) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await openNewAsset(page)
        const form = page.locator('.new-screen')
        await form.getByRole('button', { name: '타일셋', exact: true }).click()
        await form.getByRole('button', { name: '16px', exact: true }).click()
        await form.getByLabel('타일 구성').selectOption('16')
        await form.getByLabel('시점', { exact: true }).selectOption(view)
        await form.getByLabel('아래쪽', { exact: true }).selectOption('empty')
        await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
        await form.getByLabel('위 재질 설명').fill(words)
        await form.locator('#new-request').fill(request)
        await expect(form).toContainText('말로 설명한 위 재질 · 재질부터 만들고 확정 뒤 덮개')
        await form.locator('.new-more > summary').click()
        await form.locator('#new-tool').selectOption('codex')
        const make = form.getByRole('button', { name: /^재질부터 만들기/ })
        await expect(make).toHaveText('재질부터 만들기 · Codex')
        await expect(form).toContainText('위 재질부터 시안 3장 · 확정 뒤 덮개')
        await shot(page, `cover-form-${view}`)
        await make.click()
        // The material's design run (Codex) — no tileset yet, so no 16조각 design run fills the 빈 곳.
        await expect(page.locator('.ws-tabs .ws-tab-name').first()).toBeVisible()
        await expect.poll(async () => (await fixture.calls()).length, { timeout: 30_000 }).toBe(i + 1)
        expect(await frameFaults(page)).toEqual([])
      }
    })
    const assets = await Promise.all((await listAssetIds(fixture.library)).map((id) => openAsset(fixture.library, id)))
    const requests = await Promise.all(assets.map(async (asset) => ({ asset, request: await readTileRequest(asset) })))
    // Two materials, no tileset: each of the cover's words, its view and the tile size.
    expect(requests.map(({ request }) => request?.settings.kind)).toEqual(['material', 'material'])
    for (const { view, words } of CASES) {
      const made = requests.find(({ request }) => request?.request === words)!
      expect(made.request!.settings).toEqual({ kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } })
      await expect.poll(async () => (await readStage({ root, assetId: made.asset.meta.assetId, stageId: '01-design' })).design?.candidates.length ?? 0,
        { timeout: 30_000 }).toBeGreaterThan(0)
      await confirmMaterial(made.asset, texture(view === 'side' ? [0xf0, 0xf0, 0xf8] : [0x40, 0x80, 0xd0], 9))
    }

    // ── 재질 마무리 확정 뒤: 「덮개 타일셋 만들기」 → 덮개의 맵 칠하기, 16조각 요청 글 · 빈 곳 체커 ──
    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (const [i, { view, words, request }] of CASES.entries()) {
        if (i) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await page.getByRole('button', { name: words, exact: true }).click()
        await expect(page.locator('.ws-tabs .ws-tab-name').first()).toBeVisible()
        await shot(page, `cover-material-open-${view}`)
        await openStage(page, '마무리')
        const next = page.locator('button.ws-next')
        await expect(next).toHaveText('덮개 타일셋 만들기')
        await expect(page.locator('.ws-note')).toContainText('빈 곳 덮개 대기')
        await shot(page, `cover-material-${view}`)
        await next.click()
        await expect(currentStage(page)).toHaveText('맵 칠하기', { timeout: 30_000 })
        await expect(page.locator('.tm-drawing[data-underlay="checker"]')).toBeVisible()
        // 조사: 「지우면 빈 곳으로」 (예전 「빈 곳로」).
        await expect(page.locator('.tm-right')).toContainText('지우면 빈 곳으로')
        await shot(page, `cover-map-${view}`)
        await openStage(page, '16조각')
        await expect(page.getByRole('textbox', { name: '요청 글' })).toHaveValue(request)
        await expect(page.locator('.ep-side .ep-swatch.tm-under-checker')).toHaveCount(1)
        await expect(page.locator('.ep-side').filter({ hasText: '빈 곳' })).toContainText('투명')
        await expect(page.locator('.tm-drawing[data-underlay="checker"]')).toBeVisible()
        await expect(page.locator('button.ws-next')).toHaveText('AI에게 맡기기')
        await shot(page, `cover-request-${view}`)
        expect(await frameFaults(page)).toEqual([])
      }
    })
    // The covers: the confirmed material over 「빈 곳」, named and asked as typed; the plans are used up.
    const after = await Promise.all((await listAssetIds(fixture.library)).map(async (id) => {
      const asset = await openAsset(fixture.library, id)
      return { asset, request: await readTileRequest(asset) }
    }))
    const covers = after.filter(({ request }) => request?.settings.kind === 'tileset')
    expect(covers).toHaveLength(2)
    for (const { view, words, request } of CASES) {
      const material = after.find(({ request: r }) => r?.request === words)!
      const made = covers.find(({ request: r }) => r?.request === request)!
      expect(made.request!.settings).toEqual({ kind: 'tileset', tileset: {
        tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: material.asset.meta.assetId }, lower: { source: 'empty' } } })
      // 물 · 구름 end in a final consonant: 「…과 빈 곳 16장」 (joinedTilesetWords).
      expect(made.asset.meta.name).toBe(`${words}과 빈 곳 16장`)
    }
    // Only the two material design runs called the AI.
    expect((await fixture.calls()).length).toBe(2)
  } finally {
    await fixture.dispose()
  }
})

for (const { view, label } of CASES) {
  test(`W84 덮개 마무리 「결과 확인」 · ${label}: 첫 조각이 투명해도 조각 시트를 체커 위에`, async () => {
    test.skip(!python, '검사와 받기에 Python이 필요합니다')
    test.setTimeout(360_000)
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture(`덮개 결과 확인 ${view}`)
    let app: ElectronApplication | undefined
    try {
      const { root } = fixture.library
      const { asset: materialAsset } = await createKindAsset({ root, name: '모래', request: '모래', gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } } })
      const upper = await confirmMaterial(materialAsset, texture([0xff, 0xce, 0x73], 3))
      const settings: TilesetSettings = { tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } }
      const { asset } = await createKindAsset({ root, name: '모래 덮개', request: '모래 덮개', gameId: null, assetInputs: [upper],
        settings: { kind: 'tileset', tileset: settings } })
      const map = emptyTestMap()
      const cells = map.cells.split('')
      for (let x = 2; x < 14; x++) for (let y = 3; y < 7; y++) cells[y * 16 + x] = '1'
      await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      await readStage(target)
      // The app's island answered back as the AI draws it (4×): no 띠 안 빈 픽셀, so it is received as it is.
      const { base } = await askEdge(target, 2, '모래 덮개')
      const island = decodePng(Buffer.from((await readStage(target)).design!.candidates.find(({ id }) => id === base)!.preview!.split(',')[1], 'base64'))
      const big = blankImage(island.width * 4, island.height * 4)
      for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
        const from = (Math.floor(y / 4) * island.width + Math.floor(x / 4)) * 4
        big.data.set(island.data.subarray(from, from + 4), (y * big.width + x) * 4)
      }
      const pictures = dirname(fixture.userData)
      const drawn = join(pictures, 'island.png')
      await writeFile(drawn, encodePng(big))
      const fake = await prepareFakeAi(pictures)
      await fake.setPlan({ style: { design: { png: drawn, waitMs: 300 } } })
      await mkdir(fixture.userData, { recursive: true })
      await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath: python }))
      app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env, QUIET_WINDOW: '1' } })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name: '모래 덮개', exact: true }).click()
      await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
      const state = page.locator('.ws-state')
      const next = page.locator('button.ws-next')
      await openStage(page, '16조각')
      await expect(next).toHaveText('AI에게 맡기기')
      await next.click()
      await expect(state).toHaveText('결과 · 받기 전', { timeout: 90_000 })
      await next.click()
      await expect(currentStage(page)).toHaveText('손질', { timeout: 120_000 })

      // ── 마무리 실행 → 결과 확인: 조각 16장이 시트로, 체커 위에 (예전: 첫 조각 32×32 한 장 · 빈 화면) ──
      // 손질은 고칠 것 없이 확정, 그다음 마무리 실행.
      await page.locator('button.ws-next').filter({ hasText: /확정/ }).click()
      await expect(state).toHaveText('확정함', { timeout: 30_000 })
      await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
      await expect(currentStage(page)).toHaveText('마무리')
      await page.getByRole('button', { name: '실행', exact: true }).click()
      await expect(state).toHaveText('결과 확인', { timeout: 120_000 })
      const result = page.getByRole('img', { name: '후보 그림' })
      await expect(result).toHaveClass(/tw-result-sheet/)
      const seen = await result.evaluate(async (img: HTMLImageElement) => {
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        let opaque = 0
        for (let i = 3; i < data.length; i += 4) if (data[i]) opaque++
        return { width: img.naturalWidth, height: img.naturalHeight, shown: img.getBoundingClientRect().width, opaque, background: getComputedStyle(img).backgroundImage }
      })
      expect(seen.width).toBe(64)
      expect(seen.height).toBe(view === 'quarter' ? 32 : 64)
      expect(seen.opaque).toBeGreaterThan(0)
      expect(seen.shown).toBeGreaterThan(seen.width * 2)
      expect(seen.background).toContain('conic-gradient')
      await expect(page.locator('.ws-info')).toContainText('64×64 · ')
      await shot(page, `cover-finish-result-${view}`)
      expect(await frameFaults(page)).toEqual([])
    } finally {
      await app?.close()
      await fixture.dispose()
    }
  })
}
