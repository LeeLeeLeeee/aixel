import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEffectSet, effectSetView } from '../../src/core/effectSets'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { writeTestSettings } from './taskFixture'
import { holdMotion } from './editorMotionFixture'
import { expectMotion, openStage } from './w82Tabs'
import { posedMotion } from '../fixtures/oldPlan'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

/** Holds the answers of `stages:list` for one asset until the returned function is called. */
async function holdStages(app: ElectronApplication, assetId: string): Promise<() => Promise<void>> {
  await app.evaluate(({ ipcMain }, assetId) => {
    const map = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = map.get('stages:list')!
    const held = new Promise<void>((resolve) => { Object.assign(globalThis, { letStagesGo: resolve }) })
    ipcMain.removeHandler('stages:list')
    ipcMain.handle('stages:list', async (...args) => {
      if ((args[1] as { assetId: string }).assetId === assetId) await held
      return original(...args)
    })
  }, assetId)
  return () => app.evaluate(() => (globalThis as unknown as { letStagesGo: () => void }).letStagesGo())
}

for (const [name, leave] of [['다른 캐릭터를', '녹 병정'], ['새 에셋 폼을', '새 에셋 만들기'], ['다른 탭을', '팔레트']]) {
  test(`W144: 늦게 온 단계 목록은 그사이 연 ${name} 덮지 않는다`, async () => {
    const { fixture, open, assetId } = await tallCopy('W144 늦은 열기')
    try {
      await open(async (page, app) => {
        const button = (label: string) => page.getByRole('button', { name: label, exact: true }).first()
        const crumbs = page.locator('.top')
        // The library reads its rows again when it is opened again: 톨's stages are then not known yet.
        await button('녹 병정').click()
        await expect(button('라이브러리')).toBeVisible()
        const letGo = await holdStages(app, assetId)
        await button('라이브러리').click()
        await button('톨').click()
        const tab = page.getByRole('tab', { name: /^팔레트/ })
        await (leave === '팔레트' ? tab : button(leave)).click()
        const there = leave === '녹 병정' ? crumbs.getByText(/^녹 병정/)
          : leave === '새 에셋 만들기' ? crumbs.getByText('새 에셋') : page.getByRole('tab', { name: /^팔레트/, selected: true })
        await expect(there).toBeVisible()
        await letGo()
        await page.waitForTimeout(1500)
        await expect(there).toBeVisible()
        await expect(crumbs.getByText(/^톨/)).toHaveCount(0)
      })
    } finally {
      await fixture.dispose()
    }
  })
}

test('W144: 누른 채 기다리면 늦게 온 단계 목록으로 그 캐릭터가 열린다', async () => {
  const { fixture, open, assetId } = await tallCopy('W144 기다린 열기')
  try {
    await open(async (page, app) => {
      const button = (label: string) => page.getByRole('button', { name: label, exact: true }).first()
      await button('녹 병정').click()
      await expect(button('라이브러리')).toBeVisible()
      const letGo = await holdStages(app, assetId)
      await button('라이브러리').click()
      await button('톨').click()
      await letGo()
      await expect(page.locator('.top').getByText(/^톨/)).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})

test('W144: 실행 기록을 읽지 못하면 까닭을 보이고 다시 읽은 뒤에만 그림을 만들 수 있다', async () => {
  test.setTimeout(90_000)
  const { fixture, open, assetId } = await tallCopy('W144 실행 기록')
  await posedMotion(fixture.library, assetId, '걷기', 'humanoid-walk')
  try {
    await open(async (page, app) => {
      const button = (label: string) => page.getByRole('button', { name: label, exact: true }).first()
      const next = page.locator('.ws-next')
      await button('톨').click()
      await openStage(page, /^걷기/)
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 30_000 })
      await expect(next).toBeEnabled()
      await button('라이브러리').click()
      await app.evaluate(({ ipcMain }, assetId) => {
        const map = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const channel = 'runs:asset'
        const original = map.get(channel)!
        Object.assign(globalThis, { runsFail: true })
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, (...args) => {
          if (args[2] === assetId && (globalThis as unknown as { runsFail: boolean }).runsFail) throw new Error('종료 기록 쓰기 실패')
          return original(...args)
        })
      }, assetId)
      await button('톨').click()
      const state = page.locator('.ws-todo .ws-state')
      await expect(state).toHaveText('실행 기록 읽기 실패 · 종료 기록 쓰기 실패', { timeout: 15_000 })
      await expect(page.getByRole('button', { name: /^그림 (새로 )?만들기/ })).toHaveCount(0)
      await expect(next).toHaveText('실행 기록 다시 읽기')
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: `${process.env.AIXEL_E2E_SHOTS}/w144-runs.png` })
      // Read again while it still fails: the reason comes back, and nothing can be drawn.
      await next.click()
      await expect(state).toHaveText('실행 기록 읽기 실패 · 종료 기록 쓰기 실패')
      await app.evaluate(() => { Object.assign(globalThis, { runsFail: false }) })
      await next.click()
      await expect(next).toHaveText('그림 만들기 · AI')
      await expect(next).toBeEnabled()
      await expect(state).toHaveText(/^계획 확인/)
    })
  } finally {
    await fixture.dispose()
  }
})

for (const leave of ['라이브러리', '맞음', '게임에 보내기']) {
  test(`W144: 묶음의 「편집」을 기다리다 「${leave}」로 옮기면 늦게 온 답이 덮지 않는다`, async () => {
    registerBuiltinMethods()
    const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w144-'))
    try {
      const lib = await createLibrary(join(temp, 'lib'), '시험')
      const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
      const cast = (await effectSetView(lib, setId)).phases[0].ref!.assetId
      await writeTestSettings(join(temp, 'user-data'))
      const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
      try {
        const page = await app.firstWindow()
        const button = (label: string) => page.getByRole('button', { name: label, exact: true }).first()
        await button('불덩이').click()
        await expect(page.getByTestId('set-head')).toBeVisible()
        const letGo = await holdStages(app, cast)
        await button('편집').click()
        await button(leave).click()
        const there = leave === '라이브러리' ? button('새 에셋 만들기')
          : leave === '맞음' ? page.locator('.effect-phase-tab[aria-pressed=true]', { hasText: '맞음' }) : page.getByRole('dialog')
        await expect(there).toBeVisible()
        await letGo()
        await page.waitForTimeout(1500)
        await expect(there).toBeVisible()
      } finally {
        await app.close()
      }
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })
}

/** Makes `motions:open` fail until the returned function is called. */
async function failMotionReads(app: ElectronApplication): Promise<() => Promise<void>> {
  await app.evaluate(({ ipcMain }) => {
    const map = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = map.get('motions:open')!
    Object.assign(globalThis, { motionFail: true })
    ipcMain.removeHandler('motions:open')
    ipcMain.handle('motions:open', (...args) => {
      if ((globalThis as unknown as { motionFail: boolean }).motionFail) throw new Error('작업본 파일 읽기 실패')
      return original(...args)
    })
  })
  return () => app.evaluate(() => { Object.assign(globalThis, { motionFail: false }) })
}

async function readsAgain(page: Page, reason: Locator, letRead: () => Promise<void>, shot: string): Promise<void> {
  const again = page.locator('.ws-next')
  await expect(reason).toContainText('작업본 파일 읽기 실패')
  await expect(reason).not.toContainText('Error')
  await expect(again).toHaveText('동작 다시 읽기')
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${shot}.png`) })
  // Read again while it still fails: the reason comes back with the same button.
  await again.click()
  await expect(page.getByText('작업본 파일 읽기 실패')).toHaveCount(0)
  await expect(reason).toContainText('작업본 파일 읽기 실패')
  await letRead()
  await again.click()
  await expect(page.getByText('작업본 파일 읽기 실패')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '동작 다시 읽기' })).toHaveCount(0)
}

test('W144: 동작을 읽지 못하면 까닭을 보이고 다시 읽을 수 있다', async () => {
  const { fixture, open } = await tallCopy('W144 동작 읽기', { keepMotions: true })
  try {
    await open(async (page, app) => {
      const letRead = await failMotionReads(app)
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-map [data-tab^=motion-]').first().click()
      await readsAgain(page, page.getByRole('alert').filter({ hasText: '걷기 작업본' }), letRead, 'w144-motion')
      await expectMotion(page, '걷기')
    })
  } finally {
    await fixture.dispose()
  }
})

test('W144: 옛 캐릭터의 동작을 읽지 못해도 까닭을 보이고 다시 읽을 수 있다', async () => {
  const pythonPath = process.env.AIXEL_TEST_PYTHON
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the motion is drawn by the app\'s script')
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w144-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await holdMotion(temp, lib, pythonPath!)
    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const letRead = await failMotionReads(app)
      await page.getByRole('button', { name: '인형', exact: true }).first().click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await readsAgain(page, page.locator('.ws-note').first(), letRead, 'w144-motion-old')
      await expectMotion(page, '흔들기')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
