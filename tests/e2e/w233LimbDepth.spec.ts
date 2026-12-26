import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, PARTS, PIXEL, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { pixelDocument } from '../../src/core/stages/pictures'
import { limbDepthPairs } from '../../src/core/stages/poseSheet'
import { confirmPoseTask, preparePose } from '../../src/core/stages/poseTaskWork'
import { rigLayer } from '../../src/core/stages/rigStages'
import { versionRef } from '../../src/core/stages/state'
import { posedModel } from '../../src/shared/mannequinModel'
import { colorsOf } from '../fixtures/rigCharacter'
import { requirePrereqs } from './prereqs'
import { lnFixture } from './w74LnFixture'
import { forgetCut, tallCopy } from './w81AssetFixture'

requirePrereqs('python', 'onboarding')

const card = (page: Page) => page.getByRole('region', { name: '고른 부위' })
/** 「막힘·알림」의 문제를 누르면 그 부위 옆에 이유와 고치는 단추가 뜬다. */
async function openCheck(page: Page, name: string): Promise<void> {
  await page.locator('.ws-checks-btn').click()
  await page.getByRole('dialog', { name: '검사 목록' }).getByRole('button', { name }).click()
}
async function openParts(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name, exact: true }).click()
  await page.getByRole('navigation', { name: '단계 지도' }).getByRole('button', { name: /^부위 / }).click()
}
/** 부위를 하나씩 옮겨 그 단추가 있는 부위를 고른다. */
async function stepTo(page: Page, action: string): Promise<void> {
  const found = card(page).getByRole('button', { name: action, exact: true })
  for (let i = 0; i < 30 && !await found.isVisible(); i++) await card(page).getByRole('button', { name: '다음 부위' }).click()
  await expect(found).toBeVisible()
}
async function shot(page: Page, name: string): Promise<void> {
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' })
}

test('W233 · 앞뒤 다리 바꾸기와 되돌리기가 동작용 부위에 저장된다', async () => {
  const { fixture, assetId, open } = await tallCopy('w233-limb-depth', { keepMotions: true })
  const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '06-parts')
  const original = (await stage.latestVersion())!.document
  const saved = async () => (await stage.readDraft()).document.motionLimbSwaps ?? {}
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).click()
      const step = page.getByRole('navigation', { name: '단계 지도' }).getByRole('button', { name: /^부위 / })
      await step.click()
      const row = card(page)
      await openCheck(page, '앞다리와 뒷다리가 바뀐 것 같음')
      await expect(row.getByText('앞다리와 뒷다리가 바뀐 것 같음', { exact: true })).toBeInViewport({ ratio: 1 })
      const swap = row.getByRole('button', { name: '앞뒤 다리 바꾸기', exact: true })
      await expect(swap).toBeInViewport({ ratio: 1 })
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 'swap-before.png'), scale: 'css' })
      await swap.click()
      await expect(row.getByText('동작에 쓸 앞다리와 뒷다리를 바꿈 · 부위 다시 확정 필요', { exact: true })).toBeInViewport({ ratio: 1 })
      await expect.poll(saved).toMatchObject({
        leg_l_up: 'leg_r_up', leg_r_up: 'leg_l_up',
        leg_l_lo: 'leg_r_lo', leg_r_lo: 'leg_l_lo', foot_l: 'foot_r', foot_r: 'foot_l'
      })
      expect((await stage.readDraft()).document.layers).toEqual(original.layers)
      if (shots) await page.screenshot({ path: join(shots, 'swap-after.png'), scale: 'css' })
      await row.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(swap).toBeVisible()
      await expect.poll(saved).toEqual(original.motionLimbSwaps ?? {})
      // The tool dialog no longer repeats it.
      await page.getByRole('button', { name: '부위', exact: true }).click()
      await page.getByRole('menuitem', { name: '무기 관절 · 가려진 픽셀 · 몸 틀' }).click()
      await expect(page.getByRole('dialog', { name: '부위 도구' }).getByRole('button', { name: '앞뒤 다리 바꾸기' })).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})

/** A body seen from the side whose confirmed parts draw the far limbs, moved a few cells, over the near ones. */
async function reversedBody(root: string, name: string, body: 'humanoid' | 'quadruped', reversed: 'arms' | 'legs') {
  const pythonPath = process.env.AIXEL_TEST_PYTHON
  const { asset } = await createCharacter(root, { name, request: name, gameId: null, partRig: body === 'humanoid' ? 'biped' : 'quadruped', mannequin: true })
  // A quadruped's legs are thin: drawn larger, enough of each stays in sight.
  const k = body === 'humanoid' ? 1 : 2, size = 64 * k
  const box = blankImage(size, size)
  for (let y = 6 * k; y < 60 * k; y++) for (let x = 26 * k; x < 38 * k; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit(body, { azimuth: 270, elevation: 0 }, box)
  const picture = guideImage(fit, fit.rest, size, size, { joints: false })
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  const drawn = pixelDocument(size, size, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png'))
  const pixel = new StageStore<PixelDocument>(asset, PIXEL)
  await pixel.createDraft(drawn, 'human')
  await touch.createDraft(drawn, 'human')
  await touch.commitVersion('human', [versionRef(asset, await pixel.commitVersion('human'))])
  const target = { root, assetId: asset.meta.assetId, taskId: 'pose' } as const
  await preparePose(target, { kind: 'model' }, { pythonPath })
  await preparePose(target, { kind: 'calculate', useInitialModel: true }, { pythonPath })
  const tasks = await readCharacterTasks(target)
  const pose = tasks.pose?.confirmReason
  await confirmPoseTask(target, { confirmHash: tasks.tasks.find(({ id }) => id === 'pose')!.confirmHash!,
    ...(pose && { note: { reason: '시험 그림', checks: pose.checks } }) })
  const parts = new StageStore<PixelDocument>(asset, PARTS)
  const doc = structuredClone((await parts.latestVersion())!.document)
  const rig = rigLayer(doc)!
  const placed = rig.frames[doc.frames[0].id]!
  const of = (joint: string) => {
    const index = rig.parts.findIndex((part) => part.joint === joint)
    return { index, placement: placed.find(({ partId }) => partId === rig.parts[index].id)! }
  }
  const pairs = limbDepthPairs(fit, posedModel(fit)).filter(({ leg }) => leg === (reversed === 'legs'))
  for (const { near, far } of pairs) {
    const n = of(near), f = of(far)
    const front = n.index + n.placement.z, back = f.index + f.placement.z
    n.placement.z = back - n.index
    f.placement.z = front - f.index
    f.placement.x += 3
  }
  const draft = await parts.readDraft()
  await parts.replaceDraft(doc, 'human', draft.origin!, draft)
  return { parts, pairs }
}

test('W233 · 네발은 앞쪽 두 다리와 뒤쪽 두 다리를 따로 알리고 따로 바꾼다', async () => {
  test.setTimeout(120_000)
  const f = await lnFixture('w233 네발')
  try {
    await f.settings({ pythonPath: process.env.AIXEL_TEST_PYTHON })
    const { parts, pairs } = await reversedBody(f.library.root, '생쥐', 'quadruped', 'legs')
    const swaps = async () => (await parts.readDraft()).document.motionLimbSwaps ?? {}
    const both = (chain: string) => Object.fromEntries(pairs.filter(({ near }) => near.startsWith(chain)).flatMap(({ near, far }) => [[near, far], [far, near]]))
    await f.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await openParts(page, '생쥐')
      const row = card(page)
      for (const place of ['앞쪽', '뒤쪽']) {
        await openCheck(page, `${place} 두 다리의 가까운 쪽과 먼 쪽이 바뀐 것 같음`)
        await expect(row.getByText(`${place} 두 다리의 가까운 쪽과 먼 쪽이 바뀐 것 같음`, { exact: true })).toBeInViewport({ ratio: 1 })
        await expect(row.getByRole('button', { name: `${place} 두 다리 바꾸기`, exact: true })).toBeInViewport({ ratio: 1 })
      }
      await shot(page, 'quadruped-before')
      await row.getByRole('button', { name: '뒤쪽 두 다리 바꾸기', exact: true }).click()
      await expect.poll(swaps).toEqual(both('hl_'))
      await expect(row.getByText('동작에 쓸 뒤쪽 두 다리의 가까운 쪽과 먼 쪽을 바꿈 · 부위 다시 확정 필요', { exact: true })).toBeVisible()
      await openCheck(page, '앞쪽 두 다리의 가까운 쪽과 먼 쪽이 바뀐 것 같음')
      await row.getByRole('button', { name: '앞쪽 두 다리 바꾸기', exact: true }).click()
      await expect.poll(swaps).toEqual({ ...both('hl_'), ...both('fl_') })
      await expect(row.getByRole('button', { name: '앞쪽 두 다리 되돌리기', exact: true })).toBeEnabled()
      await shot(page, 'quadruped-after')
      // 뒷다리를 다시 고르면 되돌리기가 그 옆에 있다.
      await stepTo(page, '뒤쪽 두 다리 되돌리기')
      await row.getByRole('button', { name: '뒤쪽 두 다리 되돌리기', exact: true }).click()
      await expect.poll(swaps).toEqual(both('fl_'))
    }, 1280)
  } finally {
    await f.dispose()
  }
})

test('W233 · 사람의 팔이 바뀐 것 같으면 검사 줄에서 바꾸고 되돌린다', async () => {
  test.setTimeout(120_000)
  const f = await lnFixture('w233 팔')
  try {
    await f.settings({ pythonPath: process.env.AIXEL_TEST_PYTHON })
    const { parts, pairs } = await reversedBody(f.library.root, '병정', 'humanoid', 'arms')
    const swaps = async () => (await parts.readDraft()).document.motionLimbSwaps ?? {}
    await f.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await openParts(page, '병정')
      const row = card(page)
      await openCheck(page, '앞팔과 뒷팔이 바뀐 것 같음')
      await expect(row.getByText('앞팔과 뒷팔이 바뀐 것 같음', { exact: true })).toBeInViewport({ ratio: 1 })
      await expect(row.getByText('앞다리와 뒷다리가 바뀐 것 같음', { exact: true })).toHaveCount(0)
      await shot(page, 'arms-before')
      await row.getByRole('button', { name: '앞뒤 팔 바꾸기', exact: true }).click()
      await expect.poll(swaps).toEqual(Object.fromEntries(pairs.flatMap(({ near, far }) => [[near, far], [far, near]])))
      await expect(row.getByText('동작에 쓸 앞팔과 뒷팔을 바꿈 · 부위 다시 확정 필요', { exact: true })).toBeInViewport({ ratio: 1 })
      await shot(page, 'arms-after')
      await row.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect.poll(swaps).toEqual({})
      await expect(row.getByText('앞팔과 뒷팔이 바뀐 것 같음', { exact: true })).toBeVisible()
    }, 1280)
  } finally {
    await f.dispose()
  }
})

test('W233 · 앞뒤 다리를 바꾼 톨의 부위를 다시 확정한다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('w233-limb-confirm', { keepMotions: true })
  await forgetCut(await openAsset(fixture.library, assetId))
  const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), PARTS)
  const before = (await stage.latestVersion())!
  try {
    await open(async (page) => {
      await openParts(page, '톨')
      const row = card(page)
      await openCheck(page, '앞다리와 뒷다리가 바뀐 것 같음')
      await row.getByRole('button', { name: '앞뒤 다리 바꾸기', exact: true }).click()
      await expect(row.getByRole('button', { name: '되돌리기', exact: true })).toBeEnabled()
      const next = page.locator('.ws-next')
      // A body of the old form keeps no first cut, so its parts are cut again; the swap stays.
      await expect(next).toHaveText('관절과 부위 계산')
      await next.click()
      await page.getByRole('button', { name: '새로 자르기', exact: true }).click()
      await expect(next).toHaveText('몸 확인하고 확정', { timeout: 60_000 })
      await expect(row.getByText('동작에 쓸 앞다리와 뒷다리를 바꿈 · 부위 다시 확정 필요', { exact: true })).toBeVisible()
      await next.click()
      await expect.poll(async () => (await stage.latestVersion())!.version, { timeout: 30_000 }).toBe(before.version + 1)
      expect((await stage.latestVersion())!.document.motionLimbSwaps).toMatchObject({ leg_l_up: 'leg_r_up', foot_r: 'foot_l' })
      await expect(row.getByText('동작에 쓸 앞다리와 뒷다리를 바꿈', { exact: true })).toBeVisible()
      await expect(row.getByRole('button', { name: '되돌리기', exact: true })).toBeEnabled()
      await shot(page, 'confirmed-after')
      // Now every draft is here: undone, checked and confirmed again without another cut.
      await row.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(row.getByRole('button', { name: '앞뒤 다리 바꾸기', exact: true })).toBeEnabled()
      await expect(next).toHaveText('몸 확인하고 확정', { timeout: 30_000 })
      await next.click()
      await expect.poll(async () => (await stage.latestVersion())!.version, { timeout: 30_000 }).toBe(before.version + 2)
      expect((await stage.latestVersion())!.document.motionLimbSwaps).toBeUndefined()
    })
  } finally {
    await fixture.dispose()
  }
})
