import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createPalette, savePalette } from '../../src/core/palette'
import { createCharacter } from '../../src/core/stages'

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
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const dungeon = await createPalette(lib, '던전', [DARK, RED, WHITE])
    await createPalette(lib, '숲', [DARK, BLUE])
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

    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // ── 에셋 줄 경고 ──
    const warning = `팔레트 ${dungeon.paletteId}이 v1에서 v2로 바뀜 · 이 에셋은 v1 기준`
    const row = page.locator('tr.asset-row', { hasText: '기사' })
    await expect(row.locator('.hint-warn')).toHaveText(warning)
    await shot(page, 'p3-asset-row-warning')

    // ── 새 에셋 양식의 팔레트 칸 ──
    const side = page.locator('.lib-side')
    await page.locator('#new-request').fill('횃불을 든 고블린 정찰병')
    await side.locator('details.new-more > summary').click()
    const box = side.locator('#new-palette')
    await expect(box.locator('option')).toHaveText(['던전 v2 (프로필)', '숲 v1', '고르지 않음 (시안에서 제안)'])
    await expect(box).toHaveValue('profile')
    await expect(side.locator('#new-palette-hint')).toHaveText('3색. 시안을 이 색으로 바꾸고, 에셋에 이 색 목록을 복사해 둡니다. 게임은 v1을 쓰는 중')
    await expect(side.locator('.palette-strip span')).toHaveCount(3)
    await expect(side.locator('details.new-more > summary')).toContainText('팔레트 던전 v2')
    await box.scrollIntoViewIfNeeded()
    await shot(page, 'p3-new-asset-palette')

    // Picking another palette or none keeps the rows below in place.
    const below = side.locator('#new-directions')
    const y = (await below.boundingBox())?.y
    await box.selectOption({ label: '숲 v1' })
    await expect(side.locator('.palette-strip span')).toHaveCount(2)
    await expect(side.locator('details.new-more > summary')).toContainText('팔레트 숲 v1')
    expect((await below.boundingBox())?.y).toBe(y)
    await box.selectOption({ label: '고르지 않음 (시안에서 제안)' })
    await expect(side.locator('.palette-strip span')).toHaveCount(0)
    await expect(side.locator('#new-palette-hint')).toHaveText('팔레트 없이 만듭니다. 픽셀 단계가 고른 시안에서 색을 제안합니다.')
    expect((await below.boundingBox())?.y).toBe(y)
    await shot(page, 'p3-new-asset-palette-none')

    // A prop has the box too (D3); its 2D 그림 has none.
    await side.getByRole('button', { name: '소품', exact: true }).click()
    await expect(side.locator('#new-palette')).toHaveCount(1)
    await side.getByRole('button', { name: '2D 그림', exact: true }).click()
    await expect(side.locator('#new-palette')).toHaveCount(0)
    await side.getByRole('button', { name: '픽셀', exact: true }).click()

    // ── 단계 화면 경고 (D6b) ──
    await row.locator('.name-link').click()
    await expect(page.locator('.asset-line .hint-warn')).toHaveText(warning)
    await shot(page, 'p3-stage-warning')
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
