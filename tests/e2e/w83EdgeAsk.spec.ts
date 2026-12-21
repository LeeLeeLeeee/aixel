// W83 E2 · 16조각 요청: 한 줄 탭 → 그림 없는 재질은 막힘 → 요청(잠김) → 실패 세 길 → 다시 요청 → 결과 비교와 검사 막힘
// → 모양대로 채우기 → 받기가 픽셀에서 멈춤 → 이어서 하기 → 손질 → 경계 모양을 고치면 「다시 요청 필요」 → 다시 열기.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage as readStage } from '../../src/core/stages'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { tilesetIslandPieces } from '../../src/core/kinds/tileReferences'
import { EDGE_ASK_FILE, type TileEdgeAskFile } from '../../src/shared/tileEdgeAsk'
import { emptyTestMap } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import { ASSET_INPUTS_FILE } from '../../src/core/kinds/tileRegistry'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { frameFaults } from './frameFaults'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { currentStage, expectStepStatus, openStage } from './w82Tabs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const shots = process.env.AIXEL_E2E_SHOTS
const python = process.env.AIXEL_TEST_PYTHON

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

const askFile = async (dir: string): Promise<TileEdgeAskFile | null> => {
  const text = await readFile(join(dir, EDGE_ASK_FILE), 'utf8').catch(() => null)
  return text ? JSON.parse(text) as TileEdgeAskFile : null
}

test('W83 E2: 16조각 · 막힘 → 요청 → 실패 세 길 → 비교 → 막힌 곳 채우기 → 받기 멈춤 → 이어서 → 경계 모양 바뀜 → 다시 열기', async () => {
  test.skip(!python, '검사와 받기에 Python이 필요합니다')
  test.setTimeout(420_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('16조각 요청')
  const shot = async (page: Page, name: string): Promise<void> => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const upper = await material(root, '모래', 'upper', texture([0xff, 0xce, 0x73], 3))
    const lower = await material(root, '풀밭', 'lower', texture([0x43, 0x85, 0x75], 7))
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null, assetInputs: [upper, lower],
      settings: { kind: 'tileset', tileset: settings } })
    const map = emptyTestMap()
    const cells = map.cells.split('')
    for (let x = 0; x < 16; x++) cells[5 * 16 + x] = '1'
    for (let y = 5; y < 10; y++) cells[y * 16 + 4] = '1'
    await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))
    // A tileset whose lower material has no 확정판 picked (its pin taken away after it was made).
    const bare = await createKindAsset({ root, name: '빈길', request: '빈길', gameId: null, assetInputs: [upper, lower],
      settings: { kind: 'tileset', tileset: settings } })
    const pins = join(bare.asset.dir, ASSET_INPUTS_FILE)
    const saved = JSON.parse(await readFile(pins, 'utf8')) as { choices: { slot: string }[] }
    await writeFile(pins, JSON.stringify({ ...saved, choices: saved.choices.filter(({ slot }) => slot === 'upper') }))

    const pictures = dirname(fixture.userData)
    const fake = await prepareFakeAi(pictures)
    await fake.setPlan({ style: { design: { error: '가짜 그림 요청 실패', waitMs: 2500 } } })
    const settingsFile = join(fixture.userData, 'stage-settings.json')
    const useSettings = (pythonPath: string) => writeFile(settingsFile, JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath }))
    await mkdir(fixture.userData, { recursive: true })
    await useSettings(python!)
    const launch = async (name: string) => {
      app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env, QUIET_WINDOW: '1' } })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name, exact: true }).click()
      await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
      return page
    }
    const state = (page: Page) => page.locator('.ws-state')
    const next = (page: Page) => page.locator('button.ws-next')

    // ── 그림 없는 재질: 막힘, 「이 재질 만들기」, AI에게 맡기기 꺼짐 ──
    let page = await launch('빈길')
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('막힘 · 아래 재질 그림 없음')
    await expect(page.getByRole('button', { name: '이 재질 만들기' })).toBeVisible()
    await expect(next(page)).toHaveText('AI에게 맡기기')
    await expect(next(page)).toBeDisabled()
    await shot(page, 'e2-blocked')
    await page.getByRole('button', { name: '이 재질 만들기' }).click()
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()

    // ── 탭 한 줄: 맵 칠하기 · 경계 모양 · 16조각 · 손질 · 마무리 ──
    await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
    await expect(page.locator('.ws-tabs .ws-tab .ws-tab-name')).toHaveText(['맵 칠하기', '경계 모양', '16조각', '손질', '마무리'])
    await openStage(page, '16조각')
    await expect(currentStage(page)).toHaveText('16조각')
    await expect(state(page)).toHaveText('요청 전')
    await expect(page.getByRole('combobox', { name: '허용 띠' })).toHaveValue('2')
    await expect(page.getByRole('textbox', { name: '요청 글' })).toHaveValue('모래길')
    await expect(page.getByRole('button', { name: '밀어 보기 · 경계 모양과' })).toHaveAttribute('aria-disabled', 'true')
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 'e2-prep')

    // ── 요청 중: 보낸 값이 잠기고 「그만두기」 → 실패 ──
    await page.getByRole('combobox', { name: '허용 띠' }).selectOption('3')
    await next(page).click()
    await expect(state(page)).toHaveText(/^요청 중 · \d+:\d\d$/)
    await expect(next(page)).toHaveText('그만두기')
    await expect(page.getByRole('textbox', { name: '요청 글' })).toBeDisabled()
    await expect(page.getByRole('combobox', { name: '허용 띠' })).toBeDisabled()
    await shot(page, 'e2-asking')
    expect((await askFile(asset.dir))?.asked?.edge.band).toBe(3)
    await expect(state(page)).toHaveText('실패 · 결과 없음', { timeout: 60_000 })
    const failure = page.getByRole('alert').filter({ hasText: '요청 실패' })
    await expect(failure).toContainText('가짜 그림 요청 실패')
    await expect(next(page)).toHaveText('다시 요청')
    await shot(page, 'e2-failed')
    // 경계 모양 고치기 → 경계 모양 탭, 돌아오면 실패 그대로.
    await failure.getByRole('button', { name: '경계 모양 고치기' }).click()
    await expect(currentStage(page)).toHaveText('경계 모양')
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('실패 · 결과 없음')
    // 앱이 만든 모양으로 계속 → 앱 합성 결과, 같은 검사 → 결과 버리기.
    await page.getByRole('alert').filter({ hasText: '요청 실패' }).getByRole('button', { name: '앱이 만든 모양으로 계속' }).click()
    await expect(state(page)).toHaveText('결과 · 받기 전', { timeout: 60_000 })
    await expect(page.locator('.ep-right')).toContainText('앱이 만든 모양 = 앱이 두 재질을 합성한 결과')
    await expect(next(page)).toHaveText('받기')
    await page.getByRole('button', { name: '결과 버리기' }).click()
    await expect(state(page)).toHaveText('실패 · 결과 없음')

    // ── 다시 요청: AI 결과에 띠 안 빈 픽셀(조각 6) → 검사 막힘 ──
    const base = (await askFile(asset.dir))!.asked!.base
    const candidate = (await readStage({ root, assetId: asset.meta.assetId, stageId: '01-design' })).design!.candidates.find(({ id }) => id === base)!
    const image = decodePng(Buffer.from(candidate.preview!.split(',')[1], 'base64'))
    for (const { x, y, mask } of tilesetIslandPieces(settings)) if (mask === 6) image.data[((y + 8) * image.width + x + 8) * 4 + 3] = 0
    const big = blankImage(image.width * 4, image.height * 4)
    for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
      const from = (Math.floor(y / 4) * image.width + Math.floor(x / 4)) * 4
      big.data.set(image.data.subarray(from, from + 4), (y * big.width + x) * 4)
    }
    const drawn = join(pictures, 'edge-ai.png')
    await writeFile(drawn, encodePng(big))
    await fake.setPlan({ style: { design: { png: drawn, waitMs: 500 } } })
    await next(page).click()
    await expect(state(page)).toHaveText('검사 막힘 · 1조각', { timeout: 90_000 })
    const sheet = page.getByRole('group', { name: '16조각' })
    await expect(sheet.getByRole('button', { name: '조각 6' })).toContainText('막힘')
    await expect(page.getByRole('button', { name: '밀어 보기 · 경계 모양과' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('img', { name: '경계 모양' })).toBeVisible()
    await page.getByRole('button', { name: '겹쳐 보기 · 경계 모양을 위에' }).click()
    await expect(page.getByRole('slider', { name: '경계 모양 투명도' })).toBeVisible()
    await page.getByRole('button', { name: '겹쳐 보기 · 경계 모양을 위에' }).click()
    await expect(next(page)).toHaveText('막힌 곳 고치기')
    await next(page).click()
    const blocked = page.getByRole('dialog', { name: '막힌 조각' })
    await expect(blocked).toContainText('막힌 조각 1 / 1')
    await expect(blocked).toContainText('띠 안 빈 픽셀')
    await expect(blocked.getByRole('button', { name: '막힌 조각만 다시 요청' })).toBeEnabled()
    expect(await frameFaults(page)).toEqual([])
    await shot(page, 'e2-blocked-piece')
    await blocked.getByRole('button', { name: /^어긋난 \d+픽셀을 모양대로 채우기$/ }).click()
    await expect(state(page)).toHaveText('결과 · 받기 전', { timeout: 60_000 })
    await expect(page.locator('.ep-right')).toContainText('되돌린 픽셀')
    await shot(page, 'e2-result')

    // ── 받기: 픽셀 단계에서 멈춤(Python 없음) → 까닭과 「이어서 하기」 → 그 단계부터 ──
    await useSettings('/nonexistent/python3')
    await next(page).click()
    await expect(state(page)).toHaveText('받기 멈춤 · 픽셀', { timeout: 90_000 })
    await expect(page.getByRole('alert').filter({ hasText: '받기 멈춤' })).toContainText('픽셀 단계에서')
    await expect(next(page)).toHaveText('이어서 하기')
    const stopped = (await askFile(asset.dir))!.accepted!
    expect(stopped.stopped?.step).toBe('pixel')
    expect((await new StageStore(asset, '01-design').listVersions()).length).toBe(1)
    await shot(page, 'e2-stopped')
    await useSettings(python!)
    await next(page).click()
    await expect(currentStage(page)).toHaveText('손질', { timeout: 120_000 })
    expect((await askFile(asset.dir))!.accepted).toMatchObject({ candidateId: stopped.candidateId, stopped: null })
    expect((await new StageStore(asset, '01-design').listVersions()).length).toBe(1)
    for (const stageId of ['02-pixel', '03-clean']) expect(await new StageStore(asset, stageId).latestVersion()).not.toBeNull()
    await expectStepStatus(page, '16조각', '끝')
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('받음')

    // ── 받은 뒤 경계 모양을 고치면: 「경계 모양 바뀜 · 다시 요청 필요」, 받은 그림은 그대로 ──
    const pixelBefore = (await new StageStore(asset, '03-clean').latestVersion())!.documentHash
    await openStage(page, '경계 모양')
    const wobble = page.getByRole('slider', { name: '구불거림' })
    // 55 is also the placeholder while the saved shape is still loading.
    await expect(wobble).toHaveAttribute('aria-valuenow', '55')
    await expect(wobble).not.toHaveAttribute('aria-disabled', 'true')
    await wobble.focus()
    await page.keyboard.press('ArrowRight')
    await expect(wobble).toHaveAttribute('aria-valuenow', '56')
    await expect.poll(async () => JSON.parse(await readFile(join(asset.dir, 'edgeshape.json'), 'utf8')).values.wobble).toBe(56)
    // The tab's status is read again once 경계 모양 is left (not while the shape is edited).
    await openStage(page, '맵 칠하기')
    await expectStepStatus(page, '16조각', '바뀜')
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('경계 모양 바뀜 · 다시 요청 필요')
    await expect(next(page)).toHaveText('AI에게 맡기기')
    await expect(next(page)).toBeEnabled()
    expect((await new StageStore(asset, '03-clean').latestVersion())!.documentHash).toBe(pixelBefore)
    await shot(page, 'e2-changed')

    // ── 다시 열기 ──
    await app!.close()
    app = undefined
    page = await launch('모래길')
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('경계 모양 바뀜 · 다시 요청 필요')
    await expect(page.getByRole('combobox', { name: '허용 띠' })).toHaveValue('3')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
