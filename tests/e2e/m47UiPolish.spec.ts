// M47 화면 손보기 (사용자 메모 2026-12-11):
// 1 단추 글자는 한 줄 (「다시 검사」, 동작 탭 「걷기 고름」), 1440과 900 폭에서 창 밖으로 넘치지 않음.
// 2 게임에 보낸 뒤 「보냄」과 「폴더 열기」가 한 줄.
// 3 단계 화면은 지금 그림 하나로 열리고, 비교는 고를 때만 켜짐. 확정 판과 같은 작업본은 「같음」이라고 글자로 알림.
//   모형 단계도 처음에는 밀어 보기 선이 없음.
// 4 동작 고르기: 카드를 고르면 바로 재생, 카드에 올리면 카드 안 작은 그림이 재생.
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
import { findRigLayer, setJoints } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { quarterBiped } from '../fixtures/quarterBiped'
import { openNewAsset } from './newAsset'
import { toStageScreen } from './stageScreen'

const DARK = '#14121a'
const RED = '#c0602e'
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** Visible buttons whose words take more than one line, or that reach past the screen's right edge. */
async function badButtons(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = []
    const skip = '.todo-group, .body-sketch-recent, .body-sketch-candidate, .pick-card'
    // A screen with its own minimum width (the editor's 1280) scrolls instead; its edge is that width.
    const app = document.querySelector('.app')
    const edge = Math.max(window.innerWidth, app ? Number.parseFloat(getComputedStyle(app).minWidth) || 0 : 0)
    for (const button of Array.from(document.querySelectorAll<HTMLElement>('.btn, .btn-primary'))) {
      const box = button.getBoundingClientRect()
      if (box.width === 0 || button.closest(skip)) continue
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

/** A picture at 04 confirmed as v1, with `cuts` cuts; `differ` leaves a draft that is not v1. */
async function confirmedPicture(lib: Library, temp: string, name: string, { cuts = 1, differ = false } = {}): Promise<string> {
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
  // W66 U18: the stage compares the cut it shows (the first), so the moved cut goes first to make a picture that differs.
  if (differ) await save('한 칸', (doc) => addFrame(doc, { at: 0, durationMs: 100, cels: { [layerId]: { image: cel.image, x: cel.x + 1, y: cel.y } } }).changes)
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
    if (python) await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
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
    const thumbs = page.getByRole('group', { name: '몸 틀 모양' })
    await expect(thumbs.getByRole('button')).toHaveCount(6)
    expect(await painted(page, '.body-thumbs canvas[data-plan="quadruped@latest"]')).toBeGreaterThan(20)
    const thumb = thumbs.getByRole('button', { name: /네발짐승/ })
    const none = thumbs.getByRole('button', { name: /몸 틀 없음/ })
    await expect(none.getByText('선택됨', { exact: true })).toBeVisible()
    await thumb.focus()
    const before = await thumb.boundingBox()
    await thumb.press('Space')
    await expect(page.getByRole('combobox', { name: '몸 틀', exact: true })).toHaveCount(0)
    await expect(thumb).toHaveAttribute('aria-pressed', 'true')
    await expect(thumb.getByText('선택됨', { exact: true })).toBeVisible()
    await expect(none.getByText('선택됨', { exact: true })).toBeHidden()
    expect(await thumb.boundingBox()).toEqual(before)
    await button(page, '그만두기').click()
    await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
    await expect(page.locator('.mannequin-plan-row canvas.body-thumb')).toHaveCount(4)
    expect(await painted(page, '.mannequin-plan-row canvas[data-plan^="humanoid@"]')).toBeGreaterThan(20)
  })
})

test('M47 3: 단계 화면은 지금 그림 하나로 열리고 비교는 고를 때만, 확정 판과 같으면 「같음」', async () => {
  await withApp('compare', async (lib, temp) => {
    await confirmedPicture(lib, temp, '같은 판')
    await confirmedPicture(lib, temp, '다른 판', { differ: true })
  }, async (page) => {
    // A draft that differs from v1 opens on the draft alone; the slide line comes when asked for, and goes.
    await button(page, '다른 판').click()
    await expect(page.locator('.pic-area')).toBeVisible()
    const wipe = button(page, '밀어 보기')
    const version = page.locator('button.ver-card').filter({ hasText: '1판' })
    await expect(page.locator('.pic-line')).toHaveCount(0)
    await expect(wipe).toHaveAttribute('aria-pressed', 'false')
    await expect(version).toHaveAttribute('aria-pressed', 'false')
    await expect(version).not.toContainText('비교 중')
    await expect(button(page, '지금 그림')).toHaveCount(0)
    await wipe.click()
    await expect(page.locator('.pic-line')).toBeVisible()
    await expect(wipe).toHaveAttribute('aria-pressed', 'true')
    await expect(version).toContainText('비교 중')
    await wipe.click()
    await expect(page.locator('.pic-line')).toHaveCount(0)
    await expect(version).toHaveAttribute('aria-pressed', 'false')
    await expect(version).not.toContainText('비교 중')
    await button(page, '라이브러리').click()
    // Right after confirming (the draft is v1): no line, and 「같음」 in words. W66 U18: with nothing to compare the
    // compare controls keep their space, hidden.
    await button(page, '같은 판').click()
    await expect(page.locator('.pic-area')).toBeVisible()
    await expect(page.locator('.pic-line')).toHaveCount(0)
    await expect(page.locator('.pic-bar [aria-label="비교 방식"]')).toHaveCSS('visibility', 'hidden')
    await expect(button(page, '어두운')).toBeVisible()
    await expect(page.getByText('1판과 같음 · 비교할 차이 없음')).toBeVisible()
    await expect(page.locator('.pic-line')).toHaveCount(0)
  })
})

test('M47 2: 게임에 보낸 뒤 「보냄」과 「폴더 열기」가 한 줄', async () => {
  await withApp('send', async (lib, temp) => { await confirmedPicture(lib, temp, '같은 판') }, async (page) => {
    await button(page, '같은 판').click()
    await button(page, '게임에 보내기').click()
    const sent = button(page, '보냄')
    await expect(sent).toBeDisabled({ timeout: 15_000 })
    const folder = page.locator('.todo-next').getByRole('button', { name: '폴더 열기', exact: true })
    const [a, b] = [await sent.boundingBox(), await folder.boundingBox()]
    expect(Math.abs(a!.y + a!.height / 2 - (b!.y + b!.height / 2))).toBeLessThan(4)
    expect(await page.locator('.todo-next .btn-primary').count()).toBeLessThanOrEqual(1)
  })
})

test('M47 6: 편집기 「뒤 컷 겹쳐 보기」, 마지막 컷에서는 없음', async () => {
  await withApp('onion', async (lib, temp) => { await confirmedPicture(lib, temp, '세 컷', { cuts: 3 }) }, async (page) => {
    await button(page, '세 컷').click()
    await toStageScreen(page, '손질')
    await button(page, '직접 고치기').click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    await expect(page.locator('.ed-cut-chip')).toContainText('컷 1')
    const next = page.getByRole('button', { name: /뒤 컷 겹쳐 보기/ })
    await expect(next).toBeEnabled()
    await next.click()
    await expect(next).toContainText('켬')
    await expect(page.getByRole('slider').first()).toBeVisible()
    // W70b 30번: the wash says which cut it is.
    await expect(page.locator('.ed-onion-key')).toHaveText('뒤 컷 파랑')
    await page.keyboard.press('.')
    await expect(page.locator('.ed-cut-chip')).toContainText('컷 2')
    await page.keyboard.press('.')
    await expect(page.locator('.ed-cut-chip')).toContainText('컷 3')
    await expect(next).toBeDisabled()
    await expect(next).toContainText('없음')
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
    await toStageScreen(page, '부위')
    await expect(page.locator('.pic-area')).toBeVisible()
    await sweep('부위 단계')
    await page.getByRole('button', { name: '동작', exact: true }).first().click()
    await expect(page.getByRole('navigation', { name: '동작 목록' })).toBeVisible()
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

test('M47 4: 동작 고르기는 고르면 바로 재생, 카드에 올리면 카드 안 작은 그림 재생', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  await withApp('pick', async (lib) => { await quarterBiped(lib, pythonPath!) }, async (page) => {
    await button(page, '쿼터 두발').click()
    await page.getByRole('button', { name: '동작', exact: true }).first().click()
    const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
    const run = picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 뛰기/ })
    await run.click()
    await expect(picker.getByRole('button', { name: '정지', exact: true })).toBeVisible()
    const main = picker.locator('canvas.pick-main')
    const firstLabel = await main.getAttribute('aria-label')
    await expect(main).not.toHaveAttribute('aria-label', firstLabel!, { timeout: 3000 })
    const walk = picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 걷기/ })
    const guide = walk.locator('canvas.pick-card-guide')
    await expect(guide).toHaveAttribute('data-cut', '0')
    await walk.hover()
    await expect(guide).not.toHaveAttribute('data-cut', '0', { timeout: 3000 })
  }, true)
})

test('W67a 리뷰 1: 관절 1판 확정 뒤 관절만 옮겨도 「같음」이 아니고 견줄 수 있다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  await withApp('joints', async (lib) => {
    const { assetId } = await quarterBiped(lib, pythonPath!)
    // The 05 draft keeps the picture of 1판; only one joint moves a cell, so the plain picture is the same.
    const joints = new StageStore<PixelDocument>(await openAsset(lib, assetId), '05-joints')
    const doc = (await joints.readDraft()).document
    const rig = findRigLayer(doc)!
    const bone = rig.skeleton!.bones.find(({ pivot }) => pivot.x + 1 < doc.width)!
    const moved = { x: bone.pivot.x + 1, y: bone.pivot.y }
    await joints.applyEdit({ author: 'tool:test', reason: '관절 한 칸', baseHash: documentHash(doc),
      changes: setJoints(doc, rig.id, { pivots: { [bone.id]: { before: bone.pivot, after: moved } } }) })
  }, async (page) => {
    await button(page, '쿼터 두발').click()
    await page.locator('.strip-box[title="관절"]').click()
    await expect(page.locator('.strip-box[title="관절"]')).toHaveAttribute('aria-current', 'step')
    await expect(page.locator('.pic-area')).toBeVisible()
    await expect(page.getByText('비교할 차이 없음')).toHaveCount(0)
    await expect(button(page, '밀어 보기')).toBeEnabled()
    await button(page, '밀어 보기').click()
    await expect(page.locator('.pic-line')).toBeVisible()
  }, true)
})

test('M47 3: 모형 단계는 처음에 밀어 보기 선 없이 모형이 든 그림으로', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  await withApp('model', async (lib) => { await quarterBiped(lib, pythonPath!) }, async (page) => {
    await button(page, '쿼터 두발').click()
    await page.locator('.strip-box[title="모형"]').click()
    await expect(page.locator('.strip-box[title="모형"]')).toHaveAttribute('aria-current', 'step')
    await expect(page.locator('.pic-area')).toBeVisible()
    await expect(page.locator('.pic-line')).toHaveCount(0)
  }, true)
})
