// W84 써 보기 고침 · aixel 덮개 흐름 (가): 「말로 설명」 위 재질 + 빈 곳은 재질부터 만들고(디자인 시안 실행 없이 덮개를
// 그리지 않음), 재질 마무리를 확정하면 「덮개 타일셋 만들기」로 맵 칠하기에 들어감 · 16조각 요청 글은 새 에셋 요청 글에서,
// 빈 곳은 체커 · 마무리 「결과 확인」은 조각 시트를 체커 위에.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { listAssetIds } from '../../src/core/library'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset, readCoverPlan, readTileRequest } from '../../src/core/stages/kinds'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage as readStage } from '../../src/core/stages'
import { askEdge, readEdgeAsk } from '../../src/core/stages/edgePieces'
import { readEdgeShape, removeEdgeShape } from '../../src/core/kinds/tileEdgeShape'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { EDGE_ASK_FILE } from '../../src/shared/tileEdgeAsk'
import { EDGE_SHAPE_FILE, EDGE_SIDE_DEFAULTS } from '../../src/shared/tileEdgeShape'
import { emptyTestMap } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import { MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, type TilesetSettings, type TileView } from '../../src/shared/tileKinds'
import type { RunStartRequest } from '../../src/shared/runs'
import { frameFaults } from './frameFaults'
import { inPanel, openNewAsset, openPart, pickIn, pickTool } from './newAsset'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { lnFixture } from './w74LnFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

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

/** One colour with a few lighter dots: no dark lines, so no cell of it is protected as grout (mortar) at 마무리. */
function flat(base: [number, number, number], size = 16): Buffer {
  const image = blankImage(size, size)
  const hex = (k: number) => `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(image, x, y, hex((x * 7 + y * 3) % 11 === 0 ? 40 : 0))
  return encodePng(image)
}

/** Confirms `png` as `asset`'s `stageId` (the material's own runs before it are not what this test is about). */
async function draftMaterial(asset: AssetHandle, png: Buffer, stageId = MATERIAL_FINISH_STAGE): Promise<StageStore<PixelDocument>> {
  const image = decodePng(png)
  const colours = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) colours.add(c) }
  const doc = pixelDocument(image.width, image.height, [...colours], await asset.blobs.put(encodePng(image), 'png'))
  if (stageId === MATERIAL_FINISH_STAGE) doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'human')
  return stage
}

/** Confirms `asset`'s 05 마무리 with `png`. */
async function confirmMaterial(asset: AssetHandle, png: Buffer): Promise<AssetInputChoice> {
  const { assetId } = asset.meta
  const version = await (await draftMaterial(asset, png)).commitVersion('human')
  return { slot: 'upper', assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

const CASES: { view: TileView; label: string; words: string; request: string }[] = [
  { view: 'top-down', label: '탑다운', words: '푸른 물', request: '물결 가장자리, 바깥은 투명' },
  { view: 'side', label: '옆모습', words: '흰 구름', request: '뭉게구름 가장자리' }
]
/** W84 rfcover: the cover flow in quarter view too. */
const FLOW_CASES = [...CASES, { view: 'quarter' as const, label: '쿼터뷰', words: '초록 풀', request: '풀밭 가장자리' }]

test('라이브러리와 새 에셋의 재질 목록은 합성 PNG를 쓰거나 기존 파일 시각을 바꾸지 않는다', async () => {
  const fixture = await lnFixture('재질 목록 읽기')
  const { root } = fixture.library
  try {
    const materials: AssetHandle[] = []
    for (const { view, words } of FLOW_CASES) {
      const { asset } = await createKindAsset({ root, name: words, request: words, gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } } })
      const stage = await draftMaterial(asset, flat([80, 120, 192]))
      // 한 재질은 합성 PNG가 원본과 같고, 다른 두 개는 한 칸 옮겨 원본과 다르다.
      if (view !== 'side') {
        const draft = await stage.readDraft()
        const doc = structuredClone(draft.document)
        const layer = doc.layers[0]
        if (!('cels' in layer)) throw new Error('픽셀 레이어가 필요합니다.')
        layer.cels.f1.x = 1
        await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, draft)
      }
      await stage.commitVersion('human')
      materials.push(asset)
    }
    const files = () => Promise.all(materials.map(async ({ blobs }) => Promise.all(
      (await readdir(blobs.dir)).sort().map(async (name) => ({ name, mtime: (await stat(join(blobs.dir, name))).mtimeMs }))
    )))
    const before = await files()
    await fixture.run(async (page) => {
      await expect(page.locator('.lib-main')).toBeVisible()
      const listed = await page.evaluate((root) => window.aixelStageSetup.listAssetOutputs(root), root)
      expect(listed.ok && listed.outputs.filter(({ output }) => output?.shape === 'picture')).toHaveLength(3)
      expect.soft(await files()).toEqual(before)
      await openNewAsset(page)
      const form = page.locator('.new-screen')
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await openPart(page, 'tile')
      await form.locator('.new-stage-panel').getByRole('button', { name: /16px$/ }).click()
      await openPart(page, 'upper')
      const upper = form.getByRole('combobox', { name: '위 재질', exact: true })
      for (const { words } of FLOW_CASES) await expect(upper).toContainText(words)
      expect(await files()).toEqual(before)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W84 덮개 (가): 말로 설명 + 빈 곳 → 재질부터 → 마무리 확정 → 「덮개 타일셋 만들기」 → 맵 칠하기 · 16조각 요청 글과 체커', async () => {
  test.setTimeout(360_000)
  const fixture = await lnFixture('말로 설명 덮개')
  let moved: typeof fixture | undefined
  const { root } = fixture.library
  await fixture.settings({ defaultTool: 'codex', pythonPath: python })
  const candidate = join(fixture.dir, 'candidate.png')
  await writeFile(candidate, texture([0x40, 0x80, 0xd0], 5, 64))
  await fixture.ai.setPlan({ designFiles: [candidate, candidate, candidate] })
  try {
    // ── 새 에셋: 타일셋 · 16장 · 아래쪽 빈 곳 · 위 재질 말로 설명 → 「재질부터 만들기」 ──
    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (const [i, { view, words, request }] of FLOW_CASES.entries()) {
        if (i) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await openNewAsset(page)
        const form = page.locator('.new-screen')
        await form.getByRole('button', { name: '타일셋', exact: true }).click()
        await openPart(page, 'tile')
        await form.locator('.new-stage-panel').getByRole('button', { name: /16px$/ }).click()
        // W84 rfcover: 47장 picked over 재질, then 「빈 곳」: the cover is 16장, 47장 cannot be picked, and the line says why.
        await pickIn(page, 'lower', '재질')
        await pickIn(page, 'layout', '47장 · 여덟 이웃')
        await expect(form).not.toContainText('빈 곳 덮개는 16장만')
        await openPart(page, 'view')
        await form.locator('.new-stage-panel').getByRole('button', { name: new RegExp(`^${FLOW_CASES[i].label}`) }).click()
        await pickIn(page, 'lower', '빈 곳')
        await openPart(page, 'layout')
        await expect(inPanel(page, '16장 · 꼭짓점')).toHaveAttribute('aria-pressed', 'true')
        await expect(inPanel(page, '47장 · 여덟 이웃')).toBeDisabled()
        await expect(form).toContainText('빈 곳 덮개는 16장만')
        await shot(page, `cover-layout-${view}`)
        await openPart(page, 'upper')
        await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
        await form.getByLabel('위 재질 설명').fill(words)
        await form.locator('#new-request').fill(request)
        await openPart(page, 'lower')
        await expect(form).toContainText('말로 설명한 위 재질 · 재질부터 만들고 확정 뒤 덮개')
        await pickTool(page, 'codex')
        const make = form.getByRole('button', { name: /^재질부터 만들기/ })
        await expect(make).toHaveText('재질부터 만들기 · Codex')
        await expect(form).toContainText('위 재질부터 시안 3장 · 확정 뒤 덮개')
        await shot(page, `cover-form-${view}`)
        await make.click()
        // The material's design run (Codex) — no tileset yet, so no 16조각 design run fills the 빈 곳.
        await expect(page.locator('.ws-tabs .ws-tab-name').first()).toBeVisible()
        await expect.poll(async () => (await fixture.calls()).length, { timeout: 30_000 }).toBe(i + 1)
        const ids = await listAssetIds(fixture.library)
        const assets = await Promise.all(ids.map(id => openAsset(fixture.library, id)))
        const created = assets.find(asset => asset.meta.name === words)!
        await expect.poll(async () => (await readStage({ root, assetId: created.meta.assetId, stageId: '01-design' })).design?.candidates.length ?? 0,
          { timeout: 30_000 }).toBeGreaterThan(0)
        expect(await frameFaults(page)).toEqual([])
      }
    })
    const assets = await Promise.all((await listAssetIds(fixture.library)).map((id) => openAsset(fixture.library, id)))
    const requests = await Promise.all(assets.map(async (asset) => ({ asset, request: await readTileRequest(asset) })))
    // Three materials, no tileset: each of the cover's words, its view and the tile size.
    expect(requests.map(({ request }) => request?.settings.kind)).toEqual(['material', 'material', 'material'])
    for (const { view, words } of FLOW_CASES) {
      const made = requests.find(({ request }) => request?.request === words)!
      expect(made.request!.settings).toEqual({ kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } })
      await expect.poll(async () => (await readStage({ root, assetId: made.asset.meta.assetId, stageId: '01-design' })).design?.candidates.length ?? 0,
        { timeout: 30_000 }).toBeGreaterThan(0)
      // 손질 confirmed; its 마무리 is run and confirmed on screen below.
      await (await draftMaterial(made.asset, flat(view === 'side' ? [0xb0, 0xb0, 0xc8] : [0x40, 0x80, 0xd0]), '04-touch')).commitVersion('human')
    }

    // 미확정 계획은 라이브러리와 함께 다른 위치와 앱 데이터 폴더로 옮겨 간다.
    moved = await lnFixture('옮긴 덮개', root)
    await moved.settings({ defaultTool: 'codex', pythonPath: python })
    const copy = moved
    // ── 재질 마무리를 화면에서 확정 → 확정 뒤 작업본을 고쳐 확정이 풀림 → 2판으로 다시 확정 → 「덮개 타일셋 만들기」 →
    //    덮개의 맵 칠하기, 16조각 요청 글 · 빈 곳 체커 ──
    await copy.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (const [i, { view, words, request }] of FLOW_CASES.entries()) {
        if (i) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await page.getByRole('button', { name: words, exact: true }).click()
        await expect(page.locator('.ws-tabs .ws-tab-name').first()).toBeVisible()
        await shot(page, `cover-material-open-${view}`)
        await openStage(page, '마무리')
        const next = page.locator('button.ws-next')
        const state = page.locator('.ws-state')
        await expect(next).toHaveText('실행')
        await next.click()
        await expect(state).toHaveText('결과 확인', { timeout: 60_000 })
        await next.click()
        await expect(next).toHaveText('1판으로 확정', { timeout: 30_000 })
        await expect(next).toBeEnabled({ timeout: 30_000 })
        await next.click()
        await expect(next).toHaveText('덮개 타일셋 만들기')
        // The confirmed 1판 is changed on screen (one pixel painted in the dots' colour): no cover from it until the
        // app has checked the changed work copy (on its own, as after any edit) and it is confirmed again.
        const repeat = page.getByLabel('재질 3×3 반복')
        const box = (await repeat.boundingBox())!
        await page.getByRole('button', { name: view === 'side' ? '#d8d8f0' : '#68a8f8', exact: true }).click()
        for (const offset of [3, 10, 17, 24]) {
          await repeat.click({ position: { x: box.width / 2 + offset, y: box.height / 2 + 3 } })
        }
        await expect(next).toHaveText('2판으로 확정')
        await expect(page.locator('.ws-note')).toContainText('빈 곳 덮개 대기 · 마무리 확정 뒤 덮개 타일셋')
        await expect(next).toBeEnabled({ timeout: 60_000 })
        await expect(page.getByRole('button', { name: /^오류/ })).toHaveCount(0)
        await next.click()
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
        // A quarter-view map shows once painted; before that, the 16 pieces large, over the checker too.
        await expect(page.locator(view === 'quarter' ? '.es-quarter.tm-under-checker' : '.tm-drawing[data-underlay="checker"]')).toBeVisible()
        await expect(page.locator('button.ws-next')).toHaveText('AI에게 맡기기')
        await shot(page, `cover-request-${view}`)
        // Quarter view's 16조각 sheet holds half-height diamonds (W83): their buttons are 18px tall by design.
        expect((await frameFaults(page)).filter((fault) => view !== 'quarter' || !fault.startsWith('36 미만 button.es-sheet-piece'))).toEqual([])
        // No run failed on the way (the 마무리 run and the check after the change included).
        await expect(page.getByRole('button', { name: /^오류/ })).toHaveCount(0)
      }
    })
    // The covers: the confirmed material over 「빈 곳」, named and asked as typed; the plans are used up.
    const after = await Promise.all((await listAssetIds(copy.library)).map(async (id) => {
      const asset = await openAsset(copy.library, id)
      return { asset, request: await readTileRequest(asset) }
    }))
    const covers = after.filter(({ request }) => request?.settings.kind === 'tileset')
    expect(covers).toHaveLength(3)
    for (const { view, words, request } of FLOW_CASES) {
      const material = after.find(({ request: r }) => r?.request === words)!
      const made = covers.find(({ request: r }) => r?.request === request)!
      expect(made.request!.settings).toEqual({ kind: 'tileset', tileset: {
        tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: material.asset.meta.assetId }, lower: { source: 'empty' } } })
      // The cover takes the material's newest confirmed 마무리: 2판, not the 1판 confirmed before the change.
      const materialId = material.asset.meta.assetId
      expect(await readCoverPlan(material.asset)).toBeUndefined()
      expect((await readCoverPlan(await openAsset(fixture.library, materialId)))?.request).toBe(request)
      const latest = await new StageStore<PixelDocument>(material.asset, MATERIAL_FINISH_STAGE).latestVersion()
      expect(latest?.version).toBe(2)
      expect(await readAssetInputs(made.asset)).toEqual([{ slot: 'upper', assetId: materialId, name: words,
        version: { assetId: materialId, stageId: MATERIAL_FINISH_STAGE, version: 2, hash: latest!.documentHash } }])
      // 물 · 구름 end in a final consonant: 「…과 빈 곳 16장」 (joinedTilesetWords).
      expect(made.asset.meta.name).toBe(`${words}과 빈 곳 16장`)
    }
    expect(await copy.calls()).toHaveLength(0)
    // Only the three material design runs called the AI.
    expect((await fixture.calls()).length).toBe(3)
  } finally {
    await moved?.dispose()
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
      if (view === 'side') {
        const shape = (await readEdgeShape(root, target.assetId))!.file!
        await removeEdgeShape(root, target.assetId, shape.revision, shape)
      }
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
      if (view === 'side') expect((await readEdgeShape(root, target.assetId))?.file).toBeNull()
      await next.click()
      await expect(state).toHaveText('결과 · 받기 전', { timeout: 90_000 })
      if (view === 'side') expect((await readEdgeAsk(target))?.file.asked?.edge.values.side).toEqual(EDGE_SIDE_DEFAULTS)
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
      const sheetSeen = () => result.evaluate(async (img: HTMLImageElement) => {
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
      const seen = await sheetSeen()
      expect(seen.width).toBe(64)
      expect(seen.height).toBe(view === 'quarter' ? 32 : 64)
      expect(seen.opaque).toBeGreaterThan(0)
      expect(seen.shown).toBeGreaterThan(seen.width * 2)
      expect(seen.background).toContain('conic-gradient')
      await expect(page.locator('.ws-info')).toContainText('64×64 · ')
      await shot(page, `cover-finish-result-${view}`)
      expect(await frameFaults(page)).toEqual([])

      // ── W84 rfcover: 마무리에서 AI에 다시 요청한 정상 결과(보호 칸 그대로)도 조각 시트 크기 그대로 (예전: 4분의 1) ──
      await next.click()
      await expect(state).not.toHaveText('결과 확인', { timeout: 30_000 })
      // 「칠한 곳만 다시」 on one tile, as the 다시 요청 card sends it (no editor selection, so the result is the whole sheet);
      // the AI changes nothing, so no protected cell is touched.
      await fake.setPlan({ edits: [] })
      const finish = await new StageStore<PixelDocument>(asset, TILESET_FINISH_STAGE).readDraft()
      const tileCut = finish.document.finish?.kind === 'tileset' ? finish.document.finish.tiles[15] : undefined
      if (!tileCut) throw new Error('마무리의 타일 시트가 없습니다.')
      const redo = await page.evaluate((request) => window.aixelRuns.startRun(request), {
        target: { root, assetId: asset.meta.assetId, stageId: TILESET_FINISH_STAGE },
        task: { kind: 'redo', redo: { kind: 'painted', cells: [{ x: 7, y: 7 }, { x: 8, y: 8 }], reason: '가운데 색을 고르게' }, tileCut },
        seenDraftHash: documentHash(finish.document),
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'medium' } }
      } satisfies RunStartRequest)
      if (!redo.ok) throw new Error(redo.error)
      await expect(state).toHaveText('결과 확인', { timeout: 90_000 })
      await shot(page, `cover-finish-ai-${view}`)
      await expect(result).toHaveClass(/tw-result-sheet/)
      await expect(page.locator('.ws-note')).not.toContainText('보호 칸')
      const ai = await sheetSeen()
      expect(ai.width).toBe(64)
      expect(ai.height).toBe(64)
      expect(ai.opaque).toBeGreaterThan(0)
      expect(ai.shown).toBeCloseTo(seen.shown, 0)
      await expect(page.locator('.ws-info')).toContainText('64×64 · ')
      // The 조각 list beside the result scrolls; its lower items are below the window, not cut off.
      expect((await frameFaults(page)).filter((fault) => !fault.startsWith('창 밖 button.tw-list-item'))).toEqual([])

      if (view === 'side') {
        const { file } = (await readEdgeAsk(target))!
        const shape = (await readEdgeShape(root, target.assetId))!.file!
        const values = { ...shape.values }
        delete values.side
        const accepted = { ...file.accepted!, edge: { ...file.accepted!.edge, values } }
        await writeFile(join(asset.dir, EDGE_SHAPE_FILE), JSON.stringify({ ...shape, values }))
        await writeFile(join(asset.dir, EDGE_ASK_FILE), JSON.stringify({ ...file, accepted, received: { [accepted.candidateId]: accepted.edge } }))
        await openStage(page, '16조각')
        await expect(state).toHaveText('받음')
        await expect(page.locator('.ep-right')).toContainText('정리에서 확정한 그림 · 손질에서 다듬기')
      }
    } finally {
      await app?.close()
      await fixture.dispose()
    }
  })
}
