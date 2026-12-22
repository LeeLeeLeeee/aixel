// W83 W2 써 보기 고침(화면): 16조각 타일셋은 만들면 AI 없이 맵 칠하기로 · 막힌 조각 여럿을 한 번에 모양대로 채우기
// (중간 실패는 남은 조각부터, 되돌리기 한 번) · 받기 직후 손질은 작업본을 읽는 중이라고 말함(빈 그림 · 1×1 없음).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { listAssetIds } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage as readStage } from '../../src/core/stages'
import { askEdge } from '../../src/core/stages/edgePieces'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { tilesetIslandPieces } from '../../src/core/kinds/tileReferences'
import { emptyTestMap } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { TilesetSettings } from '../../src/shared/tileKinds'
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

function texture(base: [number, number, number], seed: number): Buffer {
  const image = blankImage(16, 16)
  let state = seed
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    state = (state * 1103515245 + 12345) % 2147483648
    const k = state % 3 === 0 ? 24 : state % 3 === 1 ? -16 : 0
    setPixel(image, x, y, `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`)
  }
  return encodePng(image)
}

/** A material whose confirmed 05 holds `png`, pinned as the tileset's `slot`. */
async function material(root: string, name: string, slot: 'upper' | 'lower', png: Buffer): Promise<AssetInputChoice> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
  const { assetId } = asset.meta
  const image = decodePng(png)
  const colours = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) colours.add(c) }
  const doc = pixelDocument(image.width, image.height, [...colours], await asset.blobs.put(encodePng(image), 'png'))
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  await stage.createDraft(doc, 'human')
  const version = await stage.commitVersion('human')
  return { slot, assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

test('W83 W2: 그림 재질 16조각 타일셋은 「에셋 만들기」 → AI 실행 없이 맵 칠하기 · 글 재질은 그대로 첫 실행', async () => {
  const fixture = await lnFixture('16조각 만들기')
  const { root } = fixture.library
  await material(root, '모래', 'upper', texture([0xff, 0xce, 0x73], 3))
  await material(root, '풀밭', 'lower', texture([0x43, 0x85, 0x75], 7))
  const startForm = async (page: Page) => {
    await openNewAsset(page)
    const form = page.locator('.new-screen')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    await openPart(page, 'tile')
    await form.locator('.new-stage-panel').getByRole('button', { name: /16px$/ }).click()
    await pickIn(page, 'layout', '16장 · 꼭짓점')
    return form
  }
  const make = (page: Page) => page.locator('.new-screen').getByRole('button', { name: /^에셋 만들기/ })
  try {
    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      // 옆뷰 · 위 재질 모래(그림) · 아래 빈 곳.
      let form = await startForm(page)
      await openPart(page, 'view')
      await form.locator('.new-stage-panel').getByRole('button', { name: /^옆모습/ }).click()
      await openPart(page, 'lower')
      await expect(inPanel(page, '빈 곳')).toHaveAttribute('aria-pressed', 'true')
      await openPart(page, 'upper')
      await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption({ label: '모래 · 1판' })
      await expect(make(page)).toHaveText('에셋 만들기')
      await expect(form).toContainText('맵 칠하기로 시작')
      await shot(page, 'w2-make-side')
      await make(page).click()
      await expect(currentStage(page)).toHaveText('맵 칠하기')
      await expect(page.getByRole('img', { name: '시험 맵', exact: true })).toBeVisible()
      await shot(page, 'w2-made-side')
      // AI는 「16조각」 탭의 요청에서만: 그 전에는 요청 전.
      await openStage(page, '16조각')
      await expect(page.locator('.ws-state')).toHaveText(/^요청 전$|^막힘 · /)
      await expect(page.locator('button.ws-next')).toHaveText('AI에게 맡기기')
      expect(await frameFaults(page)).toEqual([])

      // 탑다운 · 위 모래 · 아래 풀밭(둘 다 그림).
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      form = await startForm(page)
      await openPart(page, 'upper')
      await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption({ label: '모래 · 1판' })
      await pickIn(page, 'lower', '재질')
      await form.getByRole('combobox', { name: '아래 재질', exact: true }).selectOption({ label: '풀밭 · 1판' })
      await expect(make(page)).toHaveText('에셋 만들기')
      await make(page).click()
      await expect(currentStage(page)).toHaveText('맵 칠하기')

      // 글로 정한 재질은 지금 그대로: 첫 실행이 AI 이름과 함께.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      form = await startForm(page)
      await openPart(page, 'upper')
      await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
      await pickIn(page, 'lower', '재질')
      await form.getByRole('combobox', { name: '아래 재질', exact: true }).selectOption('')
      await form.getByLabel('위 재질 설명').fill('갈색 흙')
      await form.getByLabel('아래 재질 설명').fill('푸른 물')
      await form.locator('#new-request').fill('흙과 물')
      await pickTool(page, 'codex')
      await expect(make(page)).toHaveText('에셋 만들기 · Codex')
    })
    // 실행 기록 없음: 그림 재질 두 타일셋은 AI를 부르지 않았음.
    expect(await fixture.calls()).toEqual([])
    const assets = await Promise.all((await listAssetIds(fixture.library)).map((id) => openAsset(fixture.library, id)))
    const tilesets = (await Promise.all(assets.map(async (asset) => ({ asset, request: await readTileRequest(asset) }))))
      .filter(({ request }) => request?.settings.kind === 'tileset')
    expect(tilesets).toHaveLength(2)
    for (const { asset } of tilesets) expect(await readdir(join(asset.dir, 'runs')).catch(() => [])).toEqual([])
  } finally {
    await fixture.dispose()
  }
})

/** A tileset of 모래 over 풀밭 with a painted 시험 맵, and the app's island its 16조각 request starts from. */
async function sandRoad(root: string) {
  const upper = await material(root, '모래', 'upper', texture([0xff, 0xce, 0x73], 3))
  const lower = await material(root, '풀밭', 'lower', texture([0x43, 0x85, 0x75], 7))
  const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
    upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
  const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null, assetInputs: [upper, lower],
    settings: { kind: 'tileset', tileset: settings } })
  const map = emptyTestMap()
  const cells = map.cells.split('')
  for (let x = 2; x < 14; x++) for (let y = 3; y < 7; y++) cells[y * 16 + x] = '1'
  await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))
  const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  await readStage(target)
  const { base } = await askEdge(target, 2, '경계에 풀이 삐져나오게')
  const candidate = (await readStage(target)).design!.candidates.find(({ id }) => id === base)!
  const island = decodePng(Buffer.from(candidate.preview!.split(',')[1], 'base64'))
  return { asset, settings, island }
}

/** The island drawn 4× as an AI answers, with `holes` cleared in the middle of those pieces. */
async function drawn(dir: string, name: string, island: Rgba, settings: TilesetSettings, holes: number[]): Promise<string> {
  const image = { ...island, data: island.data.slice() }
  for (const { x, y, mask } of tilesetIslandPieces(settings)) if (holes.includes(mask ?? -1)) image.data[((y + 8) * image.width + x + 8) * 4 + 3] = 0
  const big = blankImage(image.width * 4, image.height * 4)
  for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
    const from = (Math.floor(y / 4) * image.width + Math.floor(x / 4)) * 4
    big.data.set(image.data.subarray(from, from + 4), (y * big.width + x) * 4)
  }
  const file = join(dir, name)
  await writeFile(file, encodePng(big))
  return file
}

async function launchOn(name: string, setup: { launch: NonNullable<Parameters<typeof electron.launch>[0]> }, env: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ ...setup.launch, env: { ...setup.launch.env, ...env, QUIET_WINDOW: '1' } })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole('button', { name, exact: true }).click()
  await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
  return { app, page }
}

test('W83 W2: 막힌 조각 여럿 → 「모두 모양대로 채우기」 한 번, 중간 실패는 남은 조각부터, 되돌리기 한 번', async () => {
  test.skip(!python, '검사에 Python이 필요합니다')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('막힌 조각 한 번에')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { settings, island } = await sandRoad(root)
    const pictures = dirname(fixture.userData)
    const fake = await prepareFakeAi(pictures)
    await fake.setPlan({ style: { design: { png: await drawn(pictures, 'holes.png', island, settings, [3, 6, 9]), waitMs: 300 } } })
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath: python }))
    let page: Page
    ;({ app, page } = await launchOn('모래길', fixture, fake.env))
    const state = page.locator('.ws-state')
    const next = page.locator('button.ws-next')
    await openStage(page, '16조각')
    await expect(next).toHaveText('AI에게 맡기기')
    await next.click()
    await expect(state).toHaveText('검사 막힘 · 3조각', { timeout: 90_000 })
    await next.click()
    const blocked = page.getByRole('dialog', { name: '막힌 조각' })
    await expect(blocked).toContainText('막힌 조각 1 / 3')
    const all = blocked.getByRole('button', { name: '막힌 조각 모두 모양대로 채우기 (3)' })
    await expect(all).toBeVisible()
    await shot(page, 'w2-fill-all')

    // 두 번째 조각에서 고치기가 실패: 첫 조각만 채워지고, 남은 2조각이 막힘으로 남음.
    await app.evaluate(({ ipcMain }) => {
      const map = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const original = map.get('stages:fix-edge-result')!
      let calls = 0
      ipcMain.removeHandler('stages:fix-edge-result')
      ipcMain.handle('stages:fix-edge-result', (...args) => ++calls === 2 ? { ok: false, error: '시험용 고치기 실패' } : original(...args))
    })
    await all.click()
    await expect(page.locator('.ws-note')).toContainText('조각 2 / 3에서 멈춤 · 시험용 고치기 실패 · 다시 누르면 남은 조각부터', { timeout: 60_000 })
    await expect(state).toHaveText('검사 막힘 · 2조각', { timeout: 60_000 })
    await shot(page, 'w2-fill-stopped')

    // 다시 누르면 남은 2조각 → 막힘 0.
    await next.click()
    await blocked.getByRole('button', { name: '막힌 조각 모두 모양대로 채우기 (2)' }).click()
    await expect(state).toHaveText('결과 · 받기 전', { timeout: 90_000 })
    await expect(next).toHaveText('받기')
    await shot(page, 'w2-filled')

    // 되돌리기 한 번 → 이 묶음 전(2조각 막힘)으로.
    const undo = page.getByRole('button', { name: '되돌리기', exact: true })
    await expect(undo).toBeEnabled()
    await undo.click()
    await expect(state).toHaveText('검사 막힘 · 2조각', { timeout: 60_000 })
    await expect(undo).toHaveAttribute('aria-disabled', 'true')
    expect(await frameFaults(page)).toEqual([])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 W2: 받기 직후 손질 첫 화면에 빈 그림 · 1×1이 뜨지 않고 그림이 열림', async () => {
  test.skip(!python, '검사와 받기에 Python이 필요합니다')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('받기 직후 손질')
  let app: ElectronApplication | undefined
  try {
    const { root } = fixture.library
    const { settings, island } = await sandRoad(root)
    const pictures = dirname(fixture.userData)
    const fake = await prepareFakeAi(pictures)
    await fake.setPlan({ style: { design: { png: await drawn(pictures, 'clean.png', island, settings, []), waitMs: 300 } } })
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath: python }))
    let page: Page
    ;({ app, page } = await launchOn('모래길', fixture, fake.env))
    const state = page.locator('.ws-state')
    const next = page.locator('button.ws-next')
    await openStage(page, '16조각')
    await next.click()
    await expect(state).toHaveText('결과 · 받기 전', { timeout: 90_000 })
    // 받기부터 손질이 그림을 보일 때까지 화면에 뜬 것을 모두 적음(잠깐 뜨는 빈 그림 · 1×1도).
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { seen: string[] }).seen = seen
      const note = () => {
        const info = document.querySelector('.ws-info')?.textContent ?? ''
        const empty = Array.from(document.querySelectorAll('.tw-empty')).map((el) => el.textContent ?? '').join('|')
        const line = `${info} :: ${empty}`
        if (seen.at(-1) !== line) seen.push(line)
      }
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await next.click()
    await expect(currentStage(page)).toHaveText('손질', { timeout: 120_000 })
    await expect(page.locator('.ws-info')).toHaveText(/^\d+×\d+ · /, { timeout: 30_000 })
    await expect(page.getByText('작업본을 읽는 중')).toHaveCount(0)
    await expect(page.getByText('아직 그림이 없습니다.')).toHaveCount(0)
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
    expect(seen.filter((line) => line.includes('아직 그림이 없습니다') || line.startsWith('1×1'))).toEqual([])
    await shot(page, 'w2-touch-read')
    expect(await frameFaults(page)).toEqual([])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
