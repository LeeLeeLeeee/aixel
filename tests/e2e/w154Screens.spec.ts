import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { registerBuiltinMethods } from '../../src/core/methods'
import { encodePng } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { readMotion, recordMotionReview } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { colorsOf } from '../fixtures/rigCharacter'
import { topDownPerson } from '../fixtures/topDownPerson'
import { requirePrereqs } from './prereqs'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'

requirePrereqs('python')

const SIZES = [{ width: 1440, height: 900 }, { width: 1280, height: 760 }]

test('W154: 견주기는 전신과 세 줄을 보이고, 「아니요」인 동작은 확정하기 전에 까닭 칸을 보인다', async ({}, testInfo) => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W154')
  // A moving character as the app makes it: its 부위 stages are there, none confirmed.
  const { assetId, pictures } = await topDownPerson(fixture.library, { parts: true })
  const made = await openAsset(fixture.library, assetId)
  const pixel = new StageStore<PixelDocument>(made, '02-pixel')
  await pixel.createDraft(pixelDocument(64, 64, colorsOf(pictures.s), await made.blobs.put(encodePng(pictures.s), 'png')), 'human', { inputs: [], startedFrom: null })
  await pixel.commitVersion('human')
  const dir = join(fixture.library.root, '..')
  const bin = join(dir, 'bin')
  await mkdir(bin, { recursive: true })
  const answer = JSON.stringify({ message: JSON.stringify({ ok: true, note: '', requested: true, natural: true, summary: '', issues: [] }), edits: [] })
  for (const tool of ['codex', 'claude', 'agy']) {
    await writeFile(join(bin, tool), `#!/bin/sh
if [ -f "$PWD/prompt.txt" ] && grep -q '자세 참고' "$PWD/prompt.txt"; then
  printf 'x\\n' >> "${join(dir, 'draws.log')}"
  node "${resolve('tests/fixtures/fake-pose-sheet.mjs')}" "$@" "$PWD" 2>> "${join(dir, 'draw-errors.log')}" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi
FAKE_PLAN='${answer}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"
`)
    await chmod(join(bin, tool), 0o755)
    await mkdir(join(dir, `${tool}-account`), { recursive: true })
  }
  await writeTestSettings(fixture.userData, { agyDraw: false })
  const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, PATH: `${bin}:${process.env.PATH ?? ''}`,
    CODEX_HOME: join(dir, 'codex-account'), CLAUDE_CONFIG_DIR: join(dir, 'claude-account'), QUIET_WINDOW: '1' } })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    await page.setViewportSize(SIZES[0])
    await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
    const shots = async (name: string): Promise<void> => {
      for (const size of SIZES) {
        await page.setViewportSize(size)
        const file = `${name}-${size.width}x${size.height}.png`
        await page.screenshot({ path: process.env.W154_SHOTS ? join(process.env.W154_SHOTS, file) : testInfo.outputPath(file) })
      }
      await page.setViewportSize(SIZES[0])
    }
    await page.getByRole('button', { name: '부위 없는 사람', exact: true }).first().click()
    await expect(page.getByText('단계를 읽는 중입니다')).toHaveCount(0, { timeout: 30_000 })
    await page.getByRole('button', { name: /동작 추가|＋ 동작|첫 동작/ }).first().click()
    await expect(page.locator('.ws-next')).toContainText('자세 만들기')
    await page.locator('.ws-next').click()
    await page.locator('.motion-pose').getByText('▶ 원래 속도').click()
    const draw = page.locator('.motion-pose').getByRole('button', { name: /자세 정하고 그리기/ })
    await expect(draw).toBeEnabled({ timeout: 20_000 })
    await draw.click()

    const compare = page.locator('.motion-compare')
    await expect(compare.getByRole('button', { name: '6컷 받기' })).toBeEnabled({ timeout: 40_000 })
    await expect(compare.getByRole('img', { name: '1번 픽셀' })).toBeVisible()
    await shots('d3-compare')
    // A short window stands for a tall character: every row and the playing picture are whole.
    await page.setViewportSize({ width: 1280, height: 560 })
    await compare.getByRole('button', { name: '전체 맞춤' }).click()
    const inside = (name: string) => expect.poll(() => compare.getByRole('img', { name, exact: true }).evaluate((cell) => {
      const { top, bottom, height } = cell.getBoundingClientRect()
      const frame = cell.parentElement!.parentElement!.getBoundingClientRect()
      return height > 40 && top >= frame.top - 1 && bottom <= frame.bottom + 1 ? 'whole' : `${top}-${bottom} in ${frame.top}-${frame.bottom}`
    }), { message: name }).toBe('whole')
    for (const name of ['1번 모형', '1번 AI 그림', '1번 픽셀', '전체 맞춤 재생']) await inside(name)
    await page.screenshot({ path: process.env.W154_SHOTS ? join(process.env.W154_SHOTS, 'd3-compare-short.png') : testInfo.outputPath('d3-compare-short.png') })
    await compare.getByRole('button', { name: /^게임 배율 · \d+배$/ }).click()
    await expect(compare.getByRole('img', { name: '게임 배율 재생' })).toBeVisible()
    await page.setViewportSize(SIZES[0])
    await compare.getByRole('button', { name: '6컷 받기' }).click()
    await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 30_000 })

    const asset = await openAsset(fixture.library, assetId)
    const stage = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
    const hash = documentHash((await stage.readDraft()).document)
    await recordMotionReview(stage, hash, (await readMotion(stage)).source, 'codex', '1번째 보기 · 요청대로 보임 아니요 · 자연스러움 예', [])
    await page.reload()
    await page.getByRole('button', { name: '부위 없는 사람', exact: true }).first().click()
    await page.locator('.ws-map').getByRole('button', { name: /^걷기 / }).first().click()
    const reason = page.getByRole('textbox', { name: '확정 까닭' })
    await expect(reason).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.ws-state')).toContainText('요청대로 보임 아니요')
    await expect(page.locator('.ws-next')).toBeDisabled()
    await shots('d6-reason')
    await reason.fill('게임에서 자연스럽게 보임')
    await page.locator('.ws-next').click()
    await expect.poll(async () => (await stage.latestVersion())?.version ?? 0, { timeout: 30_000 }).toBe(1)
  } finally {
    await app.close()
    await fixture.dispose()
  }
})
