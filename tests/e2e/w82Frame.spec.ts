// W82 I1 공통 틀: 시간 없는 화면은 시간표 없이 그림 1120×592, 단계 탭과 상태 글자, 아이콘 도구와 툴팁(마우스 · 키보드 같은 글),
// 상태줄 「검사 전」, 시간 있는 화면은 재생 줄 고정 · 행 46 · 레이어만 스크롤, 색 도구 접기, 1280×760에서 잘림 · 넘침 0,
// 재생할 때 자리 밀림 0. 라이브러리는 임시 폴더. 그림은 AIXEL_E2E_SHOTS가 있으면 남긴다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import { addLayer } from '../../src/core/methods/pixel/docChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { toTaskScreen } from './stageScreen'
import { tallCopy } from './w81AssetFixture'
import { openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

const DARK = '#14121a'
const RED = '#c0602e'
const LIGHT = '#f0c09a'

async function flame(path: string): Promise<void> {
  const image = blankImage(32, 32)
  for (let y = 8; y < 30; y++) for (let x = 6; x < 26; x++) {
    const d = (x - 16) ** 2 / 100 + (y - 22) ** 2 / 64
    if (d <= 1) setPixel(image, x, y, d > 0.7 ? DARK : y < 18 ? RED : LIGHT)
  }
  await writeFile(path, encodePng(image))
}

/** Words cut short, controls outside the 1280×720 window, buttons under 36: none in the frame's own zones. */
async function frameFaults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const faults: string[] = []
    const name = (el: Element): string => `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')} 「${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 24)}」`
    const zones = document.querySelectorAll('.ws-top, .ws-bar, .ws-tools, .ws-status, .ws-rows-head, .ws-rows-name')
    // Whatever sits in a name cell (264) stays inside it: the head's icons never run into 「컷 1」.
    for (const cell of Array.from(document.querySelectorAll('.ws-rows-name'))) {
      const edge = cell.getBoundingClientRect().right
      for (const el of Array.from(cell.querySelectorAll('button, select, .ws-row-tag, .wt-row-note'))) {
        if (el.getBoundingClientRect().right > edge + 0.5) faults.push(`이름 칸 밖 ${name(el)}`)
      }
    }
    for (const zone of Array.from(zones)) {
      for (const el of [zone, ...Array.from(zone.querySelectorAll('*'))]) {
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue
        if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
          && getComputedStyle(el).overflowX !== 'visible' && !el.matches('.ws-rows-head, .ws-rows-name')) faults.push(`잘림 ${name(el)} ${el.scrollWidth}>${el.clientWidth}`)
        if (el.matches('button, select') && !el.closest('.ws-rows-cells')) {
          if (box.right > 1280.5 || box.bottom > 720.5 || box.left < -0.5 || box.top < -0.5) faults.push(`창 밖 ${name(el)}`)
          // The timeline's own controls are 32, so that the usual rows fit without scrolling.
          if (box.height < (el.closest('.ws-timeline') ? 31.5 : 35.5)) faults.push(`36 미만 ${name(el)} ${box.height}`)
        }
      }
    }
    return faults
  })
}

test('W82 I1: 공통 틀 · 단계 탭 · 아이콘 도구 · 시간표 · 1280×760', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w82frame-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, '불꽃.png')
    await flame(png)
    const still = await importPicture(lib, png, { name: '불씨', palette: [DARK, RED, LIGHT] })
    const stillStage = new StageStore<PixelDocument>(await openAsset(lib, still.assetId), '04-touch')
    const moving = await importPicture(lib, png, { name: '불꽃', palette: [DARK, RED, LIGHT] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, moving.assetId), '04-touch')
    const save = async (reason: string, make: (doc: PixelDocument) => EditChange[]): Promise<void> => {
      const doc = (await stage.readDraft()).document
      await stage.applyEdit({ author: 'tool:test', reason, baseHash: documentHash(doc), changes: make(doc) })
    }
    const first = (await stage.readDraft()).document
    const layerId = first.layers[0].id
    const cel = first.layers[0].kind === 'pixel' ? first.layers[0].cels[first.frames[0].id] : undefined
    if (!cel) throw new Error('no picture')
    for (let i = 0; i < 5; i++) await save(`${i + 2}컷`, (doc) => addFrame(doc, { durationMs: 100 + i * 10, cels: { [layerId]: { image: cel.image, x: cel.x, y: cel.y } } }).changes)
    for (let i = 0; i < 6; i++) await save(`레이어 ${i + 2}`, (doc) => addLayer(doc, 'pixel', `불티 ${i + 1}`).changes)
    expect(still.assetId).not.toBe(moving.assetId)

    const userData = join(temp, 'user')
    await mkdir(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getMinimumSize())).toEqual([1280, 760])
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!

      // ── 시간 없는 화면(한 장 · 레이어 하나): 시간표 없이 그림이 그 자리까지.
      await button('불씨').click()
      await button('직접 고치기').click()
      await expect(page.locator('.ws')).toBeVisible()
      await expect(page.locator('.ed-hit')).toBeVisible()
      await expect(page.locator('.ws-timeline')).toHaveCount(0)
      expect((await box('.ws-top')).height).toBe(40)
      expect((await box('.ws-bar')).height).toBe(48)
      expect((await box('.ws-tools')).width).toBe(48)
      expect((await box('.ws-palette')).width).toBe(112)
      expect((await box('.ws-status')).height).toBe(40)
      const canvas = await box('.ws-canvas')
      expect([canvas.width, canvas.height]).toEqual([1120, 592])
      // 단계 탭: 이름 아래 상태 글자, 지금 단계 하나. 6단계 이하라 묶음 단추 없음.
      const now = page.locator('.ws-tab[aria-current="step"]')
      await expect(now).toHaveCount(1)
      await expect(now.locator('.ws-tab-word')).toHaveText('지금')
      for (const word of await page.locator('.ws-tab-word').allTextContents()) expect(['끝', '지금', '남음', '건너뜀']).toContain(word)
      // 상태줄: 검사가 돌기 전에는 「검사 전」, 돈 뒤 「막힘 n · 알림 n」(손질 단계는 열 때 검사가 돈다).
      await expect(page.locator('.ws-checks-btn')).toHaveText(/^(검사 전|막힘 \d+ · 알림 \d+)$/)
      // 아이콘 도구: 마우스는 0.4초 뒤, 키보드 초점은 바로 같은 글. Esc로 닫힘.
      const pencil = page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })
      await expect(pencil).toHaveAttribute('aria-pressed', 'true')
      await expect(pencil.locator('svg')).toHaveCount(1)
      await expect(pencil).toHaveText('')
      await pencil.hover()
      await expect(page.getByRole('tooltip')).toBeHidden()
      await expect(page.getByRole('tooltip')).toContainText('연필 B · 지금 도구', { timeout: 2000 })
      await shot(page, 'w82frame-still')
      await page.mouse.move(640, 300)
      await expect(page.getByRole('tooltip')).toBeHidden()
      for (const [name, key] of [['연필', 'B'], ['지우개', 'E'], ['스포이트', 'I'], ['채우기', 'G'], ['색 바꾸기', 'R'], ['사각형 선택', 'M']]) {
        const tool = page.locator('.ws-tools').getByRole('button', { name, exact: true })
        await tool.hover()
        await expect(page.getByRole('tooltip')).toContainText(`${name} ${key}`)
      }
      await page.keyboard.press('Escape')
      await test.step('외곽선 · 두 색 섞기 · 색 바꾸기는 적용 전에 캔버스에서 보인다', async () => {
        const tools = page.locator('.ws-tools')
        const pick = tools.getByRole('button', { name: '사각형 선택', exact: true })
        const { x, y, width } = await box('.ed-hit')
        const at = (col: number, row: number): [number, number] => [x + (col + 0.5) * width / 32, y + (row + 0.5) * width / 32]
        const picture = () => page.locator('.ed-art canvas.ed-layer').first().evaluate((el: HTMLCanvasElement) => el.toDataURL())
        const saved = async () => documentHash((await stillStage.readDraft()).document)
        const original = await saved()
        const pixels = await picture()
        await pick.click()
        await page.mouse.move(...at(4, 12))
        await page.mouse.down()
        await page.mouse.move(...at(27, 31), { steps: 5 })
        await page.mouse.up()
        await expect(page.locator('.ed-sel')).toBeVisible()

        await tools.getByRole('button', { name: '외곽선 그리기', exact: true }).click()
        const outline = page.getByRole('dialog', { name: '외곽선 그리기' })
        await expect(outline).toBeVisible()
        await expect(tools.locator('[aria-pressed="true"]')).toHaveCount(0)
        const outlineToggle = outline.getByRole('checkbox', { name: '외곽선', exact: true })
        await outlineToggle.uncheck()
        await expect(outline.locator('.ed-fx-count')).toHaveText('바뀔 픽셀 0개')
        await expect.poll(picture).toBe(pixels)
        await outlineToggle.check()
        await outline.getByRole('button', { name: '칠할 색', exact: true }).click()
        await outline.getByRole('group', { name: '칠할 색 고르기' }).getByRole('button', { name: RED, exact: true }).click()
        await expect(outline.locator('.ed-fx-count')).toHaveText(/바뀔 픽셀 [1-9][\d,]*개/)
        await expect.poll(picture).not.toBe(pixels)
        expect(await saved()).toBe(original)
        await shot(page, 'w82frame-outline')
        const four = outline.getByRole('button', { name: '4방향', exact: true })
        const eight = outline.getByRole('button', { name: '8방향', exact: true })
        await expect.soft(four.getByText('· 선택', { exact: true })).toBeVisible({ timeout: 1_000 })
        await eight.click()
        await expect.soft(eight.getByText('· 선택', { exact: true })).toBeVisible({ timeout: 1_000 })
        await expect.soft(four.getByText('· 선택', { exact: true })).toBeHidden()
        for (const name of ['취소', '그리기']) {
          const fullyInView = await outline.getByRole('button', { name, exact: true }).evaluate((el) => {
            const bounds = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.bottom - 2))
          })
          expect.soft(fullyInView, `${name} 버튼 하단`).toBe(true)
        }
        await outline.getByRole('button', { name: '취소' }).click()
        await expect(outline).toBeHidden()
        await expect(pick).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(picture).toBe(pixels)

        await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^섞기/ }).click()
        const dither = page.getByRole('dialog', { name: '두 색 섞기' })
        await expect(dither.getByRole('radiogroup', { name: '색 조합' })).toBeVisible()
        await expect(tools.locator('[aria-pressed="true"]')).toHaveCount(0)
        const pattern = dither.getByRole('group', { name: '무늬' })
        await pattern.getByRole('button', { name: '반반' }).click()
        const steps = pattern.getByRole('button', { name: '점점 옅게' })
        await steps.click()
        await expect(steps).toHaveAttribute('aria-pressed', 'true')
        await expect(dither.locator('.ed-fx-count')).toHaveText(/바뀔 픽셀 [1-9][\d,]*개/)
        await expect.poll(picture).not.toBe(pixels)
        expect(await saved()).toBe(original)
        await page.keyboard.press('Escape')
        await expect(dither).toBeHidden()
        await expect(pick).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(picture).toBe(pixels)
        await page.keyboard.press('Escape')

        await page.locator('.ws-palette').getByRole('button', { name: RED, exact: true }).click()
        await tools.getByRole('button', { name: '색 바꾸기', exact: true }).click()
        await page.mouse.move(...at(16, 22))
        await expect(page.locator('.ws-bar-note')).toHaveText(/[1-9][\d,]*픽셀 바뀜/)
        await expect.poll(picture).not.toBe(pixels)
        expect(await saved()).toBe(original)
        await page.keyboard.press('b')
        await expect(pencil).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(picture).toBe(pixels)
        await tools.getByRole('button', { name: '색 바꾸기', exact: true }).click()
        await page.mouse.click(...at(16, 22))
        await expect.poll(saved).not.toBe(original)
        await button('편집 기록').click()
        const note = page.locator('.ed-why-note')
        await expect(note).toBeVisible()
        await shot(page, 'w82frame-history')
        expect.soft(await note.evaluate((el) => {
          const pixels = el.parentElement?.nextElementSibling
          return pixels instanceof HTMLElement && el.getBoundingClientRect().right <= pixels.getBoundingClientRect().left
        }), '되돌리기 대상 글과 픽셀 수 사이').toBe(true)
        await button('편집 기록').click()
        await button('되돌리기').click()
        await expect.poll(saved).toBe(original)
      })
      await page.locator('.ws-tools').getByRole('button', { name: '지우개', exact: true }).focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(page.getByRole('tooltip')).toContainText('지우개 E')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('tooltip')).toBeHidden()
      // 되돌리기 · 다시 하기 · 편집 기록은 아이콘.
      for (const name of ['되돌리기', '다시 하기', '편집 기록']) await expect(page.locator('.ws-status').getByRole('button', { name, exact: true }).locator('svg')).toHaveCount(1)
      // 시간표가 없으니 색 도구 묶음은 펼쳐 둠.
      await expect(page.locator('.ws-tools .ic-folded')).toHaveCount(0)
      await expect(page.locator('.ws-tools').getByRole('button', { name: '밑바탕 색', exact: true })).toBeVisible()
      expect(await frameFaults(page)).toEqual([])

      // ── 시간 있는 화면(6컷 · 레이어 7): 재생 줄 고정, 행 46, 레이어만 스크롤.
      await page.locator('.ws-top').getByRole('button', { name: '라이브러리' }).click()
      await button('불꽃').click()
      await button('직접 고치기').click()
      await expect(page.locator('.ws-timeline')).toBeVisible()
      expect((await box('.ws-timeline')).height).toBe(180)
      expect((await box('.ws-canvas')).height).toBe(412)
      expect((await box('.ws-rows-head')).height).toBe(40)
      expect((await box('.ws-row')).height).toBe(34)
      expect((await box('.ws-rows-name')).width).toBe(264)
      const head = page.locator('.ws-rows-head')
      for (const name of ['재생', '이전 컷', '다음 컷', '반복']) await expect(head.getByRole('button', { name, exact: true }).locator('svg')).toHaveCount(1)
      const fixedTools = page.locator('.ws-timeline .ws-rows-with-tools > .wt-end')
      for (const name of ['앞 컷 겹치기', '뒤 컷 겹치기', '레이어 더하기']) await expect(fixedTools.getByRole('button', { name, exact: true }).locator('svg')).toHaveCount(1)
      await expect(fixedTools.getByRole('button', { name: '컷 더하기', exact: true })).toBeVisible()
      await expect(page.locator('.ws-row').first().getByRole('button', { name: /· 보임$/ }).locator('svg')).toHaveCount(1)
      // 앞 컷 겹치기: 첫 컷에서는 막힘(앞 컷 없음). 막힌 단추도 Tab으로 가면 이유가 바로 보이고, 눌러도 켜지지 않는다.
      const onion = fixedTools.getByRole('button', { name: '앞 컷 겹치기', exact: true })
      await expect(onion).toHaveAttribute('aria-disabled', 'true')
      await fixedTools.getByRole('button', { name: '뒤 컷 겹치기', exact: true }).focus()
      await page.keyboard.press('Shift+Tab')
      await expect(onion).toBeFocused()
      await expect(page.getByRole('tooltip')).toContainText('첫 컷 · 앞 컷 없음')
      await page.keyboard.press('Enter')
      await expect(onion).toHaveAttribute('aria-pressed', 'false')
      await page.keyboard.press('Escape')
      // 둘째 컷에서 켜면 툴팁 끝 「· 켜짐」.
      await page.locator('.wt-cut').nth(1).click()
      await onion.click()
      await expect(onion).toHaveAttribute('aria-pressed', 'true')
      // 색 도구 묶음은 한 단추(모서리 삼각형)로 접히고, 오른쪽 클릭으로 펼침.
      // 영역 고르기(사각형 · 같은 색 · 둘러 그리기)도 한 단추로 접힌다.
      await expect(page.locator('.ws-tools .ic-folded')).toHaveCount(2)
      const folded = page.locator('.ws-tools .ic-folded').last()
      await page.locator('.ws-tools .ic-folded').first().click({ button: 'right' })
      const areas = page.getByRole('menu', { name: '영역 고르기' })
      for (const name of ['사각형 선택', '같은 색 선택', '둘러 그려 선택']) await expect(areas.getByRole('button', { name, exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(areas).toBeHidden()
      await folded.click({ button: 'right' })
      const fly = page.getByRole('menu', { name: '색 도구' })
      for (const name of ['색 바꾸기', '외곽선 그리기', '밑바탕 색']) await expect(fly.getByRole('button', { name, exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(fly).toBeHidden()
      await test.step('접힌 색 도구 안에서 초점을 옮기고 Esc로 접는다', async () => {
        await folded.press('ArrowRight')
        const [replace, outline, backdrop] = ['색 바꾸기', '외곽선 그리기', '밑바탕 색']
          .map((name) => fly.getByRole('button', { name, exact: true }))
        await expect(replace).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(outline).toBeFocused()
        await page.keyboard.press('ArrowRight')
        await expect(backdrop).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(replace).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(backdrop).toBeFocused()
        await page.keyboard.press('ArrowLeft')
        await expect(outline).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await expect(replace).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(fly).toBeHidden()
        await expect(folded).toBeFocused()
      })
      await test.step('외곽선과 섞기는 컷을 바꾸면 닫히고 적용한 컷에만 저장된다', async () => {
        const cuts = page.locator('.wt-cut')
        const saved = async () => (await stage.readDraft()).document
        const original = await saved()
        const body = (doc: PixelDocument) => {
          const layer = doc.layers.find(({ id }) => id === layerId)
          if (layer?.kind !== 'pixel') throw new Error('그림 레이어가 필요합니다')
          return layer.cels
        }
        await page.locator('.ws-row').getByRole('button', { name: original.layers[0].name, exact: true }).click()
        const outline = page.getByRole('dialog', { name: '외곽선 그리기' })
        const dither = page.getByRole('dialog', { name: '두 색 섞기' })
        const openOutline = async () => {
          await folded.click({ button: 'right' })
          await fly.getByRole('button', { name: '외곽선 그리기', exact: true }).click()
          await outline.getByRole('checkbox', { name: '외곽선', exact: true }).check()
          await outline.getByRole('button', { name: '칠할 색', exact: true }).click()
          await outline.getByRole('group', { name: '칠할 색 고르기' }).getByRole('button', { name: RED, exact: true }).click()
        }
        const openDither = async () => {
          await button('사각형 선택').click()
          const { x, y, width } = await box('.ed-hit')
          const pixel = (col: number, row: number): [number, number] => [x + width * (col + .5) / 32, y + width * (row + .5) / 32]
          await page.mouse.move(...pixel(6, 12))
          await page.mouse.down()
          await page.mouse.move(...pixel(26, 30))
          await page.mouse.up()
          await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^섞기/ }).click()
          await dither.getByRole('button', { name: '점점 옅게', exact: true }).click()
        }
        for (const { panel, open, apply } of [
          { panel: outline, open: openOutline, apply: '그리기' },
          { panel: dither, open: openDither, apply: '섞기' }
        ]) {
          await cuts.first().click()
          await open()
          await expect(panel).toBeVisible()
          await cuts.nth(1).click()
          await expect(panel).toBeHidden()
          expect(documentHash(await saved())).toBe(documentHash(original))
          await open()
          await panel.getByRole('button', { name: apply, exact: true }).click()
          const secondId = original.frames[1].id
          await expect.poll(async () => body(await saved())[secondId]).not.toEqual(body(original)[secondId])
          expect(body(await saved())[original.frames[0].id]).toEqual(body(original)[original.frames[0].id])
          await button('되돌리기').click()
          await expect.poll(async () => documentHash(await saved())).toBe(documentHash(original))
        }
        await page.keyboard.press('Escape')
      })
      // 행을 내려도 머리 줄은 그 자리.
      const headY = (await box('.ws-rows-head')).y
      const fixedPosition = await fixedTools.boundingBox()
      const scrolled = await page.locator('.ws-rows').evaluate((el) => {
        el.scrollTop = el.scrollHeight
        return el.scrollTop
      })
      expect(scrolled).toBeGreaterThan(0)
      expect((await box('.ws-rows-head')).y).toBe(headY)
      expect(await fixedTools.boundingBox()).toEqual(fixedPosition)
      for (const name of ['앞 컷 겹치기', '뒤 컷 겹치기', '레이어 더하기', '컷 더하기']) {
        await expect(fixedTools.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
      }
      await shot(page, 'w82frame-moving')
      expect(await frameFaults(page)).toEqual([])
      // 재생해도 둘째 줄 · 머리 줄 자리는 그대로.
      const before = await Promise.all(['.ws-tabs', '.ws-next', '.ws-state', '.wt-speed'].map(box))
      await head.getByRole('button', { name: '재생', exact: true }).click()
      await expect(head.getByRole('button', { name: '멈춤', exact: true })).toBeVisible()
      expect(await Promise.all(['.ws-tabs', '.ws-next', '.ws-state', '.wt-speed'].map(box))).toEqual(before)
      await shot(page, 'w82frame-playing')
      await head.getByRole('button', { name: '멈춤', exact: true }).click()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W82 I1: 자세 화면의 붙는 점과 도는 점 도구', async () => {
  const { fixture, open } = await tallCopy('W82 붙는 점과 도는 점')
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await toTaskScreen(page, '자세 확인')
      const tools = page.locator('.ws-tools')
      for (const name of ['붙는 점', '도는 점']) {
        const tool = tools.getByRole('button', { name, exact: true })
        await tool.hover()
        const tip = page.getByRole('tooltip')
        await expect(tip).toContainText(name)
        await expect(tip).toContainText('누른 픽셀로 옮김')
        await tool.click()
        await expect(tool).toHaveAttribute('aria-pressed', 'true')
      }

      // W85 (옛 u4aEditorWords 「붙는 점 보기」): 관절 화면의 「부위」에서 붙는 점·도는 점을 켜고 끔, 자리는 그대로.
      await openStage(page, /^관절/)
      await page.getByRole('button', { name: '부위', exact: true }).click()
      const pointView = page.locator('.ws-bar').getByRole('button', { name: '붙는 점 보기', exact: true })
      await expect(pointView).toHaveAttribute('aria-pressed', 'true')
      await page.locator('.wa-pick-row b').first().click()
      const points = page.locator('.ed-point')
      await expect(points.first()).toBeVisible()
      await expect(page.locator('.ed-point-strong')).not.toHaveCount(0)
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'w85-part-points.png') })
      const places = () => Promise.all(['.ws-bar', '.ws-canvas', '.ws-tools'].map(async (sel) => page.locator(sel).first().boundingBox()))
      const before = await places()
      await pointView.click()
      await expect(pointView).toHaveAttribute('aria-pressed', 'false')
      await expect(points).toHaveCount(0)
      expect(await places()).toEqual(before)
      await pointView.click()
      await expect(points.first()).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})
