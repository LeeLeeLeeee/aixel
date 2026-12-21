import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createCharacter } from '../../src/core/stages'
import { TOUCH } from '../../src/core/stages/character'
import { blankImage, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { seedTouch } from '../fixtures/rigCharacter'
import { toTaskScreen } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

test('B16b: 지도 시안과 보내기를 오가고 좁은 화면에서 설정 알림을 읽는다', async () => {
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
      await expect(page.getByRole('menuitem', { name: '단계 화면', exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      const map = page.locator('.ws-map')
      await map.locator('[data-tab=send]').click()
      await expect(page.getByRole('region', { name: '게임에 보내기', exact: true })).toBeVisible()
      await map.locator('[data-tab=design]').click()
      await expect(design).toBeVisible()
      await expect(map.locator('[data-tab=design]')).toHaveAttribute('aria-current', 'step')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('B16b: 픽셀 원본 없는 캐릭터는 손질 상세에서 기존 손질로 돌아온다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-legacy-round-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '옛 손질 왕복')
    const { asset } = await createCharacter(lib.root, {
      name: '옛 쿼터 두발', request: '기사', gameId: null, partRig: 'biped', mannequin: true
    })
    asset.meta.directionSet = 'quarter'
    asset.meta.directionParts = ['ne']
    await saveAssetMeta(asset)
    const picture = blankImage(48, 48)
    setPixel(picture, 24, 40, '#ecb572')
    await seedTouch(asset, picture, ['#ecb572'])
    const store = new StageStore(asset, TOUCH)
    const before = await store.latestVersion()
    expect(before?.version).toBe(1)

    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('옛 쿼터 두발').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(page.locator('.ws-map')).toHaveCount(0)
      await button('손질 단계 화면에서 이어 하기').click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await expect(page.locator('.strip-box[title="손질"]')).toContainText('1판 확정')
      const back = button('픽셀 손질로 돌아가기')
      await expect(back).toHaveCSS('height', '36px')
      await back.click()
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      await expect(page.locator('.ws-map')).toHaveCount(0)
      expect(await store.latestVersion()).toEqual(before)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
