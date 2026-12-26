import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { frameFaults } from './frameFaults'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'

const shots = process.env.AIXEL_E4C_SHOTS

function canvasPixels(page: Page) {
  return page.evaluate(() => {
    const top = document.querySelector<HTMLCanvasElement>('canvas[aria-label="두께 0 px"]')!
    const thick = document.querySelector<HTMLCanvasElement>('canvas[aria-label="쿼터뷰 시험 맵"]')!
    const pixels = (canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    const before = pixels(top)
    const after = pixels(thick)
    const addedColors = new Set<string>()
    let changedTop = 0
    for (let i = 0; i < after.length; i += 4) {
      const rgba = after.slice(i, i + 4)
      if (before[i + 3] && rgba.some((channel, c) => channel !== before[i + c])) changedTop++
      if (!before[i + 3] && rgba[3]) addedColors.add(Array.from(rgba).join(','))
    }
    return { extraHeight: thick.height - top.height, changedTop, addedColors: [...addedColors] }
  })
}

test('W83 E4c: 게임 두께 6px의 양쪽 옆면, 설정 복원, 두께 0px의 16조각', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('쿼터뷰 두께')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const gameId = 'quarter-game'
  const profile = {
    schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'quarter', floorThickness: 6,
    tileSize: { width: 32, height: 16 }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  }
  const { root } = fixture.library
  const profilePath = join(libraryPaths.profiles(root), `${gameId}.json`)
  const name = '모래 발판'
  const slider = { left: '왼 옆면 밝기', right: '오른 옆면 밝기', drop: '덮개 내림' }
  const values = { left: 80, right: 40, drop: 1, color: '#a06432' }
  const open = async () => {
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
    await openStage(page, '경계 모양')
    await expect(currentStage(page)).toHaveText('경계 모양')
    return page
  }
  try {
    await writeTestSettings(fixture.userData)
    await writeJsonAtomic(profilePath, profile)
    const { asset } = await createKindAsset({
      root, name, request: name, gameId,
      settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'quarter', layout: 16,
        upper: { source: 'words', description: '마른 모래' }, lower: { source: 'words', description: '풀밭' } } }
    })
    const storedSides = async () => {
      const settings = (await readTileRequest(asset))?.settings
      return settings?.kind === 'tileset' ? settings.tileset.quarterSides : undefined
    }
    let page = await open()
    const wipe = page.getByRole('slider', { name: /밀어 보기/ })
    const map = page.getByRole('img', { name: '쿼터뷰 시험 맵' })
    const source = page.getByLabel('옆면 색 출처')
    await expect(page.getByText('게임 설정에서 바꿈', { exact: true })).toBeVisible()
    await expect(wipe).toBeVisible()
    expect(await storedSides()).toBeUndefined()
    await page.getByText('기본 모양', { exact: true }).click()
    await expect(page.getByRole('slider', { name: '구불거림' })).toBeVisible()
    await page.getByText('기본 모양', { exact: true }).click()
    const mode = page.getByRole('group', { name: '경계 모양 보기' })
    await mode.getByRole('button', { name: '조각', exact: true }).click()
    const sheetAtSix = await page.locator('[aria-label="16조각 크게"] img').evaluateAll((images) =>
      images.map((image) => image.getAttribute('src')))
    expect(sheetAtSix).toHaveLength(16)
    await mode.getByRole('button', { name: '맵', exact: true }).click()
    const wipeBounds = (await wipe.boundingBox())!
    await page.mouse.move(wipeBounds.x + 18 + (wipeBounds.width - 36) * 0.35, wipeBounds.y + wipeBounds.height / 2)
    await page.mouse.down()
    await page.mouse.move(wipeBounds.x + wipeBounds.width / 2, wipeBounds.y + wipeBounds.height / 2)
    await page.mouse.up()
    await expect(wipe).toHaveValue('50')
    await wipe.press('End')
    await expect(map).toHaveCSS('clip-path', 'inset(0px 0px 0px 100%)')
    await wipe.press('Home')
    await expect(map).toHaveCSS('clip-path', 'inset(0px 0px 0px 0%)')
    const initial = await canvasPixels(page)
    expect(initial.extraHeight).toBe(6)
    expect(initial.changedTop).toBe(0)
    expect(initial.addedColors.length).toBeGreaterThan(0)

    await page.getByRole('slider', { name: slider.left }).press('PageUp')
    for (let i = 0; i < 5; i++) await page.getByRole('slider', { name: slider.right }).press('ArrowLeft')
    // 덮개 내림 is dragged on the front face itself, at the map's own scale.
    const drop = page.getByRole('button', { name: slider.drop, exact: true })
    const at = (await drop.boundingBox())!
    const perPx = (await map.boundingBox())!.height / (await map.evaluate((canvas: HTMLCanvasElement) => canvas.height))
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 - perPx, { steps: 3 })
    await expect(page.locator('[data-tag="drop"]')).toContainText('2 px')
    await page.mouse.up()
    await expect.poll(async () => (await storedSides())?.drop).toBe(2)
    await drop.press('ArrowUp')
    await expect(source).toHaveValue('material')
    await source.selectOption('color')
    await page.getByLabel('옆면 색', { exact: true }).fill(values.color)
    await expect.poll(storedSides).toEqual(values)
    await expect.poll(async () => (await canvasPixels(page)).addedColors).toEqual(
      expect.arrayContaining(['128,80,40,255', '64,40,20,255'])
    )
    expect((await canvasPixels(page)).changedTop).toBe(0)
    await source.selectOption('material')
    await expect.poll(storedSides).toEqual({ left: values.left, right: values.right, drop: values.drop })
    await expect.poll(async () => (await canvasPixels(page)).addedColors).not.toContain('128,80,40,255')
    await source.selectOption('color')
    await page.getByLabel('옆면 색', { exact: true }).fill(values.color)
    await expect.poll(storedSides).toEqual(values)
    expect(await frameFaults(page)).toEqual([])

    await app?.close()
    page = await open()
    await expect(page.getByRole('button', { name: `${slider.drop} 직접 적기` })).toHaveText(`${values.drop} px`)
    for (const key of ['left', 'right'] as const) {
      await expect(page.getByRole('slider', { name: slider[key] })).toHaveAttribute('aria-valuenow', String(values[key]))
    }
    await expect(page.getByLabel('옆면 색', { exact: true })).toHaveValue(values.color)
    await expect(page.getByRole('slider', { name: /밀어 보기/ })).toHaveValue('35')
    if (shots) await page.screenshot({ path: join(shots, '01-quarter-6px.png') })
    expect(await frameFaults(page)).toEqual([])

    await app?.close()
    await writeJsonAtomic(profilePath, { ...profile, version: 2, floorThickness: 0 })
    page = await open()
    await expect(page.getByText('두께 없음', { exact: true })).toBeVisible()
    await expect(page.getByRole('slider', { name: /밀어 보기/ })).toHaveCount(0)
    const sheetAtZero = page.locator('[aria-label="16조각 크게"] img')
    await expect(sheetAtZero).toHaveCount(16)
    expect(await sheetAtZero.evaluateAll((images) => images.map((image) => image.getAttribute('src')))).toEqual(sheetAtSix)
    expect(await storedSides()).toEqual(values)
    await page.getByText('기본 모양', { exact: true }).click()
    if (shots) await page.screenshot({ path: join(shots, '02-quarter-0px.png') })
    expect(await frameFaults(page)).toEqual([])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
