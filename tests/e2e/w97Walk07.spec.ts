import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { listMannequinLibrary, openLibraryDoc, readLibraryVersion } from '../../src/core/mannequinLibrary'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { armHands, weaponBoneOf } from '../../src/core/methods/pixel/weaponBone'
import { rigLayer } from '../../src/core/stages/rigStages'
import { setRigWeapon } from '../../src/core/stages/rigWeapon'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { confirmPoseTask, preparePose } from '../../src/core/stages/poseTaskWork'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { decodePng } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { readMotion } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'
import { MOTIONS_IPC, type MotionView } from '../../src/shared/motions'
import { EDITOR_IPC } from '../../src/shared/api'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { CHARACTER_TASK_IPC, type CharacterTaskTarget } from '../../src/shared/characterTasks'
import { appWithRules, pauseIpc, writeTestSettings } from './taskFixture'
import { SWING_PLAN, tallCopy, WALK_PLAN_6 } from './w81AssetFixture'
import { openSheetSource, currentStage, expectMotion, openStage } from './w82Tabs'
import { planAndDraw } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding', 'python')

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true })
// W99 k4: an AI-planned motion's cuts are added, deleted and moved in the plan (the cut row's buttons).
const planStructureWhy = '계획한 동작의 컷 수와 순서는 작업 화면 컷 줄의 「컷 추가」 「컷 삭제」 ◀ ▶로 바꿉니다.'
const shot = (page: Page, info: TestInfo, name: string) => {
  const file = `07-${name}.png`
  const output = process.env.W97_WALK_SHOTS
  return page.screenshot({ path: output ? join(output, file) : info.outputPath(file) })
}

async function chooseMotion(page: Page, name: string | RegExp) {
  await page.locator('.ws-crumb-menu').first().click()
  await page.getByRole('menuitemcheckbox', { name, exact: true }).click()
}

async function makeWalk(page: Page) {
  await button(page, '톨').first().click()
  await planAndDraw(page, '걷기')
  await expectMotion(page, '걷기', 90_000)
}

async function confirmWalk(page: Page) {
  await page.locator('.ws-next').and(page.getByRole('button', { name: /검토 요청/ })).click()
  await page.locator('.ws-next').and(button(page, '걷기 확정')).click({ timeout: 60_000 })
  await expect.poll(async () => [
    await page.locator('.ws-state').textContent(),
    await page.locator('.ws-next').textContent(),
    ...await page.locator('.ws-note').allTextContents()
  ].join(' / '), { timeout: 15_000 }).toMatch(/1판 확정|확정한 1판과 같아/)
}

async function openDesign(page: Page) {
  await openStage(page, /^시안$/)
  await expect(page.locator('[data-workspace-design]')).toBeVisible()
}

async function openBodyRefit(page: Page) {
  await button(page, '몸 다시 맞추기').click()
  const dialog = page.getByRole('dialog', { name: '몸 다시 맞추기' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('미리보기 만드는 중', { exact: true })).toHaveCount(0, { timeout: 45_000 })
  return dialog
}

async function cutBodyWithBaseline(asset: AssetHandle) {
  const target: CharacterTaskTarget = { root: asset.lib.root, assetId: asset.meta.assetId, taskId: 'pose' }
  const options = { pythonPath: process.env.AIXEL_TEST_PYTHON }
  // The copied onboarding body predates the stored starting cut that the refit preview needs.
  await preparePose(target, { kind: 'calculate', newCut: true }, options)
  const { pose } = await readCharacterTasks(target)
  if (pose?.recut) {
    await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: pose.recut.sourceHash } }, options)
  }
  const ready = await readCharacterTasks(target)
  const { confirmHash, confirmWhy } = ready.tasks.find(task => task.id === 'pose')!
  expect(confirmHash, confirmWhy ?? '몸을 확정할 수 있어야 합니다.').toBeTruthy()
  const reason = ready.pose?.confirmReason
  await confirmPoseTask(target, {
    confirmHash: confirmHash!,
    ...(reason && { note: { reason: '시험용 몸의 관절과 부위를 확인했습니다.', checks: reason.checks } })
  })
}

async function confirmPose(page: Page, words: string) {
  const next = page.locator('.ws-next')
  const state = page.locator('.ws-state')
  const confirm = next.and(button(page, /^(?:자세 확정|몸 확인하고 확정)$/))
  const reason = page.getByRole('textbox', { name: '확정 까닭' })
  const calculate = next.and(button(page, '관절과 부위 계산'))
  const review = next.and(button(page, /^(?:자세 확인으로|부위로)$/))
  const recut = page.getByRole('button', { name: /^새로 자르기(?: · .*)?$/ }).first()
  const keep = button(page, '유지하며 자르기').first()
  if (await next.and(button(page, '뒤 단계 이어서 만들기')).isVisible()) await openStage(page, /^부위$/)
  await expect.poll(async () => {
    for (const option of [calculate, keep, recut, review]) {
      if (await option.isVisible() && await option.isEnabled()) {
        await option.click()
        break
      }
    }
    if (await reason.isVisible() || (await confirm.isVisible() && await confirm.isEnabled())) return '확정 가능'
    return [await state.textContent(), await page.locator('.ws-note').allTextContents(), await next.allTextContents()].flat().join(' / ')
  }, { timeout: 25_000 }).toBe('확정 가능')
  if (await reason.isVisible()) await reason.fill(words)
  await confirm.click({ timeout: 30_000 })
  if (await reason.isVisible()) {
    await reason.fill(words)
    await confirm.click()
  }
  await expect(state).toHaveText(/^자세 확정(?! 전)/, { timeout: 30_000 })
}

async function makeSwing(page: Page, setPlan: (plan: typeof SWING_PLAN) => Promise<void>) {
  await setPlan(SWING_PLAN)
  await chooseMotion(page, '새 동작 · 공격')
  await openSheetSource(page)
  await page.getByRole('textbox', { name: '만들 동작 이름' }).fill('등불 휘두르기')
  await planAndDraw(page, '등불 휘두르기')
  await expectMotion(page, '등불 휘두르기', 90_000)
}

async function paintTouch(page: Page, asset: AssetHandle, touch: StageStore<PixelDocument>) {
  const before = (await touch.readDraft()).document
  const frame = before.frames[0].id
  const pixels = await renderFrame(before, { blobs: asset.blobs }, frame, BODY_KINDS)
  await button(page, '직접 칠하기').click()
  await button(page, '연필').first().click()
  const hit = page.locator('.ed-hit').first()
  const size = (await hit.boundingBox())!
  await hit.click({ position: { x: size.width * 27.5 / 64, y: size.height * 20.5 / 64 } })
  await expect.poll(async () => {
    const updated = await renderFrame((await touch.readDraft()).document, { blobs: asset.blobs }, frame, BODY_KINDS)
    return Buffer.from(updated.data).equals(Buffer.from(pixels.data))
  }).toBe(false)
}

const pixelsOf = async (asset: AssetHandle, document: PixelDocument, cut = document.frames[0].id) =>
  (await renderFrame(document, { blobs: asset.blobs }, cut, BODY_KINDS)).data

async function weaponHand(joints: StageStore<PixelDocument>) {
  const skeleton = rigLayer((await joints.readDraft()).document)?.skeleton
  if (!skeleton) throw new Error('톨의 관절 작업본에 뼈대가 없습니다')
  return armHands(skeleton).find(({ hand }) => hand === weaponBoneOf(skeleton)?.parent)?.arm
}

function weaponJoint(document: PixelDocument) {
  const skeleton = rigLayer(document)?.skeleton
  const bone = skeleton && weaponBoneOf(skeleton)
  return bone && { parent: bone.parent, tip: skeleton.tips[bone.id] }
}

async function editWeapon(joints: StageStore<PixelDocument>, add: boolean) {
  await setRigWeapon({ root: joints.asset.lib.root, assetId: joints.asset.meta.assetId, stageId: joints.stageId }, {
    add, documentHash: documentHash((await joints.readDraft()).document)
  })
}

for (const leave of [false, true]) test(leave ? '7-1. 손질 확정을 기다리며 라이브러리로 이동' : '7-1. 직접 칠한 픽셀을 손질 판으로 확정', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W97 픽셀 손질 확정')
  try {
    const asset = await openAsset(fixture.library, assetId)
    if (!leave) await cutBodyWithBaseline(asset)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const previous = await touch.latestVersion()
    const python = join(fixture.userData, 'cleanup-python')
    const hold = join(fixture.userData, 'hold-cleanup')
    const started = join(fixture.userData, 'cleanup-started')
    // Let the real calculation finish after the user has painted and returned.
    await writeFile(hold, '')
    await writeFile(join(fixture.userData, 'python-path'), process.env.AIXEL_TEST_PYTHON ?? 'python3')
    await writeFile(python, `#!/bin/sh
dir="$(dirname "$0")"
case "$3" in
  */aixel-cleanup-*)
    touch "$dir/cleanup-started"
    while [ -f "$dir/hold-cleanup" ]; do sleep 0.05; done
    ;;
esac
exec "$(cat "$dir/python-path")" "$@"
`, { mode: 0o755 })
    await writeTestSettings(fixture.userData, { agyDraw: false, pythonPath: python })
    await open(async (page, app) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await makeWalk(page)
      const workspace = page.locator('[data-workspace-touch]')
      try {
        await openStage(page, /^손질/)
        await expect.poll(() => existsSync(started)).toBe(true)
        await paintTouch(page, asset, touch)
        await button(page, '픽셀 손질로 돌아가기').click()
        await expect(workspace).toBeVisible()
      } finally {
        await rm(hold, { force: true })
      }
      await expect(workspace.locator('.ws-tools').getByRole('button', { name: '직접 칠하기' })).toBeEnabled()
      const confirm = page.locator('.ws-next').and(button(page, '픽셀 손질 확정'))
      await expect(confirm).toBeEnabled()
      if (!leave) await shot(page, testInfo, '01-touch-confirm-ready')
      const painted = await pixelsOf(asset, (await touch.readDraft()).document)
      if (leave) await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(channel)!
        let ready = false
        ipcMain.on('test:touch-confirm-ready', (_event, reply: (pending: boolean) => void) => reply(ready))
        handlers.set(channel, async (...args) => {
          const result = await original(...args)
          const release = new Promise<void>((resolve) => ipcMain.once('test:touch-confirm-release', () => resolve()))
          ready = true
          await release
          return result
        })
      }, CHARACTER_TASK_IPC.confirmTask)
      await confirm.click()
      if (leave) {
        await expect.poll(() => app.evaluate(({ ipcMain }) => {
          let ready = false
          ipcMain.emit('test:touch-confirm-ready', null, (pending: boolean) => { ready = pending })
          return ready
        })).toBe(true)
        await button(page, '라이브러리').click()
        await expect(page.locator('.lib-main')).toBeVisible()
        await app.evaluate(({ ipcMain }) => ipcMain.emit('test:touch-confirm-release'))
      }
      await expect.poll(async () => (await touch.latestVersion())?.version).toBe((previous?.version ?? 0) + 1)
      expect(await pixelsOf(asset, (await touch.latestVersion())!.document)).toEqual(painted)
      if (leave) {
        // The stored version is already present while the reply is held back.
        await page.waitForTimeout(500)
        await expect(page.locator('.lib-main')).toBeVisible()
        return
      }
      await expect(currentStage(page)).toHaveText('손질')
      await openStage(page, /^관절$/)
      await expect(currentStage(page)).toHaveText('관절')
      const refit = await openBodyRefit(page)
      for (const label of ['새 판 쓰기 · 편집 유지', '이전 판 그대로', '처음부터 다시']) {
        await expect(refit.getByRole('button', { name: label, exact: true })).toBeEnabled()
      }
      await shot(page, testInfo, '01-touch-confirmed')
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-3. 휘두르기 컷 수와 순서는 편집기에서 고정', async ({}, testInfo) => {
  test.setTimeout(150_000)
  const { fixture, assetId, open, setPlan } = await tallCopy('W97 휘두르기 컷 복제')
  try {
    await open(async page => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await makeWalk(page)
      await makeSwing(page, setPlan)
      const asset = await openAsset(fixture.library, assetId)
      const store = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['등불 휘두르기'])
      const cuts = page.locator('.wt-cut')
      await expect(cuts).toHaveCount(4)
      expect((await store.readDraft()).document.frames).toHaveLength(4)
      await cuts.last().click()
      await button(page, '편집').click()
      const duplicate = page.getByRole('menuitem', { name: '컷 복제', exact: true })
      await expect(duplicate).toBeDisabled()
      await expect(duplicate).toHaveAttribute('title', planStructureWhy)
      for (const name of ['빈 컷 추가', '컷을 앞으로 옮기기', '컷을 뒤로 옮기기', '컷 삭제']) {
        await expect(page.getByRole('menuitem', { name, exact: true })).toBeDisabled()
      }
      await shot(page, testInfo, '03-swing-controls-disabled')
      await button(page, '편집').click()
      await expect(button(page, '컷 더하기')).toBeDisabled()
      await expect(cuts).toHaveCount(4)
      expect((await store.readDraft()).document.frames).toHaveLength(4)

      await chooseMotion(page, '새 동작 · 공격')
      const name = '등불 휘두르기 5컷'
      await openSheetSource(page)
      await page.getByRole('textbox', { name: '만들 동작 이름' }).fill(name)
      await page.locator('.ws-crumb-menu').first().click()
      await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '동작 편집기에서 열기' }).click()
      await page.getByRole('listitem', { name: '컷 4' }).click()
      const plan = (await listMannequinLibrary(fixture.library)).find(item => item.kind === 'motion' && item.name === name)!
      const cutIds = async () => ((await openLibraryDoc(fixture.library, 'motion', plan.id)).document as MotionDoc).cuts.map(cut => cut.id)
      const original = await cutIds()
      expect(original).toHaveLength(4)
      await button(page, '더 보기').click()
      const values = page.getByRole('group', { name: '컷 값' })
      await values.getByRole('button', { name: '뒤에 더하기', exact: true }).click()
      await expect.poll(cutIds).toHaveLength(5)
      const added = (await cutIds())[4]
      expect(original).not.toContain(added)
      await values.getByRole('button', { name: '앞으로', exact: true }).click()
      const reordered = [...original.slice(0, 3), added, original[3]]
      await expect.poll(cutIds).toEqual(reordered)
      await button(page, '판 확정').click()
      const version = (plan.version ?? 0) + 1
      await expect(page.getByText(`확정한 ${version}판`, { exact: true })).toBeVisible()
      const confirmed = await readLibraryVersion(fixture.library, 'motion', plan.id, version) as MotionDoc
      expect(confirmed.cuts.map(cut => cut.id)).toEqual(reordered)
      await shot(page, testInfo, '03-source-plan-five-cuts')
      await button(page, '동작').click()
      await chooseMotion(page, `내 동작 · ${name} · 5컷`)
      await page.locator('.ws-next').click()
      await expectMotion(page, name, 90_000)
      await expect(cuts).toHaveCount(5)
      const updatedAsset = await openAsset(fixture.library, assetId)
      const newMotion = new StageStore<PixelDocument>(updatedAsset, 'motion-' + updatedAsset.meta.motions[name])
      expect((await newMotion.readDraft()).document.frames).toHaveLength(5)
      expect((await store.readDraft()).document.frames).toHaveLength(4)
      await shot(page, testInfo, '03-character-motion-five-cuts')
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-5. 관절 편집기에서 무기 관절 만들기', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W97 무기 관절 만들기')
  try {
    const joints = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '05-joints')
    if (await weaponHand(joints)) await editWeapon(joints, false)
    await open(async page => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await button(page, '톨').first().click()
      await openStage(page, /^관절/)
      await expect(page.locator('.wt-cut')).toHaveCount(1)
      await page.locator('.ws-timeline .wt-row-name').getByText('오른 손목', { exact: true }).last().click()
      await expect(page.locator('.ed-point-strong')).toHaveCount(1)
      expect(await weaponHand(joints)).toBeUndefined()
      const weapon = button(page, '무기 관절 만들기')
      await expect(weapon).toBeEnabled()
      await shot(page, testInfo, '05-weapon-action')
      await weapon.click()
      await expect.poll(() => weaponHand(joints), { timeout: 2_000 }).toBe('right')
      await expect(weapon).toHaveCount(0)
      await expect(page.locator('.ws-timeline .wt-row-name').getByText('무기 끝', { exact: true })).toBeVisible()
      await shot(page, testInfo, '05-weapon-made')
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-7. 작업본을 복원하는 동안 연 동작 메뉴가 유지된다', async () => {
  const { fixture, open } = await tallCopy('W97 복원 중 동작 메뉴', { keepMotions: true })
  try {
    await open(async (page, app) => {
      const tori = button(page, '톨').first()
      await tori.click()
      await chooseMotion(page, /^걷기/)
      await expectMotion(page, '걷기')
      await button(page, '라이브러리').click()
      const gate = await pauseIpc(app, EDITOR_IPC.open)
      const motionMenu = page.getByRole('menu', { name: '동작' })
      const walk = motionMenu.getByRole('menuitemcheckbox', { name: /^걷기/ })
      try {
        await tori.click()
        await gate.wait()
        await expect(page.getByText('작업본 읽는 중…', { exact: true })).toBeVisible()
        await page.locator('.ws-crumb-menu').first().click()
        await expect(walk).toBeVisible()
      } finally {
        await gate.resume()
      }
      await expectMotion(page, '걷기')
      await expect(walk).toBeVisible()
      await walk.click()
      await expect(motionMenu).toBeHidden()
      await expectMotion(page, '걷기')
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-8. 컷 계획을 바꾸고 복원하는 동안 연 동작 메뉴가 유지된다', async () => {
  test.setTimeout(90_000)
  const { fixture, open, setPlan } = await tallCopy('W97 복원 중 검사와 동작 메뉴')
  try {
    await setPlan(WALK_PLAN_6)
    await open(async (page, app) => {
      await makeWalk(page)
      // Keep the real plan and editor IPC, but make the inspection button deterministic.
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(channel)!
        handlers.set(channel, async (...args) => {
          const view = await original(...args) as MotionView
          return view.name === '걷기' && view.draftHash
            ? { ...view, canConfirm: false, drawnBlocks: ['복원 시험에서 막힌 곳'] }
            : view
        })
      }, MOTIONS_IPC.open)
      await button(page, '라이브러리').click()
      await button(page, '톨').first().click()
      await expectMotion(page, '걷기')
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      await page.locator('.ws-next').and(button(page, '막힌 곳 보기')).click()
      await expect(checks).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(checks).toBeHidden()

      const gate = await pauseIpc(app, EDITOR_IPC.open, { all: true })
      const walk = page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: /^걷기/ })
      try {
        await button(page, '컷 추가').click()
        await gate.wait()
        const loading = page.locator('.ws').filter({ has: page.locator('.ed-open-note') })
        await expect(loading).toBeVisible()
        await page.keyboard.press('Escape')
        await loading.locator('.ws-crumb-menu').first().click()
        await expect(walk).toBeVisible()
      } finally {
        await gate.resume()
      }
      await expectMotion(page, '걷기')
      await expect(walk).toBeVisible()
      await expect(checks).toBeHidden()
    })
  } finally {
    await fixture.dispose()
  }
})

test('7. 동작 바꾸기, 컷 고치기, 무기 관절 맞추기', async ({}, testInfo) => {
  test.setTimeout(420_000)
  const { fixture, assetId, open, setPlan } = await tallCopy('W97 토리와 동작 고치기')
  try {
    const stage = async (id: string) => new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), id)
    await open(async (page, app) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const next = page.locator('.ws-next')
      const action = (name: string | RegExp) => next.and(page.getByRole('button', { name, exact: true }))
      const state = page.locator('.ws-state')
      const cuts = page.locator('.wt-cut')
      const playback = (name: string) => page.locator('.wt-controls').getByRole('button', { name, exact: true })
      const capture = (name: string, target = page) => shot(target, testInfo, name)
      const menu = (name: string | RegExp) => chooseMotion(page, name)
      const edit = async (name: string) => {
        await button('편집').click()
        return page.getByRole('menuitem', { name, exact: true })
      }
      const reopen = async () => {
        await button('라이브러리').click()
        return () => button('톨').first().click()
      }
      const paint = async () => {
        await page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true }).click()
        const hit = page.locator('.ed-hit').first()
        const rect = (await hit.boundingBox())!
        await hit.click({ position: { x: rect.width / 2, y: rect.height * 0.15 } })
      }

      await setPlan(WALK_PLAN_6)
      await cutBodyWithBaseline(await openAsset(fixture.library, assetId))
      await makeWalk(page)
      await confirmWalk(page)
      await makeSwing(page, setPlan)

      await test.step('「손질」 → 「픽셀 손질 확정」 → 「새 판 쓰기 · 편집 유지」, 「이전 판 그대로」, 「처음부터 다시」', async () => {
        await openStage(page, /^손질/)
        const source = await openAsset(fixture.library, assetId)
        const touch = new StageStore<PixelDocument>(source, '04-touch')
        const previous = await touch.latestVersion()
        const model = await stage(MANNEQUIN_STAGE)
        const fit = mannequinLayer((await model.readDraft()).document)?.layer.mannequin
        expect(fit).toBeDefined()
        await paintTouch(page, source, touch)
        await capture('01-pixel-touched')
        await button('픽셀 손질로 돌아가기').click()

        const newDocument = (await touch.readDraft()).document
        const painted = await pixelsOf(source, newDocument)
        await action('픽셀 손질 확정').click()
        const touchVersion = (previous?.version ?? 0) + 1
        await expect.poll(async () => (await touch.latestVersion())?.version).toBe(touchVersion)
        expect(await pixelsOf(source, (await touch.latestVersion())!.document)).toEqual(painted)
        const expectChoices = async () => {
          const dialog = await openBodyRefit(page)
          for (const label of ['새 판 쓰기 · 편집 유지', '이전 판 그대로', '처음부터 다시']) {
            await expect(dialog.getByRole('button', { name: label, exact: true })).toBeEnabled()
          }
          return dialog
        }
        await expect(currentStage(page)).toHaveText('손질')
        await openStage(page, /^관절$/)
        await expect(currentStage(page)).toHaveText('관절')
        const fromTouch = await expectChoices()
        await capture('01-pose-choices')
        await fromTouch.getByRole('button', { name: '닫기', exact: true }).click()
        await openStage(page, /^손질$/)
        await expect(page.locator('[data-workspace-touch]')).toBeVisible()
        await openStage(page, /^관절$/)
        await (await expectChoices()).getByRole('button', { name: '닫기', exact: true }).click()
        await openDesign(page)
        await openStage(page, /^관절$/)
        const fromDesign = await expectChoices()
        await capture('01-pose-from-design')

        for (const [label, fresh] of [['이전 판 그대로', false], ['처음부터 다시', true]] as const) {
          const copy = await tallCopy('W97 ' + label)
          try {
            const asset = await openAsset(copy.fixture.library, copy.assetId)
            const copyTouch = new StageStore<PixelDocument>(asset, '04-touch')
            const oldTouch = (await copyTouch.latestVersion())!
            const modelStage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
            const jointStage = new StageStore<PixelDocument>(asset, '05-joints')
            const partStage = new StageStore<PixelDocument>(asset, '06-parts')
            const [oldModel, oldJoints, oldParts] = await Promise.all([modelStage, jointStage, partStage].map(store => store.latestVersion()))
            const priorModel = await modelStage.readDraft()
            if (fresh) await copy.open(async (posePage, copyApp) => {
              await copyApp.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
              await makeWalk(posePage)
              await confirmWalk(posePage)
            })
            const copyDraft = await copyTouch.readDraft()
            await cp(source.blobs.dir, asset.blobs.dir, { recursive: true })
            await copyTouch.replaceDraft(newDocument, 'human', copyDraft.origin ?? { inputs: [], startedFrom: null }, copyDraft)
            const newTouch = await copyTouch.commitVersion('human')
            await copy.open(async (posePage, copyApp) => {
              await posePage.setViewportSize({ width: 1440, height: 900 })
              await copyApp.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
              await posePage.getByRole('button', { name: '톨', exact: true }).first().click({ timeout: 30_000 })
              await openStage(posePage, /^관절$/)
              const dialog = await openBodyRefit(posePage)
              await dialog.getByRole('button', { name: label, exact: true }).click()
              if (fresh) await dialog.getByRole('button', { name: '모형부터 다시', exact: true }).click()
              await expect(dialog).toHaveCount(0)
              if (fresh) {
                await expect.poll(async () => (await modelStage.readDraft()).origin?.pose).toMatchObject({
                  touch: { version: newTouch.version }, fresh: true
                })
                expect(await pixelsOf(asset, (await modelStage.readDraft()).document)).toEqual(painted)
                await openStage(posePage, /^모형$/)
                await posePage.locator('.ws-crumb-menu').filter({ hasText: '모형' }).click()
                await posePage.getByRole('menuitem', { name: '처음 모형 그대로 쓰기' }).click()
                await confirmPose(posePage, '새 손질 판의 모형과 관절, 부위를 확인했습니다.')
              }
              await openDesign(posePage)
              await openStage(posePage, /^관절$/)
              await expect(posePage.getByRole('button', { name: '몸 다시 맞추기', exact: true })).toHaveCount(0)
              const [savedModel, savedJoints, savedParts] = await Promise.all([modelStage, jointStage, partStage].map(store => store.latestVersion()))
              const basis = posePage.locator('.ws-bar-tools').getByText(/픽셀 손질 \d+판 기준 · 최신 아님/)
              if (fresh) {
                expect(savedModel!.version).toBe(oldModel!.version + 1)
                expect(savedJoints!.version).toBe(oldJoints!.version + 1)
                expect(savedParts!.version).toBe(oldParts!.version + 1)
                expect(savedModel!.inputs).toEqual([versionRef(asset, newTouch)])
                expect(savedJoints!.inputs).toEqual([versionRef(asset, newTouch), versionRef(asset, savedModel!)])
                expect(savedParts!.inputs).toEqual([versionRef(asset, savedJoints!)])
                await expect(basis).toHaveCount(0)
                const latestAsset = await openAsset(copy.fixture.library, copy.assetId)
                const walk = new StageStore<PixelDocument>(latestAsset, 'motion-' + latestAsset.meta.motions['걷기'])
                expect((await readMotion(walk)).source).toEqual(versionRef(asset, oldParts!))
                const walkStep = posePage.getByRole('navigation', { name: '단계 지도' })
                  .getByRole('button', { name: /^걷기.*앞 단계에 새 판이 있다/ })
                await expect(walkStep.getByRole('img', { name: /어느 판을 쓸지 골라 주세요/ })).toBeVisible()
              } else {
                expect((await modelStage.readDraft()).document).toEqual(priorModel.document)
                expect(savedModel).toEqual(oldModel)
                expect(savedJoints).toEqual(oldJoints)
                expect(savedParts).toEqual(oldParts)
                expect(savedModel!.inputs).toContainEqual(versionRef(asset, oldTouch))
                await expect(basis).toHaveText(`픽셀 손질 ${oldTouch.version}판 기준 · 최신 아님`)
              }
              await capture(fresh ? '01-pose-fresh' : '01-pose-previous', posePage)
            })
          } finally {
            await copy.fixture.dispose()
          }
        }
        await fromDesign.getByRole('button', { name: '새 판 쓰기 · 편집 유지', exact: true }).click()
        await expect(fromDesign).toHaveCount(0)
        await expect.poll(async () => (await model.readDraft()).origin?.pose?.touch.version).toBe(touchVersion)
        const fitted = (await model.readDraft()).document
        expect(await pixelsOf(source, fitted)).toEqual(painted)
        expect(mannequinLayer(fitted)?.layer.mannequin).toEqual(fit)
        await capture('01-pose-kept')
        const parts = await stage('06-parts')
        const previousParts = (await parts.latestVersion())!.version
        await confirmPose(page, '칠한 픽셀과 기존 모형 맞춤을 확인했습니다.')
        await expect.poll(async () => (await parts.latestVersion())?.version).toBe(previousParts + 1)
        expect(await pixelsOf(source, (await model.latestVersion())!.document)).toEqual(painted)
        const walkStep = page.getByRole('navigation', { name: '단계 지도' })
          .getByRole('button', { name: /^걷기.*앞 단계에 새 판이 있다/ })
        await expect(walkStep.getByRole('img', { name: /어느 판을 쓸지 골라 주세요/ })).toBeVisible()
        await capture('01-old-motion')
      })

      await test.step('「새 기준 고르기」 → 「새 기준으로 만들기」', async () => {
        const parts = await stage('06-parts')
        const newBasis = versionRef(parts.asset, (await parts.latestVersion())!)
        const store = await stage('motion-' + parts.asset.meta.motions['걷기'])
        const oldBasis = (await readMotion(store)).source
        expect(oldBasis).not.toEqual(newBasis)
        if (!(await page.locator('.ws-crumb-menu').first().textContent())?.includes('걷기')) await menu(/^걷기/)
        await expectMotion(page, '걷기')
        await expect(next).toHaveText('새 기준 고르기')
        const thumb = page.locator('.wt-cell img').first()
        await expect(thumb).toBeVisible()
        await capture('02-walking-thumbnail')
        await expect.soft(thumb).toHaveCSS('object-fit', 'contain', { timeout: 1_000 })
        const keep = button('옛 기준 그대로 쓰기')
        await keep.click()
        await expect(next).not.toHaveText('새 기준 고르기')
        await expect.poll(() => readMotion(store)).toMatchObject({ source: oldBasis, keptThrough: newBasis })
        await page.locator('.ws-bar-tools').getByRole('button', { name: '새 기준 고르기', exact: true }).click()
        await expect(next).toHaveText('새 기준으로 만들기 · AI')
        await capture('02-new-basis')
        // W99 k4: 계획한 동작은 새 기준 그림으로 시트 한 장을 다시 그린다(이어서 만들기 없음).
        await action('새 기준으로 만들기 · AI').click()
        await action('받기').click({ timeout: 60_000 })
        await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
        // Inspection becomes available when the motion and editor have both read the accepted draft.
        await page.locator('.ws-checks-btn').click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        await expect(checks.getByRole('button', { name: '다시 검사', exact: true })).toBeEnabled()
        await checks.getByRole('button', { name: '닫기', exact: true }).click()
        await expect(cuts).toHaveCount(6)
        await expect(next).not.toHaveText(/새 기준|이어서 만들기|받기/)
        expect((await store.readDraft()).origin?.inputs).toContainEqual(newBasis)
      })

      await test.step('동작 편집기의 컷 수 안내, 컷 시간, 「레이어 더하기」', async () => {
        await menu(/^등불 휘두르기/)
        await expectMotion(page, '등불 휘두르기')
        await button('옛 기준 그대로 쓰기').click()
        await cuts.last().click()
        const duration = page.getByRole('textbox', { name: '컷 4 시간(ms)' })
        await button('컷 4 시간 직접 적기').click()
        await duration.fill('200')
        await duration.press('Enter')
        await expect(button('컷 4 시간 직접 적기')).toHaveText('200ms')
        const store = await stage('motion-' + (await openAsset(fixture.library, assetId)).meta.motions['등불 휘두르기'])
        const asset = store.asset
        const before = await store.readDraft()
        const copy = await edit('컷 복제')
        await expect(copy).toBeDisabled()
        await expect(copy).toHaveAttribute('title', planStructureWhy)
        await expect(cuts).toHaveCount(4)
        await button('편집').click()
        await (await edit('레이어 더하기')).click()
        await expect(page.locator('.wt-row-name').filter({ hasText: '새 레이어' }).first()).toBeVisible()
        await cuts.nth(2).click()
        const paintedCut = before.document.frames[2].id
        const unpainted = await pixelsOf(asset, before.document, paintedCut)
        await paint()
        await expect.poll(async () => Buffer.from(await pixelsOf(asset, (await store.readDraft()).document, paintedCut)).equals(unpainted)).toBe(false)
        const repeat = playback('반복')
        if (await repeat.getAttribute('aria-pressed') === 'false') await repeat.click()
        await playback('재생').click()
        await expect(playback('멈춤')).toBeVisible()
        await playback('멈춤').click()
        await expect.poll(async () => {
          const { document } = await store.readDraft()
          return {
            duration: document.frames[3].durationMs,
            layer: document.layers.find(layer => layer.name === '새 레이어')?.kind
          }
        }).toEqual({ duration: 200, layer: 'pixel' })
        await capture('03-swing-edited')
      })

      await test.step('「고른 컷만 다시 요청」 → 「다시 요청 · N컷」 → 「받기」', async () => {
        await menu(/^걷기/)
        await expectMotion(page, '걷기')
        const asset = await openAsset(fixture.library, assetId)
        const store = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
        const original = (await store.readDraft()).document
        const cutIds = original.frames.map(frame => frame.id)
        const selected = cutIds[2]
        const beforePixels = await pixelsOf(asset, original, selected)
        await cuts.nth(2).click()
        const runOptions = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
        const editorScope = runOptions.getByRole('combobox', { name: '범위' })
        await button('다시 요청 · AI').click()
        await expect(editorScope.locator('option:checked')).toHaveText('현재 컷 3')
        await capture('04-current-cut-toolbar')
        await editorScope.selectOption('all')
        await expect(editorScope.locator('option:checked')).toHaveText('모든 컷')
        await page.keyboard.press('Escape')
        await (await edit('고른 컷만 다시 요청')).click()
        const workScope = page.getByRole('combobox', { name: '범위' })
        await expect(workScope.locator('option:checked')).toHaveText('현재 컷 3')
        const cut4 = page.getByRole('checkbox', { name: '컷 4 고르기', exact: true })
        await cut4.check()
        await expect.soft(workScope.locator('option:checked')).toHaveText('고른 컷 4', { timeout: 2_000 })
        await cut4.uncheck()
        await expect(workScope.locator('option:checked')).toHaveText('현재 컷 3')
        await workScope.selectOption('all')
        await expect(workScope.locator('option:checked')).toHaveText('모든 컷')
        await button('그만두기').click()
        await paint()
        await expect.poll(async () => Buffer.from(await pixelsOf(asset, (await store.readDraft()).document, selected)).equals(beforePixels)).toBe(false)
        const edited = (await store.readDraft()).document
        const editedPixels = await pixelsOf(asset, edited, selected)
        await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
        await button('다시 요청 · AI').click()
        await expect(editorScope.locator('option:checked')).toHaveText('고른 컷 3')
        await page.keyboard.press('Escape')
        await (await edit('고른 컷만 다시 요청')).click()
        const overwrite = page.getByRole('button', { name: /손질한 컷도$/ })
        await expect(overwrite).toHaveAttribute('aria-pressed', 'false')
        await expect(next).toHaveText('막힌 곳 보기')
        await expect(page.getByRole('textbox', { name: '고칠 곳과 이유' })).toBeDisabled()
        await next.click()
        await expect(page.locator('.ws-todo-warn')).toContainText('손질한 컷만')
        await page.keyboard.press('Escape')
        await overwrite.click()
        await expect(state).toContainText('고른 컷 3')
        await page.getByRole('textbox', { name: '고칠 곳과 이유' }).fill('머리 위 튀어나온 픽셀 정리')
        await expect(next).toHaveText('다시 요청 · 1컷 · AI')
        const size = page.viewportSize()!
        await page.setViewportSize({ width: 1280, height: size.height })
        await workScope.focus()
        await expect(button('그만두기')).toBeInViewport({ ratio: 1 })
        const ai = page.getByRole('region', { name: '지금 할 일' }).getByRole('button', { name: 'AI와 모델 고르기' })
        await expect(ai).toBeInViewport({ ratio: 1 })
        await ai.click()
        await expect(page.getByRole('combobox', { name: '실행할 AI' })).toBeInViewport({ ratio: 1 })
        await page.keyboard.press('Escape')
        await capture('04-one-cut-request')
        await page.setViewportSize(size)
        await next.click()
        const candidateImage = page.locator('.wa-candidate img')
        await expect(candidateImage).toBeVisible({ timeout: 90_000 })
        await expect(next).toHaveText('받기')
        const candidateSrc = (await candidateImage.getAttribute('src'))!
        expect(candidateSrc).toMatch(/^data:image\/png;base64,/)
        const candidate = decodePng(Buffer.from(candidateSrc.split(',')[1], 'base64'))
        await expect(page.locator('.ws-note')).toContainText('후보 · 컷 3')
        await capture('04-one-cut-candidate')
        const redo = () => page.evaluate(async ({ root, assetId, stageId }) => (await window.aixelRuns.assetRuns(root, assetId))
          .find(run => run.target.stageId === stageId && run.task.kind === 'redo' && run.task.redo.kind === 'cuts'),
        { root: fixture.library.root, assetId, stageId: store.stageId })
        await expect.poll(redo).toMatchObject({ task: { redo: { frameIds: [selected], overwriteHand: true } }, decision: 'waiting' })
        const takeCandidate = button('겹친 픽셀 후보로')
        if (await takeCandidate.isVisible()) await takeCandidate.click()
        await next.click()
        await expect(state).toContainText('후보를 받음')
        await expect.poll(redo).toMatchObject({ decision: 'accepted' })
        const after = (await store.readDraft()).document
        expect(after.frames.map(frame => frame.id)).toEqual(cutIds)
        expect(await pixelsOf(asset, after, selected)).not.toEqual(editedPixels)
        expect(await pixelsOf(asset, after, selected)).toEqual(candidate.data)
        for (const id of cutIds.filter(id => id !== selected)) {
          expect(await pixelsOf(asset, after, id)).toEqual(await pixelsOf(asset, edited, id))
        }
      })

      await test.step('「다시 검사」 → 「걷기 확정」 또는 이름이 붙은 「확정」', async () => {
        for (const motion of ['걷기', '등불 휘두르기']) {
          if (!(await page.locator('.ws-crumb-menu').first().textContent())?.includes(motion)) await menu(new RegExp('^' + motion))
          await expectMotion(page, motion)
          const repeat = playback('반복')
          if (await repeat.getAttribute('aria-pressed') === 'false') await repeat.click()
          await playback('재생').click()
          await playback('멈춤').click()
          await expect(playback('재생')).toBeEnabled()
          const handle = await openAsset(fixture.library, assetId)
          const stageId = 'motion-' + handle.meta.motions[motion]
          const store = await stage(stageId)
          const latest = await store.latestVersion()
          const version = (latest?.version ?? 0) + 1
          // The fake CLI can return the pixels already in the confirmed cut. Make a real edit before testing another confirmation.
          if (latest?.documentHash === documentHash((await store.readDraft()).document)) {
            await cuts.first().click()
            await paint()
            await expect.poll(async () => documentHash((await store.readDraft()).document)).not.toBe(latest.documentHash)
          }
          const target = { root: fixture.library.root, assetId, stageId }
          const checkRuns = () => page.evaluate(async ({ root, assetId, stageId }) => (await window.aixelRuns.assetRuns(root, assetId))
            .filter((run) => run.target.stageId === stageId && run.task.kind === 'check'), target)
          const checkIds = new Set((await checkRuns()).map((run) => run.runId))
          await page.locator('.ws-checks-btn').click()
          const checks = page.getByRole('dialog', { name: '검사 목록' })
          await checks.getByRole('button', { name: '다시 검사', exact: true }).click()
          await checks.getByRole('button', { name: '닫기', exact: true }).click()
          await expect.poll(async () => (await checkRuns()).find((run) => !checkIds.has(run.runId) && run.worker.type === 'app')?.state).toBe('done')
          const draftHash = documentHash((await store.readDraft()).document)
          const openMotion = () => page.evaluate((target) => window.aixelMotions.open(target), target)
          // Both motions were made from AI plans. The local check can finish before the workspace reads the edited draft.
          await action('검토 요청 · AI').click({ timeout: 30_000 })
          await expect.poll(async () => (await checkRuns()).find((run) => !checkIds.has(run.runId) && run.worker.type === 'cli')?.state).toBe('done')
          await expect.poll(async () => {
            const view = await openMotion()
            return view.review ? view.draftHash : null
          }).toBe(draftHash)
          const confirmLabel = new RegExp(`^(?:${motion} 확정|지적 남긴 채 확정)$`)
          await expect(next).toHaveText(confirmLabel)
          const view = await openMotion()
          const confirm = action(view.pictureIssueCount ? '지적 남긴 채 확정' : motion + ' 확정')
          const reason = page.getByRole('textbox', { name: '확정 까닭' })
          if (view.pictureIssueCount && view.reviewNo) await reason.fill('컷과 재생 결과를 확인했습니다.')
          if (view.pictureIssueCount) await capture('06-swing-checks')
          await confirm.click()
          const confirmed = new RegExp(`${version}판 확정|확정한 ${version}판과 같아`)
          const confirmWithReason = action('까닭 적고 확정')
          await expect.poll(async () => {
            if ((await confirmWithReason.isVisible()) || (await store.latestVersion())?.version === version) return '확정 진행'
            return [await state.textContent(), await next.textContent(), await page.locator('.ws-note').allTextContents()].flat().join(' / ')
          }).toBe('확정 진행')
          if (await confirmWithReason.isVisible()) {
            await reason.fill('컷과 재생 결과를 확인했습니다.')
            await confirmWithReason.click()
          }
          await expect.poll(async () => (await store.latestVersion())?.version).toBe(version)
          const accepted = await store.latestVersion()
          expect(accepted?.document.frames).toHaveLength(motion === '걷기' ? 6 : 4)
          if (view.pictureIssueCount) expect(accepted?.pictureIssueOverride).toMatchObject({ accepted: true, count: view.pictureIssueCount })
          const openTori = await reopen()
          await openTori()
          await menu(new RegExp('^' + motion))
          await expectMotion(page, motion)
          await expect(state, motion).toHaveText(confirmed)
          await capture(motion === '걷기' ? '06-walk-confirmed' : '06-swing-confirmed')
        }
      })

      await test.step('「무기 관절 만들기」 → 관절 편집기, 동작 편집기의 무기 각도', async () => {
        const joints = await stage('05-joints')
        const parts = await stage('06-parts')
        const oldParts = (await parts.latestVersion())!
        if (await weaponHand(joints)) {
          const openTori = await reopen()
          await editWeapon(joints, false)
          await openTori()
        }
        await openStage(page, /^관절/)
        await page.locator('.ws-timeline .wt-row-name').getByText('오른 손목', { exact: true }).last().click()
        expect(await weaponHand(joints)).toBeUndefined()
        const weapon = button('무기 관절 만들기')
        await weapon.click()
        await expect.poll(() => weaponHand(joints)).toBe('right')
        const initialWeapon = weaponJoint((await joints.readDraft()).document)!
        const weaponEnd = page.locator('.ws-timeline .wt-row-name').getByText('무기 끝', { exact: true })
        await weaponEnd.click()
        const point = page.locator('.ed-point-strong')
        await expect(point).toHaveCount(1)
        const bounds = (await point.boundingBox())!
        const cell = Number((await page.locator('.ws-info').innerText()).match(/(\d+)배/)?.[1] ?? 1)
        const x = bounds.x + bounds.width / 2
        const y = bounds.y + bounds.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 2 * cell, y, { steps: 4 })
        await page.mouse.up()
        const movedWeapon = { parent: initialWeapon.parent, tip: { ...initialWeapon.tip, x: initialWeapon.tip.x + 2 } }
        await expect.poll(async () => weaponJoint((await joints.readDraft()).document)).toEqual(movedWeapon)
        expect(movedWeapon).not.toEqual(weaponJoint(oldParts.document))
        await capture('05-right-hand-weapon')
        await openStage(page, /^관절$/)
        await confirmPose(page, '오른손 무기 관절과 부위를 확인했습니다.')
        await expect.poll(async () => (await parts.latestVersion())?.version).toBe(oldParts.version + 1)
        const savedJoints = (await joints.latestVersion())!
        const savedParts = (await parts.latestVersion())!
        expect(weaponJoint(savedJoints.document)).toEqual(movedWeapon)
        expect(weaponJoint(savedParts.document)).toEqual(movedWeapon)
        expect(savedParts.inputs).toEqual([versionRef(joints.asset, savedJoints)])
        await menu('새 동작 · 공격')
        const name = '등불 휘두르기 각도'
        await openSheetSource(page)
        await page.getByRole('textbox', { name: '만들 동작 이름' }).fill(name)
        await page.locator('.ws-crumb-menu').first().click()
        await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '동작 편집기에서 열기' }).click()
        await page.getByRole('listitem', { name: '컷 2' }).click()
        await button('더 보기').click()
        await expect(page.getByLabel('미리보기 모형')).toHaveValue(assetId)
        const options = page.getByRole('complementary', { name: '편집 옵션' })
        const values = options.getByRole('group', { name: '컷 값' })
        await expect(values).toContainText('무기 각도 °')
        const originalAngle = await values.getByRole('button', { name: '+45', exact: true }).getAttribute('aria-pressed')
        expect(originalAngle).toBe('false')
        const positiveAngle = values.getByRole('button', { name: '+45', exact: true })
        const negativeAngle = values.getByRole('button', { name: '-45', exact: true })
        await positiveAngle.click()
        await expect(positiveAngle).toHaveAttribute('aria-pressed', 'true')
        await options.getByRole('button', { name: '좌우 뒤집기', exact: true }).click()
        await expect(negativeAngle).toHaveAttribute('aria-pressed', 'true')
        await page.getByRole('listitem', { name: '컷 1' }).click()
        await expect(negativeAngle).toHaveAttribute('aria-pressed', 'false')
        await page.getByRole('listitem', { name: '컷 2' }).click()
        await expect(negativeAngle).toHaveAttribute('aria-pressed', 'true')
        const libraries = await listMannequinLibrary(fixture.library)
        const editedMotion = libraries.find(item => item.kind === 'motion' && item.name === name)
        expect(editedMotion).toBeDefined()
        await expect.poll(async () => {
          const motion = (await openLibraryDoc(fixture.library, 'motion', editedMotion!.id)).document as MotionDoc
          return motion.cuts.map(cut => cut.weaponAngle ?? 0).slice(0, 2)
        }).toEqual([0, -45])
        await negativeAngle.scrollIntoViewIfNeeded()
        await capture('05-weapon-angle')
      })
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-4. 다시 요청 분류 규칙이 없으면 이유를 보이고 고칠 곳을 직접 받는다', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, open } = await tallCopy('W97 다시 요청 분류 규칙')
  try {
    const cwd = await appWithRules(join(fixture.userData, '..', 'app'), (rules) => rm(join(rules, 'motionRedoReason.json')))
    await open(async (page) => {
      await makeWalk(page)
      await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
      await button(page, '편집').click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청', exact: true }).click()
      const problem = page.getByText('다시 요청 분류 규칙 파일이 없습니다.', { exact: true })
      await expect(problem).toBeVisible()
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유' })
      await expect(reason).toHaveValue('')
      await reason.fill('머리 위 튀어나온 픽셀 정리')
      await expect(problem).toBeVisible()
      await expect(button(page, '다시 요청 · 1컷 · AI')).toBeEnabled()
      await shot(page, testInfo, '04-missing-redo-rules')
    }, cwd)
  } finally {
    await fixture.dispose()
  }
})

test('7-6. 새 8컷 걷기에서 판 확정 응답을 기다렸다가 취소하고 다시 확정한다', async () => {
  const { fixture, assetId, open } = await tallCopy('W97 걷기 확정 대기')
  try {
    await open(async (page, app) => {
      await app.evaluate(({ ipcMain, dialog }) => {
        dialog.showMessageBox = async () => {
          const response = await new Promise<number>(resolve => {
            ipcMain.once('test:walk-choice', (_event, choice: number) => resolve(choice))
          })
          return { response, checkboxChecked: false }
        }
      })
      await makeWalk(page)
      const errors = await page.evaluate(root => window.aixelErrors.list(root), fixture.library.root)
      expect(errors.groups.filter(group => group.operation === EDITOR_IPC.open)).toEqual([])
      const next = page.locator('.ws-next')
      await next.and(page.getByRole('button', { name: /검토 요청/ })).click()
      await next.and(button(page, '걷기 확정')).click({ timeout: 60_000 })
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('test:walk-choice'))).toBe(1)
      await expect(next).toHaveText('확정 중')
      await expect(next).toBeDisabled()
      await expect(page.locator('.ws-state')).toContainText('확인 창에서 「판 확정」 또는 「그만두기」')
      const asset = await openAsset(fixture.library, assetId)
      const stage = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
      expect(await stage.latestVersion()).toBeNull()
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test:walk-choice', null, 1))
      await expect(next).toHaveText('걷기 확정')
      expect(await stage.latestVersion()).toBeNull()
      await next.click()
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('test:walk-choice'))).toBe(1)
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test:walk-choice', null, 0))
      await expect(page.locator('.ws-state')).toHaveText(/1판 확정|확정한 1판과 같아/)
      const version = await stage.latestVersion()
      expect(version?.version).toBe(1)
      expect(version?.document.frames).toHaveLength(8)
    })
  } finally {
    await fixture.dispose()
  }
})
