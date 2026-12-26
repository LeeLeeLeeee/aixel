import { expect, test, type Page } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { findShape } from '../../src/core/methods/pixel/tools'
import { PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { documentHash } from '../../src/core/stage'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, openStage } from './w82Tabs'

requirePrereqs('python', 'onboarding')

const bar = (page: Page, name: string | RegExp) => page.locator('.ws-character-tools').getByRole('button', { name, ...(typeof name === 'string' && { exact: true }) })
const rowMenu = async (page: Page, row: string, item: string): Promise<void> => {
  await page.locator('.wt-row-name').getByText(row, { exact: true }).click({ button: 'right' })
  await page.getByRole('menu', { name: '레이어' }).getByRole('menuitem', { name: new RegExp(`^${item}`) }).click()
}

test('W231: 색으로 거른 모양을 여러 컷에서 떼고, 묶고, 고른 컷에서 함께 고친 뒤 되돌린다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W231 레이어')
  const { stage } = await oldPlan(fixture.library, assetId, { name: '공격', cuts: planCuts(3) })
  await stage.commitVersion('human')
  const asset = await openAsset(fixture.library, assetId)
  const doc = async (): Promise<PixelDocument> => (await stage.readDraft()).document as PixelDocument
  const pictures = async (): Promise<string[]> => {
    const now = await doc()
    return Promise.all(now.frames.map(async ({ id }) => Buffer.from((await renderFrame(now, asset, id, PREVIEW_KINDS)).data).toString('base64')))
  }
  const start = await doc()
  const before = await pictures()
  const drawn = start.layers.find(({ kind }) => kind === 'pixel')!
  const [grid, ...others] = await Promise.all(start.frames.map(({ id }) => layerGrid(start, asset, drawn, id)))
  // A colour with a solid piece in every cut stands for a scarf.
  const cellsOf = (color: string): number[] => [...grid.cells.keys()].filter((i) => grid.cells[i] === color)
  const scarf = [...new Set(grid.cells)].find((color) => color && color !== start.palette[0] && findShape(grid, cellsOf(color), others).every(({ cells }) => cells.length > 0))!
  const first = grid.cells.indexOf(scarf)
  const names = (page: Page) => page.locator('.wt-row-name').allTextContents()
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^공격/)
      await expectMotion(page, '공격', 30_000)
      const box = (await page.locator('.ed-hit').boundingBox())!
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * box.width / grid.width, box.y + (y + 0.5) * box.height / grid.height]
      const cell = at(first % grid.width, Math.floor(first / grid.width))
      await page.keyboard.press('m')
      await page.mouse.move(...at(0, 0))
      await page.mouse.down()
      await page.mouse.move(...at(grid.width - 1, grid.height - 1), { steps: 5 })
      await page.mouse.up()
      const whole = await page.locator('.ed-sel-dash').first().getAttribute('d')
      // A press inside keeps the colour instead of dragging the area; Esc ends it.
      await bar(page, '이 색만 남기기').click()
      await page.mouse.click(...cell)
      await expect(page.locator('.ed-sel-dash').first()).not.toHaveAttribute('d', whole!)
      const kept = await page.locator('.ed-sel-dash').first().getAttribute('d')
      expect(documentHash(await doc())).toBe(documentHash(start))
      await page.keyboard.press('Escape')
      await expect(bar(page, '이 색만 남기기')).toHaveAttribute('aria-pressed', 'false')
      // The same-colour tool with 「이어진 칸만」 off takes every cell of the colour, as the filter did.
      await page.keyboard.press('Escape')
      await page.keyboard.press('w')
      await bar(page, /이어진 칸만/).click()
      await page.mouse.click(...cell)
      await expect(page.locator('.ed-sel-dash').first()).toHaveAttribute('d', kept!)

      await bar(page, '여러 컷에서 떼기').click()
      const panel = page.getByRole('region', { name: '여러 컷에서 떼기' })
      await expect(panel.getByRole('listitem')).toHaveCount(3)
      const apply = panel.getByRole('button', { name: /^\d컷에서 떼기$/ })
      await expect(apply).toBeDisabled()
      const pane = (await page.locator('.ws-canvas').boundingBox())!
      const edge = (await apply.boundingBox())!
      expect(edge.y + edge.height).toBeLessThanOrEqual(pane.y + pane.height)
      for (const left of ['확인할 컷 1', '모두 확인함']) {
        await panel.getByRole('button', { name: '맞음', exact: true }).click()
        await expect(panel).toContainText(left)
      }
      await expect(apply).toHaveText('3컷에서 떼기')
      // Tool keys still work after a press in the panel, and the area cannot be moved by mistake.
      await page.keyboard.press('l')
      await expect(bar(page, /이어진 칸만/)).toHaveCount(0)
      await page.keyboard.press('ArrowRight')
      await expect(page.locator('.ws-status')).toContainText('떼기를 마친 뒤')
      expect(documentHash(await doc())).toBe(documentHash(start))
      await apply.click()
      const naming = page.getByRole('textbox', { name: '새 레이어 이름' })
      await naming.fill('목도리')
      await naming.press('Enter')
      await expect.poll(async () => (await doc()).layers.at(-1)!.name).toBe('목도리')
      const split = await doc()
      expect(Object.keys((split.layers.at(-1) as { cels: object }).cels)).toHaveLength(3)
      expect(await pictures()).toEqual(before)

      await rowMenu(page, '목도리', '아래 레이어와 묶기')
      await expect.poll(() => names(page)).toContain('묶음')
      expect(await pictures()).toEqual(before)
      await page.getByRole('button', { name: '묶음 · 접기' }).click()
      expect(await names(page)).not.toContain('목도리')
      expect((await doc()).groups).toHaveLength(1)

      // The folded group is chosen: a stroke needs one layer, a recolour goes to all of it in the ticked cuts.
      await page.locator('.wt-row-name').getByText('묶음', { exact: true }).click()
      const grouped = documentHash(await doc())
      await page.keyboard.press('b')
      await page.mouse.click(...cell)
      await expect(page.locator('.ws-status')).toContainText('묶음 안 레이어 고르기 먼저')
      expect(documentHash(await doc())).toBe(grouped)
      await page.keyboard.press('Escape')
      await page.keyboard.press('r')
      await expect(bar(page, '고른 컷')).toBeDisabled()
      for (const n of [0, 2]) await page.locator('.wt-check input').nth(n).check()
      await bar(page, '고른 컷 2').click()
      await expect(page.locator('.wt-cell[data-editing]')).toHaveCount(0)
      await page.getByRole('button', { name: '묶음 · 펼치기' }).click()
      await expect(page.locator('.wt-cell[data-editing]')).toHaveCount(4)
      await page.mouse.click(...cell)
      await expect(page.locator('.ws-status')).toContainText('2컷')
      const painted = await pictures()
      expect(painted.map((picture, i) => picture === before[i])).toEqual([false, true, false])
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => documentHash(await doc())).toBe(grouped)

      await page.getByRole('button', { name: /^묶음 · 안 잠김$/ }).click()
      await expect.poll(async () => (await doc()).layers.filter(({ locked }) => locked).length).toBe(2)
      await page.mouse.click(...cell)
      await expect(page.locator('.ws-status')).toContainText('잠김')
      await page.keyboard.press('Meta+z')
      await rowMenu(page, '묶음', '묶음을 한 레이어로 합치기')
      await expect.poll(async () => (await doc()).layers.length).toBe(start.layers.length)
      expect((await doc()).groups).toBeUndefined()
      expect(await pictures()).toEqual(before)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W231: 레이어를 부품 서랍에 저장하고, 끌어 놓을 자리와 컷을 정해 넣고, 서랍에서 지워도 그림은 남는다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W231 부품')
  const { stage } = await oldPlan(fixture.library, assetId, { name: '공격', cuts: planCuts(3) })
  await stage.commitVersion('human')
  const doc = async (): Promise<PixelDocument> => (await stage.readDraft()).document as PixelDocument
  const start = await doc()
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^공격/)
      await expectMotion(page, '공격', 30_000)
      const row = page.locator('.ws-row[aria-selected="true"] .wt-row-name')
      await row.click({ button: 'right' })
      await page.getByRole('menu', { name: '레이어' }).getByRole('menuitem', { name: /^부품으로 저장/ }).click()
      await page.getByRole('textbox', { name: '부품 이름' }).fill('겉모습')
      await page.keyboard.press('Enter')
      await expect(page.locator('.ws-status')).toContainText('부품 서랍에 저장함')
      expect(documentHash(await doc())).toBe(documentHash(start))

      for (const n of [1, 2]) await page.locator('.wt-check input').nth(n).check()
      await page.locator('.wt-end').getByRole('button', { name: '부품 서랍', exact: true }).click()
      const drawer = page.getByRole('region', { name: '부품 서랍' })
      await expect(page.locator('.ed-ws-preview')).toHaveCount(0)
      await drawer.getByRole('button', { name: /^겉모습 / }).first().click()
      // It starts where it was; dragging, the arrows and the number beside it move it, and off the canvas it cannot go in.
      const across = page.getByRole('button', { name: '부품 가로 직접 적기' })
      const write = async (value: number) => {
        await page.getByRole('button', { name: '부품 끌기' }).focus()
        await across.click()
        await page.getByRole('spinbutton', { name: '부품 가로' }).fill(String(value))
        await page.keyboard.press('Enter')
      }
      const x = Number((await across.textContent())!.replace('가로', ''))
      const box = (await page.locator('.ed-hit').boundingBox())!
      const cell = box.width / start.width
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + cell * 2, box.y + box.height / 2, { steps: 3 })
      await page.mouse.up()
      await expect(across).toHaveText(`가로${x + 2}`)
      await drawer.getByRole('button', { name: '고른 컷 2' }).focus()
      await page.keyboard.press('ArrowLeft')
      await expect(across).toHaveText(`가로${x + 1}`)
      await write(-60)
      await expect(drawer.getByRole('button', { name: '2컷에 넣기' })).toBeDisabled()
      await expect(drawer.getByRole('alert')).toContainText('캔버스 밖')
      await write(x + 1)
      expect(documentHash(await doc())).toBe(documentHash(start))
      const put = drawer.getByRole('button', { name: '2컷에 넣기' })
      const pane = (await page.locator('.ws-canvas').boundingBox())!
      const edge = (await put.boundingBox())!
      expect(edge.y + edge.height).toBeLessThanOrEqual(pane.y + pane.height)
      await put.click()
      await expect.poll(async () => (await doc()).layers.length).toBe(start.layers.length + 1)
      const added = await doc()
      const layer = added.layers.at(-1) as { name: string; cels: Record<string, { x: number }> }
      expect(layer.name).toBe('겉모습')
      expect(Object.entries(layer.cels).map(([id, cel]) => [id, cel.x])).toEqual(start.frames.slice(1).map(({ id }) => [id, x + 1]))

      await page.locator('.wt-end').getByRole('button', { name: '부품 서랍', exact: true }).click()
      page.once('dialog', (ask) => void ask.accept())
      await drawer.getByRole('button', { name: '겉모습 지우기' }).click()
      await expect(drawer.getByRole('listitem')).toHaveCount(0)
      expect(documentHash(await doc())).toBe(documentHash(added))
      await page.keyboard.press('Escape')
      await expect(drawer).toHaveCount(0)
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => documentHash(await doc())).toBe(documentHash(start))
    })
  } finally {
    await fixture.dispose()
  }
})
