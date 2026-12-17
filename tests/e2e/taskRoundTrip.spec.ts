import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createCharacter } from '../../src/core/stages'

test('W74 B7: 작업에서 단계 화면을 열고 단계를 옮긴 뒤 원래 작업으로 돌아온다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-task-round-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '왕복 시험')
    const name = '붉은 망토의 칼과 방패를 든 기사'
    await createCharacter(lib.root, { name, request: '작은 기사', gameId: null, mannequin: false })
    const userData = join(temp, 'user')
    await writeJsonAtomic(join(userData, 'stage-settings.json'), { pythonPath: join(temp, 'missing-python') })
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button(name).click()
      const design = page.locator('[data-workspace-design]')
      await expect(design).toBeVisible()

      // Check the action's actual text inside the notice, including any line clamp.
      await page.setViewportSize({ width: 900, height: 900 })
      const notice = page.locator('.top').getByRole('button', { name: /설정 열기/ })
      await expect(notice).toBeVisible()
      const action = notice.getByText('설정 열기')
      expect(await action.evaluate((el) => {
        const text = Array.from(el.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes('설정 열기'))
        if (!text?.textContent) return false
        const start = text.textContent.indexOf('설정 열기')
        const range = document.createRange()
        range.setStart(text, start)
        range.setEnd(text, start + '설정 열기'.length)
        const bounds = el.getBoundingClientRect()
        const button = el.closest('button')!.getBoundingClientRect()
        const rects = Array.from(range.getClientRects())
        return rects.length > 0 && rects.every((rect) =>
          rect.left >= Math.max(bounds.left, button.left) && rect.right <= Math.min(bounds.right, button.right, window.innerWidth) &&
          rect.top >= button.top && rect.bottom <= Math.min(bounds.bottom, button.bottom)
        )
      })).toBe(true)
      await notice.click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await expect(settings).toBeVisible()
      await settings.getByRole('button', { name: '닫기' }).click()
      await page.setViewportSize({ width: 1440, height: 900 })
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      const back = page.getByRole('button', { name: '디자인 고르기로 돌아가기', exact: true })
      await expect(back).toBeVisible()
      // 리뷰 6: the way back is a task screen's button, 36px tall.
      expect((await back.boundingBox())?.height).toBe(36)
      await page.locator('.strip-row .strip-box').nth(3).click()
      await expect(page.locator('.strip-row .strip-box').nth(3)).toHaveAttribute('aria-current', 'step')
      await back.click()
      await expect(design).toBeVisible()
      await expect(back).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
