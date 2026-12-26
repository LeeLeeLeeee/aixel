import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readPolish } from '../../src/core/stages/motionPolishState'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { readMotion, openMotion } from '../../src/core/stages/motions'
import { openLibraryDoc, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { openAsset } from '../../src/core/asset'
import { DIRECTION_WORDS } from '../../src/shared/rig'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { registerPose } from './stageScreen'
import { openStage } from './w82Tabs'
import { typeValue } from './typeValue'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

test('W233 · 박자 막대와 카드의 선택, 시간, 되돌리기, 재생이 맞는다', async () => {
  const { fixture, open } = await tallCopy('W233')
  try {
    await open(async page => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-next').click()
      const screen = page.locator('.motion-pose')
      await expect(screen.locator('.mp-images img').first()).toBeVisible({ timeout: 30000 })
      const picks = screen.locator('.ct-pick'), grips = screen.locator('.ct-grip')
      const cards = screen.locator('.mp-cuts article'), times = cards.locator('.mp-time')
      const undo = screen.getByRole('button', { name: '되돌리기', exact: true })
      const caption = screen.locator('.ct-caption > span')
      await picks.nth(1).click()
      await expect(cards.nth(1)).toHaveAttribute('aria-current', 'true')
      await expect(caption).toHaveText('100 / 660 ms')
      await expect(screen.getByText('▶ 원래 속도')).toBeInViewport({ ratio: 1 })
      await expect(screen.locator('.cut-timing')).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: test.info().outputPath('walk.png') })
      const width = (await screen.locator('.ct-track').boundingBox())!.width
      expect((await picks.nth(1).boundingBox())!.width).toBeCloseTo(width * 150 / 660, 0)
      const grip = (await grips.nth(1).boundingBox())!
      const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + width / 11, y, { steps: 5 })
      await expect(caption).toHaveText('100 / 720 ms')
      await expect(times.nth(1)).toHaveText('210ms ↔')
      expect((await grips.nth(1).boundingBox())!.y).toBe(grip.y)
      await page.screenshot({ path: test.info().outputPath('drag.png') })
      await page.mouse.up()
      await expect(cards.nth(1)).toContainText('잠금 풀기')
      await expect(times).toHaveText([100, 210, 80, 100, 150, 80].map(ms => `${ms}ms ↔`))
      await expect(screen.locator('.ct-tick')).toHaveText(['0', '100', '310', '390', '490', '640'])
      await undo.click()
      await expect(caption).toHaveText('100 / 660 ms')
      await expect(cards.nth(1)).not.toContainText('잠금 풀기')
      await cards.nth(2).locator('button').first().click()
      await expect(picks.nth(2)).toHaveAttribute('aria-pressed', 'true')
      const time = (await times.nth(2).boundingBox())!
      await page.mouse.move(time.x + 5, time.y + 5)
      await page.mouse.down()
      await page.mouse.move(time.x + 35, time.y + 5)
      await expect(caption).toHaveText('250 / 690 ms')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(caption).toHaveText('250 / 660 ms')
      await grips.nth(2).press('ArrowRight')
      await expect(caption).toHaveText('250 / 670 ms')
      await undo.click()
      await expect(caption).toHaveText('250 / 660 ms')
      await screen.getByText('▶ 원래 속도').click()
      await expect(grips.first()).toBeDisabled()
      await expect.poll(() => screen.locator('.ct-head').evaluate(el => el.getBoundingClientRect().left))
        .toBeGreaterThan(grip.x)
      await page.screenshot({ path: test.info().outputPath('play.png') })
      await screen.getByText('■ 멈춤').click()
      await expect(grips.first()).toBeEnabled()

      await screen.getByRole('button', { name: '더 보기', exact: true }).click()
      const editor = page.locator('.pm-bottom')
      await page.locator('[aria-controls=pm-more]').click()
      const add = page.getByRole('button', { name: '뒤에 더하기', exact: true })
      for (let n = 7; n <= 12; n++) {
        await add.click()
        await expect(editor.locator('.ct-pick')).toHaveCount(n)
      }
      await typeValue(page, '컷 11 시간', 20)
      const short = editor.locator('.ct-pick').nth(10)
      await expect(short).toHaveAttribute('title', /^11 .+ · 20ms$/)
      await expect(short.locator('span')).toBeHidden()
      expect((await short.boundingBox())!.width).toBeCloseTo(28, 0)
      expect(await editor.locator('.ct-scroll').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      await short.click()
      await expect(editor.locator('.pm-cut').nth(10)).toHaveAttribute('data-picked', 'true')
      await expect(editor.locator('.pm-cut').nth(10)).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath('twelve.png') })
      const edge = (await editor.locator('.ct-grip').nth(10).boundingBox())!
      await expect(editor.locator('.ct-grip').nth(10)).toBeInViewport({ ratio: 1 })
      expect(edge.width).toBeGreaterThanOrEqual(16)
      await page.mouse.move(edge.x + 11, edge.y + 5)
      await page.mouse.down()
      await page.mouse.move(edge.x + 11 + (await short.boundingBox())!.width / 2, edge.y + 5)
      await page.mouse.up()
      await expect(short).toHaveAttribute('title', /30ms$/)
      await expect(editor.locator('.ct-pick').last()).toBeInViewport({ ratio: 1 })
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(short).toHaveAttribute('title', /20ms$/)
    })
  } finally {
    await fixture.dispose()
  }
})

for (const camera of ['side', 'top-down', 'quarter'] as const) {
  test(`B7c · ${camera} · 걷기 사본 열기`, async () => {
    const { fixture, assetId, open } = await tallCopy(`B7c ${camera}`)
    try {
      const asset = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(asset)
      await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera, view: camera === 'side' ? 'side' : 'top' } })
      await open(async page => {
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        const next = page.locator('.ws-next')
        await expect(next).toContainText('자세 만들기')
        await expect(page.locator('.ws-todo')).toContainText('AI 호출 없이')
        await expect(page.getByLabel('자세 요청')).toHaveAttribute('placeholder', '자세 메모 (선택)')
        await next.click()
        const screen = page.locator('.motion-pose')
        await expect(screen).toContainText('걷기 / 자세')
        const chips = screen.locator('nav > button').filter({ hasText: /^(오른쪽|왼쪽|아래쪽|위쪽)/ })
        const dirs = camera === 'side' ? ['오른쪽', '왼쪽'] : camera === 'top-down'
          ? ['아래쪽(정면)', '오른쪽', '위쪽(뒷면)', '왼쪽'] : ['오른쪽 아래', '오른쪽 위', '왼쪽 아래', '왼쪽 위']
        await expect(chips).toHaveCount(dirs.length)
        expect((await chips.allTextContents()).map(t => t.split(' · ')[0])).toEqual(dirs)
        await expect(chips.last()).toContainText('뒤집기')
        await expect(screen.locator('.mp-dot').first()).toBeVisible()
        await expect(screen.locator('.mp-images img').first()).toBeVisible({ timeout: 30000 })
        if (camera === 'quarter') await test.step('W232 관절 둘레의 고리를 끌고, 화살표로 옮기고, 이름표에 적는다', async () => {
          const undo = screen.getByRole('button', { name: '되돌리기', exact: true })
          const button = (name: string) => screen.getByRole('button', { name, exact: true })
          const knob = button('왼 위팔 앞으로 들기 끌기'), value = button('왼 위팔 앞으로 들기 직접 적기')
          await button('왼 위팔').focus()
          await page.keyboard.press('Enter')
          const first = Number.parseInt((await value.textContent())!, 10)
          const at = (await knob.boundingBox())!
          // 끌기 시작해도 건드리지 않은 관절은 제자리에 있다.
          const other = await button('오른손').boundingBox()
          await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
          await page.mouse.down()
          await page.mouse.move(at.x + at.width / 2 + 12, at.y + at.height / 2 - 8, { steps: 4 })
          await expect(value).not.toHaveText(`${first}°`)
          const dragged = Number.parseInt((await value.textContent())!, 10)
          expect(await button('오른손').boundingBox()).toEqual(other)
          await expect(undo).toBeDisabled()
          await page.mouse.up()
          await expect(undo).toBeEnabled()
          await expect(value).toHaveText(`${dragged}°`)
          await knob.focus()
          await page.keyboard.press('ArrowLeft')
          await expect(value).toHaveText(`${dragged - 1}°`)
          await expect(screen).toHaveAttribute('aria-busy', 'false')
          await undo.click()
          await expect(value).toHaveText(`${dragged}°`)
          await expect(screen).toHaveAttribute('aria-busy', 'false')
          await undo.click()
          await expect(value).toHaveText(`${first}°`)
          await expect(undo).toBeDisabled()
          await button('골반').focus()
          await page.keyboard.press('Enter')
          await button('바닥에서 높이 직접 적기').click()
          await screen.getByRole('spinbutton', { name: '바닥에서 높이 키' }).fill('0.05')
          await page.keyboard.press('Enter')
          await expect(button('바닥에서 높이 직접 적기')).toHaveText('0.05키')
          await expect(undo).toBeEnabled()
          await expect(screen).toHaveAttribute('aria-busy', 'false')
        })
        await screen.getByText('▶ 원래 속도').click()
        await expect(screen.getByRole('button', { name: /^자세 정하고 그리기/ })).toBeEnabled()
        expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual({})
        await expect(screen.getByText('■ 멈춤')).toBeVisible()
        if (camera !== 'side') return
        test.slow()
        // 부위로 등록한 옛 동작은 자세를 고쳐 다시 확정하고 다듬는다.
        await registerPose(page, { root: fixture.library.root, assetId }, '걷기')
        const current = await openAsset(fixture.library, assetId)
        expect(current.meta.motions['걷기']).toBeTruthy()
        const stage = new StageStore<PixelDocument>(current, 'motion-' + current.meta.motions['걷기'])
        const before = await readMotion(stage)
        const model = before.model!
        const cut = screen.locator('.mp-cuts article').nth(1)
        await cut.locator('button').first().click()
        await screen.getByText('디딤발 ▾').click()
        await screen.locator('fieldset details[open] button[aria-pressed=true]').first().click()
        await expect(cut).toContainText('잠금')
        await screen.getByText('▶ 원래 속도').click()
        await screen.locator('.primary').click()
        await expect(screen.getByRole('status')).toContainText('자세 정함', { timeout: 30000 })
        const after = await readMotion(stage)
        expect(after.model!.version).toBe(model.version)
        expect(after.plan.rig!.poses[1]).not.toEqual(before.plan.rig!.poses[1])
        const original = await readLibraryVersion(fixture.library, 'motion', model.motionId, model.version)
        if (original.kind !== 'motion') throw new Error('동작 판이 없습니다.')
        expect(original.cuts[1]).not.toHaveProperty('support')
        await screen.getByRole('button', { name: '다듬기 · AI', exact: true }).click()
        const work = page.locator('.motion-polish')
        await work.getByRole('button', { name: /컷 받기/ }).click({ timeout: 60000 })
        await expect(work.getByRole('button', { name: '직접 손질' })).toBeVisible({ timeout: 30000 })
        const doc = (await stage.readDraft()).document
        const frames = doc.frames
        const id = frames[1].id
        const at = doc.layers.findIndex(l => l.kind === 'pixel' && l.visible && l.cels[id])
        const layer = doc.layers[at]
        if (layer?.kind !== 'pixel') throw new Error('손질할 층이 없습니다.')
        const x = layer.cels[id].x
        await stage.saveEdit({ author: 'human', reason: '손질', baseHash: documentHash(doc),
          changes: [{ type: 'value', path: ['layers', at, 'cels', id, 'x'], before: x, after: x + 1 }] })
        const layers = (await stage.readDraft()).document.layers
        await work.getByRole('button', { name: '자세', exact: true }).click()
        await cut.locator('button').first().click()
        const time = await cut.locator('.mp-time').boundingBox()
        await page.mouse.move(time!.x + 5, time!.y + 5)
        await page.mouse.down()
        await page.mouse.move(time!.x + 15, time!.y + 5)
        await page.mouse.up()
        await expect(cut).toContainText(`${frames[1].durationMs + 10}ms`)
        await screen.getByText('▶ 원래 속도').click()
        await screen.locator('.primary').click()
        await expect(screen.getByRole('status')).toContainText('자세 정함', { timeout: 30000 })
        expect((await readMotion(stage)).model!.version).toBe(model.version + 1)
        const saved = (await stage.readDraft()).document
        expect(saved.frames[1].durationMs).toBe(frames[1].durationMs + 10)
        expect(saved.layers).toEqual(layers)
        await screen.getByText('더 보기').click()
        await page.locator('[aria-controls=pm-more]').click()
        const strip = page.locator('.pm-cut')
        await strip.first().click()
        const add = page.getByRole('button', { name: '뒤에 더하기', exact: true })
        await add.click()
        await expect(strip).toHaveCount(frames.length + 1)
        await add.click()
        await expect(strip).toHaveCount(frames.length + 2)
        await strip.last().click()
        await page.locator('.pm-chain').getByRole('button', { name: '지우기', exact: true }).click()
        await expect(strip).toHaveCount(frames.length + 1)
        await page.locator('.ed-crumb-link', { hasText: '자세' }).click()
        await expect(screen.getByRole('status')).toContainText('손질한 그림과 맞지 않습니다')
        await expect(screen.locator('.primary')).toBeDisabled()
        await screen.getByText('등록한 컷 구성으로 되돌리기').click()
        await expect(screen.locator('.mp-cuts article')).toHaveCount(frames.length)
        await expect(cut).toContainText(`${frames[1].durationMs + 10}ms`)
        expect((await stage.readDraft()).document).toEqual(saved)
        await screen.getByText('되돌리기', { exact: true }).click()
        await expect(screen.locator('.mp-cuts article')).toHaveCount(frames.length + 1)
        await screen.getByText('▶ 원래 속도').click()
        await screen.getByText('새 구성으로 바뀐 컷만 다시 다듬기').click()
        await expect(work).toBeVisible({ timeout: 90000 })
        const revised = (await stage.readDraft()).document
        expect(revised.frames).toHaveLength(frames.length + 1)
        expect(revised.frames.map(f => f.id)).toEqual((await readMotion(stage)).model!.cutIds)
        expect(revised.frames.slice(3)).toEqual(saved.frames.slice(1, -1))
        const kept = revised.layers.find(l => l.id === layer.id)
        expect(kept?.kind === 'pixel' && kept.cels[id].x).toBe(x + 1)
        expect(revised.layers.every(l => l.kind !== 'pixel' || !l.cels[frames.at(-1)!.id])).toBe(true)
        const state = (await readPolish(stage))!
        expect(state.received[id]).toBeTruthy()
        const added = revised.frames.slice(1, 3).map(f => f.id)
        for (const fid of added) {
          expect(revised.layers.some(l => l.kind === 'pixel' && l.cels[fid])).toBe(true)
          expect(state.received[fid]).toBeUndefined()
        }
        const target = { root: fixture.library.root, assetId, stageId: 'motion-' + current.meta.motions['걷기'] }
        const result = (await openMotion(target)).polish!.frames
        // The two inserted cuts depend on the hand-edited key. Only the other keys can run yet.
        const expected = result.filter(f => f.key && f.stale && !f.hand).map(f => f.id)
        for (const fid of added) expect(result.find(f => f.id === fid)!.keysPending).toContain(id)
        expect(expected).not.toContain(id)
        const receive = work.getByRole('button', { name: `${expected.length}컷 받기` })
        await expect(receive).toBeEnabled({ timeout: 60000 })
        const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), target)
        const job = runs.find(r => r.target.stageId === target.stageId)!.task
        expect(job.kind === 'stage' && job.polish?.cuts).toEqual(expected)
        await stage.undo()
        expect((await stage.readDraft()).document).toEqual(saved)
        expect((await readPolish(stage))!.plan.cuts.map(c => c.id)).toEqual(saved.frames.map(f => f.id))
        expect((await readMotion(stage)).model!.cutIds).toEqual(saved.frames.map(f => f.id))
        await stage.redo()
        expect((await stage.readDraft()).document).toEqual(revised)
        expect(await readPolish(stage)).toEqual(state)
        await receive.click()
        const polished = work.locator('.polish-strip')
        await expect(polished).toContainText('손질')
        await polished.getByRole('button', { name: /손질/ }).click()
        await work.getByRole('button', { name: '그대로 두기' }).click()
        const remaining = work.getByRole('button', { name: '바뀐 컷 다시 다듬기 · 2컷 · AI' })
        await expect(remaining).toBeEnabled({ timeout: 30000 })
        await remaining.click()
        await work.getByRole('button', { name: '2컷 받기' }).click({ timeout: 60000 })
        await expect(work.getByRole('region', { name: '검토와 확정' })).toBeVisible({ timeout: 30000 })
        const accepted = (await readPolish(stage))!
        for (const fid of added) expect(accepted.received[fid]).toBeTruthy()
        const final = (await stage.readDraft()).document.layers[at]
        expect(final.kind === 'pixel' && final.cels[id].x).toBe(x + 1)
      })
    } finally {
      await fixture.dispose()
    }
  })
}

test('B7c · 가짜 자세 잡기의 실패는 버리고 성공은 한 번에 되돌린다', async () => {
  const { fixture, assetId, open } = await tallCopy('B7c AI')
  try {
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-next').click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('걷기 / 자세')
      const asset = await openAsset(fixture.library, assetId)
      const { copies } = JSON.parse(await readFile(join(asset.dir, 'motion-look.json'), 'utf8'))
      const current = () => openLibraryDoc(fixture.library, 'motion', copies[0].id)
      const { hash, document } = await current()
      if (document.kind !== 'motion') throw new Error('동작 사본이 없습니다.')
      const cut = document.cuts[0].id
      const before = document.keys[cut].pose['torso.bend'] ?? 0
      const plan = { modelPose: { cut, values: { 'torso.bend': { before, after: before + 1 } }, reason: '상체 기울이기' } }
      const cli = join(fixture.library.root, '..', 'bin', 'codex')
      const script = `#!/bin/sh\nFAKE_PLAN='${JSON.stringify(plan)}' node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`
      await writeFile(cli, script + 'exit 1\n')
      await screen.getByText('자세 잡기 · AI').click()
      await expect(screen.getByRole('status')).toContainText('자세 잡기 안 됨', { timeout: 40000 })
      expect((await current()).hash).toBe(hash)
      await writeFile(cli, script)
      await screen.getByText('다시 잡기 · AI').click()
      await expect(screen.getByRole('status')).toContainText('자세 잡기 끝', { timeout: 40000 })
      expect((await current()).hash).not.toBe(hash)
      await screen.getByText('AI 편집 되돌리기').click()
      await expect.poll(async () => (await current()).hash).toBe(hash)
    })
  } finally {
    await fixture.dispose()
  }
})

test('B7c · 더 보기로 사본을 열고 자세로 복귀한다', async () => {
  const { fixture, assetId, open } = await tallCopy('B7c 더 보기')
  try {
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('자세 만들기')
      await page.getByTitle('동작 편집기에서 열기', { exact: true }).click()
      await expect(page.getByRole('button', { name: '판 확정', exact: true })).toBeDisabled()
      await page.locator('.ed-crumb-link', { hasText: '자세' }).click()
      await expect(page.locator('.motion-pose')).toContainText('걷기 / 자세')
      const screen = page.locator('.motion-pose')
      const second = screen.locator('nav button').nth(1)
      await second.click()
      const screenWord = (await second.innerText()).split(' · ')[0]
      const screenDir = Object.entries(DIRECTION_WORDS).find(([, word]) => word === screenWord)![0]
      const cut = screen.locator('.mp-cuts article').nth(2)
      await cut.locator('button').first().click()
      await screen.getByText('더 보기').click()
      await expect(page.locator('.pm-cut-pick[aria-pressed=true]')).toHaveAttribute('aria-label', '컷 3')
      await page.locator('[aria-controls=pm-more]').click()
      await expect(page.getByLabel('방향', { exact: true })).toHaveValue(screenDir)
      const label = page.getByLabel('컷 이름', { exact: true })
      await label.fill('새 자세')
      await label.press('Enter')
      await expect(page.locator('.pm-cut-pick[aria-pressed=true]')).toContainText('새 자세')
      await page.locator('.ed-crumb-link', { hasText: '자세' }).click()
      await expect(cut).toContainText('잠금')
      await cut.getByText(/키로|사이로/).click()
      await expect(cut).toContainText('잠금 풀기')
      await page.evaluate(() => { window.confirm = () => true })
      await screen.getByText('사본 버리기').click()
      await expect(next).toHaveText('자세 만들기')
      expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual({})
    })
  } finally {
    await fixture.dispose()
  }
})

test('B7c · 계획 동작의 이름, 컷, 시간, 디딤발을 가져오고 원래 시트를 보존한다', async () => {
  const { fixture, assetId, open } = await tallCopy('B7c 계획 이전')
  const cuts = planCuts(6).map((cut, i) => ({ ...cut, durationMs: 100 + i * 10, supportFoot: i < 3 ? 'left' as const : 'right' as const }))
  const { stage: old } = await oldPlan(fixture.library, assetId, { name: '걷기', cuts, loop: true, drawn: false })
  try {
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^걷기/)
      const asset = await openAsset(fixture.library, assetId)
      const before = await readMotion(old)
      await expect(page.locator('.ws-state')).toHaveText('자세 정하기 전', { timeout: 15_000 })
      await page.locator('.ws-next').and(page.getByRole('button', { name: '자세 정하기', exact: true })).click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('걷기 / 자세')
      const { copies } = JSON.parse(await readFile(join(asset.dir, 'motion-look.json'), 'utf8'))
      const { document } = await openLibraryDoc(fixture.library, 'motion', copies[0].id)
      if (document.kind !== 'motion') throw new Error('동작 사본이 없습니다.')
      expect(document.cuts).toEqual(before.aiPlan!.cuts.map(c => ({
        id: c.cutId, label: c.poseText, ms: c.durationMs, air: false, support: [c.supportFoot === 'left' ? 'foot_l' : 'foot_r']
      })))
      expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual(asset.meta.motions)
      await screen.getByText('▶ 원래 속도').click()
      await screen.getByRole('button', { name: /^자세 정하고 그리기/ }).click()
      await expect(page.locator('.motion-compare')).toBeVisible({ timeout: 60_000 })
      expect((await openAsset(fixture.library, assetId)).meta.motions['걷기']).not.toBe(asset.meta.motions['걷기'])
      expect(await readMotion(old)).toEqual(before)
    })
  } finally {
    await fixture.dispose()
  }
})

test('확정한 자세의 바뀐 컷을 다듬기를 다시 열 때 바로 표시한다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W111 다듬기 다시 열기')
  try {
    await open(async page => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('row').getByRole('button', { name: '톨', exact: true }).click()
      await page.locator('.ws-map .ws-tab[data-tab="new"]').click()
      await page.locator('.ws-next', { hasText: '자세 만들기' }).click()
      const pose = page.locator('.motion-pose')
      const confirm = pose.locator('header .primary')
      const values = pose.locator('nav details').filter({ has: page.locator('summary', { hasText: '틀 ▾' }) })
      await expect(pose.locator('.mp-images img').first()).toBeVisible({ timeout: 30_000 })
      // 부위로 등록한 옛 동작만 자세를 고친 뒤 다듬기로 돌아간다.
      await registerPose(page, { root: fixture.library.root, assetId }, '걷기')
      await expect(pose.locator('.mp-images img').first()).toBeVisible({ timeout: 30_000 })
      if (await values.getAttribute('open') === null) await values.locator('summary').click()
      for (const [label, value] of Object.entries({ 보폭: '1.1', 빠르기: '800', '몸 오르내림': '1', '팔 흔들기': '40' })) {
        await values.locator('label', { hasText: label }).locator('input').fill(value)
      }
      await values.getByRole('button', { name: '값으로 다시 만들기' }).click()
      await values.locator('summary').click()
      await pose.getByRole('button', { name: '방향 나란히' }).click()
      await pose.getByText('▶ 원래 속도').click()
      await confirm.click()
      await expect(pose.getByRole('status')).toContainText('자세 정함', { timeout: 30_000 })
      await pose.getByRole('button', { name: '다듬기 · AI', exact: true }).click()
      const polish = page.locator('.motion-polish')
      await polish.getByRole('button', { name: /컷 받기/ }).click({ timeout: 60_000 })
      await expect(polish.getByRole('region', { name: '검토와 확정' })).toBeVisible({ timeout: 30_000 })
      await polish.getByLabel('밀어 보기').fill('50')
      await polish.getByRole('button', { name: '바뀐 칸', exact: true }).click()
      const asset = await openAsset(fixture.library, assetId)
      const target = { root: fixture.library.root, assetId, stageId: 'motion-' + asset.meta.motions['걷기'] }
      const strip = polish.locator('.polish-strip')
      await expect(strip.locator('button').first()).toBeVisible()
      await expect(strip).not.toContainText('자세 바뀜')
      await polish.getByRole('button', { name: '자세', exact: true }).click()
      await pose.locator('.mp-cuts article').nth(1).locator('button').first().click()
      await pose.locator('summary', { hasText: '좌우 대칭' }).click()
      await pose.getByRole('button', { name: '좌우 뒤집기', exact: true }).click()
      await pose.getByText('▶ 원래 속도').click()
      await confirm.click()
      await expect(pose.getByRole('status')).toContainText('자세 정함', { timeout: 30_000 })
      const changed = (await openMotion(target)).polish?.frames.filter(frame => frame.stale)
      expect(changed?.length).toBeGreaterThan(0)
      await pose.getByRole('button', { name: '다듬기 열기', exact: true }).click()
      await expect(strip).toContainText('자세 바뀜')
      await expect(polish.getByRole('button', { name: /바뀐 컷 다시 다듬기/ })).toBeEnabled()
    })
  } finally {
    await fixture.dispose()
  }
})
