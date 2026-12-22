import { openSheetSource } from './w82Tabs'
import { expect, test } from '@playwright/test'
import { access, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, openLibrary } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { findRigLayer, setPartOrder } from '../../src/core/methods/pixel/rigChanges'
import { documentHash, StageStore } from '../../src/core/stage'
import { RUN_IPC } from '../../src/shared/runs'
import { tallCopy } from './w81AssetFixture'
import { toTaskScreen } from './stageScreen'
import { requirePrereqs } from './prereqs'
import { pauseIpc } from './taskFixture'

requirePrereqs('python', 'onboarding')

test('AI 대기 중 취소와 로그인 실패, 다른 캐릭터를 연 뒤 그림 받기', async () => {
  test.setTimeout(150_000)
  const { fixture, open, assetId } = await tallCopy('W100 AI 대기')
  const root = fixture.library.root
  const bin = join(dirname(root), 'bin')
  const mock = join(bin, 'codex')
  const gate = join(bin, 'continue')
  try {
    const script = await readFile(mock, 'utf8')
    const sheet = (command: string) => writeFile(mock, script.replace('  node ', `${command}\n  node `))
    const pause = 'while [ ! -f "$(dirname "$0")/continue" ]; do sleep 0.2; done'
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      const capture = async (name: string) => {
        if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, name + '.png') })
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-todo .ws-state')
      const top = page.locator('.top-runs')
      const clock = /^AI 그리는 중 · \d+:\d\d/
      await button('톨').click()
      await openSheetSource(page)
      await expect(next).toHaveText('계획 요청 · AI')
      await button('AI와 모델 고르기').click()
      const choice = page.getByRole('combobox', { name: '실행할 AI' })
      await choice.selectOption('codex')
      await capture('menu')
      await page.keyboard.press('Escape')
      await next.click()
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 30_000 })
      await button('AI와 모델 고르기').click()
      await expect(page.locator('.run-options:popover-open')).toContainText('그림 생성 1번')
      await page.keyboard.press('Escape')
      await sheet(pause)
      await next.click()
      await expect(state).toHaveCount(1)
      await expect(state).toHaveText(clock)
      await button('멈추기').click()
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 15_000 })
      await sheet(`echo '{"type":"turn.failed","error":{"message":"not logged in"}}'; exit 1`)
      await next.click()
      const loginHelp = page.getByRole('button', { name: '로그인 도움', exact: true })
      await expect(loginHelp).toHaveCount(1)
      await loginHelp.click()
      await expect(page.getByLabel('로그인 안내').first()).toContainText('다시 로그인 필요')
      await capture('login')
      await page.keyboard.press('Escape')
      const event = (id: string) => `echo '{"type":"item.completed","item":{"id":"${id}","type":"tool_call","tool":"image_generation"}}'`
      await sheet([event('one'), event('one'), pause, event('two')].join('\n'))
      await next.click()
      await expect(state).toHaveText(clock)
      await expect(page.locator('.ws-map .ws-spin')).toBeVisible()
      await expect(top).toContainText(/↻ .*그리는 중 · \d+:\d\d/)
      await button('라이브러리').click()
      await button('녹 병정').click()
      await expect(top).toContainText('그리는 중')
      await button('라이브러리').click()
      await button('톨').click()
      await expect(page.locator('.ws-map .ws-spin')).toBeVisible()
      await expect(state).toHaveText(clock)
      await expect(top).toContainText('↻ 걷기 그리는 중')
      await capture('waiting')
      const active = await page.evaluate(async ({ root, assetId }) =>
        (await window.aixelRuns.assetRuns(root, assetId)).find((r) => r.state === 'running'), { root, assetId })
      const record = join(libraryPaths.asset(root, assetId), 'runs', active!.runId, 'run.json')
      await expect.poll(async () => JSON.parse(await readFile(record, 'utf8')).view.progress.generation).toEqual({ count: 1, limit: 1 })
      await writeFile(gate, '')
      await expect(top).toContainText('받을 결과 1', { timeout: 45_000 })
      await expect(page.locator('.ws-todo')).toContainText('규칙 위반 · 그림을 2번 생성함')
      await expect(next).toHaveText('받기')
      await capture('result')
      await button('라이브러리').click()
      await button('녹 병정').click()
      await expect(top).toContainText('받을 결과 1')
      await button('라이브러리').click()
      await button('톨').click()
      await expect(top).toContainText('받을 결과 1')
      await expect(next).toHaveText('받기', { timeout: 30_000 })
      const history = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root, assetId })
      expect(history[0].progress.generation).toEqual({ count: 2, limit: 1 })
      expect(history.map((r) => r.state)).toEqual(expect.arrayContaining(['failed', 'canceled', 'done']))
      await next.click()
      await expect(top).not.toContainText('받을 결과', { timeout: 30_000 })
    })
  } finally {
    await fixture.dispose()
  }
})

test('W100 B3 · 직접 연 부위 상세의 시간과 로그인 도움, 다시 하기는 부위 실행을 따른다', async () => {
  const { fixture, open, assetId } = await tallCopy('B3 부위 검토 대기')
  const root = fixture.library.root
  const bin = join(dirname(root), 'bin')
  const gate = join(bin, 'continue')
  const started = join(bin, 'review-started')
  try {
    const failures = {
      codex: '{"type":"turn.failed","error":{"message":"not logged in"}}',
      claude: '{"type":"result","subtype":"error","is_error":true,"result":"not logged in"}'
    }
    for (const [tool, event] of Object.entries(failures)) {
      await writeFile(join(bin, tool), [
        '#!/bin/sh',
        'if [ "$1" = mcp ] && [ "$2" = list ]; then echo "[]"; exit 0; fi',
        'touch "$(dirname "$0")/review-started"',
        'while [ ! -f "$(dirname "$0")/continue" ]; do sleep 0.2; done',
        `echo '${event}'`,
        'echo "not logged in" >&2',
        'exit 1',
        ''
      ].join('\n'))
    }
    await open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await toTaskScreen(page, '자세 확인')
      // The app's own check, sent as the details open, arrives late: it is the newer run of the two (W144).
      const ownCheck = await pauseIpc(app, RUN_IPC.start, { before: true })
      await page.getByRole('button', { name: '부위 검토 · AI ▾', exact: true }).click()
      const details = page.getByRole('dialog', { name: '부위 검토' })
      await expect(details).toBeVisible()
      await ownCheck.wait()

      const todo = page.locator('.ws-todo')
      const reviews = () => page.evaluate(async ({ root, assetId }) => (await window.aixelRuns.assetRuns(root, assetId))
        .filter((r) => r.worker.type === 'cli' && r.task.kind === 'check'), { root, assetId })
      const previous = new Set((await reviews()).map((r) => r.runId))
      const newReviews = async () => (await reviews()).filter((r) => !previous.has(r.runId))
      const lastRun = () => page.evaluate(async ({ root, assetId }) => {
        const [last] = await window.aixelRuns.assetRuns(root, assetId)
        return [last.task.kind, last.worker.type, last.state]
      }, { root, assetId })
      const review = details.getByRole('button', { name: /^부위 검토 요청/ })
      await review.click()
      await expect.poll(() => access(started).then(() => true, () => false), { timeout: 20_000 }).toBe(true)
      await expect(todo.locator('.ws-state')).toHaveText(/^AI 검토 중 · \d+:\d\d/)
      await ownCheck.resume()
      await expect.poll(lastRun, { timeout: 20_000 }).toEqual(['check', 'app', 'done'])
      await expect(todo.locator('.ws-state')).toHaveText(/^AI 검토 중 · \d+:\d\d/)
      await writeFile(gate, '')
      await expect.poll(newReviews, { timeout: 20_000 }).toEqual([expect.objectContaining({
        state: 'failed', target: expect.objectContaining({ stageId: '06-parts' })
      })])
      const [failed] = await newReviews()
      expect(failed.failure).toBeDefined()
      expect([failed.failure?.reason, failed.failure?.detail].join(' ')).toContain('not logged in')
      const login = page.getByRole('button', { name: '로그인 도움', exact: true })
      await expect(login).toHaveCount(1)
      await login.click()
      const options = page.locator('.run-options:popover-open')
      await expect(options.getByLabel('로그인 안내')).toContainText('다시 로그인 필요')
      await options.getByRole('button', { name: '다시 하기', exact: true }).click()

      await expect.poll(async () => (await newReviews()).map((r) => [r.target.stageId, r.state]), { timeout: 20_000 })
        .toEqual([['06-parts', 'failed'], ['06-parts', 'failed']])

      // W144: once the 부위 changed and the app checked them after that failure, the old failure is no longer the thing to do.
      await expect(login).toHaveCount(1)
      const store = new StageStore<PixelDocument>(await openAsset(await openLibrary(root), assetId), '06-parts')
      const { document } = await store.readDraft()
      const layer = findRigLayer(document)!
      await store.applyEdit({ author: 'human', reason: '부위 순서', baseHash: documentHash(document),
        changes: setPartOrder(document, layer.id, layer.parts[0].id, { before: 0, after: 1 }) })
      const recheck = await page.evaluate((request) => window.aixelRuns.startRun(request), {
        target: { root, assetId, stageId: '06-parts' }, task: { kind: 'check' as const, question: '다시 검사' },
        worker: { type: 'app' as const, job: 'script' as const, name: '부위 검사' }, seenDraftHash: documentHash((await store.readDraft()).document)
      })
      expect(recheck.ok).toBe(true)
      // While the check runs the button is away in any case: looked at once it is done and drawn.
      await expect.poll(lastRun, { timeout: 20_000 }).toEqual(['check', 'app', 'done'])
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(login).toHaveCount(0)

      // W144: a check that could not run says why beside 「다시 검사」, until a check passes.
      const settings = join(fixture.userData, 'stage-settings.json')
      const saved = await readFile(settings, 'utf8')
      const now = (await store.readDraft()).document
      // The editor reads another window's edit a moment later; 다시 검사 pressed before that is refused as a changed draft.
      const followed = page.evaluate(() => new Promise<void>((resolve) => {
        const off = window.aixelEditor.onEditorChanged(() => { off(); requestAnimationFrame(() => requestAnimationFrame(() => resolve())) })
      }))
      await store.applyEdit({ author: 'human', reason: '부위 순서', baseHash: documentHash(now),
        changes: setPartOrder(now, layer.id, layer.parts[0].id, { before: 1, after: 2 }) })
      await followed
      await writeFile(settings, JSON.stringify({ ...JSON.parse(saved), pythonPath: '/nonexistent/python' }))
      await page.locator('.ws-checks-btn').click()
      const list = page.getByRole('dialog', { name: '검사 목록' })
      const again = list.getByRole('button', { name: '다시 검사', exact: true }).first()
      const failure = list.getByText('검사 실패 · 그림 도구(Pillow, NumPy)가 있는 Python이 필요합니다.', { exact: true })
      await expect(list.getByText('다시 검사 필요', { exact: true })).toBeVisible()
      await expect(failure).toHaveCount(0)
      await again.click()
      await expect(failure).toBeVisible({ timeout: 20_000 })
      await writeFile(settings, saved)
      await again.click()
      await expect.poll(lastRun, { timeout: 20_000 }).toEqual(['check', 'app', 'done'])
      await expect(list.getByText(/검사 실패/)).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})
