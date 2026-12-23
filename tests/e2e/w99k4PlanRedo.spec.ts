import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { readMotion } from '../../src/core/stages/motions'
import { posedMotion } from '../fixtures/oldPlan'
import { tallCopy } from './w81AssetFixture'
import { expectMotion } from './w82Tabs'
import { poseAndDraw } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

// Stall a single edit in the test app so later clicks happen before it resolves.
async function delaySave(app: ElectronApplication, action: 'fail' | 'hold'): Promise<void> {
  await app.evaluate(({ ipcMain }, action) => {
    const name = 'motions:edit-plan'
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get(name)!
    ipcMain.removeHandler(name)
    ipcMain.handleOnce(name, async (...args: unknown[]) => {
      ipcMain.handle(name, original)
      if (action === 'fail') {
        await new Promise((resolve) => setTimeout(resolve, 500))
        throw new Error('시험 저장 실패')
      }
      await new Promise<void>((resolve) => ipcMain.once('test-resume-walk', () => resolve()))
      return original(...args)
    })
  }, action)
}

const poseAt = (page: Page, n: number) => page.getByRole('textbox', { name: `${n}번 컷 자세 글`, exact: true })
async function writePose(page: Page, n: number, text: string): Promise<void> {
  await poseAt(page, n).fill(text)
  await poseAt(page, n).press('Enter')
}

// W99 k4 리뷰 18: a posed motion's cut row is checked again here: a redraw with its words,
// a plan edited while its result waits (the cut edited is not taken and keeps its picture), undoing words, and the
// motion opened again in a new window.
test('W99 k4 리뷰: 새 흐름에서 다시 그리기, 결과 대기 중 편집, 되돌리기, 다시 열기', async ({}, testInfo) => {
  test.setTimeout(300_000)
  const { fixture, assetId, open } = await tallCopy('W99 k4 다시 그리기')
  const bin = join(dirname(fixture.library.root), 'bin')
  const prompts = join(bin, 'prompts.txt')
  // The stand-in AIs keep every request they get, so the redraw's words can be read.
  for (const tool of ['codex', 'claude', 'agy']) {
    const mock = join(bin, tool)
    const script = await readFile(mock, 'utf8')
    await writeFile(mock, script.replace('#!/bin/sh\n', `#!/bin/sh\n[ -f "$PWD/prompt.txt" ] && cat "$PWD/prompt.txt" >> "${prompts}"\n`))
  }
  const motionStore = async () => {
    const asset = await openAsset(fixture.library, assetId)
    return new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
  }
  const cels = async (): Promise<Record<string, unknown>> => {
    const draft = (await (await motionStore()).readDraft()).document
    return (draft.layers.find((layer) => layer.kind === 'pixel' && layer.visible) as Extract<PixelDocument['layers'][number], { kind: 'pixel' }>).cels
  }
  const shot = (page: Page, name: string) => {
    const output = process.env.W97_WALK_SHOTS
    return page.screenshot({ path: output ? join(output, `k4redo-${name}.png`) : testInfo.outputPath(`k4redo-${name}.png`) })
  }

  await open(async (page, app) => {
    const next = page.locator('.ws-next')
    const state = page.locator('.ws-state')
    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
    await poseAndDraw(page, '걷기')
    const ids = (await readMotion(await motionStore())).aiPlan!.cuts.map(({ cutId }) => cutId)
    const drawn = await cels()
    const third = await poseAt(page, 3).inputValue()

    await test.step('자세 글 고침은 한 걸음으로 되돌린다', async () => {
      await writePose(page, 3, '왼발 지나가며 몸 낮춤')
      await expect(next).toHaveText('다시 그리기 · 1컷')
      await expect.poll(async () => (await readMotion(await motionStore())).aiPlan!.cuts[2].poseText).toBe('왼발 지나가며 몸 낮춤')
      const fourth = await poseAt(page, 4).inputValue()
      await delaySave(app, 'hold')
      await writePose(page, 4, '두 번째 저장')
      await page.keyboard.press('Meta+z')
      await expect(poseAt(page, 4)).toBeDisabled()
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test-resume-walk'))
      await expect(page.getByRole('button', { name: /^다시 하기/ })).toBeEnabled()
      await expect(poseAt(page, 4)).toHaveValue(fourth)
      await expect(poseAt(page, 3)).toHaveValue('왼발 지나가며 몸 낮춤')
      // The editor reads the step too (its words change no picture) and undoes it as one step.
      await expect(page.getByRole('button', { name: /^되돌리기/ })).toBeEnabled()
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => (await readMotion(await motionStore())).aiPlan!.cuts[2].poseText).toBe(third)
      await expect(poseAt(page, 3)).toHaveValue(third)
      await expect(next).not.toHaveText(/다시 그리기/)
    })

    await test.step('계획 저장에 실패하면 이전 글로 확정하지 않는다', async () => {
      await expect(next).toHaveText(/검토 요청/)
      await next.click()
      await expect(next).toHaveText('걷기 확정', { timeout: 60_000 })
      await delaySave(app, 'fail')
      await writePose(page, 3, '저장 실패 시험')
      await next.click()
      await expect(state).toContainText('계획 저장 안 됨')
      expect(await (await motionStore()).latestVersion()).toBeNull()
      await writePose(page, 3, third)
      await expect(state).not.toContainText('계획 저장 안 됨')
    })

    await test.step('2·5번 컷 다시 그리기(까닭과 함께) → 결과를 기다리는 동안 5번 글을 고침 → 받기는 2번만', async () => {
      await writePose(page, 2, '왼발로 체중 받으며 무릎 굽힘')
      await writePose(page, 5, '오른발 뒤꿈치 디딤 · 팔 앞으로')
      await expect(next).toHaveText('다시 그리기 · 2컷')
      await next.click()
      // The words typed belong to the cuts asked: they are typed once both cuts are in the request.
      await expect(next).toHaveText('다시 요청 · 2컷 · AI')
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유', exact: true })
      await expect(reason).toBeEnabled()
      await delaySave(app, 'fail')
      await writePose(page, 2, '왼발로 체중 받으며 몸 낮춤')
      await next.click()
      await expect(state).toContainText('계획 저장 안 됨')
      await expect(next).toHaveText('다시 요청 · 2컷 · AI')
      await expect(poseAt(page, 2)).toHaveValue('왼발로 체중 받으며 몸 낮춤')
      await delaySave(app, 'hold')
      await writePose(page, 5, '오른발 뒤꿈치 디딤 · 양팔 앞으로')
      await reason.fill('무릎을 더 굽혀 주세요')
      await expect(reason).toHaveValue('무릎을 더 굽혀 주세요')
      await expect(next).toHaveText('다시 요청 · 2컷 · AI')
      await next.click()
      // The save finishes on a newer draft than the one visible when 다시 요청 was pressed.
      const store = await motionStore()
      const doc = (await store.readDraft()).document
      const before = doc.frames[0].durationMs
      await store.saveEdit({ author: 'human', reason: '시간', baseHash: documentHash(doc),
        changes: [{ type: 'value', path: ['frames', 0, 'durationMs'], before, after: before + 10 }] })
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test-resume-walk'))
      // The result opens beside its poses; over the picture the words can still be changed before it is taken.
      const compare = page.locator('.motion-compare')
      await expect(compare.getByRole('button', { name: '2컷 받기' })).toBeEnabled({ timeout: 90_000 })
      await compare.getByRole('button', { name: '그림 위에서 보기' }).click()
      await expect(next).toHaveText('받기')
      expect(await readFile(prompts, 'utf8')).toContain('고칠 점: 무릎을 더 굽혀 주세요')
      expect(await readFile(prompts, 'utf8')).toContain('왼발로 체중 받으며 몸 낮춤')
      await writePose(page, 5, '오른발 뒤꿈치 디딤 · 팔 뒤로')
      await shot(page, '01-waiting-edit')
      await next.click()
      await expect(next).toHaveText('다시 그리기 · 1컷', { timeout: 30_000 })
      await expect(state).toHaveText('후보를 받음 · 보낸 뒤 바뀐 컷 5 받지 않음')
      expect((await store.readDraft()).document.frames[0].durationMs).toBe(before + 10)
      const after = await cels()
      // 5번은 받지 않았고 원래 그림이 남았다.
      expect(after[ids[4]]).toEqual(drawn[ids[4]])
      expect(after[ids[1]]).toBeDefined()
      await shot(page, '02-taken')
    })

    await test.step('다시 그리기 글을 써 두고 앱을 닫는다', async () => {
      await next.click()
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유', exact: true })
      await expect(reason).toBeEnabled()
      await reason.fill('발끝을 세워 주세요')
      await expect.poll(async () => readFile(join((await motionStore()).dir, 'redo-requests.json'), 'utf8').catch(() => '')).toContain('발끝을 세워 주세요')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
      await expect(next).toHaveText('다시 그리기 · 1컷')
    })
  })

  await posedMotion(fixture.library, assetId, '뛰기', 'humanoid-run')
  await test.step('다시 열어도 고친 계획과 다시 그릴 컷이 그대로', async () => {
    await open(async (page, app) => {
      const next = page.locator('.ws-next')
      // review-runrace 3: the stored words are read slowly; the request waits for them.
      await app.evaluate(({ ipcMain }) => {
        const name = 'motions:read-redo-drafts'
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(name)!
        ipcMain.removeHandler(name)
        ipcMain.handleOnce(name, async (...args: unknown[]) => {
          await new Promise<void>((resolve) => ipcMain.once('test-release-drafts', () => resolve()))
          ipcMain.handle(name, original)
          return original(...args)
        })
      })
      await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
      await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
      await expectMotion(page, '걷기', 30_000)
      await expect(page.getByRole('textbox', { name: '5번 컷 자세 글', exact: true })).toHaveValue('오른발 뒤꿈치 디딤 · 팔 뒤로')
      await expect(page.getByRole('textbox', { name: '2번 컷 자세 글', exact: true })).toHaveValue('왼발로 체중 받으며 몸 낮춤')
      await expect(next).toHaveText('다시 그리기 · 1컷')
      await shot(page, '03-reopened')
      // issues-final 35: the words written for the redraw before the app was closed are back.
      await next.click()
      // Blocked: the button shows 「막힌 곳 보기」, and pressing it says why.
      await expect(next).toHaveText('막힌 곳 보기')
      await next.click()
      await expect(page.getByText('저장한 글 읽는 중').first()).toBeVisible()
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test-release-drafts'))
      await expect(page.getByRole('textbox', { name: '고칠 곳과 이유', exact: true })).toHaveValue(/^발끝을 세워 주세요/)
      await expect(next).toHaveText('다시 요청 · 1컷 · AI')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
      await expect(next).toHaveText('다시 그리기 · 1컷')

      // Hold one save on 걷기, queue another, and edit 뛰기 before either finishes.
      const pick = async (name: string) => {
        await page.locator('.ws-crumb-menu').first().click()
        await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name, exact: true }).click()
      }
      await pick('뛰기')
      await expect(next).toHaveText('그림 만들기 · AI', { timeout: 60_000 })
      await pick('걷기')
      await expect(next).toHaveText('다시 그리기 · 1컷')
      await delaySave(app, 'hold')
      await writePose(page, 1, '왼발 디딤')
      await writePose(page, 3, '오른쪽 팔 앞으로')
      await pick('뛰기')
      await expect(next).toHaveText('그림 만들기 · AI')
      await writePose(page, 1, '숨 고르기')
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test-resume-walk'))
      await expect.poll(async () => (await readMotion(await motionStore())).aiPlan!.cuts[2].poseText).toBe('오른쪽 팔 앞으로')
      await expect(page.getByRole('textbox', { name: '1번 컷 자세 글', exact: true })).toHaveValue('숨 고르기')
    })
  })
})
