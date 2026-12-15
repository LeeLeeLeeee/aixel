/// <reference lib="dom" />

import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { addLayer } from '../../src/core/methods/pixel/docChanges'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import type { CellEdit } from '../../src/core/methods/pixel/tools'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

const size = 24
const red = '#cc3333'
const blue = '#3344cc'
const green = '#33cc33'
const upperName = '초록 윗 레이어'
const effects = [
  { key: 'dither', title: '두 색 섞기', action: '섞기' },
  { key: 'outline', title: '외곽선 그리기', action: '그리기' }
] as const

async function withEditor(cover: boolean, run: (page: Page, stage: StageStore<PixelDocument>) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u4-effects-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'picture.png')
    const image = blankImage(size, size)
    for (let y = 2; y < size - 2; y++) {
      for (let x = 2; x < size - 2; x++) setPixel(image, x, y, x < size / 2 ? red : blue)
    }
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(lib, png, { name: '검증 그림', palette: ['#111111', red, blue, green] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const doc = (await stage.readDraft()).document
    const first = doc.frames[0].id
    const duplicate = duplicateFrame(doc, first)
    await stage.applyEdit({ author: 'tool:test', reason: '두 번째 컷', baseHash: documentHash(doc), changes: duplicate.changes })
    if (cover) {
      const current = (await stage.readDraft()).document
      const upper = addLayer(current, 'pixel', upperName)
      // The upper layer covers the mix along the seam and the outline along the top.
      const cells: CellEdit[] = []
      for (let y = 1; y < size - 2; y++) {
        for (let x = 1; x < size - 1; x++) {
          if ((x >= 10 && x <= 13) || y <= 2) cells.push({ x, y, before: null, after: green })
        }
      }
      const fill: CellsChange = { type: 'cells', layerId: upper.layerId, frameId: first, cells }
      await stage.applyEdit({
        author: 'tool:test', reason: upperName, baseHash: documentHash(current),
        changes: [...upper.changes, fill]
      })
    }
    await stage.commitVersion('human')

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '검증 그림', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      await page.locator('.ed-pop-intro').getByRole('button', { name: '닫기', exact: true }).click()
      if (cover) await page.locator('.ed-layer-name').filter({ hasNotText: upperName }).click()
      await run(page, stage)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function openEffect(page: Page, effect: typeof effects[number]): Promise<Locator> {
  const tools = page.getByRole('navigation', { name: '도구' })
  if (effect.key === 'dither') {
    const region = page.getByRole('toolbar', { name: '고른 영역' })
    if (!await region.isVisible()) {
      await tools.getByRole('button', { name: '사각형 선택', exact: true }).click()
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('캔버스가 보이지 않습니다')
      const zoom = box.width / size
      await page.mouse.move(box.x + 2.5 * zoom, box.y + 2.5 * zoom)
      await page.mouse.down()
      await page.mouse.move(box.x + 21.5 * zoom, box.y + 21.5 * zoom, { steps: 5 })
      await page.mouse.up()
    }
    await region.getByRole('button', { name: /^섞기/ }).click()
  } else {
    await tools.getByRole('button', { name: effect.title, exact: true }).click()
  }
  const panel = page.getByRole('dialog', { name: effect.title })
  await expect(panel.getByRole('button', { name: effect.action, exact: true })).toBeEnabled()
  await expect(page.locator('.ed-fx-tag-on')).toBeVisible()
  return panel
}

function originalCels(doc: PixelDocument) {
  const layer = doc.layers[0]
  if (layer.kind !== 'pixel') throw new Error('원본 레이어에 컷 그림이 없습니다')
  return layer.cels
}

async function shot(page: Page, name: string): Promise<void> {
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
}

async function picture(page: Page): Promise<number[]> {
  return page.locator('.ed-art > div.ed-layer > canvas.ed-layer').evaluate(async (canvas: HTMLCanvasElement, cells) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const image = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    const pixels = new Uint32Array(image.data.buffer)
    const zoom = canvas.width / cells
    return Array.from({ length: cells * cells }, (_, index) => {
      const x = Math.floor((index % cells + 0.5) * zoom)
      const y = Math.floor((Math.floor(index / cells) + 0.5) * zoom)
      return pixels[y * canvas.width + x]
    })
  }, size)
}

for (const effect of effects) {
  test(`${effect.title} 창은 컷을 바꾸면 닫히고 다시 열어 적용한 컷만 저장한다`, async () => {
    await withEditor(false, async (page, stage) => {
      const before = (await stage.readDraft()).document
      const [first, second] = before.frames
      const underlay = page.getByRole('button', { name: '밑바탕 색 (U)' })
      await underlay.click()
      const panel = await openEffect(page, effect)
      await expect(underlay).toHaveAttribute('aria-pressed', 'true')
      await underlay.click()
      await expect(underlay).toHaveAttribute('aria-pressed', 'false')
      await page.getByRole('button', { name: '다음 컷 보기' }).click()
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 2')
      await shot(page, `${effect.key}-cut-switch`)
      await expect(panel).toBeHidden()
      await expect(page.locator('.ed-fx-tag')).toBeHidden()
      expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(before))

      await openEffect(page, effect)
      await panel.getByRole('button', { name: effect.action, exact: true }).click()
      const previous = originalCels(before)
      const readCels = async () => originalCels((await stage.readDraft()).document)
      await expect.poll(async () => (await readCels())[second.id].image.hash).not.toBe(previous[second.id].image.hash)
      expect((await readCels())[first.id]).toEqual(previous[first.id])
    })
  })

  test(`${effect.title} 결과 미리 보기는 윗 레이어가 있어도 적용 후 화면과 같다`, async () => {
    await withEditor(true, async (page, stage) => {
      const before = (await stage.readDraft()).document
      const panel = await openEffect(page, effect)
      await panel.getByRole('button', { name: '결과 그대로', exact: true }).click()
      const preview = await picture(page)
      await shot(page, `${effect.key}-result-preview`)
      await panel.getByRole('button', { name: effect.action, exact: true }).click()
      await expect.poll(async () => documentHash((await stage.readDraft()).document)).not.toBe(documentHash(before))
      await expect(panel).toBeHidden()
      const applied = await picture(page)
      await shot(page, `${effect.key}-applied`)
      expect(preview.filter((color, index) => color !== applied[index])).toHaveLength(0)
    })
  })
}

test('부위가 없는 그림에서 가려진 곳 보기는 윗 레이어를 흐리게 한다', async () => {
  await withEditor(true, async (page) => {
    const covered = 2 * size + 2
    const uncovered = 4 * size + 4
    const before = await picture(page)
    await page.getByRole('button', { name: '더 보기', exact: true }).click()
    const hidden = page.getByRole('button', { name: /^가려진 곳 보기/ })
    await hidden.click()
    await expect(hidden).toHaveAttribute('aria-pressed', 'true')
    const faded = await picture(page)
    expect(faded[covered]).not.toBe(before[covered])
    expect(faded[uncovered]).toBe(before[uncovered])
    await hidden.click()
    expect((await picture(page))[covered]).toBe(before[covered])
  })
})

test('외곽선 미리 보기는 설정이 바뀌면 그리며 그대로 두면 다시 그리지 않는다', async () => {
  await withEditor(false, async (page) => {
    await page.evaluate(() => {
      const clearRect = CanvasRenderingContext2D.prototype.clearRect
      CanvasRenderingContext2D.prototype.clearRect = function (x, y, width, height) {
        if (this.canvas.matches('.ed-art > div.ed-layer > canvas.ed-layer')) this.canvas.dataset.draws = String(Number(this.canvas.dataset.draws ?? 0) + 1)
        clearRect.call(this, x, y, width, height)
      }
    })
    const panel = await openEffect(page, effects[1])
    await shot(page, 'outline-idle')
    const canvas = page.locator('.ed-art > div.ed-layer > canvas.ed-layer')
    const draws = () => canvas.evaluate((element: HTMLCanvasElement) => Number(element.dataset.draws ?? 0))
    await expect.poll(draws).toBeGreaterThan(0)
    const idleDraws = await canvas.evaluate(async (element: HTMLCanvasElement) => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const before = Number(element.dataset.draws)
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
      return Number(element.dataset.draws) - before
    })
    expect(idleDraws).toBe(0)
    const beforeSetting = await draws()
    await panel.getByRole('button', { name: '8방향', exact: true }).click()
    await expect.poll(draws).toBeGreaterThan(beforeSetting)
  })
})
