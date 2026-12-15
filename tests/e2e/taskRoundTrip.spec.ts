import { _electron as electron, expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { motionStageId, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'
import { seedTouch } from '../fixtures/rigCharacter'

test('W74 B7: 일 줄로 동작, 게임에 보내기, 일 화면을 오가고 단계 화면에서 일 화면으로 돌아온다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-task-round-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '왕복 시험')
    const name = '붉은 망토의 칼과 방패를 든 기사'
    const { asset } = await createCharacter(lib.root, { name, request: '작은 기사', gameId: null })
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, '#c0602e')
    await seedTouch(asset, image)
    // A 픽셀 판 too, so the character has its tasks (one with only 손질 is a 과도기 character on the stage screens).
    const touched = await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(touched.document, 'human', { inputs: [], startedFrom: null })
    await pixel.commitVersion('human')
    // A confirmed motion, so the motion screen shows where it is sent from.
    const base = touched
    const source = versionRef(asset, base)
    const id = randomUUID()
    asset.meta.motions['걷기'] = id
    await saveAssetMeta(asset)
    const walk = new StageStore<PixelDocument>(asset, motionStageId(id))
    const settings: MotionSettings = { request: { name: '걷기', description: '', frameCount: 1, loop: true }, source, plan: { kind: 'draw', rows: [] } }
    await walk.createDraft(base.document, 'human', { inputs: [source], startedFrom: null })
    await writeJsonAtomic(settingsPath(walk), settings)
    await walk.commitVersion('human')

    const userData = join(temp, 'user')
    await writeJsonAtomic(join(userData, 'stage-settings.json'), { workspaceOptOut: true, pythonPath: join(temp, 'missing-python') })
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const strip = page.locator('.task-strip')
      const card = (name: RegExp) => strip.getByRole('button', { name })
      await page.getByRole('button', { name, exact: true }).click()
      await expect(strip).toBeVisible()
      const stripTop = () => strip.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
      await card(/^디자인 고르기/).click()
      await expect(card(/^디자인 고르기 · 보는 중/)).toBeVisible()
      const designTop = await stripTop()

      // 일 줄 → 동작: the same strip, with 동작 as the card being seen.
      await card(/^동작 만들기 · 선택/).click()
      await expect(card(/^동작 만들기 · 선택 · 보는 중/)).toBeVisible()
      const motionBack = page.getByRole('button', { name: '픽셀 손질로 돌아가기', exact: true })
      await expect.soft(motionBack).toBeVisible()
      expect.soft(await stripTop()).toBe(designTop)
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: /^걷기/ }).click()
      const guide = page.locator('.motion-send-guide')
      await expect(guide.getByRole('button', { name: '게임에 보내기', exact: true })).toBeEnabled()

      // 동작 → 게임에 보내기 from the line under the motion, then back to a task from the strip there.
      await guide.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(page.getByRole('heading', { name: '게임에 보내기', exact: true })).toBeVisible()
      await expect(card(/^게임에 보내기 · 보는 중/)).toBeVisible()
      expect(await stripTop()).toBe(designTop)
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
      await card(/^동작 만들기 · 선택/).click()
      await expect(card(/^동작 만들기 · 선택 · 보는 중/)).toBeVisible()
      await card(/^게임에 보내기/).click()
      await expect(page.getByRole('heading', { name: '게임에 보내기', exact: true })).toBeVisible()
      await card(/^디자인 고르기/).click()
      await expect(page.getByRole('heading', { name: '디자인 고르기', exact: true })).toBeVisible()

      // 「더 보기 · 단계 화면으로 열기」: the stage screen goes back to the task, also after moving to another stage.
      await page.locator('summary', { hasText: '단계 화면으로 열기' }).click()
      await page.locator('.task-stages [data-stage="01-design"]').click()
      const back = page.getByRole('button', { name: '디자인 고르기로 돌아가기', exact: true })
      await expect(back).toBeVisible()
      // 리뷰 6: the way back is a task screen's button, 36px tall.
      expect((await back.boundingBox())?.height).toBe(36)
      await page.locator('.strip-row .strip-box').nth(3).click()
      await expect(page.locator('.strip-row .strip-box').nth(3)).toHaveAttribute('aria-current', 'step')
      await back.click()
      await expect(page.getByRole('heading', { name: '디자인 고르기', exact: true })).toBeVisible()
      await expect(back).toHaveCount(0)

      await card(/^동작 만들기 · 선택/).click()
      await motionBack.click()
      await expect(page.getByRole('heading', { name: '픽셀 손질', exact: true })).toBeVisible()
      await card(/^게임에 보내기/).click()
      await page.locator('.top').getByRole('button', { name, exact: true }).click()
      await expect(page.getByRole('heading', { name: '픽셀 손질', exact: true })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
