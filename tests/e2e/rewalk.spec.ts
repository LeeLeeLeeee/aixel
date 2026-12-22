import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import { prepareMotionRun } from '../../src/core/stages/motionRuns'
import { latestReference, motionStageId, readMotion } from '../../src/core/stages/motions'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { directionPartsStage } from '../../src/shared/rig'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'

requirePrereqs('onboarding', 'python')

const shots = process.env.AIXEL_E2E_SHOTS
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }
const LABEL = '새 걷기로 다시 만들기'
const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }

async function topDown(name: string) {
  const sample = await tallCopy(name)
  const { fixture, assetId } = sample
  const asset = await openAsset(fixture.library, assetId)
  const spec = await readCharacterSpec(asset)
  await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera: 'top-down', view: 'top' } })
  const target = { root: fixture.library.root, assetId }
  const stage = async () => {
    const now = await openAsset(fixture.library, assetId)
    return new StageStore<PixelDocument>(now, motionStageId(now.meta.motions['걷기']))
  }
  return { ...sample, asset, target, stage }
}
const answer = (page: Page, yes: boolean) => page.evaluate((yes) => {
  window.confirm = (text) => { document.body.dataset.asked = text; return yes }
}, yes)

test('W117 · 라이브러리에서 만든 걷기: 메뉴에서 다시 만들고, 확정 전에는 지금 걷기가 남는다', async () => {
  test.setTimeout(120_000)
  const { fixture, asset, target, stage, open } = await topDown('W117 라이브러리 걷기')
  try {
    const parts = (await latestReference(asset, 'rig'))!
    const turned = new StageStore<PixelDocument>(asset, directionPartsStage('n'))
    await turned.createDraft(parts.document, 'human', { inputs: parts.inputs, startedFrom: null })
    await turned.commitVersion('human')
    asset.meta.directionParts = ['n']
    await saveAssetMeta(asset)
    const { fit } = await poseContext(asset)
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(fit))
    doc.keys.c2.pose['arm_l_up.raise'] = 40
    const saved = await addLibraryMotion(fixture.library, 'humanoid-walk', { ...doc, name: '걷기' }, true)
    await createModelMotion(target, { name: '걷기', motionId: saved.id, version: saved.version! }, options)
    const old = await readMotion(await stage())
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      const menu = page.locator('.ws-crumb-menu').first()
      const item = page.getByRole('menuitem', { name: LABEL })
      const openWalk = async () => {
        await menu.click()
        await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: '걷기', exact: true }).click()
        await expect(menu).toContainText('걷기')
        await menu.click()
      }
      await openWalk()
      await expect(item).toBeVisible()
      await shot(page, '1-동작 메뉴')
      await answer(page, false)
      await item.click()
      await expect(page.locator('body')).toHaveAttribute('data-asked', '손으로 고친 자세는 새 초안에 들어가지 않습니다. 새 걷기로 다시 만들까요?')
      await expect(page.locator('.motion-pose')).toHaveCount(0)
      expect(await readMotion(await stage())).toEqual(old)

      await answer(page, true)
      await menu.click()
      await item.click()
      const pose = page.locator('.motion-pose')
      await expect(pose).toContainText('걷기 / 자세')
      await expect(pose.locator('.mp-cuts article')).toHaveCount(6)
      await expect(pose.locator('.mp-images img').first()).toBeVisible({ timeout: 30_000 })
      await expect(pose).toContainText('위쪽(뒷면) 걷기는 바꾸지 않고 지금 그림을 그대로 씁니다.')
      await expect(pose.getByRole('button', { name: '위쪽(뒷면) · 지금 그림 유지' })).toBeVisible()
      await shot(page, '2-새 자세 초안')
      expect(await readMotion(await stage())).toEqual(old)

      await pose.getByText('▶ 원래 속도').click()
      await pose.getByRole('button', { name: '자세 정하고 다듬기 · AI', exact: true }).click()
      const polish = page.locator('.motion-polish')
      await polish.getByRole('button', { name: /컷 받기/ }).click({ timeout: 60_000 })
      await expect(polish.getByRole('region', { name: '검토와 확정' })).toBeVisible({ timeout: 30_000 })
      await expect(polish.getByRole('button', { name: LABEL })).toHaveCount(0)
      await expect(polish.getByRole('button', { name: '위쪽(뒷면) · 지금 그림 유지' })).toBeDisabled()
      await shot(page, '3-새 걷기 다듬기')
      expect((await readMotion(await stage())).model).toMatchObject({ newWalk: true })
      const now = await openAsset(fixture.library, asset.meta.assetId)
      const back = await readMotion(new StageStore<PixelDocument>(now, motionStageId(now.meta.motions['걷기-n'])))
      expect(back.model).toMatchObject({ motionId: saved.id, version: saved.version })
    })
  } finally {
    await fixture.dispose()
  }
})

test('W117 · 자세에서 만든 옛 걷기: 다듬기 화면에서 다시 만들고, 사본을 버리면 전 상태다', async () => {
  test.setTimeout(120_000)
  const { fixture, asset, target, stage, open } = await topDown('W117 자세 걷기')
  try {
    const made = await poseSession(target, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    const look = join(asset.dir, 'motion-look.json')
    const saved = JSON.parse(await readFile(look, 'utf8'))
    for (const copy of saved.copies) { delete copy.frontWalk; delete copy.sideWalk }
    await writeFile(look, JSON.stringify(saved))
    await poseSession(target, { type: 'confirm', id: made.view!.id, hash: made.view!.hash }, options)
    const walk = await stage()
    const old = await readMotion(walk)
    await prepareMotionRun({ target: { ...target, stageId: walk.stageId }, task: { kind: 'stage', polish: { cuts: old.model!.cutIds } }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } } }, options)
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      const menu = page.locator('.ws-crumb-menu').first()
      const polish = page.locator('.motion-polish')
      const openWalk = async () => {
        await menu.click()
        await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: '걷기', exact: true }).click()
      }
      await openWalk()
      await expect(polish.getByRole('button', { name: LABEL })).toBeVisible({ timeout: 30_000 })
      await expect(polish.locator('.polish-strip img').first()).toBeVisible({ timeout: 30_000 })
      await shot(page, '4-다듬기 화면의 단추')
      await answer(page, true)
      await polish.getByRole('button', { name: LABEL }).click()
      const pose = page.locator('.motion-pose')
      await expect(pose).toContainText('걷기 / 자세')
      // 고친 자세가 없으면 묻지 않는다.
      expect(await page.locator('body').getAttribute('data-asked')).toBeNull()
      await pose.getByText('사본 버리기').click()
      await expect(pose).toHaveCount(0)
      expect(JSON.parse(await readFile(look, 'utf8')).copies.map((c: { id: string }) => c.id)).toEqual([made.view!.id])
      expect(await readMotion(await stage())).toEqual(old)
    })
  } finally {
    await fixture.dispose()
  }
})
