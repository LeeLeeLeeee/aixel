import { expect, test } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { tallCopy } from './w81AssetFixture'
import { openSheetSource, currentStage, expectNewMotion } from './w82Tabs'
import { planAndDraw } from './stageScreen'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('onboarding')

// W99 k4 (사용자 결정): the new way (계획 요청 → 컷 줄 → 그림 만들기) opens with a confirmed 기준 그림 only. A character
// without a confirmed 모형 still plans and draws; the ways that need the 모형 say 「모형을 먼저 맞춰 주세요」 when picked.
test('W99 k4: 모형이 없는 캐릭터도 계획을 받아 그림까지 만든다', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const { fixture, assetId, open } = await tallCopy('W99 모형 없이 계획')
  // 톨 without its 모형: the 몸 구조 (부위) stays, so its body kind still names the 기본 동작.
  const metaPath = join(fixture.library.root, 'assets', assetId, 'meta.json')
  const { mannequin: _dropped, ...meta } = JSON.parse(await readFile(metaPath, 'utf8')) as Record<string, unknown>
  await writeFile(metaPath, JSON.stringify(meta, null, 2))

  await open(async (page, app) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const next = page.locator('.ws-next')
    const state = page.locator('.ws-state')
    const shot = (name: string) => {
      const output = process.env.W97_WALK_SHOTS
      return page.screenshot({ path: output ? join(output, `nomodel-${name}.png`) : testInfo.outputPath(`nomodel-${name}.png`) })
    }

    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('row').filter({ has: button('톨') }).getByRole('button', { name: '톨', exact: true }).click()
    await expect(currentStage(page)).toHaveText('부위', { timeout: 15_000 })
    await page.getByRole('button', { name: '＋ 동작', exact: true }).click()
    await expectNewMotion(page, 15_000)
    await expect(state).toContainText('모형 없이 AI 계획으로 · 걷기')
    await expect(next).toHaveText('계획 요청 · AI')
    await expect(next).toBeEnabled()

    // The 모형 ways are there but say why when picked: 예전 방식, 방향별, 잡는 팔.
    await page.locator('.ws-crumb-menu').first().click()
    const menu = page.getByRole('menu', { name: '동작' })
    await expect(menu.getByRole('menuitemcheckbox', { name: '새 동작 · 걷기', exact: true })).toBeVisible()
    const old = menu.getByRole('menuitem', { name: '모형 자세 그대로 만들기(예전 방식)', exact: true })
    await expect(old).toBeDisabled()
    await expect(old).toHaveAttribute('title', '모형을 먼저 맞춰 주세요')
    await shot('01-source-menu')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '기준 방향', exact: true }).click()
    const byDir = page.getByRole('menuitem', { name: '방향별 동작', exact: true })
    await expect(byDir).toBeDisabled()
    await expect(byDir).toHaveAttribute('title', '모형을 먼저 맞춰 주세요')
    await page.keyboard.press('Escape')

    // 계획 요청 → 계획 확인 (8컷) → 그림 만들기 → 받기: every planned cut has its picture.
    await planAndDraw(page, '걷기')
    await expect(page.locator('.wt-cut')).toHaveCount(8)
    await shot('02-drawn')
    const asset = await openAsset(fixture.library, assetId)
    const stage = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
    const draft = (await stage.readDraft()).document
    const cels = (draft.layers.find((layer) => layer.kind === 'pixel' && layer.visible) as Extract<PixelDocument['layers'][number], { kind: 'pixel' }>).cels
    expect(draft.frames).toHaveLength(8)
    expect(draft.frames.every(({ id }) => !!cels[id])).toBe(true)

    await next.click()
    await expect(next).toHaveText('걷기 확정', { timeout: 60_000 })
    const summary = page.locator('.ws-checks-btn')
    await summary.click()
    const checks = page.getByRole('dialog', { name: '검사 목록' })
    await expect(checks.locator('.ws-check').filter({ hasText: '걷기 전체 · 몸의 위아래 흔들림' })).toHaveCount(1)
    await expect(checks.locator('.ws-check-block')).toHaveCount(0)
    await expect(summary).toHaveText(`막힘 0 · 알림 ${await checks.locator('.ws-check-warn').count()}`)
    await page.keyboard.press('Escape')
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
    await next.click()
    await expect(next).toHaveText('게임에 보내기', { timeout: 30_000 })
    expect((await stage.latestVersion())?.version).toBe(1)
  })
})

for (const model of [false, true]) test(`W99 k4: ${model ? '모형' : '기준 그림'}만 확정하고 첫 동작 계획을 요청한다`, async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W99 부위 없이 계획')
  const asset = join(fixture.library.root, 'assets', assetId)
  for (const id of ['05-joints', '06-parts', ...(model ? [] : ['mannequin'])]) {
    await rm(join(asset, 'stages', id), { recursive: true, force: true })
  }
  if (!model) {
    const path = join(asset, 'meta.json')
    const meta = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    delete meta.partRig
    delete meta.mannequin
    await writeFile(path, JSON.stringify(meta))
  }
  await open(async (page) => {
    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await page.getByRole('button', { name: '＋ 동작', exact: true }).click()
    if (!model) {
      // The mock checks the actual CLI attachments before returning a sheet.
      await planAndDraw(page, '걷기')
      await expect(page.locator('.wt-cut')).toHaveCount(8)
      return
    }
    await openSheetSource(page)
    await expect(page.locator('.ws-next')).toHaveText('계획 요청 · AI')
    await page.locator('.ws-next').click()
    await expect(page.locator('.ws-next')).toHaveText('그림 만들기 · AI', { timeout: 60_000 })
  })
})
