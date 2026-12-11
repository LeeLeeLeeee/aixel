import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'

// M37f: 레이어 편집의 [직접 그리기]로 빈 물보라 레이어 한 컷을 2D 편집기에서 칠해 [레이어에 넣기] → 레이어 편집 미리
// 보기에 보임 → 위쪽 줄 [되돌리기]로 빈 레이어로 돌아감.
const ROCK = '#6b625a'
const DARK = '#14121a'
const SPRAY = '#e8f0f8'
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
}

/** Cells of the preview canvas that have the spray colour. */
async function sprayCells(page: Page): Promise<number> {
  return page.getByTestId('layer-stage').evaluate((canvas: HTMLCanvasElement, hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] === r && data[i + 1] === g && data[i + 2] === b && data[i + 3] === 255) n++
    return n
  }, SPRAY)
}

test('레이어 편집: [직접 그리기]로 물보라 한 컷을 칠해 넣고 미리 보기에 보인 뒤 [되돌리기]', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m37f-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, shadow: false, view: 'quarter', light: null, exitFrame: false } }
    })
    const rock = blankImage(80, 104)
    for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) setPixel(rock, x, y, ROCK)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(80, 104, [ROCK, DARK, SPRAY], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
      await page.locator('.strip-box[title="레이어 편집"]').click()
      const editor = page.getByTestId('layer-editor')
      await expect(editor).toBeVisible()
      await page.getByTestId('layer-row-spray').locator('.layer-pick').click()
      await page.getByRole('tab', { name: '움직임' }).click()
      await expect(editor.getByText('비어 있습니다. [그림 요청]으로 컷을 받거나 [직접 그리기]로 그립니다.')).toBeVisible()

      // 2D 편집기: 물보라 상자 크기의 빈 그림, 밑에 바탕이 깔림. 한 칸을 칠하고 레이어에 넣습니다.
      await editor.getByRole('button', { name: '직접 그리기', exact: true }).click()
      const put = page.getByRole('button', { name: '레이어에 넣기', exact: true })
      await expect(put).toBeVisible()
      await expect(page.locator('.ed-title')).toContainText('레이어 편집 · 물보라 컷')
      await page.getByRole('button', { name: SPRAY, exact: true }).click()
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no editor canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      for (const [x, y] of [[2, 2], [3, 2], [2, 3]]) await page.mouse.click(box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom)
      await shot(page, 'm37f-paint-editor')
      await put.click()

      // 레이어 편집으로 돌아와 물보라가 1컷이 되고, 혼자 보기 미리 보기에 칠한 색이 보입니다.
      await expect(editor).toBeVisible()
      await expect(page.getByTestId('layer-row-spray')).toContainText('1컷')
      await expect(page.getByTestId('layer-row-spray').locator('.layer-pick')).toHaveAttribute('aria-pressed', 'true')
      await editor.getByRole('button', { name: '멈춤', exact: true }).click()
      await editor.getByRole('button', { name: '검정', exact: true }).click()
      await page.getByTestId('layer-row-spray').getByRole('button', { name: /혼자/ }).click()
      await expect.poll(() => sprayCells(page)).toBeGreaterThan(0)
      await shot(page, 'm37f-paint-back')

      // [되돌리기]: 「물보라 그림 직접 그리기」 전으로, 빈 레이어가 됩니다.
      const undo = editor.getByRole('button', { name: '되돌리기', exact: true })
      await expect(undo).toHaveAttribute('title', '「물보라 그림 직접 그리기」 전으로 돌아갑니다.')
      await undo.click()
      await expect(page.getByTestId('layer-row-spray')).not.toContainText('1컷')
      await expect.poll(() => sprayCells(page)).toBe(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
