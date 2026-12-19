import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { StageStore } from '../../src/core/stage'
import { readMotion } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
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
  await hit.click({ position: { x: size.width * 0.53, y: size.height * 0.42 } })
  await expect.poll(async () => {
    const updated = await renderFrame((await touch.readDraft()).document, { blobs: asset.blobs }, frame, BODY_KINDS)
    return Buffer.from(updated.data).equals(Buffer.from(pixels.data))
  }).toBe(false)
}

test('7-1. 직접 칠한 픽셀을 손질 판으로 확정', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W97 픽셀 손질 확정')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await open(async page => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await makeWalk(page)
      await makeSwing(page)
      await openStage(page, /^손질/)
      await paintTouch(page, asset, touch)
      await button(page, '픽셀 손질로 돌아가기').click()
      await expect(button(page, '직접 칠하기')).toBeVisible()
      await shot(page, testInfo, '01-touch-confirm-blocked')
      const previous = (await touch.latestVersion())?.version ?? 0
      const { document } = await touch.readDraft()
      const cut = document.frames[0].id
      const pixels = (await renderFrame(document, { blobs: asset.blobs }, cut, BODY_KINDS)).data
      test.fail(true, 'walk-findings-walk-b.md 7-1 · 손질 화면으로 돌아가면 「픽셀 손질 확정」이 표시되지 않음')
      const confirm = button(page, '픽셀 손질 확정').first()
      await expect(confirm).toBeEnabled()
      await confirm.click()
      await expect.poll(async () => (await touch.latestVersion())?.version).toBe(previous + 1)
      const saved = (await touch.latestVersion())!.document
      expect((await renderFrame(saved, { blobs: asset.blobs }, cut, BODY_KINDS)).data).toEqual(pixels)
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
      await expect(cuts).toHaveCount(5)
    })
  } finally {
    await fixture.dispose()
  }
})

test('7-5. 관절 편집기에서 무기 관절 만들기', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, open } = await tallCopy('W97 무기 관절 만들기')
  try {
    await open(async page => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await makeWalk(page)
      await makeSwing(page)
      await openStage(page, /^관절/)
      await expect(page.locator('.wt-cut')).toHaveCount(1)
      await page.locator('.ws-timeline .wt-row-name').getByText('오른 손목', { exact: true }).last().click()
      await expect(page.locator('.ed-point-strong')).toHaveCount(1)
      await shot(page, testInfo, '05-joints')
      test.fail(true, 'walk-findings-walk-b.md 7-5 · 관절 편집기에 「무기 관절 만들기」가 표시되지 않음')
      const weapon = button(page, '무기 관절 만들기')
      await expect(weapon).toBeEnabled()
      await weapon.click()
    })
  } finally {
    await fixture.dispose()
  }
})

test('7. 동작 바꾸기, 컷 고치기, 무기 관절 맞추기', async ({}, testInfo) => {
  test.setTimeout(360_000)
  const { fixture, assetId, open } = await tallCopy('W97 토리와 동작 고치기')
  try {
    const attack = templateById('humanoid-attack')!
    const model = previewFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: 0, elevation: 0 })
    const { id: angleMotion } = await addLibraryMotion(fixture.library, 'sword', {
      ...templateMotion(attack, defaultValues(attack), basisOf(model)), name: '등불 휘두르기 각도'
    }, false)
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
      const canvas = page.locator('.ws-canvas-area canvas').first()
      const paint = async () => {
        await page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true }).click()
        const rect = (await canvas.boundingBox())!
        await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height * 0.15)
      }

      await makeWalk(page)
      await makeSwing(page)

      await test.step('「손질」 → 「픽셀 손질 확정」 → 「새 판 쓰기 · 편집 유지」, 「이전 판 그대로」, 「처음부터 다시」', async () => {
        await openStage(page, /^손질/)
        const source = await openAsset(fixture.library, assetId)
        const touch = new StageStore<PixelDocument>(source, '04-touch')
        const previous = await touch.latestVersion()
        await paintTouch(page, source, touch)
        await capture('01-pixel-touched')
        await button('픽셀 손질로 돌아가기').click()

        // 7-1 checks the blocked confirmation separately. Start the pose choices from a confirmed touch-up.
        const openTori = await reopen()
        await touch.commitVersion('human')
        await openTori()
        await openStage(page, /^자세/)
        await expect.poll(async () => (await touch.latestVersion())?.version).toBe((previous?.version ?? 0) + 1)
        for (const label of ['새 판 쓰기 · 편집 유지', '이전 판 그대로', '처음부터 다시']) await expect(button(label)).toBeEnabled()
        await capture('01-pose-choices')
        await button('이전 판 그대로').click()
        await expect(button('이전 판 그대로')).toHaveCount(0)

        // The other choices replace the pose draft. Exercise them on copies of the same starting pose.
        const newDocument = (await touch.readDraft()).document
        for (const [label, fresh] of [['새 판 쓰기 · 편집 유지', false], ['처음부터 다시', true]] as const) {
          const copy = await tallCopy('W97 ' + label)
          try {
            const asset = await openAsset(copy.fixture.library, copy.assetId)
            const copyTouch = new StageStore<PixelDocument>(asset, '04-touch')
            const copyDraft = await copyTouch.readDraft()
            await cp(source.blobs.dir, asset.blobs.dir, { recursive: true })
            await copyTouch.replaceDraft(newDocument, 'human', copyDraft.origin ?? { inputs: [], startedFrom: null }, copyDraft)
            const newTouch = await copyTouch.commitVersion('human')
            const modelStage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
            await copy.open(async (posePage) => {
              await posePage.setViewportSize({ width: 1440, height: 900 })
              await posePage.getByRole('button', { name: '톨', exact: true }).first().click()
              await openStage(posePage, /^자세/)
              const choice = posePage.getByRole('button', { name: label, exact: true })
              await choice.click()
              await expect(choice).toHaveCount(0)
              await expect.poll(async () => {
                const model = (await modelStage.readDraft()).origin?.pose
                return { source: model?.touch.version, fresh: model?.fresh === true }
              }).toEqual({ source: newTouch.version, fresh })
              await capture(fresh ? '01-pose-fresh' : '01-pose-kept', posePage)
            })
          } finally {
            await copy.fixture.dispose()
          }
        }
      })

      await test.step('「새 기준 고르기」 → 「새 기준으로 만들기」', async () => {
        const openTori = await reopen()
        const parts = await stage('06-parts')
        const newBasis = versionRef(parts.asset, await parts.commitVersion('human'))
        const store = await stage('motion-' + parts.asset.meta.motions['걷기'])
        const oldBasis = (await readMotion(store)).source
        expect(oldBasis).not.toEqual(newBasis)
        await openTori()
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
        await action('이어서 만들기 · 6컷').click({ timeout: 60_000 })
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
        await (await edit('레이어 더하기')).click()
        await expect(page.locator('.wt-row-name').filter({ hasText: '새 레이어' }).first()).toBeVisible()
        await cuts.nth(2).click()
        await paint()
        await button('재생').click()
        await expect(button('멈춤')).toBeVisible()
        await button('멈춤').click()
        const asset = await openAsset(fixture.library, assetId)
        const store = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['등불 휘두르기'])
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
        await cuts.nth(2).click()
        await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
        await (await edit('고른 컷만 다시 요청')).click()
        await expect(state).toContainText('고른 컷 3')
        await page.getByRole('textbox', { name: '고칠 곳과 이유' }).fill('머리 위 튀어나온 픽셀 정리')
        await expect(next).toHaveText('다시 요청 · 1컷')
        await capture('04-one-cut-request')
        await next.click()
        await expect(next).toHaveText('받기', { timeout: 90_000 })
        await expect(page.locator('.wa-candidate img')).toBeVisible()
        await expect(page.locator('.ws-note')).toContainText('후보 · 컷 3')
        await capture('04-one-cut-candidate')
        const asset = await openAsset(fixture.library, assetId)
        const store = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
        const before = await store.readDraft()
        const cutIds = before.document.frames.map(frame => frame.id)
        const redo = () => page.evaluate(async ({ root, assetId, stageId }) => (await window.aixelRuns.assetRuns(root, assetId))
          .find(run => run.target.stageId === stageId && run.task.kind === 'redo' && run.task.redo.kind === 'cuts'),
        { root: fixture.library.root, assetId, stageId: store.stageId })
        await expect.poll(redo).toMatchObject({ task: { redo: { frameIds: [cutIds[2]] } }, decision: 'waiting' })
        await next.click()
        await expect(state).toContainText('후보를 받음')
        await expect.poll(redo).toMatchObject({ decision: 'accepted' })
        expect((await store.readDraft()).document.frames.map(frame => frame.id)).toEqual(cutIds)
      })

      await test.step('「무기 관절 만들기」 → 관절 편집기, 동작 편집기의 무기 각도', async () => {
        // 7-5 covers the joint editor. The library motion has a weapon to test the angle controls.
        await button('라이브러리').click()
        await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
        await button('등불 휘두르기 각도').click()
        await page.getByRole('listitem', { name: '컷 2' }).click()
        await button('더 보기').click()
        const options = page.getByRole('complementary', { name: '편집 옵션' })
        const values = options.getByRole('group', { name: '컷 값' })
        await expect(values).toContainText('무기 각도 °')
        await values.getByRole('button', { name: '+45', exact: true }).click()
        await options.getByRole('button', { name: '좌우 뒤집기', exact: true }).click()
        await expect(values.getByRole('button', { name: '-45', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(async () => ((await openLibraryDoc(fixture.library, 'motion', angleMotion)).document as MotionDoc).cuts[1].weaponAngle).toBe(-45)
        await capture('05-weapon-angle')
        await button('라이브러리').click()
        await page.getByRole('tab', { name: /^에셋 \d+$/ }).click()
        await button('톨').first().click()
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
          expect(await store.latestVersion()).toBeNull()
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
          const confirmed = /1판 확정|확정한 1판과 같아/
          await expect(state, motion).toHaveText(/1판 확정|확정한 1판과 같아|그림 검토 ·/, { timeout: 20_000 })
          if (await action('까닭 적고 확정').isVisible()) {
            await reason.fill('컷과 재생 결과를 확인했습니다.')
            await action('까닭 적고 확정').click()
          }
          await expect(state, motion).toHaveText(confirmed)
          const accepted = await store.latestVersion()
          expect(accepted?.version).toBe(1)
          expect(accepted?.document.frames).toHaveLength(motion === '걷기' ? 6 : 4)
          if (view.pictureIssueCount) expect(accepted?.pictureIssueOverride).toMatchObject({ accepted: true, count: view.pictureIssueCount })
          await capture(motion === '걷기' ? '06-walk-confirmed' : '06-swing-confirmed')
        }
      })
    })
  } finally {
    await fixture.dispose()
  }
})
