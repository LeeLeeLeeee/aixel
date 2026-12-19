import { expect, test, type Page } from '@playwright/test'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { quarterBiped } from '../fixtures/quarterBiped'
import { toStageScreen } from './stageScreen'
import { button } from './w74LnFixture'
import { tallCopy } from './w81AssetFixture'
import { currentStage, expectMotion, expectNewMotion, openStage } from './w82Tabs'

const python = process.env.AIXEL_TEST_PYTHON
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(homedir(), 'agent-lab/_lead/w97/walk-shots', '05-' + name + '.png'), scale: 'css', animations: 'disabled' })

test('W97 05 관절·부위 고치기와 자세 확정', async () => {
  test.skip(!python, '관절과 부위 계산에 Python 필요')
  test.setTimeout(180_000)
  const { fixture, assetId, open } = await tallCopy('W97 05 관절·부위')
  try {
    const { assetId: quarterId, addLateDirections, confirmNe } = await quarterBiped(fixture.library, python!, { late: true, ne: false })
    const asset = await openAsset(fixture.library, assetId)
    const target = { root: fixture.library.root, assetId, taskId: 'pose' } as const
    const options = { pythonPath: python }
    await preparePose(target, { kind: 'model' }, options)
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, options)
    const recut = (await readCharacterTasks(target)).pose?.recut
    if (recut) await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: recut.sourceHash } }, options)
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const version = async (stage: StageStore<PixelDocument>) => (await stage.latestVersion())?.version ?? 0
    const hash = async (stage: StageStore<PixelDocument>) => documentHash(
      (await stage.hasDraft() ? await stage.readDraft() : (await stage.latestVersion())!).document
    )
    await open(async (page) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      const control = (name: string | RegExp) => button(page, name)
      const picked = page.locator('.wa-pick-row[data-picked=true] b')
      const part = page.locator('.wa-pick-row b').filter({ hasText: /^오른 아래팔$/ })
      const previousParts = await version(parts)

      await test.step('「관절·부위」 → 「편집기에서 관절·부위 고치기」', async () => {
        await control('톨').first().click()
        await expect(page.locator('.ws-tabs')).toBeVisible()
        await openStage(page, /^관절/)
        await control('보기').click()
        await page.getByRole('menu', { name: '보기' }).getByText('화면에 맞추기', { exact: true }).click()
        const elbow = page.getByRole('rowheader', { name: '오른 팔꿈치', exact: true })
        await elbow.getByRole('button', { name: '오른 팔꿈치', exact: true }).click()
        await expect(page.locator('.ed-point-strong')).toBeVisible()
        const original = await hash(joints)
        const point = (await page.locator('.ed-point-strong').boundingBox())!
        const cell = Number((await page.locator('.ws-info').innerText()).match(/(\d+)배/)?.[1] ?? 1)
        const x = point.x + point.width / 2
        const y = point.y + point.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + cell, y, { steps: 3 })
        await page.mouse.up()
        await expect.poll(() => hash(joints)).not.toBe(original)
        await expect(page.locator('.ws-timeline .ws-row[aria-selected=true]').getByRole('rowheader')).toContainText('오른 팔꿈치')
        await control(/^되돌리기/).last().click()
        await expect.poll(() => hash(joints)).toBe(original)
        await control('부위').click()
        const canvas = (await page.locator('.ws-canvas-area canvas').first().boundingBox())!
        const xAt = (cell: number) => canvas.x + (cell + .5) * canvas.width / 64
        const yAt = (cell: number) => canvas.y + (cell + .5) * canvas.height / 64
        await page.mouse.click(xAt(27), yAt(19))
        await expect(picked).toHaveText('머리')
        const uncut = await hash(parts)
        await control('울타리 사각형').click()
        await page.mouse.move(xAt(23), yAt(15))
        await page.mouse.down()
        await page.mouse.move(xAt(32), yAt(24))
        await page.mouse.up()
        await page.locator('.ws-next').click()
        await expect(page.locator('.ed-msg-refused')).toContainText(/머리 · (다른 부위와 경계|손으로 고친)/)
        expect(await hash(parts)).toBe(uncut)
        await shot(page, '01-부위-울타리-충돌')
        await control('울타리 닫기').click()
      })

      await test.step('「편집기로 · 가려진 픽셀 칠하기」 또는 「가려진 픽셀 다시 받기…」', async () => {
        const arm = page.locator('.wa-pick-group', { hasText: '오른팔' })
        if (await arm.getAttribute('aria-expanded') === 'false') await arm.click()
        await part.click()
        await expect(picked).toHaveText('오른 아래팔')
        await expect(control('자세 확인으로')).toBeEnabled()
        await control('자세 확인으로').click()
        await expect(currentStage(page)).toHaveText('자세')
        await control('보기').click()
        await page.getByRole('menuitemcheckbox', { name: '가려진 곳 보기', exact: true }).click()
        await expect(control('연필')).toBeVisible()
        await control('연필').click()
        await expect(control('연필')).toHaveAttribute('aria-pressed', 'true')
        await expect(page.locator('.ws-info')).toContainText(/오른 아래팔 · 보이는 픽셀 \d+ · 가려진 픽셀 \d+/)
        const canvas = (await page.locator('.ws-canvas-area canvas').first().boundingBox())!
        const previous = await hash(parts)
        await page.mouse.click(canvas.x + canvas.width * 30.5 / 64, canvas.y + canvas.height * 41.5 / 64)
        await expect.poll(() => hash(parts)).not.toBe(previous)
        await shot(page, '02-가려진-픽셀')
      })

      await test.step('「자세 확인」 → 「자세 확정」', async () => {
        const confirm = page.locator('.ws-next')
        await expect(confirm).toHaveText('자세 확정', { timeout: 30_000 })
        await control(/부위 펼쳐 보기/).click()
        await expect(page.locator('.ed-rig-layers.is-expanded')).toBeVisible()
        await control(/부위 펼쳐 보기/).click()
        await expect(confirm).toHaveAttribute('title', '확정을 막는 검사 문제를 고쳐 주세요.')
        await control(/^막힘 \d+.*알림/).click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        await expect(checks.getByRole('button', { name: '다시 검사', exact: true })).toBeEnabled()
        await checks.getByRole('button', { name: '다시 검사', exact: true }).click()
        await checks.getByRole('button', { name: '닫기', exact: true }).click()
        await expect.poll(async () => (await readCharacterTasks(target)).tasks.find(({ id }) => id === 'pose')?.confirmWhy,
          { timeout: 20_000 }).toBeNull()
        if (!(await confirm.isEnabled())) {
          await control('라이브러리').click()
          await control('톨').first().click()
          await expect(page.locator('.ws-tabs')).toBeVisible()
          await openStage(page, /^자세$/)
        }
        await expect(confirm).toBeEnabled()
        const painted = await hash(parts)
        await confirm.click()
        await expect.poll(() => version(parts), { timeout: 30_000 }).toBe(previousParts + 1)
        const saved = (await parts.latestVersion())!
        expect(documentHash(saved.document)).toBe(painted)
        const savedJoints = (await joints.latestVersion())!
        const savedModel = (await model.latestVersion())!
        expect(saved.inputs.find(({ stageId }) => stageId === '05-joints')?.version).toBe(savedJoints.version)
        expect(savedJoints.inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)?.version).toBe(savedModel.version)
        await expect(page.locator('.ws-state')).toContainText('자세 확정')
        await shot(page, '03-자세-확정')
      })

    })

    await test.step('「방향 그림」, 동작 화면의 「방향」', async () => {
      await open(async (page) => {
        await button(page, '쿼터 두발').first().click()
        await openStage(page, /^새 동작 만들기/)
        await expectNewMotion(page)
        await button(page, '✓자동 정리').click()
        const build = button(page, '걷기 만들기')
        await expect(build).toBeEnabled()
        await build.click()
        await expectMotion(page, '걷기', 120_000)
      })

      // Extra direction art and its cut are prepared as in the shared quarter-view fixture.
      await addLateDirections()
      await confirmNe()
      const quarter = await openAsset(fixture.library, quarterId)
      const ne = new StageStore<PixelDocument>(quarter, '08-parts-ne')
      expect(await ne.latestVersion()).not.toBeNull()
      await open(async (page) => {
        await page.setViewportSize({ width: 1440, height: 900 })
        await button(page, '쿼터 두발').first().click()
        await toStageScreen(page, '방향')
        await expect(page.getByText('오른쪽 위', { exact: true }).first()).toBeVisible()
        await button(page, '라이브러리').click()
        await button(page, '쿼터 두발').first().click()
        const tabs = page.locator('.ws-tabs')
        const motions = button(page, '동작').first()
        await expect(tabs.or(motions).first()).toBeVisible()
        if (!(await tabs.isVisible())) await motions.click()
        await openStage(page, /^걷기$/)
        await expectMotion(page, '걷기')
        const direction = page.locator('.ws-crumb-menu').nth(1)
        await direction.click()
        const menu = page.getByRole('menu', { name: '방향', exact: true })
        await expect(menu.getByRole('menuitemcheckbox', { name: '왼쪽 위', exact: true })).toHaveAttribute('title', '부위 확정 먼저')
        const ready = menu.getByRole('menuitemcheckbox', { name: '오른쪽 위 이어서 만들기', exact: true })
        await expect(ready).toBeEnabled()
        await shot(page, '04-동작의-방향')
        await ready.click()
        await expectNewMotion(page)
        await expect(direction).toContainText('오른쪽 위')
        await expect(button(page, '걷기 이어서 만들기')).toBeEnabled()
      })
    })

  } finally {
    await fixture.dispose()
  }
})
