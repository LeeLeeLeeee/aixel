import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { writeFile } from 'node:fs/promises'

// Opens the built app on a library and checks the asset list. Set AIXEL_E2E_LIBRARY to use a real library,
// and AIXEL_E2E_SHOT to save a screenshot.
test('library window lists assets in words', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-'))
  try {
    let root = process.env.AIXEL_E2E_LIBRARY
    if (!root) {
      const lib = await createLibrary(join(temp, 'lib'), '시험')
      const image = blankImage(8, 8)
      for (let i = 2; i < 6; i++) setPixel(image, i, i, '#14121a')
      const png = join(temp, '기준그림.png')
      await writeFile(png, encodePng(image))
      await importPicture(lib, png, { name: '시험 캐릭터' })
      root = lib.root
    }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 820 })
    await expect(page.locator('h1')).toContainText('라이브러리')
    await expect(page.locator('table.assets tbody tr').first()).toBeVisible()
    await expect(page.locator('table.assets')).toContainText('04 손질')
    if (process.env.AIXEL_E2E_SHOT) await page.screenshot({ path: process.env.AIXEL_E2E_SHOT })
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
