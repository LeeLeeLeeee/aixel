import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { drawPoseFit, guideImage } from '../../src/core/methods/pixel/mannequin'
import { magnify } from '../../src/core/kinds/tileReferences'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { fitFacing, MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { pauseClock } from './pausedClock'
import { requirePrereqs } from './prereqs'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage } from './w82Tabs'

requirePrereqs('python')

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })

/** The pictures the stand-in AI answers with: one person seen from the front, the right and the back (or the side). */
async function drawPictures(dir: string, camera: 'top-down' | 'side', armsOut: boolean) {
  const box = blankImage(64, 64)
  for (let y = 8; y < 56; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const base = camera === 'side' ? 'e' as const : 's' as const
  const fit = drawPoseFit('humanoid', camera === 'side' ? { azimuth: 270, elevation: 0 } : { azimuth: 0, elevation: armsOut ? 30 : 50 }, box, armsOut)
  const save = (name: string, facing: typeof fit) =>
    writeFile(join(dir, `${name}.png`), encodePng(magnify(guideImage(facing, facing.rest, 64, 64, { joints: false }), 16)))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'design.png'), encodePng(guideImage(fit, fit.rest, 64, 64, { joints: false })))
  if (camera === 'top-down') for (const to of ['e', 'n'] as const) await save(to, fitFacing(fit, base, to))
}

for (const { camera, view, name, armsOut } of [
  { camera: 'top-down', view: 'top', name: '탑다운', armsOut: false }, { camera: 'top-down', view: 'top', name: '팔 벌린 탑다운', armsOut: true },
  { camera: 'side', view: 'side', name: '옆모습', armsOut: false }
] as const) test(`W132: 새 ${name} 캐릭터를 부위 확정 없이 걷기까지 만든다`, async ({}, testInfo) => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W132')
  const root = fixture.library.root
  const dir = join(root, '..')
  const pictures = join(dir, 'pictures')
  await drawPictures(pictures, camera, armsOut)
  await writeFile(join(libraryPaths.profiles(root), 'game.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'game', version: 1, view, camera, referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  }))
  const bin = join(dir, 'bin')
  await mkdir(bin)
  const answer = JSON.stringify({ message: JSON.stringify({ ok: true, note: '', requested: true, natural: true, summary: '', issues: [] }), edits: [] })
  for (const tool of ['codex', 'claude', 'agy']) {
    await writeFile(join(bin, tool), `#!/bin/sh\nPICTURES='${pictures}' FAKE_PLAN='${answer}' exec node "${resolve('tests/fixtures/fake-character-ai.mjs')}" "$@"\n`, { mode: 0o755 })
    await mkdir(join(dir, `${tool}-account`))
  }
  await writeTestSettings(fixture.userData, { agyDraw: false })
  const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, PATH: `${bin}:${process.env.PATH ?? ''}`,
    CODEX_HOME: join(dir, 'codex-account'), CLAUDE_CONFIG_DIR: join(dir, 'claude-account'), QUIET_WINDOW: '1' } })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
    let n = 0
    const shot = (what: string) => {
      const file = `${camera}${armsOut ? '-arms-out' : ''}-${String(++n).padStart(2, '0')}-${what}.png`
      return page.screenshot({ path: process.env.AIXEL_E2E_SHOTS ? join(process.env.AIXEL_E2E_SHOTS, file) : testInfo.outputPath(file) })
    }
    const next = page.locator('.ws-next')
    const step = (id: string) => page.locator(`.ws-map .ws-tab[data-tab="${id}"]`)
    let assetId = ''
    const latest = async (stage: string) => (await new StageStore(await openAsset(fixture.library, assetId), stage).latestVersion())?.version ?? null

    await test.step('새 에셋 → 시안', async () => {
      await button(page, '새 에셋 만들기').click()
      await button(page, '캐릭터').click()
      await page.getByLabel('게임 프로필').selectOption('game')
      await page.getByRole('textbox', { name: /^이름/ }).fill('모루')
      await page.getByLabel('요청 글', { exact: true }).fill('우편배달부')
      await button(page, '사람형 (두발)').click()
      await expect(page.getByLabel('이 캐릭터의 목표')).toHaveValue('move')
      await page.getByRole('button', { name: /^초기 자세/ }).click()
      await expect(button(page, camera === 'side' ? '앞뒤로 조금 벌리기' : '팔 내리기')).toHaveAttribute('aria-pressed', 'true')
      if (armsOut) await button(page, '팔 벌리기').click()
      await shot('new')
      await button(page, '시안 요청 · Codex').click()
      await page.locator('.dw-candidates').getByRole('button', { name: '시안 1', exact: true }).click({ timeout: 60_000 })
      assetId = (await listAssetIds(fixture.library))[0]
      await button(page, '시안 1로 확정').click()
    })
    await test.step('픽셀화 → 손질 확정', async () => {
      await expect(currentStage(page)).toHaveText('남길 특징')
      await button(page, '건너뛰기').click()
      await button(page, '이 그림 그대로 · 손질로').click({ timeout: 30_000 })
      await expect(currentStage(page)).toHaveText('손질', { timeout: 30_000 })
      await button(page, '픽셀 손질 확정').click({ timeout: 15_000 })
      await expect.poll(() => latest('04-touch')).toBe(1)
      await shot('touch')
    })
    await test.step('모형만 확정', async () => {
      await step('blocks').click()
      await expect(next).toHaveText('모형만 확정')
      await expect(page.locator('.wa-fitted img')).toBeVisible()
      await shot('model')
      await next.click()
      await expect.poll(() => latest(MANNEQUIN_STAGE)).toBe(1)
      await expect(step('blocks')).toHaveAttribute('data-status', '끝')
      for (const id of ['joints', 'pose']) await expect(step(id)).toHaveAttribute('data-status', '선택')
      await shot('model-confirmed')
    })
    const draw = async (name: string, cuts: number) => {
      await expect(next).toHaveText('자세 만들기')
      await next.click()
      const pose = page.locator('.motion-pose')
      await expect(pose.locator('.mp-images .mp-sheet')).toBeVisible({ timeout: 30_000 })
      const go = pose.getByRole('button', { name: /자세 정하고 그리기/ })
      await expect(go).toBeDisabled()
      await shot(`${name}-before-play`)
      await pose.getByText('방향 나란히').click()
      if (camera === 'side') {
        const play = pose.getByRole('button', { name: /먼저 한 주기 보기/ })
        await page.setViewportSize({ width: 1160, height: 760 })
        await expect(play).toBeInViewport()
        await pauseClock(page)
        await play.click()
        await page.clock.runFor(200)
        await shot('walk-playing')
        await pose.getByText('■ 멈춤').click()
        await page.clock.resume()
        await expect(go).toBeDisabled()
        await play.click()
      } else await pose.getByText('▶ 원래 속도').click()
      await expect(go).toBeEnabled({ timeout: 20_000 })
      if (camera === 'side') {
        await page.setViewportSize({ width: 1440, height: 900 })
        await pose.getByText('‹ 동작').click()
        await expect(next).toHaveText('자세 열기')
        await next.click()
        await expect(go).toBeEnabled()
        await pose.locator('.ct-grip').first().press('ArrowRight')
        await expect(go).toBeDisabled()
        await pose.getByRole('button', { name: '되돌리기', exact: true }).click()
        await expect(go).toBeEnabled()
        await expect(pose.locator('.mp-images .mp-sheet')).toBeVisible({ timeout: 30_000 })
      }
      await shot(`${name}-pose`)
      await go.click()
      const take = page.locator('.motion-compare').getByRole('button', { name: `${cuts}컷 받기` })
      await expect(take).toBeEnabled({ timeout: 60_000 })
      await shot(`${name}-drawn`)
      await take.click()
      await expect(page.locator('.motion-compare')).toHaveCount(0, { timeout: 30_000 })
      await expect(page.locator('.wt-cut')).toHaveCount(cuts, { timeout: 30_000 })
      await expect(next).not.toContainText('그림 만들기')
      await shot(`${name}-received`)
    }
    if (camera === 'top-down') await test.step('방향 세 개', async () => {
      await step('directions').click()
      await button(page, '방향 그림 더하기 · 탑다운 4방향').click()
      await expect(currentStage(page)).toHaveText('방향')
      await shot('directions')
      await button(page, '오른쪽 그리기 · AI ▾').click()
      const picker = page.getByRole('group', { name: '그릴 방향' })
      for (const name of ['오른쪽', '위쪽(뒷면)']) await picker.getByRole('checkbox', { name, exact: true }).check()
      await button(page, '실행').click()
      await page.locator('.ws-todo').getByRole('button', { name: '받기', exact: true }).click({ timeout: 60_000 })
      await next.filter({ hasText: /확정/ }).click()
      await expect.poll(() => latest('07-directions')).toBe(1)
      if (!armsOut) await expect(step('stand')).toHaveAttribute('data-status', '해당 없음')
      await expect(next).toHaveText(armsOut ? '서 있기 만들기' : '동작 추가')
      await shot('directions-confirmed')
    })
    // A character drawn with its arms out needs a standing picture; it is drawn without 부위 too.
    if (armsOut) await test.step('서 있기', async () => {
      await step('stand').click()
      await draw('stand', 1)
    })
    await test.step('걷기', async () => {
      await step('new').click()
      const openMenu = () => page.locator('.ws-crumb-menu').first().click()
      const arm = (label: string) => page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: `잡는 팔 · ${label}`, exact: true })
      await openMenu()
      await expect(arm('없음 (짐작)')).toHaveAttribute('aria-checked', 'true')
      await shot('arm-guessed')
      await page.keyboard.press('Escape')
      // 「공격」 카드: 누른 팔로 컷이 바로 바뀌고, 잡는 팔 「없음」은 그대로다.
      const attack = page.getByRole('article', { name: '공격', exact: true })
      const strike = attack.getByRole('group', { name: '치는 팔' })
      const strip = (motion = attack) => motion.locator('.mb-strip canvas').evaluateAll((list) => list.map((c) => (c as HTMLCanvasElement).toDataURL()).join())
      const hurt = page.getByRole('article', { name: '맞기', exact: true })
      await strike.scrollIntoViewIfNeeded()
      await expect(strike.getByRole('button', { name: '오른팔' })).toHaveAttribute('aria-pressed', 'true')
      await expect(attack.locator('.mb-strip canvas')).toHaveCount(5)
      await expect(hurt.locator('.mb-strip canvas')).toHaveCount(4)
      const [before, other] = [await strip(), await strip(hurt)]
      await shot('strike-right')
      await strike.getByRole('button', { name: '왼팔' }).click()
      await expect(strike.getByRole('button', { name: '왼팔' })).toHaveAttribute('aria-pressed', 'true')
      await expect(strike).toContainText('이 공격에만 · 잡는 팔 「없음」 그대로')
      // The old picture stays until the new one is drawn; the other motions are not drawn again.
      expect((await strip()).length).toBeGreaterThan(0)
      expect(await strip(hurt)).toBe(other)
      await expect.poll(() => strip()).not.toBe(before)
      await expect(attack.locator('.mb-strip canvas')).toHaveCount(5)
      const left = await strip()
      await page.mouse.move(0, 0)
      await shot('strike-left-only')
      expect((await openAsset(fixture.library, assetId)).meta.heldArm).toBeUndefined()
      await openMenu()
      await arm('왼팔').click()
      await expect.poll(async () => (await openAsset(fixture.library, assetId)).meta.heldArm).toBe('left')
      await openMenu()
      await expect(arm('왼팔')).toHaveAttribute('aria-checked', 'true')
      await expect(arm('없음')).toHaveAttribute('aria-checked', 'false')
      await shot('arm-left')
      await page.keyboard.press('Escape')
      await expect.poll(() => strip()).toBe(left)
      // 한 팔을 정한 캐릭터는 카드에서 누른 팔이 잡는 팔이 된다.
      await expect(strike.getByRole('button', { name: '왼팔' })).toHaveAttribute('aria-pressed', 'true')
      await strike.getByRole('button', { name: '오른팔' }).click()
      await expect(strike.getByRole('button', { name: '오른팔' })).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(async () => (await openAsset(fixture.library, assetId)).meta.heldArm).toBe('right')
      await expect(strike.getByRole('button', { name: '오른팔' })).toBeEnabled()
      await expect.poll(() => strip()).toBe(before)
      await draw('walk', 6)
      const { meta } = await openAsset(fixture.library, assetId)
      expect(Object.keys(meta.motions).filter((name) => name.startsWith('걷기')).sort())
        .toEqual(camera === 'top-down' ? ['걷기', '걷기-e', '걷기-n'] : ['걷기'])
      for (const id of ['05-joints', '06-parts']) expect(await latest(id)).toBeNull()
    })
  } finally {
    await app.close()
    await fixture.dispose()
  }
})
