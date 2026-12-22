import { expect, test, type ElectronApplication } from '@playwright/test'
import { openSheetSource } from './w82Tabs'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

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
  try {
    await open(async (page, app) => {
      const button = (label: string) => page.getByRole('button', { name: label, exact: true }).first()
      const next = page.locator('.ws-next')
      await button('톨').click()
      await openSheetSource(page)
      await expect(next).toHaveText('계획 요청 · AI')
      await next.click()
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
