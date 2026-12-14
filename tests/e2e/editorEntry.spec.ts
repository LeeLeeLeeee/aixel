import { _electron as electron, expect, test } from '@playwright/test'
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

const pythonPath = process.env.AIXEL_TEST_PYTHON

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

test('자세 확인의 부위 단축 단추와 편집기 왕복', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app\'s scripts')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-editor-entry-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await soldier(lib.root)
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('병정').click()
      await page.locator('.task-card').filter({ has: page.locator('.task-card-name', { hasText: /^자세 확인/ }) }).click()
      await button('처음 모형 그대로 쓰기').click()
      await expect(button('자세 확인 확정')).toBeVisible({ timeout: 90_000 })
      const head = page.getByRole('group', { name: '부위 고르기' }).getByRole('button', { name: '머리', exact: true })
      await head.click()
      await button('밀어 보기 · 끔').click()
      await button('전후 비교 선').press('ArrowRight')

      await button('편집기로 · 가려진 칸 칠하기').click()
      await expect(page.getByRole('heading', { name: '고른 부위 · 머리' })).toBeVisible()
      await expect(page.getByRole('button', { name: /^연필/ })).toHaveAttribute('aria-pressed', 'true')
      await page.locator('.ed-view-more').getByRole('button', { name: '더 보기' }).click()
      await expect(page.getByRole('button', { name: /^가려진 곳 보기/ })).toHaveAttribute('aria-pressed', 'true')
      await button('자세 확인으로 돌아가기').click()
      await expect(head).toHaveAttribute('aria-pressed', 'true')
      await expect(button('밀어 보기 · 켬')).toBeVisible()
      await expect(page.locator('.pic-line')).toHaveAttribute('style', /left: 52%/)

      await button('편집기로 · 점 옮기기').click()
      const tools = page.getByRole('navigation', { name: '도구' })
      await expect(tools.getByRole('button', { name: '관절', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ed-point-strong')).toHaveCount(1)
      await expect(page.locator('.ed-mark-label')).toHaveText(/^목 \(/)
      await button('자세 확인으로 돌아가기').click()
      await expect(head).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
