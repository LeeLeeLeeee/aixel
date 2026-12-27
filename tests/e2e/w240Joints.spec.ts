import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import { decodePng } from '../../src/core/png'
import { keepCutLayers } from '../../src/core/stages/cutLayers'
import { jointNotes } from '../../src/core/stages/jointCheck'
import { basisReference, motionStageId, readMotion } from '../../src/core/stages/motions'
import { celKey, draftForPlan, planChecksPath } from '../../src/core/stages/plannedMotion'
import { motionLimbs } from '../../src/core/stages/plannedRuns'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { judgeJoints, type JointReads } from '../../src/shared/drawnJoints'
import { posedMotion } from '../fixtures/oldPlan'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'

requirePrereqs('python', 'onboarding')

const CROUCH = resolve('tests/fixtures/w240-crouch')
const NAMES: Record<string, string> = { far_arm: '먼 팔', near_arm: '가까운 팔', torso: '몸통', head: '머리' }
const LOOK = '관절선 보고 이 부위만 다시 그리기'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.W240_SHOTS
  if (!dir) return
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`), scale: 'css' })
}

test('W240: 반대로 꺾인 팔을 알림에서 누르면 두 관절선이 겹쳐 보이고, 다시 그린 팔은 관절을 다시 읽어 결과를 보인다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W240 관절')
  const { library } = fixture
  // The crouch the old picture was drawn from, as the first cut's pose.
  const { reads: old, pose } = JSON.parse(await readFile(join(CROUCH, 'joints.json'), 'utf8')) as { reads: JointReads; pose: Record<string, number> }
  await posedMotion(library, assetId, '웅크림', 'humanoid-walk')
  const asset = await openAsset(library, assetId)
  const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions['웅크림']))
  const settings = await readMotion(stage)
  const { cuts, pose: planned } = settings.aiPlan!
  const [{ cutId }] = cuts
  const path = join(library.root, 'mannequin', 'motions', planned!.motionId, 'versions', `v${planned!.version}.json`)
  const saved = JSON.parse(await readFile(path, 'utf8'))
  saved.document.keys[cutId].pose = pose
  await writeFile(path, JSON.stringify(saved))

  const document = draftForPlan((await basisReference(asset))!.document, cuts, '웅크림', true)
  delete document.directions
  const image = await asset.blobs.put(await readFile(join(CROUCH, 'crouch.png')), 'png')
  document.layers = [{ id: 'cuts', kind: 'pixel', visible: true, name: '컷', cels: { [cutId]: { image, x: 0, y: 0, z: 0 } } }]
  await stage.createDraft(document, 'run:old', { inputs: [settings.source!], startedFrom: null, runId: 'old' })
  const files = (await readdir(CROUCH)).filter((name) => /^\d-/.test(name)).sort()
  await keepCutLayers(asset, stage, await Promise.all(files.map(async (file) => {
    const id = file.slice(2, -4)
    return { id, name: NAMES[id] ?? id, image: decodePng(await readFile(join(CROUCH, file))) }
  })))
  // What the app writes when it reads this picture, with one leg it cannot tell.
  const limbs = (await motionLimbs(asset, settings, document))!
  const models = limbs.cuts.get(cutId)!
  const reads: JointReads = { ...old, far_leg: [null, null, old.far_leg[2]] }
  await writeFile(planChecksPath(stage), JSON.stringify({ [cutId]: { image: celKey(document, cutId), items: jointNotes(cutId, judgeJoints(models, reads, limbs.scale)) } }))

  const dir = join(library.root, '..')
  const answer = join(dir, 'joints.json')
  await writeFile(answer, JSON.stringify(reads))
  for (const tool of ['claude', 'codex']) {
    await writeFile(join(dir, 'bin', tool), `#!/bin/sh\nJOINTS='${answer}' exec '${process.env.AIXEL_TEST_PYTHON}' '${resolve('tests/fixtures/fake-layers-ai.py')}' "$@"\n`)
    await chmod(join(dir, 'bin', tool), 0o755)
  }
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await button(page, '톨').first().click()
      await page.locator('.ws-map').getByText('웅크림').first().click()
      const list = page.getByRole('dialog', { name: '검사 목록' })
      const near = list.locator('li').filter({ hasText: '가까운 팔 · 반대로 꺾임' }).getByRole('button', { name: LOOK })
      await page.locator('.ws-checks-btn').click()
      await expect(list.getByText('먼 팔 · 반대로 꺾임')).toBeVisible()
      await expect(list.getByText('관절 확인 필요 · 팔다리 1개')).toBeVisible()
      await shot(page, '1-검사-목록')
      await near.click()
      await expect(page.locator('.cl-joint-model')).toBeVisible()
      await expect(page.locator('.cl-joint-read')).toBeVisible()
      await expect(page.locator('.pp-card strong')).toHaveText('가까운 팔')
      await expect(page.getByLabel('무엇으로 바꿀지')).toHaveValue(/^어깨 \(\d+, \d+\), 팔꿈치 \(\d+, \d+\), 손목 \(\d+, \d+\), 팔꿈치는 어깨와 손목을 이은 선의 위쪽\. /)
      await expect(page.getByText('가까운 팔 · 파란 선은 모형, 빨간 선은 그림')).toBeVisible()
      await shot(page, '2-가까운-팔')

      // Drawn wrong again: it is said beside the picture, can be taken, and stays in the list.
      await button(page, '다시 그리기').click()
      await expect(page.getByText('가까운 팔 · 어긋남 · 반대로 꺾임')).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.cl-joint-model')).toBeVisible()
      await expect(page.locator('.cl-joint-read')).toBeVisible()
      await shot(page, '4-다시-그린-팔-어긋남')
      await page.locator('.ws-next').click()
      await expect(page.locator('.pp-card')).toBeVisible()
      await expect(page.locator('.cl-joint')).toHaveCount(0)
      await button(page, '동작으로 돌아가기').click()

      const right = models.find(({ limb }) => limb === 'near_arm')!.points
      await writeFile(answer, JSON.stringify({ ...reads, near_arm: right }))
      await page.locator('.ws-checks-btn').click()
      await near.click()
      await button(page, '다시 그리기').click()
      await expect(page.getByText('가까운 팔 · 맞음')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByText('먼 팔 · 어긋남 · 반대로 꺾임')).toBeVisible()
      await expect(page.locator('.cl-joint-read')).toBeVisible()
      await shot(page, '5-다시-그린-팔-맞음')
      await page.locator('.ws-next').click()
      await expect(page.locator('.pp-card')).toBeVisible()
      await button(page, '동작으로 돌아가기').click()
      await page.locator('.ws-checks-btn').click()
      await expect(list.getByText('먼 팔 · 반대로 꺾임')).toBeVisible()
      await expect(list.getByText('가까운 팔 · 반대로 꺾임')).toHaveCount(0)
      await expect(list.getByRole('button', { name: LOOK })).toHaveCount(1)
      await expect(list.getByText('관절 확인 필요 · 팔다리 1개')).toBeVisible()
      await shot(page, '6-받은-뒤-목록')
      await list.getByRole('button', { name: LOOK }).click()
      await expect(page.locator('.pp-card strong')).toHaveText('먼 팔')
      await shot(page, '3-먼-팔')
    })
  } finally {
    await fixture.dispose()
  }
})
