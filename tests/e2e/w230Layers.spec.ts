import { expect, test, type Locator, type Page } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { documentHash } from '../../src/core/stage'
import { poseSession } from '../../src/core/stages/motionPose'
import { readPolish, recordPolish, savePolish } from '../../src/core/stages/motionPolishState'
import { motionContext, motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { prepareMotionRun } from '../../src/core/stages/motionRuns'
import { EditorSession } from '../../src/main/editorService'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { registerByParts } from '../fixtures/partsPick'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, openStage } from './w82Tabs'

requirePrereqs('python', 'onboarding')

const command = (page: Page, name: string) => page.locator('.wt-end').getByRole('button', { name, exact: true })
/** A command of the chosen layer's row menu. */
const inMenu = async (page: Page, name: string, use: (item: Locator) => Promise<void>): Promise<void> => {
  await page.locator('.ws-row[aria-selected="true"] .wt-row-name').click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '레이어' })
  await use(menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }))
  if (await menu.isVisible()) await page.keyboard.press('Escape')
}
const off = (item: Locator) => expect(item).toBeDisabled()
const press = (item: Locator) => item.click()
const region = (page: Page, name: string) => page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name })

test('W230: 고른 모양을 새 레이어로 떼어 고치고, 이 레이어만 보고, 잠그고, 합친 뒤 되돌린다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W230 레이어')
  const { stage } = await oldPlan(fixture.library, assetId, { name: '공격', cuts: planCuts(3) })
  await stage.commitVersion('human')
  const asset = await openAsset(fixture.library, assetId)
  const doc = async (): Promise<PixelDocument> => (await stage.readDraft()).document as PixelDocument
  const pictures = async (): Promise<string[]> => {
    const now = await doc()
    return Promise.all(now.frames.map(async ({ id }) => Buffer.from((await renderFrame(now, asset, id, PREVIEW_KINDS)).data).toString('base64')))
  }
  const layerCount = async (): Promise<number> => (await doc()).layers.length
  const before = await pictures()
  const first = await layerCount()
  // Where the first cut has pixels: the shape is drawn round its middle.
  const start = await doc()
  const cut = await renderFrame(start, asset, start.frames[0].id, PREVIEW_KINDS)
  const solid = Array.from({ length: cut.width * cut.height }, (_, i) => i).filter((i) => cut.data[i * 4 + 3] > 0)
  const middle = solid[Math.floor(solid.length / 2)]
  const [mx, my] = [middle % cut.width, Math.floor(middle / cut.width)]
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^공격/)
      await expectMotion(page, '공격', 30_000)
      const at = async (x: number, y: number): Promise<[number, number]> => {
        const box = (await page.locator('.ed-hit').boundingBox())!
        return [box.x + (x + 0.5) * box.width / cut.width, box.y + (y + 0.5) * box.height / cut.height]
      }
      const lasso = async (points: [number, number][]): Promise<void> => {
        await page.mouse.move(...await at(...points[0]))
        await page.mouse.down()
        for (const point of points.slice(1)) await page.mouse.move(...await at(...point), { steps: 4 })
        await page.mouse.up()
      }
      await inMenu(page, '아래와 합치기', off)
      await page.keyboard.press('l')
      await lasso([[mx, my - 4], [mx + 4, my], [mx, my + 4], [mx - 4, my]])
      await expect(page.locator('.ed-sel path')).toHaveCount(2)
      const shape = await page.locator('.ed-sel-dash').getAttribute('d')
      await page.keyboard.down('Shift')
      await lasso([[mx, my + 3], [mx + 3, my + 6], [mx, my + 9], [mx - 3, my + 6]])
      await page.keyboard.up('Shift')
      const wider = await page.locator('.ed-sel-dash').getAttribute('d')
      expect(wider).not.toBe(shape)

      await region(page, '새 레이어로 떼기').click()
      await expect.poll(layerCount).toBe(first + 1)
      expect(await pictures()).toEqual(before)
      // Its name is typed on its row at once, and goes back with the split in one undo.
      const naming = page.getByRole('textbox', { name: '새 레이어 이름' })
      await expect(naming).toBeFocused()
      await naming.fill('목도리')
      await naming.press('Enter')
      await expect(page.locator('.wt-row-name').first()).toHaveText('목도리')
      await expect(naming).toHaveCount(0)
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => documentHash(await doc())).toBe(documentHash(start))
      await page.keyboard.press('Meta+Shift+z')
      await expect.poll(layerCount).toBe(first + 1)
      await expect(page.locator('.wt-row-name').first()).toHaveText('목도리')
      await page.locator('.wt-row-name').first().click()
      const split = documentHash(await doc())

      await command(page, '이 레이어만 보기').click()
      await expect(command(page, '이 레이어만 보기')).toHaveAttribute('aria-pressed', 'true')
      expect(documentHash(await doc())).toBe(split)
      await command(page, '이 레이어만 보기').click()

      // The lock is saved, and every way to change the layer says why it is off.
      await page.getByRole('button', { name: /목도리 · 안 잠김$/ }).click()
      await expect(page.getByRole('button', { name: /목도리 · 잠김$/ })).toBeVisible()
      await expect(region(page, '지우기').first()).toBeDisabled()
      await expect(region(page, '지우기').first()).toHaveAttribute('title', '레이어 잠김 · 잠금 풀기 먼저')
      await inMenu(page, '레이어 지우기', off)
      await inMenu(page, '아래와 합치기', off)
      await page.keyboard.press('Delete')
      await expect(page.locator('.ws-status')).toContainText('잠김')
      expect(await pictures()).toEqual(before)
      await page.getByRole('button', { name: /목도리 · 잠김$/ }).click()

      await inMenu(page, '아래와 합치기', press)
      await expect.poll(layerCount).toBe(first)
      expect(await pictures()).toEqual(before)
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => documentHash(await doc())).toBe(split)
      await page.keyboard.press('Meta+Shift+z')
      await expect.poll(layerCount).toBe(first)
      expect(await pictures()).toEqual(before)

      // The same commands in words on the row; an off one says why.
      await page.locator('.wt-row-name').first().click({ button: 'right' })
      const menu = page.getByRole('menu', { name: '레이어' })
      for (const name of ['이 레이어만 보기', '레이어 복사', '아래와 합치기', '보이는 것 모두 합치기', '레이어 지우기']) await expect(menu.getByText(name, { exact: true })).toBeVisible()
      await expect(menu.getByRole('menuitem', { name: /아래와 합치기/ })).toContainText('아래 레이어 없음')
      await menu.getByRole('menuitem', { name: '레이어 복사' }).click()
      await expect(naming).toBeFocused()
      await page.keyboard.press('Meta+z')
      await expect.poll(layerCount).toBe(first)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W230: 부위별로 다듬는 동작에서 떼고 합쳐도 부위와 검사가 그대로고, 떼어 둔 채로는 AI를 시작하지 않는다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W230 다듬기')
  try {
    const input = { root: fixture.library.root, assetId }
    const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }
    const { view } = await poseSession(input, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    await registerByParts(input, view!.id, options)
    const target = { ...input, stageId: motionStageId((await openAsset(fixture.library, assetId)).meta.motions['걷기']) }
    const { stage, asset } = await motionContext(target)
    const cuts = (await readMotion(stage)).model!.cutIds
    const polish = async (overwriteHand?: true) => prepareMotionRun({ target, task: { kind: 'stage', polish: { cuts, overwriteHand } },
      seenDraftHash: await stage.hasDraft() ? documentHash((await stage.readDraft()).document) : null,
      worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } } }, options)
    const plan = (await polish()).polish!
    await savePolish(stage, recordPolish(null, plan, cuts, plan.raw, plan.shaded, 'codex'))
    const doc = async () => (await stage.readDraft()).document as PixelDocument
    const ids = async () => (await doc()).layers.map(({ id }) => id)
    const pictures = async () => {
      const now = await doc()
      return Promise.all(now.frames.map(async ({ id }) => Buffer.from((await renderFrame(now, asset, id, PREVIEW_KINDS)).data).toString('base64')))
    }
    const checks = async () => (await openMotion(target)).polish!.frames.map(({ received, stale, checks, notices }) => ({ received, stale, checks, notices }))
    const [parts, before, checked] = [await ids(), await pictures(), await checks()]
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-crumb-menu').first().click()
      await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: '걷기', exact: true }).click()
      await page.getByRole('button', { name: '직접 손질' }).click({ timeout: 30_000 })
      const box = (await page.locator('.ed-hit').boundingBox())!
      const at = (x: number, y: number): [number, number] => [box.x + box.width * x, box.y + box.height * y]
      await page.keyboard.press('v')
      await page.mouse.click(...at(0.5, 0.6))
      await expect(page.locator('.ws-note')).toContainText('레이어 고름')
      await page.keyboard.press('m')
      await page.mouse.move(...at(0.3, 0.5))
      await page.mouse.down()
      await page.mouse.move(...at(0.7, 0.62), { steps: 5 })
      await page.mouse.up()
      await region(page, '새 레이어로 떼기').click()
      await page.getByRole('textbox', { name: '새 레이어 이름' }).press('Enter')
      await expect.poll(async () => (await ids()).length).toBe(parts.length + 1)
      expect(await pictures()).toEqual(before)
      expect(await checks()).toEqual(checked)
      await expect(polish(true)).rejects.toThrow('부위가 아닌 「')

      await inMenu(page, '아래와 합치기', press)
      await expect.poll(ids).toEqual(parts)
      expect(await pictures()).toEqual(before)
      expect(await checks()).toEqual(checked)
      expect((await readPolish(stage))!.received).toHaveProperty(cuts[0])
      expect((await polish(true)).polish!.cuts).toHaveLength(cuts.length)
    })
    // W231: parts in a group are polished as before and stay in it; a locked group is refused before the AI starts.
    const session = await EditorSession.open(input.root, assetId, target.stageId)
    try {
      const layer = (await session.view()).layers.find(({ groupDownWhy }) => groupDownWhy === null)!
      await session.act({ type: 'groupDown', layerId: layer.id })
      expect(await pictures()).toEqual(before)
      const again = (await polish(true)).polish!
      await savePolish(stage, recordPolish(await readPolish(stage), again, cuts, again.raw, again.shaded, 'codex'))
      expect(await ids()).toEqual(parts)
      const [group] = (await doc()).groups!
      await session.act({ type: 'setGroupLocked', groupId: group.id, locked: true })
      await expect(polish(true)).rejects.toThrow('레이어 잠김')
    } finally { session.close() }
  } finally {
    await fixture.dispose()
  }
})
