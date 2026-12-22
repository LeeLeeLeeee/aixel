import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { RUN_IPC } from '../../src/shared/runs'
import { appWithRules } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { expectNewMotion } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

test('부위 찾기 시간 초과 후 앱을 다시 열어 저장한 시트만 처리한다', async () => {
  test.setTimeout(180_000)
  const { fixture, open, assetId } = await tallCopy('저장한 시트로 다시 처리')
  const dir = dirname(fixture.library.root)
  // Codex draws the sheet; 픽셀화's own default AI (Claude) finds the parts and touches the cuts up.
  const mocks = ['codex', 'claude'].map((tool) => join(dir, 'bin', tool))
  const writeMocks = (text: string) => Promise.all(mocks.map((mock) => writeFile(mock, text)))
  const select = async (page: Page) => {
    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('button', { name: '톨', exact: true }).click()
  }
  const failOnce = (electron: ElectronApplication, channel: string) => electron.evaluate(({ ipcMain }, name) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get(name)!
    ipcMain.removeHandler(name)
    ipcMain.handleOnce(name, () => {
      ipcMain.handle(name, original)
      return { ok: false, error: '시험 실패 · ' + name }
    })
  }, channel)
  try {
    const script = (await readFile(mocks[0], 'utf8')).replace('  node ', '  echo draw >>"$(dirname "$0")/draws"\n  node ')
    const failReview = (command: string) => writeMocks(script.replace('#!/bin/sh\n',
      `#!/bin/sh\ncase "$*" in *"픽셀화용 영역을 찾습니다"*) ${command};; esac\n`))
    const plan = join(dir, 'bin', 'plan-answer.json')
    const validPlan = await readFile(plan)
    await writeFile(plan, JSON.stringify({ edits: [], message: '{}' }))
    const app = await appWithRules(join(dir, 'app'), async (rules) => {
      const file = join(rules, '../stages/pixelize.json')
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), timeoutSeconds: 1 }))
    })
    await open(async (page) => {
      await select(page)
      await expectNewMotion(page, 15_000)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('계획 요청 · AI')
      await next.click()
      await expect(next).toHaveText('계획 다시 요청 · AI', { timeout: 20_000 })
      await expect(page.locator('.ws-state')).toContainText('컷 목록이 없습니다')
      await writeFile(plan, validPlan)
      await next.click()
      await expect(page.locator('.ws-state')).toHaveText(/^계획 확인 · /, { timeout: 20_000 })
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 20_000 })
      await writeMocks(script.replace('"$dir" || exit 1', '"$dir" || exit 1\n  exit 1'))
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('그림 만들기 실패', { timeout: 20_000 })
    }, app)
    await failReview('sleep 4; exit 1')
    await open(async (page) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 15_000 })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('받기 실패', { timeout: 20_000 })
      await expect(page.locator('.ws-note')).toContainText('부위 찾는 중 · Claude 판단 시간이 초과')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI')
    }, app)

    // Simulate an older run: the activity log shows that only the second drawing reached pixel processing.
    const runs = join(fixture.library.root, 'assets', assetId, 'runs')
    let originalRun: string | undefined
    for (const run of await readdir(runs)) {
      const file = join(runs, run, 'run.json')
      const record = JSON.parse(await readFile(file, 'utf8'))
      if (!record.view.failure?.detail?.includes('Claude 판단 시간이 초과')) {
        expect(record.view.sheetRunId).toBeUndefined()
        continue
      }
      originalRun = run
      expect(record.view.sheetRunId).toBe(run)
      delete record.view.sheetRunId
      await writeFile(file, JSON.stringify(record))
    }
    expect(originalRun).toBeDefined()
    const guide = join(app, 'resources/stages/motion-sheet.md')
    await rename(guide, guide + '.disabled')
    await open(async (page) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 15_000 })
      const pose = page.getByRole('textbox', { name: '2번 컷 자세 글', exact: true })
      const original = await pose.inputValue()
      await pose.fill('오른발 디딤')
      await pose.press('Enter')
      await next.click()
      await expect(page.locator('.ws-note')).toContainText('계획이나 기준 그림이 바뀌었습니다')
      await expect(page.getByRole('button', { name: '그림 새로 만들기' })).toBeEnabled()
      await pose.fill(original)
      await pose.press('Enter')

      await next.click()
      await expect(page.locator('.ws-note')).toContainText('motion-sheet.md')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI')
    }, app)
    await rename(guide + '.disabled', guide)
    await failReview('sleep 20; exit 1')
    await open(async (page) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 15_000 })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('부위 찾는 중')
      await page.getByRole('button', { name: '멈추기', exact: true }).click()
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 15_000 })
    })
    await open(async (page, electron) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 15_000 })
      await failReview(`echo '{"type":"result","subtype":"success","result":"{}"}'; exit 0`)
      await next.click()
      await expect(page.locator('.ws-note')).toContainText('부위 찾기 응답')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI')
      await failReview('exit 1')
      await next.click()
      await expect(page.locator('.ws-note')).toContainText('Claude 응답을 받지 못했습니다 (종료 1)', { timeout: 15_000 })
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI')
      await writeMocks(script.replace('#!/bin/sh\n', '#!/bin/sh\ncase "$*" in *"위의 모든 손질"*) exit 1;; esac\n'))
      await next.click()
      await expect(page.locator('.ws-note')).toContainText('손질 실패', { timeout: 30_000 })
      await expect(page.locator('.ws-state')).toContainText('받기 실패')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI')
      await writeMocks(script)
      await failOnce(electron, RUN_IPC.result)
      await next.click()
      await expect(next).toHaveText('후보 다시 읽기', { timeout: 60_000 })
      await expect(page.locator('.ws-note')).toContainText('시험 실패 · runs:result')
    })
    await open(async (page, electron) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('후보 다시 읽기', { timeout: 15_000 })
      await expect(page.locator('.ws-note')).toContainText('시험 실패 · runs:result')
      await expect(page.locator('.ws-state')).toContainText('후보 읽기 실패')
      await failOnce(electron, RUN_IPC.accept)
      await next.click()
      await expect(next).toHaveText('받기')
      await next.click()
      await expect(page.locator('.ws-note')).toContainText('시험 실패 · runs:accept')
    })
    await open(async (page) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('받기', { timeout: 15_000 })
      await expect(page.locator('.ws-note')).toContainText('시험 실패 · runs:accept')
      await next.click()
      await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
      const asset = await openAsset(fixture.library, assetId)
      const walk = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
      expect((await walk.readDraft()).document.frames).toHaveLength(8)
      // One failed and one successful drawing. Every later attempt points to the successful one.
      expect(await readFile(join(dir, 'bin', 'draws'), 'utf8')).toBe('draw\ndraw\n')
      const records = await Promise.all((await readdir(runs)).map(async (run) =>
        JSON.parse(await readFile(join(runs, run, 'run.json'), 'utf8')).view))
      const original = records.find((view) => view.runId === originalRun)
      const retries = records.filter((view) => view.number > original.number)
      expect(retries.map((view) => view.sheetRunId)).toEqual(Array(6).fill(originalRun))
      const pose = page.getByRole('textbox', { name: '2번 컷 자세 글', exact: true })
      await pose.fill('발 들기')
      await pose.press('Enter')
      await expect(next).toHaveText('다시 그리기 · 1컷')
      await next.click()
      await failReview('exit 1')
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await next.click()
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 15_000 })
      await pose.fill('발 더 들기')
      await pose.press('Enter')
      await page.getByRole('button', { name: '다시 그리기 · 1컷', exact: true }).click()
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
    })
  } finally {
    await fixture.dispose()
  }
})

test('부위를 찾을 Claude가 없으면 시트를 그리기 전에 알린다', async () => {
  test.skip(['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].some((folder) => existsSync(join(folder, 'claude'))),
    '모두가 쓰는 폴더에 Claude가 설치되어 있어 없는 컴퓨터를 흉내 낼 수 없습니다')
  const { fixture, open, launch } = await tallCopy('Claude 없이 시트 그리기')
  const dir = dirname(fixture.library.root)
  const bin = join(dir, 'bin')
  const mock = join(bin, 'codex')
  const draws = join(bin, 'draws')
  try {
    await writeFile(mock, (await readFile(mock, 'utf8')).replace('  node ', '  echo draw >>"$(dirname "$0")/draws"\n  node '))
    await rm(join(bin, 'claude'))
    await symlink(process.execPath, join(bin, 'node'))
    // Only the stand-ins are left: no claude on the PATH, in the login shell's PATH or in the home folder.
    await mkdir(join(dir, 'home'))
    Object.assign(launch.env, { PATH: `${bin}:/usr/bin:/bin`, HOME: join(dir, 'home'), SHELL: '/usr/bin/false' })
    await open(async (page) => {
      await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await expectNewMotion(page, 15_000)
      const next = page.locator('.ws-next')
      await next.click()
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 20_000 })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText(/실패/, { timeout: 40_000 })
      await expect(page.locator('.ws')).toContainText('Claude(claude)를 찾지 못했습니다. 설치하고 로그인한 뒤 앱을 다시 열어 주세요.')
      expect(existsSync(draws)).toBe(false)
      await expect(next).toHaveText('그림 만들기 · AI')
    })
  } finally {
    await fixture.dispose()
  }
})

/** 톨 with a Claude that is not logged in: Codex draws the sheet (each time adds a line to `draws`), and finding its parts fails. */
async function loggedOut(name: string) {
  const { fixture, open, assetId } = await tallCopy(name)
  const dir = dirname(fixture.library.root)
  const bin = join(dir, 'bin')
  const failures = async () => {
    const runs = join(fixture.library.root, 'assets', assetId, 'runs')
    const files = (await readdir(runs)).map((run) => join(runs, run, 'run.json')).filter((file) => existsSync(file))
    const views = await Promise.all(files.map(async (file) => JSON.parse(await readFile(file, 'utf8')).view))
    return views.filter(({ state }) => state === 'failed').map(({ failure }) => [failure.code, failure.ai?.tool])
  }
  const select = async (page: Page) => {
    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('button', { name: '톨', exact: true }).click()
  }
  const openGuide = async (page: Page) => {
    const guide = page.locator('.run-login')
    await page.getByRole('button', { name: '로그인 도움', exact: true }).click()
    await expect(guide).toContainText('Claude · 기본 계정 · 다시 로그인 필요')
    return guide
  }
  const [codex, claude] = ['codex', 'claude'].map((tool) => join(bin, tool))
  const drawOnce = async (page: Page) => {
    await select(page)
    await expectNewMotion(page, 15_000)
    const next = page.locator('.ws-next')
    await next.click()
    await expect(next).toHaveText('그림 만들기 · AI', { timeout: 20_000 })
    await next.click()
    await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 40_000 })
  }
  const script = await readFile(codex, 'utf8')
  await writeFile(codex, script.replace('  node ', '  echo draw >>"$(dirname "$0")/draws"\n  node '))
  // What the real CLI answers without a login.
  await writeFile(claude, `#!/bin/sh\necho '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}'\nexit 1\n`)
  return { fixture, open, dir, bin, claude, script, failures, select, openGuide, drawOnce }
}

test('부위를 찾을 Claude에 로그인하지 않았으면 Claude 로그인을 안내하고, 로그인하면 저장한 시트로 이어 간다', async () => {
  test.setTimeout(120_000)
  const { fixture, open, dir, bin, claude, script, failures, select, openGuide, drawOnce } = await loggedOut('Claude 로그인 안내')
  try {
    await open(async (page) => {
      await drawOnce(page)
      const guide = await openGuide(page)
      await guide.getByText('로그인 방법', { exact: true }).click()
      await expect(guide).toContainText('claude를 열어 /login을 실행하세요.')
      await expect(guide).toContainText(join(dir, 'claude-account'))
      await expect(guide).not.toContainText(/codex/i)
      // Still logged out: 「다시 하기」 uses the saved sheet too, and says the same.
      await guide.getByRole('button', { name: '다시 하기', exact: true }).click()
      await expect.poll(failures, { timeout: 20_000 }).toEqual([['login-required', 'claude'], ['login-required', 'claude']])
    })
    await open(async (page) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('저장한 시트로 다시 처리 · AI', { timeout: 15_000 })
      await openGuide(page)
      await page.keyboard.press('Escape')
      await writeFile(claude, script)
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 60_000 })
      expect(await readFile(join(bin, 'draws'), 'utf8')).toBe('draw\n')
    })
  } finally {
    await fixture.dispose()
  }
})

test('저장한 시트가 있는지 읽는 동안에는 「그림 만들기」를 켜지 않는다', async () => {
  test.setTimeout(120_000)
  const { fixture, open, bin, failures, select, openGuide, drawOnce } = await loggedOut('저장한 시트 읽는 동안')
  const slow = (electron: ElectronApplication, channel: string) => electron.evaluate(({ ipcMain }, name) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get(name)!
    ipcMain.removeHandler(name)
    ipcMain.handle(name, async (...args) => {
      await new Promise((done) => setTimeout(done, 2000))
      return original(...args)
    })
  }, channel)
  /** Every next button seen until the saved sheet is offered, with whether it could be pressed. */
  const seen = (page: Page) => page.evaluate(() => new Promise<string[]>((done, fail) => {
    const found = new Set<string>()
    const give = setTimeout(() => fail(new Error([...found].join(' / '))), 20_000)
    const timer = setInterval(() => {
      const next = document.querySelector<HTMLButtonElement>('.ws-next')
      if (!next) return
      const text = next.innerText.trim()
      found.add(`${text} · ${next.disabled ? '꺼짐' : '켜짐'}`)
      if (text !== '저장한 시트로 다시 처리 · AI' || !found.has('그림 만들기 · AI · 꺼짐') && !found.has('그림 만들기 · AI · 켜짐')) return
      clearTimeout(give)
      clearInterval(timer)
      done([...found])
    }, 20)
  }))
  try {
    await open(async (page, electron) => {
      await drawOnce(page)
      await slow(electron, 'motions:open')
      const guide = await openGuide(page)
      const buttons = seen(page)
      await guide.getByRole('button', { name: '다시 하기', exact: true }).click()
      expect.soft(await buttons, '실행이 끝난 뒤 동작을 읽는 동안').not.toContain('그림 만들기 · AI · 켜짐')
      expect(await failures()).toHaveLength(2)
    })
    await open(async (page, electron) => {
      await slow(electron, 'runs:asset')
      const buttons = seen(page)
      await select(page)
      expect.soft(await buttons, '앱을 열어 실행 기록을 읽는 동안').not.toContain('그림 만들기 · AI · 켜짐')
    })
    expect(await readFile(join(bin, 'draws'), 'utf8')).toBe('draw\n')
  } finally {
    await fixture.dispose()
  }
})
