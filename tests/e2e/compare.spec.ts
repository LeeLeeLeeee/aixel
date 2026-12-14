import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { body } from '../../src/core/stages/pictures'
import { pixelAt } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { toStageScreen } from './stageScreen'

const pythonPath = process.env.AIXEL_TEST_PYTHON

test('02 compares the 01 design on the pixel result’s floor, with a fixed toolbar and 0–100% opacity', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: run the 02 pixel script')
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-compare-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = await createLibrary(join(temp, 'library'), '비교 시험')
    const { asset } = await createCharacter(root, { name: '기사', request: '갑옷을 입은 기사', gameId: null })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [candidate] = await appendDesignCandidates(target, [{
      bytes: await readFile('tests/fixtures/m2-design/cand1.png'), runId: 'design', tool: 'codex'
    }])
    const { draft } = await pickCandidate(target, candidate.id)
    if (!draft) throw new Error('시안 작업본이 없습니다.')
    await confirmStage(target, draft.documentHash)

    const userData = join(temp, 'electron')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 850 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('기사').click()
    await toStageScreen(page)
    await page.locator('.strip-box[title="픽셀"]').click()
    await button('실행').click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
    await expect(page.locator('.pic-tag-left')).toHaveText('디자인 1판')

    const bar = page.locator('.pic-bar')
    const crop = page.locator('.pic-area .pic-crop')
    const upper = page.locator('.pic-area .pic-upper')
    const slider = page.getByRole('slider', { name: '위 그림' })
    const wipe = button('밀어 보기')
    await expect(wipe).toHaveAttribute('aria-pressed', 'true')
    await expect(crop).toBeVisible()
    await expect(slider).toBeHidden()
    const barBox = await bar.boundingBox()
    const wipeBox = await wipe.boundingBox()
    const cropBox = await crop.boundingBox()
    const upperBox = await upper.locator('.pic-frame').boundingBox()
    const scale = await upper.locator('img').evaluate((img: HTMLImageElement) => img.width / img.naturalWidth)
    if (!cropBox || !upperBox) throw new Error('비교 그림을 찾지 못했습니다.')
    expect(cropBox.y + cropBox.height).toBeCloseTo(upperBox.y + upperBox.height - scale)

    await button('겹쳐 보기').click()
    await expect(slider).toHaveValue('50')
    await expect(upper).toHaveCSS('opacity', '0.5')
    expect(await crop.boundingBox()).toEqual(cropBox)
    const shots = process.env.AIXEL_COMPARE_SHOTS
    for (const value of [0, 50, 100]) {
      await slider.fill(String(value))
      await expect(upper).toHaveCSS('opacity', String(value / 100))
      await expect(bar.getByText(`위 그림 ${value}%`, { exact: true })).toBeVisible()
      expect(await bar.boundingBox()).toEqual(barBox)
      if (shots) await page.screenshot({ path: join(shots, `01-pixel-${value}.png`) })
    }
    const more = bar.locator('.compare-more > summary')
    const moreBox = await more.boundingBox()
    await expect(button('나란히')).toHaveCount(0)
    for (const mode of ['나란히', '1배 나란히']) {
      await more.click()
      await button(mode).click()
      await more.click()
      await expect(button(mode)).toHaveCount(0)
      await expect(more).toHaveText(`더 보기 · ${mode}`)
      await expect(slider).toBeHidden()
      expect(await bar.boundingBox()).toEqual(barBox)
      expect(await wipe.boundingBox()).toEqual(wipeBox)
      expect(await more.boundingBox()).toEqual(moreBox)
    }
    await wipe.click()
    await expect(more).toHaveText('더 보기')
    await expect(wipe).toHaveAttribute('aria-pressed', 'true')
    await expect(crop).toBeVisible()
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

// M26 C 리뷰 1·2: an edited 02 draft keeps 01 where the script placed it, and a restart is compared with that draft.
test('02 keeps 01 at the script’s place after the body moves, and compares a restart with the edited draft', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: run the 02 pixel script')
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-compare-edit-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = await createLibrary(join(temp, 'library'), '비교 시험')
    const { asset } = await createCharacter(root, { name: '기사', request: '갑옷을 입은 기사', gameId: null })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [candidate] = await appendDesignCandidates(target, [{
      bytes: await readFile('tests/fixtures/m2-design/cand1.png'), runId: 'design', tool: 'codex'
    }])
    const { draft } = await pickCandidate(target, candidate.id)
    if (!draft) throw new Error('시안 작업본이 없습니다.')
    await confirmStage(target, draft.documentHash)

    const userData = join(temp, 'electron')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 850 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const left = page.locator('.pic-tag-left')
    const crop = page.locator('.pic-area .pic-crop')
    await button('기사').click()
    await toStageScreen(page)
    await page.locator('.strip-box[title="픽셀"]').click()
    await button('실행').click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
    await button('받아들이기').click()
    await expect(button('받아들이기')).toHaveCount(0)
    // M47: once accepted, the stage shows the picture alone; the wipe is asked for.
    await button('밀어 보기').click()
    // The draft is the script's result: 01 is laid on its body.
    await expect(left).toHaveText('디자인 1판')
    await expect(crop).toBeVisible()
    const placed = await crop.boundingBox()
    const upperImage = page.locator('.pic-area .pic-upper img')
    const firstSrc = await upperImage.getAttribute('src')

    // The person moves the whole body 3 cells to the right.
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const doc = (await pixel.readDraft()).document
    const image = await body(asset, doc)
    const layer = doc.layers.find((l) => l.kind === 'pixel')
    if (!layer) throw new Error('픽셀 레이어가 없습니다.')
    const cells: CellsChange['cells'] = []
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const before = pixelAt(image, x, y)
      const after = x >= 3 ? pixelAt(image, x - 3, y) : null
      if (before !== after) cells.push({ x, y, before, after })
    }
    const moved: CellsChange = { type: 'cells', layerId: layer.id, frameId: doc.frames[0].id, cells }
    await pixel.saveEdit({ author: 'human', reason: '몸을 오른쪽으로', baseHash: documentHash(doc), changes: [moved] })
    await page.locator('.strip-box[title="디자인"]').click()
    await page.locator('.strip-box[title="픽셀"]').click()
    // M47: the stage opens on the picture alone; the wipe is asked for.
    await button('밀어 보기').click()
    await expect.poll(() => upperImage.getAttribute('src')).not.toBe(firstSrc)
    await expect(left).toHaveText('디자인 1판')
    await expect(crop).toBeVisible()
    expect(await crop.boundingBox()).toEqual(placed)

    // 처음부터 다시: the result replaces the edited draft, so the draft is on the left until 01 is picked.
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
    await expect(left).toHaveText('지금 작업본')
    await expect(crop).toHaveCount(0)
    await page.locator('.ver-card', { hasText: '이 작업본이 시작한 판' }).click()
    await expect(left).toHaveText('디자인 1판')
    await expect(crop).toBeVisible()
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
