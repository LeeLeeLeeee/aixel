// W87 동작: 옛 동작 고르기(MotionPicker)와 옛 동작 화면의 수습을 캐릭터 작업 화면으로 옮긴 것.
// 1. 새 동작 자리: 경로 「동작 ▾」의 원본 목록, 둘째 줄 보폭 · 빠르기 · 컷 수 · 기본값(기본 동작만) · 이름, 시간표는 원본의 컷,
//    그림 위 모형 안내와 끌기 손잡이, 「이 컷만 시험」(시험 중 표시는 그 컷에 고정, 결과는 그 컷 자리), 고친 이름으로 만들기.
// 2. 수습: 기준 그림이 새 판이 되면 「새 기준 고르기」 · 「옛 기준 그대로 쓰기」(다시 열어도 같은 질문이 남지 않음),
//    「고른 컷만 다시 요청」은 지정한 컷만 보낸다.
// 3. 리뷰 반영: 자세 검토 거절, 만드는 중 나갔다 오기, 그만두기, 같은 이름 원본, 여러 동작 새 기준 만들기.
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
import { makeFromModel } from './stageScreen'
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

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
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

test('W87 동작: 새 동작 자리의 원본 고르기 · 값 · 모형 안내 · 이 컷만 시험 · 이름 바꿔 만들기', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W87 동작 원본')
  try {
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const cuts = page.locator('.wt-cut')
      const name = page.getByRole('textbox', { name: '만들 동작 이름' })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)

      // 원본: 기본 동작 걷기. 경로에 이름 · 컷 수 · 반복, 시간표는 그 컷, 상태는 코드 글자.
      await expect(crumb(page)).toHaveText(/동작 없음 · 걷기 · 6컷 · 반복/)
      await expect(cuts).toHaveCount(6)
      await expect(name).toHaveValue('걷기')
      await expect(state).toHaveText(/^기본 동작 · 6컷 · /)
      await expect(next).toHaveText('계획 요청 · AI')
      // 새 동작 자리는 그림을 고치지 않는다(도구 없음); 그림 위는 고른 컷의 모형 안내와 손잡이.
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toHaveCount(0)
      await expect(page.locator('.ms-guide-canvas')).toBeVisible()
      await expect(page.locator('.ms-guide-canvas')).toHaveAttribute('data-cut', '0')
      expect(await page.locator('.ms-handle').count()).toBeGreaterThan(0)

      // 기본 동작의 값: 컷 수 4 → 시간표 4컷, 경로 「4컷」; 기본값으로 6컷.
      const count = page.getByRole('combobox', { name: '컷 수' })
      await expect(count).toBeEnabled()
      await expect(page.getByRole('combobox', { name: '보폭' })).toBeEnabled()
      await expect(page.getByRole('combobox', { name: '빠르기' })).toBeEnabled()
      await count.selectOption({ label: '4컷' })
      await expect(cuts).toHaveCount(4)
      await expect(crumb(page)).toHaveText(/걷기 · 4컷 · 반복/)
      await page.getByRole('button', { name: '기본값', exact: true }).click()
      await expect(cuts).toHaveCount(6)
      // 보폭 손잡이(발)를 끌면 보폭 값이 바뀐다.
      const stride = page.getByRole('combobox', { name: '보폭' })
      const before = await stride.getAttribute('title')
      const at = (await page.locator('.ms-handle[aria-label*="보폭"]').first().boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
      await page.mouse.down()
      await page.mouse.move(at.x + at.width / 2 + 60, at.y + at.height / 2, { steps: 6 })
      await page.mouse.up()
      await expect(stride).not.toHaveAttribute('title', before ?? '')
      await page.getByRole('button', { name: '기본값', exact: true }).click()

      // 1280×760에서 둘째 줄이 넘치지 않는다.
      await page.setViewportSize({ width: 1280, height: 760 })
      await expect.poll(() => page.locator('.ws-bar-tools').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await page.setViewportSize({ width: 1280, height: 720 })
      await shot(page, 'w87-motion-source')

      // 경로 「동작 ▾」: 원본 목록(기본 동작들), 동작 편집기 · 직접 설계.
      await crumb(page).click()
      const menu = page.getByRole('menu', { name: '동작' })
      await expect(menu.getByRole('menuitemcheckbox', { name: '새 동작 · 걷기' })).toHaveAttribute('aria-checked', 'true')
      await expect(menu.getByRole('menuitemcheckbox', { name: '새 동작 · 대기' })).toBeVisible()
      // 잡는 팔(팔 둘인 몸): 지금 고른 팔에 표시.
      await expect(menu.getByRole('menuitemcheckbox', { name: /^잡는 팔 · / })).toHaveCount(4)
      await expect(menu.getByRole('menuitem', { name: '동작 편집기에서 열기' })).toBeEnabled()
      await expect(menu.getByRole('menuitem', { name: '동작 직접 설계하기' })).toHaveCount(0)
      await page.keyboard.press('Escape')
      // 라이브러리의 동작(내 동작 · 다른 몸 틀): 기본 동작의 값은 흐리고, 다른 몸 틀이면 상태는 움직일 부위와 빠진 부위(코드 값)만.
      const options = (await page.evaluate((target) => window.aixelMotions.list(target), { root: fixture.library.root, assetId })).pick?.options ?? []
      const option = options.find(({ problem }) => !problem)
      expect(option).toBeTruthy()
      await pickMenu(page, new RegExp(`^(?:내 동작|다른 몸 틀) · ${escaped(option!.name)}`))
      await expect(page.getByRole('combobox', { name: '보폭' })).toBeDisabled()
      await expect(page.getByRole('button', { name: '기본값', exact: true })).toBeDisabled()
      await expect(state).toHaveText(/^(?:움직일 부위 \d+개 · 빠진 부위 \d+개|내 동작 · \d+컷 · |.+ · \d+컷 · )/)
      await pickMenu(page, '새 동작 · 걷기')
      await expect(page.getByRole('combobox', { name: '보폭' })).toBeEnabled()

      // 이 컷만 시험: 컷 2를 시험하는 동안 다른 컷을 봐도 「시험 중」은 컷 2에 고정, 결과는 컷 2 자리로.
      await cuts.nth(1).click()
      await expect(page.locator('.ms-guide-canvas')).toHaveAttribute('data-cut', '1')
      const trying = await pauseIpc(app, MOTIONS_IPC.tryCut, { before: true })
      try {
        await page.getByRole('button', { name: '이 컷만 시험', exact: true }).click()
        await trying.wait()
        await expect(cuts.nth(1)).toHaveAttribute('title', '시험 중')
        await expect(state).toHaveText(/^컷 2 시험 중 · \d+초/)
        await cuts.nth(3).click()
        await expect(cuts.nth(1)).toHaveAttribute('title', '시험 중')
        await expect(page.getByRole('button', { name: '이 컷만 시험', exact: true })).toBeDisabled()
        await expectBlocked(page, '시험 중')
        await shot(page, 'w87-motion-one-cut')
      } finally {
        await trying.resume()
      }
      await expect(cuts.nth(1)).toHaveAttribute('title', '시험함', { timeout: 180_000 })
      await expect(state).toHaveText(/^컷 2 시험 끝 · 알림 \d+/)
      await expect(page.locator('.ms-tried img')).toHaveAttribute('src', /^data:image/)
      await cuts.nth(1).click()
      await expect(page.locator('.ms-caption')).toHaveText(/^AI에 보낼 자세 그림 · 기준 방향 컷 2 · 자동 정리 \d+칸$/)
      await shot(page, 'w87-motion-one-cut-got')

      // 시험 결과는 그 조건의 것: 값을 바꾸면 사라지고, 시험 중에 바꾸면 늦은 결과를 새 조건에 붙이지 않는다.
      const stridePick = page.getByRole('combobox', { name: '보폭' })
      await stridePick.selectOption({ label: '보폭 넓게' })
      await expect(page.locator('.ms-tried')).toHaveCount(0)
      await expect(page.locator('.ms-guide-canvas')).toBeVisible()
      await expect(state).toHaveText(/^기본 동작 · 6컷/)
      const late = await pauseIpc(app, MOTIONS_IPC.tryCut, { before: true })
      try {
        await page.getByRole('button', { name: '이 컷만 시험', exact: true }).click()
        await late.wait()
        await stridePick.selectOption({ label: '보폭 좁게' })
        await expect(cuts.nth(1)).not.toHaveAttribute('title', '시험 중')
        await expectBlocked(page, '시험 중')
      } finally {
        await late.resume()
      }
      await expect(next).not.toHaveClass(/ws-blocked/, { timeout: 180_000 })
      await expect(next).toBeEnabled()
      await expect(page.locator('.ms-tried')).toHaveCount(0)
      await expect(state).toHaveText(/^기본 동작 · 6컷/)

      // 계획 검사에서 막힌 시험은 까닭을 보여 주고 「시험 끝」이라고 하지 않는다.
      const why = '계획 검사에서 막힘: 컷 2 · 왼발이 바닥에 닿지 않음'
      await app.evaluate(({ ipcMain }, { channel, why }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(channel)!
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, original as Parameters<typeof ipcMain.handle>[1])
          return { image: null, text: why }
        })
      }, { channel: MOTIONS_IPC.tryCut, why })
      await page.getByRole('button', { name: '이 컷만 시험', exact: true }).click()
      await expect(state).toHaveText('컷 2 · 왼발 뜸')
      await expect(state).toHaveAttribute('title', `컷 2 시험 막힘 · ${why}`)
      await expect(page.locator('.ms-tried')).toHaveText('막힘')
      await expect(page.locator('.ms-guide-canvas')).toBeVisible()
      await shot(page, 'w87-motion-one-cut-blocked')
      await page.getByRole('button', { name: '기본값', exact: true }).click()

      // 이름을 바꿔 만들기: 「걷기 둘」로 만들어지고 그 동작이 열린다.
      await name.fill('걷기 둘')
      await expect(next).toHaveText('계획 요청 · AI')
      await expect(crumb(page)).toHaveText(/동작 없음 · 걷기 둘/)
      await makeFromModel(page)
      await expect(name).toHaveCount(0, { timeout: 300_000 })
      await expectMotion(page, '걷기 둘', 60_000)
      await expect(cuts).toHaveCount(6)
      const handle = await openAsset(fixture.library, assetId)
      expect(Object.keys(handle.meta.motions)).toEqual(['걷기 둘'])

      // 같은 이름의 미확정 동작을 열고, 버려서 이름을 다시 쓴다.
      await pickMenu(page, '새 동작 · 걷기')
      await expectNewMotion(page)
      await name.fill('걷기 둘')
      await expect(next).toHaveText('「걷기 둘」 초안 열기')
      await next.click()
      await expectMotion(page, '걷기 둘')
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox })
      await crumb(page).click()
      await page.getByRole('menuitem', { name: '초안 버리기', exact: true }).click()
      await expectNewMotion(page)
      expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual({})

      // 캐릭터에서 동작 편집기에 다녀오면 원본 고르기로, 고른 원본과 값 그대로.
      await pickMenu(page, '새 동작 · 대기')
      const pace = page.getByRole('combobox', { name: '빠르기' })
      await pace.selectOption({ label: '빠르기 느리게' })
      const kept = await pace.getAttribute('title')
      await name.fill('천천히 대기')
      await page.getByRole('button', { name: '✓자동 정리' }).click()
      await crumb(page).click()
      await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '동작 편집기에서 열기' }).click()
      await expect(page.locator('.ws-next')).toHaveCount(0)
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await expectNewMotion(page)
      await expect(name).toHaveValue('천천히 대기')
      await expect(next).toHaveText('계획 요청 · AI')
      await expect(pace).toHaveAttribute('title', kept!)
      await expect(page.getByRole('button', { name: '자동 정리', exact: true })).toHaveAttribute('aria-pressed', 'false')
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
    await addLibraryMotion(fixture.library, 'humanoid-walk', {
      ...walk, name, travel: 0, loop: true,
      hit: { cutId: strike.id, chain: 'arm_r' },
      cuts: [first, middle, strike, last],
      keys: { [first.id]: walk.keys[first.id], [middle.id]: walk.keys[middle.id], [strike.id]: walk.keys[middle.id], [last.id]: walk.keys[first.id] }
    }, true)

    await open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)
      await pickMenu(page, new RegExp(`^(?:내 동작|다른 몸 틀) · ${name}`))
      const next = page.locator('.ws-next')
      await next.click()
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
    const ai = await controlAi(fixture.library.root)
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const cuts = page.locator('.wt-cut')
      const asset = page.getByRole('button', { name: '톨', exact: true }).first()
      const leave = () => page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await asset.click()
      await expectNewMotion(page)
      await makeFromModel(page)
      await expect(page.getByRole('textbox', { name: '만들 동작 이름' })).toHaveCount(0, { timeout: 300_000 })
      await expectMotion(page, '걷기', 60_000)
      const handle = await openAsset(fixture.library, assetId)
      const stageId = `motion-${handle.meta.motions['걷기']}`
      const target = { root: fixture.library.root, assetId, stageId }
      const view = () => page.evaluate((t) => window.aixelMotions.open(t), target)
      const first = await view()

      // 관절 위치를 바꾸면 이 자세를 쓰는 컷들이 다시 지어야 할 컷으로 표시된다.
      const move = await page.evaluate(async (t) => {
        const opened = await window.aixelEditor.openEditor(t)
        if (!opened.ok) throw new Error(opened.error)
        const part = opened.view.rig?.parts.find(({ id }) => id === 'torso')
        if (!part) throw new Error('몸통 부위가 없습니다.')
        const before = part.pivot
        return window.aixelEditor.editorAct(t, { type: 'rigPoint', partId: part.id, which: 'pivot', before, after: { x: before.x + 1, y: before.y } })
      }, target)
      if (!move.ok) throw new Error(move.error)
      const dirty = move.view.rig?.rebuildCuts ?? []
      expect(dirty).toContain(first.frames[2].id)
      await leave()
      await asset.click()
      await expectMotion(page, '걷기')

      // 동작 만들기를 마친 뒤 시간표에서 고른 컷만 보낸다.
      await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      await expect(page.locator('.ws')).toBeVisible()
      await expect(page.getByRole('textbox', { name: '고칠 곳과 이유' })).toBeVisible()
      await expect(page.locator('.ws-bar-tools')).toContainText('컷 3')
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await expect(cuts).toHaveCount(6)
      await shot(page, 'w87-motion-redo-route')
      // 리그 동작은 이유 없이도 보낼 수 있고, 그리는 동안 「멈추기」로 그만둔다.
      await expect(next).toBeEnabled()
      await ai.hold()
      await next.click()
      await expect(state).toHaveText(/^AI 그리는 중 · \d+:\d\d/, { timeout: 60_000 })
      const rebuilt = await page.evaluate((t) => window.aixelEditor.openEditor(t), target)
      if (!rebuilt.ok) throw new Error(rebuilt.error)
      expect(rebuilt.view.docHash).not.toBe(move.view.docHash)
      expect(rebuilt.view.rig?.rebuildCuts).toEqual(dirty.filter((id) => id !== first.frames[2].id))

      // 실행 목록에서 들어온 뒤 다른 동작을 고르면 실행 중인 동작으로 돌아갈 수 있다.
      const runButton = page.locator('.top-runs > button')
      const runList = page.getByRole('list', { name: '도는 실행', exact: true })
      await runButton.click()
      await expect(runList.getByRole('button', { name: '보는 중' })).toBeDisabled()
      await runButton.click()
      await pickMenu(page, '새 동작 · 대기')
      await expectNewMotion(page)
      await runButton.click()
      await runList.getByRole('button', { name: '그 화면으로' }).click()
      await expectMotion(page, '걷기')
      await pickMenu(page, '새 동작 · 대기')
      await expectNewMotion(page)
      await runButton.click()
      await runList.getByRole('button', { name: '그 화면으로' }).click()
      await expectMotion(page, '걷기')
      await shot(page, 'w87-motion-run-cancel')
      await stop(page).click()
      await ai.go()
      const runs = () => page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), target)
      await expect.poll(async () => (await runs()).find(({ task }) => task.kind === 'redo')?.state).toBe('canceled')
      expect((await runs()).find(({ task }) => task.kind === 'redo')?.task).toMatchObject({ redo: { kind: 'cuts', frameIds: [first.frames[2].id] } })
      await expect(stop(page)).toHaveCount(0)

      // 부위(기준 그림)를 새 판으로: 열면 「새 기준 고르기」, 둘째 줄 「옛 기준 그대로 쓰기」, 그리기 도구는 꺼짐.
      await leave()
      const parts = new StageStore<PixelDocument>(handle, '06-parts')
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('새 기준 고르기')
      await expect(state).toHaveText(/기준 그림 선택 필요|현재 기준 \d+판/)
      await expect(page.locator('.ws-bar-tools')).toContainText(`새 기준 ${first.latestSourceVersion + 1}판`)
      const keep = page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true })
      await expect(keep).toBeEnabled()
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toHaveCount(0)
      await shot(page, 'w87-motion-rescue')
      await keep.click()
      await expect(keep).toHaveCount(0)
      expect((await view()).selectedSourceVersion).toBe(first.selectedSourceVersion)
      // 옛 기준을 고르면 동작 일을 이어 간다(새 기준은 둘째 줄에서 나중에도 고를 수 있다).
      await expect(next).not.toHaveText('새 기준 고르기')
      await expect(page.locator('.ws-bar-tools').getByRole('button', { name: '새 기준 고르기', exact: true })).toBeVisible()
      await expect(page.locator('.ws-tools').getByRole('button', { name: '연필', exact: true })).toBeVisible()
      // 다시 열어도 같은 질문이 남지 않는다.
      await leave()
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(keep).toHaveCount(0)

      // 새 판을 하나 더: 「새 기준 고르기」로 새 판을 기준으로 삼는다.
      await leave()
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('새 기준 고르기')
      await next.click()
      await expect.poll(async () => { const v = await view(); return v.selectedSourceVersion === v.latestSourceVersion }, { timeout: 60_000 }).toBe(true)

      // 고른 새 기준으로 컷을 만들어 수습을 끝낸다: 자세 그림을 받고, 빈 컷을 그려 받는다.
      await expect(next).toHaveText('새 기준으로 만들기')
      await expect(page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true })).toBeVisible()
      await shot(page, 'w87-motion-rescue-build')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled({ timeout: 60_000 })
      await next.click()
      await expect(next).toHaveText('이어서 만들기 · 6컷 · AI', { timeout: 60_000 })
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled({ timeout: 60_000 })
      await next.click()
      await expect.poll(async () => { const v = await view(); return [v.sourceVersion === v.latestSourceVersion, v.frames.filter(({ drawn }) => drawn?.state === 'missing').length] }, { timeout: 60_000 }).toEqual([true, 0])
      await expect(next).not.toHaveText(/새 기준|이어서 만들기|받기/)

      // 늦게 온 응답은 그 동작의 것: 걷기의 답을 기다리는 사이 대기로 옮기면 대기 화면은 그대로다.
      await pickMenu(page, '새 동작 · 대기')
      await expectNewMotion(page)
      await makeFromModel(page)
      await expectMotion(page, '대기', 300_000)
      const idleId = `motion-${(await openAsset(fixture.library, assetId)).meta.motions['대기']}`
      await leave()
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '대기')
      await pickMenu(page, '걷기')
      await expectMotion(page, '걷기')
      await expect(next).toHaveText('새 기준 고르기')
      const late = await pauseIpc(app, MOTIONS_IPC.keep)
      await page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true }).click()
      await late.wait()
      await pickMenu(page, '대기')
      await expectMotion(page, '대기')
      await late.resume()
      await expect(next).toHaveText('새 기준 고르기')
      await expect(next).toBeEnabled()
      await expect(page.getByRole('button', { name: '옛 기준 그대로 쓰기', exact: true })).toBeEnabled()
      const idle = await page.evaluate((t) => window.aixelMotions.open(t), { ...target, stageId: idleId })
      expect(idle.needsSourceChoice).toBe(true)

      // 여러 동작을 새 기준으로: 끝날 때까지 읽어 끝(또는 멈춘 까닭)을 알린다.
      await leave()
      for (const id of [stageId, idleId]) await new StageStore<PixelDocument>(handle, id).commitVersion('human')
      await parts.commitVersion('human')
      await asset.click()
      await expectMotion(page, '대기')
      const rebuildBoth = async () => {
        await crumb(page).click()
        await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '동작 2개를 새 기준으로 만들기' }).click()
        await expect(state).toHaveText(/^새 기준으로 만드는 중 · 걷기/, { timeout: 60_000 })
        await expect(stop(page)).toBeEnabled()
      }
      await ai.hold()
      await rebuildBoth()
      await shot(page, 'w87-motion-rebuild-going')
      // 한꺼번에 그만두면 다음 동작으로 넘어가지 않고 멈춘 까닭이 남으며, 다시 시작할 수 있다.
      await stop(page).click()
      await expect(state).toHaveText('새 기준으로 만들기 멈춤 · 사람이 멈춤', { timeout: 60_000 })
      await expect(stop(page)).toHaveCount(0)
      expect((await runs()).filter(({ state }) => state === 'queued' || state === 'running')).toEqual([])
      await shot(page, 'w87-motion-rebuild-stopped')
      await rebuildBoth()
      await ai.go()
      await expect(state).toHaveText('새 기준으로 만들기 끝 · 그림 검토와 확정 남음', { timeout: 300_000 })
      await crumb(page).click()
      await expect(page.getByRole('menu', { name: '동작' }).getByText(/새 기준으로 만들기/)).toHaveCount(0)
      await page.keyboard.press('Escape')
    })
  } finally {
    await fixture.dispose()
  }
})

test('W87 동작: 첫 자세 검토 거절 수습, 만드는 중 나갔다 오기와 그만두기, 멈춘 작업과 이름이 같은 원본', async () => {
  test.setTimeout(600_000)
  const { fixture, assetId, open } = await tallCopy('W87 동작 거절')
  try {
    const { root } = fixture.library
    const ai = await controlAi(root)
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const name = page.getByRole('textbox', { name: '만들 동작 이름' })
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
      await leave()
      await asset.click()
      await expectNewMotion(page)
      const source = new RegExp(`^(?:내 동작|다른 몸 틀) · ${escaped(option.name)}`)

      // 첫 생성의 자세 검토가 거절되면 컷이 없는 동작도 수습 화면으로 열리고, 까닭과 「그래도 만들기」가 보인다.
      await ai.refuse()
      await pickMenu(page, source)
      const made = await name.inputValue()
      await next.click()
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

      // 「그래도 만들기」가 컷 그리기를 이어 간다. 그 사이 나갔다 와도 만드는 중과 「멈추기」가 남는다.
      await ai.allow()
      await ai.hold()
      await past.click()
      await expect.poll(async () => (await list()).pick?.jobs.find((j) => j.name === made)?.steps?.[0]?.state, { timeout: 120_000 }).toBe('running')
      // The screen's reading every second can be held from here (used after 「그만두기」 below).
      await page.evaluate(() => {
        const set = window.setInterval.bind(window)
        window.setInterval = ((f: () => void, ms: number) => set(ms === 1000 ? () => { if (!document.body.dataset.holdTicks) f() } : f, ms)) as typeof window.setInterval
      })
      await leave()
      await asset.click()
      await expect(state).toHaveText(/^AI 그리는 중 · \d+:\d\d$/)
      await expect(page.locator('.top-runs')).toContainText(`↻ ${made} 그리는 중`)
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
      await expect(name).toHaveCount(0)

      // 멈춘 작업과 이름이 같은 원본을 고르면 원본 고르기(새 이름 칸)이고, 멈춘 작업은 따로 고른다.
      await pickMenu(page, source)
      await expectNewMotion(page)
      await expect(name).toBeVisible()
      await expect(next).not.toHaveText(/이어서 만들기/)
      // The next reading does not take the screen back to the stopped press.
      await page.evaluate(() => { delete document.body.dataset.holdTicks })
      await page.waitForTimeout(2000)
      await expect(name).toBeVisible()
      // 한 컷을 시험하는 동안에는 이어 만들기도 막는다.
      const trying = await pauseIpc(app, MOTIONS_IPC.tryCut, { before: true })
      await page.getByRole('button', { name: '이 컷만 시험', exact: true }).click()
      await trying.wait()
      await crumb(page).click()
      await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: `만들다 멈춘 동작 · ${made}` }).click()
      await expectBlocked(page, '시험 중')
      await trying.resume()
      await expect(next).toHaveText('다시 요청 · AI', { timeout: 180_000 })
      await expect(next).toBeEnabled()

      // 미완성 동작도 원본 목록의 재개 항목과 별도로 작업본을 열어 컷을 요청할 수 있다.
      // W89 a1: 동작을 여러 번 열어도 일반 단계 읽기 오류(「파일을 읽을 수 없습니다」)가 늘지 않는다.
      const readErrors = async () => (await page.evaluate((library) => window.aixelErrors.list(library), root)).groups
        .filter(({ code }) => code === 'read-failed').reduce((n, { count }) => n + count, 0)
      const errorsBefore = await readErrors()
      for (let i = 0; i < 3; i++) {
        await pickMenu(page, made)
        await expectMotion(page, made)
        await leave()
        await asset.click()
        // 동작을 다시 읽는 동안에는 메뉴가 먼저 보인다. 멈춘 작업의 상태와 다음 단추가 돌아온 뒤 연다.
        await expect(state).toHaveText('그만둠')
        await expect(next).toHaveText('다시 요청')
      }
      await pickMenu(page, made)
      await expectMotion(page, made)
      expect(await readErrors()).toBe(errorsBefore)
      await page.getByRole('checkbox', { name: '컷 2 고르기', exact: true }).check()
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      // 1280px에서 요청 줄이 열리면 단계 탭은 줄의 폭 규칙대로 메뉴로 접힐 수 있어, 동작 이름으로 확인한다.
      await expect(crumb(page)).toContainText(made)
      await expect(page.locator('.ws-bar-tools')).toContainText('컷 2')
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
      // W89 a1: 그만둔 컷 그리기는 이 동작에서도 「그만둠」 · 「다시 요청」(그 실행이 그리던 컷을 다시 보냄).
      await expect(next).toHaveText('다시 요청')
      await expect(state).toHaveText('그만둠')

      // W89 a1 리뷰 10: 고른 컷 다시 요청을 보내고 취소하면 「그만둠」, 「다시 요청」은 같은 컷과 까닭으로 요청 줄을 다시 연다.
      const cut2 = (await page.evaluate((t) => window.aixelMotions.open(t), { root, assetId, stageId })).frames[1].id
      const redoRuns = async () => (await page.evaluate((t) => window.aixelRuns.assetRuns(t.root, t.assetId), { root, assetId }))
        .filter((run) => run.target.stageId === stageId && run.task.kind === 'redo')
      const askCut2 = async () => {
        await page.getByRole('checkbox', { name: '컷 2 고르기', exact: true }).check()
        await page.getByRole('button', { name: '편집', exact: true }).click()
        await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
      }
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유' })
      await askCut2()
      if (await reason.isVisible()) await reason.fill('다리를 벌려 주세요')
      await ai.hold()
      await next.click()
      await expect(state).toHaveText(/AI 그리는 중|AI 대기 중/, { timeout: 60_000 })
      await stop(page).click()
      await ai.go()
      await expect(state).toHaveText('그만둠', { timeout: 60_000 })
      await expect(next).toHaveText('다시 요청')
      expect((await redoRuns()).map((run) => [run.state, run.task.kind === 'redo' && run.task.redo.kind === 'cuts' ? run.task.redo.frameIds : null]))
        .toEqual([['canceled', [cut2]]])
      await next.click()
      await expect(page.locator('.ws-bar-tools')).toContainText('컷 2')
      if (await reason.isVisible()) await expect(reason).toHaveValue('다리를 벌려 주세요')
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(state).toHaveText(/결과 받기 전|검사에서 멈춤/)
      const sent = await redoRuns()
      expect(sent).toHaveLength(2)
      expect(sent.map((run) => run.task.kind === 'redo' && run.task.redo.kind === 'cuts' ? run.task.redo.frameIds : null)).toEqual([[cut2], [cut2]])
      expect(sent[0].state).toBe('done')
      // Issue 50: while a cut redo of the press waits to be taken, the press does not go on; its button says why.
      await crumb(page).click()
      await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: `만들다 멈춘 동작 · ${made}` }).click()
      await expectBlocked(page, '컷 재요청 중 · 결과를 받거나 버린 뒤 이어서')
      await pickMenu(page, made)
      await expectMotion(page, made)
      await expect(next).toHaveText('받기')
      await leave()
      await page.getByRole('button', { name: /^내 차례/ }).click()
      const waiting = page.getByRole('button', { name: `${made} · 결과 받기 전`, exact: true })
      await waiting.click()
      await expect(next).toHaveText('받기')
      await page.getByRole('button', { name: '버리기', exact: true }).click()
      await expect(runMenu).toHaveCount(0)
      await leave()
      await expect(waiting).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})
