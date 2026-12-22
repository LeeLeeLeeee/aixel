// M47 화면 손보기 (사용자 메모 2026-12-11):
// 1 단추 글자는 한 줄 (「다시 검사」, 동작 탭 「걷기 고름」), 1440과 900 폭에서 창 밖으로 넘치지 않음.
// 2 게임에 보낸 뒤 「보냄」과 「폴더 열기」가 한 줄.
// 3 단계 화면은 지금 그림 하나로 열리고, 비교는 고를 때만 켜짐. 확정 판과 같은 작업본은 「같음」이라고 글자로 알림.
// 4 새 동작 원본의 재생과 컷 이동.
// 5 몸 틀 고르기와 몸 틀 카드에 틀마다 작은 그림.
// 6 편집기 「뒤 컷 겹쳐 보기」.
// 라이브러리와 앱 사용자 폴더는 임시 폴더.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { quarterBiped } from '../fixtures/quarterBiped'
import { openNewAsset } from './newAsset'
import { openTaskMotion, toStageScreen } from './stageScreen'
import { openSheetSource } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const DARK = '#14121a'
const RED = '#c0602e'
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** Visible buttons whose words take more than one line, or that reach past the screen's right edge. */
async function badButtons(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = []
    const skip = '.todo-group, .body-sketch-recent, .body-sketch-candidate'
    // A screen with its own minimum width (the editor's 1280) scrolls instead; its edge is that width.
    for (const button of Array.from(document.querySelectorAll<HTMLElement>('.btn, .btn-primary'))) {
      const box = button.getBoundingClientRect()
      if (box.width === 0 || button.closest(skip)) continue
      const screen = button.closest('.ws, .app')
      const edge = Math.max(window.innerWidth, screen ? Number.parseFloat(getComputedStyle(screen).minWidth) || 0 : 0)
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
      const rects: DOMRect[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || (node.parentElement && getComputedStyle(node.parentElement).visibility === 'hidden')) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        rects.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0))
      }
      if (!rects.length) continue
      const top = Math.min(...rects.map((r) => r.top))
      const bottom = Math.max(...rects.map((r) => r.bottom))
      const line = Math.max(...rects.map((r) => r.height))
      const name = button.textContent?.trim() ?? ''
      if (bottom - top > line * 1.5) bad.push(`두 줄: ${name}`)
      let scroller = false
      for (let el = button.parentElement; el; el = el.parentElement) if (/(auto|scroll)/.test(getComputedStyle(el).overflowX)) scroller = true
      if (!scroller && box.right + window.scrollX > edge + 1) bad.push(`넘침: ${name}`)
    }
    return bad
  })
}

/** Cells a canvas has painted (alpha above 0). */
const painted = (page: Page, selector: string) => page.locator(selector).first().evaluate((canvas: HTMLCanvasElement) => {
  const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
  let n = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++
  return n
})

async function picture(path: string, colour: string): Promise<void> {
  const image = blankImage(48, 48)
  for (let y = 10; y < 44; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, x === 14 || x === 33 ? DARK : colour)
  await writeFile(path, encodePng(image))
}

/** A picture at 04 confirmed as v1, with `cuts` cuts. */
async function confirmedPicture(lib: Library, temp: string, name: string, { cuts = 1 } = {}): Promise<string> {
  const png = join(temp, `${name}.png`)
  await picture(png, RED)
  const { assetId } = await importPicture(lib, png, { name, palette: [DARK, RED] })
  const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  const save = async (reason: string, make: (doc: PixelDocument) => EditChange[]): Promise<void> => {
    const doc = (await stage.readDraft()).document
    await stage.applyEdit({ author: 'tool:test', reason, baseHash: documentHash(doc), changes: make(doc) })
  }
  const first = (await stage.readDraft()).document
  const layerId = first.layers[0].id
  const cel = first.layers[0].kind === 'pixel' ? first.layers[0].cels[first.frames[0].id] : undefined
  if (!cel) throw new Error('no picture')
  for (let i = 1; i < cuts; i++) await save(`${i + 1}컷`, (doc) => addFrame(doc, { durationMs: 100, cels: { [layerId]: { image: cel.image, x: cel.x, y: cel.y } } }).changes)
  await stage.commitVersion('human')
  return assetId
}

type App = Awaited<ReturnType<typeof electron.launch>>

/** A library in a temp folder made by `setup`, the app opened on it at 1440×900, then `run`. */
async function withApp(name: string, setup: (lib: Library, temp: string) => Promise<void>, run: (page: Page) => Promise<void>, python = false): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), `aixel-e2e-m47-${name}-`))
  let app: App | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await setup(lib, temp)
    const userData = join(temp, 'user')
    await mkdir(userData)
    if (python || name !== 'body') await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({
      ...(python ? { pythonPath, agyDraw: false } : {})
    }))
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await run(page)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('M47 5: 몸 틀을 고를 때와 몸 틀 카드에 틀마다 작은 그림', async () => {
  await withApp('body', async () => {}, async (page) => {
    await openNewAsset(page)
    const primary = page.getByRole('group', { name: '몸 틀 모양' })
    await expect(primary.getByRole('button')).toHaveCount(5)
    await primary.getByRole('button', { name: '더 보기' }).click()
    const thumbs = page.getByRole('group', { name: '몸 틀 선택' })
    await expect(thumbs.getByRole('button')).toHaveCount(6)
    for (const name of ['용', '고릴라', '고래', '물개']) await expect(thumbs.getByRole('button', { name: new RegExp(`^${name}.*예시`) })).toHaveCount(1)
    const thumb = primary.getByRole('button', { name: /네발짐승/ })
    const none = thumbs.getByRole('button', { name: /몸 틀 없음/ })
    await none.click()
    await expect(none.getByText('선택됨', { exact: true })).toBeVisible()
    await thumb.focus()
    const before = await thumb.boundingBox()
    await thumb.press('Space')
    await expect(page.getByRole('combobox', { name: '몸 틀', exact: true })).toHaveCount(0)
    await expect(thumb).toHaveAttribute('aria-pressed', 'true')
    expect(await painted(page, '.new-strip [aria-pressed="true"] canvas[data-plan="quadruped@latest"]')).toBeGreaterThan(20)
    await expect(none.getByText('선택됨', { exact: true })).toBeHidden()
    expect(await thumb.boundingBox()).toEqual(before)
    await button(page, '그만두기').click()
    await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
    await expect(page.locator('.mannequin-plan-row canvas.body-thumb')).toHaveCount(4)
    expect(await painted(page, '.mannequin-plan-row canvas[data-plan^="humanoid@"]')).toBeGreaterThan(20)
  })
})

test('M47 6: 편집기 「뒤 컷 겹쳐 보기」, 마지막 컷에서는 없음', async () => {
  await withApp('onion', async (lib, temp) => { await confirmedPicture(lib, temp, '세 컷', { cuts: 3 }) }, async (page) => {
    await button(page, '세 컷').click()
    await toStageScreen(page, '손질')
    await button(page, '직접 고치기').click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    const cuts = page.locator('.wt-cut')
    const next = button(page, '뒤 컷 겹치기')
    await expect(cuts.nth(0)).toHaveAttribute('aria-pressed', 'true')
    await expect(next).toBeEnabled()
    await next.click()
    await expect(next).toHaveAttribute('aria-pressed', 'true')
    await cuts.nth(1).click()
    await expect(next).toHaveAttribute('aria-pressed', 'true')
    await cuts.nth(2).click()
    await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
    await expect(next).toBeDisabled()
    await next.hover()
    await expect(next).toHaveAccessibleDescription(/마지막 컷 · 뒤 컷 없음/)
  })
})

test('M47 1: 단추 글자는 한 줄이고 1440과 900 폭에서 창 밖으로 넘치지 않음', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(120_000)
  await withApp('buttons', async (lib, temp) => {
    await quarterBiped(lib, pythonPath!)
    await confirmedPicture(lib, temp, '같은 판', { cuts: 3 })
  }, async (page) => {
    const sweep = async (where: string): Promise<void> => {
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 900 })
        expect(await badButtons(page), `${where} ${width}`).toEqual([])
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
    await expect(page.locator('.mannequin-card')).toBeVisible()
    await sweep('라이브러리')
    await page.getByRole('tab', { name: /^에셋/ }).click()
    await sweep('라이브러리 에셋')
    await button(page, '쿼터 두발').click()
    await toStageScreen(page)
    await expect(page.locator('.pic-area')).toBeVisible()
    await sweep('단계 화면')
    await openTaskMotion(page)
    await expect(page.locator('.ws')).toBeVisible()
    await sweep('동작 화면')
    await button(page, '라이브러리').click()
    await button(page, '같은 판').click()
    await toStageScreen(page, '손질')
    await expect(page.locator('.pic-area')).toBeVisible()
    await sweep('손질 단계')
    await button(page, '직접 고치기').click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    await sweep('편집기')
  }, true)
})

test('M47 4: 새 동작 원본의 그림을 재생하고 한 컷씩 고른다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  await withApp('pick', async (lib) => { await quarterBiped(lib, pythonPath!) }, async (page) => {
    await button(page, '쿼터 두발').click()
    await openTaskMotion(page)
    await page.locator('.ws-crumb-menu').first().click()
    await page.getByRole('menuitemcheckbox', { name: '새 동작 · 걷기', exact: true }).click()
    await openSheetSource(page)
    const main = page.locator('canvas.ms-guide-canvas')
    await expect(main).toHaveAttribute('data-cut', '0')
    await button(page, '재생').click()
    await expect(main).not.toHaveAttribute('data-cut', '0', { timeout: 3000 })
    await button(page, '멈춤').click()
    await page.locator('.wt-cut').nth(1).click()
    await expect(main).toHaveAttribute('data-cut', '1')
  }, true)
})
