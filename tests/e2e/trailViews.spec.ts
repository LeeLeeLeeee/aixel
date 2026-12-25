import { expect, test, _electron as electron, type Locator, type Page } from '@playwright/test'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { tiltedSize } from '../../src/core/trailPicture'
import { snakeCharacter } from '../fixtures/snake'
import { walkerCharacter, WALKER_SIZE } from '../fixtures/walkerCharacter'
import { writeTestSettings } from './taskFixture'

type Camera = 'quarter' | 'side'
const middle = async (at: Locator): Promise<[number, number]> => {
  const box = (await at.boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2]
}
async function drag(page: Page, from: Locator, dx: number, dy: number): Promise<void> {
  const [x, y] = await middle(from)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  await page.mouse.up()
}
const numbers = async (at: Locator): Promise<number[]> => (await at.getAttribute('aria-label'))!.match(/-?\d+(?=,|$)/g)!.map(Number)

async function onTrail(make: (lib: Library) => Promise<AssetHandle>, called: string, check: (page: Page, sent: () => Promise<Record<string, unknown>>, shot: (name: string) => Promise<void>) => Promise<void>, label: string): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w223-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정원')
    const asset = await make(lib)
    const userData = join(temp, 'electron')
    await writeTestSettings(userData, { agyDraw: false })
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: called, exact: true }).first().click()
      await page.locator('.ws-map [data-tab="trail"]').click()
      const shots = process.env.W219_SHOTS
      await check(page, async () => {
        const bundle = gameExportDir(lib.root, asset.meta.assetId)
        if (shots) await cp(bundle, join(shots, `bundle-${label}`), { recursive: true })
        expect(JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')).version).toBe(4)
        return JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8')).trail
      }, async (name) => { if (shots) await page.screenshot({ path: join(shots, `${label}-${name}.png`) }) })
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function send(page: Page): Promise<void> {
  const next = page.locator('.ws-next')
  await next.filter({ hasText: '확정' }).click()
  await expect(page.locator('.ws')).toContainText('1판 확정')
  await next.filter({ hasText: '게임에 보내기' }).click()
  await next.filter({ hasText: /^보내기$/ }).click()
  await expect(page.getByRole('region', { name: '보낸 묶음' })).toBeVisible()
}

const PRESS: Record<Camera, [string, number, number][]> = {
  quarter: [['shell', 47, 40], ['upper_front_right', 61, 54], ['lower_front_right', 66, 70]],
  side: [['shell', 47, 38], ['upper_front_right', 63, 53], ['lower_front_right', 67, 69]]
}

for (const camera of ['quarter', 'side'] as const) {
  test(`W223: ${camera} 캐릭터의 06 부위로 다리로 걷는 몸을 만들고, 몸 높이와 발을 끌어 고쳐 v4로 보낸다`, async () => {
    await onTrail((lib) => walkerCharacter(lib, camera), '보라딱지', async (page, sent, shot) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws')
      const joint = (id: string) => page.locator(`[data-joint="${id}"]`)
      const name = (word: string) => page.getByRole('button', { name: word, exact: true })
      await page.getByRole('group', { name: '이동 방식' }).getByRole('button', { name: '다리로 걷기' }).click()
      const pictures = page.getByRole('group', { name: '자를 그림' })
      await pictures.getByRole('button', { name: '부위', exact: true }).click()

      // Only what was drawn along the floor of a quarter view can be turned level, and that is how it comes.
      const level = name('대각선 펴기')
      if (camera === 'side') await expect(level).toHaveCount(0)
      else {
        await expect(level).toHaveAttribute('aria-pressed', 'true')
        await level.click()
        await expect(level).toHaveAttribute('aria-pressed', 'false')
        await shot('1-as-drawn')
        await level.click()
      }
      const rig = page.locator('.trail-rig')
      const across = camera === 'side' ? WALKER_SIZE : tiltedSize({ width: WALKER_SIZE, height: WALKER_SIZE }, -1).width
      for (const [part, x, y] of PRESS[camera]) {
        const box = (await rig.boundingBox())!
        const px = box.width / across
        await page.mouse.click(box.x + box.width / 2 + (x - (WALKER_SIZE - 1) / 2) * px, box.y + box.height / 2 + (y - (WALKER_SIZE - 1) / 2) * px)
        await expect(page.locator(`.trail-rig-part[data-shape="${part}.base"]`)).toHaveAttribute('data-part', /head|body|tail/)
      }
      await shot('2-parts')
      await next.filter({ hasText: '이 부위로 만들기' }).click()

      // The body stands over its feet, the far legs behind it and the near ones before it.
      await expect(state).toContainText('다리 4')
      await shot('3-legs')
      const layers = await page.locator('.trail-walk > *').evaluateAll((all) => all.map((node) => (node as HTMLElement).dataset.leg ?? (node.tagName === 'IMG' ? 'body' : '')).filter(Boolean))
      const at = layers.indexOf('body')
      expect([layers.slice(0, at).map((leg) => Number(leg) % 2), layers.slice(at + 1).map((leg) => Number(leg) % 2)]).toEqual([[0, 0], [1, 1]])

      // Pulled down, the body goes nearer to its feet; hips stay on it.
      const raise = page.locator('.trail-raise')
      const hips = await Promise.all([0, 1, 2, 3].map((leg) => numbers(joint(`hip-${leg}`))))
      const feet = await Promise.all([0, 1, 2, 3].map((leg) => numbers(joint(`foot-${leg}`))))
      await drag(page, raise, 0, 30)
      await expect.poll(async () => (await numbers(joint('foot-0')))[1]).toBeLessThan(feet[0][1])
      const lower = feet[0][1] - (await numbers(joint('foot-0')))[1]
      expect(await Promise.all([0, 1, 2, 3].map((leg) => numbers(joint(`foot-${leg}`))))).toEqual(feet.map(([x, y]) => [x, y - lower]))
      expect(await Promise.all([0, 1, 2, 3].map((leg) => numbers(joint(`hip-${leg}`))))).toEqual(hips)
      await shot('4-lower')
      await name('되돌리기').click()
      await expect.poll(() => numbers(joint('foot-0'))).toEqual(feet[0])

      // A foot takes the one across along: mirrored on a floor that is seen, on the same line from the side.
      await joint('foot-0').focus()
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowUp')
      await expect.poll(() => numbers(joint('foot-0'))).toEqual([feet[0][0] - 1, feet[0][1] - 1])
      expect(await numbers(joint('foot-1'))).toEqual([feet[1][0] - 1, feet[1][1] + (camera === 'side' ? -1 : 1)])
      expect((await numbers(joint('foot-3')))[1]).toBe(feet[3][1] - (camera === 'side' ? 1 : 0))
      await name('되돌리기').click()
      await name('되돌리기').click()
      await expect.poll(() => numbers(joint('foot-0'))).toEqual(feet[0])

      await name('다리 한 쌍 더하기').click()
      await expect(state).toContainText('다리 6')
      await shot('5-six')
      await expect(page.locator('.trail-foot[data-short]')).toHaveCount(0)

      await next.filter({ hasText: '움직여 보기' }).click()
      const canvas = page.locator('.trail-move')
      const picture = () => canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())
      const first = await picture()
      await expect.poll(picture).not.toBe(first)
      await page.waitForTimeout(900)
      await shot('6-move')
      const [x, y] = await middle(canvas)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 220, y + 90, { steps: 4 })
      await page.waitForTimeout(500)
      await shot('7-led-left')
      await expect.poll(async () => { const now = await picture(); await page.waitForTimeout(150); return now === await picture() }, { timeout: 15_000 }).toBe(true)
      await page.mouse.up()
      await send(page)
      expect(await sent()).toMatchObject({ kind: 'walk', count: 6 })
    }, `walk-${camera}`)
  })

  test(`W223: ${camera} 뱀을 그림에서 나누고 붙여, 그 시점의 바닥에서 움직여 보고 v4로 보낸다`, async () => {
    await onTrail((lib) => snakeCharacter(lib, camera), '초록뱀', async (page, sent, shot) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws')
      const joint = (id: string) => page.locator(`[data-joint="${id}"]`)
      await expect(next).toHaveText('이대로 나누기')
      await shot('1-cut')
      await next.click()
      for (const [from, to] of [['head-back', 'body-front'], ['tail-front', 'body-back']]) {
        const [a, b] = [await middle(joint(from)), await middle(joint(to))]
        await drag(page, joint(from), b[0] - a[0], b[1] - a[1])
      }
      await expect(state).toContainText('2 / 2 연결')
      await shot('2-joined')
      await next.click()
      await expect(state).toContainText('작업본 · 몸통 9')
      const tail = page.locator('.trail-tail-end')
      const start = await middle(tail)
      await expect.poll(async () => { const now = await middle(tail); return Math.hypot(now[0] - start[0], now[1] - start[1]) }).toBeGreaterThan(40)
      await shot('3-move')
      await page.waitForTimeout(2600)
      await shot('4-move-later')
      await page.getByRole('button', { name: '멈추기', exact: true }).click()
      await tail.focus()
      await page.keyboard.press('ArrowRight')
      await expect(state).toContainText('작업본 · 몸통 10')
      await send(page)
      expect(await sent()).toMatchObject({ kind: 'snake', count: 10 })
    }, `snake-${camera}`)
  })
}
