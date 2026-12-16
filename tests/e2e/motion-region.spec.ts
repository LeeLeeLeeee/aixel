import { _electron as electron, expect, test } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createMotion } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'

const DARK = '#14121a'
const RED = '#c0602e'
const SIZE = 384
const shots = process.env.AIXEL_E2E_SHOTS

test('동작에서 고른 컷과 레이어의 칸만 다시 요청하고 해당 컷에 밑바탕을 받는다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-motion-region-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(SIZE, SIZE)
    for (let y = 6; y < 19; y++) {
      for (let x = 8; x < 16; x++) {
        if (y < 16 || x < 11 || x > 12) setPixel(image, x, y, y < 11 ? DARK : RED)
      }
    }
    const png = join(temp, '기준 그림.png')
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(lib, png, { name: '시험 인형' })
    const asset = await openAsset(lib, assetId)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const source = await touch.commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId }, {
      name: '깡충', description: '몸을 살짝 위로 띄웁니다.', frameCount: 2, loop: true
    })
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const [first] = source.document.frames
    const second = 'cut-2'
    const body = source.document.layers.find((layer) => layer.id === 'body')
    if (body?.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
    const trim = blankImage(SIZE, SIZE)
    setPixel(trim, 9, 9, RED)
    const trimCel = { image: await asset.blobs.put(encodePng(trim), 'png'), x: 0, y: 0, z: 0 }
    const pinned = versionRef(asset, source)
    const { origin } = await stage.createDraft({
      ...source.document,
      frames: [first, { id: second, durationMs: 100 }],
      layers: [
        { ...body, cels: { ...body.cels, [second]: body.cels[first.id] } },
        { id: 'trim', name: '장식', kind: 'pixel', visible: true, cels: { [first.id]: trimCel, [second]: trimCel } }
      ],
      tags: [{ name: '깡충', from: first.id, to: second, direction: 'forward', repeat: 0 }]
    }, 'human', { inputs: [pinned], startedFrom: pinned })
    const grids = async () => {
      const { document } = await stage.readDraft()
      return Promise.all(document.layers.filter((layer) => layer.kind === 'pixel').flatMap((layer) =>
        document.frames.map(async ({ id }) => (await layerGrid(document, { blobs: asset.blobs }, layer, id)).cells)))
    }
    const expected = await grids()
    const readRegion = { x: 0, y: 0, width: 24, height: 24 }
    const plan = join(temp, 'plan.json')
    await writeFile(plan, JSON.stringify({
      readRegion,
      rejectedEdits: [
        { frame: first.id, layer: 'body', cells: [{ x: 8, y: 8, before: DARK, after: RED }], error: '잠겨 있습니다' },
        { frame: second, layer: 'trim', cells: [{ x: 9, y: 9, before: RED, after: DARK }], error: '고른 레이어만' },
        { frame: second, layer: 'body', cells: [{ x: 351, y: 8, before: null, after: RED }], error: '고른 칸만' }
      ],
      edits: [[{ x: 8, y: 8, before: DARK, after: RED }]]
    }))
    await writeFile(join(temp, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`, { mode: 0o755 })
    await writeClassicSettings(join(temp, 'userdata'))
    app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'userdata')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, CODEX_HOME: join(temp, 'codex-config'), PATH: `${temp}${delimiter}${process.env.PATH ?? ''}` }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const preview = (cut: number) => page.locator(`canvas[aria-label="1배 미리보기 · 컷 ${cut}"]`)
    const pixelZoom = async () => Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const at = async (x: number, y: number): Promise<[number, number]> => {
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('편집 칸이 보이지 않습니다')
      const zoom = await pixelZoom()
      return [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
    }
    const openRedo = async () => {
      await button('편집기에서 손질').click()
      const intro = page.locator('.ed-pop-intro')
      if (await intro.isVisible()) await intro.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
      await button('다음 컷 보기').click()
      await expect(preview(2)).toBeVisible()
      await button('몸').click()
      await button('사각형 선택').click()
      while (await pixelZoom() > 1) await button('작게 보기').click()
      await page.mouse.move(...await at(0, 0))
      await page.mouse.down()
      await page.mouse.move(...await at(350, 350))
      await page.mouse.up()
      await expect(page.locator('.ed-sel')).toBeVisible()
      await button('AI에게 다시 요청').click()
      const dialog = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
      await dialog.getByLabel('고칠 곳과 이유').fill('컷 2의 머리에 붉은 칸을 한 칸 그립니다.')
      await dialog.locator('.run-choice .run-pick select').first().selectOption('codex')
      await expect(button('다시 요청')).toBeEnabled()
      return dialog
    }
    const submit = async () => {
      await button('다시 요청').click()
      await expect(page.getByRole('dialog', { name: 'AI에게 다시 요청' })).toHaveCount(0)
      await button('동작으로 돌아가기').click()
    }

    await button('시험 인형').click()
    await button('동작').click()
    await button('깡충').click()
    const dialog = await openRedo()
    if (shots) await page.screenshot({ path: join(shots, 'request.png'), scale: 'css' })
    const reason = dialog.getByLabel('고칠 곳과 이유')
    await reason.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.locator('.ed-sel')).toBeVisible()
    await button('AI에게 다시 요청').click()
    await expect(reason).toHaveValue('컷 2의 머리에 붉은 칸을 한 칸 그립니다.')
    await page.getByRole('heading', { name: '동작 · 편집기', exact: true }).click()
    await expect(dialog).toBeHidden()
    await button('AI에게 다시 요청').click()
    const scope = dialog.getByLabel('범위')
    await expect(scope.locator('option:checked')).toHaveText('고른 곳만')
    await expect(dialog).toContainText('고른 곳 123201픽셀 · 컷 2 · 몸 레이어')
    await scope.selectOption('cuts')
    await expect(dialog).toContainText('모든 컷 1, 2')
    await scope.selectOption('painted')
    await submit()
    const accept = button('받기')
    await expect(accept).toBeEnabled({ timeout: 40_000 })
    await expect(page.getByText('바뀐 픽셀 1개 · 고른 곳 밖 0개', { exact: true })).toBeVisible()
    await accept.scrollIntoViewIfNeeded()
    if (shots) await page.screenshot({ path: join(shots, 'result.png'), scale: 'css' })
    await accept.click()
    await expect(accept).toHaveCount(0)
    expected[1][8 * SIZE + 8] = RED
    expect(await grids()).toEqual(expected)
    expect((await stage.readDraft()).origin).toEqual(origin)

    await writeFile(plan, JSON.stringify({ readRegion, edits: [[{ x: 9, y: 8, before: DARK, after: RED }]] }))
    await openRedo()
    await submit()
    const underlay = button('밑바탕으로 받기')
    await expect(underlay).toBeEnabled({ timeout: 40_000 })
    await underlay.click()
    await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
    await expect(preview(2)).toBeVisible()
    expect(await grids()).toEqual(expected)
    expect((await stage.readDraft()).document.layers.find((layer) => layer.kind === 'reference')).toMatchObject({ frameId: second })
    const highlight = page.getByText('밑바탕과 다른 픽셀 1개', { exact: true })
    await expect(highlight).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'underlay-cut2.png'), scale: 'css' })
    await button('이전 컷 보기').click()
    await expect(preview(1)).toBeVisible()
    await expect(highlight).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^위 그림 옅게/ })).toBeDisabled()
    await expect(page.getByText('컷 2 밑바탕', { exact: true })).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'underlay-cut1.png'), scale: 'css' })
    await button('몸').click()
    await button('연필').click()
    await button(RED).click()
    const underlayColor = button('밑바탕 색 (U)')
    await page.keyboard.press('u')
    await expect(underlayColor).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.click(...await at(9, 8))
    await expect(page.locator('.ed-msg')).toContainText('컷 2 밑바탕')
    expect(await grids()).toEqual(expected)

    await button('다음 컷 보기').click()
    // Paint only once cut 2 and its underlay are on the canvas, as a person does.
    await expect(preview(2)).toBeVisible()
    await expect(highlight).toBeVisible()
    await button(DARK).click()
    await expect(underlayColor).toHaveAttribute('aria-pressed', 'true')
    const hit = page.locator('.ed-hit')
    const zoom = await pixelZoom()
    const position = { x: 9.5 * zoom, y: 8.5 * zoom }
    await hit.hover({ position })
    await expect(page.locator('.ed-cursor')).toContainText('픽셀 (9, 8)')
    await expect(page.getByLabel(`밑바탕 색 ${RED}`, { exact: true })).toBeVisible()
    await hit.click({ position })
    const cell = 8 * SIZE + 9
    await expect.poll(async () => {
      const { document } = await stage.readDraft()
      const layer = document.layers.find(({ id }) => id === 'body')
      if (layer?.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
      return (await layerGrid(document, { blobs: asset.blobs }, layer, second)).cells[cell]
    }, { timeout: 15_000 }).toBe(RED)
    expected[1][cell] = RED
    expect(await grids()).toEqual(expected)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
