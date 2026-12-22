import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { libraryPaths } from '../../src/core/library'
import { inPanel, openNewAsset, openPart, pickMethod } from './newAsset'
import { button, lnFixture } from './w74LnFixture'

/** W112: 새 에셋 화면을 그림 위에서 끌어 정합니다. 만들기까지 가지 않으므로 AI 요청은 없습니다. */
async function screen(run: (page: Page) => Promise<void>, width?: number): Promise<void> {
  const fixture = await lnFixture('끌어서 정하기')
  try {
    await writeFile(join(libraryPaths.profiles(fixture.library.root), 'quarter.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48,
      tileSize: { width: 24, height: 24 }, palette: null, style: null, characters: [], items: []
    }))
    await fixture.run(async (page) => {
      page.setDefaultTimeout(5_000)
      await openNewAsset(page)
      await page.locator('#new-profile').selectOption('quarter')
      await run(page)
    }, width)
  } finally {
    await fixture.dispose()
  }
}
async function grab(page: Page, target: Locator, dx: number, dy: number): Promise<void> {
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
}
const angles = (page: Page) => page.locator('.new-stage-panel input[type="number"], .new-stage-panel .new-numbers input').evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value))

test('캐릭터의 손을 끌면 팔 각도가 바뀌고, Esc는 끌기를 버리고, 되돌리기 한 번에 돌아온다', async () => {
  await screen(async (page) => {
    await openPart(page, 'pose')
    const before = await angles(page)
    expect(before).toHaveLength(8)
    const hand = page.getByRole('slider', { name: '왼팔 끝 끌기' })
    await grab(page, hand, -30, 90)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(await angles(page)).toEqual(before)
    await grab(page, hand, -30, 90)
    await page.mouse.up()
    await expect.poll(() => angles(page)).not.toEqual(before)
    await button(page, '되돌리기').click()
    await expect.poll(() => angles(page)).toEqual(before)
    await button(page, '다시 하기').click()
    await expect.poll(() => angles(page)).not.toEqual(before)
  })
})

test('시점을 끌어 바꾸면 게임 시점과 다르다고 알리고, 게임 시점으로 돌아간다', async () => {
  await screen(async (page) => {
    const view = page.locator('.new-stage [data-s="view"][aria-label^="시점 "]').last()
    await expect(view).toHaveAttribute('aria-label', '시점 쿼터뷰')
    await grab(page, view, 160, 0)
    await page.mouse.up()
    const panel = page.locator('.new-stage-panel')
    await expect(panel).toContainText('게임 시점과 다름')
    await expect(panel.getByRole('button', { name: '탑다운', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await panel.getByRole('button', { name: '게임 시점으로', exact: true }).click()
    await expect(panel).not.toContainText('게임 시점과 다름')
    await expect(panel.getByRole('button', { name: '쿼터뷰 · 게임', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
})

test('아이템은 모서리로 크기를, 놓는 곳으로 손에 들기를 정한다', async () => {
  await screen(async (page) => {
    await button(page, '아이템').click()
    const item = page.locator('.new-stage [data-s="item"]')
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 손에 듦')
    await openPart(page, 'item')
    await grab(page, page.getByRole('slider', { name: '크기 오른쪽 위 모서리' }), 110, -110)
    await page.mouse.up()
    await expect(item).toHaveAttribute('aria-label', '아이템 48×48px, 손에 듦')
    await page.getByRole('slider', { name: '크기 오른쪽 위 모서리' }).focus()
    await page.keyboard.press('ArrowLeft')
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 손에 듦')
    await grab(page, item, 230, 160)
    await page.mouse.up()
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 들지 않음')
    await button(page, '되돌리기').click()
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 손에 듦')
  })
})

test('소품은 바닥 모서리로 칸을, 전구로 빛을, 작은 방의 벽으로 출구 문틀을 정한다', async () => {
  await screen(async (page) => {
    await button(page, '소품').click()
    const prop = page.locator('.new-stage [data-s="prop"]')
    await expect(prop).toHaveAttribute('aria-label', '소품 바닥 1×1칸, 위로 1칸')
    const exit = page.locator('.new-stage [data-s="exit"]'), room = (await page.locator('.new-room').boundingBox())!, door = (await exit.boundingBox())!
    await grab(page, exit, room.x + room.width / 2 - door.x - door.width / 2, room.y - door.y - door.height / 2)
    await page.mouse.up()
    await expect(exit).toHaveAttribute('aria-label', '출구 문틀 위')
    await expect(page.getByLabel('문틀 상태')).toHaveValue('closed')

    // 1×1칸을 벗어나면 문틀이 풀리고, 되돌리기 한 번에 둘 다 돌아옵니다.
    await openPart(page, 'prop')
    await grab(page, page.getByRole('slider', { name: '가로 칸 끌기' }), 120, 60)
    await page.mouse.up()
    await expect(prop).not.toHaveAttribute('aria-label', /바닥 1×1칸/)
    await expect(exit).toHaveAttribute('aria-label', '출구 문틀 아님')
    await button(page, '되돌리기').click()
    await expect(prop).toHaveAttribute('aria-label', '소품 바닥 1×1칸, 위로 1칸')
    await expect(exit).toHaveAttribute('aria-label', '출구 문틀 위')

    const light = page.locator('.new-stage [data-s="light"]')
    await light.focus()
    await page.keyboard.press('ArrowRight')
    await expect(light).toHaveAttribute('aria-label', '빛 좁게')
  })
})

test('이펙트는 모서리로 캔버스를, 띠의 끝으로 컷 수를, 자로 한 컷 시간을 정한다', async () => {
  await screen(async (page) => {
    await button(page, '이펙트').click()
    const canvas = page.locator('.new-stage [data-s="canvas"]'), film = page.locator('.new-stage [data-s="film"]'), time = page.locator('.new-stage [data-s="time"]')
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 32×32px')
    await openPart(page, 'canvas')
    const edge = page.getByRole('slider', { name: '캔버스 오른쪽 끌기' })
    await grab(page, edge, 70, 0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 32×32px')
    await grab(page, edge, 70, 0)
    await page.mouse.up()
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 48×32px')

    await openPart(page, 'film')
    await grab(page, page.getByRole('slider', { name: '컷 수 끌기' }), 120, 0)
    await page.mouse.up()
    await expect(film).toHaveAttribute('aria-label', '컷 8개')
    await expect(page.getByLabel('컷 수', { exact: true })).toHaveValue('8')
    await openPart(page, 'time')
    await page.getByRole('slider', { name: '한 컷 시간 끌기' }).focus()
    await page.keyboard.press('Shift+ArrowRight')
    await expect(time).toHaveAttribute('aria-label', '한 컷 200ms')
    for (const [part, label] of [[time, '한 컷 100ms'], [film, '컷 6개'], [canvas, '캔버스 32×32px']] as const) {
      await button(page, '되돌리기').click()
      await expect(part).toHaveAttribute('aria-label', label)
    }

    // 만드는 법을 바꿔도 이 에셋의 시점은 그대로입니다.
    await openPart(page, 'view')
    await inPanel(page, '옆모습').click()
    await pickMethod(page, '값으로 만들기', '만드는 법')
    await expect(page.locator('.new-stage [data-s="view"][tabindex="0"]')).toHaveAttribute('aria-label', '시점 옆모습')
  })
})

test('요청 글은 그림의 되돌리기로 지워지지 않는다', async () => {
  await screen(async (page) => {
    await openPart(page, 'frame')
    await page.locator('.new-stage-panel').getByRole('button', { name: '상반신', exact: true }).click()
    await page.locator('#new-request').fill('횃불을 든 고블린')
    await button(page, '되돌리기').click()
    await expect(page.locator('.new-stage [data-s="frame"]')).toHaveAttribute('aria-label', '그릴 범위 전신')
    await expect(page.locator('#new-request')).toHaveValue('횃불을 든 고블린')
  })
})

test('가장 작은 창(1280×760)에서도 넘치지 않고 만들기 단추가 보인다', async () => {
  await screen(async (page) => {
    await page.setViewportSize({ width: 1280, height: 760 })
    for (const [kind, part] of [['캐릭터', 'pose'], ['아이템', 'item'], ['소품', 'exit'], ['이펙트', 'film']] as const) {
      await button(page, kind).click()
      await openPart(page, part)
      const over = await page.evaluate(() => Array.from(document.querySelectorAll('html, .new-screen, .new-ask, .new-stage'))
        .filter((one) => one.scrollWidth > one.clientWidth + 1 || one.scrollHeight > one.clientHeight + 1).map((one) => one.className))
      expect(over).toEqual([])
      const go = (await page.locator('.new-bar-go').boundingBox())!, stage = (await page.locator('.new-stage').boundingBox())!
      expect(go.y + go.height).toBeLessThanOrEqual(760)
      expect(stage.height).toBeGreaterThan(420)
    }
  }, 1280)
})
