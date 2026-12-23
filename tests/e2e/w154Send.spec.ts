import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openTaskSend } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const shot = async (page: Page, name: string) => {
  if (process.env.W154_SHOTS) await page.screenshot({ path: join(process.env.W154_SHOTS, `${name}.png`) })
}

test('W154: 캐릭터와 소품을 두 게임에 번갈아 보내고 다시 열면 마지막에 보낸 게임이 보인다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w154-send-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '두 게임')
    const profile = (gameId: string) => join(libraryPaths.profiles(lib.root), `${gameId}.json`)
    for (const [gameId, name] of [['first', '첫 게임'], ['second', '둘째 게임']]) await writeJsonAtomic(profile(gameId), {
      schemaVersion: 1, gameId, name, version: 1, view: 'side', camera: 'side', referenceHeight: 32,
      tileSize: { width: 16, height: 16 }, palette: null, style: null, characters: [], items: []
    })
    const { asset: knight } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: 'first' })
    const body = blankImage(64, 64)
    for (let y = 16; y < 48; y++) for (let x = 20; x < 44; x++) setPixel(body, x, y, '#c0602e')
    const doc = pixelDocument(64, 64, ['#c0602e'], await knight.blobs.put(encodePng(body), 'png'))
    for (const stageId of ['02-pixel', '04-touch']) {
      const stage = new StageStore<PixelDocument>(knight, stageId)
      await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
      await stage.commitVersion('human')
    }
    const { asset: stone } = await createKindAsset({ root: lib.root, name: '묘비', request: '묘비', gameId: 'first', settings: { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side', light: null, exitFrame: false } } })
    const image = blankImage(16, 16)
    for (let y = 4; y < 16; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, '#c0602e')
    const finish = new StageStore<PixelDocument>(stone, '05-prop')
    await finish.createDraft({ ...pixelDocument(16, 16, ['#c0602e'], await stone.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'prop', anchor: { x: 8, y: 15 }, collision: { x: 4, y: 10, width: 8, height: 6 }, light: null } }, 'human')
    await finish.commitVersion('human')
    // The bundle numbers in the folder of the game the stone was made for, and in the other game's own folder.
    const stoneSent = () => Promise.all([undefined, 'second'].map(async (gameId) => {
      const text = await readFile(join(gameExportDir(lib.root, stone.meta.assetId, gameId), 'export.json'), 'utf8').catch(() => null)
      return text === null ? null : (JSON.parse(text) as { exportVersion: number }).exportVersion
    }))

    const userData = join(temp, 'electron')
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON, agyDraw: false }))
    const launch = async (run: (page: Page) => Promise<void>) => {
      const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
      try {
        const page = await app.firstWindow()
        await page.setViewportSize({ width: 1280, height: 760 })
        await run(page)
      } finally {
        await app.close()
      }
    }
    const open = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first().click()
    const game = (page: Page) => page.getByRole('combobox', { name: '받는 게임' })
    const next = (page: Page) => page.locator('.ws-next')

    await launch(async (page) => {
      await open(page, '묘비')
      await page.locator('.ws-tabs').getByRole('button', { name: /마무리/ }).first().click()
      await expect(next(page)).toHaveText('게임에 보내기')
      await next(page).click()
      await expect(next(page)).toHaveText('보냄')
      expect(await stoneSent()).toEqual([1, null])
      await game(page).selectOption('second')
      await expect(next(page)).toHaveText('게임에 보내기')
      await shot(page, 'd9-prop-other')
      // Picking a game sends nothing and is not remembered until a send goes through.
      await rm(profile('second'))
      await next(page).click()
      await expect(page.locator('.ws-note')).toContainText('게임에 보내지 못했습니다')
      expect(await stoneSent()).toEqual([1, null])
      await writeJsonAtomic(profile('second'), { ...JSON.parse(await readFile(profile('first'), 'utf8')), gameId: 'second', name: '둘째 게임' })
      await page.reload()
      await open(page, '묘비')
      await page.locator('.ws-tabs').getByRole('button', { name: /마무리/ }).first().click()
      await expect(game(page)).toHaveValue('')
      await game(page).selectOption('second')
      await next(page).click()
      await expect(next(page)).toHaveText('보냄')
      expect(await stoneSent()).toEqual([1, 2])
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()

      await open(page, '기사')
      await openTaskSend(page)
      await game(page).selectOption('second')
      await next(page).filter({ hasText: /^보내기$/ }).click()
      await expect(page.getByRole('region', { name: '보낸 묶음' })).toContainText('둘째 게임')
    })

    await launch(async (page) => {
      await open(page, '묘비')
      await page.locator('.ws-tabs').getByRole('button', { name: /마무리/ }).first().click()
      await expect(game(page)).toHaveValue('second')
      await expect(next(page)).toHaveText('보냄')
      // The game it was made for still has this version from the first send.
      await game(page).selectOption('')
      await expect(next(page)).toHaveText('보냄')
      expect(await stoneSent()).toEqual([1, 2])
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await open(page, '기사')
      await openTaskSend(page)
      await expect(game(page)).toHaveValue('second')
      await expect(page.getByRole('region', { name: '보낸 묶음' })).toContainText('둘째 게임')
      await shot(page, 'd9-character-last')
      // The other game still has nothing: it is judged on its own bundle.
      await game(page).selectOption('')
      await expect(next(page)).toHaveText('보내기')
    })

    await rm(profile('second'))
    await launch(async (page) => {
      await open(page, '기사')
      await openTaskSend(page)
      await expect(game(page)).toHaveValue('')
      await expect(next(page)).toHaveText('보내기')
      await expect(next(page)).toBeEnabled()
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
