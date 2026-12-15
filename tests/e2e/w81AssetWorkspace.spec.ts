// W81 F2 캐릭터 작업 화면(설정 「새 작업 화면」): 온보딩 톨의 사본에서 동작을 지우고 연다.
// 1. 동작 0개: 둘째 줄 「첫 동작 만들기」와 「걷기 만들기」. 「자세만 보내기」 확인 칸이 열리면 그림은 남은 폭 824의 가운데,
//    시간표는 그대로. 보내면 동작 없는 묶음.
// 2. 「걷기 만들기」: 옛 「이 캐릭터에 만들기」와 같은 기본 동작(사람형 걷기)을 앱이 자세 그림으로 짓고 가짜 Codex가 컷을 그림.
//    경로가 「걷기 ▾ · 기준 방향 ▾」, 시간표에 6컷. 끝 컷을 누르면 바로 칠하고, 되돌리기 · 다시 하기는 작업본 해시로 확인.
// 3. 라이브러리에 갔다 오면 같은 동작 · 컷 · 배율. 앱을 다시 열어도 같은 동작 · 컷.
// 4. 「걷기 확정」 뒤 다음 행동은 「게임에 보내기」, 묶음에 걷기 6컷(작업본과 같은 컷 순서와 시간).
// 5. 자세 확인: 시간표 부위 행, 붙는 점 · 도는 점, 몸 틀 겹치기, 부위 펼치기. 설정을 끄면 옛 일 화면.
// AIXEL_E2E_SHOTS: 장면을 1280×720으로 찍는다.
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { ExportJson } from '../../src/core/exportBundle'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { drawnLayer } from '../../src/core/stages/drawnCuts'
import { EDITOR_IPC } from '../../src/shared/api'
import { pauseIpc } from './taskFixture'
import { onboarding } from './w74LnFixture'
import { tallCopy } from './w81AssetFixture'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
test.skip(!existsSync(onboarding), '온보딩 라이브러리 원본이 없습니다')

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots) await page.screenshot({ path: join(shots, `w81f2-${name}.png`) })
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox()
  if (!b) throw new Error(`${selector} 없음`)
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
}

test('W81 F2: 동작 0개 → 자세만 보내기 → 첫 걷기 6컷 → 칠하기 · 복귀 → 걷기 보내기', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, settings, open } = await tallCopy('W81 F2 걷기')
  try {
    const motionStage = async () => {
      const asset = await openAsset(fixture.library, assetId)
      const id = asset.meta.motions['걷기']
      return new StageStore<PixelDocument>(asset, `motion-${id}`)
    }
    const draftHash = async () => documentHash((await (await motionStage()).readDraft()).document)
    /** Each cut's drawn pixels, by cut id. */
    const cutCels = async () => {
      const doc = (await (await motionStage()).readDraft()).document
      return Object.fromEntries(doc.frames.map(({ id }) => [id, JSON.stringify(drawnLayer(doc)?.cels[id] ?? null)]))
    }
    const bundle = async () => JSON.parse(await readFile(join(fixture.bundleDir(assetId), 'export.json'), 'utf8')) as ExportJson
    let walkPlace = { zoom: '', cut: '' }
    let edited = { before: '', painted: '' }

    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      // 1. No motion: the first motion is the one next action.
      await expect(page.locator('.ws-task')).toContainText('첫 동작 만들기')
      await expect(next).toHaveText('걷기 만들기')
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('동작 없음')
      await expect(page.locator('.ws-next')).toHaveCount(1)
      await expect(page.getByRole('group', { name: '만들 동작' }).getByRole('button', { name: '✓걷기' })).toHaveAttribute('aria-pressed', 'true')
      await shot(page, '1-first-motion')

      // 자세만 보내기: the box at the right, the picture in the middle of the 824 left, the timeline where it was.
      const timeline = await box(page, '.ws-timeline')
      const wide = await box(page, '.ws-canvas-area')
      await page.getByRole('button', { name: '자세만 보내기' }).click()
      const side = page.getByRole('dialog', { name: '확인 칸' })
      await expect(side).toContainText('동작 없음 · 자세만')
      const area = await box(page, '.ws-canvas-area')
      expect(area.x).toBe(64)
      expect(area.width).toBe(824)
      expect((await box(page, '.ws-side')).x).toBeGreaterThanOrEqual(888)
      expect(await box(page, '.ws-timeline')).toEqual(timeline)
      const picture = await box(page, '.ws-canvas-area canvas')
      expect(Math.abs(picture.x + picture.width / 2 - (64 + 824 / 2))).toBeLessThanOrEqual(2)
      await expect(next).toBeDisabled()
      await shot(page, '2-pose-send')
      await side.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(side).toContainText('1번째 묶음')
      // The pose alone goes as the 기준 그림 (one cut), as on the old send.
      expect(Object.keys((await bundle()).motions)).toEqual(['기준그림'])
      await side.getByRole('button', { name: '닫기' }).click()
      await expect(page.locator('.ws-side')).toHaveCount(0)
      expect(await box(page, '.ws-canvas-area')).toEqual(wide)

      // 2. 걷기 만들기: the app builds the poses, the stand-in Codex draws the six cuts.
      await next.click()
      await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 300_000 })
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(page.locator('.ws-crumb-menu').nth(1)).toContainText('기준 방향')
      await expect(page.locator('.ws-task')).toContainText('동작 · 걷기')
      // New cuts are not reviewed yet: the picture review comes before 「걷기 확정」.
      await expect(next).toHaveText('Claude에게 검토 요청')
      const draft = (await (await motionStage()).readDraft()).document
      expect(draft.frames).toHaveLength(6)
      await shot(page, '3-walk')

      // Cut 6 at once, no 「편집기에서 손질」: the stroke lands on cut 6 alone; undo and redo by the draft's hash.
      await page.locator('.wt-cut').nth(5).click()
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toContainText('컷 6')
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const before = await draftHash()
      const celsBefore = await cutCels()
      const canvas = await box(page, '.ws-canvas-area canvas')
      const spot = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height * 0.15 }
      // While cut 1 is being shown (its answer held), a stroke is refused, not saved on cut 6.
      const switching = await pauseIpc(app, EDITOR_IPC.act, { before: true })
      await page.locator('.wt-cut').nth(0).click()
      await switching.wait()
      await page.mouse.click(spot.x, spot.y)
      await expect(page.locator('.ws-state, .ws-note').filter({ hasText: '컷 바꾸는 중' }).first()).toBeVisible()
      await switching.resume()
      await expect(page.locator('.wt-cut').nth(0)).toHaveAttribute('aria-pressed', 'true')
      expect(await draftHash()).toBe(before)
      await page.locator('.wt-cut').nth(5).click()
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.click(spot.x, spot.y)
      await expect.poll(draftHash).not.toBe(before)
      const painted = await draftHash()
      const celsPainted = await cutCels()
      expect(Object.keys(celsPainted).filter((id) => celsPainted[id] !== celsBefore[id])).toEqual(['c6'])
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(draftHash).toBe(before)
      await page.getByRole('button', { name: '다시 하기' }).last().click()
      await expect.poll(draftHash).toBe(painted)
      edited = { before, painted }
      walkPlace = { zoom: (await page.locator('.ws-info').textContent()) ?? '', cut: '컷 6' }
      await shot(page, '4-painted')

      // 3. To the library and back: the same motion, cut and zoom.
      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toHaveText(walkPlace.zoom)
      // The painted cut is kept.
      expect(await draftHash()).toBe(edited.painted)
    })

    // The app opened again: the same motion and cut.
    await open(async (page, app) => {
      // The confirm question (지금 작업본을 새 판으로 확정할까요?) answers 「판 확정」.
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-crumb-menu').first()).toContainText('걷기')
      await expect(page.locator('.wt-cut').nth(5)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toContainText(walkPlace.cut)
      expect(await draftHash()).toBe(edited.painted)
      await shot(page, '5-reopened')
      // Undo still reaches the stroke after reopening; back to the walk as built (the test pixel would get a
      // picture-check note before 걷기 확정).
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(draftHash).toBe(edited.before)

      // 4. The painted draft asks for a picture review first, then 걷기 확정; 게임에 보내기 is next.
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('Claude에게 검토 요청')
      await expect(page.locator('.ws-state')).toContainText('검토')
      await next.click()
      await expect(next).toHaveText('걷기 확정', { timeout: 120_000 })
      await next.click()
      await expect.poll(async () => (await (await motionStage()).latestVersion())?.version ?? 0, { timeout: 60_000 }).toBe(1)
      await expect(next).toHaveText('게임에 보내기')
      await next.click()
      const side = page.getByRole('dialog', { name: '확인 칸' })
      await expect(side).toContainText('✓걷기 1판 · 6컷')
      await shot(page, '6-walk-send')
      await side.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(side).toContainText('2번째 묶음')
      const sent = await bundle()
      // As on the old send: the 기준 그림 and the walk.
      expect(Object.keys(sent.motions).sort()).toEqual(['걷기', '기준그림'])
      const version = (await (await motionStage()).latestVersion())!
      expect(version.document.frames.map(({ id }) => id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
      expect(sent.motions['걷기'].cutIds).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
      await side.getByRole('button', { name: '닫기' }).click()

      // 리뷰 1: a pose edit is read again: confirming waits for the pose task's own steps and 새 동작 is held; undoing it
      // brings the confirmed pose back.
      await page.locator('.ws-task').click()
      await page.getByRole('menu', { name: '하는 일' }).getByRole('menuitem', { name: /자세 확인/ }).click()
      await expect(page.locator('.ws-task')).toContainText('자세 확인')
      await expect(next).toHaveText('걷기 열기')
      await page.locator('.wt-row-name', { hasText: '오른 아래팔' }).click()
      await page.getByRole('button', { name: '앞으로', exact: true }).click()
      await expect(next).toHaveText('자세 확인 화면에서 확정', { timeout: 15_000 })
      await page.locator('.ws-task').click()
      await expect(page.getByRole('menu', { name: '하는 일' }).getByRole('menuitem', { name: /새 동작 만들기/ })).toBeDisabled()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect(next).toHaveText('걷기 열기', { timeout: 15_000 })

      // 리뷰 5: a walk on an older 기준 그림 is asked about before sending, as the old send does (the plan is marked here
      // as the app marks it after a newer 자세 판).
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
        const original = handlers.get(channel)!
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, async (...args) => {
          const reply = await original(...args) as { ok: boolean; preview?: { olderSourceMotions: string[]; blockers: string[]; rows: { kind: string; name: string; olderSource?: boolean }[] } }
          if (!reply.ok || !reply.preview) return reply
          // A newer 자세 판 is a new bundle (not 「이미 보냄」).
          reply.preview.blockers = []
          reply.preview.olderSourceMotions = ['걷기']
          for (const row of reply.preview.rows) if (row.kind === 'motion' && row.name === '걷기') row.olderSource = true
          return reply
        })
      }, 'export:inspect-character-send')
      await page.locator('.ws-task').click()
      await page.getByRole('menu', { name: '하는 일' }).getByRole('menuitem', { name: /게임에 보내기/ }).click()
      await expect(side).toContainText('옛 기준')
      await side.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(side.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })).toBeVisible()
      await shot(page, '8-old-pose')
      await side.getByRole('button', { name: '동작 먼저 고치기' }).click()
      await expect(page.locator('.ws-task')).toContainText('동작 · 걷기')
    })

    // 5. The setting off: the old task screen.
    await settings(false)
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.task-strip')).toBeVisible()
      await expect(page.locator('.ws')).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W81 F2: 자세 확인 · 부위 행, 붙는 점 · 도는 점, 몸 틀 겹치기, 부위 펼치기', async () => {
  test.setTimeout(120_000)
  const { fixture, open } = await tallCopy('W81 F2 자세')
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-task').click()
      await page.getByRole('menu', { name: '하는 일' }).getByRole('menuitem', { name: /자세 확인/ }).click()
      await expect(page.locator('.ws-task')).toContainText('자세 확인')
      const rows = page.locator('.ws-row')
      await expect(rows).toHaveCount(17)
      await expect(page.locator('.ws-palette')).toHaveCount(0)
      // A row picks the part to edit; its 붙는 점 moves by the 붙는 점 tool.
      await page.locator('.wt-row-name', { hasText: '오른 아래팔' }).click()
      await expect(page.locator('.ws-row[aria-selected="true"] .wt-row-note')).toContainText('편집')
      await page.getByRole('group', { name: '점 옮기기' }).getByRole('button', { name: /도는 점/ }).click()
      await expect(page.getByRole('button', { name: '도는 점', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      expect(await page.locator('.wa-body-lines line').count()).toBeGreaterThan(10)
      await page.getByRole('button', { name: /몸 틀 겹치기/ }).click()
      await expect(page.locator('.wa-body-lines')).toHaveCount(0)
      await page.getByRole('button', { name: /부위 펼치기/ }).click()
      await expect(page.locator('.ed-rig-layers.is-expanded')).toBeVisible()
      await shot(page, '7-pose')
      for (const control of await page.locator('.ws-bar button').all()) expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(34)
    })
  } finally {
    await fixture.dispose()
  }
})

// W81 F2b: 동작 검사 목록과 「지적 남긴 채 확정」, 「자동 정리」(보정), 「고른 컷만 다시 요청」(둘째 줄 요청 글, 후보를 그 컷에 겹쳐
// 보고 받기), 시간표의 구간 · 컷 그림 · 몸 틀 행, 관절 단계, 부위 숨김, 「지금 부위」 줄은 상태줄에.
test('W81 F2b: 검사 목록 · 자동 정리 · 고른 컷만 다시 요청 · 관절 · 부위 숨김', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W81 F2b')
  try {
    const stageOf = async (stageId: string) => new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), stageId)
    const motionStage = async () => stageOf(`motion-${(await openAsset(fixture.library, assetId)).meta.motions['걷기']}`)
    const hashOf = async (store: Promise<StageStore<PixelDocument>>) => documentHash((await (await store).readDraft()).document)
    const cutCels = async () => {
      const doc = (await (await motionStage()).readDraft()).document
      return Object.fromEntries(doc.frames.map(({ id }) => [id, JSON.stringify(drawnLayer(doc)?.cels[id] ?? null)]))
    }

    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const menu = async (name: RegExp) => {
        await page.locator('.ws-task').click()
        await page.getByRole('menu', { name: '하는 일' }).getByRole('menuitem', { name }).click()
      }
      // The motion's own checks come from the motion as read, with test issues while `__f2bIssues` is set.
      await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
        const original = handlers.get('motions:open')!
        ipcMain.removeHandler('motions:open')
        ipcMain.handle('motions:open', async (...args) => {
          const view = await original(...args) as { frames: { id: string }[]; review: unknown; canConfirm: boolean; pictureIssueCount: number; canConfirmWithIssues: boolean; rigFailures?: unknown[] }
          if (!(globalThis as { __f2bIssues?: boolean }).__f2bIssues || !view.review) return view
          const [, c2, , c4] = view.frames.map(({ id }) => id)
          return { ...view, canConfirm: false, pictureIssueCount: 1, canConfirmWithIssues: true, rigFailures: [
            { text: '2번: 외곽선이 끊김 — 칸(x,y): (30,20)', frameId: c2, cell: { frameId: c2, x: 30, y: 20, partId: null }, check: 'drawn', rule: 'outline' },
            { text: '4번: 발이 바닥에서 1칸 뜸', frameId: c4, check: 'plan', rule: 'ground', notice: true }
          ] }
        })
        // The test notes are not in the draft: the confirm is told what the screen asked (leave them), then confirms
        // the draft as it is.
        const confirm = handlers.get('motions:confirm')!
        ipcMain.removeHandler('motions:confirm')
        ipcMain.handle('motions:confirm', async (event, target, hash, leave, reason) => {
          if (!(globalThis as { __f2bIssues?: boolean }).__f2bIssues) return confirm(event, target, hash, leave, reason)
          ;(globalThis as { __f2bLeave?: unknown }).__f2bLeave = leave
          return confirm(event, target, hash, false, reason)
        })
      })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(next).toHaveText('걷기 만들기')

      // 보정: 「자동 정리」 off for this walk; the press keeps it.
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await expect(page.getByRole('button', { name: '자동 정리', exact: true })).toHaveAttribute('aria-pressed', 'false')
      await next.click()
      await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 300_000 })
      const pick = JSON.parse(await readFile(join((await motionStage()).dir, 'pick.json'), 'utf8')) as { job?: { skipCutCleanup?: boolean }; skipCutCleanup?: boolean }
      expect(pick.job?.skipCutCleanup ?? pick.skipCutCleanup).toBe(true)

      // The timeline: 구간 above, each cut's picture, 몸 틀 below (hidden until shown).
      const rows = page.locator('.ws-timeline .ws-row')
      await expect(rows.first()).toContainText('구간')
      await expect(rows.last()).toContainText('몸 틀')
      await expect(page.locator('.ws-timeline .wa-span').first()).toContainText('걷기')
      await expect(rows.nth(1).locator('img')).toHaveCount(6)
      await page.getByRole('button', { name: '몸 틀 · 숨김' }).click()
      await expect(page.locator('.wa-body-lines')).toBeVisible()
      await shot(page, '9-walk-rows')
      await page.getByRole('button', { name: '몸 틀 · 보임' }).click()
      await expect(page.locator('.wa-body-lines')).toHaveCount(0)

      // The picture review, then the test issues: one 그림 검사 지적 (막힘) on cut 2, one 알림 on cut 4.
      await expect(next).toHaveText('Claude에게 검토 요청')
      await next.click()
      await expect(next).toHaveText('걷기 확정', { timeout: 120_000 })
      await app.evaluate(() => { (globalThis as { __f2bIssues?: boolean }).__f2bIssues = true })
      // A paint and its undo make the draft read again.
      await page.locator('.wt-cut').nth(5).click()
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const canvas = await box(page, '.ws-canvas-area canvas')
      const before = await hashOf(motionStage())
      await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.15)
      await expect.poll(() => hashOf(motionStage())).not.toBe(before)
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(() => hashOf(motionStage())).toBe(before)
      await expect(page.locator('.ws-checks-btn')).toContainText('막힘 1', { timeout: 15_000 })
      await expect(page.locator('.ws-checks-btn')).toContainText('알림 1')
      await expect(next).toHaveText('지적 남긴 채 확정')
      await page.locator('.ws-checks-btn').click()
      const list = page.locator('.ws-check')
      await expect(list.first()).toContainText('그림 검사 · 2번: 외곽선이 끊김')
      await expect(list.first()).toContainText('컷 2 · 픽셀 30, 20')
      await list.first().click()
      await expect(page.locator('.wt-cut').nth(1)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.ws-info')).toContainText('컷 2')
      await shot(page, '10-motion-checks')
      await list.nth(1).click()
      await expect(page.locator('.wt-cut').nth(3)).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      // 「지적 남긴 채 확정」: 걷기 1판.
      await next.click()
      await expect.poll(async () => (await (await motionStage()).latestVersion())?.version ?? 0, { timeout: 30_000 }).toBe(1)
      expect(await app.evaluate(() => (globalThis as { __f2bLeave?: unknown }).__f2bLeave)).toBe(true)
      await expect(page.locator('.ws-state')).toContainText('걷기 1판 확정 · 그림 검사 지적 1건 남김')
      await app.evaluate(() => { (globalThis as { __f2bIssues?: boolean }).__f2bIssues = false })

      // 「고른 컷만 다시 요청」 on cut 3: the request on the second line, its candidate over cut 3, then 받기.
      await page.locator('.wt-cut').nth(2).click()
      await expect(page.locator('.wt-cut').nth(2)).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: '연필', exact: true }).click()
      const clean = await cutCels()
      await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.15)
      await expect.poll(async () => (await cutCels()).c3).not.toBe(clean.c3)
      const painted = await cutCels()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유' })
      await expect(reason).toBeVisible()
      await expect(page.locator('.ws-state')).toContainText('고른 컷 3')
      // Cut 3 was painted by hand: it goes only with 「손질한 컷도」.
      await expect(next).toBeDisabled()
      await page.getByRole('button', { name: '손질한 컷도' }).click()
      await reason.fill('머리 위 튀어나온 픽셀 정리')
      await expect(next).toHaveText('다시 요청 · 1컷')
      await shot(page, '11-cut-ask')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled({ timeout: 30_000 })
      await expect(page.locator('.ws-state')).toContainText('후보')
      await shot(page, '12-cut-candidate')
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: fixture.library.root, assetId })
      const redo = runs.find(({ task }) => task.kind === 'redo')
      expect(redo?.task.kind === 'redo' && redo.task.redo.kind === 'cuts' ? redo.task.redo.frameIds : null).toEqual(['c3'])
      expect(redo?.task.kind === 'redo' ? redo.task.skipCutCleanup : null).toBe(true)
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('후보를 받음')
      const taken = await cutCels()
      expect(Object.keys(taken).filter((id) => taken[id] !== painted[id]).every((id) => id === 'c3')).toBe(true)

      // 관절: the joints on the 모형, picked in the rows and dragged on the canvas.
      await menu(/^관절/)
      await expect(page.locator('.ws-task')).toContainText('관절')
      const jointRows = page.locator('.ws-timeline .ws-row')
      expect(await jointRows.count()).toBeGreaterThan(5)
      await jointRows.nth(1).click()
      await expect(jointRows.nth(1)).toHaveAttribute('aria-selected', 'true')
      const joints = await hashOf(stageOf('05-joints'))
      const point = await box(page, '.ed-point-strong')
      const cell = Number(/(\d+)배/.exec((await page.locator('.ws-info').textContent()) ?? '')?.[1] ?? 1)
      await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2)
      await page.mouse.down()
      await page.mouse.move(point.x + point.width / 2 + cell * 2, point.y + point.height / 2, { steps: 4 })
      await page.mouse.up()
      await expect.poll(() => hashOf(stageOf('05-joints'))).not.toBe(joints)
      await shot(page, '13-joints')
      await page.getByRole('button', { name: /^되돌리기/ }).last().click()
      await expect.poll(() => hashOf(stageOf('05-joints'))).toBe(joints)

      // 자세 확인: a part hidden from view only; the part line on the status bar, not over the picture.
      await menu(/^자세 확인/)
      await expect(page.locator('.ws-task')).toContainText('자세 확인')
      await page.locator('.wt-row-name', { hasText: '오른 아래팔' }).click()
      await expect(page.locator('.ws-info')).toContainText('지금 부위: 오른 아래팔')
      await expect(page.locator('.ed-focus-tag')).toHaveCount(0)
      const parts = await hashOf(stageOf('06-parts'))
      await page.getByRole('button', { name: '머리 · 보임' }).click()
      await expect(page.getByRole('button', { name: '머리 · 숨김' })).toBeVisible()
      await shot(page, '14-part-hidden')
      expect(await hashOf(stageOf('06-parts'))).toBe(parts)

      // 받는 곳: the game the character was made for.
      await menu(/게임에 보내기/)
      await expect(page.getByRole('dialog', { name: '확인 칸' })).toContainText('aixel 보관함 →')
    })
  } finally {
    await fixture.dispose()
  }
})
