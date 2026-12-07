import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('plans and accepts a motion, then opens the cut-specific request from the editor', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-motion-'))
  try {
    registerBuiltinMethods()
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const reference = blankImage(32, 32)
    for (let y = 8; y < 27; y++) {
      for (let x = 11; x < 22; x++) {
        const color = y < 15 ? '#ecb572' : x < 18 ? '#5a88a8' : '#294563'
        if (y < 24 || x < 15 || x > 18) setPixel(reference, x, y, color)
      }
    }
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(reference))
    const { assetId } = await importPicture(lib, png, { name: '인형' })
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDesign: false }))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      expect(await realpath(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(await realpath(userData))
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '인형', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await page.getByLabel('동작 이름').fill('가볍게 뛰기')
      await page.getByLabel('어떻게 움직이나요?').fill('한 칸씩 올라갔다 제자리로 내려옵니다.')
      await page.getByLabel('컷 수').fill('3')
      if (shots) await page.screenshot({ path: join(shots, '1-motion-request.png') })
      await page.getByRole('button', { name: '계획 작성' }).click()
      await page.getByLabel('만드는 방법').selectOption('hold')
      await page.getByLabel('컷 1 자세').fill('발을 바닥에 댑니다')
      await page.getByLabel('컷 2 자세').fill('몸을 위로 올립니다')
      await page.getByLabel('컷 2 아래 이동').fill('-2')
      await page.getByLabel('컷 3 자세').fill('원래 높이로 돌아옵니다')
      if (shots) await page.screenshot({ path: join(shots, '2-motion-plan.png') })
      await page.getByRole('button', { name: '컷 만들기' }).click()
      const accept = page.getByRole('button', { name: '받아들이기' })
      await expect(accept).toBeEnabled({ timeout: 20000 })
      if (shots) await page.screenshot({ path: join(shots, '3-motion-result.png') })
      await accept.click()
      await expect(page.getByRole('button', { name: '동작 확정' })).toBeDisabled()
      await page.getByRole('button', { name: '편집기에서 손질' }).click()
      await expect(page.locator('.ed-tl-title')).toContainText('가볍게 뛰기 · 3컷')
      await page.getByRole('checkbox', { name: '컷 2 고르기' }).check()
      await page.getByRole('button', { name: '고른 컷만 다시 요청' }).click()
      await expect(page.getByRole('heading', { name: '정한 컷만 다시' })).toBeVisible()
      await expect(page.getByText('고른 컷 2', { exact: true })).toBeVisible()
      await page.getByLabel('고칠 곳과 이유').fill('두 번째 컷에서 발이 더 높이 들리게 해 주세요.')
      await expect(page.getByRole('button', { name: '고른 컷 다시 요청' })).toBeEnabled()
      if (shots) await page.screenshot({ path: join(shots, '4-motion-redo.png') })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
