import { expect, test } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { readMotion } from '../../src/core/stages/motions'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, expectNewMotion } from './w82Tabs'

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

      await test.step('「동작」 → 「첫 동작 만들기」 → 「기본 동작」', async () => {
        await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
        const tall = page.getByRole('row').filter({ has: button('톨') })
        await expect(tall.getByRole('cell', { name: '모두 확정 부위 1판', exact: true })).toBeVisible()
        await tall.getByRole('button', { name: '톨', exact: true }).click()
        await expectNewMotion(page, 15_000)
        await expect(page.locator('.ws-state')).toContainText('기본 동작')
        const count = page.getByRole('combobox', { name: '컷 수' })
        await count.selectOption({ label: '4컷' })
        await expect(cuts).toHaveCount(4)
        await button('기본값').click()
        await expect(cuts).toHaveCount(6)
        await expect(page.locator('.ms-guide-canvas')).toBeVisible()
        await shot('01-walk-source')
      })

      await test.step('「이 컷만 시험」 → 「동작 만들기」', async () => {
        await cuts.nth(1).click()
        await button('이 컷만 시험').click()
        await expect(cuts.nth(1)).toHaveAttribute('title', '시험함', { timeout: 60_000 })
        await expect(page.locator('.ms-tried img')).toBeVisible()
        await shot('02-walk-trial')
        await writeFile(hold, '')
        try {
          await button('걷기 만들기').click()
          await expect(next).toHaveText('그만두기')
          const name = page.getByRole('textbox', { name: '만들 동작 이름' })
          await expect(name).toHaveValue('걷기')
          await expect(name).toHaveAttribute('readonly', '')
          const runs = page.locator('.top-runs button')
          const active = page.getByRole('list', { name: '도는 실행' })
          await runs.click()
          await expect(active).toContainText('톨 · 걷기')
          const menuBox = (await active.boundingBox())!
          const nextBox = (await next.boundingBox())!
          expect(menuBox.y).toBeGreaterThanOrEqual(nextBox.y + nextBox.height)
          await shot('02-walk-runs')
          await page.keyboard.press('Escape')
          await expect(active).toHaveCount(0)
          await runs.click()
          await expect(active).toBeVisible()
          await page.locator('.ws-state').click()
          await expect(active).toHaveCount(0)
        } finally {
          await rm(hold, { force: true })
        }
        await expectMotion(page, '걷기', 90_000)
        await expect(cuts).toHaveCount(6)
        await expect(next).toHaveText(/검토 요청/)
        await next.click()
        await expect(next).toHaveText('걷기 확정', { timeout: 60_000 })
        await next.click()
        await expect(next).toHaveText('게임에 보내기')
        const walk = await motionStore('걷기')
        const confirmed = await walk.readVersion(1)
        expect(confirmed.document.frames).toHaveLength(6)
        expect((await readMotion(walk)).request).toMatchObject({ name: '걷기', frameCount: 6 })
      })

      await test.step('「새 동작 만들기」에서 「내 동작」, 「다른 몸 틀」 또는 「만들다 멈춘 동작」', async () => {
        await openMenu()
        const libraryMotion = source(/^(내 동작|다른 몸 틀) · /).filter({ visible: true }).first()
        await expect(libraryMotion).toBeEnabled()
        await libraryMotion.click()
        await expect(page.getByRole('combobox', { name: '보폭' })).toBeDisabled()
        await openMenu()
        await source('새 동작 · 공격').click()
        await page.getByRole('textbox', { name: '만들 동작 이름' }).fill('등불 휘두르기')
        await expect(next).toHaveText('등불 휘두르기 만들기')
        await expect(cuts).toHaveCount(4)
        await openMenu()
        await source('잡는 팔 · 오른팔').click()
        await openMenu()
        await expect(source('잡는 팔 · 오른팔')).toHaveAttribute('aria-checked', 'true')
        await expect.poll(async () => (await openAsset(fixture.library, assetId)).meta.heldArm).toBe('right')
        await shot('03-swing-arm')
        await page.keyboard.press('Escape')
        await shot('03-swing-source')
      })

      await test.step('「동작 만들기」 → 「그만두기」, 「받기」 또는 「이어서 만들기」', async () => {
        await writeFile(hold, '')
        try {
          await button('등불 휘두르기 만들기').click()
          await expect(next).toHaveText('그만두기')
          await shot('04-swing-running')
        } finally {
          await rm(hold, { force: true })
        }
        await expectMotion(page, '등불 휘두르기', 90_000)
        await expect(cuts).toHaveCount(4)
        await expect(next).toHaveText(/검토 요청/)
        const swing = await motionStore('등불 휘두르기')
        expect((await swing.readDraft()).document.frames).toHaveLength(4)
        expect((await readMotion(swing)).request).toMatchObject({ name: '등불 휘두르기', frameCount: 4 })
        await shot('04-swing-cuts')
      })
    })
  } finally {
    await fixture.dispose()
  }
})
