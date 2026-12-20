import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PICTURE_SET_STAGE } from '../../src/core/methods/pictureSet'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import { createPalette, readAssetPalette, savePalette } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { openNewAsset } from './newAsset'
import { toStageScreen, waitForTaskScreen } from './stageScreen'

// M26 P3: the new-asset form's 팔레트 box and the warning an asset made with an older palette version shows.
// AIXEL_E2E_SHOTS: save screenshots.
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const DARK = '#14121a'
const RED = '#c0602e'
const WHITE = '#ffffff'
const BLUE = '#2a5a7a'

test('M26 P3: palette box in the new-asset form, warning on the asset row and the stage screen', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m26p3-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const dungeon = await createPalette(lib, '던전', [DARK, RED, WHITE])
    await createPalette(lib, '숲', [DARK, BLUE])
    const broken = await createPalette(lib, '손상', [DARK, WHITE])
    await writeFile(join(libraryPaths.palettes(lib.root), `${broken.paletteId}.json`), '{')
    // The game linked v1; the library is at v2 now.
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', camera: 'side', referenceHeight: 48, tileSize: null,
      palette: [DARK, RED, WHITE], paletteRef: { paletteId: dungeon.paletteId, version: 1 }, style: null, characters: [], items: []
    })
    await createCharacter(lib.root, {
      name: '기사', request: '망토 기사', gameId: 'game-1', profileVersion: 1, palette: { paletteId: dungeon.paletteId, version: 1 }
    })
    // v2 drops white, which the 기사 copy has.
    await savePalette(lib, dungeon.paletteId, { name: '던전', colors: [DARK, RED, BLUE] })
    const png = join(temp, 'preview.png')
    const picture = blankImage(2, 2)
    setPixel(picture, 0, 0, BLUE)
    await writeFile(png, encodePng(picture))
    const source = await importPictureSet(lib, png, { kind: 'character', name: '시작 그림' })
    await new StageStore(source, PICTURE_SET_STAGE).commitVersion('human')

    await writeTestSettings(join(temp, 'user-data'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // ── 에셋 줄 경고 ──
    const warning = `팔레트 ${dungeon.paletteId}이 1판에서 2판으로 바뀜 · 이 에셋은 1판 기준`
    const row = page.locator('tr.asset-row', { hasText: '기사' })
    await expect(row.getByText('팔레트 확인', { exact: true })).toHaveAttribute('title', warning)
    await shot(page, 'p3-asset-row-warning')
    await page.getByRole('button', { name: '시작 그림', exact: true }).click()
    await expect(page.getByRole('button', { name: /^1판 처음 판/ })).toBeVisible()
    await expect(page.getByRole('button', { name: '게임에 보내기', exact: true })).toHaveCount(0)
    await page.locator('.top').getByRole('button', { name: '라이브러리' }).click()

    // ── 새 에셋 양식의 팔레트 칸 ──
    await openNewAsset(page)
    const side = page.locator('.new-screen')
    await page.locator('#new-request').fill('횃불을 든 고블린 정찰병')
    await side.locator('details.new-more > summary').click()
    const box = side.locator('#new-palette')
    await expect(box.locator('option')).toHaveText(['던전 2판 (프로필)', '숲 1판', '고르지 않음 (시안에서 제안)'])
    await expect(box).toHaveValue('profile')
    await expect(side.locator('#new-palette-hint')).toHaveText('3색 · 게임은 1판을 쓰는 중')
    await expect(side.locator('.palette-strip span')).toHaveCount(3)
    await expect(side.locator('details.new-more > summary')).toContainText('팔레트 던전 2판')
    await box.scrollIntoViewIfNeeded()
    await shot(page, 'p3-new-asset-palette')

    // Picking another palette or none keeps the rows below in place.
    const below = side.locator('#new-directions')
    const y = (await below.boundingBox())?.y
    await box.selectOption({ label: '숲 1판' })
    await expect(side.locator('.palette-strip span')).toHaveCount(2)
    await expect(side.locator('details.new-more > summary')).toContainText('팔레트 숲 1판')
    expect((await below.boundingBox())?.y).toBe(y)
    await box.selectOption({ label: '고르지 않음 (시안에서 제안)' })
    await expect(side.locator('.palette-strip span')).toHaveCount(0)
    await expect(side.locator('#new-palette-hint')).toHaveText('시안에서 제안')
    expect((await below.boundingBox())?.y).toBe(y)
    await shot(page, 'p3-new-asset-palette-none')

    // A prop has the box too (D3); its 2D 그림 has none.
    await side.getByRole('button', { name: '소품', exact: true }).click()
    await expect(side.locator('#new-palette')).toHaveCount(1)
    await side.getByRole('button', { name: '2D 그림', exact: true }).click()
    await expect(side.locator('#new-palette')).toHaveCount(0)
    await side.getByRole('button', { name: '픽셀', exact: true }).click()
    await side.getByRole('button', { name: '그만두기', exact: true }).click()

    // ── 단계 화면 경고 (D6b) ──
    await row.locator('.name-link').click()
    await toStageScreen(page, '디자인')
    await page.locator('.ws-character-name').click()
    await expect(page.locator('.ws-character-info .hint-warn')).toHaveText(warning)
    await page.locator('.ws-character-name').click()
    await shot(page, 'p3-stage-warning')

    // An unrelated corrupt palette must not prevent saving the current linked palette in the request.
    await page.locator('.top').getByRole('button', { name: '라이브러리' }).click()
    await openNewAsset(page)
    await page.locator('#new-request').fill('횃불을 든 고블린')
    await side.locator('details.new-more > summary').click()
    await side.locator('#new-name').fill('고블린')
    await side.locator('#new-design-source').selectOption({ label: '시작 그림 · 1판' })
    const before = new Set(await listAssetIds(lib))
    await page.getByRole('button', { name: '에셋 만들기', exact: true }).click()
    await waitForTaskScreen(page, '디자인 고르기')
    const made = (await listAssetIds(lib)).filter((id) => !before.has(id))
    expect(made).toHaveLength(1)
    const created = await openAsset(lib, made[0])
    expect(await readAssetInputs(created)).toMatchObject([{ slot: 'design', version: { assetId: source.meta.assetId, stageId: PICTURE_SET_STAGE, version: 1 } }])
    expect(await readAssetPalette(created)).toEqual({ paletteId: dungeon.paletteId, version: 2, colors: [DARK, RED, BLUE] })
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

for (const failure of ['list', 'linked'] as const) {
  test(`M26 P3: the new-asset form blocks creation after a ${failure} palette read failure`, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-palette-failure-'))
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined
    try {
      const lib = await createLibrary(join(temp, 'lib'), '시험')
      const palette = await createPalette(lib, '던전', [DARK, RED])
      await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), {
        schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', camera: 'side', referenceHeight: 48, tileSize: null,
        palette: [DARK, RED], paletteRef: { paletteId: palette.paletteId, version: 1 }, style: null, characters: [], items: []
      })
      await savePalette(lib, palette.paletteId, { name: '던전', colors: [DARK, BLUE] })
      const dir = libraryPaths.palettes(lib.root)
      if (failure === 'list') {
        await rm(dir, { recursive: true })
        await writeFile(dir, '폴더가 아님')
      } else {
        await writeFile(join(dir, `${palette.paletteId}.json`), '{')
      }

      await writeTestSettings(join(temp, 'user-data'))
      app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
      const page = await app.firstWindow()
      await openNewAsset(page)
      await page.locator('#new-request').fill('횃불을 든 고블린')
      await page.getByRole('button', { name: 'AI와 모델 고르기' }).click()
      await page.locator('#new-tool').selectOption('codex')
      await page.keyboard.press('Escape')
      await expect(page.locator('#new-palette-hint')).toHaveText(failure === 'list' ? '팔레트 목록 읽기 실패' : '게임 팔레트 읽기 실패')
      await expect(page.getByRole('button', { name: '시안 요청 · AI', exact: true })).toBeDisabled()
      const side = page.locator('.new-screen')
      await side.locator('details.new-more > summary').click()
      await expect(side.locator('#new-palette')).toBeDisabled()
      await expect(side.locator('.palette-strip span')).toHaveCount(0)
      await shot(page, `p3-${failure}-palette-unreadable`)
      expect(await listAssetIds(lib)).toEqual([])
    } finally {
      await app?.close()
      await rm(temp, { recursive: true, force: true })
    }
  })
}
