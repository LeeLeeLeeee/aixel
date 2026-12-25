import { expect, test, _electron as electron, type Locator, type Page } from '@playwright/test'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importPicture } from '../../src/core/importPicture'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { snakeCharacter, snakePicture, SNAKE_COLORS } from '../fixtures/snake'
import { openStage } from './w82Tabs'
import { writeTestSettings } from './taskFixture'

const shot = async (page: Page, name: string) => {
  if (process.env.W219_SHOTS) await page.screenshot({ path: join(process.env.W219_SHOTS, `${name}.png`) })
}

const middle = async (at: Locator): Promise<[number, number]> => {
  const box = (await at.boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2]
}

async function drag(page: Page, from: Locator, to: [number, number] | Locator, before?: () => Promise<void>): Promise<void> {
  const [x, y] = await middle(from)
  const [toX, toY] = Array.isArray(to) ? [x + to[0], y + to[1]] : await middle(to)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move((x + toX) / 2, (y + toY) / 2, { steps: 4 })
  await page.mouse.move(toX, toY, { steps: 4 })
  await before?.()
  await page.mouse.up()
}

test('W219: 뱀을 그림 위에서 나누고 붙여 움직여 본 뒤 v4로 보내고, 기본 동작만도 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w219-trail-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정원')
    const asset = await snakeCharacter(lib)
    const bundle = gameExportDir(lib.root, asset.meta.assetId)
    const json = async (name: string) => JSON.parse(await readFile(join(bundle, name), 'utf8'))
    const userData = join(temp, 'electron')
    await writeTestSettings(userData, { agyDraw: false })
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '초록뱀', exact: true }).first().click()
      await page.locator('.ws-map [data-tab="trail"]').click()
      const next = page.locator('.ws-next')
      const state = page.locator('.ws')
      const name = (word: string) => page.getByRole('button', { name: word, exact: true })
      const joint = (id: string) => page.locator(`[data-joint="${id}"]`)

      // 그림 나누기: the boxes are dragged on the picture; the head's corner makes its box taller.
      await expect(next).toHaveText('이대로 나누기')
      await shot(page, '1-cut-start')
      const head = page.locator('.trail-box[data-part="head"]')
      const size = await head.locator('.trail-tag').textContent()
      await drag(page, name('머리 상자 왼쪽 위'), [-40, -10])
      await expect(head.locator('.trail-tag')).not.toHaveText(size!)
      await drag(page, name('꼬리 상자 오른쪽 아래'), [30, 0])
      await shot(page, '2-cut-moved')
      await next.click()

      // 붙이기: a dot on its ring joins; the picture pulled away comes off; undo and redo go one step at a time.
      await expect(state).toContainText('0 / 2 연결')
      await expect(next).not.toHaveText('움직여 보기 →')
      await shot(page, '3-join-apart')
      await drag(page, joint('head-back'), joint('body-front'), () => expect(joint('head-back')).toContainText('붙이기'))
      await expect(state).toContainText('1 / 2 연결')
      await drag(page, page.locator('[data-part="tail"]'), await (async (): Promise<[number, number]> => {
        const [from, to] = [await middle(joint('tail-front')), await middle(joint('body-back'))]
        return [to[0] - from[0] + 10, to[1] - from[1] - 8]
      })())
      await expect(state).toContainText('2 / 2 연결')
      await shot(page, '4-joined')
      await drag(page, page.locator('[data-part="head"]'), [120, 0])
      await expect(state).toContainText('1 / 2 연결')
      await page.keyboard.press('ControlOrMeta+z')
      await expect(state).toContainText('2 / 2 연결')
      await page.keyboard.press('ControlOrMeta+z')
      await expect(state).toContainText('1 / 2 연결')
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await expect(state).toContainText('2 / 2 연결')

      // A joint moves by one px with an arrow key, and the body's two stay level.
      const spot = async (id: string) => (await joint(id).getAttribute('aria-label'))!.match(/(\d+), (\d+)/)!.slice(1).map(Number)
      const [x, y] = await spot('body-front')
      await joint('body-front').focus()
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowUp')
      await expect.poll(() => spot('body-front')).toEqual([x - 2, y - 1])
      expect((await spot('body-back'))[1]).toBe(y - 1)
      await shot(page, '5-joint-moved')
      for (let i = 0; i < 3; i++) await name('되돌리기').click()
      await expect.poll(() => spot('body-front')).toEqual([x, y])

      // 움직여 보기: it goes round the corners by itself, and its tail is pulled to change the body's length.
      await next.click()
      await expect(state).toContainText('작업본 · 몸통 9')
      const tail = page.locator('.trail-tail-end')
      const start = await middle(tail)
      await expect.poll(async () => { const now = await middle(tail); return Math.hypot(now[0] - start[0], now[1] - start[1]) }).toBeGreaterThan(40)
      await name('멈추기').click()
      await shot(page, '6-move')
      await tail.focus()
      await page.keyboard.press('ArrowRight')
      await expect(state).toContainText('작업본 · 몸통 10')
      const [tailX, tailY] = await middle(tail)
      const [left, top] = await page.locator('.trail-move').boundingBox().then((box) => [box!.x + box!.width / 2, box!.y + box!.height / 2])
      await drag(page, tail, [(left - tailX) * 2, (top - tailY) * 2])
      await expect(state).not.toContainText('작업본 · 몸통 10')
      await shot(page, '7-tail-pulled')
      await name('되돌리기').click()
      await expect(state).toContainText('작업본 · 몸통 10')
      await next.click()
      await expect(state).toContainText('1판 확정 · 몸통 10')
      await expect(next).toHaveText('게임에 보내기')
      await next.click()

      // 보내기: v4 with the three pictures, then the basic motions only as v2.
      const send = page.getByRole('region', { name: '이동 방식' })
      await expect(send).toContainText('경로 따라가기 1판 · 몸통 10')
      await shot(page, '8-send')
      await next.filter({ hasText: /^보내기$/ }).click()
      await expect(page.getByRole('region', { name: '보낸 묶음' })).toBeVisible()
      expect((await json('export.json')).version).toBe(4)
      expect((await json('asset.json')).trail).toMatchObject({ kind: 'snake', count: 10 })
      expect((await readdir(bundle)).filter((file) => file.startsWith('trail-')).sort()).toEqual(['trail-body.png', 'trail-head.png', 'trail-tail.png'])
      await send.getByRole('checkbox', { name: '기본 동작만 보내기' }).check()
      await expect(send).toContainText('1판은 보내지 않습니다')
      await next.filter({ hasText: /^보내기$/ }).click()
      await expect.poll(async () => (await json('export.json')).version).toBe(2)
      expect((await readdir(bundle)).some((file) => file.startsWith('trail-'))).toBe(false)
      await expect(page.getByRole('region', { name: '보낸 묶음' })).toBeVisible()
      await shot(page, '9-basic-only')
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W219: 옆보기 캐릭터의 단계 지도는 그대로다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w219-side-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정원')
    await snakeCharacter(lib, 'side')
    const userData = join(temp, 'electron')
    await writeTestSettings(userData, { agyDraw: false })
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '초록뱀', exact: true }).first().click()
      await expect(page.locator('.ws-map [data-tab="send"]')).toBeVisible()
      await expect(page.locator('.ws-map [data-tab="trail"]')).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W219: 단계 지도가 없는 옛 캐릭터도 메뉴에서 뱀을 만들어 보내기 칸에서 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w219-old-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정원')
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(snakePicture()))
    const { assetId } = await importPicture(lib, png, { name: '옛뱀', palette: [...SNAKE_COLORS] })
    const asset = await openAsset(lib, assetId)
    asset.meta.viewpoint = 'top-down'
    await saveAssetMeta(asset)
    await new StageStore(asset, '04-touch').commitVersion('human')
    const userData = join(temp, 'electron')
    await writeTestSettings(userData, { agyDraw: false })
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '옛뱀', exact: true }).first().click()
      // It opens on its old stage screen; the work screen with the menu is behind 「동작」.
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await openStage(page, /^이동 방식$/)
      const next = page.locator('.ws-next')
      await next.filter({ hasText: '이대로 나누기' }).click()
      for (const part of ['head', 'tail']) {
        await page.locator(`button[data-part="${part}"]`).focus()
        await page.keyboard.press('Enter')
      }
      await next.filter({ hasText: '움직여 보기' }).click()
      await next.filter({ hasText: '확정' }).click()
      await next.filter({ hasText: '게임에 보내기' }).click()
      const box = page.locator('.wa-side')
      await expect(box.getByRole('region', { name: '이동 방식' })).toContainText('경로 따라가기 1판 · 몸통 9')
      await shot(page, '10-old-character')
      await box.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(box).toContainText('1번째 묶음')
      expect(JSON.parse(await readFile(join(gameExportDir(lib.root, assetId), 'export.json'), 'utf8')).version).toBe(4)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
