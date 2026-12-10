import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'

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
    await page.locator('.strip-box[title="02 픽셀"]').click()
    await button('실행').click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
    await expect(page.locator('.pic-tag-left')).toHaveText('01 디자인 v1')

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
    for (const mode of ['나란히', '1배 나란히', '밀어 보기']) {
      await button(mode).click()
      await expect(slider).toBeHidden()
      expect(await bar.boundingBox()).toEqual(barBox)
      expect(await wipe.boundingBox()).toEqual(wipeBox)
    }
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
