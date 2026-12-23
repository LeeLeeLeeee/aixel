import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { readMotion } from '../../src/core/stages/motions'
import { planChecks, readPlanChecks } from '../../src/core/stages/plannedMotion'
import { openTaskMotion, planAndDraw } from './stageScreen'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, expectNewMotion } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

async function pick(page: Page) {
  await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
  await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
}

test('걷기 검사에서 접점 알림을 대체하고 해당 컷만 다시 요청할 수 있다', async () => {
  test.setTimeout(150_000)
  const { fixture, assetId, open, setPlan } = await tallCopy('W100 디딤발')
  const source = 'tests/fixtures/w100-walk'
  const shoe = (x: number, y: number, width: number, height: number) => ({
    id: 'foot-' + x, part: 'foot', box: { x: x / 64, y: y / 64, width: width / 64, height: height / 64 }
  })
  const fourth = resolve(source, 'A3-final-4.png')
  await writeFile(join(fixture.library.root, '..', 'bin', 'mock-cuts.json'), JSON.stringify({
    3: { path: fourth, regions: [shoe(27, 55, 8, 5), shoe(36, 55, 8, 5)] },
    4: { path: fourth, regions: [shoe(36, 55, 8, 5)] },
    7: { path: resolve(source, 'A3-final-7.png'), regions: [shoe(25, 57, 8, 3), shoe(33, 58, 10, 6)] }
  }))
  await setPlan({ cuts: JSON.parse(await readFile(join(source, 'A3-plan.json'), 'utf8')) })
  await open(async page => {
    await pick(page)
    await expectNewMotion(page, 15_000)
    await planAndDraw(page, '걷기')
  })

  const asset = await openAsset(fixture.library, assetId)
  const stage = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
  const draft = await stage.readDraft()
  const settings = await readMotion(stage)
  expect(settings.dir).toBeUndefined()
  const checks = await readPlanChecks(stage)
  const ids = draft.document.frames.map(frame => frame.id)
  expect(checks[ids[3]].feet).toHaveLength(1)
  expect(checks[ids[6]].feet).toHaveLength(2)
  expect(checks[ids[6]].footY).toBe(62)
  expect(checks[ids[3]].items.some(item => item.text.startsWith('발 접점'))).toBe(true)
  // The original model faces east. A diagonal base also has no reliable left/right order.
  const inspect = () => planChecks(asset, stage, settings, draft, [])
  expect((await inspect()).filter(item => item.redrawReason)).toHaveLength(0)
  const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
  const base = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!.document
  for (const dir of ['se', 's'] as const) {
    const set = dir === 'se' ? 'quarter' : 'top-down'
    asset.meta.directionSet = set
    const next: PixelDocument = { ...base, directions: { set, base: dir, drawn: {}, flip: {} } }
    if (dir === 'se') await directions.createDraft(next, 'human', { inputs: [], startedFrom: null })
    else await directions.replaceDraft(next, 'human', { inputs: [], startedFrom: null }, await directions.readDraft())
    await directions.commitVersion('human')
    expect((await inspect()).filter(item => item.redrawReason)).toHaveLength(dir === 'se' ? 0 : 2)
  }
  await saveAssetMeta(asset)
  expect((await inspect()).some(item => item.cutId === ids[2] && item.text.startsWith('발 접점'))).toBe(true)

  await open(async page => {
    await pick(page)
    await openTaskMotion(page, '걷기')
    await expectMotion(page, '걷기', 30_000)
    const summary = page.locator('.ws-checks-btn')
    const reason = page.getByRole('textbox', { name: '고칠 곳과 이유' })
    const existing = '신발 색만 고쳐 주세요'
    for (const [index, n] of [4, 4, 4, 7].entries()) {
      await summary.click()
      const dialog = page.getByRole('dialog', { name: '검사 목록' })
      // W143: the same words on two cuts are one row with a button per cut, before the notes without one.
      const swaps = dialog.locator('.ws-check').filter({ hasText: '디딤발이 계획과 반대' })
      await expect(swaps).toHaveCount(1)
      await expect(swaps.locator('.ws-check-cut')).toHaveText(['4', '7'])
      await expect(dialog.locator('.ws-check').first()).toContainText('디딤발이 계획과 반대')
      // W154 D4: size notices sit in their own group without the word, and the button counts them too.
      const sizes = dialog.locator('details').filter({ has: page.locator('summary', { hasText: '크기 알림' }) }).locator('li')
      await expect(summary.locator('.ws-check-warn')).toHaveText(`알림 ${await dialog.locator('.ws-check-warn').count() + await sizes.count()}`)
      const foot = dialog.locator('.ws-check').filter({ hasText: '발 접점' })
      await expect(foot.filter({ hasText: `컷 ${n}` })).toHaveCount(0)
      await expect(foot.locator('.ws-check-cut').getByText(String(n), { exact: true })).toHaveCount(0)
      await swaps.locator('.ws-check-cut').getByText(String(n), { exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(page.locator('.ws-next')).toHaveText('다시 요청 · 1컷 · AI')
      await expect(page.locator('.ws-next')).toBeEnabled()
      await expect(page.locator('select[aria-label="범위"] option:checked')).toHaveText(`고른 컷 ${n}`)
      await expect(reason).toHaveValue(n === 4 ? /왼발/ : /오른발/)
      if (index === 0) await reason.fill(existing)
      if (index > 0 && n === 4) expect(await reason.inputValue()).toBe(existing + '\n계획대로 왼발로 바닥을 딛도록 고쳐 주세요.')
      await expect(page.locator('.wt-cut').nth(n - 1)).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
    }
  })
})
