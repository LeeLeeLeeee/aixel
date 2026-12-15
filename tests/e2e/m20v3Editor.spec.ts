import { _electron as electron, expect, test } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { readCheckSettings, writeCheckSettings } from '../../src/core/checkSettings'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

test('손질 그림과 발끝이 창과 서랍에 맞고 지적 세 줄과 다시 켜기가 보인다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m20-editor-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  try {
    const lib = await createLibrary(join(temp, 'library'), '시험')
    const picture = join(temp, 'person.png')
    const image = blankImage(64, 96)
    const rect = (x: number, y: number, width: number, height: number, color: string): void => {
      for (let top = y; top < y + height; top++) for (let left = x; left < x + width; left++) setPixel(image, left, top, color)
    }
    rect(21, 4, 22, 23, '#c77750')
    rect(21, 4, 22, 8, '#30223e')
    rect(16, 27, 32, 37, '#43796d')
    rect(20, 63, 10, 27, '#30223e')
    rect(34, 63, 10, 27, '#30223e')
    rect(16, 88, 14, 5, '#c77750')
    rect(34, 88, 14, 5, '#c77750')
    await writeFile(picture, encodePng(image))
    const { assetId } = await importPicture(lib, picture, { name: '손질 그림' })
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    const { document: first } = await stage.readDraft()
    await stage.applyEdit({ author: 'human', reason: '두 번째 컷', baseHash: documentHash(first), changes: duplicateFrame(first, first.frames[0].id).changes })
    const { document } = await stage.readDraft()
    const hash = documentHash(document)
    const checks = [
      ['stray', '떨어진 점'], ['strayPixels', '둘레와 색이 다른 칸'], ['jaggy', '들쭉날쭉한 선'], ['clusters', '색 덩어리']
    ].map(([id, label], index) => ({
      id, label, level: 'notice', ok: false, text: label, amount: '1칸',
      cells: [{ x: 21, y: 20 + index }], cellCount: 1, frameId: document.frames[0].id, candidateId: null, proposalId: null
    }))
    await mkdir(join(stage.dir, 'checks'), { recursive: true })
    await writeFile(join(stage.dir, 'checks', `${hash}.json`), JSON.stringify({ documentHash: hash, proposals: [], checks }))
    await writeCheckSettings(asset, ['clusters'])

    await writeClassicSettings(join(temp, 'user'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const shot = async (name: string): Promise<void> => {
        if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' })
      }
      const drawer = page.locator('.ed-drawer')
      const drawerButton = page.locator('.ed-bar-btn').filter({ hasText: /^검사/ })
      const zoom = page.locator('.ed-zoom span')
      const pictureFits = () => page.locator('.ed-scroll').evaluate((scroll) => {
        const art = scroll.querySelector('.ed-art')?.getBoundingClientRect()
        const ground = scroll.querySelector('.ed-ground')?.getBoundingClientRect()
        const area = scroll.getBoundingClientRect()
        return !!art && !!ground && art.top >= area.top && art.bottom <= area.bottom && ground.bottom <= area.bottom
      })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
      await page.getByRole('button', { name: '손질 그림', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      await expect(page.locator('.ed-ground-tag')).toBeVisible()
      await shot('touch-1440')
      const large = await zoom.innerText()
      await drawerButton.click()
      await expect(drawer).toContainText('지적 3개')
      await expect(drawer.locator('.ed-check-off')).toContainText('색 덩어리')
      await expect.poll(pictureFits).toBe(true)
      await shot('touch-checks-1440')

      await page.setViewportSize({ width: 1280, height: 800 })
      await expect.poll(pictureFits).toBe(true)
      await shot('touch-checks-1280')
      await drawerButton.click()
      await expect(drawer).toBeHidden()
      await expect.poll(pictureFits).toBe(true)
      await shot('touch-1280')

      await expect(zoom).not.toHaveText(large)
      // W74 wfix-d (5db4f1b): the view bar's toggles are 36px, so one row is 36 + 10 padding + 1 border.
      expect((await page.locator('.ed-viewbar').boundingBox())?.height).toBe(47)
      const looks = page.getByRole('group', { name: '보기', exact: true })
      const plain = looks.getByRole('button', { name: '그대로', exact: true })
      const silhouette = looks.getByRole('button', { name: '실루엣', exact: true })
      const lookButtons = await looks.getByRole('button').all()
      expect(lookButtons).toHaveLength(3)
      const boxes = await Promise.all(lookButtons.map((button) => button.boundingBox()))
      for (const box of boxes) {
        expect(box?.width).toBeGreaterThanOrEqual(36)
        expect(box?.height).toBeGreaterThanOrEqual(36)
      }
      await silhouette.click()
      await expect(silhouette.locator('.ed-picked')).toBeVisible()
      await expect(plain.locator('.ed-picked')).toBeHidden()
      expect(await Promise.all(lookButtons.map((button) => button.boundingBox()))).toEqual(boxes)
      await plain.click()
      const area = page.locator('.ed-canvas-area')
      const beforeMore = await area.boundingBox()
      const more = page.getByRole('button', { name: '더 보기', exact: true })
      const hidden = page.getByRole('button', { name: /^가려진 곳 보기/ })
      await more.click()
      await expect(hidden).toBeEnabled()
      await expect(hidden).toContainText('끔')
      expect(await area.boundingBox()).toEqual(beforeMore)
      await page.keyboard.press('Escape')
      await expect(hidden).toBeHidden()
      await more.click()
      await page.getByRole('heading', { name: '팔레트', exact: true }).click()
      await expect(hidden).toBeHidden()
      const small = await zoom.innerText()
      await drawerButton.click()
      // 2판 2-8: the zoom fitted with the drawer open at this size stays when the drawer opens again.
      await expect(zoom).toHaveText(small)
      await expect.poll(pictureFits).toBe(true)
      const rows = drawer.locator('.ed-check-item')
      await expect(rows).toHaveCount(3)
      for (const row of await rows.all()) {
        await expect(row.getByRole('button', { name: /그 픽셀 보기/ })).toBeInViewport({ ratio: 1 })
      }
      const settings = drawer.locator('.ed-check-settings')
      const art = page.locator('.ed-art')
      const beforeSettings = await art.boundingBox()
      const beforeSettingsZoom = await zoom.innerText()
      const openSettings = settings.getByRole('button', { name: '검사 설정', exact: true })
      await openSettings.click()
      const clusters = settings.getByRole('checkbox', { name: '색 덩어리', exact: true })
      await expect(clusters).toBeInViewport({ ratio: 1 })
      await expect.poll(() => art.boundingBox()).toEqual(beforeSettings)
      await expect(zoom).toHaveText(beforeSettingsZoom)
      await page.keyboard.press('Escape')
      await expect(clusters).toBeHidden()
      expect(await art.boundingBox()).toEqual(beforeSettings)
      await openSettings.click()
      await expect(clusters).not.toBeChecked()
      await clusters.click()
      await expect(clusters).toBeChecked()
      await expect.poll(() => readCheckSettings(asset)).toEqual([])
      await expect(page.locator('.ed-msg')).toContainText('색 덩어리 다시 켬')
      await expect(drawer.locator('.ed-check-off')).toHaveCount(0)
      await expect.poll(pictureFits).toBe(true)
      const afterSettings = await zoom.innerText()
      await drawerButton.click()
      await expect(zoom).toHaveText(afterSettings)
      await page.setViewportSize({ width: 1440, height: 900 })
      // 2판 2-8: 「large」 was fitted with the timeline out (several cuts open it); folded at 1440 the picture fits larger.
      await expect.poll(pictureFits).toBe(true)
      await expect(zoom).not.toHaveText(afterSettings)
      await page.getByRole('button', { name: '크게 보기' }).click()
      const manual = await zoom.innerText()
      await drawerButton.click()
      await page.setViewportSize({ width: 1280, height: 800 })
      await expect(drawer).toBeVisible()
      await expect(zoom).toHaveText(manual)
      await page.getByRole('button', { name: '단계 화면으로', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      // Opened again, it fits anew (with the timeline out, 2판 2-8) instead of keeping the hand-picked zoom.
      await expect(page.locator('.ed-bar-btn', { hasText: '타임라인' })).toHaveAttribute('aria-expanded', 'true')
      await expect(zoom).not.toHaveText(manual)
      await expect.poll(pictureFits).toBe(true)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
