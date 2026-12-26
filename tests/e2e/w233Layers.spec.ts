import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { LAYERS_STAGE } from '../../src/shared/characterLayers'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'

requirePrereqs('python', 'onboarding')

/** The picture's top third as one layer over the rest, so any character can be taken apart. */
function halves(picture: Rgba) {
  const scarf = blankImage(picture.width, picture.height), tunic = blankImage(picture.width, picture.height)
  const drawn = Array.from({ length: picture.width * picture.height }, (_, i) => i).filter((i) => picture.data[i * 4 + 3])
  const top = Math.floor(drawn[0] / picture.width), low = Math.floor(drawn.at(-1)! / picture.width), line = top + Math.floor((low - top) / 3)
  for (const i of drawn) {
    const x = i % picture.width, y = Math.floor(i / picture.width)
    setPixel(y <= line ? scarf : tunic, x, y, pixelAt(picture, x, y))
  }
  const at = drawn.find((i) => Math.floor(i / picture.width) === top + 2)!
  return { scarf, tunic, point: { x: at % picture.width, y: Math.floor(at / picture.width) } }
}

async function prepare(name: string) {
  const { fixture, assetId, open } = await tallCopy(name)
  const asset = await openAsset(fixture.library, assetId)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const { document } = (await touch.latestVersion())!
  const picture = await renderFrame(document, { blobs: asset.blobs }, document.frames[0].id, BODY_KINDS)
  const parts = halves(picture)
  const dir = join(fixture.library.root, '..'), layers = join(dir, 'layers'), mode = join(dir, 'mode')
  await mkdir(layers)
  for (const id of ['tunic', 'scarf'] as const) await writeFile(join(layers, `${id}.png`), encodePng(parts[id]))
  await writeFile(join(layers, 'order.json'), JSON.stringify(['tunic', 'scarf']))
  await writeFile(mode, 'good')
  for (const tool of ['claude', 'codex']) {
    const file = join(dir, 'bin', tool)
    await writeFile(file, `#!/bin/sh\nLAYERS='${layers}' LAYERS_MODE='${mode}' exec '${process.env.AIXEL_TEST_PYTHON}' '${resolve('tests/fixtures/fake-layers-ai.py')}' "$@"\n`)
    await chmod(file, 0o755)
  }
  const press = async (page: Page): Promise<void> => {
    const box = (await page.locator('.ed-hit').boundingBox())!
    await page.mouse.click(box.x + (parts.point.x + 0.5) * box.width / picture.width, box.y + (parts.point.y + 0.5) * box.height / picture.height)
  }
  return { fixture, assetId, asset, open, touch, parts, mode, press }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shot = async (page: Page, name: string): Promise<void> => {
  const dir = process.env.W233_LAYER_SHOTS
  if (!dir) return
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

test('W233 레이어: 틀린 나누기는 받지 않고, 나눈 레이어 하나를 다시 그려 손질 새 판과 함께 확정한다', async () => {
  test.setTimeout(120_000)
  const { asset, open, touch, mode, press } = await prepare('W233 레이어')
  const before = (await touch.latestVersion())!.version
  await writeFile(mode, 'bad')
  await open(async (page, app) => {
    await button(page, '톨').first().click()
    await page.locator('.ws-map .ws-tab[data-tab="layers"]').click()
    await page.locator('.ws-next').click()
    await expect(page.getByText('나눈 레이어를 받지 않았습니다', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.lw-art path')).toBeVisible()
    await shot(page, 'refused')
    await writeFile(mode, 'mend')
    await page.locator('.ws-next').click()
    await expect(page.locator('.pp-card')).toBeVisible({ timeout: 30_000 })
    await press(page)
    await expect(page.locator('.pp-card strong')).toHaveText('두건')
    await button(page, '이 레이어만 다시 그리기 · AI').click()
    await page.getByLabel('무엇으로 바꿀지').fill('초록 두건')
    await button(page, '다시 그리기').click()
    await expect(page.getByText('나머지 레이어는 그대로입니다.')).toBeVisible({ timeout: 30_000 })
    await shot(page, 'redrawn')
    await page.locator('.ws-next').click()
    await expect(page.locator('.pp-card')).toBeVisible()
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
    await button(page, '레이어 확정').click()
    await expect.poll(async () => (await touch.latestVersion())!.version).toBe(before + 1)
  })
  const layers = (await new StageStore<PixelDocument>(asset, LAYERS_STAGE).latestVersion())!
  expect(layers.inputs).toMatchObject([{ stageId: '04-touch', version: before + 1 }])
})

test('W233 부위 바꾸기: 레이어 없는 컷을 그 자리에서 나누고, 한 컷의 새 두건을 모든 컷에 옮긴다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, asset, open, parts, press } = await prepare('W233 부위 바꾸기')
  const { stage } = await oldPlan(fixture.library, assetId, { name: '걷기', cuts: planCuts(3), loop: true })
  const kept = join(stage.dir, 'cut-layers')
  await open(async (page) => {
    await button(page, '톨').first().click()
    await page.locator('.ws-map').getByText('걷기').first().click()
    await button(page, '부위 바꾸기').click()
    await expect(page.getByText('레이어 없음').first()).toBeVisible()
    await shot(page, 'cut-without-layers')
    await page.locator('.ws-next').click()
    await expect(page.locator('.pp-card')).toBeVisible({ timeout: 30_000 })
    // The three cuts are the same picture: one set of layers serves them all.
    expect(await readdir(kept)).toHaveLength(1)
    await press(page)
    await expect(page.locator('.pp-card strong')).toHaveText('두건')
    await button(page, '이 레이어만 다시 그리기 · AI').click()
    await page.getByLabel('무엇으로 바꿀지').fill('초록 두건')
    await button(page, '다시 그리기').click()
    await expect(page.getByText('나머지 레이어는 0칸 바뀌었습니다.')).toBeVisible({ timeout: 30_000 })
    await page.locator('.ws-next').click()
    await expect(page.locator('.pp-card')).toBeVisible()
    await press(page)
    await button(page, '이 레이어만 다시 그리기 · AI').click()
    await button(page, '모든 컷').click()
    await page.getByRole('group', { name: '견본' }).getByRole('button', { name: '1컷' }).click()
    await expect(page.locator('.ws-next')).toHaveText('2컷에 넣기')
    await shot(page, 'moved')
    await page.locator('.ws-next').click()
    await expect(page.locator('.pp-card')).toBeVisible()
  })
  const { document } = await stage.readDraft()
  const pictures = await Promise.all(document.frames.map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, BODY_KINDS)))
  for (const picture of pictures) {
    expect(Buffer.from(picture.data)).toEqual(Buffer.from(pictures[0].data))
    expect(pixelAt(picture, parts.point.x, parts.point.y)).not.toBe(pixelAt(parts.scarf, parts.point.x, parts.point.y))
  }
})
