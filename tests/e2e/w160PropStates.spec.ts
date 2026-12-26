import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage } from '../../src/core/stages/state'
import { STAGE_IPC } from '../../src/shared/stages'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const DARK = '#2a1a12', WOOD = '#a8622e', LIGHT = '#d08a45', IRON = '#8a8f98', GOLD = '#f2c14e'
const PALETTE = [DARK, WOOD, LIGHT, IRON, GOLD]
const box = (image: Rgba, x: number, y: number, w: number, h: number, color: string) => {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setPixel(image, i, j, color)
}
function chest(): Rgba {
  const image = blankImage(32, 48)
  box(image, 4, 28, 24, 20, DARK)
  box(image, 5, 29, 22, 7, LIGHT)
  box(image, 5, 37, 22, 10, WOOD)
  for (const x of [8, 22]) box(image, x, 29, 2, 18, IRON)
  box(image, 14, 35, 4, 5, GOLD)
  return image
}
function pieces(): Rgba {
  const image = blankImage(32, 48)
  for (const [x, y, w] of [[3, 44, 9], [11, 41, 8], [18, 44, 11]]) { box(image, x, y, w, 48 - y, DARK); box(image, x + 1, y + 1, w - 2, 46 - y, WOOD) }
  return image
}

async function drop(on: Locator, png: Buffer) {
  const data = await on.page().evaluateHandle((text) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], 'state.png', { type: 'image/png' }))
    return transfer
  }, png.toString('base64'))
  await on.dispatchEvent('dragover', { dataTransfer: data })
  await on.dispatchEvent('drop', { dataTransfer: data })
}

test('소품의 상태를 빈 자리에서 만들고 AI와 PNG로 그려 게임에 보낸다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-states-'))
  const shots = process.env.W160_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '상태 그림')
    const { asset } = await createKindAsset({ root: lib.root, name: '나무 상자', request: '쇠 띠를 두른 나무 상자', gameId: null, settings: { kind: 'prop', prop: {
      footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 2, view: 'side', light: null, exitFrame: false } } })
    const image = await asset.blobs.put(encodePng(chest()), 'png')
    const finish = new StageStore<PixelDocument>(asset, '05-prop')
    const confirmFinish = async (x: number) => {
      const doc = { ...pixelDocument(32, 48, PALETTE, image), finish: { kind: 'prop' as const, anchor: { x, y: 48 }, collision: { x: 4, y: 36, width: 24, height: 12 }, light: null } }
      await finish.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, await finish.hasDraft() ? await finish.readDraft() : null)
      await finish.commitVersion('human')
    }
    await confirmFinish(16)
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '06-states' }

    const [user, bin] = [join(temp, 'user'), join(temp, 'bin')]
    await Promise.all([mkdir(user), mkdir(bin)])
    await writeFile(join(user, 'stage-settings.json'), JSON.stringify({ defaultTool: 'codex', agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }))
    // The fake AI opens the lid, and hands the picture back three cells to the right and two up.
    await writeFile(join(bin, 'codex'), ['#!/bin/sh', 'mkdir -p out', `"${process.env.AIXEL_TEST_PYTHON ?? 'python3'}" - <<'PYTHON'`,
      'from PIL import Image',
      'out = Image.open("base.png").convert("RGBA")',
      'lid = out.crop((4, 28, 28, 36))',
      'out.paste((42, 26, 18, 255), (4, 28, 28, 36))',
      'out.paste(lid, (4, 18))',
      'moved = Image.new("RGBA", out.size)',
      'moved.paste(out, (3, -2))',
      'moved.save("out/cut-1.png")',
      'PYTHON', 'printf \'%s\\n\' \'{"type":"turn.completed"}\''].join('\n') + '\n', { mode: 0o755 })
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    try {
      const page = await app.firstWindow()
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
      const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `w160-${name}.png`) }) }
      await page.setViewportSize({ width: 1440, height: 900 })
      await button('나무 상자').click()
      const looks = page.getByRole('group', { name: '소품의 모습' })
      await expect(looks.getByRole('button')).toHaveText(['지금 모습', '+열림', '+부서짐', '+뒤집힘'])
      const strip = page.getByRole('region', { name: '시간표' })
      expect((await strip.boundingBox())!.height).toBe(90)
      await shot('1-finish')

      await button('열림 만들기').click()
      const props = page.getByRole('region', { name: '상태 속성' })
      await expect(props.getByRole('heading')).toHaveText('열림')
      await expect(props).toContainText('아직 지금 모습과 같습니다')
      expect((await strip.boundingBox())!.height).toBe(180)
      await shot('2-copied')
      await props.getByRole('button', { name: /^그리기/ }).click()
      await expect(button('받기')).toBeVisible({ timeout: 30_000 })
      await shot('3-ai-result')
      await button('받기').click()
      await expect(props).toBeVisible()
      await expect(props).not.toContainText('아직 지금 모습과 같습니다')
      const opened = decodePng(Buffer.from((await openStage(target)).kindPanel!.propStates!.cells[0].preview!.split(',')[1], 'base64'))
      // Back on its own floor and column: the lower half is the present look's.
      const from = 36 * 32 * 4
      expect(Buffer.from(opened.data.subarray(from))).toEqual(Buffer.from(chest().data.subarray(from)))
      await shot('4-open')

      await drop(button('부서짐 만들기'), encodePng(pieces()))
      await expect(props.getByRole('heading')).toHaveText('부서짐')
      await expect(looks.getByRole('button')).toHaveText(['지금 모습', '열림', '부서짐', '+뒤집힘'])
      await shot('5-broken')
      await button(/확정/).first().click()
      await expect(button('게임에 보내기')).toBeEnabled()
      // The stage list read after this send comes back late, once 05 has been edited and confirmed below.
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const list = handlers.get(channel)!
        const held = globalThis as { releaseLists?: () => void; heldLists?: number }
        const released = new Promise<void>((done) => { held.releaseLists = done })
        held.heldLists = 0
        handlers.set(channel, async (...args) => { const reply = await list(...args); held.heldLists!++; await released; return reply })
      }, STAGE_IPC.list)
      await button('게임에 보내기').click()
      const dir = gameExportDir(lib.root, asset.meta.assetId)
      await expect.poll(async () => readFile(join(dir, 'prop.json'), 'utf8').catch(() => '')).toContain('states/broken.png')
      expect(decodePng(await readFile(join(dir, 'states/broken.png')))).toEqual(pieces())

      await looks.getByRole('button', { name: '열림' }).click()
      await expect(props.getByRole('heading')).toHaveText('열림')
      await looks.getByRole('button', { name: '지금 모습' }).click()
      await expect(page.getByRole('region', { name: '소품 속성' })).toBeVisible()

      // 05 confirmed again: 06 says so, and waits for the choice.
      await page.getByRole('button', { name: '기준점 X 직접 적기' }).click()
      await page.getByRole('spinbutton', { name: '기준점 X' }).fill('15')
      await page.keyboard.press('Enter')
      await button('2판으로 확정').click()
      await expect(page.locator('.ws-state')).toHaveText('2판 확정')
      // The folder watcher's own update of this confirm goes by first: nothing after the list puts the screen right.
      await page.waitForTimeout(1000)
      expect(await app.evaluate(() => {
        const held = globalThis as { releaseLists?: () => void; heldLists?: number }
        held.releaseLists!()
        return held.heldLists
      })).toBeGreaterThan(0)
      await page.waitForTimeout(1000)
      await expect(page.locator('.ws-state')).toHaveText('2판 확정')
      await expect(page.locator('.ws-info')).toContainText('기준점 15,')
      await looks.getByRole('button', { name: '열림' }).click()
      await expect(button('그대로 쓰기')).toBeVisible()
      await expect(button('새 판에서 다시')).toBeVisible()
      await expect(page.getByText('마무리 1판 → 2판 · 그림은 같고')).toBeVisible()
      await shot('6-new-finish')
      await button('그대로 쓰기').click()
      await expect(props).toBeVisible()
      await expect(button('2판으로 확정')).toBeEnabled()
      // Neither a list that comes late nor a push of before the change that comes after it (Electron does not keep their
      // order) may send the next change out on the old draft (W211).
      await app.evaluate(async ({ ipcMain, webContents }, { list, changed, target }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const read = handlers.get(list)!
        const [contents] = webContents.getAllWebContents()
        const { stages } = await read({ sender: contents }, target) as { stages: { def: { id: string } }[] }
        const old = stages.find(({ def }) => def.id === target.stageId)
        handlers.set(list, async (...args) => { const reply = await read(...args); await new Promise((done) => setTimeout(done, 700)); return reply })
        ;(globalThis as { pushOld?: () => void }).pushOld = () => contents.send(changed, old)
      }, { list: STAGE_IPC.list, changed: STAGE_IPC.changed, target })
      await button('지금 모습으로').click()
      await button('상태 지우기').click()
      await expect(looks.getByRole('button')).toHaveText(['지금 모습', '+열림', '부서짐', '+뒤집힘'])
      await expect(button('상태 지우기')).toBeEnabled()
      await page.waitForTimeout(1000)
      await app.evaluate(() => (globalThis as { pushOld?: () => void }).pushOld!())
      await page.waitForTimeout(100)
      await button('상태 지우기').click()
      await expect(page.getByRole('region', { name: '소품 속성' })).toBeVisible()
      await expect(looks.getByRole('button')).toHaveText(['지금 모습', '+열림', '+부서짐', '+뒤집힘'])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
