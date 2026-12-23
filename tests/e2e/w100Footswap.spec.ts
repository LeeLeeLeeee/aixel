import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { readMotion, settingsPath } from '../../src/core/stages/motions'
import { celKey, PLAN_RESULT_TEXT, planChecks, planChecksPath } from '../../src/core/stages/plannedMotion'
import { openTaskMotion } from './stageScreen'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { AiPlanCut } from '../../src/shared/motionPlan'
import { oldPlan } from '../fixtures/oldPlan'
import { tallCopy } from './w81AssetFixture'
import { expectMotion } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

async function pick(page: Page) {
  await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
  await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
}

/** `image` with every painted pixel in the nearest colour of `palette`. */
function inPalette(image: Rgba, palette: readonly string[]): Rgba {
  const colors = palette.map((color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)))
  const far = (color: number[], at: number) => color.reduce((sum, value, i) => sum + (value - image.data[at + i]) ** 2, 0)
  for (let at = 0; at < image.data.length; at += 4) {
    if (image.data[at + 3]) image.data.set(colors.reduce((best, color) => far(color, at) < far(best, at) ? color : best), at)
  }
  return image
}

test('걷기 검사에서 접점 알림을 대체하고 해당 컷만 다시 요청할 수 있다', async () => {
  test.setTimeout(150_000)
  const { fixture, assetId, open } = await tallCopy('W100 디딤발')
  const source = 'tests/fixtures/w100-walk'
  const cuts = (JSON.parse(await readFile(join(source, 'A3-plan.json'), 'utf8')) as Omit<AiPlanCut, 'cutId'>[])
    .map((cut, i): AiPlanCut => ({ ...cut, cutId: `p00000${i + 1}` }))
  const { stage } = await oldPlan(fixture.library, assetId, { name: '걷기', cuts, loop: true })
  const asset = await openAsset(fixture.library, assetId)
  // Cuts 4 and 7 stand on the other foot; the rest is the 기준 그림. The motion has its poses, so its cuts can be drawn again.
  const seeded = structuredClone((await stage.readDraft()).document)
  const layer = seeded.layers.find((l) => l.kind === 'pixel')!
  for (const [n, file] of [[3, 'A3-final-4.png'], [4, 'A3-final-4.png'], [7, 'A3-final-7.png']] as const) {
    layer.cels[cuts[n - 1].cutId] = { image: await asset.blobs.put(encodePng(inPalette(decodePng(await readFile(join(source, file))), seeded.palette)), 'png'), x: 0, y: 0, z: 0 }
  }
  await stage.replaceDraft(seeded, 'human', { inputs: (await stage.readDraft()).origin!.inputs, startedFrom: null }, await stage.readDraft())
  const draft = await stage.readDraft()
  const settings = await readMotion(stage)
  expect(settings.dir).toBeUndefined()
  const ids = draft.document.frames.map(frame => frame.id)
  const feet = { 3: [{ x: 31, y: 59 }, { x: 40, y: 59 }], 4: [{ x: 40, y: 59 }], 7: [{ x: 29, y: 59 }, { x: 38, y: 62 }] }
  await writeFile(planChecksPath(stage), JSON.stringify(Object.fromEntries(Object.entries(feet).map(([n, found]) => {
    const cutId = ids[Number(n) - 1]
    const footY = Math.max(...found.map(({ y }) => y))
    return [cutId, { image: celKey(draft.document, cutId), footY, feet: found,
      items: footY === 62 ? [] : [{ cutId, level: 'note', text: PLAN_RESULT_TEXT.foot(62 - footY) }] }]
  }))))
  settings.aiPlan!.pose = { motionId: 'pose', version: 1, amount: 1, support: {}, floor: 62, fit: {} as MannequinFit }
  await writeFile(settingsPath(stage), JSON.stringify(settings))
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
