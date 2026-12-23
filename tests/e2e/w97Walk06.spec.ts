import { expect, test } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { openMotion, readMotion, settingsPath } from '../../src/core/stages/motions'
import { planKeys } from '../../src/shared/motionPlan'
import { tallCopy } from './w81AssetFixture'
import { openSheetSource } from './w82Tabs'
import { poseAndDraw } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

test('6. 걷기와 등불 휘두르기 만들기', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const { fixture, assetId, open } = await tallCopy('W97 걷기와 휘두르기')
  const bin = join(dirname(fixture.library.root), 'bin')
  const mock = join(bin, 'codex')
  const hold = join(bin, 'hold-motion')
  try {
    const script = await readFile(mock, 'utf8')
    await writeFile(mock, script.replace('#!/bin/sh\n', '#!/bin/sh\nwhile [ -f "$(dirname "$0")/hold-motion" ]; do sleep 0.05; done\n'))
    await open(async (page, app) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const shot = (name: string) => {
        const file = `06-${name}.png`
        const output = process.env.W97_WALK_SHOTS
        return page.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
      }
      const motionStore = async (name: string) => {
        const asset = await openAsset(fixture.library, assetId)
        return new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions[name])
      }
      const next = page.locator('.ws-next')
      const cuts = page.locator('.wt-cut')
      const menu = page.getByRole('menu', { name: '동작' })
      const openMenu = () => page.locator('.ws-crumb-menu').first().click()
      const source = (name: string | RegExp) => menu.getByRole('menuitemcheckbox', { name, exact: true })

      await test.step('「동작」 → 「자세 만들기」 → 「자세 정하고 그리기」 → 실행 목록', async () => {
        await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
        const tall = page.getByRole('row').filter({ has: button('톨') })
        await expect(tall.getByRole('cell', { name: '모두 확정 부위 1판', exact: true })).toBeVisible()
        await tall.getByRole('button', { name: '톨', exact: true }).click()
        await expect(next).toHaveText('자세 만들기', { timeout: 15_000 })
        await shot('01-walk-source')
        await next.click()
        const pose = page.locator('.motion-pose')
        await expect(pose).toContainText('걷기 / 자세')
        await pose.getByText('▶ 원래 속도').click()
        const draw = pose.getByRole('button', { name: /자세 정하고 그리기/ })
        await expect(draw).toBeEnabled({ timeout: 20_000 })
        await writeFile(hold, '')
        try {
          await draw.click()
          // 실행 목록: 에셋과 동작 이름, Esc 또는 바깥을 누르면 닫힘.
          const runs = page.locator('.top-runs > button')
          const active = page.getByRole('list', { name: '도는 실행' })
          await runs.click()
          await expect(active).toContainText('톨 · 걷기')
          const menuBox = (await active.boundingBox())!
          const runsBox = (await runs.boundingBox())!
          expect(menuBox.y).toBeGreaterThanOrEqual(runsBox.y + runsBox.height)
          await shot('04-walk-runs')
          await page.keyboard.press('Escape')
          await expect(active).toHaveCount(0)
        } finally {
          await rm(hold, { force: true })
        }
      })

      await test.step('6컷 받기 → 컷 줄의 자세 글과 시간 → 「걷기 확정」', async () => {
        const take = page.locator('.motion-compare').getByRole('button', { name: '6컷 받기' })
        await expect(take).toBeEnabled({ timeout: 90_000 })
        await shot('05-walk-compare')
        await take.click()
        await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
        await expect(cuts).toHaveCount(6)
        await expect(page.getByRole('textbox', { name: '3번 컷 자세 글', exact: true })).toBeVisible()
        await next.click()
        await expect(next).toHaveText('걷기 확정', { timeout: 60_000 })
        await shot('06-walk-drawn')
        await next.click()
        await expect(next).toHaveText('게임에 보내기')
        const walk = await motionStore('걷기')
        const planned = (await readMotion(walk)).aiPlan!.cuts
        expect((await walk.readVersion(1)).document.frames.map((frame) => frame.durationMs)).toEqual(planned.map((cut) => cut.durationMs))
        expect(JSON.parse(await readFile(join(walk.dir, 'plans', '1.json'), 'utf8')).cuts).toHaveLength(6)
      })

      await test.step('「새 동작 만들기」에서 「공격」, 잡는 팔 · 오른팔 → 휘두르기', async () => {
        await openMenu()
        const libraryMotion = source(/^(내 동작|다른 몸 틀) · /).filter({ visible: true }).first()
        await expect(libraryMotion).toBeEnabled()
        await libraryMotion.click()
        await openSheetSource(page)
        // 라이브러리 동작은 그 컷 그대로 만든다(예전 길).
        await expect(next).toHaveText(/ 만들기 · AI$/)
        await openMenu()
        await source('새 동작 · 공격').click()
        if (await next.innerText() !== '자세 만들기') {
          await openMenu()
          await menu.getByRole('menuitem', { name: '자세로 만들기', exact: true }).click()
        }
        await expect(next).toHaveText('자세 만들기')
        await openMenu()
        // 앱이 짐작한 팔이면 「(짐작)」이 붙어 있다.
        await source(/^잡는 팔 · 오른팔/).click()
        await openMenu()
        await expect(source('잡는 팔 · 오른팔')).toHaveAttribute('aria-checked', 'true')
        await expect.poll(async () => (await openAsset(fixture.library, assetId)).meta.heldArm).toBe('right')
        await shot('07-swing-arm')
        await page.keyboard.press('Escape')
        await poseAndDraw(page, '등불 휘두르기')
        const store = await motionStore('등불 휘두르기')
        await expect(cuts).toHaveCount((await store.readDraft()).document.frames.length)
        await shot('08-swing-cuts')
      })
    })
    await test.step('예전에 확정한 시트에 빈 자세 글이 있어도 검사에서 막지 않는다', async () => {
      const asset = await openAsset(fixture.library, assetId)
      const stageId = 'motion-' + asset.meta.motions['걷기']
      const walk = new StageStore<PixelDocument>(asset, stageId)
      const settings = await readMotion(walk)
      if (!settings.aiPlan) throw new Error('저장한 걷기 계획이 없습니다.')
      settings.aiPlan.cuts[1].poseText = ''
      settings.aiPlan.drawn = planKeys(settings.aiPlan.cuts, settings.request.loop)
      await writeFile(settingsPath(walk), JSON.stringify(settings))
      expect((await openMotion({ root: fixture.library.root, assetId, stageId })).confirmedSame).toBe(true)
      await open(async page => {
        await page.getByRole('row').getByRole('button', { name: '톨', exact: true }).click()
        await page.locator('.ws-map .ws-tab[data-tab="' + stageId + '"]').click()
        await expect(page.getByRole('textbox', { name: '2번 컷 자세 글', exact: true })).toHaveValue('')
        await page.locator('.ws-checks-btn').click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        await expect(checks).toBeVisible()
        await expect(checks.getByText('자세 글 없음', { exact: true })).toHaveCount(0)
      })
    })
  } finally {
    await fixture.dispose()
  }
})
