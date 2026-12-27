import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { readPublishedBundle } from '../../src/core/exportBundle'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { registerBuiltinMethods } from '../../src/core/methods'
import { encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { colorsOf } from '../fixtures/rigCharacter'
import { topDownPerson } from '../fixtures/topDownPerson'
import { requirePrereqs } from './prereqs'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'

requirePrereqs('python')

const SIZES = [{ width: 1440, height: 900 }, { width: 1280, height: 760 }]

test('W282: 오른쪽만 그리고 확정한 그림을 남은 두 방향에 보낸다', async ({}, testInfo) => {
  await drawWalk(testInfo, true)
})

test('W126: 부위 없이 자세를 정하고, AI가 새로 그린 컷을 모형과 견줘 받고, 컷 하나를 다시 그린다', async ({}, testInfo) => {
  await drawWalk(testInfo, false)
})

async function drawWalk(testInfo: import('@playwright/test').TestInfo, single: boolean) {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W126')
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
if [ -f "$PWD/job.json" ]; then
  if [ -f "$PWD/first-direction.png" ]; then
    cp "$PWD/first-direction.png" "${join(dir, 'sample.png')}"
    cat "$PWD/prompt.txt" >> "${join(dir, 'references.log')}"
  fi
  printf 'x\\n' >> "${join(dir, 'draws.log')}"
  node "${resolve('tests/fixtures/fake-pose-cuts.mjs')}" "$@" "$PWD" 2>> "${join(dir, 'draw-errors.log')}" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi
FAKE_PLAN='${answer}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"
`)
    await chmod(join(bin, tool), 0o755)
    await mkdir(join(dir, `${tool}-account`), { recursive: true })
  }
  await writeTestSettings(fixture.userData, { agyDraw: true, defaultTool: 'agy' })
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
        await page.screenshot({ path: process.env.W126_SHOTS ? join(process.env.W126_SHOTS, file) : testInfo.outputPath(file) })
      }
      await page.setViewportSize(SIZES[0])
    }
    await page.getByRole('button', { name: '부위 없는 사람', exact: true }).first().click()
    await expect(page.getByText('단계를 읽는 중입니다')).toHaveCount(0, { timeout: 30_000 })
    await shots('00-open')
    await page.getByRole('button', { name: /동작 추가|＋ 동작|첫 동작/ }).first().click()
    await expect(page.locator('.ws-next')).toContainText('자세 만들기')
    await page.locator('.ws-next').click()

    const pose = page.locator('.motion-pose')
    await expect(pose).toContainText('걷기 / 자세')
    await expect(pose.locator('.mp-images')).toContainText('모형 시트')
    await expect(pose.locator('.mp-images .mp-sheet')).toBeVisible({ timeout: 30_000 })
    await expect(pose.getByRole('button', { name: '부위로 만들기' })).toHaveCount(0)
    const send = pose.getByRole('button', { name: '모형으로 게임에서 해 보기' })
    await expect(send).toBeEnabled()
    await send.click()
    await expect(pose.getByText('모형을 보냈습니다.', { exact: false })).toBeVisible()
    await expect(pose.getByRole('button', { name: 'game-workbench에서 열기' })).toBeEnabled()
    const published = (await readPublishedBundle(made, 't'))!
    expect(published.exportJson.version).toBe(3)
    const spec = JSON.parse(await readFile(join(published.dir, 'asset.json'), 'utf8'))
    expect(spec.motions['걷기']).toMatchObject({ pictureSource: 'model', strides: expect.arrayContaining([expect.any(Number)]) })
    await shots('01a-model-sent')
    if (single) await pose.getByRole('button', { name: /^오른쪽 ·/ }).click()
    else await pose.getByText('방향 나란히').click()
    await pose.getByText('▶ 원래 속도').click()
    const draw = pose.getByRole('button', { name: single ? /자세 정하고 그리기.*오른쪽.*1방향/ : /3방향 모두 그리기/ })
    await expect(draw).toBeEnabled({ timeout: 20_000 })
    // W166: agy, the 기본 AI here, cannot draw a motion; the screen says who does.
    await expect(pose).toContainText('agy는 큰 그림만 만들 수 있어 쓰지 않습니다. 이번에는 Codex(gpt-6.2-sol)로 그립니다.')
    await pose.getByText('■ 멈춤').click()
    await shots(single ? 'steps-one' : '01-pose')
    await draw.click()

    const compare = page.locator('.motion-compare')
    await expect(compare.getByRole('button', { name: '6컷 받기' })).toBeEnabled({ timeout: 40_000 })
    await expect(compare.locator('article')).toHaveCount(6)
    await expect(compare.getByRole('img', { name: '1번 픽셀' })).toBeVisible()
    await shots('02-compare')
    await compare.getByRole('button', { name: '6컷 받기' }).click()
    await expect(compare).toHaveCount(0, { timeout: 30_000 })
    await expect(page.locator('.wt-cut')).toHaveCount(6, { timeout: 30_000 })
    await expect(page.locator('.ws-next')).not.toContainText('그림 만들기')
    await shots(single ? 'steps-one-result' : '03-received')
    if (single) {
      const calls = async () => (await readFile(join(dir, 'draws.log'), 'utf8')).trim().split('\n').length
      expect(await calls()).toBe(1)
      const asset = await openAsset(fixture.library, assetId)
      const right = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기-e'])
      await right.commitVersion('human')
      await page.getByRole('button', { name: '자세', exact: true }).first().click()
      const rest = pose.getByRole('button', { name: /남은 2방향/ })
      await expect(rest).toBeVisible()
      if (await rest.isDisabled()) await pose.getByRole('button', { name: /먼저 한 주기 보기/ }).click()
      await expect(rest).toBeEnabled({ timeout: 20_000 })
      await expect(pose).toContainText('오른쪽 · 그림 있음')
      await expect(pose).toContainText('먼저 확정한 방향의 그림을 참고합니다.')
      await shots('steps-rest')
      await rest.click()
      await expect(compare.getByRole('button', { name: '6컷 받기' })).toBeEnabled({ timeout: 40_000 })
      await expect.poll(calls, { timeout: 30_000 }).toBe(3)
      expect((await readFile(join(dir, 'references.log'), 'utf8')).match(/first-direction\.png는 같은 동작에서 먼저 확정한 오른쪽/g)).toHaveLength(2)
      expect((await readFile(join(dir, 'sample.png'))).length).toBeGreaterThan(100)
      return
    }
    // W148: the other directions wait to be taken, so they are taken from here, not drawn again.
    await expect(page.locator('.ws-todo')).toContainText('자세 → 그림 → 특징 확인 → 검토 → 확정')
    await page.getByRole('button', { name: '자세', exact: true }).first().click()
    await expect(pose.locator('.primary')).toHaveText('받을 결과 보기', { timeout: 60_000 })
    await expect(pose.getByRole('button', { name: /자세 정하고 그리기/ })).toHaveCount(0)
    await shots('03b-waiting')
    await pose.locator('.primary').click()
    await expect(compare.getByRole('button', { name: '6컷 받기' })).toBeEnabled({ timeout: 40_000 })
    await compare.getByRole('button', { name: '‹ 동작' }).click()
    await page.locator('.ws-map').getByRole('button', { name: /^걷기 / }).first().click()

    const asset = await openAsset(fixture.library, assetId)
    expect(Object.keys(asset.meta.motions).sort()).toEqual(['걷기', '걷기-e', '걷기-n', '기준그림'])
    const stage = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
    expect((await stage.readDraft()).document.frames).toHaveLength(6)
    expect(asset.meta.motions['걷기']).toBe(published.exportJson.motions['걷기'].motionId)
    expect((await stage.readDraft()).document.frames.map(({ id }) => id)).toEqual(published.exportJson.motions['걷기'].cutIds)
    await oneCut(page)
    await expect(page.locator('.motion-compare').getByRole('button', { name: '1컷 받기' })).toBeEnabled({ timeout: 90_000 })
    await shots('04-one-cut')
  } finally {
    await app.close()
    await fixture.dispose()
  }
}

/** 「고른 컷만 다시 요청」 of the shown cut. */
async function oneCut(page: Page): Promise<void> {
  await page.getByRole('checkbox', { name: '컷 2 고르기', exact: true }).check()
  await page.getByRole('button', { name: '편집', exact: true }).click()
  await page.getByRole('menuitem', { name: '고른 컷만 다시 요청' }).click()
  await page.getByRole('textbox', { name: '고칠 곳과 이유' }).fill('디딘 다리를 더 길게')
  await page.locator('.ws-next').click()
}
