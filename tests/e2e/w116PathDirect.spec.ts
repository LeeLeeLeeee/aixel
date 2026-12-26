/** W116: 길 편집의 직접 조작. 실제 마우스와 키보드로 끌고, 저장한 경로 파일로도 확인한다. */
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createMotion } from '../../src/core/stages/motions'
import { EFFECT_PATH_IPC, type TipTrack } from '../../src/shared/effectPaths'
import { writeFile } from 'node:fs/promises'

test.describe.configure({ mode: 'parallel' })
const shots = process.env.W116_SHOTS
const DARK = '#14121a'
const RED = '#c0602e'

/** 32×32 인형과 세 컷(80, 120, 100ms) 동작. */
async function library(temp: string): Promise<string> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, 'lib'), '길 직접 조작')
  const image = blankImage(32, 32)
  for (let y = 6; y < 30; y++) for (let x = 12; x < 20; x++) setPixel(image, x, y, y < 12 ? RED : DARK)
  const png = join(temp, 'doll.png')
  await writeFile(png, encodePng(image))
  const { assetId } = await importPicture(lib, png, { name: '기사', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  await new StageStore<PixelDocument>(asset, '04-touch').commitVersion('human')
  const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '베기', description: '벱니다', frameCount: 3, loop: false })
  const base = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!.document
  const first = base.frames[0].id
  await new StageStore<PixelDocument>(asset, stageId).createDraft({
    ...base,
    frames: [{ id: first, durationMs: 80 }, { id: 'c2', durationMs: 120 }, { id: 'c3', durationMs: 100 }],
    layers: base.layers.map((layer) => 'cels' in layer ? { ...layer, cels: { ...layer.cels, c2: layer.cels[first], c3: layer.cels[first] } } : layer)
  } as PixelDocument, 'human')
  return lib.root
}

async function withPath(run: (page: Page, app: ElectronApplication, root: string) => Promise<void>): Promise<void> {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w116-path-'))
  try {
    const root = await library(temp)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.locator('.lib-main')).toBeVisible()
      await run(page, app, root)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
const openPath = async (page: Page): Promise<void> => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('aixel:open-path', { detail: {} })))
  await expect(page.getByTestId('path-timing')).toContainText('동작 컷 1에서 시작')
}
const button = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true })
async function drag(page: Page, target: Locator, dx: number, dy: number, release = true): Promise<void> {
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 })
  if (release) await page.mouse.up()
}
async function savedPath(page: Page, root: string, name: string): Promise<{ closed?: boolean; points: { x: number; y: number; tMs?: number }[]; backdrop: { startCut?: number; facing?: string; width: number } }> {
  await button(page, '판으로 저장').click()
  const save = page.getByRole('dialog', { name: '경로 저장' })
  await save.getByLabel('경로 이름').fill(name)
  await save.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '이 경로 사용' })).toBeVisible()
  const [entry] = await readdir(join(root, 'paths'))
  return JSON.parse(await readFile(join(root, 'paths', entry, '1.json'), 'utf8'))
}
async function fits(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1440, 900], [1280, 760]] as const) {
    await page.setViewportSize({ width, height })
    await expect(page.getByTestId('path-canvas')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}`).toBe(0)
    if (shots) await page.screenshot({ path: join(shots, `path-${name}-${width}.png`) })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('시간줄: 막대를 끌면 시작 컷, 끝을 끌면 재생 시간, 눈금은 장면 시각', async () => {
  await withPath(async (page, _app, root) => {
    await openPath(page)
    await button(page, '컷마다 누르기').click()
    const canvas = page.getByTestId('path-canvas')
    const room = (await canvas.boundingBox())!
    for (const x of [0.6, 0.65, 0.7]) await canvas.click({ position: { x: room.width * x, y: room.height * 0.3 } })
    const where = page.getByTestId('path-where')
    await expect(where).toContainText('/ 200ms')
    const bar = button(page, '경로 막대 끌기'), end = button(page, '재생 시간 끌기')
    const starts = page.getByRole('group', { name: '시작 컷', exact: true })
    const start = (n: number) => starts.getByRole('radio', { name: `${n}컷`, exact: true })
    const undo = button(page, '되돌리기')
    const px = (await bar.boundingBox())!.width / 200

    await drag(page, bar, 75 * px, 0)
    await expect(start(2)).toBeChecked()
    await undo.click()
    await expect(start(1)).toBeChecked()
    await drag(page, bar, 200 * px, 0, false)
    await expect(start(3)).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(start(1)).toBeChecked()
    await page.mouse.up()
    await bar.focus()
    await page.keyboard.press('ArrowRight')
    await expect(start(2)).toBeChecked()
    await undo.click()
    await expect(start(1)).toBeChecked()

    // 컷 3의 끝(300ms)에 붙고, 멀면 10ms씩.
    await drag(page, end, 100 * px - 4, 0)
    await expect(where).toContainText('/ 300ms')
    await undo.click()
    await expect(where).toContainText('/ 200ms')
    await drag(page, end, 51 * px, 0, false)
    await expect(where).toContainText('/ 250ms')
    if (shots) await page.screenshot({ path: join(shots, 'path-drag-length.png') })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(where).toContainText('/ 200ms')
    await end.focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Shift+ArrowRight')
    await expect(where).toContainText('/ 290ms')
    await undo.click()
    await undo.click()
    await expect(where).toContainText('/ 200ms')

    // 눈금의 200ms 자리를 누르면 컷 3.
    const ruler = page.getByRole('slider', { name: '시간', exact: true })
    const span = (await bar.boundingBox())!
    const at = (await ruler.boundingBox())!
    await page.mouse.move(span.x + 1, at.y + at.height - 7)
    await page.mouse.down()
    await page.mouse.move(span.x + 150 * px, at.y + at.height - 7, { steps: 5 })
    await page.mouse.up()
    await expect(where).toHaveText(/^컷 2 · 1(4[5-9]|5[0-5]) \/ 200ms$/)
    await fits(page, 'timed')
    await drag(page, bar, 75 * px, 0)
    const saved = await savedPath(page, root, '시간줄 길')
    expect(saved.backdrop.startCut).toBe(2)
    expect(saved.points.map(({ tMs }) => tMs)).toEqual([0, 80, 200])
  })
})

test('그림을 누르기: 손은 따라가기, 캐릭터는 보는 쪽', async () => {
  await withPath(async (page, app) => {
    const track: TipTrack = { ok: true, heightPx: 24, cuts: 3, tips: [
      { boneId: 'hand_r', label: '오른손', points: [{ x: 14, y: -20, tMs: 0 }, { x: 18, y: -12, tMs: 80 }, { x: 10, y: -4, tMs: 200 }] },
      { boneId: 'hand_l', label: '왼손', points: [{ x: -14, y: -16, tMs: 0 }, { x: -10, y: -10, tMs: 80 }] }
    ] }
    await app.evaluate(({ ipcMain }, [channel, value]) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => ({ ok: true, value }))
    }, [EFFECT_PATH_IPC.tipTrack, track] as const)
    await openPath(page)
    const canvas = page.getByTestId('path-canvas')
    const facing = page.getByRole('group', { name: '보는 쪽' })
    await page.getByText('경로 옵션', { exact: true }).click()
    const hand = button(page, '왼손 따라가기')
    const press = async (target: Locator): Promise<void> => {
      const box = (await target.boundingBox())!
      await page.mouse.click(box.x + 9, box.y + 9)
    }
    await expect(hand).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'path-hands.png') })
    await press(hand)
    await expect(page.getByTestId('path-where')).toContainText('/ 80ms')
    await expect(hand).toHaveAttribute('aria-pressed', 'true')
    await press(button(page, '오른손 따라가기'))
    await expect(page.getByTestId('path-where')).toContainText('/ 200ms')
    await button(page, '되돌리기').click()
    await expect(page.getByTestId('path-where')).toContainText('/ 80ms')

    // 두 손의 가운데, 발에서 조금 위는 캐릭터의 몸.
    const [left, right] = [(await hand.boundingBox())!, (await button(page, '오른손 따라가기').boundingBox())!]
    const body = { x: (left.x + right.x) / 2 + 9, y: (left.y + right.y) / 2 + 9 + 30 }
    await page.mouse.click(body.x, body.y)
    await expect(facing.getByRole('button', { name: '왼쪽' })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => (await hand.boundingBox())!.x).toBeGreaterThan(right.x - 40)
    await button(page, '되돌리기').click()
    await expect(facing.getByRole('button', { name: '오른쪽' })).toHaveAttribute('aria-pressed', 'true')
    // 빈 곳을 누르면 바뀌지 않는다.
    const room = (await canvas.boundingBox())!
    await page.mouse.click(room.x + room.width * 0.9, room.y + 40)
    await expect(facing.getByRole('button', { name: '오른쪽' })).toHaveAttribute('aria-pressed', 'true')

    // 손에서 시작해 끌면 따라가지 않고 그 획을 그린다.
    await button(page, '재생하며 끌기').click()
    const from = (await hand.boundingBox())!
    const clockStart = Date.now()
    await page.clock.install({ time: clockStart })
    await page.clock.pauseAt(clockStart + 1000)
    await page.mouse.move(from.x + 9, from.y + 9)
    await page.mouse.down()
    for (let i = 1; i <= 8; i++) {
      await page.clock.runFor(12)
      await page.mouse.move(from.x + 9 + i * 12, from.y + 9 + i * 4)
    }
    await page.mouse.up()
    await page.clock.resume()
    await expect(button(page, '재생하며 끌기')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('path-where')).not.toContainText('/ 80ms')
  })
})

test('이펙트 모양: 캔버스 모서리와 끝점', async () => {
  await withPath(async (page, _app, root) => {
    await openPath(page)
    await button(page, '이펙트 모양').click()
    await button(page, '점 잇기').click()
    const canvas = page.getByTestId('path-canvas')
    const room = (await canvas.boundingBox())!
    const cell = Math.min(room.width, room.height) / 56
    const spots = [[-20, -10], [10, -20], [20, 10], [-5, 20]] as const
    for (const [x, y] of spots) await canvas.click({ position: { x: room.width / 2 + x * cell, y: room.height / 2 + y * cell } })
    const count = page.getByTestId('path-timing')
    await expect(count).toHaveText('점 4개')
    const size = page.getByTestId('path-size')
    const corner = button(page, '캔버스 크기 손잡이')
    const undo = button(page, '되돌리기')

    await drag(page, corner, 9 * cell, 0)
    await expect(size).toHaveText('캔버스 64×64px')
    await undo.click()
    await expect(size).toHaveText('캔버스 48×48px')
    await drag(page, corner, -9 * cell, -9 * cell, false)
    await expect(size).toHaveText('캔버스 32×32px')
    await expect(page.getByTestId('path-message')).toContainText('테두리로 옮김')
    if (shots) await page.screenshot({ path: join(shots, 'path-canvas-size.png') })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(size).toHaveText('캔버스 48×48px')
    await corner.focus()
    await page.keyboard.press('ArrowRight')
    await expect(size).toHaveText('캔버스 64×64px')
    await undo.click()
    await expect(size).toHaveText('캔버스 48×48px')

    const closed = button(page, '닫힌 선')
    const end = button(page, '끝점 손잡이')
    const toStart = [(spots[0][0] - spots[3][0]) * cell, (spots[0][1] - spots[3][1]) * cell] as const
    await drag(page, end, toStart[0] + 5, toStart[1] - 4, false)
    await expect(page.locator('.path-held')).toHaveText('놓으면 닫힌 선')
    if (shots) await page.screenshot({ path: join(shots, 'path-close.png') })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(count).toHaveText('점 4개')
    await expect(closed).toHaveAttribute('aria-pressed', 'false')
    await drag(page, end, ...toStart)
    await expect(count).toHaveText('점 3개')
    await expect(closed).toHaveAttribute('aria-pressed', 'true')
    // 끌어내면 다시 열리고 끝점이 생긴다.
    await drag(page, button(page, '닫힌 선 열기 손잡이'), 60, 40)
    await expect(count).toHaveText('점 4개')
    await expect(closed).toHaveAttribute('aria-pressed', 'false')
    await undo.click()
    await expect(count).toHaveText('점 3개')
    await undo.click()
    await expect(count).toHaveText('점 4개')
    // 단추는 점을 그대로 둔다.
    await closed.click()
    await expect(count).toHaveText('점 4개')
    await undo.click()
    await end.focus()
    await page.keyboard.press('Shift+ArrowUp')
    await undo.click()
    await fits(page, 'shape')
    await drag(page, end, ...toStart)
    const saved = await savedPath(page, root, '닫은 모양')
    expect(saved.closed).toBe(true)
    expect(saved.points).toEqual(spots.slice(0, 3).map(([x, y]) => ({ x, y })))
  })
})
