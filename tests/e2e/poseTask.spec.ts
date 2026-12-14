import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, TOUCH } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { colorsOf } from '../fixtures/rigCharacter'

// W74 2차 B6p: 자세 확인 on the task screen. 첫 진입 → 모형 편집기에 갔다가 「자세 확인으로 돌아가기」 → 처음 모형 그대로
// 쓰기 (앱이 관절과 부위를 계산) → 자세 확인 확정. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `pose-${name}.png`), fullPage: true })
}

/** 병정: a biped with a model and parts, its 손질 confirmed as a picture the first model already fits. */
async function soldier(root: string): Promise<void> {
  const { asset } = await createCharacter(root, { name: '병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit('humanoid', { azimuth: 270, elevation: 0 }, box)
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(pixelDocument(64, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png')), 'human')
  await touch.commitVersion('human')
}

async function launch(temp: string, root: string) {
  const userData = join(temp, 'user')
  await mkdir(userData)
  await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
}

test('W74: 자세 확인 · 첫 진입, 모형 편집기 왕복, 처음 모형 그대로 쓰기, 확정', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app\'s scripts')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w74-pose-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await soldier(lib.root)
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const card = (name: string) => page.locator('.task-card', { has: page.locator('.task-card-name', { hasText: new RegExp(`^${name}`) }) })
      await button('병정').click()
      await card('자세 확인').click()

      // 첫 진입: the 손질 그림 alone and three ways to fit the model; nothing is sent.
      await expect(page.locator('.task-head h1')).toHaveText('자세 확인')
      await expect(page.locator('.pose-label')).toHaveText('손질 그림 · 픽셀 손질 1판 · 모형은 아직 없음')
      await expect(button('처음 모형 그대로 쓰기')).toBeEnabled()
      await shot(page, '1-first')

      // 직접 맞추기 opens the 모형 editor, which goes back to 자세 확인 instead of confirming the model alone.
      await button('모형 직접 맞추기').click()
      await expect(button('자세 확인으로 돌아가기')).toBeVisible({ timeout: 30_000 })
      await expect(button('판 확정')).toHaveCount(0)
      await button('자세 확인으로 돌아가기').click()
      await expect(page.locator('.task-head h1')).toHaveText('자세 확인')
      // Nothing was changed in the editor: still the first step.
      await expect(button('처음 모형 그대로 쓰기')).toBeEnabled()

      // The first model fits: the app works out the joints and parts from it.
      await button('처음 모형 그대로 쓰기').click()
      await expect(button('자세 확인 확정')).toBeVisible({ timeout: 120_000 })
      await expect(page.getByRole('region', { name: '부위', exact: true })).toBeVisible()
      await expect(button('부위 색 · 켬')).toBeVisible()
      // The one picture with its views comes first; the comparison with the 손질 그림 waits to be turned on.
      await expect(page.locator('.pose-stack')).toBeVisible()
      await expect(button('밀어 보기 · 끔')).toBeVisible()
      await shot(page, '2-review')
      // 2차 화면 리뷰 3: the part chips are buttons, 36px high at least.
      const chip = page.getByRole('group', { name: '부위 고르기' }).getByRole('button').first()
      expect((await chip.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(36)
      // 리뷰 5: the picked background is the pose picture's too.
      await button('밝은').click()
      await expect(page.locator('.pose-picture')).toHaveClass(/pose-bg-light/)
      await button('어두운').click()
      // 리뷰 4: while comparing, the views over the picture say 끔 and cannot be pressed.
      await button('밀어 보기 · 끔').click()
      await expect(button('모형 · 끔')).toBeDisabled()
      await button('밀어 보기 · 켬').click()
      await expect(button('모형 · 켬')).toBeEnabled()
      const reason = page.locator('.pose-reason input')
      if (await reason.count()) await reason.fill('시험 그림이라 넘어갑니다')
      await expect(button('자세 확인 확정')).toBeEnabled()
      await button('자세 확인 확정').click()
      await expect(card('자세 확인')).toContainText('확정함 · 1판', { timeout: 30_000 })
      await shot(page, '3-confirmed')
      // 리뷰 2: 게임에 보내기 and 동작 say which 손질 and 자세 versions they stand on.
      await expect(card('게임에 보내기')).toContainText('픽셀 손질 1판 기준')
      await expect(card('동작 만들기')).toContainText('자세 확인 1판 기준')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
