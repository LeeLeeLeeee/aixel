import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { blankImage, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { confirmStage, openStage } from '../../src/core/stages/state'
import { paintCutRect, paintCuts, type PaintDocument, type PaintStageId } from '../../src/shared/paint'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

/** 뒤 컷일수록 커지는 불덩이. */
function sheet(columns: number, rows: number, cell: number, count: number): Buffer {
  const image = blankImage(columns * cell, rows * cell)
  for (let i = 0; i < count; i++) {
    const { x, y } = paintCutRect(image, { count, columns, rows }, i)
    const radius = cell * (0.12 + i * 0.05)
    for (let dy = 0; dy < cell; dy++) for (let dx = 0; dx < cell; dx++) {
      const far = Math.hypot(dx - cell / 2, dy - cell / 2) / radius
      if (far < 1) image.data.set([250, 200 - Math.round(far * 140), 50, Math.round(255 * (1 - far * far))], ((y + dy) * image.width + x + dx) * 4)
    }
  }
  return encodePng(image)
}

test('여러 컷 2D 이펙트는 다듬기에 컷 칸이 보이고, 크기 맞춤에서 컷이 차례로 재생된다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-paint-cuts-'))
  const shots = process.env.W154_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '여러 컷 이펙트')
    const settings = { kind: 'effect' as const, effect: { frameWidth: 512, frameHeight: 512, frameCount: 6, durationMs: 120, loop: true } }
    const { asset } = await createKindAsset({ root: lib.root, name: '불덩이', request: '커지는 불덩이', gameId: null, method: 'paint', settings })
    const target = (stageId: PaintStageId) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const { columns, rows, count } = paintCuts(settings)!
    const design = new StageStore<PaintDocument>(asset, '01-design')
    await design.createDraft(await paintDocumentFromPng(sheet(columns, rows, 300, count), asset.blobs, '불덩이'), 'human')
    await design.commitVersion('human')
    await confirmStage(target('02-refine'), (await openStage(target('02-refine'))).draft!.documentHash)
    const refined = new StageStore<PaintDocument>(asset, '02-refine')
    const version = await refined.readVersion(1)
    const input = { assetId: asset.meta.assetId, stageId: '02-refine', version: 1, hash: version.documentHash }
    const cleaned = new StageStore<PaintDocument>(asset, '03-remove-background')
    await cleaned.createDraft(version.document, 'human', { inputs: [input], startedFrom: input })
    await cleaned.commitVersion('human')

    const userData = join(temp, 'electron')
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3', agyDraw: false }))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.setViewportSize({ width: 1440, height: 900 })
      await button('불덩이').click()
      await page.getByRole('button', { name: /다듬기/ }).click()
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await button('2D 편집기 열기').click()
      await expect(page.locator('.pe-cuts rect')).toHaveCount(count)
      const [canvas, grid] = [await page.locator('.pe-canvas').boundingBox(), await page.locator('.pe-cuts').boundingBox()]
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(grid![side]).toBeCloseTo(canvas![side], 0)
      if (shots) await page.screenshot({ path: join(shots, 'w154-paint-cuts-editor.png') })

      await button('단계 화면으로').click()
      await page.getByRole('button', { name: /크기 맞춤/ }).click()
      const preview = page.getByRole('group', { name: '출력 캔버스에서 그림과 기준점 미리보기' })
      await expect(preview).toBeVisible()
      await expect(page.getByText('출력 512×512px · 6컷', { exact: false })).toBeVisible()
      const places = new Set<string>()
      await expect.poll(async () => {
        places.add(await preview.locator('img').evaluate((img) => `${img.style.left} ${img.style.top}`))
        return places.size
      }, { intervals: [40] }).toBe(count)
      if (shots) await page.screenshot({ path: join(shots, 'w154-paint-cuts-fit.png') })
      await button('실행').last().click()
      await expect(button('받기')).toBeVisible({ timeout: 30_000 })
      if (shots) await page.screenshot({ path: join(shots, 'w154-paint-cuts-fitted.png') })
      await button('받기').click()
      await expect.poll(async () => (await openStage(target('04-fit'))).draft?.documentHash ?? null).not.toBeNull()
      const { document } = await new StageStore<PaintDocument>(asset, '04-fit').readDraft()
      expect(document.canvas).toEqual({ width: 512 * columns, height: 512 * rows })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
