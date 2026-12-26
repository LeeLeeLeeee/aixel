import { expect, test, _electron as electron, type Locator, type Page } from '@playwright/test'
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { walkerCharacter, WALKER_SIZE } from '../fixtures/walkerCharacter'
import { writeTestSettings } from './taskFixture'

const shot = async (page: Page, name: string) => {
  if (process.env.W219_SHOTS) await page.screenshot({ path: join(process.env.W219_SHOTS, `${name}.png`) })
}
const middle = async (at: Locator): Promise<[number, number]> => {
  const box = (await at.boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2]
}
async function drag(page: Page, from: Locator, dx: number, dy: number): Promise<void> {
  const [x, y] = await middle(from)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  await page.mouse.up()
}
const numbers = async (at: Locator): Promise<number[]> => (await at.getAttribute('aria-label'))!.match(/-?\d+(?=,|$)/g)!.map(Number)

async function onWalker(check: (page: Page, bundle: string) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w222-walk-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정원')
    const asset = await walkerCharacter(lib)
    const userData = join(temp, 'electron')
    await writeTestSettings(userData, { agyDraw: false })
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '보라딱지', exact: true }).first().click()
      await page.locator('.ws-map [data-tab="trail"]').click()
      await check(page, gameExportDir(lib.root, asset.meta.assetId))
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/** Gives the three parts from 06 by pressing them on the picture, which looks right. */
async function pickParts(page: Page): Promise<void> {
  await page.getByRole('group', { name: '자를 그림' }).getByRole('button', { name: '부위', exact: true }).click()
  const box = (await page.locator('.trail-rig').boundingBox())!
  for (const [x, y] of [[47, 47], [60, 34], [67, 18]]) {
    await page.mouse.click(box.x + (x + 0.5) * box.width / WALKER_SIZE, box.y + (y + 0.5) * box.height / WALKER_SIZE)
  }
}

test('W222: 06 부위를 눌러 다리로 걷는 몸을 만들고, 그림 위에서 다리를 고쳐 v4로 보낸다', async () => {
  await onWalker(async (page, bundle) => {
    const next = page.locator('.ws-next')
    const state = page.locator('.ws')
    const joint = (id: string) => page.locator(`[data-joint="${id}"]`)
    const name = (word: string) => page.getByRole('button', { name: word, exact: true })
    const kinds = page.getByRole('group', { name: '이동 방식' })

    // 뱀이 처음이고, 바꾼 것은 되돌릴 수 있다.
    await expect(kinds.getByRole('button', { name: '경로 따라가기' })).toHaveAttribute('aria-pressed', 'true')
    await kinds.getByRole('button', { name: '다리로 걷기' }).click()
    await expect(name('윗다리 PNG')).toBeVisible()
    await shot(page, '1-walk-cut')
    await name('되돌리기').click()
    await expect(name('머리 PNG')).toBeVisible()
    await kinds.getByRole('button', { name: '다리로 걷기' }).click()
    await expect(name('윗다리 PNG')).toBeVisible()
    await pickParts(page)
    for (const [part, id] of [['shell', 'body'], ['upper_front_left', 'head'], ['lower_front_left', 'tail']]) {
      await expect(page.locator(`.trail-rig-part[data-shape="${part}.base"]`)).toHaveAttribute('data-part', id)
    }
    await shot(page, '2-walk-parts')
    await next.filter({ hasText: '이 부위로 만들기' }).click()

    // 다리 놓기: the legs stand already. A foot goes with the one across, mirrored; alone when asked.
    await expect(state).toContainText('다리 4')
    await shot(page, '3-walk-legs')
    const [left, right] = [await numbers(joint('foot-0')), await numbers(joint('foot-1'))]
    await drag(page, joint('foot-0'), -30, 20)
    await expect.poll(async () => (await numbers(joint('foot-0')))[0]).toBeLessThan(left[0])
    const [movedLeft, movedRight] = [await numbers(joint('foot-0')), await numbers(joint('foot-1'))]
    expect(movedRight[0] - right[0]).toBe(movedLeft[0] - left[0])
    expect(movedRight[1] - right[1]).toBe(left[1] - movedLeft[1])
    await name('좌우 같이').click()
    await joint('foot-0').focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => numbers(joint('foot-0'))).toEqual([movedLeft[0] + 1, movedLeft[1]])
    expect(await numbers(joint('foot-1'))).toEqual(movedRight)
    await name('좌우 같이').click()

    // A foot dragged too far stops where the leg gets to.
    await drag(page, joint('foot-0'), 0, -300)
    await expect.poll(async () => (await numbers(joint('foot-0')))[1]).toBeLessThan(movedLeft[1])
    await expect(page.locator('.trail-foot[data-short]')).toHaveCount(0)
    await shot(page, '4-walk-far')
    await name('되돌리기').click()
    await expect.poll(() => numbers(joint('foot-0'))).toEqual([movedLeft[0] + 1, movedLeft[1]])
    await expect(name('되돌리기')).toBeEnabled()

    // A hip stays on the body, behind the one before it.
    const [hip, front] = [await numbers(joint('hip-2')), await numbers(joint('hip-0'))]
    await drag(page, joint('hip-2'), 400, 0)
    await expect.poll(async () => (await numbers(joint('hip-2')))[0]).toBe(front[0])
    await name('되돌리기').click()
    await expect.poll(() => numbers(joint('hip-2'))).toEqual(hip)

    // The knee turns over, and the joints of the leg's pictures move.
    const [kneeBefore] = await middle(joint('knee-0'))
    await joint('knee-0').click()
    await expect.poll(async () => Math.abs((await middle(joint('knee-0')))[0] - kneeBefore)).toBeGreaterThan(8)
    await name('되돌리기').click()
    const toe = await numbers(joint('tail-back'))
    await joint('tail-back').focus()
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => numbers(joint('tail-back'))).toEqual([toe[0], toe[1] + 1])
    await name('되돌리기').click()

    // Legs come and go in pairs; the stride is pulled.
    await name('다리 한 쌍 더하기').click()
    await expect(state).toContainText('다리 6')
    await expect(joint('foot-5')).toBeVisible()
    await shot(page, '5-walk-six')
    // The hind half of eight bends back, so neighbouring knees do not meet.
    await name('다리 한 쌍 더하기').click()
    await expect(state).toContainText('다리 8')
    await expect(name('다리 한 쌍 더하기')).toBeDisabled()
    const x8 = await Promise.all([0, 2, 4, 6].map(async (leg) => (await middle(joint(`knee-${leg}`)))[0] - (await middle(joint(`hip-${leg}`)))[0]))
    expect(x8.map(Math.sign)).toEqual([1, 1, -1, -1])
    await shot(page, '5-walk-eight')
    await name('되돌리기').click()
    await expect(state).toContainText('다리 6')
    const stride = joint('stride')
    const before = await stride.getAttribute('aria-label')
    await drag(page, stride, 40, 0)
    await expect(stride).not.toHaveAttribute('aria-label', before!)
    await name('되돌리기').click()
    // The pair of the leg being worked on goes, not the hind one.
    const third = await numbers(joint('hip-4'))
    await joint('foot-2').focus()
    await name('2번째 쌍 빼기').click()
    await expect(state).toContainText('다리 4')
    expect(await numbers(joint('hip-2'))).toEqual(third)
    await name('되돌리기').click()
    await expect(state).toContainText('다리 6')

    // 움직여 보기: it walks by itself, then after the pressed pointer.
    await next.filter({ hasText: '움직여 보기' }).click()
    await expect(state).toContainText('작업본 · 다리 6')
    const canvas = page.locator('.trail-move')
    const picture = () => canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())
    const first = await picture()
    await expect.poll(picture).not.toBe(first)
    await shot(page, '6-walk-move')
    const [x, y] = await middle(canvas)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 60, y + 40, { steps: 4 })
    // Led there, it stands still.
    await expect.poll(async () => { const at = await picture(); await page.waitForTimeout(150); return at === await picture() }, { timeout: 15_000 }).toBe(true)
    await shot(page, '7-walk-led')
    await page.mouse.up()
    await expect.poll(async () => { const at = await picture(); await page.waitForTimeout(150); return at === await picture() }).toBe(false)
    await name('멈추기').click()

    await next.filter({ hasText: '확정' }).click()
    await expect(state).toContainText('1판 확정 · 다리 6')
    await next.filter({ hasText: '게임에 보내기' }).click()
    await expect(page.getByRole('region', { name: '이동 방식' })).toContainText('다리로 걷기 1판 · 다리 6개')
    await shot(page, '8-walk-send')
    await next.filter({ hasText: /^보내기$/ }).click()
    await expect(page.getByRole('region', { name: '보낸 묶음' })).toBeVisible()
    expect(JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')).version).toBe(4)
    const { trail } = JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8'))
    expect(trail).toMatchObject({ kind: 'walk', count: 6 })
    expect(trail.legs).toHaveLength(6)
    expect((await readdir(bundle)).filter((file) => file.startsWith('trail-')).sort()).toEqual(['trail-body.png', 'trail-head.png', 'trail-tail.png'])
    if (process.env.W219_SHOTS) await cp(bundle, join(process.env.W219_SHOTS, 'bundle-walk'), { recursive: true })
  })
})

test('W222: 그림에서 상자로 잘라 다리로 걷는 몸을 만들고, 뱀으로 바꿔도 다시 연다', async () => {
  await onWalker(async (page) => {
    const next = page.locator('.ws-next')
    const state = page.locator('.ws')
    const kinds = page.getByRole('group', { name: '이동 방식' })
    await kinds.getByRole('button', { name: '다리로 걷기' }).click()
    await expect(page.locator('.trail-box')).toHaveCount(3)
    const size = page.locator('.trail-box[data-part="body"] .trail-tag')
    const before = await size.textContent()
    await drag(page, page.getByRole('button', { name: '몸통 상자 오른쪽 아래', exact: true }), 20, 20)
    await expect(size).not.toHaveText(before!)
    await next.filter({ hasText: '이대로 나누기' }).click()
    await expect(state).toContainText('다리 4')
    await shot(page, '9-walk-cut-legs')
    await page.getByRole('button', { name: '그림 나누기', exact: true }).click()
    await kinds.getByRole('button', { name: '경로 따라가기' }).click()
    await expect(page.getByRole('button', { name: '머리 PNG', exact: true })).toBeVisible()
    await kinds.getByRole('button', { name: '다리로 걷기' }).click()
    await page.getByRole('button', { name: '움직여 보기', exact: true }).click()
    await expect(state).toContainText('작업본 · 다리 4')
  })
})
