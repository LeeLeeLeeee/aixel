// U4 배치 (사용성 7, 9, 22, 23, 25): 편집기를 열면 그림이 그림 칸에 맞게 크게 열리고 타임라인, 편집 기록, 검사는 아래
// 한 줄로 접혀 있다. 펼친 칸은 그림을 가리지 않는다. 외곽선 그리기와 두 색 섞기는 오른쪽 칸에 뜨고 바뀔 칸을 그림 위에 미리
// 보인다. 색 바꾸기는 누르기 전에 바뀔 칸과 칸 수를 보인다. 라이브러리는 임시 폴더, 그림은 AIXEL_E2E_PICTURE(사본)나 작은 그림.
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

test('U4 배치: 접힌 아래 줄, 펼친 칸, 오른쪽 효과 칸과 그림 위 미리 보기, 색 바꾸기 미리 보기', async () => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u4b-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' })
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
    // The 04 checks as Python writes them: two notices that found cells, the rest passed.
    const draft = await stage.readDraft()
    const judged = documentHash(draft.document)
    const check = (id: string, label: string, level: 'block' | 'notice', cells: { x: number; y: number }[]) => ({
      id, label, level, ok: cells.length === 0, text: label, amount: cells.length ? `${cells.length}칸` : '0칸', cells, cellCount: cells.length, frameId: null, candidateId: null, proposalId: null
    })
    await mkdir(join(stage.dir, 'checks'), { recursive: true })
    await writeFile(join(stage.dir, 'checks', `${judged}.json`), JSON.stringify({ documentHash: judged, proposals: [], checks: [
      check('palette', '팔레트 밖 색', 'block', []),
      check('size', '크기', 'block', []),
      check('stray', '떨어진 점', 'notice', [{ x: 20, y: 20 }, { x: 21, y: 20 }]),
      check('ring', '둘레와 색이 다른 칸', 'notice', [{ x: 30, y: 24 }, { x: 31, y: 24 }, { x: 30, y: 25 }, { x: 31, y: 25 }]),
      ...['aa', 'banding', 'pillow', 'jaggy', 'noise'].map((id) => check(id, `${id} 검사`, 'notice', []))
    ] }))

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const tools = page.getByRole('navigation', { name: '도구' })
      const open = async (): Promise<void> => {
        await button('게 시험').click()
        await button('직접 고치기').click()
        await expect(page.locator('.ed-hit')).toBeVisible()
      }

      // 22번 at 1280×800: the picture opens fitted to the canvas, history and checks folded.
      await page.setViewportSize({ width: 1280, height: 800 })
      await open()
      await expect.soft(page.locator('.ed-history')).toBeHidden()
      await expect.soft(page.locator('.ed-checks')).toBeHidden()
      await expect.soft(page.locator('.ed-pop-intro')).toBeVisible()
      // The open timeline and the strip above the picture are outside the editable area.
      const area = await page.locator('.ed-scroll').boundingBox()
      const art = await page.locator('.ed-hit').boundingBox()
      if (!area || !art) throw new Error('no canvas')
      expect.soft(art.x).toBeGreaterThanOrEqual(area.x)
      expect.soft(art.y).toBeGreaterThanOrEqual(area.y)
      expect.soft(art.x + art.width).toBeLessThanOrEqual(area.x + area.width)
      expect.soft(art.y + art.height).toBeLessThanOrEqual(area.y + area.height)
      expect.soft(Math.max(art.width / area.width, art.height / area.height)).toBeGreaterThan(0.6)
      await button('단계 화면으로').click()
      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()

      // U4-1 at 1440×900.
      // The P and T note shows once per computer; it is cleared here to see it again at 1440×900.
      await page.evaluate(() => localStorage.removeItem('aixel.editor.popKeysIntro'))
      await page.setViewportSize({ width: 1440, height: 900 })
      await open()
      await expect.soft(page.locator('.ed-pop-intro')).toContainText('마우스 옆에 팔레트')
      await expect.soft(tools.getByRole('button', { name: '연필', exact: true }).locator('.ed-tool-key')).toHaveText('B')
      await expect.soft(page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' })).toBeVisible()
      await shot(page, 'U4-1-after')
      await page.locator('.ed-pop-intro').getByRole('button', { name: '닫기', exact: true }).click()

      // The timeline drawer keeps the cut boxes, 이 컷 되돌리기, 고른 컷만 다시 요청, 컷 구간 이름 붙이기 and the 1× preview, and the
      // picture moves up out of its way.
      await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
      const drawer = page.locator('.ed-drawer')
      await expect(drawer).toBeVisible()
      for (const name of ['이 컷 되돌리기', '고른 컷만 다시 요청', '컷 구간 이름 붙이기']) await expect.soft(drawer.getByRole('button', { name, exact: true })).toBeVisible()
      await expect.soft(drawer.locator('.ed-tl-preview')).toBeVisible()
      await drawer.getByRole('checkbox', { name: '컷 3 고르기' }).check()
      await drawer.getByRole('checkbox', { name: '컷 5 고르기' }).check()
      const drawerBox = await drawer.boundingBox()
      const moved = await page.locator('.ed-hit').boundingBox()
      if (!drawerBox || !moved) throw new Error('no drawer')
      // A picture taller than the space above the drawer scrolls instead.
      const scroll = await page.locator('.ed-scroll').boundingBox()
      const room = scroll ? drawerBox.y - scroll.y : 0
      if (moved.height <= room) expect.soft(moved.y + moved.height).toBeLessThanOrEqual(drawerBox.y + 1)
      // W70b 24번: the cut column (its buttons and their reason lines) stays inside the drawer, off the note line under it.
      const lastWhy = await drawer.locator('.ed-tl-why').last().boundingBox()
      if (!lastWhy) throw new Error('no reason line')
      expect.soft(lastWhy.y + lastWhy.height).toBeLessThanOrEqual(drawerBox.y + drawerBox.height)
      await shot(page, 'U4-1-after-b')

      // 23번: the checks drawer shows the two that found cells and folds the rest into one line.
      const checkDrawer = page.locator('.ed-bar-btn').filter({ hasText: /^검사/ })
      await checkDrawer.click()
      // The app adds its own 04 checks to these; all of them passed.
      await expect.soft(page.locator('.ed-check-row')).toHaveCount(2)
      const rest = Number((await page.locator('.ed-check-rest').innerText()).match(/나머지 (\d+)개 통과/)?.[1] ?? 0)
      expect.soft(rest).toBeGreaterThanOrEqual(5)
      await page.locator('.ed-check-row').nth(1).click()
      await shot(page, 'U4-1-after-c')
      await page.locator('.ed-check-rest').getByRole('button', { name: '펼치기' }).click()
      await expect.soft(page.locator('.ed-check-row')).toHaveCount(2 + rest)
      await checkDrawer.click()
      await expect(drawer).toBeHidden()

      // A selection on the picture for the effects.
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      const [w, h] = [Math.round(box.width / zoom), Math.round(box.height / zoom)]
      const select = async (): Promise<void> => {
        await tools.getByRole('button', { name: '사각형 선택', exact: true }).click()
        await page.mouse.move(...at(Math.floor(w * 0.4), Math.floor(h * 0.25)))
        await page.mouse.down()
        await page.mouse.move(...at(Math.floor(w * 0.75), Math.floor(h * 0.85)), { steps: 5 })
        await page.mouse.up()
      }
      await select()

      // U4-2: 외곽선 그리기 in the right column; turning 안티에일리어싱 on and off changes the cells shown on the picture.
      await tools.getByRole('button', { name: '외곽선 그리기', exact: true }).click()
      const outline = page.getByRole('dialog', { name: '외곽선 그리기' })
      await expect(outline).toBeVisible()
      await expect(tools.locator('[aria-pressed="true"]')).toHaveCount(0)
      await expect.soft(page.locator('.ed-side .ed-palette, .ed-side h2', { hasText: '팔레트' })).toHaveCount(0)
      await expect.soft(page.locator('.ed-commit')).toHaveClass(/ed-commit-quiet/)
      const count = outline.locator('.ed-fx-count')
      const picture = async (): Promise<Buffer> => page.locator('.ed-art canvas').first().screenshot()
      await outline.getByRole('group', { name: '색' }).getByRole('button', { name: '칠할 색' }).click()
      await expect.soft(outline.getByRole('group', { name: '칠할 색 고르기' })).toBeVisible()
      await expect.soft(page.locator('.ed-fx-tag')).toHaveText(/미리 보기/)
      await shot(page, 'U4-2-after')
      await outline.getByRole('checkbox', { name: '외곽선' }).uncheck()
      await expect.soft(count).toHaveText('바뀔 픽셀 0개')
      await expect.soft(outline.getByRole('button', { name: '그리기', exact: true })).toBeDisabled()
      const off = await picture()
      await outline.getByRole('checkbox', { name: '안티에일리어싱' }).check()
      await outline.getByRole('group', { name: '최소 길이' }).getByRole('button', { name: '4픽셀 이상' }).click()
      const aaText = await count.innerText()
      if (aaText === '바뀔 픽셀 0개') {
        await expect.soft(outline.locator('.ed-fx-text')).toContainText('꺾임 없음')
        await shot(page, 'U4-2-after-b')
        await outline.getByRole('group', { name: '최소 길이' }).getByRole('button', { name: '2픽셀 이상' }).click()
      }
      await expect.soft(count).not.toHaveText('바뀔 픽셀 0개')
      expect.soft((await picture()).equals(off), '안티에일리어싱을 켜면 그림 위 미리 보기가 바뀌어야 합니다').toBe(false)
      if (aaText !== '바뀔 픽셀 0개') {
        await outline.getByRole('checkbox', { name: '안티에일리어싱' }).uncheck()
        await expect.soft(outline.locator('.ed-fx-text')).toContainText('하나 켜기')
        await shot(page, 'U4-2-after-b')
      }
      await outline.getByRole('button', { name: '취소' }).click()
      await expect(outline).toBeHidden()
      await expect(tools.getByRole('button', { name: '사각형 선택' })).toHaveAttribute('aria-pressed', 'true')
      await expect.soft(page.locator('.ed-commit')).not.toHaveClass(/ed-commit-quiet/)

      // U4-3: 두 색 섞기 with two-colour rows and the same preview.
      await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^섞기/ }).click()
      const dither = page.getByRole('dialog', { name: '두 색 섞기' })
      await expect(dither).toBeVisible()
      await expect(tools.locator('[aria-pressed="true"]')).toHaveCount(0)
      await expect.soft(dither.getByRole('radiogroup', { name: '색 조합' }).locator('.ed-fx-pair').first()).toContainText('곳')
      await dither.getByRole('group', { name: '무늬' }).getByRole('button', { name: '점점 옅게' }).click()
      await expect.soft(dither.locator('.ed-fx-count')).not.toHaveText('바뀔 픽셀 0개')
      await shot(page, 'U4-3-after')
      await page.keyboard.press('Escape')
      await expect(dither).toBeHidden()
      await expect(tools.getByRole('button', { name: '사각형 선택' })).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')

      // U4-4: 색 바꾸기 shows the cells and their count before the click, in a fixed place above the picture.
      await page.getByRole('button', { name: /^#[0-9a-f]{6}$/ }).last().click()
      await tools.getByRole('button', { name: '색 바꾸기', exact: true }).click()
      const chip = page.locator('.ed-swap-chip')
      await expect.soft(chip).toContainText('바꿀 색의 픽셀에 마우스 올리기')
      let shown = ''
      for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.55], [0.55, 0.45], [0.3, 0.6], [0.6, 0.3]]) {
        await page.mouse.move(...at(Math.floor(w * fx), Math.floor(h * fy)))
        shown = await chip.innerText()
        if (/\d픽셀/.test(shown)) break
      }
      expect.soft(shown).toMatch(/[\d,]+픽셀/)
      const chipBox = await chip.boundingBox()
      const artBox = await page.locator('.ed-hit').boundingBox()
      if (chipBox && artBox) expect.soft(chipBox.y + chipBox.height).toBeLessThanOrEqual(artBox.y)
      await shot(page, 'U4-4-after')
      const n = shown.match(/([\d,]+)픽셀/)?.[1]?.replace(/,/g, '')
      await page.mouse.down()
      await page.mouse.up()
      if (n && n !== '0') await expect.soft(page.locator('.ed-msg')).toContainText(`${n}픽셀`)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
