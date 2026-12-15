import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openNewAsset } from './newAsset'

// M20 V4 (사용성 3차 11): a check off by the library default is named, and counted only where the asset has it.
// 색 덩어리 off as the new-asset default: the pixel form says 「색 덩어리 꺼 둠」, a 3D asset says 「검사: 모두 켬」. Turning a
// check off on that 3D asset and saving it as the default keeps 색 덩어리 in both files (review 4).
// AIXEL_E2E_SHOTS: save screenshots there.
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const DARK = '#14121a'
const LIGHT = '#f0c09a'

const offIn = async (path: string): Promise<string[]> => (JSON.parse(await readFile(path, 'utf8')) as { off: string[] }).off
/** No settings file yet: every check on. */
const offOrNone = (path: string): Promise<string[]> => offIn(path).catch(() => [])

test('M20 V4: 꺼 둔 검사를 이름으로, 그 에셋에 있는 것만 센다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m20v4-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, '그림.png')
    const image = blankImage(40, 40)
    for (let y = 4; y < 38; y++) for (let x = 10; x < 30; x++) setPixel(image, x, y, x === 10 || x === 29 ? DARK : LIGHT)
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(lib, png, { name: '픽셀 그림', palette: [DARK, LIGHT] })
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const summary = page.locator('.asset-checks > summary')
      const pop = page.locator('.asset-checks-pop')
      const more = page.locator('.new-more')
      const defaultsLine = more.getByText('검사: 라이브러리 기본으로 시작', { exact: false })

      // A pixel asset: 색 덩어리 off, then that becomes the new-asset default.
      await page.getByRole('button', { name: '픽셀 그림', exact: true }).click()
      await expect(summary).toHaveText('검사: 모두 켬')
      await summary.click()
      await pop.locator('.asset-checks-rules > summary').click()
      await pop.locator('label', { hasText: '색 덩어리' }).getByRole('checkbox').click()
      await expect(summary).toHaveText('검사: 색 덩어리 꺼 둠')
      await pop.getByRole('button', { name: '이 설정을 새 에셋 기본으로' }).click()
      await expect(pop).toContainText('라이브러리 기본 저장됨')
      expect(await offIn(join(lib.root, 'check-defaults.json'))).toEqual(['clusters'])
      await summary.click()

      // A 3D asset made after it starts from that default; 색 덩어리 is not one of its checks.
      const fox = await importScene(lib, { file: resolve('tests/fixtures/m9-3d', 'Fox.glb'), name: '여우' })
      const foxDir = fox.dir
      expect(await offIn(join(foxDir, 'check-settings.json'))).toEqual(['clusters'])

      // The new-asset form counts the default for the method picked.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await openNewAsset(page)
      await more.locator('summary').click()
      await expect(more).toContainText('검사: 라이브러리 기본으로 시작 · 색 덩어리 꺼 둠')
      await defaultsLine.scrollIntoViewIfNeeded()
      await shot(page, 'm20-11-form-pixel')
      await page.locator('.pill-row').getByRole('button', { name: '3D', exact: true }).click()
      await expect(defaultsLine).toHaveCount(0)
      await page.locator('.pill-row').getByRole('button', { name: '픽셀', exact: true }).click()
      await page.getByRole('button', { name: '그만두기', exact: true }).click()

      await page.getByRole('button', { name: '여우', exact: true }).click()
      await expect(summary).toHaveText('검사: 모두 켬')
      await summary.click()
      await expect(pop.getByRole('button', { name: '라이브러리 기본으로 맞추기' })).toBeDisabled()
      await shot(page, 'm20-11-scene-all-on')
      // Off on the 3D asset and saved as the default: 색 덩어리 stays in the asset and in the default.
      await pop.locator('.asset-checks-rules > summary').click()
      await pop.locator('label', { hasText: '떨어진 점' }).getByRole('checkbox').click()
      await expect(summary).toHaveText('검사: 떨어진 점 꺼 둠')
      expect((await offIn(join(foxDir, 'check-settings.json'))).sort()).toEqual(['clusters', 'stray'])
      await pop.getByRole('button', { name: '이 설정을 새 에셋 기본으로' }).click()
      await expect(pop).toContainText('라이브러리 기본 저장됨')
      expect((await offIn(join(lib.root, 'check-defaults.json'))).sort()).toEqual(['clusters', 'stray'])
      await summary.click()

      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await openNewAsset(page)
      await more.locator('summary').click()
      await expect(more).toContainText('검사: 라이브러리 기본으로 시작 · 색 덩어리, 떨어진 점 꺼 둠')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// Review M20 V4 중간 1: 「이 설정을 새 에셋 기본으로」 on an older 3D asset takes only the checks its list shows. Another
// kind's default changed after the asset was made stays as the library has it now, in both directions.
test('M20 V4: 오래된 3D 에셋에서 기본으로 저장해도 픽셀 검사 기본은 지금 값 그대로', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m20v4-old-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, '그림.png')
    const image = blankImage(40, 40)
    for (let y = 4; y < 38; y++) for (let x = 10; x < 30; x++) setPixel(image, x, y, x === 10 || x === 29 ? DARK : LIGHT)
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(lib, png, { name: '픽셀 그림', palette: [DARK, LIGHT] })
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    // Made before any default: every check on.
    const older = await importScene(lib, { file: resolve('tests/fixtures/m9-3d', 'Fox.glb'), name: '먼저 여우' })
    expect(await offOrNone(join(older.dir, 'check-settings.json'))).toEqual([])
    const defaults = join(lib.root, 'check-defaults.json')

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const summary = page.locator('.asset-checks > summary')
      const pop = page.locator('.asset-checks-pop')
      const openAssetNamed = async (name: string): Promise<void> => {
        await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await page.getByRole('button', { name, exact: true }).click()
      }
      const pixelColours = async (on: boolean): Promise<void> => {
        await openAssetNamed('픽셀 그림')
        await summary.click()
        await pop.locator('.asset-checks-rules > summary').click()
        await pop.locator('label', { hasText: '색 덩어리' }).getByRole('checkbox').click()
        await expect(summary).toHaveText(on ? '검사: 모두 켬' : '검사: 색 덩어리 꺼 둠')
        await pop.getByRole('button', { name: '이 설정을 새 에셋 기본으로' }).click()
        await expect(pop).toContainText('라이브러리 기본 저장됨')
        expect(await offIn(defaults)).toEqual(on ? [] : ['clusters'])
        await summary.click()
      }
      const saveFromFox = async (name: string): Promise<void> => {
        await openAssetNamed(name)
        await expect(summary).toHaveText('검사: 모두 켬')
        await summary.click()
        // Its list shows the same as the default: nothing to match, and saving keeps the pixel default as it is.
        await expect(pop.getByRole('button', { name: '라이브러리 기본으로 맞추기' })).toBeDisabled()
        await pop.getByRole('button', { name: '이 설정을 새 에셋 기본으로' }).click()
        await expect(pop).toContainText('라이브러리 기본 저장됨')
        await summary.click()
      }

      // 1. 색 덩어리 off as the default after the older 3D asset was made: saving from that asset keeps it off.
      await page.getByRole('button', { name: '픽셀 그림', exact: true }).click()
      await summary.click()
      await pixelColours(false)
      expect(await offIn(defaults)).toEqual(['clusters'])
      await saveFromFox('먼저 여우')
      expect(await offIn(defaults)).toEqual(['clusters'])

      // 2. A 3D asset made from that default keeps 색 덩어리 off in its file; turned back on as the default afterwards,
      // saving from that asset does not bring it back.
      const later = await importScene(lib, { file: resolve('tests/fixtures/m9-3d', 'Fox.glb'), name: '나중 여우' })
      expect(await offIn(join(later.dir, 'check-settings.json'))).toEqual(['clusters'])
      await pixelColours(true)
      expect(await offIn(defaults)).toEqual([])
      await saveFromFox('나중 여우')
      expect(await offIn(defaults)).toEqual([])
      // The asset's own hidden value is left alone.
      expect(await offIn(join(later.dir, 'check-settings.json'))).toEqual(['clusters'])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
