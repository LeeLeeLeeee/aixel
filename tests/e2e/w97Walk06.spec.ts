import { expect, test } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { openMotion, readMotion, settingsPath } from '../../src/core/stages/motions'
import { planKeys } from '../../src/shared/motionPlan'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, expectNewMotion, openSheetSource } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

test('6. 걷기와 등불 휘두르기 만들기', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const { fixture, assetId, open } = await tallCopy('W97 걷기와 휘두르기')
  const bin = join(dirname(fixture.library.root), 'bin')
  const mock = join(bin, 'codex')
  const hold = join(bin, 'hold-motion')
  try {
    const script = await readFile(mock, 'utf8')
    await writeFile(mock, script.replace('#!/bin/sh\n', '#!/bin/sh\nwhile [ -f "$(dirname "$0")/hold-motion" ]; do sleep 0.05; done\n'))
    await open(async (page, app) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const shot = (name: string) => {
        const file = `06-${name}.png`
        const output = process.env.W97_WALK_SHOTS
        return page.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
      }
      const motionStore = async (name: string) => {
        const asset = await openAsset(fixture.library, assetId)
        return new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions[name])
      }
      const next = page.locator('.ws-next')
      const cuts = page.locator('.wt-cut')
      const menu = page.getByRole('menu', { name: '동작' })
      const openMenu = () => page.locator('.ws-crumb-menu').first().click()
      const source = (name: string | RegExp) => menu.getByRole('menuitemcheckbox', { name, exact: true })

      const state = page.locator('.ws-state')
      const pose = (n: number) => page.getByRole('textbox', { name: `${n}번 컷 자세 글`, exact: true })
      const time = (n: number) => page.getByRole('textbox', { name: `${n} 시간(ms)`, exact: true })

      await test.step('「동작」 → 「첫 동작 만들기」 → 「기본 동작」 → 「계획 요청」', async () => {
        await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
        const tall = page.getByRole('row').filter({ has: button('톨') })
        await expect(tall.getByRole('cell', { name: '모두 확정 부위 1판', exact: true })).toBeVisible()
        await tall.getByRole('button', { name: '톨', exact: true }).click()
        await expectNewMotion(page, 15_000)
        await expect(state).toContainText('기본 동작')
        await expect(next).toHaveText('계획 요청 · AI')
        await shot('01-walk-source')
        // W99 k4: 기본 동작은 AI에게 계획만 받는다(그림 없음). 참고 동작은 글로만 간다.
        await next.click()
        await expectMotion(page, '걷기', 60_000, { timeline: false })
        await expect(state).toHaveText('계획 확인 · 8컷 · 0.80초', { timeout: 60_000 })
        await expect(cuts).toHaveCount(8)
        await expect(pose(1)).toHaveValue('왼발 뒤꿈치 디딤')
        await expect(page.locator('.wt-cut img')).toHaveCount(0)
        await shot('02-walk-plan')
      })

      await test.step('컷 줄에서 계획 고치기(8→6컷, 시간, 자세 글) → 동작 파일에 저장', async () => {
        for (const n of [8, 7]) {
          await cuts.nth(n - 1).click()
          await button('컷 삭제').click()
          await expect(cuts).toHaveCount(n - 1)
        }
        // 시간은 컷 머리에서 바로 적는다; 범위 밖 값은 받지 않는다.
        await button('3 시간 직접 적기').click()
        await time(3).fill('15')
        await time(3).press('Enter')
        await expect(button('3 시간 직접 적기')).toHaveText('100ms')
        await button('3 시간 직접 적기').click()
        await time(3).fill('140')
        await time(3).press('Enter')
        await expect(button('3 시간 직접 적기')).toHaveText('140ms')
        // 자세 글을 비우면 그 컷이 막혀 「그림 만들기」가 멈춘다.
        await pose(2).fill('')
        await pose(2).press('Enter')
        await expect(next).toHaveText('막힌 곳 보기')
        await next.click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        await expect(checks).toBeVisible()
        await expect(checks.getByText('자세 글 없음', { exact: true })).toBeVisible()
        await expect(checks.getByText('컷 2', { exact: true })).toBeVisible()
        await expect(page.locator('.top-runs button')).toHaveCount(0)
        await checks.getByRole('button', { name: '닫기', exact: true }).click()
        await pose(2).fill('왼발로 체중 받음')
        await pose(2).press('Enter')
        await pose(6).fill('오른발 지나가며 왼발 앞으로')
        await pose(6).press('Enter')
        await expect(state).toHaveText('계획 확인 · 6컷 · 0.64초')
        await expect(next).toHaveText('그림 만들기 · AI')
        await expect(next).toBeEnabled()
        const walk = await motionStore('걷기')
        await expect.poll(async () => (await readMotion(walk)).aiPlan?.cuts.map((cut) => cut.durationMs)).toEqual([100, 100, 140, 100, 100, 100])
        await shot('03-walk-plan-edited')
        // 컷 줄, 상태 글자, 캔버스가 두 화면 크기에서 화면 안에 보인다.
        for (const [width, height] of [[1280, 760], [1440, 900]]) {
          await page.setViewportSize({ width, height })
          await shot(`03-walk-plan-${width}x${height}`)
          for (const part of [cuts.last(), state, page.locator('.ws-canvas, canvas').first(), page.getByRole('combobox', { name: '6번 컷 디딤' }), next]) {
            await expect(part).toBeInViewport({ ratio: 1 })
          }
        }
      })

      await test.step('「그림 만들기」 → 시트 한 장 → 6컷 → 「걷기 확정」', async () => {
        await writeFile(hold, '')
        try {
          await next.click()
          await expect(state).toContainText('그리는 중')
          await expect(page.locator('.ws-timeline')).toBeVisible()
          // 실행 목록: 에셋과 동작 이름, Esc 또는 바깥을 누르면 닫힘.
          const runs = page.locator('.top-runs > button')
          const active = page.getByRole('list', { name: '도는 실행' })
          await runs.click()
          await expect(active).toContainText('톨 · 걷기')
          const menuBox = (await active.boundingBox())!
          const runsBox = (await runs.boundingBox())!
          expect(menuBox.y).toBeGreaterThanOrEqual(runsBox.y + runsBox.height)
          await shot('04-walk-runs')
          await page.keyboard.press('Escape')
          await expect(active).toHaveCount(0)
          await runs.click()
          await expect(active).toBeVisible()
          await page.locator('.ws-top').click({ position: { x: 4, y: 20 } })
          await expect(active).toHaveCount(0)
          await shot('04-walk-drawing')
        } finally {
          await rm(hold, { force: true })
        }
        await expect(next).toHaveText('받기', { timeout: 90_000 })
        await shot('05-walk-sheet')
        await next.click()
        await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
        await expect(cuts).toHaveCount(6)
        await expect(page.getByRole('textbox', { name: '3번 컷 자세 글', exact: true })).toBeVisible()
        await next.click()
        await expect(next).toHaveText('걷기 확정', { timeout: 60_000 })
        await shot('06-walk-drawn')
        await next.click()
        await expect(next).toHaveText('게임에 보내기')
        const walk = await motionStore('걷기')
        const confirmed = await walk.readVersion(1)
        expect(confirmed.document.frames.map((frame) => frame.durationMs)).toEqual([100, 100, 140, 100, 100, 100])
        expect(JSON.parse(await readFile(join(walk.dir, 'plans', '1.json'), 'utf8')).cuts).toHaveLength(6)
      })

      await test.step('「새 동작 만들기」에서 「공격」, 잡는 팔 · 오른팔 → 휘두르기 4컷', async () => {
        await openMenu()
        const libraryMotion = source(/^(내 동작|다른 몸 틀) · /).filter({ visible: true }).first()
        await expect(libraryMotion).toBeEnabled()
        await libraryMotion.click()
        await openSheetSource(page)
        // 라이브러리 동작은 그 컷 그대로 만든다(예전 길).
        await expect(next).toHaveText(/ 만들기 · AI$/)
        await openMenu()
        await source('새 동작 · 공격').click()
        await openSheetSource(page)
        await page.getByRole('textbox', { name: '만들 동작 이름' }).fill('등불 휘두르기')
        await expect(next).toHaveText('계획 요청 · AI')
        await openMenu()
        // 앱이 짐작한 팔이면 「(짐작)」이 붙어 있다.
        await source(/^잡는 팔 · 오른팔/).click()
        await openMenu()
        await expect(source('잡는 팔 · 오른팔')).toHaveAttribute('aria-checked', 'true')
        await expect.poll(async () => (await openAsset(fixture.library, assetId)).meta.heldArm).toBe('right')
        await shot('07-swing-arm')
        await page.keyboard.press('Escape')
        const swing = ['오른팔 뒤로 들어 올림', '오른팔 머리 위', '오른팔 앞으로 휘두름', '오른팔 아래로 내림']
          .map((poseText) => ({ durationMs: 90, poseText, grounded: true }))
        await writeFile(join(bin, 'plan-answer.json'), JSON.stringify({ edits: [], message: JSON.stringify({ cuts: swing }) }))
        await expect(next).toHaveText('계획 요청 · AI')
        await expect(next).toBeEnabled()
        await next.click()
        await expectMotion(page, '등불 휘두르기', 60_000, { timeline: false })
        await expect(state).toHaveText('계획 확인 · 4컷 · 0.36초', { timeout: 60_000 })
        await next.click()
        await expect(next).toHaveText('받기', { timeout: 90_000 })
        await next.click()
        await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
        await expect(cuts).toHaveCount(4)
        const store = await motionStore('등불 휘두르기')
        expect((await store.readDraft()).document.frames).toHaveLength(4)
        await shot('08-swing-cuts')
      })
    })
    await test.step('예전에 확정한 시트에 빈 자세 글이 있어도 검사에서 막지 않는다', async () => {
      const asset = await openAsset(fixture.library, assetId)
      const stageId = 'motion-' + asset.meta.motions['걷기']
      const walk = new StageStore<PixelDocument>(asset, stageId)
      const settings = await readMotion(walk)
      if (!settings.aiPlan) throw new Error('저장한 걷기 계획이 없습니다.')
      settings.aiPlan.cuts[1].poseText = ''
      settings.aiPlan.drawn = planKeys(settings.aiPlan.cuts, settings.request.loop)
      await writeFile(settingsPath(walk), JSON.stringify(settings))
      expect((await openMotion({ root: fixture.library.root, assetId, stageId })).confirmedSame).toBe(true)
      await open(async page => {
        await page.getByRole('row').getByRole('button', { name: '톨', exact: true }).click()
        await page.locator('.ws-map .ws-tab[data-tab="' + stageId + '"]').click()
        await expect(page.getByRole('textbox', { name: '2번 컷 자세 글', exact: true })).toHaveValue('')
        await page.locator('.ws-checks-btn').click()
        const checks = page.getByRole('dialog', { name: '검사 목록' })
        await expect(checks).toBeVisible()
        await expect(checks.getByText('자세 글 없음', { exact: true })).toHaveCount(0)
      })
    })
  } finally {
    await fixture.dispose()
  }
})

test('저장한 시트로 빈 컷 채우기 · 받은 컷과 시간 보존', async () => {
  test.setTimeout(180_000)
  const { fixture, open, assetId } = await tallCopy('저장한 시트로 빈 컷 채우기')
  const bin = join(dirname(fixture.library.root), 'bin')
  // Codex draws the sheet; 픽셀화's own default AI (Claude) touches the cuts up.
  const mocks = ['codex', 'claude'].map((tool) => join(bin, tool))
  try {
    const script = await readFile(mocks[0], 'utf8')
    const editThird = '*"위의 모든 손질"*\'"cell":3,\'*'
    const mockAll = (head: string) => Promise.all(mocks.map((mock) => writeFile(mock, script.replace('#!/bin/sh\n', head))))
    await mockAll(`#!/bin/sh\ncase "$*" in ${editThird}) exit 1;; esac\n`)
    await open(async (page) => {
      await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await expectNewMotion(page, 15_000)
      const next = page.locator('.ws-next')
      const preview = async () => {
        await expect(next).toHaveText('받기', { timeout: 60_000 })
        await expect(page.getByRole('button', { name: '받기', exact: true })).toBeEnabled({ timeout: 60_000 })
      }
      await next.click()
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 30_000 })
      await next.click()
      await preview()
      await next.click()
      await expect(next).toHaveText('저장한 시트로 빈 컷 채우기 · 1컷 · AI', { timeout: 15_000 })
      await expect(page.getByRole('button', { name: '다시 그리기 · 1컷', exact: true })).toBeVisible()
      await expect(page.locator('body')).toContainText('3번만 채웁니다. 받은 7컷은 그대로 둡니다.')
      const asset = await openAsset(fixture.library, assetId)
      const store = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
      const before = (await store.readDraft()).document
      const third = before.frames[2].id
      const layer = (doc: PixelDocument) => doc.layers.find((l) => l.kind === 'pixel')!
      expect(layer(before).cels[third]).toBeUndefined()
      // A second drawing, another region lookup or an edit of any other cell fails the test.
      await mockAll(`#!/bin/sh
case "$*" in
  ${editThird}) echo 3 >>"$(dirname "$0")/fill-calls";;
  "mcp list "*) ;;
  *) echo other >>"$(dirname "$0")/fill-calls"; exit 1;;
esac
`)
      await next.click()
      await preview()
      await expect(page.locator('.ws-note')).toContainText('바닥 높이를 추정했습니다. 받은 컷과 발 위치를 비교해 주세요.')
      const duplicate = await page.evaluate(async ({ root, assetId, seenDraftHash }) => {
        const runs = await window.aixelRuns.assetRuns(root, assetId)
        const { target, task, worker } = runs.find((run) => run.task.kind === 'redo' && run.task.fillFrom)!
        return window.aixelRuns.startRun({ target, task, worker, seenDraftHash })
      }, { root: fixture.library.root, assetId, seenDraftHash: documentHash(before) })
      expect(duplicate).toMatchObject({ ok: false, error: '이 동작의 실행이나 받기를 먼저 마쳐 주세요.' })
      await next.click()
      await expect(next).toHaveText(/검토 요청/, { timeout: 15_000 })
      expect(await readFile(join(bin, 'fill-calls'), 'utf8')).toBe('3\n')
      const after = (await store.readDraft()).document
      expect(after.frames).toEqual(before.frames)
      expect(layer(after).cels[third]).toBeTruthy()
      delete layer(after).cels[third]
      expect(after).toEqual(before)
    })
    const asset = await openAsset(fixture.library, assetId)
    const stageId = 'motion-' + asset.meta.motions['걷기']
    const store = new StageStore<PixelDocument>(asset, stageId)
    const fill = async () => (await openMotion({ root: fixture.library.root, assetId, stageId })).aiPlan?.fill
    expect(await fill()).toBeUndefined()
    await store.undo()
    const draft = await store.readDraft()
    expect(await fill()).toMatchObject({ frameIds: [draft.document.frames[2].id], kept: 7 })
    const runId = draft.origin!.runId!
    const record = join(store.dir, 'plan-runs', runId + '.json')
    const legacy = JSON.parse(await readFile(record, 'utf8'))
    delete legacy.inputHash
    await writeFile(record, JSON.stringify(legacy))
    await open(async (page) => {
      await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await expect(page.locator('.ws-note')).toContainText('이전 기록이라 부위 변경 여부를 확인할 수 없습니다.')
    })
    const sheet = join(asset.dir, 'runs', runId, 'work/out/candidate-1.png')
    await writeFile(sheet, Buffer.concat([await readFile(sheet), Buffer.from('changed')]))
    expect(await fill()).toMatchObject({ reason: '저장한 시트의 원본을 확인할 수 없습니다.' })
    await rm(sheet)
    expect(await fill()).toHaveProperty('reason')
  } finally {
    await fixture.dispose()
  }
})
