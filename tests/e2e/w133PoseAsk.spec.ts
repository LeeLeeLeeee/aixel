import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { openLibraryDoc } from '../../src/core/mannequinLibrary'
import { RUN_IPC } from '../../src/shared/runs'
import { pauseIpc } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

test('W133 · 자세 잡기가 도는 동안 나갔다 돌아와 결과를 받고, AI 답은 펼쳐 본다', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W133 자세')
  try {
    await open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-next').click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('걷기 / 자세')
      const asset = await openAsset(fixture.library, assetId)
      const { copies } = JSON.parse(await readFile(join(asset.dir, 'motion-look.json'), 'utf8'))
      const { document } = await openLibraryDoc(fixture.library, 'motion', copies[0].id)
      if (document.kind !== 'motion') throw new Error('동작 사본이 없습니다.')
      const cut = document.cuts[0].id
      const before = document.keys[cut].pose['torso.bend'] ?? 0
      const plan = { modelPose: { cut, values: { 'torso.bend': { before, after: before + 1 } }, reason: '상체 기울이기' } }
      const bin = join(fixture.library.root, '..', 'bin')
      await writeFile(join(bin, 'answer.jsonl'), JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '첫 컷의 상체를 기울였습니다.\n\n| 컷 | 상체 |\n|---|---:|\n| 1번 | 1° |' } }) + '\n')
      await writeFile(join(bin, 'codex'), `#!/bin/sh\nsleep 5\ncat "${join(bin, 'answer.jsonl')}"\nFAKE_PLAN='${JSON.stringify(plan)}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)

      const status = screen.getByRole('status')
      const reopen = async (): Promise<void> => {
        await screen.getByRole('button', { name: '‹ 동작' }).click()
        await expect(screen).toHaveCount(0)
        await page.locator('.ws-next').click()
        await expect(screen).toContainText('걷기 / 자세')
      }
      // Back while it still runs: the screen follows the same run, and nothing can be edited under it.
      const failedRead = await pauseIpc(app, RUN_IPC.batchRuns, { error: '자세 상태 시험 오류' })
      await screen.getByText('자세 잡기 · AI').click()
      await failedRead.wait()
      await failedRead.resume()
      await expect(status).toContainText('자세 상태 시험 오류')
      await status.getByRole('button', { name: '다시 읽기' }).click()
      await expect(status).toContainText(/자세 잡(기 대기|는 중)/)
      await reopen()
      await expect(status).toContainText(/자세 잡(기 대기|는 중)/)
      await expect(screen.getByRole('button', { name: '멈추기' })).toBeVisible()
      await expect(screen.getByRole('button', { name: '사본 버리기' })).toBeDisabled()
      await expect(status).toContainText('자세 잡기 끝', { timeout: 40_000 })
      await expect(status.getByText('상체를 기울였습니다')).toBeHidden()
      expect((await status.boundingBox())!.height).toBeLessThan(40)
      await page.screenshot({ path: process.env.W133_SHOTS ? join(process.env.W133_SHOTS, 'pose-done.png') : testInfo.outputPath('pose-done.png') })
      await status.getByText('AI 답').click()
      await expect(status.getByText('상체를 기울였습니다')).toBeVisible()
      expect((await status.innerText()).split('상체를 기울였습니다')).toHaveLength(2)
      await page.screenshot({ path: process.env.W133_SHOTS ? join(process.env.W133_SHOTS, 'pose-answer.png') : testInfo.outputPath('pose-answer.png') })

      // Back after it ended: the result is told once.
      await screen.getByText('AI 편집 되돌리기').click()
      await expect(screen.getByText('AI 편집 되돌리기')).toHaveCount(0)
      await screen.getByText(/잡기 · AI$/).click()
      await expect(status).toContainText(/자세 잡(기 대기|는 중)/)
      await screen.getByRole('button', { name: '‹ 동작' }).click()
      await expect.poll(async () => (await openLibraryDoc(fixture.library, 'motion', copies[0].id)).undoReason, { timeout: 40_000 }).toBe('AI 편집')
      await page.locator('.ws-next').click()
      await expect(status).toContainText('자세 잡기 끝', { timeout: 10_000 })
      await reopen()
      await expect(status).not.toContainText('자세 잡기')
    })
  } finally {
    await fixture.dispose()
  }
})
