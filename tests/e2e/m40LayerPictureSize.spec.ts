import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { openStage as openStageTab } from './w82Tabs'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openStage, setLayered } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { stageBox } from '../../src/renderer/layers/layerModel'

const WATER = '#e8f0f8'
const ROCK = '#6b625a'
const canvasSize = { width: 80, height: 104 }

async function waterBounds(page: Page) {
  const { left, top } = stageBox(canvasSize)
  return page.getByTestId('layer-stage').evaluate((canvas: HTMLCanvasElement, { left, top, water }) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(water.slice(i, i + 2), 16))
    const scale = Number(canvas.dataset.scale)
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    let x0 = canvas.width, y0 = canvas.height, x1 = -1, y1 = -1, cells = 0
    for (let y = 0; y < canvas.height; y += scale) {
      for (let x = 0; x < canvas.width; x += scale) {
        const i = (y * canvas.width + x) * 4
        if (data[i] !== r || data[i + 1] !== g || data[i + 2] !== b || data[i + 3] !== 255) continue
        x0 = Math.min(x0, x)
        y0 = Math.min(y0, y)
        x1 = Math.max(x1, x)
        y1 = Math.max(y1, y)
        cells++
      }
    }
    return { x: x0 / scale - left, y: y0 / scale - top, width: (x1 - x0) / scale + 1, height: (y1 - y0) / scale + 1, cells }
  }, { left, top, water: WATER })
}

test('물줄기 마스크의 판을 자르고 18×70에서 24×84로 늘인 뒤 위치를 옮기고 되돌립니다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m40-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '시험 폭포', request: '폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, view: 'quarter', light: null, exitFrame: false } }
    })
    const rock = blankImage(canvasSize.width, canvasSize.height)
    setPixel(rock, 0, 103, ROCK)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(rock.width, rock.height, [ROCK, WATER], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-layers' }
    const opened = await openStage(target)
    const doc = opened.kindPanel!.layered!.doc
    const tile = blankImage(2, 2)
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) setPixel(tile, x, y, WATER)
    const mask = blankImage(19, 71)
    for (let y = 0; y < 70; y++) for (let x = 0; x < 18; x++) setPixel(mask, x, y, '#ffffff')
    setPixel(mask, 18, 70, '#ffffff')
    const maskHash = (await asset.blobs.put(encodePng(mask), 'png')).hash
    const patternHash = (await asset.blobs.put(encodePng(tile), 'png')).hash
    await setLayered(target, opened.draft!.documentHash, {
      ...doc,
      layers: doc.layers.map((item) => item.id === 'stream' && item.body.kind === 'scroll' ? {
        ...item, x: 31, y: 6,
        body: {
          ...item.body, width: mask.width, height: mask.height, mask: { hash: maskHash, ext: 'png' },
          pattern: { hash: patternHash, ext: 'png' }, patternWidth: 2, patternHeight: 2
        }
      } : item)
    }, '물줄기 시험 그림')

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '시험 폭포', exact: true }).click()
      await openStageTab(page, /^레이어 편집$/)

      const editor = page.getByTestId('layer-editor')
      const row = editor.getByTestId('layer-row-stream')
      await row.locator('.layer-pick').click()
      await expect(editor.getByRole('button', { name: '마스크 직접 그리기' })).toBeVisible()
      await row.getByRole('button', { name: /혼자/ }).click()
      await editor.getByRole('button', { name: '멈춤', exact: true }).click()
      await editor.getByRole('button', { name: '검정', exact: true }).click()
      const preview = (x: number, width: number, height: number, cells = width * height) =>
        expect.poll(() => waterBounds(page)).toEqual({ x, y: 6, width, height, cells })
      await preview(31, 19, 71, 18 * 70 + 1)

      const width = editor.getByLabel('마스크 가로')
      const height = editor.getByLabel('마스크 세로')
      const undo = editor.getByRole('button', { name: /^되돌리기 · / })
      await width.fill('18')
      await height.fill('70')
      const crop = editor.getByRole('button', { name: '판 크기 바꾸기', exact: true })
      await expect(crop).toHaveAccessibleDescription('판 크기를 줄이면 왼쪽 위를 기준으로 오른쪽·아래 픽셀이 잘립니다.')
      await crop.click()
      await preview(31, 18, 70)
      await expect(undo).toHaveAccessibleName('되돌리기 · 판 크기 바꾸기 18×70')

      // W232: 늘이기와 자리는 그림 위 손잡이의 이름표에 적습니다.
      const type = async (handle: string, tag: string, unit: string, value: string) => {
        await editor.getByRole('button', { name: handle, exact: true }).focus()
        await editor.getByRole('button', { name: `${tag} 직접 적기` }).click()
        await editor.getByRole('spinbutton', { name: `${tag}${unit}` }).fill(value)
        await page.keyboard.press('Enter')
      }
      await type('너비 손잡이', '너비', ' px', '24')
      await preview(31, 24, 70)
      await expect(undo).toHaveAccessibleName('되돌리기 · 늘이기·줄이기 24×70')
      await type('높이 손잡이', '높이', ' px', '84')
      await preview(31, 24, 84)
      await expect(undo).toHaveAccessibleName('되돌리기 · 늘이기·줄이기 24×84')
      const store = new StageStore<PixelDocument>(asset, '04-layers')
      const layer = (await store.readDraft()).document.layered!.layers.find(({ id }) => id === 'stream')!
      expect(layer).toMatchObject({ x: 31, y: 6, body: { kind: 'scroll', width: 24, height: 84, pattern: { hash: patternHash } } })
      if (layer.body.kind !== 'scroll' || !layer.body.mask) throw new Error('마스크가 필요합니다.')
      expect(decodePng(await asset.blobs.get(layer.body.mask))).toMatchObject({ width: 24, height: 84 })

      await type('물줄기 옮기기', '위치 X', '', '34')
      await preview(34, 24, 84)
      await editor.getByRole('button', { name: '그림 요청', exact: true }).click()
      const request = page.getByRole('dialog', { name: '물줄기 그림 요청' })
      const requestPreview = request.getByLabel('레이어 그림 미리 보기')
      await expect.poll(() => requestPreview.evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d')!
        return [33, 34, 57, 58].map((x) => ctx.getImageData(x, 6, 1, 1).data[3])
      })).toEqual([0, 255, 255, 0])
      await request.getByRole('button', { name: '닫기', exact: true }).click()

      await undo.click()
      await preview(31, 24, 84)
      await expect(undo).toHaveAccessibleName('되돌리기 · 늘이기·줄이기 24×84')
      await undo.click()
      await preview(31, 24, 70)
      await undo.click()
      await expect(width).toHaveValue('18')
      await expect(height).toHaveValue('70')
      await preview(31, 18, 70)
      await expect(undo).toHaveAccessibleName('되돌리기 · 판 크기 바꾸기 18×70')
      await undo.click()
      await expect(width).toHaveValue('19')
      await expect(height).toHaveValue('71')
      await preview(31, 19, 71, 18 * 70 + 1)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
