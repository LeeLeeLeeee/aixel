import { _electron as electron, expect, test } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, TOUCH } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { toStageScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

async function removeTestApp(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill('SIGKILL')
  await exit
}

async function termApp(child: ChildProcess, timeout: number) {
  const start = Date.now()
  expect(child.kill('SIGTERM')).toBe(true)
  await expect.poll(() => child.exitCode ?? child.signalCode, { timeout }).toBe(0)
  return Date.now() - start
}

test('TERM closes an idle aixel', async () => {
  const fixture = await prepareTaskFixture('종료 시험')
  let child: ChildProcess | undefined
  try {
    const app = await electron.launch(fixture.launch)
    child = app.process()
    await app.firstWindow()
    console.info(`idle TERM: ${await termApp(child, 3000)} ms`)
  } finally {
    await removeTestApp(child)
    await fixture.dispose()
  }
})

test('the idle deadline closes aixel if will-quit is vetoed after the window closes', async () => {
  const fixture = await prepareTaskFixture('종료 상한 시험')
  let child: ChildProcess | undefined
  try {
    const app = await electron.launch(fixture.launch)
    child = app.process()
    await app.firstWindow()
    await app.evaluate(({ app }) => { app.on('will-quit', (event) => event.preventDefault()) })
    expect(await termApp(child, 14_000)).toBeGreaterThanOrEqual(9900)
  } finally {
    await removeTestApp(child)
    await fixture.dispose()
  }
})

test('body sketch and the runs menu show the same Codex status', async () => {
  const fixture = await prepareTaskFixture('몸 그림 재연결 시험')
  let child: ChildProcess | undefined
  try {
    const dir = dirname(fixture.library.root)
    const fake = await prepareFakeAi(dir)
    const release = join(dir, 'report-error')
    await fake.setPlan({ holdMs: 20_000, codexEvents: [
      { event: { type: 'error', message: 'Reconnecting... waiting for network' } },
      { waitForFile: release, event: { type: 'error', message: 'Quota exceeded. Check your plan and billing details.' } }
    ] })
    await writeTestSettings(fixture.userData, { agyDraw: false })
    const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    child = app.process()
    const page = await app.firstWindow()
    await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
    await page.getByRole('button', { name: '그림으로 새 몸 틀', exact: true }).click()
    const form = page.getByRole('form', { name: '몸 그림 요청' })
    await form.getByLabel('몸 틀 이름').fill('거미 로봇')
    await form.getByLabel('몸 설명').fill('다리가 여섯인 로봇')
    await form.getByRole('button', { name: '몸 그림 요청', exact: true }).click()

    const choices = page.getByRole('region', { name: '몸 그림 후보' })
    const menu = page.getByRole('list', { name: '도는 실행' })
    await expect(choices).toContainText('다시 시도 중')
    await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
    await page.locator('.top-runs > button').click()
    await expect(menu).toContainText('다시 시도 중')
    await menu.getByRole('button', { name: '그 화면으로' }).click()
    await expect(page.getByRole('tab', { name: '몸 틀', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(choices).toContainText('다시 시도 중')
    await page.locator('.top-runs > button').click()
    await writeFile(release, '')
    await expect(choices).toContainText('실행 실패 · 사용량 제한')
    await expect(menu).toContainText('실행 실패 · 사용량 제한')
    await expect(page.locator('.top-runs > button')).toContainText('조치 1개')
    await termApp(child, 4000)
  } finally {
    await removeTestApp(child)
    await fixture.dispose()
  }
})

// W190: the other app's review had ended, but this one went on saying 「걷기 검토 중」.
test('an app stops showing a run once the other app on the same library has ended it', async ({}, testInfo) => {
  const fixture = await prepareTaskFixture('두 앱 시험')
  const dir = dirname(fixture.library.root)
  const release = join(dir, 'end-run')
  const children: ChildProcess[] = []
  try {
    const fake = await prepareFakeAi(dir)
    await fake.setPlan({ codexEvents: [
      { event: { type: 'thread.started' } },
      { waitForFile: release, event: { type: 'error', message: 'stopped by the test' } }
    ] })
    const open = async (userData: string) => {
      await writeTestSettings(userData, { agyDraw: false })
      const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...fixture.launch.env, ...fake.env } })
      children.push(app.process())
      return app.firstWindow()
    }
    const owner = await open(fixture.userData)
    await owner.getByRole('tab', { name: '몸 틀', exact: true }).click()
    await owner.getByRole('button', { name: '그림으로 새 몸 틀', exact: true }).click()
    const form = owner.getByRole('form', { name: '몸 그림 요청' })
    await form.getByLabel('몸 틀 이름').fill('거미 로봇')
    await form.getByLabel('몸 설명').fill('다리가 여섯인 로봇')
    await form.getByRole('button', { name: '몸 그림 요청', exact: true }).click()
    await expect(owner.locator('.top-runs')).toContainText('실행 1개 도는 중')

    const other = await open(join(dir, 'other-user'))
    await expect(other.locator('.top-runs')).toContainText('실행 1개 도는 중')
    await writeFile(release, '')
    await expect(owner.locator('.top-runs')).not.toContainText('도는 중')
    await expect(other.locator('.top-runs')).not.toContainText('도는 중')
    await other.screenshot({ path: testInfo.outputPath('other-app.png') })
  } finally {
    for (const child of children) await removeTestApp(child)
    await fixture.dispose()
  }
})

test('directions show a Codex reconnect and capacity failure, then TERM ends the retried process', async ({}, testInfo) => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('실행 시험')
  const dir = dirname(fixture.library.root)
  const firstPidFile = join(dir, 'first-pid')
  const pidFile = join(dir, 'restarted-pid')
  let child: ChildProcess | undefined
  let fakePid: number | undefined
  try {
    const { root } = fixture.library
    await writeFile(join(root, 'profiles', 'top.json'), JSON.stringify({ schemaVersion: 1, gameId: 'top', version: 1, view: 'top',
      camera: 'top-down', referenceHeight: 24, tileSize: null, palette: null, style: null, characters: [], items: [] }))
    const { asset } = await createCharacter(root, { name: '방향 시험', request: '방향 그림 재연결 시험', gameId: 'top', directionSet: 'top-down' })
    const picture = blankImage(32, 32)
    for (let y = 6; y < 28; y++) for (let x = 12; x < 20; x++) setPixel(picture, x, y, '#14121a')
    const png = encodePng(picture)
    const original = join(dir, 'original.png')
    await writeFile(original, png)
    const touch = new StageStore(asset, TOUCH)
    await touch.createDraft(pixelDocument(32, 32, ['#14121a'], await asset.blobs.put(png, 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    const fake = await prepareFakeAi(dir)
    const release = join(dir, 'report-error')
    const capacity = 'Flex capacity unavailable.'
    await fake.setPlan({ savedOriginal: original, pidFile: firstPidFile, holdMs: 20_000, codexEvents: [
      { event: { type: 'error', message: 'Reconnecting... waiting for network' } },
      { waitForFile: release, event: { type: 'error', message: capacity } }
    ] })
    await writeTestSettings(fixture.userData, { agyDraw: false })
    const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
    child = app.process()
    const page = await app.firstWindow()
    page.setDefaultTimeout(5000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('방향 시험').click()
    await toStageScreen(page, '방향')
    await page.getByRole('checkbox', { name: '위쪽(뒷면)' }).check()
    await button('실행').click()

    const status = page.locator('.stage-title')
    const menu = page.locator('.runs-menu')
    const menuButton = page.locator('.top-runs button[aria-expanded]')
    await expect(status).toContainText('다시 시도 중')
    await menuButton.click()
    await expect(menu).toContainText('다시 시도 중')
    await page.screenshot({ path: testInfo.outputPath('runs-retrying.png') })
    await writeFile(release, '')
    await expect(status).toContainText('실행 실패 · 모델 용량 부족')
    await expect(menu).toContainText('실행 실패 · 모델 용량 부족')
    await expect(button('다시 요청')).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath('runs-capacity.png') })

    const assetId = asset.meta.assetId
    const runs = () => page.evaluate(({ root, assetId, stage }) => window.aixelRuns.assetRuns(root, assetId)
      .then((rows) => rows.filter((run) => run.target.stageId === stage)), { root, assetId, stage: DIRECTIONS_STAGE })
    const [failed] = await runs()
    expect(failed).toMatchObject({ state: 'failed', failure: { codexIssue: 'modelCapacity' } })
    const folder = (runId: string) => join(libraryPaths.asset(root, assetId), 'runs', runId)
    expect(await readFile(join(folder(failed.runId), 'work', 'out', 'candidate-1.png'))).toEqual(png)

    await fake.setPlan({ pidFile, ignoreTerm: true, holdMs: 20_000, codexEvents: [{ event: { type: 'thread.started' } }] })
    await menuButton.click()
    await button('다시 요청').click()
    const childId = () => readFile(pidFile, 'utf8').then(Number).catch(() => 0)
    await expect.poll(childId).toBeGreaterThan(0)
    fakePid = await childId()
    expect(running(fakePid)).toBe(true)
    const [retried] = await runs()
    expect(retried).toMatchObject({ state: 'running', task: failed.task })
    expect(retried.runId).not.toBe(failed.runId)
    console.info(`active TERM: ${await termApp(child, 9000)} ms`)
    expect(running(fakePid)).toBe(false)
    expect(JSON.parse(await readFile(join(folder(retried.runId), 'run.json'), 'utf8'))).toMatchObject({ view: { state: 'canceled' } })
  } finally {
    await removeTestApp(child)
    for (const file of [firstPidFile, pidFile]) {
      const pid = Number(await readFile(file, 'utf8').catch(() => '0'))
      if (pid && running(pid)) process.kill(pid, 'SIGKILL')
    }
    await fixture.dispose()
  }
})
