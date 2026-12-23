import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { publishedFile, readPublishedBundle } from '../../src/core/exportBundle'
import { createLibrary, libraryPaths, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { BACKGROUND_PAINT_STAGE, type PaintDocument } from '../../src/shared/paint'
import { openNewAsset, openStart } from './newAsset'

function skyline(width: number, height: number): Buffer {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ridge = Math.round(height * (0.62 + 0.15 * Math.cos(x * 4 * Math.PI / (width - 1))))
      const color = y === ridge - 1 ? [183, 99, 61, 130] : y >= ridge ? [36, 57, 72, 255] : [24 + Math.floor(y / 4), 42, 65, 255]
      image.data.set(color, (y * width + x) * 4)
    }
  }
  image.data.set([173, 44, 29, 3], 4)
  return encodePng(image)
}

test('배경의 기준 크기, 가로 이음새, 확정과 보내기', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w157-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '배경 시험')
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'user-data')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('배경').click()
      await expect(button('1920×1080')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('textbox', { name: '요청 글' })).toBeEmpty()
      await openStart(page)
      const png = skyline(640, 300)
      await page.locator('.new-file input').setInputFiles({ name: '노을.png', mimeType: 'image/png', buffer: png })
      await page.keyboard.press('Escape')
      await button('기준 크기 · 640×300').click()
      await page.screenshot({ path: info.outputPath('background-size.png') })
      await button('에셋 만들기').click()
      await button('2D 편집기 열기').click()
      const seam = button('가로 이음새 보기')
      await expect(seam).toBeEnabled()
      await seam.click()
      const paired = page.getByLabel('배경 두 장을 이은 미리 보기')
      await expect(paired).toBeVisible()
      expect(await paired.evaluate((canvas: HTMLCanvasElement) => {
        const context = canvas.getContext('2d')!
        const first = context.getImageData(0, 0, canvas.width / 2, canvas.height).data
        const second = context.getImageData(canvas.width / 2, 0, canvas.width / 2, canvas.height).data
        return first.some((value, i) => i % 4 === 3 && value > 0) && first.every((value, i) => value === second[i])
      })).toBe(true)
      await page.screenshot({ path: info.outputPath('background-seam.png') })
      await button('편집으로 돌아가기').click()
      await expect(page.locator('.pe-canvas')).toBeVisible()
      await expect(button('판 확정')).toBeEnabled()
      await button('판 확정').click()
      await expect(button('판 확정')).toBeDisabled()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      expect(asset.meta).toMatchObject({ kind: 'background', method: 'paint' })
      const store = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
      await expect.poll(() => store.listVersions()).toEqual([1])
      const version = await store.readVersion(1)
      expect(version.document.canvas).toEqual({ width: 640, height: 300 })
      expect(version.document).not.toHaveProperty('repeat')
      await button('단계 화면으로').click()
      await button('2D 편집기 열기').click()
      await expect(seam).toHaveAttribute('aria-pressed', 'false')
      await button('단계 화면으로').click()
      await button('게임에 보내기').click()
      const send = page.getByRole('dialog', { name: /게임에 보내기|확인 칸/ })
      if (await send.isVisible()) await send.getByRole('button', { name: /^(게임에 )?보내기$/ }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      expect(bundle.exportJson).toMatchObject({ kind: 'background', version: 2, motions: {} })
      expect(Object.keys(bundle.exportJson.files).sort()).toEqual(['asset.json', 'background.png'])
      expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString())).toEqual({ kind: 'background', version: 1 })
      const exported = decodePng(await publishedFile(bundle, 'background.png'))
      expect([exported.width, exported.height]).toEqual([640, 300])
      expect(Array.from(exported.data.subarray(4, 8))).toEqual([173, 44, 29, 3])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('배경 요청으로 2D 시안을 골라 배경 그림을 확정하고 보낸다', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w157-design-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '배경 시안 시험')
    await writeFile(join(libraryPaths.profiles(lib.root), 'lantern.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'lantern', name: '등불 길', version: 1, view: 'side', camera: 'side',
      referenceHeight: null, tileSize: null, palette: null, style: null, characters: [], items: []
    }))
    const source = join(temp, 'candidate.png')
    await writeFile(source, skyline(640, 300))
    await writeFile(join(temp, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs')
fs.copyFileSync(${JSON.stringify(source)}, 'out/candidate-1.png')
fs.writeFileSync('test-prompt.txt', process.argv.at(-1))
console.log(JSON.stringify({ type: 'turn.completed' }))
`, { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'user-data')],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${temp}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('배경').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await page.getByRole('textbox', { name: '요청 글' }).fill('안개 낀 새벽, 자작나무 숲 뒤로 보이는 오래된 돌 수로. 옅은 청록색과 작은 주황빛 등불.')
      await page.getByRole('combobox', { name: '시안 수' }).selectOption('1')
      await button('AI와 모델 고르기').click()
      await page.locator('#new-tool').selectOption('codex')
      await page.getByRole('textbox', { name: '모델' }).fill('gpt-6.2-sol')
      await page.keyboard.press('Escape')
      await button(/에셋 만들기 · Codex/).click()
      const candidate = button(/^시안 1 첫 요청/)
      await expect(candidate).toBeEnabled({ timeout: 30_000 })
      await candidate.click()
      const confirm = button(/^시안 1로 확정/)
      await page.screenshot({ path: info.outputPath('background-ai-design.png') })
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: lib.root, assetId: asset.meta.assetId })
      expect(runs).toHaveLength(1)
      const prompt = await readFile(join(asset.dir, 'runs', runs[0].runId, 'work', 'test-prompt.txt'), 'utf8')
      expect(prompt).toContain('가로 1920px × 세로 1080px')
      expect(prompt).toContain('게임 시점은 옆모습')
      expect(prompt).toContain('주인공이 서고 움직일 자리를 비워')
      expect(prompt).toContain('왼쪽과 오른쪽 끝의 형태, 높이, 색이 서로 이어지게')
      await confirm.click()
      await button(/^배경 그림 /).click()
      await button('2D 편집기 열기').click()
      await button('가로 이음새 보기').click()
      await expect(page.getByLabel('배경 두 장을 이은 미리 보기')).toBeVisible()
      await page.screenshot({ path: info.outputPath('background-ai-seam.png') })
      await button('편집으로 돌아가기').click()
      await button('판 확정').click()
      const stage = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
      await expect.poll(() => stage.listVersions()).toEqual([1])
      const version = await stage.readVersion(1)
      expect(version.document.canvas).toEqual({ width: 1920, height: 1080 })
      expect(version.inputs).toMatchObject([{ stageId: '01-design', version: 1 }])
      await button('단계 화면으로').click()
      await button('게임에 보내기').click()
      const send = page.getByRole('dialog', { name: /게임에 보내기|확인 칸/ })
      if (await send.isVisible()) await send.getByRole('button', { name: /^(게임에 )?보내기$/ }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      const png = await publishedFile(bundle, 'background.png')
      const image = decodePng(png)
      expect([image.width, image.height]).toEqual([1920, 1080])
      await writeFile(info.outputPath('background-ai.png'), png)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
