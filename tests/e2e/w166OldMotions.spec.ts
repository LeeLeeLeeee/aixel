import { expect, test, type Page } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { importMotion } from '../../src/core/stages/motionImport'
import { motionStageId } from '../../src/core/stages/motions'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, openStage } from './w82Tabs'

requirePrereqs('python', 'onboarding')

const SIZES = [{ width: 1440, height: 900 }, { width: 1280, height: 760 }]
async function shots(page: Page, name: string): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size)
    const file = `${name}-${size.width}.png`
    await page.screenshot({ path: process.env.W166_SHOTS ? join(process.env.W166_SHOTS, file) : test.info().outputPath(file) })
  }
  await page.setViewportSize(SIZES[0])
}
async function openTall(page: Page, motion: string): Promise<void> {
  await page.getByRole('button', { name: '톨', exact: true }).first().click()
  await openStage(page, new RegExp(`^${motion}`))
}

test('W166: 자세 없이 그린 옛 동작은 컷을 그대로 두고, 새로 그리려면 자세부터 정한다', async () => {
  test.setTimeout(150_000)
  const { fixture, assetId, open } = await tallCopy('W166 옛 동작')
  const { stage } = await oldPlan(fixture.library, assetId, { name: '걷기', cuts: planCuts(6), loop: true })
  const before = documentHash((await stage.readDraft()).document)
  try {
    await open(async (page) => {
      await openTall(page, '걷기')
      await expectMotion(page, '걷기', 30_000)
      await expect(page.locator('.wt-cut')).toHaveCount(6)
      await shots(page, 'old-01-open')
      await page.locator('.ws-crumb-menu').first().click()
      const pose = page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '자세 정하기', exact: true })
      await expect(pose).toBeEnabled()
      await shots(page, 'old-02-menu')
      await pose.click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('걷기 / 자세')
      await screen.getByText('▶ 원래 속도').click()
      const draw = screen.getByRole('button', { name: /자세 정하고 그리기/ })
      await expect(draw).toBeEnabled({ timeout: 20_000 })
      await shots(page, 'old-03-pose')
      await draw.click()
      const take = page.locator('.motion-compare').getByRole('button', { name: '6컷 받기' })
      await expect(take).toBeEnabled({ timeout: 60_000 })
      await take.click()
      await expect(page.locator('.ws-next')).toHaveText(/검토 요청/, { timeout: 30_000 })
      // The new pictures are a stage of their own: the old cuts are still in theirs.
      expect(motionStageId((await openAsset(fixture.library, assetId)).meta.motions['걷기'])).not.toBe(stage.stageId)
      expect(documentHash((await stage.readDraft()).document)).toBe(before)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W166: 모형이 없는 캐릭터의 옛 동작은 모형부터 맞춘다', async () => {
  const { fixture, assetId, open } = await tallCopy('W166 모형 없음')
  const path = join(fixture.library.root, 'assets', assetId, 'meta.json')
  const { mannequin: _mannequin, partRig: _partRig, ...meta } = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  await writeFile(path, JSON.stringify(meta))
  for (const id of ['05-joints', '06-parts', 'mannequin']) await rm(join(fixture.library.root, 'assets', assetId, 'stages', id), { recursive: true, force: true })
  await oldPlan(fixture.library, assetId, { name: '걷기', cuts: planCuts(4), loop: true, drawn: false })
  try {
    await open(async (page) => {
      await openTall(page, '걷기')
      await expect(page.locator('.ws-state')).toHaveText('자세 정하기 전', { timeout: 30_000 })
      await expect(page.locator('.ws-next')).toHaveText('모형 맞추기')
      await shots(page, 'old-04-no-model')
    })
  } finally {
    await fixture.dispose()
  }
})

test('W166: 가져온 동작에서 고른 컷만 지금 그림을 자세로 다시 그린다', async () => {
  test.setTimeout(150_000)
  const { fixture, assetId, open } = await tallCopy('W166 가져온 동작')
  const files = await Promise.all([1, 2, 3, 4].map(async (n) => ({
    name: `가져온걷기-${n}.png`, bytes: new Uint8Array(await readFile(resolve('tests/fixtures/w100-walk', `B-final-${n}.png`))).buffer
  })))
  const stageId = await importMotion({ root: fixture.library.root, assetId }, { files, reordered: false, smooth: false })
  try {
    await open(async (page) => {
      await openTall(page, '가져온걷기')
      await expectMotion(page, '가져온걷기', 30_000)
      const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), stageId)
      const cels = async () => (await stage.readDraft()).document.layers.flatMap((layer) => layer.kind === 'pixel' ? [layer.cels] : [])[0]
      const ids = (await stage.readDraft()).document.frames.map(({ id }) => id)
      const before = await cels()
      await page.getByRole('checkbox', { name: '컷 2 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      await page.getByRole('textbox', { name: '고칠 곳과 이유' }).fill('디딘 다리를 더 길게')
      await shots(page, 'import-01-ask')
      await page.locator('.ws-next').click()
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('받기', { timeout: 60_000 })
      await expect(next).toBeEnabled()
      await expect(page.getByText('모형이 없는 동작이라 머리 크기와 머리끝 높이는 재지 않았습니다').first()).toBeVisible()
      await shots(page, 'import-02-result')
      await next.click()
      await expect.poll(async () => (await cels())[ids[1]]).not.toEqual(before[ids[1]])
      const after = await cels()
      expect([0, 2, 3].map((i) => after[ids[i]])).toEqual([0, 2, 3].map((i) => before[ids[i]]))
      await shots(page, 'import-03-taken')
    })
  } finally {
    await fixture.dispose()
  }
})
