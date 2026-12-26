import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'

const FIRE = '#df290c', WHITE = '#fdfdf8', SMOKE = '#555453'

/** 큰 불 100칸(가운데 흰색 4칸), 떨어진 불씨 6칸, 연기 40칸. */
function blaze() {
  const image = blankImage(32, 32)
  const fill = (x0: number, y0: number, w: number, h: number, color: string) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) setPixel(image, x, y, color)
  }
  fill(2, 2, 10, 10, FIRE)
  fill(6, 6, 2, 2, WHITE)
  fill(20, 4, 3, 2, FIRE)
  fill(4, 20, 10, 4, SMOKE)
  return image
}

test('W231: 컷 그림을 역할별로 나눠 보고, 고른 역할로 새 레이어 이펙트를 만든다', async () => {
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w231-roles-'))
  try {
    const root = join(temp, 'library')
    await createLibrary(root, '역할 시험')
    const { asset } = await createKindAsset({ root, name: '불꽃', request: '불꽃', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 2, durationMs: 100, loop: false } } })
    const image = await asset.blobs.put(encodePng(blaze()), 'png')
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    await first.createDraft(pixelDocument(32, 32, [FIRE, WHITE, SMOKE], image), 'human')
    await first.commitVersion('human')
    await prepareEffectWorkspace({ root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE })
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.getByRole('button', { name: '불꽃', exact: true }).first().click()
      await page.getByRole('button', { name: '역할별로 나누기', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '역할별로 나누기' })
      const counts = () => Promise.all(['flash', 'shard', 'body', 'smoke'].map((role) => dialog.getByTestId(`role-count-${role}`).textContent()))
      await expect.poll(counts).toEqual(['4칸', '6칸', '96칸', '40칸'])
      await dialog.getByRole('slider', { name: '파편 기준' }).fill('0')
      await expect.poll(counts).toEqual(['4칸', '0칸', '102칸', '40칸'])
      await dialog.getByRole('slider', { name: '파편 기준' }).fill('60')
      await dialog.getByRole('slider', { name: '연기 기준' }).fill('0')
      await expect.poll(counts).toEqual(['4칸', '46칸', '96칸', '0칸'])
      await dialog.getByRole('slider', { name: '연기 기준' }).fill('28')

      for (const role of ['번쩍임', '파편', '몸통']) await dialog.getByRole('checkbox', { name: role }).uncheck()
      await dialog.getByRole('textbox', { name: '새 이펙트 이름' }).fill('불꽃 연기')
      await dialog.getByRole('button', { name: '레이어 이펙트 만들기' }).click()
      await expect(dialog).toBeHidden()
      await expect(page.getByText('불꽃 연기', { exact: true }).first()).toBeVisible()
      await expect(page.getByText('연기', { exact: true }).first()).toBeVisible()
      await expect(page.getByText('몸통', { exact: true })).toHaveCount(0)
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
