import { expect, test, type Page } from '@playwright/test'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { RUN_IPC } from '../../src/shared/runs'
import { appWithRules } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { expectNewMotion } from './w82Tabs'

test('부위 찾기 시간 초과 후 앱을 다시 열어 저장한 시트만 처리한다', async () => {
  test.setTimeout(120_000)
  const { fixture, open, assetId } = await tallCopy('저장한 시트로 다시 처리')
  const dir = dirname(fixture.library.root)
  const mock = join(dir, 'bin', 'codex')
  const select = async (page: Page) => {
    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('button', { name: '톨', exact: true }).click()
  }
  try {
    const script = (await readFile(mock, 'utf8')).replace('  node ', '  echo draw >>"$(dirname "$0")/draws"\n  node ')
    const failReview = (command: string) => writeFile(mock, script.replace('#!/bin/sh\n',
      `#!/bin/sh\ncase "$*" in *"픽셀화용 영역을 찾습니다"*) ${command};; esac\n`))
    await failReview('sleep 4; exit 1')
    const app = await appWithRules(join(dir, 'app'), async (rules) => {
      const file = join(rules, '../stages/pixelize.json')
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), timeoutSeconds: 1 }))
    })
    await open(async (page) => {
      await select(page)
      await expectNewMotion(page, 15_000)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('계획 요청')
      await next.click()
      await expect(next).toHaveText('그림 만들기', { timeout: 20_000 })
      await next.click()
      await expect(page.locator('.ws-state')).toContainText('받기 실패', { timeout: 20_000 })
      await expect(page.locator('.ws-note')).toContainText('부위 찾는 중 · Codex 판단 시간이 초과')
      await expect(next).toHaveText('저장한 시트로 다시 처리')
    }, app)

    // A run saved before the retry action existed only has the sheet, preparation and original failure.
    const runs = join(fixture.library.root, 'assets', assetId, 'runs')
    for (const run of await readdir(runs)) {
      const file = join(runs, run, 'run.json')
      const record = JSON.parse(await readFile(file, 'utf8'))
      if (!record.view.failure) continue
      delete record.view.failure.savedSheet
      await writeFile(file, JSON.stringify(record))
    }
    await failReview('exit 1')
    await open(async (page, electron) => {
      await select(page)
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('저장한 시트로 다시 처리', { timeout: 15_000 })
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
      await expect(page.locator('.ws-note')).toContainText('Codex 응답을 받지 못했습니다 (종료 1)', { timeout: 15_000 })
      await expect(next).toHaveText('저장한 시트로 다시 처리')
      await writeFile(mock, script)

      // Fail the first candidate read and the first take before either changes the draft.
      await electron.evaluate(({ ipcMain }, channels) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        for (const channel of channels) {
          const original = handlers.get(channel)!
          ipcMain.removeHandler(channel)
          ipcMain.handleOnce(channel, () => {
            ipcMain.handle(channel, original)
            return { ok: false, error: '시험 실패 · ' + channel }
          })
        }
      }, [RUN_IPC.result, RUN_IPC.accept])
      await next.click()
      await expect(next).toHaveText('후보 다시 읽기', { timeout: 60_000 })
      await expect(page.locator('.ws-note')).toContainText('시험 실패 · runs:result')
      await next.click()
      await expect(next).toHaveText('받기')
      await next.click()
      await expect(page.locator('.ws-note')).toContainText('시험 실패 · runs:accept')
      await next.click()
      await expect(next).toHaveText(/검토 요청/, { timeout: 30_000 })
      const asset = await openAsset(fixture.library, assetId)
      const walk = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
      expect((await walk.readDraft()).document.frames).toHaveLength(8)
      expect(await readFile(join(dir, 'bin', 'draws'), 'utf8')).toBe('draw\n')
    })
  } finally {
    await fixture.dispose()
  }
})
