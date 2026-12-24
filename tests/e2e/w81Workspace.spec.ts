// W81 A: 공통 작업 화면 틀. 픽셀 편집기가 기본으로 공통 틀 안에서 열린다.
// 칸 크기, 다음 행동 하나, 검사 목록에서 그 컷으로, 실행 목록, 칠하기·되돌리기 뒤 다른 화면에 갔다 와도 같은 컷·레이어·배율,
// 라이브러리는 임시 폴더. 그림은 AIXEL_E2E_SHOTS가 있으면 남긴다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { EDITOR_IPC } from '../../src/shared/api'
import { pauseIpc, writeTestSettings } from './taskFixture'

// The cut heads and row names: the A stand-in (.ws-*) or B's timeline (.wt-*).
const CUT = '.ws-cut-head, .wt-cut'
const ROW_NAME = '.ws-row-name, .wt-row-name'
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

test('W81A: 작업 화면 틀 · 칸 크기 · 검사 · 복귀', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81a-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, '불꽃.png')
    await flame(png)
    const { assetId } = await importPicture(lib, png, { name: '불꽃', palette: [DARK, RED, LIGHT] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const save = async (reason: string, make: (doc: PixelDocument) => EditChange[]): Promise<void> => {
      const doc = (await stage.readDraft()).document
      await stage.applyEdit({ author: 'tool:test', reason, baseHash: documentHash(doc), changes: make(doc) })
    }
    // Six cuts and seven layers, so the rows scroll under the head.
    const first = (await stage.readDraft()).document
    const layerId = first.layers[0].id
    const cel = first.layers[0].kind === 'pixel' ? first.layers[0].cels[first.frames[0].id] : undefined
    if (!cel) throw new Error('no picture')
    for (let i = 0; i < 5; i++) await save(`${i + 2}컷`, (doc) => addFrame(doc, { durationMs: 100 + i * 10, cels: { [layerId]: { image: cel.image, x: cel.x, y: cel.y } } }).changes)
    for (let i = 0; i < 6; i++) await save(`레이어 ${i + 2}`, (doc) => addLayer(doc, 'pixel', `불티 ${i + 1}`).changes)
    const draft = await stage.readDraft()
    const judged = documentHash(draft.document)
    await mkdir(join(stage.dir, 'checks'), { recursive: true })
    await writeFile(join(stage.dir, 'checks', `${judged}.json`), JSON.stringify({ documentHash: judged, proposals: [], checks: [
      { id: 'w81-center', label: '가운데 칸', level: 'notice', ok: false, text: '가운데 칸', cells: [{ x: 16, y: 16 }], cellCount: 1, frameId: draft.document.frames[0].id, candidateId: null, proposalId: null },
      { id: 'w81-stray', label: '떨어진 점', level: 'notice', ok: false, text: '떨어진 점', amount: '2칸', cells: [{ x: 4, y: 4 }, { x: 5, y: 4 }], cellCount: 2, frameId: draft.document.frames[3].id, candidateId: null, proposalId: null },
      { id: 'w81-edge', label: '모서리 칸', level: 'notice', ok: false, text: '모서리 칸', cells: [{ x: 0, y: 0 }], cellCount: 1, frameId: draft.document.frames[3].id, candidateId: null, proposalId: null }
    ] }))

    const userData = join(temp, 'user')
    await writeTestSettings(userData)
    const launch = { args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } }
    const app = await electron.launch(launch)
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('불꽃').click()
      await button('직접 고치기').click()
      await expect(page.locator('.ws')).toBeVisible()
      await expect(page.locator('.ed-hit')).toBeVisible()

      // 칸 크기(W82): 첫째 줄 40, 둘째 줄 48, 그림 1120×412, 시간표 180, 상태줄 40, 도구 48, 팔레트 112, 행 46, 이름 칸 264.
      const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!
      expect((await box('.ws-top')).height).toBe(40)
      expect((await box('.ws-bar')).height).toBe(48)
      const canvas = await box('.ws-canvas')
      expect([canvas.width, canvas.height]).toEqual([1120, 412])
      expect((await box('.ws-timeline')).height).toBe(180)
      expect((await box('.ws-status')).height).toBe(40)
      expect((await box('.ws-tools')).width).toBe(48)
      expect((await box('.ws-palette')).width).toBe(112)
      expect((await box('.ws-rows-name')).width).toBe(264)
      expect((await box('.ws-row')).height).toBe(46)
      // 주황은 다음 행동 하나.
      await expect(page.locator('.ws-next')).toHaveCount(1)
      await expect(page.locator('.ws-state')).not.toBeEmpty()
      const controls = page.locator('.ws-bar button, .ws-status button, .ws-next')
      await expect.poll(() => controls.evaluateAll((buttons) => {
        const heights = buttons.flatMap((button) => {
          const rect = button.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && getComputedStyle(button).visibility === 'visible' ? [rect.height] : []
        })
        return heights.length ? Math.min(...heights) : 0
      })).toBeGreaterThanOrEqual(36)
      await expect(page.locator('.ws-top').getByRole('button', { name: '설정' })).toBeVisible()
      await expect(page.locator('.ws-top .top-runs')).toBeVisible()
      await expect(page.getByRole('button', { name: '연필' })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-tools [aria-pressed="true"]')).toHaveCount(1)
      await shot(page, 'w81a-main')

      // W82 단계 탭: 이 에셋의 단계, 지금 단계 이름 아래 「지금」, 단계 번호 없음.
      const tasks = page.getByRole('group', { name: '단계' })
      await expect(tasks.locator('[aria-current="step"]')).toContainText('지금')
      await expect(tasks).not.toContainText(/\d+ ?손질/)

      // 보기 메뉴: 격자 끄고 켜기.
      await page.locator('.ws-top').getByRole('button', { name: '보기', exact: true }).click()
      const grid = page.getByRole('menuitemcheckbox', { name: /격자/ })
      await expect(grid).toHaveAttribute('aria-checked', 'true')
      await grid.click()
      await page.locator('.ws-top').getByRole('button', { name: '보기', exact: true }).click()
      await expect(page.getByRole('menuitemcheckbox', { name: /격자/ })).toHaveAttribute('aria-checked', 'false')
      await page.getByRole('menuitemcheckbox', { name: /격자/ }).click()

      // 검사 목록에서 같은 컷 확대, 다른 컷 이동, 48배에서 모서리 칸 보기.
      const checksBtn = page.locator('.ws-checks-btn')
      await expect(checksBtn).toHaveText('막힘 0 · 알림 3')
      await checksBtn.click()
      const list = page.getByRole('dialog', { name: '검사 목록' })
      const listBox = (await list.boundingBox())!
      expect(listBox.y + listBox.height).toBeLessThanOrEqual(canvas.y + canvas.height)
      await shot(page, 'w81a-checks')
      const zoomOf = async () => Number.parseInt((await page.locator('.ws-info').innerText()).match(/\d+배/)![0], 10)
      const fitted = await zoomOf()
      const centerCheck = list.getByRole('button', { name: /가운데 칸/ })
      await centerCheck.click()
      await expect.poll(zoomOf).toBeGreaterThan(fitted)
      await expect(page.locator(CUT).first()).toHaveAttribute('aria-pressed', 'true')
      await list.getByRole('button', { name: /떨어진 점/ }).click()
      await expect(page.locator(CUT).nth(3)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator(CUT).nth(3)).toContainText('고름')
      // The check's two pixels are marked while the list is open, and the marks go when it closes.
      await expect(page.locator('.ed-mark')).toHaveCount(2)
      await expect(page.locator('.ed-mark-label')).toContainText('떨어진 점')
      await shot(page, 'w81a-check-marks')
      await centerCheck.click()
      await expect(page.locator(CUT).first()).toHaveAttribute('aria-pressed', 'true')
      await page.locator('.ed-scroll').evaluate((el) => {
        for (let i = 0; i < 60; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true }))
      })
      await expect.poll(zoomOf).toBe(48)
      await list.getByRole('button', { name: /모서리 칸/ }).click()
      await expect(page.locator(CUT).nth(3)).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(zoomOf).toBeLessThan(48)
      await expect(page.locator('.ed-mark-label')).toContainText('모서리 칸')
      const mark = await box('.ed-mark')
      const scroll = await box('.ed-scroll')
      expect(mark.x + 2).toBeGreaterThanOrEqual(scroll.x)
      expect(mark.y + 2).toBeGreaterThanOrEqual(scroll.y)
      expect(mark.x + mark.width - 2).toBeLessThanOrEqual(scroll.x + scroll.width)
      expect(mark.y + mark.height - 2).toBeLessThanOrEqual((await box('.ws-timeline')).y)
      await page.keyboard.press('Escape')
      await expect(page.locator('.ed-mark')).toHaveCount(0)

      // 긴 행 목록: 맨 아래 레이어를 고르면 그 행이 다 보인다; 위로 넘겨도 이름 칸과 머리 줄은 남는다.
      const rows = page.locator('.ws-rows')
      await rows.evaluate((el) => { el.scrollTop = el.scrollHeight })
      const bottom = page.locator('.ws-row').last()
      await bottom.locator(ROW_NAME).click()
      await expect(bottom).toHaveAttribute('aria-selected', 'true')
      const fully = async (row: ReturnType<Page['locator']>): Promise<boolean> => {
        const r = (await row.boundingBox())!
        const b = (await rows.boundingBox())!
        return r.y >= b.y + 40 - 1 && r.y + r.height <= b.y + b.height + 1
      }
      expect(await fully(bottom)).toBe(true)
      await expect(page.locator('.ws-rows-head')).toBeVisible()
      const pickedLayer = await bottom.locator(ROW_NAME).textContent()

      // 칠하기 → 되돌리기 → 다시 하기: the saved 작업본 changes with the stroke, goes back, and comes again.
      await bottom.locator(ROW_NAME).click()
      const hash = async (): Promise<string> => documentHash((await stage.readDraft()).document)
      const unpainted = await hash()
      const art = page.locator('.ed-hit')
      const artBox = (await art.boundingBox())!
      await page.mouse.click(artBox.x + artBox.width / 2, artBox.y + artBox.height / 2)
      await expect.poll(hash).not.toBe(unpainted)
      const painted = await hash()
      const undo = page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ })
      await undo.click()
      await expect.poll(hash).toBe(unpainted)
      const redo = page.locator('.ws-status').getByRole('button', { name: '다시 하기' })
      await expect(redo).toBeEnabled()
      await redo.click()
      await expect.poll(hash).toBe(painted)
      await expect(redo).toBeDisabled()

      // 레이어 명령(편집 메뉴): 고른 레이어 이름 바꾸기, 앞으로, 보기 투명도.
      const edit = async (name: RegExp): Promise<void> => {
        await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
        await page.getByRole('menuitem', { name }).click()
      }
      await page.locator('.ws-row').nth(1).locator(ROW_NAME).click()
      await edit(/고른 레이어 이름 바꾸기/)
      await page.getByRole('textbox', { name: '레이어 이름' }).fill('불티 둘')
      await page.getByRole('dialog', { name: '레이어 이름 바꾸기' }).getByRole('button', { name: '저장' }).click()
      await expect(page.locator('.ws-row').nth(1).locator(ROW_NAME)).toHaveText('불티 둘')
      await edit(/고른 레이어 앞으로/)
      await expect(page.locator('.ws-row').nth(0).locator(ROW_NAME)).toHaveText('불티 둘')
      await edit(/고른 레이어 보기 투명도/)
      await expect(page.getByRole('dialog', { name: '레이어 보기 투명도' })).toContainText('결과 그림은 그대로')
      await page.getByRole('dialog', { name: '레이어 보기 투명도' }).getByRole('button', { name: '닫기' }).click()
      await edit(/이펙트 레이어 더하기/)
      await expect(page.locator('.ws-row', { hasText: 'fx.이펙트' })).toHaveCount(1)
      await page.locator('.ws-row').last().locator(ROW_NAME).click()
      await page.locator('.ws-top').getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole('menuitem', { name: /크게 보기/ }).click()
      const zoomText = (await page.locator('.ws-info').textContent())!.match(/(\d+)배/)![1]
      await shot(page, 'w81a-before-leave')

      // 다른 화면(라이브러리)에 갔다가 다시 열면 같은 컷 4, 같은 레이어, 같은 배율.
      await page.locator('.ws-top').getByRole('button', { name: '라이브러리' }).click()
      await expect(page.locator('.ws')).toBeHidden()
      await button('불꽃').click()
      await button('직접 고치기').click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      await expect(page.locator(CUT).nth(3)).toHaveAttribute('aria-pressed', 'true')
      const back = page.locator('.ws-row[aria-selected="true"]')
      await expect(back.locator(ROW_NAME)).toHaveText(pickedLayer!)
      expect(await fully(back)).toBe(true)
      await expect(page.locator('.ws-info')).toContainText(`${zoomText}배`)
      await expect(page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ })).toBeEnabled()
      await shot(page, 'w81a-after-return')

      // 컷 4로 돌아가는 응답이 늦는 동안 화면을 떠나도, 다음에 열면 여전히 컷 4.
      await page.locator('.ws-top').getByRole('button', { name: '라이브러리' }).click()
      const restoring = await pauseIpc(app, EDITOR_IPC.act, { before: true })
      await button('불꽃').click()
      await button('직접 고치기').click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      await expect(page.locator(CUT).nth(0)).toHaveAttribute('aria-pressed', 'true')
      await restoring.wait()
      await page.locator('.ws-top').getByRole('button', { name: '라이브러리' }).click()
      await expect(page.locator('.ws')).toBeHidden()
      await restoring.resume()
      await button('불꽃').click()
      await button('직접 고치기').click()
      await expect(page.locator(CUT).nth(3)).toHaveAttribute('aria-pressed', 'true')

    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

for (const legacy of [{ workspace: false }, { workspaceOptOut: true }]) {
  test(`W81S: ${Object.keys(legacy)[0]} 설정에서도 작업 화면을 연다`, async () => {
    registerBuiltinMethods()
    const temp = await mkdtemp(join(tmpdir(), 'aixel-w81s-'))
    try {
      const lib = await createLibrary(join(temp, 'lib'), '시험')
      const png = join(temp, '불꽃.png')
      await flame(png)
      await importPicture(lib, png, { name: '불꽃', palette: [DARK, RED, LIGHT] })
      const userData = join(temp, 'user')
      await mkdir(userData)
      const file = join(userData, 'stage-settings.json')
      const old = JSON.stringify({ ...legacy, agyDraw: false })
      await writeFile(file, old)
      const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
      try {
        const page = await app.firstWindow()
        await page.getByRole('button', { name: '불꽃', exact: true }).click()
        await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
        await expect(page.locator('.ws .ed-hit')).toBeVisible()
        await page.getByRole('button', { name: '설정', exact: true }).click()
        const settings = page.getByRole('dialog', { name: '설정' })
        const agy = settings.getByRole('checkbox', { name: /그림 요청에 agy 쓰기/ })
        await expect(agy).toBeVisible()
        await expect(agy).not.toBeChecked()
        await expect(settings.getByRole('checkbox', { name: /새 작업 화면/ })).toHaveCount(0)
        expect(await readFile(file, 'utf8')).toBe(old)

        await agy.check()
        await settings.getByRole('button', { name: '저장' }).click()
        await expect.poll(async () => JSON.parse(await readFile(file, 'utf8')).agyDraw).toBe(true)
        const saved = JSON.parse(await readFile(file, 'utf8'))
        expect(saved).not.toHaveProperty('workspace')
        expect(saved).not.toHaveProperty('workspaceOptOut')
      } finally {
        await app.close()
      }
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })
}
