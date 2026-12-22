import { expect, test } from '@playwright/test'
import { tallCopy } from './w81AssetFixture'
import { currentStage, openStage } from './w82Tabs'
import { StageStore, documentHash } from '../../src/core/stage'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { jointSnapshot } from '../../src/core/methods/pixel/rigOverlay'
import { join } from 'node:path'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

test('W82 I6 관절과 부위 고르기 · 울타리 충돌과 자르기', async () => {
  const { fixture, assetId, open } = await tallCopy('W82 I6')
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '06-parts')
      const hash = async () => documentHash((await stage.readDraft()).document)
      const shot = async (name: string, below: 'timeline' | 'parts' | 'none' = 'none') => {
        const timeline = page.locator('.ws-timeline')
        await expect(timeline, name).toHaveCount(below === 'none' ? 0 : 1)
        if (below === 'parts') await expect(timeline.getByRole('group', { name: '부위 품질 검사' })).toBeVisible()
        expect(await page.locator('.ws-bar-tools, .ws-palette, .ws-tools').evaluateAll(nodes =>
          nodes.filter(n => n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth).map(n => n.className))).toEqual([])
        if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, name + '.png') })
      }
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      // W125: with no motion yet the character opens on the motions to start from; the picture and its part tools are in 부위.
      await expect(page.getByRole('region', { name: '내 동작', exact: true })).toBeVisible()
      await expect(page.getByRole('textbox', { name: '동작 이름', exact: true })).toBeVisible()
      await shot('NewMotion')
      await openStage(page, /^부위$/)
      await expect(currentStage(page)).toHaveText('부위')
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      const toolbar = page.getByRole('toolbar', { name: '그림 도구' })
      await toolbar.getByRole('button', { name: '부위 경계', exact: true }).click()
      await expect(page.locator('.wa-body-lines')).toHaveCount(0)
      const split = page.getByRole('button', { name: '도는 점 나누기', exact: true })
      await expect(split).toBeVisible()
      await split.click()
      const merge = page.getByRole('button', { name: '도는 점 합치기', exact: true })
      await expect(merge).toBeVisible()
      const anchor = page.getByRole('navigation', { name: '도구', exact: true }).getByRole('button', { name: '붙는 점', exact: true })
      await anchor.click()
      await expect(anchor).toHaveAttribute('aria-pressed', 'true')
      await merge.click()
      await openStage(page, /^관절/)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await expect(page.locator('.ed-point').first()).toBeVisible()
      await button('보기').click()
      await expect(button('보기')).toHaveAttribute('aria-expanded', 'true')
      await page.getByRole('menu', { name: '보기' }).getByRole('menuitem', { name: '화면에 맞추기', exact: true }).click()
      const picked = page.locator('.wa-pick-row[data-picked=true] b')
      const pickedJoint = page.locator('.ws-timeline .ws-row[aria-selected="true"]').getByRole('rowheader').locator('.wt-row-name')
      const point = await page.locator('.ed-point').first().boundingBox()
      await page.mouse.click(point!.x + point!.width / 2, point!.y + point!.height / 2)
      await shot('JointPick', 'timeline')
      await expect(pickedJoint).toHaveText('오른 고관절')
      const foot = await page.locator('.ed-point').evaluateAll(nodes =>
        nodes.map(n => n.getBoundingClientRect()).sort((a, b) => b.y - a.y)[0])
      await page.mouse.click(foot.x + foot.width / 2, foot.y + foot.height / 2)
      await expect(pickedJoint).toHaveText('오른발 끝')
      await page.getByRole('group', { name: '관절과 부위' }).getByRole('button', { name: '부위', exact: true }).click()
      const pivots = button('붙는 점 보기')
      await expect(pivots).toHaveAttribute('aria-pressed', 'true')
      await pivots.click()
      await expect(pivots).toHaveAttribute('aria-pressed', 'false')
      await pivots.click()
      await expect(pivots).toHaveAttribute('aria-pressed', 'true')
      const canvas = page.locator('.ws-canvas-area canvas').first()
      await expect(page.locator('.wa-picks strong').first()).toContainText('부위')
      const box = (await canvas.boundingBox())!
      const x = (v: number) => box.x + (v + .5) * box.width / 64
      const y = (v: number) => box.y + (v + .5) * box.height / 64
      await page.mouse.click(x(27), y(19))
      await shot('PartPick')
      await expect(picked).toHaveText('머리')
      const before = await hash()
      for (const kind of ['원통', '원']) {
        await button('울타리 ' + kind).click()
        await page.mouse.move(x(23), y(15))
        await page.mouse.down()
        await page.mouse.move(x(32), y(24))
        await page.mouse.up()
        await expect(page.locator('.ed-guide-handle').first()).toBeVisible()
        await button('마지막 울타리 지우기').click()
        await expect(page.locator('.ed-guide-handle')).toHaveCount(0)
      }
      // At 24×, rounding the diagonal thickness handle to half cells misses its centre.
      const zoomBy = async (amount: number) => canvas.evaluate((node, n) => {
        for (let i = 0; i < Math.abs(n); i++) node.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, ctrlKey: true, deltaY: -Math.sign(n)
        }))
      }, amount)
      await button('울타리 원통').click()
      const overlay = page.locator('.ed-guide-overlay')
      const normal = Number(await overlay.getAttribute('width'))
      const steps = 24 - normal / 64
      await zoomBy(steps)
      await expect(overlay).toHaveAttribute('width', String(64 * 24))
      const big = (await overlay.boundingBox())!
      const area = (await page.locator('.ws-canvas-area').boundingBox())!
      const cx = big.x + (Math.floor((area.x + area.width / 2 - big.x) / 24) + .5) * 24
      const cy = big.y + (Math.floor((area.y + area.height / 2 - big.y) / 24) + .5) * 24
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      await page.mouse.move(cx + 24, cy + 24)
      await page.mouse.up()
      const path = page.locator('.ed-guide-line path').first()
      const beforeDrag = await path.getAttribute('d')
      const handle = (await page.locator('.ed-guide-handle').last().boundingBox())!
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
      await page.mouse.down()
      await page.mouse.move(handle.x - 24, handle.y + 24)
      await page.mouse.up()
      await expect(path).not.toHaveAttribute('d', beforeDrag!)
      await expect(page.locator('.ed-guide-line')).toHaveCount(1)
      await button('마지막 울타리 지우기').click()
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      await page.mouse.move(cx + 12, cy + 48)
      await page.mouse.up()
      const thickness = page.locator('.ed-guide-handle').last()
      const outline = await path.getAttribute('d')
      const knob = (await thickness.boundingBox())!
      await page.mouse.click(knob.x + knob.width / 2, knob.y + knob.height / 2)
      await expect(path).toHaveAttribute('d', outline!)
      await expect(page.locator('.ed-guide-line')).toHaveCount(1)
      await button('마지막 울타리 지우기').click()
      await zoomBy(-steps)
      await expect(overlay).toHaveAttribute('width', String(normal))
      await button('울타리 사각형').click()
      await page.mouse.move(x(23), y(15))
      await page.mouse.down()
      await page.mouse.move(x(32), y(24))
      await page.mouse.up()
      await shot('PartFence')
      await page.locator('.ws-next').click()
      await expect(page.locator('.ed-msg-refused')).toContainText(/머리 · (다른 부위와 경계|손으로 고친)/)
      await shot('FenceConflict')
      expect(await hash()).toBe(before)
      await button('울타리 닫기').click()
      await page.locator('.wa-pick-group', { hasText: '몸통' }).click()
      await expect(picked).toHaveText('골반')
      await button('울타리 사각형').click()
      await button('가려진 픽셀까지').click()
      await page.mouse.move(x(21), y(38))
      await page.mouse.down()
      await page.mouse.move(x(27), y(43))
      await page.mouse.up()
      await page.locator('.ws-next').click()
      await expect.poll(hash).not.toEqual(before)
      await shot('FenceApplied')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(hash).toEqual(before)
      await page.locator('.wa-pick-group', { hasText: '머리' }).click()
      await button('머리 · 보임').click()
      const arm = page.locator('.wa-pick-group', { hasText: '오른팔' })
      await arm.click()
      await page.locator('.wa-pick-row b', { hasText: '오른 아래팔' }).click()
      // (30,41) has the right hand over the forearm. With the hand hidden, the visible cell already belongs to the target.
      await button('오른 손 · 보임').click()
      await button('부위 칠하기').click()
      await page.mouse.click(x(30), y(41))
      await expect(page.locator('.ws-note')).toContainText('옮길 픽셀 없음')
      expect(await hash()).toBe(before)
      await button('오른 손 · 숨김').click()
      await button('울타리 원').click()
      await page.mouse.click(x(27), y(34))
      await arm.click()
      await expect(arm).toHaveAttribute('aria-expanded', 'false')
      await page.locator('.wa-pick-group', { hasText: '머리' }).click()
      await button('머리 · 숨김').click()
      await expect(page.locator('.wa-picks footer')).toContainText('자를 부위 · 오른 아래팔')
      await button('머리 · 보임').click()
      await arm.click()
      await expect(picked).toHaveText('오른 아래팔')
      await expect(page.locator('.ed-guide-handle').first()).toBeVisible()
      await button('울타리 닫기').click()
      await button('부위로').click()
      await expect(currentStage(page)).toHaveText('부위')
      const body = toolbar.getByRole('button', { name: '부위 경계', exact: true })
      if (await body.getAttribute('aria-pressed') === 'false') await body.click()
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      await expect(page.locator('.ws-info')).toContainText('지금 부위: 오른 아래팔')
      await shot('Pose', 'parts')
      await button('도는 점 나누기').click()
      await expect(button('도는 점 합치기')).toBeVisible()
      const pose = (await canvas.boundingBox())!
      await page.mouse.click(pose.x + 27.5 * pose.width / 64, pose.y + 19.5 * pose.height / 64)
      await expect(page.locator('.ws-info')).not.toContainText('지금 부위: 머리')
      await button('숨긴 부위 모두 보이기').click()
      await expect(button('숨긴 부위 모두 보이기')).toBeDisabled()
      await page.mouse.click(pose.x + 27.5 * pose.width / 64, pose.y + 19.5 * pose.height / 64)
      await expect(page.locator('.ws-info')).toContainText('지금 부위: 머리')
      await page.keyboard.press('m')
      await expect(button('사각형 선택')).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.move(pose.x + 27.5 * pose.width / 64, pose.y + 19.5 * pose.height / 64)
      await page.mouse.down()
      await page.mouse.move(pose.x + 30.5 * pose.width / 64, pose.y + 23.5 * pose.height / 64)
      await page.mouse.up()
      await expect(page.locator('.ed-sel')).toBeVisible()
      await shot('PoseSelect', 'parts')
      await page.keyboard.press('Escape')
      await page.keyboard.press('b')
      await expect(button('연필')).toHaveAttribute('aria-pressed', 'true')
      await button('지우개').click()
      await expect(button('지우개')).toHaveAttribute('aria-pressed', 'true')
      await shot('PosePaint', 'parts')

      await openStage(page, /^관절/)
      await expect(page.locator('.ed-point').first()).toBeVisible()
      const joints = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '05-joints')
      const readJoints = async () => jointSnapshot((await joints.readDraft()).document)!
      const original = await readJoints()
      const rightHip = (rig: typeof original) => rig.bones.find(({ id }) => id === 'leg_r_up')!.pivot
      const toe = original.tips.foot_r
      const onPicture = async ({ x, y }: { x: number; y: number }) => {
        const bounds = (await page.locator('.ed-hit').boundingBox())!
        return { x: bounds.x + (x + .5) * bounds.width / original.width, y: bounds.y + (y + .5) * bounds.height / original.height }
      }
      const start = await onPicture(rightHip(original))
      const end = await onPicture(toe)
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps: 3 })
      await page.mouse.up()
      await expect.poll(async () => rightHip(await readJoints())).toEqual(toe)
      await expect(pickedJoint).toHaveText('오른 고관절')
      const moved = page.locator('.ed-point-strong')
      await expect.poll(async () => {
        const dot = await moved.boundingBox()
        if (!dot) return Infinity
        const target = await onPicture(toe)
        return Math.hypot(dot.x + dot.width / 2 - target.x, dot.y + dot.height / 2 - target.y)
      }).toBeLessThan(1)
      // The moved hip and the toe now overlap. Clicking their cell keeps the selected hip.
      const target = await onPicture(toe)
      await page.mouse.click(target.x, target.y)
      await expect(pickedJoint).toHaveText('오른 고관절')
    })
  } finally {
    await fixture.dispose()
  }
})
