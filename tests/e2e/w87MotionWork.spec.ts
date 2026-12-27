// W87 동작: 옛 동작 고르기(MotionPicker)와 옛 동작 화면의 수습을 캐릭터 작업 화면으로 옮긴 것.
// 1. 부위를 모형 자세대로 돌려 붙이던 방식(W166에서 새 동작에는 없앰): 만들다 멈춘 옛 동작만 이어서 만들고, 「자세로 만들기」로 옮긴다.
// 2. 수습: 기준 그림이 새 판이 되면 「새 기준 고르기」 · 「옛 기준 그대로 쓰기」(다시 열어도 같은 질문이 남지 않음),
//    「고른 컷만 다시 요청」은 자세 정하기로 잇는다.
// 3. 리뷰 반영: 자세 검토 거절, 만드는 중 나갔다 오기, 그만두기.
import { expect, test, type Page } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { actLibraryDoc, addLibraryMotion, openLibraryDoc, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { StageStore } from '../../src/core/stage'
import { motionStageId, readMotion, settingsPath } from '../../src/core/stages/motions'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { defaultMotions } from '../../src/shared/mannequinMotion'
import { MOTIONS_IPC } from '../../src/shared/motions'
import { STAGE_IPC } from '../../src/shared/stages'
import { pauseIpc } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { seedPartsPick } from '../fixtures/partsPick'
import { makeFromParts, openStoppedParts, pythonOptions, reopenMotion } from './stageScreen'
import { expectMotion, expectNewMotion } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

const shots = process.env.AIXEL_E2E_SHOTS
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
}
const stop = (page: Page) => page.locator('.ws-todo').getByRole('button', { name: '멈추기', exact: true })
const expectBlocked = async (page: Page, why: string) => {
  const next = page.locator('.ws-next')
  await expect(next).toHaveText('막힌 곳 보기')
  await expect(next).toHaveClass(/ws-blocked/)
  await next.click()
  await expect(page.locator('.ws-todo-warn')).toContainText(why)
  await page.keyboard.press('Escape')
}
const crumb = (page: Page) => page.locator('.ws-crumb-menu').first()
const pickMenu = async (page: Page, item: string | RegExp) => {
  await crumb(page).click()
  await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: item, exact: true }).click()
}

/** The stand-in AI waits while `hold` exists, and its pose review says no while `refuse` exists. */
async function controlAi(root: string) {
  const hold = join(dirname(root), 'hold-ai')
  const refuse = join(dirname(root), 'refuse-pose')
  const cli = join(dirname(root), 'bin', 'codex')
  const no = JSON.stringify({ message: JSON.stringify({ ok: false, note: REFUSED }), edits: [] })
  const script = await readFile(cli, 'utf8')
  await writeFile(cli, script.replace('#!/bin/sh\n', `#!/bin/sh\nwhile [ -e "${hold}" ]; do sleep 0.1; done\n`)
    .replace('\nFAKE_PLAN=', `\nif [ -e "${refuse}" ]; then FAKE_PLAN='${no}' exec node "${join(process.cwd(), 'tests/fixtures/fake-cli.mjs')}" "$@"; fi\nFAKE_PLAN=`))
  return { hold: () => writeFile(hold, ''), go: () => rm(hold, { force: true }), refuse: () => writeFile(refuse, ''), allow: () => rm(refuse, { force: true }) }
}
const REFUSED = '3번 컷의 다리가 겹쳐 걷기로 읽기 어렵습니다.'

test('W166 동작: 새 동작은 자세로만 만들고, 부위로 만들다 멈춘 옛 동작은 이어 만들거나 자세로 옮긴다', async () => {
  test.setTimeout(300_000)
  const { fixture, assetId, open } = await tallCopy('W166 옛 방식')
  try {
    const target = { root: fixture.library.root, assetId }
    await open(async (page) => {
      const next = page.locator('.ws-next')
      const menu = page.getByRole('menu', { name: '동작' })
      const toPose = page.locator('.ws-bar').getByRole('button', { name: '자세로 만들기', exact: true })
      const motions = async () => (await openAsset(fixture.library, assetId)).meta.motions
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)
      await expect(next).toHaveText('자세 만들기')
      await crumb(page).click()
      await expect(menu.getByRole('menuitemcheckbox', { name: '새 동작 · 걷기' })).toBeVisible()
      await expect(menu.getByText(/부위를 돌려|예전 방식|새 기준으로 만들기|자세로 만들기/)).toHaveCount(0)
      await shot(page, 'w166-new-motion-menu')
      await page.keyboard.press('Escape')

      // 멈춘 옛 동작: 이어서 만드는 것이 큰 단추이고, 옆에서 자세로 옮긴다.
      await openStoppedParts(page, target)
      const old = await motions()
      await shot(page, 'w166-stopped-parts')
      await toPose.click()
      const pose = page.locator('.motion-pose')
      await expect(pose).toContainText('걷기 / 자세')
      await expect(pose.getByRole('button', { name: /자세 정하고 그리기/ })).toBeVisible()
      await expect(pose.getByRole('button', { name: '부위로 만들기' })).toHaveCount(0)
      expect(await motions()).toEqual(old)
      await pose.getByRole('button', { name: '‹ 동작', exact: true }).click()
      await reopenMotion(page, target, '걷기')
      await expect(next).toHaveText('걷기 이어서 만들기 · AI')
      await next.click()
      await expectMotion(page, '걷기', 180_000)
      await expect(page.locator('.wt-cut')).toHaveCount(6)
      expect(await motions()).toEqual(old)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W90 동작: 반복 계획이 멈춘 동작을 내 차례에서 열고 같은 초안에서 컷을 줄인다', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W90 반복 경계')
  try {
    const name = '반복 확인 걷기'
    const walk = defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc
    const first = walk.cuts[0]
    const middle = walk.cuts.find(({ id }) => id !== first.id && walk.keys[id])!
    const strike = { ...middle, id: 'strike' }
    const last = { ...first, id: 'repeat-first' }
    const motion = await addLibraryMotion(fixture.library, 'humanoid-walk', {
      ...walk, name, travel: 0, loop: true,
      hit: { cutId: strike.id, chain: 'arm_r' },
      cuts: [first, middle, strike, last],
      keys: { [first.id]: walk.keys[first.id], [middle.id]: walk.keys[middle.id], [strike.id]: walk.keys[middle.id], [last.id]: walk.keys[first.id] }
    }, true, [])

    await open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)
      const next = page.locator('.ws-next')
      // 첫 컷과 끝 컷이 같은 계획은 만들기 전에 멈춘다.
      await seedPartsPick({ root: fixture.library.root, assetId }, { name, motion: { kind: 'library', id: motion.id, version: motion.version! }, stop: '기준 방향 · 계획 검사에서 막힘: 4번이 1번과 같음' }, pythonOptions)
      await reopenMotion(page, { root: fixture.library.root, assetId }, name)
      await expect(page.locator('.ws-state')).toHaveText('검사에서 멈춤', { timeout: 120_000 })
      const firstImage = page.getByRole('img', { name: '첫 컷', exact: true })
      await expect(firstImage).toBeVisible()
      await expect(page.getByRole('img', { name: '끝 컷', exact: true })).toBeVisible()
      const beforeImage = await firstImage.getAttribute('src')
      const motions = async () => (await openAsset(fixture.library, assetId)).meta.motions
      const before = await motions()
      expect(Object.keys(before)).toEqual([name])

      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), motionStageId(before[name]))
      const settings = await readMotion(stage)
      await writeFile(settingsPath(stage), JSON.stringify({ ...settings, model: { ...settings.model, loop: undefined } }))
      // 멈춘 동작을 앱 밖에서 썼으니, 창으로 돌아올 때처럼 목록을 다시 읽게 한다.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.getByRole('button', { name: /^내 차례/ }).click()
      const action = page.getByRole('button', { name: `${name} · 검사에서 멈춤`, exact: true })
      await action.click()
      await expect(firstImage).toHaveAttribute('src', beforeImage!)
      await expectBlocked(page, '줄일 컷을 하나 이상 빼 주세요')
      await page.getByRole('checkbox', { name: '3번 컷 · 자세 · 타격', exact: true }).uncheck()
      await page.getByRole('checkbox', { name: '4번 컷 · 자세', exact: true }).uncheck()
      const second = page.getByRole('group', { name: '남길 컷' }).getByRole('checkbox').nth(1)
      await second.uncheck()
      await expectBlocked(page, '남길 컷을 두 개 이상 골라 주세요')
      await second.check()
      await expect(next).toHaveText('다시 계획하고 만들기 · AI')
      await app.evaluate(({ dialog }) => {
        const replies = [0, 1]
        dialog.showMessageBox = (async (...args: unknown[]) => {
          Reflect.set(dialog, 'cutLossPrompt', args.at(-1))
          return { response: replies.shift() ?? 0, checkboxChecked: false }
        }) as typeof dialog.showMessageBox
      })
      await next.click()
      await expect.poll(() => app.evaluate(({ dialog }) => Reflect.get(dialog, 'cutLossPrompt'))).toMatchObject({
        detail: expect.stringMatching(/3번 컷 .*지정한 자세 · 타격 지정\n4번 컷 .*지정한 자세/)
      })
      await expect(next).toBeEnabled()
      expect((await readMotion(stage)).request.frameCount).toBe(4)
      await next.click()
      await expectMotion(page, name, 120_000)
      await expect(page.locator('.wt-cut')).toHaveCount(2)
      expect(await motions()).toEqual(before)
      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await expect(action).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W87 동작: 기준 그림이 새 판이 되면 새 기준 고르기 · 옛 기준 그대로 쓰기, 고른 컷만 다시 요청', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W87 동작 수습')
  try {
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const cuts = page.locator('.wt-cut')
      const asset = page.getByRole('button', { name: '톨', exact: true }).first()
      const leave = () => page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await asset.click()
      await expectNewMotion(page)
      await makeFromParts(page, { root: fixture.library.root, assetId })
      await expectMotion(page, '걷기', 300_000)
      const handle = await openAsset(fixture.library, assetId)
      const stageId = `motion-${handle.meta.motions['걷기']}`
      const target = { root: fixture.library.root, assetId, stageId }
      const view = () => page.evaluate((t) => window.aixelMotions.open(t), target)
      const first = await view()

      // 동작 만들기를 마친 뒤 시간표에서 고른 컷만 보낸다.
      await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      // 부위를 돌려 만든 동작은 그 방식으로 다시 짓지 않고 자세부터 정한다.
      await expect(page.locator('.ws-bar-tools')).toContainText('컷 3')
      await expect(state).toHaveText('자세를 정해야 다시 그림')
      await expect(next).toHaveText('자세 정하기')
      await expect(cuts).toHaveCount(6)
      await shot(page, 'w87-motion-redo-route')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()

      // 부위(기준 그림)를 새 판으로: 열면 「새 기준 고르기」, 둘째 줄 「옛 기준 그대로 쓰기」, 그리기 도구는 꺼짐.
      await leave()
      const parts = new StageStore<PixelDocument>(handle, '06-parts')
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '걷기')
      // 부위로 만든 동작을 새 기준으로 다시 만들 때는 자세부터 정한다.
      await expect(next).toHaveText('자세 정하기')
      await expect(state).toHaveText('새 기준으로 다시 그리기 전')
      await expect(page.locator('.ws-bar-tools')).toContainText(`새 기준 ${first.latestSourceVersion + 1}판`)
      const keep = page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true })
      await expect(keep).toBeEnabled()
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toHaveCount(0)
      await shot(page, 'w87-motion-rescue')
      await keep.click()
      await expect(keep).toHaveCount(0)
      expect((await view()).selectedSourceVersion).toBe(first.selectedSourceVersion)
      // 옛 기준을 고르면 동작 일을 이어 간다(새 기준은 둘째 줄에서 나중에도 고를 수 있다).
      await expect(next).not.toHaveText('자세 정하기')
      await expect(page.locator('.ws-bar-tools').getByRole('button', { name: '자세 정하기', exact: true })).toBeVisible()
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toBeVisible()
      // 다시 열어도 같은 질문이 남지 않는다.
      await leave()
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(keep).toHaveCount(0)

      // 새 판을 하나 더: 「자세 정하기」는 자세 화면을 열고, 만든 컷은 그대로 둔다.
      await leave()
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('자세 정하기')
      const drawn = (await view()).draftHash
      await next.click()
      const pose = page.locator('.motion-pose')
      await expect(pose).toContainText('걷기 / 자세')
      await expect(pose.getByRole('button', { name: /자세 정하고 그리기/ })).toBeVisible()
      expect((await view()).draftHash).toBe(drawn)
      await pose.getByRole('button', { name: '‹ 동작', exact: true }).click()

      // 늦게 온 응답은 그 동작의 것: 걷기의 답을 기다리는 사이 대기로 옮기면 대기 화면은 그대로다.
      await makeFromParts(page, { root: fixture.library.root, assetId }, { name: '대기' })
      await expectMotion(page, '대기', 300_000)
      const idleId = `motion-${(await openAsset(fixture.library, assetId)).meta.motions['대기']}`
      await leave()
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '대기')
      await pickMenu(page, '걷기')
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('자세 정하기')
      const late = await pauseIpc(app, MOTIONS_IPC.keep)
      await page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true }).click()
      await late.wait()
      await pickMenu(page, '대기')
      await expectMotion(page, '대기')
      await late.resume()
      await expect(next).toHaveText('자세 정하기')
      await expect(next).toBeEnabled()
      await expect(page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true })).toBeEnabled()
      const idle = await page.evaluate((t) => window.aixelMotions.open(t), { ...target, stageId: idleId })
      expect(idle.needsSourceChoice).toBe(true)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W87 동작: 첫 자세 검토 거절 수습, 만드는 중 나갔다 오기와 그만두기', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W87 동작 거절')
  try {
    const { root } = fixture.library
    const ai = await controlAi(root)
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const asset = page.getByRole('button', { name: '톨', exact: true }).first()
      const leave = () => page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await asset.click()
      await expectNewMotion(page)
      const list = () => page.evaluate((target) => window.aixelMotions.list(target), { root, assetId })
      // 사람이 키를 고친 동작은 기본 동작이 아니라 자세 검토를 먼저 거친다.
      const option = { name: '팔 든 걷기', ...(({ id, version }) => ({ id, version }))((await list()).pick!.options.find(({ problem }) => !problem)!) }
      const saved = await readLibraryVersion(fixture.library, 'motion', option.id, option.version) as MotionDoc
      const [firstKey, key] = Object.entries(saved.keys)[0]
      const edited = await actLibraryDoc(fixture.library, 'motion', option.id, { type: 'edit', hash: (await openLibraryDoc(fixture.library, 'motion', option.id)).hash, reason: '팔 들기',
        document: { ...saved, name: option.name, keys: { ...saved.keys, [firstKey]: { ...key, pose: { ...key.pose, 'arm_r_up.raise': 60 } } } } })
      await actLibraryDoc(fixture.library, 'motion', option.id, { type: 'confirm', hash: edited.hash })
      const source = { id: option.id, version: (await openLibraryDoc(fixture.library, 'motion', option.id)).version! }

      // 첫 생성의 자세 검토가 거절되면 컷이 없는 동작도 수습 화면으로 열리고, 까닭과 「그래도 만들기」가 보인다.
      await ai.refuse()
      const made = option.name
      await makeFromParts(page, { root, assetId }, { name: made, motion: source })
      await expectMotion(page, made, 120_000, { timeline: false })
      // W89 a1: 거절은 「검사에서 멈춤」, 까닭은 맨 아래 한 줄.
      await expect(state).toHaveText('검사에서 멈춤')
      await expect(page.locator('.ws-note')).toHaveText(`Codex 자세 검토 거절 · ${REFUSED}`)
      await page.getByRole('button', { name: /^막힘 1/ }).click()
      await expect(page.locator('.ws-check-label').getByText(`자세 검토 거절 · ${REFUSED}`)).toBeVisible()
      await page.keyboard.press('Escape')
      const past = page.getByRole('button', { name: '그래도 만들기', exact: true })
      await expect(past).toBeEnabled()
      await shot(page, 'w87-motion-refused')
      const stageId = `motion-${(await openAsset(fixture.library, assetId)).meta.motions[made]}`
      expect((await page.evaluate((t) => window.aixelMotions.open(t), { root, assetId, stageId })).draftHash).toBeNull()
      await leave()
      const runMenu = page.getByRole('button', { name: /^조치 1개/ })
      await runMenu.click()
      const needsReview = page.getByRole('list', { name: '도는 실행' }).locator('li').filter({ hasText: '자세 검토 거절' })
      await expect(needsReview).toBeVisible()
      await shot(page, 's1-f03-action-only')
      await needsReview.getByRole('button', { name: '그 화면으로' }).click()
      await expect(past).toBeEnabled()

      // 「그래도 만들기」가 컷을 짓는다.
      await ai.allow()
      await past.click()
      await expect.poll(async () => (await list()).pick?.jobs.find((j) => j.name === made)?.steps?.[0]?.state, { timeout: 120_000 }).toBe('built')
      await expectMotion(page, made, 60_000)

      // 자세 검토를 기다리는 사이 나갔다 와도 만드는 중과 「멈추기」가 남는다.
      const second = `${made} 둘`
      await openStoppedParts(page, { root, assetId }, { name: second, motion: source })
      await ai.hold()
      await next.click()
      await expect.poll(async () => (await list()).pick?.jobs.find((j) => j.name === second)?.steps?.[0]?.state, { timeout: 120_000 }).toBe('running')
      // The screen's reading every second can be held from here (used after 「그만두기」 below).
      await page.evaluate(() => {
        const set = window.setInterval.bind(window)
        window.setInterval = ((f: () => void, ms: number) => set(ms === 1000 ? () => { if (!document.body.dataset.holdTicks) f() } : f, ms)) as typeof window.setInterval
      })
      await leave()
      await asset.click()
      await expect(state).toHaveText(/^AI 그리는 중 · \d+:\d\d$/)
      await expect(page.locator('.top-runs')).toContainText(`↻ ${second} 그리는 중`)
      await expectNewMotion(page)
      await expect(stop(page)).toBeEnabled()
      await shot(page, 'w87-motion-back-going')
      // The end is first seen by the folder watch's reading, which overtakes the one after 「그만두기」.
      const lists = await pauseIpc(app, MOTIONS_IPC.list, { all: true })
      await page.evaluate(() => { document.body.dataset.holdTicks = '1' })
      await stop(page).click()
      await ai.go()
      await lists.wait()
      await page.waitForTimeout(3000)
      await app.evaluate(({ BrowserWindow }, { channel, target }) => BrowserWindow.getAllWindows()[0].webContents.send(channel, target),
        { channel: STAGE_IPC.characterTodosChanged, target: { root, assetId } })
      await page.waitForTimeout(300)
      await lists.resume()
      // W89 a1: 그만둔 만들기는 「그만둠」, 큰 단추는 같은 일을 다시 보내는 「다시 요청」.
      await expect(next).toHaveText('다시 요청 · AI', { timeout: 60_000 })
      await expect(state).toHaveText('그만둠')
      await expectNewMotion(page)

      // 이 방식으로 만든 컷을 다시 그릴 때도 자세부터 정한다.
      await pickMenu(page, made)
      await expectMotion(page, made)
      await page.getByRole('checkbox', { name: '컷 2 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      await expect(next).toHaveText('자세 정하기')
    })
  } finally {
    await fixture.dispose()
  }
})
