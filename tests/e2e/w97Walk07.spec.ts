import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { listMannequinLibrary, openLibraryDoc } from '../../src/core/mannequinLibrary'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { armHands, weaponBoneOf } from '../../src/core/methods/pixel/weaponBone'
import { rigLayer } from '../../src/core/stages/rigStages'
import { setRigWeapon } from '../../src/core/stages/rigWeapon'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { decodePng } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { readMotion } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { writeTestSettings } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, openStage } from './w82Tabs'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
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
  await page.locator('.ws-next').click()
  await expectMotion(page, '걷기', 90_000)
}

async function makeSwing(page: Page) {
  await chooseMotion(page, '새 동작 · 공격')
  await page.getByRole('textbox', { name: '만들 동작 이름' }).fill('등불 휘두르기')
  await page.locator('.ws-next').click()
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

async function editWeapon(joints: StageStore<PixelDocument>, add: boolean) {
  await setRigWeapon({ root: joints.asset.lib.root, assetId: joints.asset.meta.assetId, stageId: joints.stageId }, {
    add, documentHash: documentHash((await joints.readDraft()).document)
  })
}

test('7-1. 직접 칠한 픽셀을 손질 판으로 확정', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W97 픽셀 손질 확정')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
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
    await open(async page => {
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
      await shot(page, testInfo, '01-touch-confirm-blocked')
      const confirm = page.locator('.ws-next').and(button(page, '픽셀 손질 확정'))
      test.fail(true, 'walk-findings-walk-b.md 7-1 · 손질 화면으로 돌아가면 「픽셀 손질 확정」이 표시되지 않음')
      await expect(confirm).toBeEnabled()
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-3. 마지막 휘두르기 컷 복제', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W97 휘두르기 컷 복제')
  try {
    await open(async page => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await makeWalk(page)
      await makeSwing(page)
      const asset = await openAsset(fixture.library, assetId)
      const store = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['등불 휘두르기'])
      const cuts = page.locator('.wt-cut')
      await expect(cuts).toHaveCount(4)
      expect((await store.readDraft()).document.frames).toHaveLength(4)
      await cuts.last().click()
      await button(page, '편집').click()
      const duplicate = page.getByRole('menuitem', { name: '컷 복제', exact: true })
      await expect(duplicate).toBeEnabled()
      await duplicate.click()
      await shot(page, testInfo, '03-swing-fixed-cuts')
      test.fail(true, 'walk-findings-walk-b.md 7-3 · 「컷 복제」를 눌러도 기존 4컷이 유지됨')
      await expect.poll(async () => (await store.readDraft()).document.frames.length).toBe(5)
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
      await shot(page, testInfo, '05-joints')
      expect(await weaponHand(joints)).toBeUndefined()
      const weapon = button(page, '무기 관절 만들기')
      if (await weapon.isVisible()) await weapon.click()
      test.fail(true, 'walk-findings-walk-b.md 7-5 · 관절 편집기에 「무기 관절 만들기」가 표시되지 않음')
      await expect.poll(() => weaponHand(joints), { timeout: 2_000 }).toBe('right')
    })
  } finally {
    await fixture.dispose()
  }
})

test('7. 동작 바꾸기, 컷 고치기, 무기 관절 맞추기', async ({}, testInfo) => {
  test.setTimeout(360_000)
  const { fixture, assetId, open } = await tallCopy('W97 토리와 동작 고치기')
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
      const confirmPose = async (words: string) => {
        const confirm = action('자세 확정')
        const reason = page.getByRole('textbox', { name: '확정 까닭' })
        const calculate = action('관절과 부위 계산')
        const recut = page.getByRole('button', { name: /^새로 자르기(?: · .*)?$/ }).first()
        const keep = button('유지하며 자르기').first()
        await expect.poll(async () => {
          for (const option of [calculate, keep, recut]) {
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
        await expect(state).toHaveText(/^자세 확정(?! 전)/, { timeout: 30_000 })
      }
      const paint = async () => {
        await page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true }).click()
        const hit = page.locator('.ed-hit').first()
        const rect = (await hit.boundingBox())!
        await hit.click({ position: { x: rect.width / 2, y: rect.height * 0.15 } })
      }

      await makeWalk(page)
      await action(/검토 요청/).click()
      await action('걷기 확정').click({ timeout: 60_000 })
      await expect(state).toHaveText(/1판 확정|확정한 1판과 같아/)
      await makeSwing(page)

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
        const confirm = button('픽셀 손질 확정').first()
        if (await confirm.isEnabled({ timeout: 500 }).catch(() => false)) {
          await confirm.click()
        } else {
          // 7-1: continue from the same hand-edited draft when its confirmation button is missing.
          const openTori = await reopen()
          await touch.commitVersion('human')
          await openTori()
        }
        const touchVersion = (previous?.version ?? 0) + 1
        await expect.poll(async () => (await touch.latestVersion())?.version).toBe(touchVersion)
        expect(await pixelsOf(source, (await touch.latestVersion())!.document)).toEqual(painted)
        await openStage(page, /^자세/)
        for (const label of ['새 판 쓰기 · 편집 유지', '이전 판 그대로', '처음부터 다시']) await expect(button(label)).toBeEnabled()
        await capture('01-pose-choices')

        for (const [label, fresh] of [['이전 판 그대로', false], ['처음부터 다시', true]] as const) {
          const copy = await tallCopy('W97 ' + label)
          try {
            const asset = await openAsset(copy.fixture.library, copy.assetId)
            const copyTouch = new StageStore<PixelDocument>(asset, '04-touch')
            const copyDraft = await copyTouch.readDraft()
            await cp(source.blobs.dir, asset.blobs.dir, { recursive: true })
            await copyTouch.replaceDraft(newDocument, 'human', copyDraft.origin ?? { inputs: [], startedFrom: null }, copyDraft)
            const newTouch = await copyTouch.commitVersion('human')
            const modelStage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
            const priorModel = await modelStage.readDraft()
            await copy.open(async (posePage) => {
              await posePage.setViewportSize({ width: 1440, height: 900 })
              await posePage.getByRole('button', { name: '톨', exact: true }).first().click()
              await openStage(posePage, /^자세/)
              const choice = posePage.getByRole('button', { name: label, exact: true })
              await choice.click()
              await expect(choice).toHaveCount(0)
              if (fresh) {
                await expect.poll(async () => (await modelStage.readDraft()).origin?.pose).toMatchObject({
                  touch: { version: newTouch.version }, fresh: true
                })
                expect(await pixelsOf(asset, (await modelStage.readDraft()).document)).toEqual(painted)
              } else {
                expect((await modelStage.readDraft()).document).toEqual(priorModel.document)
              }
              await capture(fresh ? '01-pose-fresh' : '01-pose-previous', posePage)
            })
          } finally {
            await copy.fixture.dispose()
          }
        }
        await button('새 판 쓰기 · 편집 유지').click()
        await expect(button('새 판 쓰기 · 편집 유지')).toHaveCount(0)
        await expect.poll(async () => (await model.readDraft()).origin?.pose?.touch.version).toBe(touchVersion)
        const fitted = (await model.readDraft()).document
        expect(await pixelsOf(source, fitted)).toEqual(painted)
        expect(mannequinLayer(fitted)?.layer.mannequin).toEqual(fit)
        await capture('01-pose-kept')
        const parts = await stage('06-parts')
        const previousParts = (await parts.latestVersion())!.version
        await confirmPose('칠한 픽셀과 기존 모형 맞춤을 확인했습니다.')
        await expect.poll(async () => (await parts.latestVersion())?.version).toBe(previousParts + 1)
        expect(await pixelsOf(source, (await model.latestVersion())!.document)).toEqual(painted)
        await page.locator('.ws-crumb-menu').first().click()
        await expect(page.getByRole('menuitemcheckbox', { name: /^걷기.*옛 기준/ })).toBeVisible()
        await capture('01-old-motion')
        await page.keyboard.press('Escape')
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
        const keep = button('옛 기준 그대로 쓰기')
        await keep.click()
        await expect(next).not.toHaveText('새 기준 고르기')
        expect(await readMotion(store)).toMatchObject({ source: oldBasis, keptThrough: newBasis })
        await page.locator('.ws-bar-tools').getByRole('button', { name: '새 기준 고르기', exact: true }).click()
        await expect(next).toHaveText('새 기준으로 만들기')
        await capture('02-new-basis')
        await action('새 기준으로 만들기').click()
        await action('받기').click({ timeout: 60_000 })
        const resume = action('이어서 만들기 · 6컷')
        await expect(resume).toBeVisible({ timeout: 60_000 })
        // Inspection becomes available when the motion and editor have both read the accepted draft.
        await page.locator('.ws-checks-btn').click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        await expect(checks.getByRole('button', { name: '다시 검사', exact: true })).toBeEnabled()
        await checks.getByRole('button', { name: '닫기', exact: true }).click()
        await resume.click()
        await action('받기').click({ timeout: 60_000 })
        await expect(cuts).toHaveCount(6)
        await expect(next).not.toHaveText(/새 기준|이어서 만들기|받기/)
        expect((await store.readDraft()).origin?.inputs).toContainEqual(newBasis)
      })

      await test.step('동작 편집기의 「컷 복제」, 컷 시간, 「레이어 더하기」', async () => {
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
        const original = before.document.frames[3]
        await (await edit('컷 복제')).click()
        await expect.poll(async () => (await store.readDraft()).document.frames.length, { timeout: 2_000 }).toBe(5).catch(() => undefined)
        let duplicated = await store.readDraft()
        if (duplicated.document.frames.length === 4) {
          // 7-3: check the copy's content using the same editor operation on the saved draft.
          const openTori = await reopen()
          const copy = duplicateFrame(before.document, original.id)
          await store.applyEdit({ author: 'human', reason: '컷 복제', baseHash: documentHash(duplicated.document), changes: copy.changes })
          duplicated = await store.readDraft()
          await openTori()
          await menu(/^등불 휘두르기/)
        }
        await expect(cuts).toHaveCount(5)
        const copy = duplicated.document.frames[4]
        expect(copy.id).not.toBe(original.id)
        expect(copy.durationMs).toBe(200)
        expect(await pixelsOf(asset, duplicated.document, copy.id)).toEqual(await pixelsOf(asset, before.document, original.id))
        expect(duplicated.document.frames.slice(0, 4)).toEqual(before.document.frames)
        await capture('03-swing-duplicated')
        // The following request works on the four original cuts.
        const openTori = await reopen()
        await store.replaceDraft(before.document, 'human', before.origin ?? { inputs: [], startedFrom: null }, duplicated)
        await openTori()
        await menu(/^등불 휘두르기/)
        await (await edit('레이어 더하기')).click()
        await expect(page.locator('.wt-row-name').filter({ hasText: '새 레이어' }).first()).toBeVisible()
        await cuts.nth(2).click()
        const paintedCut = before.document.frames[2].id
        const unpainted = await pixelsOf(asset, before.document, paintedCut)
        await paint()
        await expect.poll(async () => Buffer.from(await pixelsOf(asset, (await store.readDraft()).document, paintedCut)).equals(unpainted)).toBe(false)
        await button('재생').click()
        await expect(button('멈춤')).toBeVisible()
        await button('멈춤').click()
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
        await paint()
        await expect.poll(async () => Buffer.from(await pixelsOf(asset, (await store.readDraft()).document, selected)).equals(beforePixels)).toBe(false)
        const edited = (await store.readDraft()).document
        const editedPixels = await pixelsOf(asset, edited, selected)
        await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
        await (await edit('고른 컷만 다시 요청')).click()
        const overwrite = page.getByRole('button', { name: /손질한 컷도$/ })
        await expect(overwrite).toHaveAttribute('aria-pressed', 'false')
        await expect(next).toBeDisabled()
        await overwrite.click()
        await expect(state).toContainText('고른 컷 3')
        await page.getByRole('textbox', { name: '고칠 곳과 이유' }).fill('머리 위 튀어나온 픽셀 정리')
        await expect(next).toHaveText('다시 요청 · 1컷')
        await capture('04-one-cut-request')
        await next.click()
        await expect(next).toHaveText('받기', { timeout: 90_000 })
        const candidateImage = page.locator('.wa-candidate img')
        await expect(candidateImage).toBeVisible()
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
          await button('재생').click()
          await button('멈춤').click()
          const handle = await openAsset(fixture.library, assetId)
          const stageId = 'motion-' + handle.meta.motions[motion]
          const store = await stage(stageId)
          const version = ((await store.latestVersion())?.version ?? 0) + 1
          const target = { root: fixture.library.root, assetId, stageId }
          const checkRuns = () => page.evaluate(async ({ root, assetId, stageId }) => (await window.aixelRuns.assetRuns(root, assetId))
            .filter((run) => run.target.stageId === stageId && run.task.kind === 'check'), target)
          const checkIds = new Set((await checkRuns()).map((run) => run.runId))
          await page.locator('.ws-checks-btn').click()
          const checks = page.getByRole('dialog', { name: '검사 목록' })
          await checks.getByRole('button', { name: '다시 검사', exact: true }).click()
          await checks.getByRole('button', { name: '닫기', exact: true }).click()
          await expect.poll(async () => (await checkRuns()).find((run) => !checkIds.has(run.runId))?.state).toBe('done')
          let view = await page.evaluate((target) => window.aixelMotions.open(target), target)
          if (!view.review) {
            await action(/검토 요청/).click()
            await expect.poll(async () => (await checkRuns()).find((run) => !checkIds.has(run.runId) && run.worker.type === 'cli')?.state).toBe('done')
            view = await page.evaluate((target) => window.aixelMotions.open(target), target)
          }
          const confirm = action(view.pictureIssueCount ? '지적 남긴 채 확정' : motion + ' 확정')
          const reason = page.getByRole('textbox', { name: '확정 까닭' })
          if (view.pictureIssueCount && view.reviewNo) await reason.fill('컷과 재생 결과를 확인했습니다.')
          if (view.pictureIssueCount) await capture('06-swing-checks')
          await confirm.click()
          const confirmed = new RegExp(`${version}판 확정|확정한 ${version}판과 같아`)
          const confirmWithReason = action('까닭 적고 확정')
          await expect.poll(async () => (await confirmWithReason.isVisible()) || (await store.latestVersion())?.version === version).toBe(true)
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
        if (await weaponHand(joints)) {
          const openTori = await reopen()
          await editWeapon(joints, false)
          await openTori()
        }
        await openStage(page, /^관절/)
        await page.locator('.ws-timeline .wt-row-name').getByText('오른 손목', { exact: true }).last().click()
        expect(await weaponHand(joints)).toBeUndefined()
        const weapon = button('무기 관절 만들기')
        if (await weapon.isVisible()) {
          await weapon.click()
        } else {
          // 7-5: the workspace omits the button for this same 05 edit.
          const openTori = await reopen()
          await editWeapon(joints, true)
          await openTori()
          await openStage(page, /^관절/)
        }
        await expect.poll(() => weaponHand(joints)).toBe('right')
        const weaponRow = page.locator('.wt-row-name').filter({ hasText: /무기/ }).first()
        await expect(weaponRow).toBeVisible()
        await weaponRow.scrollIntoViewIfNeeded()
        await capture('05-right-hand-weapon')
        await openStage(page, /^자세/)
        const parts = await stage('06-parts')
        const confirmedWeapon = async () => {
          const version = await parts.latestVersion()
          const rig = version && rigLayer(version.document)
          return rig?.skeleton && weaponBoneOf(rig.skeleton)
        }
        if (!/^자세 확정(?! 전)/.test(await state.textContent() ?? '')) {
          await confirmPose('오른손 무기 관절과 부위를 확인했습니다.')
        }
        const skeleton = rigLayer((await joints.readDraft()).document)!.skeleton!
        await expect.poll(confirmedWeapon).toMatchObject({
          id: 'weapon', parent: armHands(skeleton).find(({ arm }) => arm === 'right')!.hand
        })
        await menu('새 동작 · 공격')
        const name = '등불 휘두르기 각도'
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
