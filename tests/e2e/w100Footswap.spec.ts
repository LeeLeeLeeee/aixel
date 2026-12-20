import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { celKey, planChecksPath, readPlanChecks } from '../../src/core/stages/plannedMotion'
import { planAndDraw } from './stageScreen'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, expectNewMotion } from './w82Tabs'

async function pick(page: Page) {
  await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
  await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
}

test('걷기 검사에서 접점 알림을 대체하고 해당 컷만 다시 요청할 수 있다', async () => {
  test.setTimeout(150_000)
  const { fixture, assetId, open, setPlan } = await tallCopy('W100 디딤발')
  const source = 'tests/fixtures/w100-walk'
  await setPlan({ cuts: JSON.parse(await readFile(join(source, 'A3-plan.json'), 'utf8')) })
  await open(async page => {
    await pick(page)
    await expectNewMotion(page, 15_000)
    await planAndDraw(page, '걷기')
  })

  const asset = await openAsset(fixture.library, assetId)
  const stage = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
  const draft = await stage.readDraft()
  const doc = draft.document
  const layer = doc.layers.find(l => l.kind === 'pixel' && l.visible)
  if (layer?.kind !== 'pixel') throw new Error('그림 레이어 누락')
  const checks = await readPlanChecks(stage)
  for (const n of [4, 7]) {
    const cutId = doc.frames[n - 1].id
    const png = await readFile(join(source, `A3-final-${n}.png`))
    layer.cels[cutId] = { image: await asset.blobs.put(png, 'png'), x: 0, y: 0, z: 0 }
    checks[cutId] = { image: celKey(doc, cutId), footY: 59, items: [{ cutId, level: 'note', text: '발 접점 3칸 어긋남' }] }
  }
  await writeFile(join(stage.dir, 'draft.json'), JSON.stringify(draft))
  await writeFile(planChecksPath(stage), JSON.stringify(checks))

  await open(async page => {
    await pick(page)
    await expectMotion(page, '걷기', 30_000)
    const summary = page.locator('.ws-checks-btn')
    for (const n of [4, 7]) {
      await summary.click()
      const dialog = page.getByRole('dialog', { name: '검사 목록' })
      const swaps = dialog.locator('.ws-check').filter({ hasText: '디딤발이 계획과 반대' })
      await expect(swaps).toHaveCount(2)
      await expect(summary.locator('.ws-check-warn')).toHaveText(`알림 ${await dialog.locator('.ws-check-warn').count()}`)
      const cut = dialog.locator('.ws-check').filter({ hasText: `컷 ${n}` })
      await expect(cut.filter({ hasText: '발 접점' })).toHaveCount(0)
      await swaps.filter({ hasText: `컷 ${n}` }).click()
      await expect(dialog).toBeHidden()
      await expect(page.locator('.ws-next')).toHaveText('다시 요청 · 1컷')
      await expect(page.locator('.ws-next')).toBeEnabled()
      await expect(page.locator('select[aria-label="범위"] option:checked')).toHaveText(`고른 컷 ${n}`)
      await expect(page.getByRole('textbox', { name: '고칠 곳과 이유' })).toHaveValue(n === 4 ? /왼발/ : /오른발/)
      await expect(page.locator('.wt-cut').nth(n - 1)).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
    }
  })
})
