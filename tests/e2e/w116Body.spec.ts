import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import type { BodyPlanSource, BodyPlanView } from '../../src/shared/mannequinLibrary'
import { writeTestSettings } from './taskFixture'

const shots = process.env.AIXEL_W116_BODY_SHOTS
const NAME = 'W116 몸 틀'

interface Screen {
  page: Page
  read: () => Promise<BodyPlanView>
  button: (name: string) => Locator
  /** Press the middle of a handle and move, without letting go. */
  hold: (handle: Locator, dx: number, dy: number) => Promise<void>
  mode: (name: string) => Promise<void>
  side: (name: string) => Promise<void>
  tree: (label: string) => Locator
  caption: Locator
  shot: (name: string) => Promise<void>
}

async function withPlan(source: BodyPlanSource, run: (s: Screen) => Promise<void>): Promise<void> {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w116-body-'))
  try {
    const root = join(temp, 'lib'), userData = join(temp, 'user')
    await createLibrary(root, 'W116')
    await mkdir(userData)
    await writeTestSettings(userData)
    const lib = await openLibrary(root)
    const id = await startBodyPlan(lib, source, NAME)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      const button = (name: string): Locator => page.getByRole('button', { name, exact: true })
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await button(NAME).click()
      await run({
        page, button, read: () => openBodyPlan(lib, id),
        hold: async (handle, dx, dy) => {
          await expect(handle).toBeVisible()
          await expect(handle).toHaveAttribute('aria-disabled', 'false')
          const box = (await handle.boundingBox())!
          const x = box.x + box.width / 2, y = box.y + box.height / 2
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(x + dx, y + dy, { steps: 6 })
        },
        mode: (name) => page.getByRole('group', { name: '편집할 것' }).getByRole('button', { name, exact: true }).click(),
        side: (name) => page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name, exact: true }).click(),
        tree: (label) => page.getByRole('navigation', { name: '부위 나무' }).getByRole('button', { name: new RegExp(`^${label}`) }),
        caption: page.locator('.bp-preview figcaption'),
        shot: async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' }) }
      })
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/** Everything changed outside the preview from now on: 끄는 동안에는 끄는 부분만 다시 그린다. */
async function watchOutside(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const outside: string[] = []
    new MutationObserver((list) => {
      for (const { target } of list) {
        const element = target instanceof Element ? target : target.parentElement
        if (element && !element.closest('.bp-preview')) outside.push(`${element.tagName}.${element.className}`)
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    Object.assign(window, { w116Outside: outside })
  })
  return () => page.evaluate(() => (window as unknown as { w116Outside: string[] }).w116Outside)
}

const partOf = (view: BodyPlanView, id: string): Record<string, unknown> => (view.document.parts as Record<string, unknown>[]).find((p) => p.id === id)!
const valueOf = (view: BodyPlanView, id: string): { min: number; value: number; max: number } => {
  const { min, value, max } = view.draft.body.find((b) => b.id === id)!
  return { min, value, max }
}

test('W116 몸 틀 부위: 붙는 자리와 벌림을 끌고 Esc, 되돌리기, 방향키, 숫자칸으로 고친다', async () => {
  await withPlan({ example: 'gorilla' }, async ({ page, read, button, hold, side, tree, caption, shot }) => {
    await side('정면')
    await tree('위팔').click()
    const first = await read()
    const joint = (view: BodyPlanView): unknown => partOf(view, 'arm_l_up').joint
    const attach = button('붙는 자리 끌기'), across = button('벌림 끌기')
    const field = page.getByLabel('붙는 자리', { exact: true })
    const was = Number(await field.inputValue())
    await shot('part-front')

    // 끄는 동안 저장하지 않고, 미리보기 안의 요소만 바뀐다.
    const outside = await watchOutside(page)
    await hold(attach, 0, 90)
    await expect(caption).toHaveText(/^붙는 자리 0\.\d+$/)
    expect(await outside()).toEqual([])
    await shot('part-attach-drag')
    expect((await read()).hash).toBe(first.hash)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(field).toHaveValue(String(was))
    expect((await read()).hash).toBe(first.hash)

    await hold(attach, 0, 90)
    await page.mouse.up()
    await expect.poll(async () => (await read()).hash).not.toBe(first.hash)
    const moved = Number(await field.inputValue())
    expect(moved).toBeLessThan(was)
    expect(Math.round(moved * 100) % 5).toBe(0)
    await button('되돌리기').click()
    await expect.poll(async () => (await read()).hash).toBe(first.hash)

    // 끝을 넘으면 0과 1에서 멈춘다.
    await hold(attach, 0, 600)
    await expect(caption).toHaveText('붙는 자리 0 한계')
    await page.keyboard.press('Escape')
    await page.mouse.up()

    const out = (await across.boundingBox())!.x - (await attach.boundingBox())!.x
    await hold(across, out * 0.4, 0)
    await expect(caption).toHaveText(/^벌림 ×1\.\d+$/)
    await shot('part-across-drag')
    await page.mouse.up()
    await expect.poll(async () => JSON.stringify(joint(await read()))).not.toBe(JSON.stringify(joint(first)))
    await button('되돌리기').click()
    await expect.poll(async () => (await read()).hash).toBe(first.hash)
    // ×0까지 끌어도 손잡이를 놓치지 않고, 되돌아온다.
    await hold(across, -out * 1.5, 0)
    await expect(caption).toHaveText('벌림 ×0 한계')
    const at = (await attach.boundingBox())!
    await page.mouse.move(at.x + at.width / 2 + out, at.y + at.height / 2, { steps: 4 })
    await expect(caption).toHaveText(/^벌림 ×(0\.9|1(\.\d+)?)/)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect((await read()).hash).toBe(first.hash)

    // 방향키는 한 번에 0.05. 저장하는 사이 누른 것도 잃지 않는다.
    await field.fill('0.5')
    await field.press('Enter')
    await expect.poll(async () => (await read()).undoReason).toContain('붙는 자리 0.5')
    await expect(field).toHaveValue('0.5')
    await attach.focus()
    for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowRight')
    await expect(attach).toBeFocused()
    await expect(field).toHaveValue('0.65')
    const before = joint(await read())
    await across.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => JSON.stringify(joint(await read()))).not.toBe(JSON.stringify(before))

    // 붙는 자리의 선이 점으로 보이는 쪽에서는 손잡이 대신 까닭을 보인다.
    await side('위')
    await expect(attach).toHaveCount(0)
    await expect(page.locator('.bp-inspector')).toContainText('붙는 자리 · 보는 쪽을 바꾸면 끌 수 있습니다.')
    await shot('part-top')
  })
})

test('W116 몸 틀 체형 값: 눈금의 기본, 최소, 최대를 끌고 묶인 부위를 보인다', async () => {
  await withPlan({ example: 'dragon' }, async ({ page, read, button, hold, mode, side, caption, shot }) => {
    await side('옆')
    await mode('체형 값')
    const first = await read()
    const neck = valueOf(first, 'neck')
    const outline = page.locator('.bp-outlines polygon')
    await expect(outline).toHaveCount(0)
    const value = button('목 길이 기본 끌기'), min = button('목 길이 최소 끌기'), max = button('목 길이 최대 끌기')
    await hold(value, 20, 0)
    await expect(caption).toHaveText(/^목 길이 기본 /)
    expect(await outline.count()).toBeGreaterThan(0)
    const shape = await outline.first().getAttribute('points')
    await shot('value-drag')
    const outside = await watchOutside(page)
    await page.mouse.move(0, 0)
    await expect(caption).toHaveText(/한계$/)
    expect(await outline.first().getAttribute('points')).not.toBe(shape)
    expect(await outside()).toEqual([])
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect((await read()).hash).toBe(first.hash)

    await hold(value, 20, 0)
    await page.mouse.up()
    await expect.poll(async () => valueOf(await read(), 'neck').value).toBeGreaterThan(neck.value)
    expect(valueOf(await read(), 'neck')).toMatchObject({ min: neck.min, max: neck.max })
    await expect(page.locator('.bp-inspector')).toContainText('함께 바뀌는 부위 · 목 1')
    await button('되돌리기').click()
    await expect.poll(async () => (await read()).hash).toBe(first.hash)

    // 최소와 최대는 기본값을 넘지 못한다.
    await hold(min, 400, 0)
    await page.mouse.up()
    await expect.poll(async () => valueOf(await read(), 'neck')).toEqual({ ...neck, min: neck.value })
    await button('되돌리기').click()
    await expect.poll(async () => (await read()).hash).toBe(first.hash)
    await hold(max, -400, 0)
    await page.mouse.up()
    await expect.poll(async () => valueOf(await read(), 'neck')).toEqual({ ...neck, max: neck.value })
    await button('되돌리기').click()
    await expect.poll(async () => (await read()).hash).toBe(first.hash)

    await value.focus()
    for (let n = 0; n < 2; n++) await page.keyboard.press('ArrowRight')
    await expect.poll(async () => valueOf(await read(), 'neck').value).toBe(0.7)
    const field = page.getByLabel('목 길이 기본', { exact: true })
    await field.fill('0.612')
    await field.press('Enter')
    await expect.poll(async () => valueOf(await read(), 'neck').value).toBe(0.612)
    // 다른 값을 고르면 오른쪽 칸은 그 값만 보인다.
    await page.locator('.bp-gauge-name', { hasText: '꼬리 길이' }).click()
    await expect(page.getByLabel('꼬리 길이 기본', { exact: true })).toHaveValue(String(valueOf(first, 'tail').value))
    await expect(field).toHaveCount(0)
  })
})

test('W116 몸 틀 게임 크기: 자를 눌러 잴 곳을 고르고 자 끝을 끌어 배수를 정한다', async () => {
  await withPlan({ example: 'dragon' }, async ({ page, read, button, hold, mode, caption, shot }) => {
    const size = async (): Promise<unknown> => (await read()).document.gameSize ?? null
    const first = await read()
    expect(await size()).toEqual({ measure: 'length', times: 2 })
    await mode('게임 크기')
    await expect(page.getByLabel('게임 크기 견주기')).toBeVisible()
    await shot('size')
    const length = button('몸길이 배수 끌기')
    const outside = await watchOutside(page)
    await hold(length, -120, 0)
    await expect(caption).toHaveText(/^몸길이 · 사람 키의 1(\.\d)?배$/)
    expect(await outside()).toEqual([])
    await shot('size-drag')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect((await read()).hash).toBe(first.hash)
    await hold(length, -120, 0)
    await page.mouse.up()
    await expect.poll(async () => ((await size()) as { times: number }).times).toBeLessThan(2)
    await button('되돌리기').click()
    await expect.poll(size).toEqual({ measure: 'length', times: 2 })

    await button('키로 재기').click()
    await expect.poll(size).toEqual({ measure: 'height', times: 2 })
    const height = button('키 배수 끌기')
    await height.focus()
    for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowUp')
    await expect.poll(size).toEqual({ measure: 'height', times: 2.3 })
    await hold(height, 0, 800)
    await expect(caption).toHaveText('키 · 사람 키의 0.1배 한계')
    await page.keyboard.press('Escape')
    await page.mouse.up()

    await page.getByLabel('사람 키의 배수').fill('1.25')
    await page.getByLabel('사람 키의 배수').press('Enter')
    await expect.poll(size).toEqual({ measure: 'height', times: 1.25 })
    // 틀린 배수는 확정을 막고, 이 칸을 떠나면 버린다.
    await page.getByLabel('사람 키의 배수').fill('99')
    await expect(button('판 확정')).toBeDisabled()
    await mode('부위')
    await expect(button('판 확정')).toBeEnabled()
    await mode('게임 크기')
    await page.getByLabel('잴 곳').selectOption('')
    await expect.poll(size).toBeNull()
    await expect(height).toHaveCount(0)
    await shot('size-unset')
    await button('몸길이로 재기').click()
    await expect.poll(size).toEqual({ measure: 'length', times: 1 })
  })
})

test('W116 몸 틀 사슬: 모형과 나무에서 부위를 눌러 사슬과 날개 막을 만든다', async () => {
  await withPlan({ example: 'dragon' }, async ({ page, read, button, mode, side, tree, shot }) => {
    const chains = async (): Promise<Record<string, unknown>[]> => (await read()).document.chains as Record<string, unknown>[]
    await side('옆')
    await mode('사슬')
    await page.getByRole('button', { name: /^사슬 여러 마디 · 꼬리.*빼기$/ }).click()
    await expect.poll(async () => (await chains()).some((c) => c.name === 'tail')).toBe(false)
    const tail = page.locator('.bp-outlines polygon[data-part^="tail_"]')
    /** Press a part on the model: its middle, read from the outline the tree draws. */
    const pressOnModel = async (id: string, label: string): Promise<void> => {
      await tree(label).click()
      const box = (await page.locator(`.bp-outlines polygon[data-part="${id}"]`).first().boundingBox())!
      await tree(label).click()
      await expect(page.locator(`.bp-outlines polygon[data-part="${id}"]`)).toHaveCount(0)
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await expect(page.locator(`.bp-outlines polygon[data-part="${id}"]`).first()).toBeVisible()
    }
    await pressOnModel('tail_2', '꼬리 2')
    await pressOnModel('tail_1', '꼬리 1')
    await expect(page.locator('.bp-chain-picked')).toHaveText('꼬리 1, 꼬리 2')
    await expect(tail).toHaveCount(2)
    await expect(tree('꼬리 1')).toHaveAttribute('aria-pressed', 'true')
    await shot('chain')
    await button('사슬 만들기').click()
    await expect.poll(async () => (await chains()).find((c) => c.name === 'chain_1')?.parts).toEqual(['tail_1', 'tail_2'])
    await expect(tail).toHaveCount(0)

    await page.getByRole('button', { name: /^사슬 날개 .*빼기$/ }).click()
    await expect.poll(async () => (await chains()).some((c) => c.kind === 'wing')).toBe(false)
    const [one, web] = await (async () => {
      const parts = (await read()).document.parts as { id: string; label: string }[]
      return [parts.filter((p) => /^날개 \d$/.test(p.label)), parts.filter((p) => p.label.includes('막'))]
    })()
    await page.getByLabel('사슬 종류').selectOption({ label: '날개' })
    for (const { label } of one) await tree(label).click()
    await button('날개 막').click()
    for (const { label } of web) await tree(label).click()
    await expect(page.locator('.bp-outlines polygon[data-kind="web"]').first()).toBeVisible()
    await page.getByLabel('사슬 좌우 짝').check()
    await side('쿼터뷰')
    await shot('chain-wing')
    await button('사슬 만들기').click()
    await expect.poll(async () => (await chains()).find((c) => c.kind === 'wing')).toMatchObject({ parts: one.map((p) => p.id), web: web.map((p) => p.id), pair: true })
  })
})

test('W116 몸 틀: 1440×900과 1280×760에서 단추와 손잡이가 넘치거나 가려지지 않는다', async () => {
  await withPlan({ example: 'dragon' }, async ({ page, mode, side, tree, shot }) => {
    /** Visible controls of the preview that stick out of it, or that something else covers at their middle. */
    const hidden = (): Promise<string[]> => page.evaluate(() => {
      const frame = document.querySelector('.bp-previews')!.getBoundingClientRect()
      return Array.from(document.querySelectorAll('.bp-previews button')).flatMap((element) => {
        const r = element.getBoundingClientRect()
        if (!r.width || getComputedStyle(element).visibility === 'hidden') return []
        const name = element.getAttribute('aria-label') ?? element.textContent ?? ''
        if (r.left < frame.left - 1 || r.right > frame.right + 1 || r.top < frame.top - 1 || r.bottom > frame.bottom + 1) return [`넘침 ${name}`]
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return top && (element.contains(top) || top.closest('.bp-handle')) ? [] : [`가림 ${name} ← ${top?.className ?? '없음'}`]
      })
    })
    const wide = (): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)
    for (const [width, height] of [[1440, 900], [1280, 760]]) {
      await page.setViewportSize({ width, height })
      const box = await page.locator('.bp-preview').boundingBox()
      for (const name of ['부위', '체형 값', '게임 크기', '사슬']) {
        await mode(name)
        if (name === '부위') {
          await side('쿼터뷰')
          await tree('앞다리 위').click()
        }
        await expect.poll(hidden, { message: `${name} ${width}` }).toEqual([])
        expect(await wide()).toBe(true)
        expect(await page.locator('.bp-preview').boundingBox()).toEqual(box)
        await shot(`layout-${width}-${{ 부위: 'part', '체형 값': 'value', '게임 크기': 'size', 사슬: 'chain' }[name]}`)
      }
    }
  })
})

test('W116 몸 틀: 붙는 자리와 벌림 손잡이가 어느 부위, 어느 쪽에서도 다른 손잡이를 가리지 않는다', async () => {
  await withPlan({ example: 'dragon' }, async ({ page, side }) => {
    const parts = page.locator('.bp-tree .mq-part')
    await expect(parts).toHaveCount(22)
    const covered: string[] = []
    let seen = 0
    for (const view of ['정면', '옆', '쿼터뷰', '위']) {
      await side(view)
      for (let i = 0; i < 22; i++) {
        await parts.nth(i).click()
        const { count, near } = await page.evaluate(() => {
          const all = Array.from(document.querySelectorAll('.bp-handle')).map((e) => ({ name: e.getAttribute('aria-label')!, box: e.getBoundingClientRect() }))
          const mine = all.filter(({ name }) => name === '붙는 자리 끌기' || name === '벌림 끌기')
          return { count: mine.length, near: mine.flatMap((a) => all.filter((b) => b !== a && Math.hypot(a.box.x + a.box.width / 2 - b.box.x - b.box.width / 2, a.box.y + a.box.height / 2 - b.box.y - b.box.height / 2) < 10).map((b) => `${a.name} ${b.name}`)) }
        })
        seen += count
        covered.push(...near.map((names) => `${view} ${i} ${names}`))
      }
    }
    expect(seen).toBeGreaterThan(60)
    expect(covered).toEqual([])
  })
})
