import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { changeTrail, openTrail } from '../../src/core/trail'
import { snakeCharacter, snakePicture, SNAKE_COLORS } from '../fixtures/snake'
import { confirmSnakeParts } from '../fixtures/snakeParts'
import { writeTestSettings } from './taskFixture'

const shot = async (page: Page, name: string) => {
  if (process.env.W219_SHOTS) await page.screenshot({ path: join(process.env.W219_SHOTS, `${name}.png`) })
}

async function onSnake(prepare: (asset: AssetHandle, target: { root: string; assetId: string }) => Promise<void>, check: (page: Page, asset: AssetHandle) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w221-parts-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정원')
    const asset = await snakeCharacter(lib)
    await prepare(asset, { root: lib.root, assetId: asset.meta.assetId })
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
      await check(page, asset)
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/** Presses cell (x, y) of the turned 64 × 64 picture. */
async function press(page: Page, x: number, y: number): Promise<void> {
  const box = (await page.locator('.trail-rig').boundingBox())!
  await page.mouse.click(box.x + (x + 0.5) * box.width / 64, box.y + (y + 0.5) * box.height / 64)
}

test('W221: 확정한 06 부위를 그림에서 눌러 머리, 몸통, 꼬리로 쓰고, 08은 방향대로 돌려 고르며, v4로 보낸다', async () => {
  await onSnake(async (asset) => {
    await confirmSnakeParts(asset)
    await confirmSnakeParts(asset, { facing: 'n' })
  }, async (page, asset) => {
    const next = page.locator('.ws-next')
    const state = page.locator('.ws')
    const pictures = page.getByRole('group', { name: '자를 그림' }).getByRole('button')
    const part = (id: string) => page.locator(`.trail-rig-part[data-shape="${id}.base"]`)
    // The picture to cut stays first; 06 and 08 are beside it.
    await expect(page.locator('.trail-box')).toHaveCount(3)
    await expect(pictures).toHaveCount(3)

    // 08, drawn going up, faces right after its own turn: the head is at the right.
    await pictures.nth(2).click()
    const [head, tail] = [(await part('head').boundingBox())!, (await part('tail_fin').boundingBox())!]
    expect(head.x).toBeGreaterThan(tail.x + tail.width)

    await pictures.nth(1).click()
    await expect(part('head')).toBeVisible()
    await expect(next).toHaveText('막힌 곳 보기')
    await expect(page.locator('.trail-rig-part[data-part]')).toHaveCount(0)
    await shot(page, '11-parts-start')
    await press(page, 52, 31)
    await expect(part('head')).toHaveAttribute('data-part', 'head')
    // The head lies over body_1 here, and is taken already.
    await press(page, 43, 31)
    await expect(part('body_1')).toHaveAttribute('data-part', 'body')
    // The tail is picked with the keyboard.
    await part('tail_fin').focus()
    await page.keyboard.press('Enter')
    await expect(part('tail_fin')).toHaveAttribute('data-part', 'tail')
    await shot(page, '12-parts-picked')
    await next.filter({ hasText: '이 부위로 만들기' }).click()

    await expect(state).toContainText('/ 2 연결')
    await shot(page, '13-parts-join')
    for (const id of ['head', 'tail']) {
      const picture = page.locator(`button.trail-part[data-part="${id}"]`)
      if (await picture.getAttribute('aria-pressed') === 'true') continue
      await picture.focus()
      await page.keyboard.press('Enter')
      await expect(picture).toHaveAttribute('aria-pressed', 'true')
    }
    // A joint moved here is kept while another part is picked again.
    const joint = page.locator('[data-joint="head-back"]')
    const before = await joint.getAttribute('aria-label')
    await joint.focus()
    await page.keyboard.press('ArrowRight')
    await expect(joint).not.toHaveAttribute('aria-label', before!)
    const moved = await joint.getAttribute('aria-label')
    await page.getByRole('button', { name: '그림 나누기', exact: true }).click()
    await expect(part('head')).toHaveAttribute('data-part', 'head')
    await expect(next).toHaveText('붙이기 →')
    await page.getByRole('group', { name: '고를 부위' }).getByRole('button', { name: '몸통' }).click()
    await press(page, 22, 31)
    await expect(part('body_2')).toHaveAttribute('data-part', 'body')
    await next.filter({ hasText: '이 부위로 만들기' }).click()
    await expect(joint).toHaveAttribute('aria-label', moved!)
    for (const id of ['head', 'tail']) {
      const picture = page.locator(`button.trail-part[data-part="${id}"]`)
      if (await picture.getAttribute('aria-pressed') === 'true') continue
      await picture.focus()
      await page.keyboard.press('Enter')
      await expect(picture).toHaveAttribute('aria-pressed', 'true')
    }
    await next.filter({ hasText: '움직여 보기' }).click()
    await page.getByRole('button', { name: '멈추기', exact: true }).click()
    await shot(page, '14-parts-move')
    await next.filter({ hasText: '확정' }).click()
    await expect(state).toContainText('1판 확정')
    await next.filter({ hasText: '게임에 보내기' }).click()
    await next.filter({ hasText: /^보내기$/ }).click()
    await expect(page.getByRole('region', { name: '보낸 묶음' })).toBeVisible()
    const bundle = gameExportDir(asset.lib.root, asset.meta.assetId)
    expect(JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')).version).toBe(4)
    expect((await readdir(bundle)).filter((file) => file.startsWith('trail-')).sort()).toEqual(['trail-body.png', 'trail-head.png', 'trail-tail.png'])
  })
})

test('W221: 원본에 새 판이 나오면 일부만 다시 잘라도 안내가 남고, 한 번에 모두 다시 만든다', async () => {
  const boxes = { tail: { x: 2, y: 22, width: 22, height: 20 }, body: { x: 20, y: 22, width: 24, height: 20 }, head: { x: 40, y: 18, width: 24, height: 28 } }
  await onSnake(async (asset, target) => {
    const cut = await changeTrail(target, { kind: 'cut', hash: (await openTrail(target)).hash, source: { stageId: '04-touch', frameId: 'f1', turns: 3 }, boxes })
    await changeTrail(target, { kind: 'edit', hash: cut.hash, doc: { count: 9, joined: { head: true, tail: true }, points: {} } })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const draft = await touch.readDraft()
    await touch.replaceDraft(pixelDocument(64, 64, [...SNAKE_COLORS], await asset.blobs.put(encodePng(snakePicture('#8bd450')), 'png')), 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
    await touch.commitVersion('human')
  }, async (page) => {
    const next = page.locator('.ws-next')
    const again = page.getByRole('button', { name: '최신 그림으로 다시 만들기', exact: true })
    await expect(next).toHaveText('막힌 곳 보기')
    await expect(again).toBeVisible()
    await shot(page, '15-behind')
    // Moving one box cuts that part from the newest picture; the other two are still old.
    await page.getByRole('button', { name: '그림 나누기', exact: true }).click()
    const corner = page.getByRole('button', { name: '머리 상자 왼쪽 위', exact: true })
    await corner.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(page.locator('.trail-box[data-part="head"] .trail-tag')).toContainText('25×28')
    await expect(again).toBeVisible()
    await again.click()
    await expect(again).toHaveCount(0)
    await page.getByRole('button', { name: '움직여 보기', exact: true }).click()
    await next.filter({ hasText: '확정' }).click()
    await expect(page.locator('.ws')).toContainText('1판 확정')
  })
})
