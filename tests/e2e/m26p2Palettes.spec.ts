import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createPalette } from '../../src/core/palette'
import { createCharacter } from '../../src/core/stages'

const shots = process.env.AIXEL_E2E_SHOTS

async function swatches(page: Page): Promise<string[]> {
  return page.getByRole('region', { name: '색 목록', exact: true }).locator('button.ed-swatch:not(.pal-add)').evaluateAll((list) => list.map((b) => b.getAttribute('aria-label') ?? ''))
}

// M26 P2: make a palette on the library card, add, remove and move colors, see who is told before saving v2, keep the
// version on a new name alone, and be refused deleting a palette an asset uses.
test('palette card and editor: v2 after a color edit, same version on a rename, delete refused while used', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    await page.getByRole('tab', { name: '팔레트', exact: true }).click()
    const card = page.getByRole('region', { name: '팔레트', exact: true })
    await expect(card).toContainText('아직 팔레트가 없습니다')
    await card.getByLabel('새 팔레트 이름').fill('숲')
    await card.getByRole('button', { name: '만들기' }).click()

    // The editor: 「라이브러리 › 팔레트 › 숲」, the empty palette's two colors.
    await expect(page.locator('h1:visible')).toHaveText('숲')
    await expect(page.locator('.top')).toContainText('팔레트')
    await expect(page.locator('.sub')).toContainText('1판 · 2색')
    const first = await swatches(page)
    expect(first).toHaveLength(2)

    // Add two colors, take out the first, then drag the last onto the first place.
    const value = page.getByLabel('색 값')
    await page.getByRole('button', { name: '색 더하기' }).click()
    await value.fill('#3a7a3a')
    await page.getByRole('button', { name: '색 더하기' }).click()
    await value.fill('#c0a060')
    expect(await swatches(page)).toEqual([...first, '#3a7a3a', '#c0a060'])
    await page.getByRole('button', { name: first[0], exact: true }).click()
    await page.getByRole('button', { name: '이 색 빼기' }).click()
    expect(await swatches(page)).toEqual([first[1], '#3a7a3a', '#c0a060'])
    await page.getByRole('button', { name: '#c0a060' }).dragTo(page.getByRole('button', { name: first[1], exact: true }))
    expect(await swatches(page)).toEqual(['#c0a060', first[1], '#3a7a3a'])

    // Saving the changed colors shows who is told, then the second press saves v2.
    const save = page.locator('button.pal-save')
    await expect(save).toHaveText('저장 → 2판')
    await save.click()
    const note = page.locator('.pal-note')
    await expect(note).toContainText(/1판 → 2판, 바뀐 색 \d+개, 이 팔레트를 쓰는 에셋 0개에 알림이 뜹니다/)
    if (shots) await page.screenshot({ path: join(shots, '2-editor-preview.png') })
    await save.click()
    await expect(note).toContainText('2판으로 저장했습니다')
    await expect(page.locator('.sub')).toContainText('2판 · 3색')

    // A new name alone saves under 「저장」 and keeps v2.
    await page.getByLabel('팔레트 이름').fill('숲 팔레트')
    await expect(save).toHaveText('저장')
    await save.click()
    await expect(note).toContainText('판은 2판 그대로')
    await expect(page.locator('h1:visible')).toHaveText('숲 팔레트')

    // The card shows the new name and v2.
    await page.locator('.top').getByRole('button', { name: '라이브러리' }).click()
    await page.getByRole('tab', { name: '팔레트', exact: true }).click()
    await expect(card.locator('.pal-row')).toContainText('숲 팔레트')
    await expect(card.locator('.pal-row')).toContainText('2판 · 3색 · 쓰는 에셋 0 · 게임 0')
    if (shots) await card.screenshot({ path: join(shots, '1-card.png') })

    // The character is made with the palette (its request keeps a copy); deleting it is refused with that asset named.
    const request = join(asset.dir, 'character-request.json')
    const spec = JSON.parse(await readFile(request, 'utf8')) as Record<string, unknown>
    // The palette's current version file (palettes/<paletteId>.json), as the asset's request keeps it.
    const file = (await readdir(join(lib.root, 'palettes'))).find((name) => name.endsWith('.json'))!
    const { paletteId, version, colors } = JSON.parse(await readFile(join(lib.root, 'palettes', file), 'utf8')) as { paletteId: string; version: number; colors: string[] }
    expect(version).toBe(2)
    await writeFile(request, JSON.stringify({ ...spec, palette: { paletteId, version, colors } }, null, 2))
    await card.getByRole('button', { name: '숲 팔레트' }).click()
    await expect(page.getByRole('region', { name: '이 팔레트를 쓰는 에셋' })).toContainText('기사')
    await page.getByRole('button', { name: '팔레트 지우기' }).click()
    await expect(note).toContainText('지울 수 없습니다')
    await expect(note).toContainText('에셋: 기사 2판')
    if (shots) await page.screenshot({ path: join(shots, '3-editor-delete-refused.png') })
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('the palette card lists unreadable IDs beside healthy palettes and clears the warning after repair', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-palette-card-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await createPalette(lib, '숲')
    const broken = await createPalette(lib, '깨진 색')
    const path = join(libraryPaths.palettes(lib.root), `${broken.paletteId}.json`)
    const saved = await readFile(path)
    await writeFile(path, '{')
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.getByRole('tab', { name: '팔레트', exact: true }).click()
    const card = page.getByRole('region', { name: '팔레트', exact: true })
    const warning = card.getByText(`읽지 못한 팔레트 1개 · ${broken.paletteId}`, { exact: true })
    await expect(card.getByRole('button', { name: '숲', exact: true })).toBeVisible()
    await expect(warning).toBeVisible()
    if (shots) await card.screenshot({ path: join(shots, '4-card-unreadable.png') })

    await writeFile(path, saved)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(card.getByRole('button', { name: '깨진 색', exact: true })).toBeVisible()
    await expect(warning).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
