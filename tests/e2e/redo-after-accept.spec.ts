import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { toStageScreen } from './stageScreen'

const COLORS = ['#14121a', '#c0602e', '#3a7a3a']

// 2026-12-08 M2 real check: right after accepting a result whose overlapping cells were picked, the next 「다시 요청」
// was refused (「실행하려던 사이 작업본이 바뀌었습니다」): the screen still held the draft hash from before accepting.
// Here the next request goes out at once, five times over.
test('a redo sent right after accepting an overlap result starts', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-redo-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(24, 16)
    for (let i = 4; i < 12; i++) setPixel(image, i, 8, COLORS[0])
    setPixel(image, 12, 8, COLORS[1])
    setPixel(image, 13, 8, COLORS[2])
    await writeFile(join(temp, 'p.png'), encodePng(image))
    const assetId = (await importPicture(lib, join(temp, 'p.png'), { name: '첫째' })).assetId
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    for (const name of ['codex', 'claude']) {
      await writeFile(join(bin, name), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
      await chmod(join(bin, name), 0o755)
    }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'userdata')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '첫째', exact: true }).click()
    await toStageScreen(page, '손질')
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const cell = { x: 5, y: 8 }

    let current = 0
    const request = async (round: number): Promise<void> => {
      const ai = (current + 1) % 3
      await writeFile(plan, JSON.stringify({ edits: [[{ ...cell, before: COLORS[current], after: COLORS[ai] }]], waitAfterFirstMs: 2500 }))
      await page.locator('.run-choice .run-pick select').first().selectOption(round % 2 ? 'codex' : 'claude')
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill(`${round}번째`)
      await page.getByRole('button', { name: '다시 요청' }).click()
      await expect(page.getByRole('button', { name: '실행 취소' }), `${round}번째 요청이 시작되어야 합니다`).toBeVisible({ timeout: 10_000 })
      // The person changes the same cell while the run waits: an overlap.
      const draft = await touch.readDraft()
      const mine: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ ...cell, before: COLORS[current], after: COLORS[(current + 2) % 3] }] }
      await touch.applyEdit({ author: 'human', reason: '손으로 고침', baseHash: documentHash(draft.document), changes: [mine] })
      await expect(page.getByRole('button', { name: '모두 AI 것' })).toBeVisible({ timeout: 30_000 })
      await page.getByRole('button', { name: '모두 AI 것' }).click()
      await page.getByRole('button', { name: '받기', exact: true }).click()
      await expect(page.getByRole('button', { name: '받기', exact: true })).toHaveCount(0)
      current = ai
    }
    for (let round = 1; round <= 5; round++) await request(round)
    await expect(page.locator('.stage-message')).not.toContainText('작업본이 바뀌었습니다')
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
