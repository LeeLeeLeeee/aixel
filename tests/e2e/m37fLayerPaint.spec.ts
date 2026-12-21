import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseLayerPaintStage } from '../../src/shared/layered/paint'
import type { LayeredDoc } from '../../src/shared/layered/types'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { setLayered } from '../../src/core/stages/state'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'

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

async function expectCloseChoices(app: ElectronApplication, page: Page, choice: string) {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (...args: (Electron.BaseWindow | Electron.MessageBoxOptions)[]) => {
      const options = args.at(-1)
      if (options && 'buttons' in options) process.env.AIXEL_CLOSE_CHOICES = options.buttons?.join('/')
      return { response: 0, checkboxChecked: false }
    }
  })
  await page.evaluate(() => window.close())
  await expect.poll(() => app.evaluate(() => process.env.AIXEL_CLOSE_CHOICES)).toBe('계속 편집/' + choice)
}

async function waterfall(lib: Library) {
  const { asset } = await createKindAsset({
    root: lib.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
    settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, view: 'quarter', light: null, exitFrame: false } }
  })
  const rock = blankImage(80, 104)
  for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) setPixel(rock, x, y, ROCK)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(80, 104, [ROCK, DARK, SPRAY], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  return asset
}

test('레이어 편집: [직접 그리기]로 물보라 한 컷을 칠해 넣고 미리 보기에 보인 뒤 [되돌리기]', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m37f-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const asset = await waterfall(lib)

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
      const editor = page.getByTestId('layer-editor')
      await expect(editor).toBeVisible()
      await page.getByTestId('layer-row-spray').locator('.layer-pick').click()
      await page.getByRole('tab', { name: '움직임' }).click()
      await expect(editor.getByRole('button', { name: '물보라 그림 없음', exact: true })).toBeVisible()
      await expect(editor.getByRole('button', { name: '그림 요청', exact: true })).toBeEnabled()

      // 2D 편집기: 물보라 상자 크기의 빈 그림, 밑에 바탕이 깔림. 한 칸을 칠하고 레이어에 넣습니다.
      await editor.getByRole('button', { name: '직접 그리기', exact: true }).click()
      const put = page.getByRole('button', { name: '레이어에 넣기', exact: true })
      await expect(put).toBeVisible()
      await expect(page.getByRole('banner').getByText('물보라 컷', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: SPRAY, exact: true }).click()
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no editor canvas')
      const zoom = Number((await page.locator('.ws-info').last().innerText()).match(/(\d+)배/)?.[1])
      // 저장 기록을 쓸 수 없어도 첫 획은 남아야 한다.
      const drawings = async () => (await readdir(join(asset.dir, 'stages'))).filter(id => parseLayerPaintStage(id)?.layerId === 'spray')
      const [scratch] = await drawings()
      const edits = join(new StageStore(asset, scratch).dir, 'edits')
      const pending = join(asset.dir, '.pending-edits')
      await writeFile(pending, '보관 실패')
      await writeFile(edits, '쓰기 실패')
      await page.mouse.click(box.x + 2.5 * zoom, box.y + 2.5 * zoom)
      const failed = page.getByRole('dialog', { name: '레이어 그림 저장 보류' })
      await expect(failed).toContainText('1개')
      await expect(failed.getByRole('button', { name: '최신으로 다시 열기' })).toBeVisible()
      await expect(failed).toContainText('보관 실패')
      await expectCloseChoices(app, page, '버리고 닫기')
      await rm(pending)
      await rm(edits)
      await failed.getByRole('button', { name: '다시 적용' }).click()
      await expect(failed).toBeHidden()
      await expect(put).toBeEnabled()
      for (const [x, y] of [[3, 2], [2, 3]]) await page.mouse.click(box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom)
      await shot(page, 'm37f-paint-editor')
      const store = new StageStore<PixelDocument & { layered: LayeredDoc }>(asset, '04-layers')
      const parent = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-layers' }
      const { document } = await store.readDraft()
      const doc = document.layered
      await setLayered(parent, documentHash(document), { ...doc,
        layers: doc.layers.map(layer => layer.id === 'spray' ? { ...layer, speed: 2 } : layer) }, '속도 변경')
      await put.click()
      await expect(failed).toContainText('넣지 못한 레이어 그림')
      await failed.getByRole('button', { name: '다시 적용' }).click()

      // 레이어 편집으로 돌아와 물보라가 1컷이 되고, 혼자 보기 미리 보기에 칠한 색이 보입니다.
      await expect(editor).toBeVisible()
      await expect(page.getByTestId('layer-row-spray')).toContainText('1컷')
      await expect(page.getByTestId('layer-row-spray').locator('.layer-pick')).toHaveAttribute('aria-pressed', 'true')
      await editor.getByRole('button', { name: '멈춤', exact: true }).click()
      await editor.getByRole('button', { name: '검정', exact: true }).click()
      await page.getByTestId('layer-row-spray').getByRole('button', { name: /혼자/ }).click()
      const spray = (await store.readDraft()).document.layered.layers.find(layer => layer.id === 'spray')!
      expect(spray.speed).toBe(2)
      const saved = spray.body
      if (saved.kind !== 'frames') throw new Error('물보라 컷 없음')
      const png = decodePng(await asset.blobs.get(saved.cuts[0].image))
      expect([[2, 2], [3, 2], [2, 3]].map(([x, y]) => pixelAt(png, x, y))).toEqual([SPRAY, SPRAY, SPRAY])
      await expect.poll(() => sprayCells(page)).toBeGreaterThan(0)
      await shot(page, 'm37f-paint-back')

      // [되돌리기]: 「물보라 그림 직접 그리기」 전으로, 빈 레이어가 됩니다.
      const undo = editor.getByRole('button', { name: /^되돌리기 · / })
      await expect(undo).toHaveAccessibleName('되돌리기 · 물보라 그림 직접 그리기')
      await undo.click()
      await expect(page.getByTestId('layer-row-spray')).not.toContainText('1컷')
      await expect.poll(() => sprayCells(page)).toBe(0)

      await page.getByRole('tab', { name: '움직임' }).click()
      await editor.getByRole('button', { name: '직접 그리기', exact: true }).click()
      await expect(put).toBeEnabled()
      const latest = (await store.readDraft()).document
      await setLayered(parent, documentHash(latest), { ...latest.layered,
        layers: latest.layered.layers.map(layer => layer.id === 'spray' ? spray : layer) }, '외부 그림')
      await put.click()
      await expect(failed).toContainText('대상 그림이 바뀌어')
      await expect(failed.getByRole('button', { name: '다시 적용' })).toBeDisabled()
      await failed.getByRole('button', { name: '최신으로 다시 열기' }).click()
      await expect(page.getByTestId('layer-row-spray')).toContainText('1컷')
      expect((await store.readDraft()).document.layered.layers.find(layer => layer.id === 'spray')).toEqual(spray)
      expect(await drawings()).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 O03 · 물보라 한 컷 취소, 삽입, 합성, 되돌리기', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('물보라 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await waterfall(fixture.library)
    const store = new StageStore<PixelDocument & { layered: LayeredDoc }>(asset, '04-layers')
    const savedSpray = async () => (await store.readDraft()).document.layered.layers.find((row) => row.id === 'spray')
    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
    const editor = page.getByTestId('layer-editor')
    const layer = page.getByTestId('layer-row-spray')
    const pick = layer.locator('.layer-pick')
    const selectSpray = async () => {
      await pick.click()
      await page.getByRole('tab', { name: '움직임' }).click()
    }
    await selectSpray()
    const empty = editor.getByRole('button', { name: '물보라 그림 없음', exact: true })
    await expect(empty).toBeVisible()

    const draw = async () => {
      await editor.getByRole('button', { name: '직접 그리기', exact: true }).click()
      await expect(page.getByRole('banner').getByText('물보라 컷', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: SPRAY, exact: true }).click()
      const zoom = Number((await page.locator('.ws-info').last().innerText()).match(/(\d+)배/)?.[1])
      await page.locator('.ed-hit').click({ position: { x: 2.5 * zoom, y: 2.5 * zoom } })
    }
    await draw()
    await page.getByRole('button', { name: '넣지 않고 돌아가기', exact: true }).click()
    await selectSpray()
    await expect(empty).toBeVisible()
    await expect.poll(() => sprayCells(page)).toBe(0)

    await draw()
    await page.getByRole('button', { name: '레이어에 넣기', exact: true }).click()
    await expect(layer).toContainText('1컷')
    const inserted = (await savedSpray())?.body
    if (inserted?.kind !== 'frames') throw new Error('저장된 물보라 컷을 읽지 못했습니다')
    expect(inserted.cuts).toHaveLength(1)
    expect(pixelAt(decodePng(await asset.blobs.get(inserted.cuts[0].image)), 2, 2)).toBe(SPRAY)
    await selectSpray()
    const stop = editor.getByRole('button', { name: '멈춤', exact: true })
    const play = editor.getByRole('button', { name: '재생', exact: true })
    await stop.click()
    await editor.getByRole('button', { name: '검정', exact: true }).click()
    const rowPosition = async () => {
      const [row, panel] = await Promise.all([pick.boundingBox(), editor.boundingBox()])
      if (!row || !panel) throw new Error('레이어 위치를 읽지 못했습니다')
      return { x: row.x - panel.x, y: row.y - panel.y }
    }
    const position = await rowPosition()
    const solo = layer.getByRole('button', { name: '물보라 혼자 보기' })
    await solo.click()
    await expect(page.getByTestId('layer-solo-state')).toHaveText('혼자 보기: 물보라')
    await expect.poll(() => sprayCells(page)).toBeGreaterThan(0)
    await solo.click()
    await expect(solo).toHaveAttribute('aria-pressed', 'false')
    await layer.getByRole('button', { name: '물보라 숨기기' }).click()
    await expect(layer.getByRole('button', { name: '물보라 보이기' })).toBeVisible()
    await expect.poll(savedSpray).toMatchObject({ hidden: true })
    await editor.getByRole('button', { name: /^되돌리기 · / }).click()
    await expect.poll(async () => (await savedSpray())?.hidden).toBeUndefined()
    await expect(layer.getByRole('button', { name: '물보라 숨기기' })).toBeVisible()
    await expect.poll(() => sprayCells(page)).toBeGreaterThan(0)
    await play.click()
    await expect(stop).toBeVisible()
    await expect.poll(rowPosition).toEqual(position)
    await stop.click()
    await editor.getByRole('button', { name: /^되돌리기 · / }).click()
    await selectSpray()
    await expect(empty).toBeVisible()
    await expect.poll(savedSpray).toMatchObject({ body: { cuts: [] } })
    await solo.click()
    await expect.poll(() => sprayCells(page)).toBe(0)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('다른 창의 물보라 획은 버릴 수 없고, 앱이 종료되면 다음 창에 남은 그리기를 연다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-paint-resume-'))
  const apps = new Set<Awaited<ReturnType<typeof electron.launch>>>()
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const asset = await waterfall(lib)
    const drawings = async () => (await readdir(join(asset.dir, 'stages'))).filter(id => parseLayerPaintStage(id)?.layerId === 'spray')
    const launch = async (dir: string) => {
      const data = join(temp, dir)
      await writeTestSettings(data)
      const app = await electron.launch({ args: ['.', `--user-data-dir=${data}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
      apps.add(app)
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
      await page.getByTestId('layer-row-spray').locator('.layer-pick').click()
      await page.getByRole('tab', { name: '움직임' }).click()
      await page.getByTestId('layer-editor').getByRole('button', { name: '직접 그리기', exact: true }).click()
      await expect(page.getByRole('button', { name: '레이어에 넣기', exact: true })).toBeVisible()
      return { app, page }
    }
    const first = await launch('first')
    const [id] = await drawings()
    await first.page.getByRole('button', { name: SPRAY, exact: true }).click()
    const zoom = Number((await first.page.locator('.ws-info').last().innerText()).match(/(\d+)배/)?.[1])
    await first.page.locator('.ed-hit').click({ position: { x: 2.5 * zoom, y: 2.5 * zoom } })
    const store = new StageStore<PixelDocument>(asset, id)
    await expect.poll(async () => (await store.readDraft()).history.done.length).toBe(1)
    const before = await store.readDraft()
    const second = await launch('second')
    expect(await drawings()).toHaveLength(2)
    const other = { root: lib.root, assetId: asset.meta.assetId, stageId: id }
    expect(await second.page.evaluate(t => window.aixelEditor.discardLayerPaint(t), other)).toMatchObject({ ok: false })
    expect(await second.page.evaluate(t => window.aixelEditor.applyLayerPaint(t), other)).toMatchObject({ ok: false })
    await second.page.getByRole('button', { name: '넣지 않고 돌아가기', exact: true }).click()
    await expect.poll(drawings).toEqual([id])
    expect(await store.readDraft()).toEqual(before)
    const edits = join(store.dir, 'edits')
    await rename(edits, edits + '-safe')
    await writeFile(edits, '두 번째 획 저장 실패')
    await first.page.locator('.ed-hit').click({ position: { x: 3.5 * zoom, y: 2.5 * zoom } })
    await expect(first.page.getByRole('dialog', { name: '레이어 그림 저장 보류' })).toContainText('1개')
    const pending = async () => (await readdir(join(asset.dir, '.pending-edits'))).filter(name => /^layer-.*[.]json$/.test(name))
    expect(await pending()).toHaveLength(1)
    await expectCloseChoices(first.app, first.page, '보관 후 닫기')
    // 시험 사본의 프로세스만 중단해 소유 표시가 남은 채로 다시 연다.
    const closed = first.app.waitForEvent('close')
    first.app.process().kill('SIGKILL')
    await closed
    apps.delete(first.app)
    await rm(edits)
    await rename(edits + '-safe', edits)
    const resumed = await launch('resumed')
    const held = resumed.page.getByRole('dialog', { name: '레이어 그림 저장 보류' })
    await expect(held).toContainText('1개')
    await expect(resumed.page.getByText(/남은 그리기 있음/)).toBeVisible()
    expect(await drawings()).toEqual([id])
    expect(await store.readDraft()).toEqual(before)
    await held.getByRole('button', { name: '다시 적용' }).click()
    await expect(held).toBeHidden()
    expect(await pending()).toEqual([])
    await resumed.page.getByRole('button', { name: '레이어에 넣기', exact: true }).click()
    await expect(resumed.page.getByTestId('layer-row-spray')).toContainText('1컷')
    expect(await drawings()).toEqual([])
    const parent = new StageStore<PixelDocument & { layered: LayeredDoc }>(asset, '04-layers')
    const layer = (await parent.readDraft()).document.layered.layers.find(item => item.id === 'spray')
    if (layer?.body.kind !== 'frames') throw new Error('물보라 컷 없음')
    const png = decodePng(await asset.blobs.get(layer.body.cuts[0].image))
    expect(pixelAt(png, 2, 2)).toBe(SPRAY)
    expect(pixelAt(png, 3, 2)).toBe(SPRAY)
  } finally {
    for (const app of apps) await app.close()
    await rm(temp, { recursive: true, force: true })
  }
})
