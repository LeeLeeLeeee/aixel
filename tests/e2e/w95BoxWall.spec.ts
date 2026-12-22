// W95 ②: 「상자 안」 벽 세트를 새 에셋 화면에서 만들어 재질 고르기 → 05 마무리 → 게임에 보내기까지, 실제 앱에서.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import boxWallRules from '../../resources/rules/boxWallRules.json'
import type { AssetHandle } from '../../src/core/asset'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { validQuarterBoxWallOutput } from '../../src/core/kinds/tileExport'
import { framePng } from '../../src/core/kinds/run'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { appendDesignCandidates, readCandidates } from '../../src/core/stages/state'
import type { StageTarget } from '../../src/shared/stages'
import { openNewAsset, openPart, pickIn } from './newAsset'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { workDir } from './w74Tasks'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const T = 16
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** A stone tile in shades of `base`: courses with mortar lines, so the pattern survives the wall's light. */
function stone(base: [number, number, number], seed: number): Rgba {
  const image = blankImage(T, T)
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const mortar = y % 8 === 0 || (x + (Math.floor(y / 8) % 2) * 4) % 8 === 0
    const step = mortar ? -48 : ((x * 7 + y * 13 + seed * 5) % 3) * 12 - 12
    setPixel(image, x, y, `#${base.map((value) => Math.max(0, Math.min(255, value + step)).toString(16).padStart(2, '0')).join('')}`)
  }
  return image
}

/** Confirms a 마무리 판 of `asset` whose variants are `tiles`. */
async function publishMaterial(asset: AssetHandle, tiles: Rgba[]): Promise<void> {
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  const palette = [...new Set(tiles.flatMap((tile) => Array.from({ length: T * T }, (_, i) => pixelAt(tile, i % T, Math.floor(i / T))!)))]
  const document = pixelDocument(T, T, palette, await asset.blobs.put(encodePng(tiles[0]), 'png'))
  const layer = document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
  document.frames = []
  for (const [index, tile] of tiles.entries()) {
    const id = `f${index + 1}`
    document.frames.push({ id, durationMs: 100 })
    layer.cels[id] = { image: await asset.blobs.put(encodePng(tile), 'png'), x: 0, y: 0, z: 0 }
  }
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  await stage.commitVersion('human')
}

/** A material whose confirmed 마무리 has `tiles` as its variants. */
async function material(lib: Library, name: string, tiles: Rgba[]): Promise<AssetHandle> {
  const { asset } = await createKindAsset({ root: lib.root, name, request: name, gameId: 'top-game',
    settings: { kind: 'material', material: { tileSize: T, view: 'top-down', repeat: 'both', variants: tiles.length as 1 | 2 | 3 | 4 } } })
  await publishMaterial(asset, tiles)
  return asset
}

async function topGame(lib: Library, camera: 'top-down' | 'quarter' = 'top-down'): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'top-game.json'), {
    schemaVersion: 1, gameId: 'top-game', name: '위에서 본 게임', version: 1, view: 'top', camera,
    tileSize: { width: T, height: T }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  })
}

async function launch(fixture: Awaited<ReturnType<typeof prepareTaskFixture>>, env?: Record<string, string>) {
  await mkdir(fixture.userData)
  await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON }))
  return electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...env } })
}

const shotter = (page: Page) => {
  const dir = process.env.AIXEL_E2E_SHOTS
  return async (name: string): Promise<void> => {
    if (!dir) return
    await mkdir(dir, { recursive: true })
    await page.screenshot({ path: join(dir, `${name}.png`) })
  }
}

/** The rules game-workbench `readBoxWallOutput` and `checkTileFiles` hold a box wall bundle to (w95-box-wall.md 1절). */
async function expectBoxBundle(dir: string): Promise<void> {
  const manifest = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))
  expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'wall.json', 'walls.png'])
  const json = JSON.parse(await readFile(join(dir, 'wall.json'), 'utf8'))
  const pieces = (roles: string[]) => roles.map((role, index) => ({ index, role, atlas: [index, 0] }))
  expect(json).toEqual({
    version: 3, view: 'top-down', shape: 'box', tileSize: T, file: 'walls.png', columns: 12, variants: { count: 4, pick: 'cell-sum' },
    pieces: pieces(boxWallRules.roles)
  })
  const walls = decodePng(await readFile(join(dir, 'walls.png')))
  expect([walls.width, walls.height]).toEqual([12 * T, 4 * T])
  expect(walls.data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true)
}

/**
 * 픽셀 → 정리 → 손질 → 마무리, each run, taken and confirmed. `atPixel` runs before synthesis, `atPixelResult` after taking it, `atTouch` before its stage is
 * confirmed, and `atFinish` after 마무리 was run and before its result is taken (it leaves a 마무리 run going).
 */
async function throughFinish(page: Page, shot: (name: string) => Promise<void>,
  hooks: { atRoom?: () => Promise<void>; atPixel?: () => Promise<void>; atPixelResult?: () => Promise<void>; atTouch?: () => Promise<void>; atFinish?: () => Promise<void> } = {}): Promise<void> {
  for (const [index, step] of ['픽셀', '정리', '손질', '마무리'].entries()) {
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    // The button is there before the confirmed stage has settled; a press that came too early is made again.
    await expect(async () => {
      if (!(await currentStage(page).innerText()).includes(step)) await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
      await expect(currentStage(page)).toContainText(step, { timeout: 2_000 })
    }).toPass({ timeout: 20_000 })
    if (step === '픽셀') await hooks.atPixel?.()
    if (step === '픽셀' || step === '마무리') await button(page, '실행').click()
    if (step === '마무리') await hooks.atFinish?.()
    if (step !== '손질') await button(page, '받기').click({ timeout: 30_000 })
    if (step === '픽셀') await hooks.atPixelResult?.()
    if (step === '손질') await hooks.atTouch?.()
    const confirm = page.getByRole('button', { name: /^1판으로 확정/ })
    await expect(confirm).toBeEnabled()
    if (step === '마무리') {
      await button(page, '견본 방').click()
      if (hooks.atRoom) await hooks.atRoom()
      else {
        const room = page.getByAltText('견본 방 · 十자 방과 네 방향 문 방')
        // Two rooms side by side, a cell apart: 9 + 1 + 8 cells wide.
        await expect.poll(() => room.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight])).toEqual([18 * T, 9 * T])
      }
      await shot('05-room')
      await button(page, '조각 시트').click()
    }
    await shot(`0${index + 2}-${step}`)
    await confirm.click()
  }
  await expect(page.locator('.ws-state')).toHaveText('확정함')
}

test('W95 · 상자 안 벽: 재질 에셋을 골라 05까지 확정하고 게임에 보낸 묶음이 계약에 맞음', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '벽 합성과 검사에 Python이 필요합니다')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('상자 안 벽')
  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const lib = fixture.library
    await topGame(lib)
    const stoneAsset = await material(lib, '세 빛 돌', [stone([170, 80, 70], 1), stone([80, 150, 90], 2), stone([80, 100, 180], 3)])
    const floor = await material(lib, '흙바닥', [stone([150, 120, 80], 4)])
    const before = new Set(await listAssetIds(lib))
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { check: { message: '벽 조각의 이음 검사를 마쳤습니다.' } } })
    app = await launch(fixture, ai.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const shot = shotter(page)

    // 새 에셋: a top-down wall is 「상자 안」 unless 「앞면만」 is picked; its fields change with the shape.
    await openNewAsset(page)
    await page.locator('#new-profile').selectOption('top-game')
    await button(page, '벽 세트').click()
    await openPart(page, 'wall')
    const shape = page.locator('.new-stage-panel').getByRole('group', { name: '벽 모양' })
    await expect(shape.getByRole('button', { name: '상자 안', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await shape.getByRole('button', { name: '앞면만', exact: true }).click()
    await expect(page.getByRole('group', { name: '앞면 높이 (칸)' })).toBeVisible()
    await expect(page.getByLabel('재질', { exact: true })).toHaveCount(0)
    await shape.getByRole('button', { name: '상자 안', exact: true }).click()
    await expect(page.getByLabel('앞면 높이 (칸)')).toHaveCount(0)
    await page.getByLabel('재질 설명').fill('푸른 돌벽')
    await shot('00-form-words')
    await page.getByLabel('재질', { exact: true }).selectOption({ label: '세 빛 돌 · 1판' })
    await expect(page.getByText('변형 모두 사용', { exact: true })).toBeVisible()
    await openPart(page, 'floor')
    await page.getByLabel('견본 방의 바닥').selectOption({ label: '흙바닥' })
    await shot('00-form-material')
    await button(page, '에셋 만들기').click()

    // 01: the material's variants side by side are 시안 1, picked.
    await expect(currentStage(page)).toContainText('디자인', { timeout: 20_000 })
    const made = (await listAssetIds(lib)).filter((id) => !before.has(id))
    expect(made).toHaveLength(1)
    const asset = await openAsset(lib, made[0])
    expect(asset.meta.name).toBe('세 빛 돌 벽')
    expect((await readTileRequest(asset))?.settings).toEqual({ kind: 'wall', wall: { view: 'top-down', shape: 'box', tileSize: T, actor: null,
      floor: floor.meta.assetId, material: { source: 'asset', assetId: stoneAsset.meta.assetId } } })
    expect(await readAssetInputs(asset)).toMatchObject([{ slot: 'material', assetId: stoneAsset.meta.assetId, version: { stageId: '05-material', version: 1 } }])
    await expect(button(page, '시안 1')).toBeVisible()
    await shot('01-디자인')
    await button(page, '시안 1로 확정').click()

    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    let clean: Rgba | undefined
    await throughFinish(page, shot, {
      atPixel: async () => {
        await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
        await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
        const dialog = page.getByRole('dialog', { name: '작업 값·실행' })
        const tone = dialog.getByLabel('재질 밝기')
        await expect(tone).toHaveValue('auto')
        await tone.selectOption({ label: '그대로' })
        await shot('02-재질-밝기')
        await dialog.getByRole('button', { name: '닫기' }).click()
      },
      atPixelResult: async () => {
        const result = await page.evaluate((pixel) => window.aixelRuns.startRun({
          target: pixel, seenDraftHash: null,
          worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } },
          task: { kind: 'check', question: '벽 조각의 이음을 확인해 주세요.' }
        }), target('02-pixel'))
        if (!result.ok) throw new Error(result.error)
        await expect.poll(async () => (await page.evaluate(({ root, assetId }) =>
          window.aixelRuns.assetRuns(root, assetId), target('02-pixel'))).find(({ runId }) => runId === result.run.runId)?.state).toBe('done')
        const call = (await ai.styleCalls()).at(-1)!
        expect(call).toMatchObject({ kind: 'check', effort: 'medium' })
        expect(call.prompt).toContain('직선과 모서리 조각을 이어 보고')
        expect(call.prompt).not.toMatch(/이웃 조각|아이템 긴 변|그림 이펙트 첫 컷/)
        expect(call.prompt).toBe((await readFile('tests/fixtures/w99-pixelization/wall.txt', 'utf8')).trimEnd())
      },
      // 손질: a piece's edge column painted another colour breaks its joins.
      atTouch: async () => {
        const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), target('02-pixel'))
        expect(runs.find((run) => run.target.stageId === '02-pixel' && run.task.kind === 'stage')?.task)
          .toMatchObject({ wallTone: 'preserve' })
        await expect.poll(() => touch.hasDraft(), { timeout: 20_000 }).toBe(true)
        const { document } = await touch.readDraft()
        const [seed] = await readCandidates(asset)
        expect(document.boxWallTexture).toMatchObject({ scale: 1, material: { hash: seed.blob } })
        const picture = clean = decodePng(await framePng(asset, document))
        const cells = Array.from({ length: T }, (_, y) => ({ x: T - 1, y, color: document.palette.find((color) => color !== pixelAt(picture, T - 1, y))! }))
        const view = await page.evaluate((target) => window.aixelStages.openStage(target), target('04-touch'))
        if (!view.ok || !view.stage.draft) throw new Error('손질 작업본을 읽을 수 없습니다')
        const painted = await page.evaluate(({ target, hash, edit }) => window.aixelStages.editTileWorkspace(target, hash, edit),
          { target: target('04-touch'), hash: view.stage.draft.documentHash, edit: { kind: 'paint' as const, cut: document.frames[0].id, cells } })
        expect(painted.ok).toBe(true)
        await openStage(page, '정리')
        await openStage(page, '손질')
        await expect(currentStage(page)).toContainText('손질')
        // 리뷰 7: the rim and foot guide lines lie over the sheet.
        await button(page, '조각 시트').click()
        await expect(page.locator('svg.tw-guides path.tw-guide-rim')).toHaveAttribute('d', /M/)
        await expect(page.locator('svg.tw-guides path.tw-guide-foot')).toHaveAttribute('d', /M/)
        await shot('04-안내선')
      },
      // 마무리 is blocked by the join. 리뷰 2: a box wall is not repaired here (「문제 칸 손질」 would leave 손질 behind); it goes
      // back to 손질. 리뷰 9: the block is on the status line, with no side panel.
      atFinish: async () => {
        const toTouch = button(page, '손질에서 고치기')
        await expect(toTouch).toBeEnabled({ timeout: 30_000 })
        await expect(button(page, '문제 칸 손질')).toHaveCount(0)
        await expect(button(page, '받기')).toHaveCount(0)
        await button(page, '조각 시트').click()
        await expect(page.getByRole('complementary', { name: '막힘 안내' })).toHaveCount(0)
        await expect(page.getByText(/^막힘 · 조각 이음 3곳 · 이음 200곳 중 끊긴 곳 3곳/)).toBeVisible()
        await shot('05-이음-막힘')
        await toTouch.click()
        await expect(currentStage(page)).toContainText('손질')
        await expect(page.getByText('조각 이음 3곳 · 검사 목록의 「다시 검사」로 표시', { exact: true })).toBeVisible()
        // 손질: 다시 검사 marks the edge and 「이음 되돌리기」 puts it back as 정리 has it.
        await expect(button(page, '이음 되돌리기')).toHaveCount(0)
        await page.locator('.ws-checks-btn').click()
        await button(page, '다시 검사').click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        const seams = checks.getByRole('button', { name: /조각 이음/ })
        await expect(seams).toContainText('3곳', { timeout: 30_000 })
        await shot('04-이음-끊김-검사')
        // The row opens the sheet at the marked edge; the pieces and variants are said on the status line.
        await seams.click()
        await expect(page.getByText(/이음 200곳 중 끊긴 곳 3곳 · top 1–\S+ 2/)).toBeVisible()
        await expect(button(page, '이음 되돌리기')).toBeVisible()
        await shot('04-이음-끊김')
        await button(page, '이음 되돌리기').click()
        await expect(button(page, '이음 되돌리기')).toHaveCount(0)
        const mended = decodePng(await framePng(asset, (await touch.readDraft()).document))
        expect(Buffer.from(mended.data).equals(Buffer.from(clean!.data))).toBe(true)
        await page.getByRole('button', { name: /^2판으로 확정/ }).click()
        await expect(page.locator('.ws-state')).toHaveText('확정함')
        await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
        await expect(currentStage(page)).toContainText('마무리')
        // 마무리 still holds the 작업본 the blocked run began from: 「앞 판 바뀜」, and the choice is one press away.
        await expect(page.locator('.ws-state')).toHaveText('앞 판 바뀜')
        await button(page, '새 판 고르기').click()
        await page.getByRole('button', { name: /^손질 2판에서 다시 시작/ }).click()
        await page.locator('button.tw-close').click()
        await page.locator('button.ws-next', { hasText: '실행' }).click()
      }
    })

    const version = await new StageStore<PixelDocument>(asset, '05-wall').latestVersion()
    const pieces = version?.document.finish?.kind === 'wall' ? version.document.finish.pieces : null
    expect(pieces).toEqual({ high: { hash: expect.any(String), ext: 'png' } })
    await button(page, '게임에 보내기').click()
    const bundle = fixture.bundleDir(asset.meta.assetId)
    await expect.poll(() => existsSync(join(bundle, 'export.json')), { timeout: 20_000 }).toBe(true)
    await expectBoxBundle(bundle)
    await shot('06-보냄')
    // W96: 「이 벽에 맞는 문틀 벌 만들기」 opens 새 에셋 as 문틀 벌 with this wall set picked.
    await button(page, '이 벽에 맞는 문틀 벌 만들기').click()
    await expect(page.getByRole('button', { name: '문틀 벌', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await openPart(page, 'wall')
    await expect(page.getByLabel('벽 세트', { exact: true }).locator('option:checked')).toContainText('세 빛 돌 벽')
    await shot('07-문틀-벌로')
    await button(page, '그만두기').click()
    await button(page, '세 빛 돌 벽').click()
    if (process.env.AIXEL_W95_BUNDLE) {
      // Kept for a check with game-workbench's own reader (readBoxWallOutput), outside this test.
      await mkdir(process.env.AIXEL_W95_BUNDLE, { recursive: true })
      for (const name of ['export.json', 'asset.json', 'wall.json', 'walls.png']) await writeFile(join(process.env.AIXEL_W95_BUNDLE, name), await readFile(join(bundle, name)))
    }

    // The material's new 판 (gold, two variants): 디자인 says so; 「새 판에서 다시」 puts its 시안 in and 픽셀 composes it.
    await publishMaterial(stoneAsset, [stone([200, 160, 40], 5), stone([190, 150, 30], 6)])
    // 리뷰 6: the asset opened again: the 디자인 tab reads 「바뀜」; on it the state word is 「재질 새 판」 and 「새 판 고르기」 opens
    // where the choice is.
    await button(page, '라이브러리').click()
    await button(page, '세 빛 돌 벽').click()
    await expect(page.locator('.ws-tab').first()).toBeVisible()
    await expect(page.locator('.ws-tab', { hasText: '디자인' })).toContainText('바뀜')
    await openStage(page, '디자인')
    await expect(page.locator('.ws-state')).toHaveText('재질 새 판')
    await shot('08-재질-새-판-작업-화면')
    await button(page, '새 판 고르기').click()
    const inputs = page.locator('section.kind-card', { hasText: '다른 에셋의 입력' })
    await expect(inputs).toContainText('1판 사용 중 · 최신 2판')
    await shot('08-재질-새-판')
    await inputs.getByRole('button', { name: '새 판에서 다시', exact: true }).click()
    await page.locator('button.tw-close').click()
    await expect(button(page, '시안 1')).toBeVisible()
    await expect(button(page, '시안 2')).toBeVisible()
    await shot('08-재질-새-시안')
    await button(page, '시안 2로 확정').click()
    await openStage(page, '픽셀')
    await expect(page.locator('.ws-state')).toHaveText('앞 판 바뀜')
    await shot('08-재질-픽셀-앞-판-바뀜')
    await button(page, '새 판 고르기').click()
    await page.getByRole('button', { name: /^디자인 2판에서 다시 시작/ }).click()
    await page.locator('button.tw-close').click()
    await page.locator('button.ws-next', { hasText: '실행' }).click()
    await button(page, '받기').click({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: /^2판으로 확정/ })).toBeEnabled()
    await button(page, '조각 시트').click()
    await shot('08-재질-새-합성')
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const atlas = decodePng(await framePng(asset, (await pixel.readDraft()).document))
    // Gold: blue is the least of the three in every cell, in every variant row (the old rows were red, green and blue stone).
    expect(atlas.data.every((_, i) => i % 4 !== 0 || atlas.data[i + 2] < Math.min(atlas.data[i], atlas.data[i + 1]))).toBe(true)

    // A new 4×4 swatch still carries the confirmed material pin, but has its own tile width.
    const designs = new StageStore(asset, '01-design')
    const design = await designs.latestVersion()
    const swatch = blankImage(1024, 1024)
    const tile = stone([120, 140, 190], 7)
    const magnification = swatch.width / (4 * T)
    for (let y = 0; y < swatch.height; y++) {
      const rowOffset = Math.floor(y / magnification) % T * T
      for (let x = 0; x < swatch.width; x++) {
        const offset = 4 * (rowOffset + Math.floor(x / magnification) % T)
        swatch.data.set(tile.data.subarray(offset, offset + 4), 4 * (y * swatch.width + x))
      }
    }
    const bytes = encodePng(swatch)
    const [candidate] = await appendDesignCandidates(target('01-design'), [{ tool: 'imagegen', bytes, inputs: design!.inputs }])
    await openStage(page, '디자인')
    await button(page, '시안 3').click()
    await button(page, '시안 3으로 확정').click()
    await expect.poll(async () => (await designs.latestVersion())?.candidateId).toBe(candidate.id)
    await openStage(page, '픽셀')
    await expect(page.locator('.ws-state')).toHaveText('앞 판 바뀜')
    await button(page, '새 판 고르기').click()
    await page.getByRole('button', { name: /^디자인 3판에서 다시 시작/ }).click()
    await page.locator('button.tw-close').click()
    await page.locator('button.ws-next', { hasText: '실행' }).click()
    await button(page, '받기').click({ timeout: 30_000 })
    await expect.poll(async () => (await pixel.readDraft()).document.boxWallTexture).toMatchObject({
      scale: 1 / magnification, material: { hash: sha256(bytes) }
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W95 · 위에서 본 문틀: 바닥에 눕힘과 오른쪽 방향은 위에서 본 소품에서만 보임', async () => {
  const fixture = await prepareTaskFixture('상자 안 벽 문틀')
  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    await topGame(fixture.library)
    app = await launch(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    await openNewAsset(page)
    await page.locator('#new-profile').selectOption('top-game')
    await button(page, '소품').click()
    await openPart(page, 'exit')
    const floor = page.getByLabel('바닥에 눕힘')
    await expect(floor).toHaveCount(0)
    await page.getByRole('checkbox', { name: /방 출구 문틀/ }).check()
    const side = page.getByLabel('문틀 방향')
    await expect(side.locator('option')).toHaveText(['미지정', '위', '아래', '왼쪽', '오른쪽'])
    await floor.check()
    await side.selectOption({ label: '오른쪽' })
    await shotter(page)('07-문틀-바닥에-눕힘')
    // Another view has neither: the box is gone and the right side is dropped with it.
    await pickIn(page, 'view', '옆모습')
    await openPart(page, 'exit')
    await expect(floor).toHaveCount(0)
    await expect(side.locator('option')).toHaveText(['미지정', '위', '아래', '옆'])
    await expect(side).toHaveValue('')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

// Opt-in (AIXEL_W95_REAL_AI=1): the material described in words, drawn by the real AI the app calls, then 02–05.
test('W95 · 상자 안 벽: 말로 설명한 재질을 실제 AI가 그리고 05까지', async () => {
  test.skip(process.env.AIXEL_W95_REAL_AI !== '1' || !process.env.AIXEL_TEST_PYTHON, '실제 AI 호출은 AIXEL_W95_REAL_AI=1일 때만 돌립니다')
  test.setTimeout(20 * 60_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('상자 안 벽 실제 AI')
  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const lib = fixture.library
    await topGame(lib)
    await material(lib, '흙바닥', [stone([150, 120, 80], 4)])
    const before = new Set(await listAssetIds(lib))
    app = await launch(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const shot = shotter(page)
    await openNewAsset(page)
    await page.locator('#new-profile').selectOption('top-game')
    await button(page, '벽 세트').click()
    await page.getByLabel('재질 설명').fill('이끼 낀 푸른 회색 돌벽돌')
    await openPart(page, 'floor')
    await page.getByLabel('견본 방의 바닥').selectOption({ label: '흙바닥' })
    await shot('ai-00-form')
    await page.getByRole('button', { name: /^에셋 만들기 · / }).click()
    await expect(currentStage(page)).toContainText('디자인', { timeout: 30_000 })
    await expect(button(page, '시안 1')).toBeVisible({ timeout: 15 * 60_000 })
    await button(page, '시안 1').click()
    await shot('ai-01-디자인')
    const made = (await listAssetIds(lib)).filter((id) => !before.has(id))
    expect(made).toHaveLength(1)
    await button(page, '시안 1로 확정').click()
    await throughFinish(page, async (name) => shot(`ai-${name}`))
    await button(page, '게임에 보내기').click()
    const bundle = fixture.bundleDir(made[0])
    await expect.poll(() => existsSync(join(bundle, 'export.json')), { timeout: 20_000 }).toBe(true)
    await expectBoxBundle(bundle)
    await shot('ai-06-보냄')
    if (process.env.AIXEL_W95_BUNDLE) {
      const out = join(process.env.AIXEL_W95_BUNDLE, 'ai')
      await mkdir(out, { recursive: true })
      for (const name of ['wall.json', 'walls.png']) await writeFile(join(out, name), await readFile(join(bundle, name)))
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W96 · 쿼터뷰 상자 안 벽의 조각 안내선, 견본 방 회전과 앞벽 높이, 판 3 내보내기, 그 벽의 문틀 벌', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '벽 합성과 검사에 Python이 필요합니다')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('쿼터뷰 상자 안 벽')
  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const lib = fixture.library
    await topGame(lib, 'quarter')
    await material(lib, '세 빛 돌', [stone([170, 80, 70], 1), stone([80, 150, 90], 2), stone([80, 100, 180], 3)])
    const before = new Set(await listAssetIds(lib))
    app = await launch(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const shot = shotter(page)
    await openNewAsset(page)
    await page.locator('#new-profile').selectOption('top-game')
    await button(page, '벽 세트').click()
    await pickIn(page, 'variants', '3장')
    await openPart(page, 'wall')
    await page.getByLabel('재질', { exact: true }).selectOption({ label: '세 빛 돌 · 1판' })
    await shot('00-quarter')
    await button(page, '에셋 만들기').click()
    await expect(currentStage(page)).toContainText('디자인', { timeout: 20_000 })
    const made = (await listAssetIds(lib)).filter((id) => !before.has(id))
    expect(made).toHaveLength(1)
    const wallAsset = await openAsset(lib, made[0])
    await button(page, '시안 1로 확정').click()
    await throughFinish(page, shot, {
      atTouch: async () => {
        await button(page, '조각 시트').click()
        await expect(page.locator('.tw-guide-pieces')).toHaveAttribute('d', /M16 0L16 192/)
      },
      atRoom: async () => {
        const room = page.locator('canvas.tw-quarter-room')
        const pixels = () => room.evaluate((c: HTMLCanvasElement) => c.toDataURL())
        const low = button(page, '앞벽 낮게')
        await expect(low).toHaveAttribute('aria-pressed', 'false')
        await expect.poll(() => room.evaluate((c: HTMLCanvasElement) => c.width)).not.toBe(300)
        await shot('05-high')
        const high = await pixels()
        await low.click()
        await expect.poll(pixels).not.toBe(high)
        await shot('05-low')
        await button(page, 'ㄱ자 방').click()
        const { x, y, width, height } = (await room.boundingBox())!
        await page.mouse.move(x + width / 2, y + height / 2)
        await page.mouse.down()
        await room.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 2, button: 0, clientX: x + width / 2 + 100 })
        await page.mouse.up()
        await expect(room).toHaveAttribute('aria-label', '견본 방 · ㄱ자 방 · 0°')
        for (const angle of [90, 180, 270, 0]) {
          const before = await pixels()
          await page.mouse.move(x + width / 2, y + height / 2)
          await page.mouse.down()
          await page.mouse.move(x + width / 2 + 50, y + height / 2)
          await page.mouse.up()
          await expect(room).toHaveAttribute('aria-label', `견본 방 · ㄱ자 방 · ${angle}°`)
          await expect.poll(pixels).not.toBe(before)
          await shot(`05-angle-${angle}`)
        }
        await button(page, '십자 방').click()
        await expect(room).toHaveAttribute('aria-label', '견본 방 · 십자 방 · 0°')
      }
    })
    const touch = await new StageStore<PixelDocument>(wallAsset, '04-touch').latestVersion()
    const finish = await new StageStore<PixelDocument>(wallAsset, '05-wall').latestVersion()
    expect(touch?.document.boxWallTexture).toMatchObject({ scale: 1, reference: { ext: 'png' } })
    expect(finish?.document.boxWallTexture).toEqual(touch?.document.boxWallTexture)
    await button(page, '게임에 보내기').click()
    const bundle = fixture.bundleDir(made[0])
    await expect.poll(() => existsSync(join(bundle, 'export.json')), { timeout: 20_000 }).toBe(true)
    const json = JSON.parse(await readFile(join(bundle, 'wall.json'), 'utf8'))
    const walls = decodePng(await readFile(join(bundle, 'walls.png')))
    const manifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
    expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'wall.json', 'walls.png'])
    expect(validQuarterBoxWallOutput(json, T, 3, walls)).toBe(true)

    // W96 qdoor: the quarter wall set makes its door set too; 05 shows the wall's turnable rooms, closed beside open.
    await button(page, '이 벽에 맞는 문틀 벌 만들기').click()
    await expect(button(page, '문틀 벌')).toHaveAttribute('aria-pressed', 'true')
    await openPart(page, 'wall')
    await expect(page.getByLabel('벽 세트', { exact: true }).locator('option:checked')).toContainText('세 빛 돌')
    await openPart(page, 'states')
    await expect(page.getByText(/앞벽 낮게 아래·오른쪽/)).toBeVisible()
    await openPart(page, 'leaf')
    await page.getByLabel('문짝 재질', { exact: true }).selectOption({ label: '세 빛 돌 · 1판' })
    await page.getByLabel('벌 이름', { exact: true }).fill('quarter_gate')
    await shot('10-door-form')
    const walled = new Set(await listAssetIds(lib))
    await button(page, '에셋 만들기').click()
    // The door set opens on its 디자인 단계 with the wall set and the leaf as its 시안 (its stages run as top-down's do;
    // tests/unit/w96QuarterDoor.test.ts takes it through 05 and the send).
    await expect(page.getByRole('heading', { name: '디자인', level: 1 })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('button', { name: /^시안 1 .*벽 세트 · 세 빛 돌 벽 1판 문짝 재질 · 세 빛 돌 1판/ })).toBeVisible()
    const door = (await listAssetIds(lib)).filter((id) => !walled.has(id))
    expect(door).toHaveLength(1)
    expect(await readTileRequest(await openAsset(lib, door[0]))).toMatchObject({ settings: { kind: 'door', door: { view: 'quarter', tileSize: T, wall: made[0], exitSet: 'quarter_gate' } } })
    await shot('10-door-design')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
