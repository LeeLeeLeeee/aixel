/** W116: 값 이펙트의 직접 조작. 실제 마우스와 키보드로 끌고, 저장된 값으로 확인한다. */
import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, STYLE_LABEL, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectLayer } from '../../src/shared/effects/types'

const shots = process.env.W116_SHOTS
const layerOf = (style: keyof typeof TEMPLATES, order: number, patch: Partial<EffectLayer> = {}): EffectLayer =>
  ({ ...newEffectLayer(style, TEMPLATES[style]), ...patch, order } as EffectLayer)

interface Screen {
  page: Page
  button: (name: string) => Locator
  layer: (id: string) => Promise<EffectLayer>
  pick: (id: keyof typeof TEMPLATES) => Promise<void>
  drag: (target: Locator, dx: number, dy: number, release?: boolean) => Promise<void>
  undo: () => Promise<void>
  /** 끌면 값이 바뀌고, 되돌리기 한 번이면 처음으로 돌아온다. */
  changes: (id: string, target: Locator, by: [number, number], read: (layer: EffectLayer) => unknown) => Promise<[unknown, unknown]>
}

async function withEffect(layers: EffectLayer[], run: (screen: Screen) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w116-values-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '값 직접 조작')
    const asset = await createEffectValues(lib, { name: '내려찍기', document: { layers } })
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('내려찍기').click()
      await expect(page.getByTestId('effect-stage-canvas')).toBeVisible()
      const target = { root: lib.root, assetId: asset.meta.assetId, stageId: EFFECT_VALUES_STAGE }
      const layer = async (id: string): Promise<EffectLayer> => {
        const opened = await page.evaluate((key) => window.aixelEffectEditor.open(key), target)
        if (!opened.ok) throw new Error(opened.error)
        return opened.value.document.layers.find((item) => item.id === id)!
      }
      const drag: Screen['drag'] = async (handle, dx, dy, release = true) => {
        await handle.scrollIntoViewIfNeeded()
        const box = (await handle.boundingBox())!
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx, y + dy, { steps: 6 })
        if (release) await page.mouse.up()
      }
      const undo = async (): Promise<void> => { await expect(button('되돌리기')).toBeEnabled(); await button('되돌리기').click() }
      const changes: Screen['changes'] = async (id, handle, [dx, dy], read) => {
        const before = read(await layer(id))
        await drag(handle, dx, dy)
        await expect.poll(async () => read(await layer(id))).not.toEqual(before)
        const after = read(await layer(id))
        await undo()
        await expect.poll(async () => read(await layer(id))).toEqual(before)
        return [before, after]
      }
      await run({ page, button, layer, drag, undo, changes,
        pick: async (id) => {
          await page.locator('.wt-row-name').getByText(STYLE_LABEL[id], { exact: true }).click()
          await expect(page.getByRole('region', { name: '고른 값 레이어' })).toContainText(STYLE_LABEL[id])
        } })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

const param = (key: string) => (layer: EffectLayer): number => Number(Object.entries(layer.params).find(([name]) => name === key)?.[1])

test('그림 위 손잡이: 배율, 세로 비율, 퍼짐, 떠오름, 크기, 중력, 안쪽 빈 곳, 선 길이, 꼬리 길이', async () => {
  await withEffect([layerOf('streak', 0), layerOf('lines', 1), layerOf('dust', 2), layerOf('sparks', 3), layerOf('slash', 4), layerOf('ring', 5)],
    async ({ page, button, layer, pick, drag, changes }) => {
      const up = async (id: keyof typeof TEMPLATES, name: string, key: string, by: [number, number]): Promise<void> => {
        const [before, after] = await changes(id, button(`${name} 손잡이`), by, param(key))
        expect(after, `${id} ${name}`).toBeGreaterThan(before as number)
      }
      await pick('ring')
      await up('ring', '세로 비율', 'squash', [0, 12])
      const [small, big] = await changes('ring', button('배율 손잡이'), [30, -30], ({ scale }) => scale)
      expect(big).toBeGreaterThan(small as number)

      await test.step('끄는 동안 그림만 바뀌고, Esc는 저장하지 않는다', async () => {
        const canvas = page.getByTestId('effect-stage-canvas')
        const picture = () => canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())
        const before = await picture()
        await drag(button('배율 손잡이'), 60, -60, false)
        await expect.poll(picture).not.toBe(before)
        await expect(page.locator('.handle-tag')).toContainText('배율')
        if (shots) await page.screenshot({ path: join(shots, 'value-drag-scale.png') })
        await page.keyboard.press('Escape')
        await expect.poll(picture).toBe(before)
        await page.mouse.up()
        expect((await layer('ring')).scale).toBe(1)
        await expect(button('되돌리기')).toBeDisabled()
      })
      await test.step('화살표는 한 칸, 누르고 있으면 한 번에 저장', async () => {
        await button('배율 손잡이').focus()
        await page.keyboard.press('ArrowRight')
        await expect.poll(async () => (await layer('ring')).scale).toBe(1.05)
        await page.keyboard.press('ArrowRight')
        await expect.poll(async () => (await layer('ring')).scale).toBe(1.1)
        await button('되돌리기').click()
        await expect.poll(async () => (await layer('ring')).scale).toBe(1.05)
        await button('되돌리기').click()
        await expect.poll(async () => (await layer('ring')).scale).toBe(1)
        await button('배율 손잡이').focus()
        for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowRight')
        await page.keyboard.up('ArrowRight')
        await expect.poll(async () => (await layer('ring')).scale).toBe(1.2)
        await button('되돌리기').click()
        await expect.poll(async () => (await layer('ring')).scale).toBe(1)
      })
      await test.step('손잡이의 숫자를 눌러 적는다', async () => {
        await button('끝 크기 손잡이').hover()
        await button('끝 크기 직접 적기').click()
        await page.getByRole('spinbutton', { name: '끝 크기 px' }).fill('30')
        await page.keyboard.press('Enter')
        await expect.poll(async () => param('endRadius')(await layer('ring'))).toBe(30)
        await button('되돌리기').click()
        await expect.poll(async () => param('endRadius')(await layer('ring'))).toBe(14)
      })
      await pick('slash')
      const [wide, flat] = await changes('slash', button('세로 비율 손잡이'), [0, -30], param('squash'))
      expect(flat).toBeLessThan(wide as number)
      await pick('dust')
      await up('dust', '퍼짐', 'spread', [24, 0])
      await up('dust', '떠오름', 'rise', [0, -24])
      await up('dust', '크기', 'size', [0, -30])
      await pick('sparks')
      await up('sparks', '중력', 'gravity', [0, 40])
      await up('sparks', '크기', 'size', [-14, 0])
      await pick('lines')
      await up('lines', '안쪽 빈 곳', 'inner', [0, -24])
      await up('lines', '선 길이', 'length', [0, -24])
      await pick('streak')
      await up('streak', '길이', 'length', [-30, 0])
    })
})

test('시간줄: 지연, 수명, 막대 안의 점, 시각, 앞뒤 순서', async () => {
  await withEffect([layerOf('trail', -1), layerOf('orb', 0, { params: { ...TEMPLATES.orb.params, lifeMs: 600 } } as Partial<EffectLayer>), layerOf('slash', 1), layerOf('ring', 2)],
    async ({ page, button, layer, pick, drag, undo, changes }) => {
      const slider = (name: string) => page.getByRole('slider', { name, exact: true })
      await pick('ring')
      const [delay, later] = await changes('ring', slider('충격파 고리 · 구간 옮기기'), [47, 0], ({ delayMs }) => delayMs)
      expect([delay, Number(later) > 0, Number(later) % 10]).toEqual([0, true, 0])
      const [life, longer] = await changes('ring', slider('충격파 고리 · 끝 끌기'), [60, 0], param('lifeMs'))
      expect(longer).toBeGreaterThan(life as number)
      await drag(slider('충격파 고리 · 끝 끌기'), 60, 0, false)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      expect(param('lifeMs')(await layer('ring'))).toBe(220)
      await slider('충격파 고리 · 구간 옮기기').focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(async () => (await layer('ring')).delayMs).toBe(10)
      await page.keyboard.press('ArrowRight')
      await expect.poll(async () => (await layer('ring')).delayMs).toBe(20)
      await undo()
      await expect.poll(async () => (await layer('ring')).delayMs).toBe(10)
      await undo()
      await expect.poll(async () => (await layer('ring')).delayMs).toBe(0)

      for (const [end, name, value, read] of [['구간 옮기기', '지연 ms', 35, ({ delayMs }) => delayMs], ['끝 끌기', '수명 ms', 333, param('lifeMs')]] as [string, string, number, (layer: EffectLayer) => number][]) {
        await slider(`충격파 고리 · ${end}`).focus()
        await page.keyboard.press('Enter')
        await page.getByRole('spinbutton', { name }).fill(String(value))
        await page.keyboard.press('Enter')
        await expect.poll(async () => read(await layer('ring'))).toBe(value)
        await undo()
        await expect.poll(async () => read(await layer('ring'))).not.toBe(value)
      }

      await pick('slash')
      const [sweep, slower] = await changes('slash', button('쓸고 가는 시간 끌기'), [40, 0], param('sweep'))
      expect([Number(slower) > Number(sweep), Number(slower) % 5]).toEqual([true, 0])
      await pick('orb')
      const [pulse, slow] = await changes('orb', button('맥동 주기 끌기'), [50, 0], param('pulseMs'))
      expect(slow).toBeGreaterThan(pulse as number)
      await pick('trail')
      const [gap, wide] = await changes('trail', button('간격 끌기'), [30, 0], param('gapMs'))
      expect(wide).toBeGreaterThan(gap as number)

      await test.step('시간 눈금으로 장면 시각을 옮기고, 손질 줄에서 컷을 고른다', async () => {
        await pick('ring')
        await page.getByRole('slider', { name: '장면 시각' }).fill('100')
        await expect(page.locator('.ws-status')).toContainText('장면 100ms')
        await button('손질 · 컷 2').click()
        await expect(page.locator('canvas[aria-label="값 표본 컷 손질"]')).toBeVisible()
        await expect(button('손질 · 컷 2')).toHaveAttribute('aria-pressed', 'true')
        await button('값 손잡이').click()
      })
      const names = page.locator('.wt-row-name')
      const row = (id: string) => page.locator(`.ws-row[data-row-id="${id}"]`)
      await test.step('이름을 끌어 캐릭터 뒤로, Esc는 취소, 되돌리기', async () => {
        await expect(names.first()).toHaveText('충격파 고리')
        await page.locator('.ws-rows').evaluate((node) => { node.scrollTop = 0 })
        const grab = names.first()
        const from = (await grab.boundingBox())!
        await page.mouse.move(from.x + 20, from.y + 10)
        await page.mouse.down()
        await page.mouse.move(from.x + 20, from.y + 80, { steps: 5 })
        await expect(page.locator('.d4-row-line')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.locator('.d4-row-line')).toHaveCount(0)
        await page.mouse.up()
        expect((await layer('ring')).order).toBe(2)
        // 한 칸씩 내려 캐릭터 줄을 넘긴다.
        await grab.focus()
        const order = async () => (await layer('ring')).order > (await layer('slash')).order
        await page.keyboard.press('ArrowDown')
        await expect.poll(order).toBe(false)
        await undo()
        await expect.poll(order).toBe(true)
      })
      await test.step('바로 아래 줄을 넘겨 끌면 순서가 바뀐다', async () => {
        await page.locator('.ws-rows').evaluate((node) => { node.scrollTop = 0 })
        const from = (await names.first().boundingBox())!
        const to = (await row('slash').boundingBox())!
        await page.mouse.move(from.x + 20, from.y + 10)
        await page.mouse.down()
        await page.mouse.move(from.x + 20, to.y + to.height - 4, { steps: 5 })
        if (shots) await page.screenshot({ path: join(shots, 'value-row-drag.png') })
        await page.mouse.up()
        const front = async () => (await layer('ring')).order > (await layer('slash')).order
        await expect.poll(front).toBe(false)
        await undo()
        await expect.poll(front).toBe(true)
      })
    })
})

test.describe.configure({ mode: 'parallel' })

test('경로 선: 막대 안에서 꼬리와 펼침 시간을, 끝에서 옅어짐을 끈다', async () => {
  const stroke = newEffectLayer('stroke', { style: 'stroke', path: { pathId: 'path-w116', revision: 1 },
    trace: { kind: 'shape', closed: false, points: [{ x: -12, y: 0 }, { x: 0, y: -10 }, { x: 12, y: 0 }] },
    params: { color: '#ffffff', width: 2, tailMs: 100, drawMs: 300, lifeMs: 460 } })
  await withEffect([{ ...stroke, id: 'stroke', order: 0 }], async ({ page, button, changes }) => {
    const times = (layer: EffectLayer): number[] => ['tailMs', 'drawMs', 'lifeMs'].map((key) => param(key)(layer))
    const [, tail] = await changes('stroke', button('꼬리 끌기'), [30, 0], times)
    expect([(tail as number[])[0] > 100, (tail as number[]).slice(1)]).toEqual([true, [300, 460]])
    const [, draw] = await changes('stroke', button('펼침 시간 끌기'), [40, 0], times)
    expect((draw as number[])[1]).toBeGreaterThan(300)
    // 옅어지는 시간 160ms는 그대로.
    expect((draw as number[])[2] - (draw as number[])[1]).toBe(160)
    const [, fade] = await changes('stroke', page.getByRole('slider', { name: / · 끝 끌기$/ }), [40, 0], times)
    expect([(fade as number[])[1], (fade as number[])[2] > 460]).toEqual([300, true])
  })
})

test('이름을 캐릭터 줄 아래로 끌면 캐릭터 뒤가 된다', async () => {
  await withEffect([layerOf('ring', 0)], async ({ page, layer, undo }) => {
    const name = page.locator('.wt-row-name').first()
    const from = (await name.boundingBox())!
    const to = (await page.locator('.ws-row[data-row-id="character"]').boundingBox())!
    await page.mouse.move(from.x + 20, from.y + 10)
    await page.mouse.down()
    await page.mouse.move(from.x + 20, to.y + to.height - 4, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => (await layer('ring')).order).toBe(-1)
    await undo()
    await expect.poll(async () => (await layer('ring')).order).toBe(0)
  })
})

test('곡선의 점과 색 띠', async () => {
  const curves = { size: [{ t: 0, value: 0.4 }, { t: 0.25, value: 1.3 }, { t: 1, value: 1.6 }], opacity: [{ t: 0, value: 1 }, { t: 0.4, value: 0.8 }, { t: 1, value: 0 }] }
  const colorRamp = [{ t: 0, color: '#ffffff' }, { t: 0.4, color: '#ffd27a' }, { t: 1, color: '#fb794d' }]
  await withEffect([layerOf('sparks', 0, { curves, colorRamp })], async ({ page, button, layer, undo, changes }) => {
    const [middle, dragged] = await changes('sparks', button('크기 곡선 가운데 점 끌기'), [30, -10], ({ curves }) => curves?.size?.[1])
    expect(dragged).toMatchObject({ t: expect.any(Number), value: expect.any(Number) })
    expect((dragged as { t: number }).t).toBeGreaterThan((middle as { t: number }).t)
    expect((dragged as { value: number }).value).toBeGreaterThan((middle as { value: number }).value)
    const [, first] = await changes('sparks', button('진하기 곡선 시작 점 끌기'), [40, 30], ({ curves }) => curves?.opacity?.[0])
    expect((first as { t: number }).t).toBe(0)
    const times = async () => (await layer('sparks')).colorRamp?.map(({ t }) => t)
    const [, stop] = await changes('sparks', button('색 점 2 끌기'), [30, 0], ({ colorRamp }) => colorRamp?.[1].t)
    expect(stop).toBeGreaterThan(0.4)
    const [, left] = await changes('sparks', button('색 점 2 끌기'), [0, -60], ({ colorRamp }) => colorRamp?.length)
    expect(left).toBe(2)
    const band = button('색 점 더하기')
    const box = (await band.boundingBox())!
    await band.click({ position: { x: box.width * 0.7, y: box.height / 2 } })
    await expect.poll(async () => (await times())?.length).toBe(4)
    expect((await layer('sparks')).colorRamp?.[2].color).toBe('#ffd27a')
    await undo()
    await expect.poll(times).toEqual([0, 0.4, 1])
    const size = page.getByRole('switch', { name: '크기 곡선' })
    await size.click()
    await expect.poll(async () => (await layer('sparks')).curves?.size ?? null).toBeNull()
    await button('맥동').click()
    await expect.poll(async () => (await layer('sparks')).curves?.size?.[1].value).toBe(1.5)
    await page.getByRole('group', { name: '파편 모양' }).getByRole('button', { name: '네모' }).click()
    await expect.poll(async () => (await layer('sparks')).params).toMatchObject({ shape: 'square' })
    await page.getByRole('group', { name: '따라가기' }).getByRole('button', { name: '붙은 곳' }).click()
    await expect.poll(async () => (await layer('sparks')).follow).toBe('anchor')
    for (const [width, height] of [[1440, 900], [1280, 760]] as const) {
      await page.setViewportSize({ width, height })
      const spill = await page.evaluate(() => {
        const side = document.querySelector('.ws-palette')!
        return { page: document.documentElement.scrollWidth - innerWidth, side: side.scrollWidth - side.clientWidth }
      })
      expect(spill, `${width}×${height}`).toEqual({ page: 0, side: 0 })
      if (shots) await page.screenshot({ path: join(shots, `value-${width}.png`) })
    }
  })
})
