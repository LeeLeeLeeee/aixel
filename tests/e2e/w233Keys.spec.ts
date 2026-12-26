import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { openLibraryDoc } from '../../src/core/mannequinLibrary'
import { openAsset } from '../../src/core/asset'
import { lookOf } from '../../src/core/stages/motionPose'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'

requirePrereqs('onboarding')

test('W233 · 저장을 기다리지 않고 화살표를 빨리 눌러도 누른 만큼 모두 더해진다', async () => {
  const { fixture, open } = await tallCopy('keys')
  try { await open(async page => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const ring = async (name: string): Promise<void> => {
      const typed = button(`${name} 직접 적기`)
      const angle = async (): Promise<number> => Number.parseInt(await typed.innerText(), 10)
      const before = await angle()
      await button(`${name} 끌기`).focus()
      for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
      await expect.poll(angle).toBe(before + 10)
    }
    await button('톨').first().click()
    await page.locator('.ws-next').click()
    await expect(page.locator('.motion-pose .mp-dot').first()).toBeVisible()
    await button('왼 위팔').focus()
    await page.keyboard.press('Enter')
    await ring('왼 위팔 앞으로 들기')
    await button('더 보기').click()
    await button('왼 정강이').first().click()
    await ring('왼 정강이 굽히기')
  }) } finally { await fixture.dispose() }
})

/** Every save of a motion takes this long, so that the next presses surely fall into it. */
const slowSaves = (app: ElectronApplication): Promise<void> => app.evaluate(({ ipcMain }) => {
  const channel = 'mannequin-library:act'
  const act = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers.get(channel)!
  ipcMain.removeHandler(channel)
  ipcMain.handle(channel, async (...args) => {
    await new Promise((done) => setTimeout(done, 500))
    return act(...args)
  })
})
const press = async (page: Page, name: string, times: number): Promise<void> => {
  await page.getByRole('button', { name: `${name} 끌기`, exact: true }).focus()
  for (let i = 0; i < times; i++) await page.keyboard.press('ArrowRight')
}

for (const screen of ['자세 화면', '동작 편집기'] as const) test(`W233 · ${screen}: 저장 중에 누른 화살표는 다른 컷이나 부위를 고르거나 앱을 닫아도 누를 때의 자리에 저장된다`, async () => {
  const { fixture, assetId, open } = await tallCopy('later-keys')
  const doc = async (): Promise<MotionDoc> => {
    const { copies } = await lookOf(await openAsset(fixture.library, assetId))
    expect(copies).toHaveLength(1)
    return (await openLibraryDoc(fixture.library, 'motion', copies[0].id)).document as MotionDoc
  }
  const poseOf = async (cut: number): Promise<Record<string, number>> => { const { cuts, keys } = await doc(); return keys[cuts[cut].id]?.pose ?? {} }
  const arm = async (): Promise<number> => (await poseOf(0))['arm_l_up.raise']
  const leg = async (): Promise<unknown> => Object.entries(await poseOf(0)).filter(([key]) => /^(thigh|shin|foot)_l/.test(key)).map(([key, value]) => [key, +value.toFixed(6)])
  const editor = screen === '동작 편집기'
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
  const pickPart = async (page: Page, name: string): Promise<void> => {
    if (editor) return button(page, name).click()
    await button(page, name).focus()
    await page.keyboard.press('Enter')
  }
  const enter = async (page: Page, app: ElectronApplication): Promise<void> => {
    await button(page, '톨').click()
    await page.locator('.ws-next').click()
    await expect(page.locator('.motion-pose .mp-dot').first()).toBeVisible()
    if (editor) await button(page, '더 보기').click()
    await pickPart(page, '왼 위팔')
    await slowSaves(app)
  }
  const ring = '왼 위팔 앞으로 들기'
  try {
    let start = 0
    await open(async (page, app) => {
      await enter(page, app)
      // The pose screen's ring stands on whole degrees.
      start = editor ? await arm() : Math.round(await arm())
      const legs = await leg()

      // Another part: the presses stay on the arm, and one undo takes them all back to the press saved before them.
      await press(page, ring, 5)
      await pickPart(page, '왼 정강이')
      await expect.poll(arm).toBe(start + 5)
      expect(await leg()).toEqual(legs)
      await expect(button(page, '되돌리기')).toBeEnabled()
      await button(page, '되돌리기').click()
      await expect.poll(arm).toBe(start + 1)
      await expect(button(page, editor ? '다시 하기' : '다시')).toBeEnabled()

      // Another cut.
      await pickPart(page, '왼 위팔')
      const before = await poseOf(1)
      await press(page, ring, 4)
      if (editor) await page.locator('.pm-cut-pick').nth(1).click()
      else await page.locator('.motion-pose').getByRole('button', { name: /^[◆◇] 2/ }).click()
      await expect.poll(arm).toBe(start + 5)
      expect(await poseOf(1)).toEqual(before)
    })
    // The app is closed while the first press is still being saved.
    await open(async (page, app) => {
      await enter(page, app)
      await press(page, ring, 6)
    })
    expect(await arm()).toBe(start + 11)
  } finally { await fixture.dispose() }
})
