/** W116: 레이어 이펙트의 직접 조작. 실제 마우스와 키보드로 끌고, 저장된 문서로 확인한다. */
import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { LAYERED_LIMITS } from '../../src/shared/layered/validate'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { LayerBlob, LayeredDoc, LoopLayer } from '../../src/shared/layered/types'
import type { Rgba } from '../../src/shared/layered/sample'
import { colors, layeredEffect, solid } from '../fixtures/layeredEffects'

test.describe.configure({ mode: 'parallel' })
const shots = process.env.W116_SHOTS

function burst(put: (image: Rgba) => LayerBlob): LayeredDoc {
  const common = { phaseMs: 0, speed: 1, prompt: '', blend: 'normal' as const }
  const play = { delayMs: 0, follow: 'world' as const, behind: false }
  return { version: 1, canvas: { width: 96, height: 72 }, anchor: { x: 48, y: 62 }, layers: [
    { ...common, id: 'burst', name: '섬광', x: 20, y: 20, play: { ...play, lasts: { ms: 960 } },
      body: { kind: 'frames', width: 32, height: 24, cuts: [1, 2, 3, 4].map((n) => ({ image: put(solid(32, 24, colors[n])), durationMs: 80 })) } },
    { ...common, id: 'chips', name: '튀는 조각', x: 60, y: 40, play: { ...play, lasts: { ms: 600 } },
      body: { kind: 'values', layers: [{ ...newEffectLayer('sparks', TEMPLATES.sparks), id: 'sparks' }], everyMs: 300, variants: 2, seed: 1 } },
    { ...common, id: 'pillar', name: '기운 기둥', x: 40, y: 10, play: { ...play, lasts: 'cast', behind: true },
      body: { kind: 'scroll', width: 16, height: 40, pattern: put(solid(16, 16, colors[5])), patternWidth: 16, patternHeight: 16, mask: null, direction: 'up', pxPerSec: 40 } }
  ] }
}

interface Screen {
  page: Page
  button: (name: string) => Locator
  doc: () => Promise<LayeredDoc>
  layer: (id: string) => Promise<LoopLayer>
  pick: (name: string) => Promise<void>
  drag: (target: Locator, dx: number, dy: number, release?: boolean) => Promise<void>
  undo: () => Promise<void>
  /** 끌면 값이 바뀌고, 되돌리기 한 번이면 처음 문서로 돌아온다. */
  changes: <T>(target: Locator, by: [number, number], read: (doc: LayeredDoc) => T) => Promise<[T, T]>
}

async function withLayers(run: (screen: Screen) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w116-layers-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '레이어 직접 조작')
    const assetId = await layeredEffect(lib, '보라 폭발', burst)
    const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-layers')
    const doc = async (): Promise<LayeredDoc> => (await store.readDraft()).document.layered!
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('보라 폭발').click()
      await expect(page.getByTestId('effect-stage-canvas')).toBeVisible()
      const drag: Screen['drag'] = async (handle, dx, dy, release = true) => {
        await settled()
        await handle.scrollIntoViewIfNeeded()
        const box = (await handle.boundingBox())!
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx, y + dy, { steps: 6 })
        if (release) await page.mouse.up()
      }
      /** 저장이 끝나 오른쪽 칸을 다시 쓸 수 있다. */
      const settled = (): Promise<void> => expect(page.getByRole('group', { name: '혼합' }).getByRole('button', { name: '보통' }).or(page.locator('.d4-details fieldset')).first()).toBeEnabled()
      const undo = async (): Promise<void> => { await expect(button('되돌리기')).toBeEnabled(); await button('되돌리기').click() }
      await run({ page, button, doc, drag, undo,
        layer: async (id) => (await doc()).layers.find((item) => item.id === id)!,
        pick: async (name) => {
          await page.locator('.wt-row-name').getByText(name, { exact: true }).click()
          await expect(page.getByRole('region', { name: '고른 레이어 설정' })).toContainText(name)
        },
        changes: async (handle, [dx, dy], read) => {
          const before = await doc()
          await drag(handle, dx, dy)
          await expect.poll(async () => read(await doc())).not.toEqual(read(before))
          const after = read(await doc())
          await undo()
          await expect.poll(doc).toEqual(before)
          await settled()
          return [read(before), after]
        } })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
const at = (id: string) => (doc: LayeredDoc): LoopLayer => doc.layers.find((layer) => layer.id === id)!
const bodyOf = <K extends LoopLayer['body']['kind']>(layer: LoopLayer, kind: K): Extract<LoopLayer['body'], { kind: K }> => {
  if (layer.body.kind !== kind) throw new Error(`${kind} 레이어가 아닙니다.`)
  return layer.body as Extract<LoopLayer['body'], { kind: K }>
}

test('그림 위: 위치, 배율, 너비와 높이, 기준점, 흐름, 무늬 한 장', async () => {
  await withLayers(async ({ page, button, doc, layer, pick, drag, undo, changes }) => {
    await pick('섬광')
    const [from, moved] = await changes(button('섬광 옮기기'), [-40, 30], (doc) => ({ x: at('burst')(doc).x, y: at('burst')(doc).y }))
    expect([moved.x < from.x, moved.y > from.y]).toEqual([true, true])
    const [, bigger] = await changes(button('레이어 배율 손잡이'), [30, 20], (doc) => at('burst')(doc).scale ?? 1)
    expect(bigger).toBeGreaterThan(1)

    await test.step('기준점의 세로선에 붙고, Esc는 저장하지 않는다', async () => {
      const canvas = page.getByTestId('effect-stage-canvas')
      const picture = () => canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())
      const before = await picture()
      const cell = (await canvas.boundingBox())!.width / 640 * 2
      // 가운데 36을 기준점 48로: 12칸, 1칸 모자라게 끌어도 붙는다.
      await drag(button('섬광 옮기기'), 11 * cell, 0, false)
      await expect(page.locator('.handle-tag')).toHaveText('위치X32Y20')
      await expect(page.locator('.d4-snap')).toHaveCount(1)
      expect(await picture()).not.toBe(before)
      if (shots) await page.screenshot({ path: join(shots, 'layer-drag-position.png') })
      await page.keyboard.press('Escape')
      await expect.poll(picture).toBe(before)
      await page.mouse.up()
      expect((await layer('burst')).x).toBe(20)
      await expect(button('되돌리기')).toBeDisabled()
    })
    await test.step('화살표 한 칸, Shift 여덟 칸', async () => {
      await button('섬광 옮기기').focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(async () => (await layer('burst')).x).toBe(21)
      await page.keyboard.press('Shift+ArrowDown')
      await expect.poll(async () => (await layer('burst')).y).toBe(28)
      await undo()
      await undo()
      await expect.poll(async () => { const { x, y } = await layer('burst'); return [x, y] }).toEqual([20, 20])
    })

    const size = (doc: LayeredDoc) => { const { width, height } = bodyOf(at('burst')(doc), 'frames'); return { width, height } }
    const [, wide] = await changes(button('너비 손잡이'), [28, 0], size)
    expect([wide.width > 32, wide.height]).toEqual([true, 24])
    const [, tall] = await changes(button('높이 손잡이'), [0, 28], size)
    expect([tall.width, tall.height > 24]).toEqual([32, true])
    await drag(button('너비 손잡이'), 28, 0, false)
    await expect(button('너비 직접 적기')).not.toHaveText('32px')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(button('너비 직접 적기')).toHaveText('32px')
    expect(size(await doc())).toEqual({ width: 32, height: 24 })

    const [, anchor] = await changes(button('기준점 손잡이'), [35, -21], (doc) => doc.anchor!)
    expect([anchor.x > 48, anchor.y < 62]).toEqual([true, true])
    const number = (name: string) => page.getByRole('spinbutton', { name, exact: true })
    await test.step('손잡이에서 Enter, 또는 숫자를 눌러 그 자리에서 적는다', async () => {
      await button('기준점 손잡이').focus()
      await page.keyboard.press('Enter')
      await expect(number('기준점 X')).toBeFocused()
      await number('기준점 X').fill('50')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await doc()).anchor).toEqual({ x: 50, y: 62 })
      await expect(button('기준점 손잡이')).toBeFocused()
      await undo()
      await expect.poll(async () => (await doc()).anchor).toEqual({ x: 48, y: 62 })
      await button('레이어 배율 손잡이').hover()
      await button('레이어 배율 직접 적기').click()
      await number('레이어 배율 %').fill('99999')
      await page.keyboard.press('Escape')
      expect((await layer('burst')).scale ?? 1).toBe(1)
      await button('레이어 배율 직접 적기').click()
      await number('레이어 배율 %').fill('99999')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await layer('burst')).scale).toBe(LAYERED_LIMITS.scale.max)
      await undo()
      await button('너비 손잡이').hover()
      await button('너비 직접 적기').click()
      await number('너비 px').fill('40')
      await page.keyboard.press('Enter')
      await expect.poll(async () => size(await doc())).toEqual({ width: 40, height: 24 })
      await undo()
      await expect.poll(async () => size(await doc())).toEqual({ width: 32, height: 24 })
    })
    await test.step('「끌 수 있는 곳」을 켜면 이름표가 모두 보이고, 서로와 그림을 덮지 않는다', async () => {
      await expect(page.locator('.d4-handles .handle-tag')).toHaveCount(1)
      await button('끌 수 있는 곳').click()
      await expect(page.locator('.d4-handles .handle-tag')).toHaveCount(5)
      const crossed = await page.evaluate(() => {
        const boxes = Array.from(document.querySelectorAll('.d4-handles .handle-tag, .d4-handles [data-picture]')).map((node) => node.getBoundingClientRect())
        return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)).length
      })
      expect(crossed).toBe(0)
      await button('끌 수 있는 곳').click()
    })

    await pick('기운 기둥')
    const flow = (doc: LayeredDoc) => { const { direction, pxPerSec } = bodyOf(at('pillar')(doc), 'scroll'); return { direction, pxPerSec } }
    const [, faster] = await changes(button('흐름 방향과 속도 손잡이'), [0, -35], flow)
    expect([faster.direction, faster.pxPerSec > 40]).toEqual(['up', true])
    const [, right] = await changes(button('흐름 방향과 속도 손잡이'), [120, 40], flow)
    expect(right.direction).toBe('right')
    const [, tile] = await changes(button('무늬 한 장 손잡이'), [21, 28], (doc) => { const { patternWidth, patternHeight } = bodyOf(at('pillar')(doc), 'scroll'); return [patternWidth, patternHeight] })
    expect([tile[0] > 16, tile[1] > 16]).toEqual([true, true])
    if (shots) await page.screenshot({ path: join(shots, 'layer-scroll.png') })
    await button('흐름 방향과 속도 손잡이').hover()
    await button('흐름 방향과 속도 직접 적기').click()
    await number('흐름 방향과 속도 픽셀/초').fill('33')
    await page.keyboard.press('Enter')
    await expect.poll(async () => flow(await doc())).toEqual({ direction: 'up', pxPerSec: 33 })
    // 흐르는 쪽의 옆을 거쳐 아래로.
    await button('흐름 방향과 속도 손잡이').focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => flow(await doc()).direction).toBe('right')
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => flow(await doc()).direction).toBe('down')
    await page.getByRole('group', { name: '혼합' }).getByRole('button', { name: '더하기' }).click()
    await expect.poll(async () => (await layer('pillar')).blend).toBe('add')
    await page.getByRole('group', { name: '따라가기' }).getByRole('button', { name: '붙는 곳' }).click()
    await expect.poll(async () => (await layer('pillar')).play!.follow).toBe('anchor')
  })
})

test('시간줄: 끝을 붙이면 반복이 바뀌고, 한 바퀴에서 컷 시간, 배속, 시작 어긋남, 뿜는 간격을 끈다', async () => {
  await withLayers(async ({ page, button, doc, layer, pick, drag, undo, changes }) => {
    const slider = (name: string) => page.getByRole('slider', { name, exact: true })
    await pick('섬광')
    const lasts = async () => (await layer('burst')).play!.lasts
    const perMs = async (): Promise<number> => (await page.locator('[data-interval-id="character-cast"]').boundingBox())!.width / 1000
    const px = await perMs()
    // 960ms 막대의 끝을 시전 끝(1000ms) 가까이로.
    await drag(slider('섬광 · 끝 끌기'), 38 * px, 0)
    await expect.poll(lasts).toBe('cast')
    await undo()
    await expect.poll(lasts).toEqual({ ms: 960 })
    await drag(slider('섬광 · 끝 끌기'), -638 * px, 0)
    await expect.poll(lasts).toBe('once')
    await expect(button('시작 어긋남 끌기')).toHaveCount(0)
    await undo()
    await expect.poll(lasts).toEqual({ ms: 960 })
    // 정한 시간이 한 바퀴와 같은 길이(320ms)여도, 끌어서 그 끝에 놓으면 한 번. 누르기만 하면 그대로.
    const length = page.getByRole('spinbutton', { name: '길이 ms' })
    await slider('섬광 · 끝 끌기').focus()
    await page.keyboard.press('Enter')
    await length.fill('320')
    await length.press('Enter')
    await expect.poll(lasts).toEqual({ ms: 320 })
    const end = slider('섬광 · 끝 끌기')
    await end.click()
    expect(await lasts()).toEqual({ ms: 320 })
    const spot = (await end.boundingBox())!
    await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2)
    await page.mouse.down()
    await page.mouse.move(spot.x + spot.width / 2 - 60, spot.y + spot.height / 2, { steps: 4 })
    await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(lasts).toBe('once')
    await undo()
    await expect.poll(lasts).toEqual({ ms: 320 })
    await undo()
    await expect.poll(lasts).toEqual({ ms: 960 })
    await drag(slider('섬광 · 끝 끌기'), -400 * px, 0)
    await expect.poll(lasts).toEqual({ ms: 560 })
    await undo()
    await expect.poll(lasts).toEqual({ ms: 960 })

    const cuts = (doc: LayeredDoc) => bodyOf(at('burst')(doc), 'frames').cuts.map(({ durationMs }) => durationMs)
    const [, longer] = await changes(button('컷 2 시간 끌기'), [40 * px, 0], cuts)
    expect(longer).toEqual([80, 120, 80, 80])
    const [, slower] = await changes(button('재생 배속 끌기'), [80 * px, 0], (doc) => at('burst')(doc).speed)
    expect(slower).toBe(0.8)
    const [, phase] = await changes(button('시작 어긋남 끌기'), [90 * px, 0], (doc) => at('burst')(doc).phaseMs)
    expect(phase).toBe(80)
    await button('한 바퀴 · 컷 3').click()
    await expect(page.getByLabel('레이어 컷')).toHaveValue('2')
    await button('컷 1 시간 끌기').focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => cuts(await doc())).toEqual([90, 80, 80, 80])
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => cuts(await doc())).toEqual([100, 80, 80, 80])
    if (shots) await page.screenshot({ path: join(shots, 'layer-loop.png') })
    await page.keyboard.press('Enter')
    await page.getByRole('spinbutton', { name: '컷 1 시간 ms' }).fill('85')
    await page.keyboard.press('Enter')
    await expect.poll(async () => cuts(await doc())).toEqual([85, 80, 80, 80])
    await undo()
    await undo()
    await undo()
    await expect.poll(async () => cuts(await doc())).toEqual([80, 80, 80, 80])
    await drag(button('컷 2 시간 끌기'), 60, 0, false)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(cuts(await doc())).toEqual([80, 80, 80, 80])

    await pick('튀는 조각')
    const every = (doc: LayeredDoc) => bodyOf(at('chips')(doc), 'values').everyMs
    const [, wider] = await changes(button('뿜는 간격 끌기'), [60 * await perMs(), 0], every)
    expect(wider).toBe(360)

    await test.step('안에 든 값 레이어에 값 이펙트의 손잡이를 쓴다', async () => {
      await page.getByRole('group', { name: '끌 것' }).getByRole('button', { name: '반짝임·접촉 파편' }).click()
      const gravity = (doc: LayeredDoc) => { const value = bodyOf(at('chips')(doc), 'values').layers[0]; return value.style === 'sparks' ? value.params.gravity : NaN }
      const [before, after] = await changes(button('중력 손잡이'), [0, 40], gravity)
      expect(after).toBeGreaterThan(before)
      if (shots) await page.screenshot({ path: join(shots, 'layer-inner-values.png') })
      await button('중력 손잡이').focus()
      await page.keyboard.press('ArrowDown')
      await expect.poll(async () => gravity(await doc())).toBeGreaterThan(before)
      await undo()
      await expect.poll(async () => gravity(await doc())).toBe(before)
      await page.getByRole('group', { name: '끌 것' }).getByRole('button', { name: '레이어' }).click()
    })
  })
})

test('이름을 캐릭터 줄 너머로 끌면 앞뒤가 바뀌고, 두 창 크기에서 넘치지 않는다', async () => {
  await withLayers(async ({ page, button, doc, pick, undo }) => {
    const order = async () => (await doc()).layers.map(({ id, play }) => `${id}${play!.behind ? ' 뒤' : ''}`)
    const first = ['burst', 'chips', 'pillar 뒤']
    await pick('기운 기둥')
    await pick('튀는 조각')
    await page.locator('.ws-rows').evaluate((node) => { node.scrollTop = 46 })
    const name = page.locator('.ws-row[data-row-id="chips"] .wt-row-name')
    await name.focus()
    await page.keyboard.press('ArrowDown')
    await expect.poll(order).toEqual(['burst', 'chips 뒤', 'pillar 뒤'])
    await undo()
    await expect.poll(order).toEqual(first)
    await page.locator('.ws-rows').evaluate((node) => { node.scrollTop = 0 })
    const top = (await page.locator('.ws-row[data-row-id="burst"] .wt-row-name').boundingBox())!
    const next = (await page.locator('.ws-row[data-row-id="chips"]').boundingBox())!
    await page.mouse.move(top.x + 10, top.y + 8)
    await page.mouse.down()
    await page.mouse.move(top.x + 10, next.y + next.height - 4, { steps: 5 })
    await expect(page.locator('.d4-row-line')).toBeVisible()
    await page.mouse.up()
    await expect.poll(order).toEqual(['chips', 'burst', 'pillar 뒤'])
    await undo()
    await expect.poll(order).toEqual(first)
    for (const id of ['섬광', '기운 기둥']) for (const [width, height] of [[1440, 900], [1280, 760]] as const) {
      await page.setViewportSize({ width, height })
      await pick(id)
      const spill = await page.evaluate(() => {
        const side = document.querySelector('.ws-palette')!
        return { page: document.documentElement.scrollWidth - innerWidth, side: side.scrollWidth - side.clientWidth }
      })
      expect(spill, `${id} ${width}×${height}`).toEqual({ page: 0, side: 0 })
      const stage = (await page.getByTestId('effect-stage-canvas').boundingBox())!
      for (const handle of ['레이어 배율', '너비', '높이', '기준점']) {
        const box = (await button(`${handle} 손잡이`).boundingBox())!
        expect(box.x >= stage.x - 1 && box.x + box.width <= stage.x + stage.width + 1, `${id} ${handle}`).toBe(true)
      }
      await expect(button('재생 배속 끌기')).toBeInViewport({ ratio: 1 })
      if (shots) await page.screenshot({ path: join(shots, `layer-${id === '섬광' ? 'frames' : 'flow'}-${width}.png`) })
    }
  })
})
