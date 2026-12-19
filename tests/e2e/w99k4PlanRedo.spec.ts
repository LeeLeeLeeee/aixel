import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { readMotion } from '../../src/core/stages/motions'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, expectNewMotion } from './w82Tabs'
import { planAndDraw } from './stageScreen'

// W99 k4 리뷰 18: the new way (계획 요청 → 컷 줄 → 그림 만들기) is the one checked again here: a redraw with its words,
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
  const shot = (page: import('@playwright/test').Page, name: string) => {
    const output = process.env.W97_WALK_SHOTS
    return page.screenshot({ path: output ? join(output, `k4redo-${name}.png`) : testInfo.outputPath(`k4redo-${name}.png`) })
  }

  await open(async (page) => {
    const next = page.locator('.ws-next')
    const state = page.locator('.ws-state')
    const pose = (n: number) => page.getByRole('textbox', { name: `${n}번 컷 자세 글`, exact: true })
    const write = async (n: number, text: string) => {
      await pose(n).fill(text)
      await pose(n).press('Enter')
    }
    await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
    await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
    await expectNewMotion(page, 15_000)
    await planAndDraw(page, '걷기')
    const ids = (await readMotion(await motionStore())).aiPlan!.cuts.map(({ cutId }) => cutId)
    const drawn = await cels()

    await test.step('자세 글 고침은 한 걸음으로 되돌린다', async () => {
      await write(3, '왼발 지나가며 몸 낮춤')
      await expect(next).toHaveText('다시 그리기 · 1컷')
      await expect.poll(async () => (await readMotion(await motionStore())).aiPlan!.cuts[2].poseText).toBe('왼발 지나가며 몸 낮춤')
      // The editor reads the step too (its words change no picture) and undoes it as one step.
      await expect(page.getByRole('button', { name: /^되돌리기/ })).toBeEnabled()
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => (await readMotion(await motionStore())).aiPlan!.cuts[2].poseText).toBe('왼발 지나감')
      await expect(pose(3)).toHaveValue('왼발 지나감')
      await expect(next).not.toHaveText(/다시 그리기/)
    })

    await test.step('2·5번 컷 다시 그리기(까닭과 함께) → 결과를 기다리는 동안 5번 글을 고침 → 받기는 2번만', async () => {
      await write(2, '왼발로 체중 받으며 무릎 굽힘')
      await write(5, '오른발 뒤꿈치 디딤 · 팔 앞으로')
      await expect(next).toHaveText('다시 그리기 · 2컷')
      await next.click()
      // The words typed belong to the cuts asked: they are typed once both cuts are in the request.
      await expect(next).toHaveText('다시 요청 · 2컷')
      const reason = page.getByRole('textbox', { name: '고칠 곳과 이유', exact: true })
      await expect(reason).toBeEnabled()
      await reason.fill('무릎을 더 굽혀 주세요')
      await expect(reason).toHaveValue('무릎을 더 굽혀 주세요')
      await expect(next).toHaveText('다시 요청 · 2컷')
      await next.click()
      // 「받기」 shows (held) while the run goes on; it opens once the result is here.
      await expect(next).toHaveText('받기', { timeout: 90_000 })
      await expect(next).toBeEnabled({ timeout: 90_000 })
      expect(await readFile(prompts, 'utf8')).toContain('고칠 점: 무릎을 더 굽혀 주세요')
      await write(5, '오른발 뒤꿈치 디딤 · 팔 뒤로')
      await shot(page, '01-waiting-edit')
      await next.click()
      await expect(next).toHaveText('다시 그리기 · 1컷', { timeout: 30_000 })
      await expect(state).toHaveText('후보를 받음 · 보낸 뒤 바뀐 컷 5 받지 않음')
      const after = await cels()
      // 5번은 받지 않았고 원래 그림이 남았다.
      expect(after[ids[4]]).toEqual(drawn[ids[4]])
      expect(after[ids[1]]).toBeDefined()
      await shot(page, '02-taken')
    })
  })

  await test.step('다시 열어도 고친 계획과 다시 그릴 컷이 그대로', async () => {
    await open(async (page) => {
      const next = page.locator('.ws-next')
      await page.getByRole('textbox', { name: '이름으로 찾기' }).fill('톨')
      await page.getByRole('row').filter({ has: page.getByRole('button', { name: '톨', exact: true }) }).getByRole('button', { name: '톨', exact: true }).click()
      await expectMotion(page, '걷기', 30_000)
      await expect(page.getByRole('textbox', { name: '5번 컷 자세 글', exact: true })).toHaveValue('오른발 뒤꿈치 디딤 · 팔 뒤로')
      await expect(page.getByRole('textbox', { name: '2번 컷 자세 글', exact: true })).toHaveValue('왼발로 체중 받으며 무릎 굽힘')
      await expect(next).toHaveText('다시 그리기 · 1컷')
      await shot(page, '03-reopened')
    })
  })
})
