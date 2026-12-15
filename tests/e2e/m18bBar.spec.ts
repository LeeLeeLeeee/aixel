// M18b: 편집기의 접힌 아래 줄 「재생」은 그림 칸에서 컷을 돌려 보이고, 그림을 누르면 멈추며 아무것도 그리지 않는다.
// 검사 줄의 「그 칸 보기」는 그 컷으로 가서 그 칸을 크게, 펼친 검사 칸에 가리지 않는 자리에 보인다.
// 라이브러리는 임시 폴더, 그림은 AIXEL_E2E_PICTURE(사본)나 작은 그림.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame, addTag } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

const DARK = '#14121a'
const RED = '#c0602e'
const LIGHT = '#f0c09a'

/** A small picture with three colours side by side when no real picture is given. */
async function smallPicture(path: string): Promise<void> {
  const image = blankImage(60, 40)
  // An ellipse with a dark rim, so the outline's antialias finds bends to soften with the red between the two.
  const inside = (x: number, y: number): boolean => (x - 30) ** 2 / 400 + (y - 20) ** 2 / 225 <= 1
  for (let y = 0; y < 40; y++) for (let x = 0; x < 60; x++) {
    if (!inside(x, y)) continue
    const rim = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)
    setPixel(image, x, y, rim ? DARK : LIGHT)
  }
  await writeFile(path, encodePng(image))
}

test('M18b: 아래 줄 재생, 검사 줄 그 칸 보기', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m18b-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    let png = process.env.AIXEL_E2E_PICTURE
    if (!png) {
      png = join(temp, '기준그림.png')
      await smallPicture(png)
    }
    const { assetId } = await importPicture(lib, png, { name: '게 시험', ...(process.env.AIXEL_E2E_PICTURE ? {} : { palette: [DARK, RED, LIGHT] }) })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const save = async (reason: string, make: (doc: PixelDocument) => EditChange[]): Promise<void> => {
      const doc = (await stage.readDraft()).document
      await stage.applyEdit({ author: 'tool:test', reason, baseHash: documentHash(doc), changes: make(doc) })
    }
    // Nine cuts of the same picture, cuts 2–9 a walk, confirmed as v1.
    const first = (await stage.readDraft()).document
    const layerId = first.layers[0].id
    const cel = first.layers[0].kind === 'pixel' ? first.layers[0].cels[first.frames[0].id] : undefined
    if (!cel) throw new Error('no picture')
    for (let i = 0; i < 8; i++) await save(`${i + 2}컷`, (doc) => addFrame(doc, { durationMs: 100, cels: { [layerId]: { image: cel.image, x: cel.x, y: cel.y } } }).changes)
    await save('walk', (doc) => addTag(doc, { name: 'walk', from: doc.frames[1].id, to: doc.frames[8].id }))
    await stage.commitVersion('human')
    // Two notices that found cells: 떨어진 점 on cut 3, 둘레와 색이 다른 칸 on the first cut.
    const draft = await stage.readDraft()
    const judged = documentHash(draft.document)
    const check = (id: string, label: string, cells: { x: number; y: number }[], frameId: string | null) => ({
      id, label, level: 'notice', ok: cells.length === 0, text: label, amount: cells.length ? `${cells.length}칸` : '0칸', cells, cellCount: cells.length, frameId, candidateId: null, proposalId: null
    })
    await mkdir(join(stage.dir, 'checks'), { recursive: true })
    // On the picture, whatever its size: one near the left legs, one in the middle.
    const { width: w, height: h } = draft.document
    const [sx, sy, rx, ry] = [Math.floor(w * 0.35), Math.floor(h * 0.6), Math.floor(w * 0.5), Math.floor(h * 0.5)]
    await writeFile(join(stage.dir, 'checks', `${judged}.json`), JSON.stringify({ documentHash: judged, proposals: [], checks: [
      check('m18b-stray', '떨어진 점', [{ x: sx, y: sy }, { x: sx + 1, y: sy }], draft.document.frames[2].id),
      check('m18b-ring', '둘레와 색이 다른 칸', [{ x: rx, y: ry }, { x: rx + 1, y: ry }, { x: rx, y: ry + 1 }, { x: rx + 1, y: ry + 1 }], draft.document.frames[0].id),
      // 리뷰 중간 3: a check at the picture's top-left corner, on cut 3.
      check('m18b-corner', '모서리 칸', [{ x: 0, y: 0 }, { x: 1, y: 0 }], draft.document.frames[2].id)
    ] }))

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('게 시험').click()
      await button('직접 고치기').click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      const bar = page.locator('.ed-bar')
      const chip = page.locator('.ed-cut-chip')
      const picture = async (): Promise<Buffer> => page.locator('.ed-art canvas').first().screenshot()

      // 2판 2-8: several cuts open with the timeline out; the bar holds the one set of cut buttons (the timeline has no
      // ‹ › of its own). Folding the timeline keeps them.
      const timeline = page.locator('.ed-bar-btn', { hasText: '타임라인' })
      await expect(timeline).toHaveAttribute('aria-expanded', 'true')
      await expect(bar.getByRole('button', { name: '재생', exact: true })).toBeVisible()
      await expect(page.locator('.ed-tl-step')).toHaveCount(0)
      await timeline.click()
      // 재생 in the folded bar plays the cuts on the canvas itself; the timeline stays folded.
      const play = bar.getByRole('button', { name: '재생', exact: true })
      await expect(play).toBeVisible()
      await expect.soft(page.locator('.ed-drawer')).toBeHidden()
      await expect(chip).toHaveText(/^컷 1 ·/)
      const still = await picture()
      const history = page.locator('.ed-bar-btn', { hasText: '편집 기록' })
      const edits = (await history.innerText()).match(/수정 \d+건/)?.[0] ?? ''
      expect(edits).not.toBe('')
      await shot(page, 'bar')
      await play.click()
      await expect(bar.getByRole('button', { name: '멈춤', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(chip).toContainText('재생 중')
      await expect(chip).toHaveText(/컷 [2-9] ·/)
      await shot(page, 'bar-playing')
      // The cut being edited does not change while it plays; a press on the picture stops it and draws nothing.
      await expect.soft(page.locator('.ed-bar-btn', { hasText: '타임라인' })).toContainText('컷 1/9')
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no canvas')
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      await expect(chip).toHaveText(/^컷 1 ·/)
      await expect.soft(history).toContainText(edits)
      expect.soft((await picture()).equals(still), '멈춘 뒤 그림은 고치던 컷 그대로여야 합니다').toBe(true)

      // 리뷰 중간 2: an edit key while playing only stops the play; the hidden cut's selection stays as it was.
      await page.keyboard.press('m')
      await page.mouse.move(box.x + box.width / 2 - 15, box.y + box.height / 2 - 15)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + 15, box.y + box.height / 2 + 15)
      await page.mouse.up()
      await expect(page.locator('.ed-sel')).toBeVisible()
      const unplayed = documentHash((await stage.readDraft()).document)
      await play.click()
      await expect(chip).toHaveText(/재생 중 · 컷 [2-9]/)
      await page.keyboard.press('Delete')
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      await expect(page.locator('.ed-msg')).toContainText('재생 멈춤')
      await shot(page, 'play-delete')
      await page.waitForTimeout(800)
      expect(documentHash((await stage.readDraft()).document), '재생 중 Delete는 칸을 지우지 않아야 합니다').toBe(unplayed)
      // 재확인: held down, the key's repeats after the stop do not clear the first cut's selection either.
      await play.click()
      await expect(chip).toHaveText(/재생 중 · 컷 [2-9]/)
      await page.keyboard.down('Delete')
      await expect(play).toHaveAttribute('aria-pressed', 'false')
      await page.keyboard.down('Delete')
      await page.keyboard.down('Delete')
      await page.waitForTimeout(800)
      expect(documentHash((await stage.readDraft()).document), '누른 채 반복되는 Delete도 칸을 지우지 않아야 합니다').toBe(unplayed)
      await page.keyboard.up('Delete')
      await page.keyboard.press('Escape')

      // 그 칸 보기: the check's cells come up larger, above the open checks drawer.
      await page.getByRole('button', { name: /^검사/ }).click()
      const drawer = page.locator('.ed-drawer')
      await expect(drawer).toBeVisible()
      const zoomOf = async (): Promise<number> => Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const before = await zoomOf()
      await drawer.getByRole('button', { name: '둘레와 색이 다른 칸 그 픽셀 보기' }).click()
      await expect(page.locator('.ed-drawer-note')).toContainText('검사 픽셀 확대')
      await expect.poll(zoomOf).toBeGreaterThan(before)
      const mark = page.locator('.ed-mark').first()
      await expect(mark).toBeVisible()
      const seen = async (): Promise<void> => {
        // The orange box is drawn 2px outside the cells; the cells inside it must show.
        const box = await mark.boundingBox()
        const m = box && { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 }
        const d = await drawer.boundingBox()
        const s = await page.locator('.ed-scroll').boundingBox()
        if (!m || !d || !s) throw new Error('no mark')
        expect.soft(m.y + m.height, '칸이 펼친 검사 칸 위에 있어야 합니다').toBeLessThanOrEqual(d.y)
        expect.soft(m.y).toBeGreaterThanOrEqual(s.y)
        expect.soft(m.x).toBeGreaterThanOrEqual(s.x)
        expect.soft(m.x + m.width).toBeLessThanOrEqual(s.x + s.width)
      }
      await seen()
      await expect.soft(drawer.locator('.ed-check-row[aria-pressed="true"]')).toContainText('보는 중')
      await shot(page, 'checks')

      // A check found on another cut moves there first.
      await drawer.getByRole('button', { name: '떨어진 점 그 픽셀 보기' }).click()
      await expect(chip).toHaveText(/^컷 3 ·/)
      await expect(drawer.locator('.ed-check-row[aria-pressed="true"]')).toContainText('떨어진 점')
      await seen()
      await shot(page, 'checks-other-cut')

      // 리뷰 중간 3: zoomed in to 48 times, the check at the picture's corner on another cut still comes into view.
      await drawer.getByRole('button', { name: '둘레와 색이 다른 칸 그 픽셀 보기' }).click()
      await expect(chip).toHaveText(/^컷 1 ·/)
      await page.locator('.ed-scroll').evaluate((element) => {
        for (let i = 0; i < 60; i++) element.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true }))
      })
      await expect(page.locator('.ed-zoom span')).toHaveText('48배')
      await drawer.getByRole('button', { name: '모서리 칸 그 픽셀 보기' }).click()
      await expect(chip).toHaveText(/^컷 3 ·/)
      await expect(drawer.locator('.ed-check-row[aria-pressed="true"]')).toContainText('모서리 칸')
      await expect.poll(zoomOf).toBeLessThan(48)
      await seen()
      await shot(page, 'checks-zoomed-edge')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
