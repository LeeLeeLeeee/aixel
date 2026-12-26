import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { openStage } from './w82Tabs'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openNewAsset, pickMethod } from './newAsset'

// M49: 고른 레이어를 무대에서 끌거나 화살표 키로 옮기고, 한 번 끌기나 한 번 누르고 뗀 키가 되돌리기 하나입니다.
// 오른쪽 칸은 재생, 위치와 크기, 움직임 묶음으로 나뉘어 1440×900에서 칸 안 스크롤이 없습니다.
const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('보이지 않습니다')
  return b
}

const innerScrollers = (page: Page, within: string) => page.evaluate((selector) => Array.from(document.querySelectorAll(`${selector} *`)).filter((el) => {
  const style = getComputedStyle(el)
  return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1
}).map((el) => el.className), within)

async function position(page: Page): Promise<{ x: number; y: number }> {
  return { x: Number(await page.getByLabel('위치 x').inputValue()), y: Number(await page.getByLabel('위치 y').inputValue()) }
}

/** Drags from the middle of `target` by (dx, dy) screen px; checks the words while still holding. */
async function drag(page: Page, target: Locator, dx: number, dy: number, whileHolding: () => Promise<void>): Promise<void> {
  // A handle waits while 되돌리기 is being saved, and a press on it then does nothing.
  await expect(target).not.toHaveAttribute('aria-disabled', 'true')
  const b = await box(target)
  const x = b.x + b.width / 2
  const y = b.y + b.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2)
  await page.mouse.move(x + dx, y + dy)
  await whileHolding()
  await page.mouse.up()
}

test('M49: 레이어를 무대에서 끌고 화살표 키로 옮기며, 오른쪽 칸 묶음이 스크롤 없이 보임', async () => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m49-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, view: 'quarter', light: null, exitFrame: false } }
    })
    const rock = blankImage(80, 104)
    for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) if (x < 30 || x > 50 || y > 84) setPixel(rock, x, y, '#6b625a')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(80, 104, ['#6b625a', '#4a8fd8', '#e8f4ff', '#ffffff'], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    await writeTestSettings(join(temp, 'user'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const undo = page.getByRole('button', { name: /^되돌리기 · / })
    const state = page.getByTestId('layer-move-state')
    // The tag beside the picture hides when the pointer and focus leave: the handle's own words stay.
    const placed = async () => {
      const [, x, y] = (await button('물보라 옮기기').getAttribute('title'))!.match(/위치 (-?\d+), (-?\d+)$/)!
      return { x: Number(x), y: Number(y) }
    }

    await button('바위 폭포').click()
    await openStage(page, /^레이어 편집$/)
    await expect(page.getByTestId('layer-editor')).toBeVisible()
    await page.getByTestId('layer-row-spray').locator('.layer-pick').click()
    // W232: 자리는 그림 옆 이름표에 보이고, 그림과 이름표에서 바꿉니다.
    const picked = button('물보라 옮기기')
    const start = await placed()

    // 끌기: 끄는 동안 지금 위치가 글자로 보이고 무대 자리는 그대로, 놓으면 편집 하나.
    const stage = page.getByTestId('layer-stage')
    const scale = Number(await stage.getAttribute('data-scale'))
    const before = await box(stage)
    await drag(page, picked, scale * 5, scale * 3, async () => {
      expect(await placed()).toEqual({ x: start.x + 5, y: start.y + 3 })
      expect(await box(stage)).toEqual(before)
    })
    await expect(undo).toHaveAccessibleName('되돌리기 · 물보라 위치 바꾸기')
    expect(await placed()).toEqual({ x: start.x + 5, y: start.y + 3 })
    await undo.click()
    await expect.poll(placed).toEqual(start)

    // 화살표 키: 누르고 있다 떼면 편집 하나, 되돌리기 한 번에 처음 자리.
    await picked.focus()
    for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowRight')
    await expect.poll(placed).toEqual({ x: start.x + 3, y: start.y })
    await page.keyboard.up('ArrowRight')
    await expect(undo).toHaveAccessibleName('되돌리기 · 물보라 위치 바꾸기')
    await undo.click()
    await expect.poll(placed).toEqual(start)

    // 저장하는 동안 누른 키와 끈 것도 앞 저장이 끝난 뒤 저장합니다.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const save = handlers.get('stages:set-layered')!
      handlers.set('stages:set-layered', async (...args) => { await new Promise((done) => setTimeout(done, 700)); return save(...args) })
    })
    const saving = page.getByTestId('layer-editor').getByText('저장 중', { exact: true })
    await picked.focus()
    await page.keyboard.press('ArrowRight')
    await expect(saving).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await drag(page, picked, scale * 2, 0, async () => { expect(await placed()).toEqual({ x: start.x + 3, y: start.y + 2 }) })
    await expect(saving).toHaveCount(0)
    expect(await placed()).toEqual({ x: start.x + 3, y: start.y + 2 })
    for (const back of [{ x: start.x + 1, y: start.y }, start]) {
      await undo.click()
      await expect.poll(placed).toEqual(back)
    }
    const list = page.getByTestId('layer-row-spray').locator('.layer-pick')
    await list.focus()
    await page.keyboard.press('ArrowRight')
    await expect(saving).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect.poll(placed).toEqual({ x: start.x + 1, y: start.y + 1 })
    await expect(undo).toHaveAccessibleName(`되돌리기 · 물보라 위치 ${start.x + 1},${start.y} → ${start.x + 1},${start.y + 1}`)
    for (const back of [{ x: start.x + 1, y: start.y }, start]) {
      await undo.click()
      await expect.poll(placed).toEqual(back)
    }
    // Shift는 8칸, 레이어 목록에 초점이 있을 때도 옮깁니다.
    await page.getByTestId('layer-row-spray').locator('.layer-pick').focus()
    await page.keyboard.press('Shift+ArrowDown')
    await expect.poll(placed).toEqual({ x: start.x, y: start.y + 8 })
    // 손잡이에서 Enter를 누르면 X부터 적고, 바탕을 누르면 바탕을 고릅니다.
    await expect(undo).toHaveAccessibleName(`되돌리기 · 물보라 위치 ${start.x},${start.y} → ${start.x},${start.y + 8}`)
    await picked.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('spinbutton', { name: '위치 X' }).fill(String(start.x + 1))
    await page.keyboard.press('Enter')
    await expect.poll(placed).toEqual({ x: start.x + 1, y: start.y + 8 })

    // 너비, 흐름과 컷 시간도 그림과 반복 막대에서 바꿉니다. 끌기 하나가 되돌리기 하나입니다.
    const typed = async (handle: string, tag: string, unit: string, value: string): Promise<void> => {
      await button(handle).focus()
      await page.getByRole('button', { name: `${tag} 직접 적기` }).click()
      await page.getByRole('spinbutton', { name: `${tag} ${unit}` }).fill(value)
      await page.keyboard.press('Enter')
      await expect(page.getByRole('button', { name: `${tag} 직접 적기` })).toHaveText(`${value}${unit}`)
    }
    await page.getByTestId('layer-row-stream').locator('.layer-pick').click()
    const flow = button('흐름 방향과 속도 손잡이')
    const first = (await flow.getAttribute('title'))!
    await drag(page, flow, 0, scale * -60, async () => { await expect(flow).toHaveAttribute('title', /위 ·/) })
    await expect(undo).toHaveAccessibleName('되돌리기 · 물줄기 흐름 방향과 속도 바꾸기')
    await undo.click()
    await expect(flow).toHaveAttribute('title', first)
    await typed('흐름 방향과 속도 손잡이', '흐름 방향과 속도', '픽셀/초', '40')
    const loop = page.getByTestId('repeat-loop')
    const speed = loop.getByRole('button', { name: '재생 배속 끌기' })
    await speed.scrollIntoViewIfNeeded()
    await drag(page, speed, -80, 0, async () => { await expect(speed).not.toHaveAttribute('title', '재생 배속 끌기 · 1배') })
    await expect(undo).toHaveAccessibleName('되돌리기 · 물줄기 재생 배속 바꾸기')
    await undo.click()
    await expect(speed).toHaveAttribute('title', '재생 배속 끌기 · 1배')

    // 값 레이어: 안쪽 움직임을 고르면 그 손잡이가 보입니다.
    await page.getByTestId('layer-row-mist').locator('.layer-pick').click()
    await typed('뿜는 간격 끌기', '뿜는 간격', 'ms', '260')
    await page.getByRole('group', { name: '끌 것' }).getByRole('button').nth(1).click()
    await expect(button('배율 손잡이')).toBeVisible()

    // 바탕은 옮기지 않고, 그렇다고 글로 말합니다.
    await page.getByTestId('layer-row-rock').locator('.layer-pick').click()
    await expect(page.getByLabel('고른 레이어', { exact: true })).toContainText('바탕 고정')
    await expect(page.locator('.d4-handle')).toHaveCount(0)

    // 오른쪽 칸: 프레임과 흐르는 그림 레이어의 값이 칸 안에서 스크롤하지 않습니다.
    for (const id of ['spray', 'stream']) {
      await page.getByTestId(`layer-row-${id}`).locator('.layer-pick').click()
      expect(await innerScrollers(page, '[aria-label="고른 레이어"]'), id).toEqual([])
    }

    // 이펙트 무대에서도 끌어 옮깁니다(배율 2×: 이펙트 한 칸 = 무대 그림 2칸).
    await button('라이브러리').click()
    await openNewAsset(page)
    await button('이펙트').click()
    await pickMethod(page, '레이어로 만들기', '만드는 법')
    await page.getByLabel('이펙트 템플릿').getByRole('button', { name: /^마법진/ }).click()
    await page.getByRole('button', { name: '레이어 이펙트 만들기 · 편집기 열기', exact: true }).click()
    await page.getByRole('button', { name: '보기', exact: true }).click()
    await page.getByRole('menuitem', { name: '단계 화면으로 열기', exact: true }).click()
    await expect(page.getByTestId('layer-editor')).toBeVisible()
    await page.getByTestId('layer-row-rune').locator('.layer-pick').click()
    const rune = await position(page)
    const canvas = page.getByTestId('effect-stage-canvas')
    const per = ((await box(canvas)).width / 640) * 2
    await drag(page, canvas, per * 4, per * -2, async () => {
      await expect(state).toContainText(`→ ${rune.x + 4},${rune.y - 2} · 놓으면 저장`)
    })
    await expect(undo).toHaveAccessibleName(`되돌리기 · 원 문양 위치 ${rune.x},${rune.y} → ${rune.x + 4},${rune.y - 2}`)
    // W74 e2eA: an effect layer has a fourth tab, 「게임에서」.
    for (const tab of ['재생', '게임에서', '위치와 크기', '움직임']) {
      await page.getByRole('tab', { name: tab }).click()
      expect(await innerScrollers(page, '[aria-label="고른 레이어"]'), `rune ${tab}`).toEqual([])
      if (tab === '게임에서') {
        const panel = page.getByRole('tabpanel', { name: tab, exact: true })
        await expect(panel.getByRole('group', { name: tab, exact: true })).toBeInViewport({ ratio: 1 })
      }
    }

    // 값 레이어의 「움직임」은 뿜기, 값, 색, 곡선, 자리로 나뉘어, 바뀌는 색과 곡선을 켜도 칸 안 스크롤이 없습니다.
    await page.getByTestId('layer-row-rise').locator('.layer-pick').click()
    await page.getByRole('tab', { name: '움직임' }).click()
    for (const part of ['뿜기', '값', '색', '곡선', '자리']) {
      await page.getByRole('tab', { name: part, exact: true }).click()
      if (part === '색') {
        await page.getByLabel('시간에 따라 바뀌는 색').click()
        await expect(page.getByLabel('색 점 1 색 출처')).toBeVisible()
      }
      if (part === '곡선') {
        await page.getByRole('button', { name: '빠르게 퍼짐' }).click()
        await expect(page.getByRole('spinbutton', { name: '진하기 끝' })).toHaveValue('0')
      }
      expect(await innerScrollers(page, '[aria-label="고른 레이어"]'), `rise ${part}`).toEqual([])
    }
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
