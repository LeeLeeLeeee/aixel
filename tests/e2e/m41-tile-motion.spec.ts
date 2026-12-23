/**
 * M41 T2: 06 움직임 in the app. A words-only tileset confirmed through 05 turns motion on from the asset row, runs 06,
 * takes a pattern from a fake Codex, plays the island, confirms and sends; the bundle carries `motion/`.
 */
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng } from '../../src/core/png'
import { acceptPixelStage, appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { tilesetReferencePng } from '../../src/core/kinds/tileReferences'
import type { StageTarget } from '../../src/shared/stages'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { openNewAsset } from './newAsset'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { prepareTaskFixture } from './taskFixture'
import { toStageScreen } from './stageScreen'
import { currentStage, openStage as openWorkspaceStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON runs 02, 03 and the tile scripts')

const settings: TilesetSettings = {
  tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'words', description: '풀' }, lower: { source: 'words', description: '물' }
}

/** A fake `codex` on PATH: copies one prepared pattern into the run folder it gets with -C. */
async function fakeCodex(folder: string): Promise<string> {
  const bin = join(folder, 'bin')
  await mkdir(bin)
  const pattern = blankImage(16, 16)
  for (let i = 0; i < 16 * 16; i++) pattern.data.set((i % 16 + Math.floor(i / 16)) % 8 < 4 ? [47, 95, 143, 255] : [154, 165, 184, 255], i * 4)
  await writeFile(join(folder, 'pattern.png'), encodePng(pattern))
  const script = `#!/bin/sh
dir=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-C" ]; then dir="$2"; shift; fi
  shift
done
mkdir -p "$dir/out"
cp "${join(folder, 'pattern.png')}" "$dir/out/cut-1.png"
echo '{"type":"item.completed","item":{"type":"agent_message","text":"그렸습니다"}}'
echo '{"type":"turn.completed"}'
`
  await writeFile(join(bin, 'codex'), script)
  await chmod(join(bin, 'codex'), 0o755)
  return bin
}

async function riverside(lib: Library, folder: string) {
  const { asset } = await createKindAsset({ root: lib.root, name: '강가 풀밭', request: '풀밭 사이로 강이 흐름', gameId: null, settings: { kind: 'tileset', tileset: settings } })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const draftHash = async (stageId: string) => (await openStage(target(stageId))).draft!.documentHash
  const run = async (stageId: string) => {
    const prepared = await prepareStageRun({ target: target(stageId), worker: { type: 'app', job: 'script', name: '픽셀 변환' }, task: { kind: 'stage' },
      seenDraftHash: (await openStage(target(stageId))).draft?.documentHash ?? null }, { pythonPath, resourceRoot: resolve('.') })
    await acceptPixelStage(prepared, await runPixelStage(prepared, join(folder, `run-${stageId}`)), `${stageId}-run`)
  }
  const [candidate] = await appendDesignCandidates(target('01-design'), [{ bytes: tilesetReferencePng(settings, 1), runId: 'design', tool: 'codex' }])
  await confirmStage(target('01-design'), (await pickCandidate(target('01-design'), candidate.id)).draft!.documentHash)
  for (const stageId of ['02-pixel', '03-clean']) {
    await run(stageId)
    await confirmStage(target(stageId), await draftHash(stageId))
  }
  await openStage(target('04-touch'))
  await confirmStage(target('04-touch'), await draftHash('04-touch'))
  await run('05-tileset')
  await confirmStage(target('05-tileset'), await draftHash('05-tileset'))
  return { asset }
}

test('움직임: 켜기 → 실행 → Codex 무늬 → 재생 → 확정 → 보내기', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-m41-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '움직임 시험')
    const { asset } = await riverside(lib, folder)

    const userData = join(folder, 'user-data')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const bin = await fakeCodex(folder)
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    const button = (name: string) => page.getByRole('button', { name, exact: true })

    // 새 타일셋 요청에도 「움직임」을 고르는 칸이 있습니다.
    await openNewAsset(page)
    const form = page.locator('.new-screen')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    const pick = form.getByRole('group', { name: '움직임' })
    await pick.getByRole('button', { name: '흐르는 물', exact: true }).click()
    await expect(pick.getByRole('button', { name: '흐르는 물', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await pick.getByRole('button', { name: '없음', exact: true }).click()
    await button('그만두기').click()

    await button('강가 풀밭').click()
    await toStageScreen(page)
    const setting = page.locator('.tile-motion-setting')
    await setting.getByRole('button', { name: '흐르는 물', exact: true }).click()
    await expect(page.locator('.strip-box[title="움직임"]')).toBeVisible()
    await setting.getByRole('button', { name: '움직임 열기' }).click()
    await button('실행').click()
    await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
    await button('받기').click()

    const card = page.locator('section.tile-motion-card')
    await expect(card).toContainText('움직임을 처음 확정할 때까지 게임에는 마무리 1판')
    await expect(card).toContainText('무늬 없음')
    const sides = card.getByRole('group', { name: '움직일 쪽' }).getByRole('button')
    await expect(sides).toHaveCount(2)
    for (const side of await sides.all()) {
      await expect(side).toHaveCSS('height', '36px')
    }
    await card.getByRole('button', { name: 'Codex에 무늬 요청' }).click()
    const use = card.getByRole('button', { name: '후보 1 쓰기' })
    await expect(use).toBeVisible({ timeout: 60_000 })
    await use.click()
    await expect(card.locator('.chip')).toHaveText('굽기 맞음', { timeout: 60_000 })
    await expect(card).toContainText('출처: Codex 요청')
    const preview = card.locator('.motion-preview')
    // Measured from the card's top: a click may scroll the side panel, the card's inside must not move.
    const place = async () => {
      const [p, c] = [await preview.boundingBox(), await card.boundingBox()]
      return p && c ? { ...p, x: p.x - c.x, y: p.y - c.y } : null
    }
    const box = await place()
    await expect(card.getByRole('img', { name: '섬 움직임' })).toBeVisible()
    await expect(card).toContainText(/컷 \d\/8/)
    for (const tab of ['꺾인 강', '움직이는 곳 겹쳐 보기', '판 비교']) {
      await card.getByRole('button', { name: tab, exact: true }).click()
      expect(await place()).toEqual(box)
    }
    await card.getByRole('button', { name: '섬', exact: true }).click()
    await shot('m41-06-motion')
    await card.evaluate((element) => element.scrollIntoView())
    await shot('m41-06-motion-top')
    await card.getByRole('button', { name: '판 비교', exact: true }).click()
    await card.locator('.motion-preview').scrollIntoViewIfNeeded()
    await shot('m41-06-compare')
    await card.getByRole('button', { name: '섬', exact: true }).click()

    // 모양 고치기: the mask opens in the 2D editor and 「움직임에 넣기」 brings it back to 06, which bakes again.
    await card.getByRole('button', { name: '모양 고치기' }).click()
    await expect(page.getByRole('banner').getByText(/움직이는 곳/)).toBeVisible()
    await shot('m41-06-mask-editor')
    await button('움직임에 넣기').click()
    await expect(card).toBeVisible()
    await expect(card.locator('.chip')).toHaveText('굽기 맞음', { timeout: 60_000 })
    // codex-b 리뷰 막힘 2: 넣은 모양은 06에서 되돌리기 한 번으로 바로 전으로 돌아갑니다.
    await card.getByRole('button', { name: '되돌리기 · 움직이는 곳 고침', exact: true }).click()
    await expect(card.getByRole('button', { name: '되돌리기 · Codex 무늬 후보를 무늬로 씀', exact: true })).toBeEnabled()
    await expect(card.locator('.chip')).toHaveText('굽기 맞음', { timeout: 60_000 })

    const confirmCard = page.locator('.confirm-card')
    const reason = confirmCard.getByRole('textbox')
    if (await reason.count()) await reason.first().fill('경계는 보고 확인함')
    await confirmCard.getByRole('button', { name: /^1판으로 확정/ }).click()
    await confirmCard.getByRole('button', { name: '게임에 보내기', exact: true }).click()
    await expect(page.locator('.asset-export')).not.toContainText('아직 안 보냄', { timeout: 60_000 })
    await expect(card).toContainText('game-workbench를 갱신해야 이 묶음을 받습니다.')

    const bundle = libraryPaths.export(lib.root, asset.meta.assetId)
    const files = (await readdir(bundle, { recursive: true })).map(String).sort()
    expect(files).toEqual(expect.arrayContaining(['tiles.png', 'lower.png', 'tileset.json', 'motion/tiles.png', 'motion/lower.png']))
    const json = JSON.parse(await readFile(join(bundle, 'tileset.json'), 'utf8'))
    expect(json.motion).toMatchObject({ version: 1, side: 'lower', cuts: 8, durations: Array(8).fill(200) })

    await setting.getByRole('button', { name: '없음', exact: true }).click()
    await setting.getByRole('button', { name: '끄기', exact: true }).click()
    await expect(page.getByRole('heading', { name: '마무리', exact: true })).toBeVisible()
    await expect(page.locator('.strip-box[title="움직임"]')).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})

async function motionFixture() {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('물 타일 움직임 시험')
  try {
    const folder = resolve(fixture.userData, '..')
    const { asset } = await riverside(fixture.library, folder)
    await mkdir(fixture.userData)
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const bin = await fakeCodex(folder)
    const launch = { ...fixture.launch, env: { ...fixture.launch.env, PATH: `${bin}:${process.env.PATH}` } }
    return { ...fixture, launch, store: new StageStore<PixelDocument>(asset, '06-tile-motion') }
  } catch (error) {
    await fixture.dispose()
    throw error
  }
}

async function configureFourCuts(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('강가 풀밭').click()
  await toStageScreen(page)
  await page.locator('.tile-motion-setting').getByRole('button', { name: '흐르는 물', exact: true }).click()
  await toStageScreen(page, '움직임')
  await button('실행').click()
  await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
  await button('받기').click()
  const card = page.locator('.tile-motion-card')
  await button('Codex에 무늬 요청').click()
  await expect(button('후보 1 쓰기')).toBeEnabled({ timeout: 30_000 })
  await button('후보 1 쓰기').click()
  await expect(card).toContainText('출처: Codex 요청')
  const right = page.getByRole('group', { name: '흐름 방향' }).getByRole('button', { name: '→', exact: true })
  const four = button('4컷')
  await right.click()
  await expect(right).toHaveAttribute('aria-pressed', 'true')
  await four.click()
  await expect(four).toHaveAttribute('aria-pressed', 'true')
  const time = page.getByRole('textbox', { name: '한 바퀴 시간' })
  await time.fill('1200')
  await time.press('Enter')
  await expect(card).toContainText('컷당 300ms')
  await expect(card.locator('.chip')).toHaveText('굽기 맞음')
  const confirm = page.locator('.confirm-card')
  const reason = confirm.getByRole('textbox')
  if (await reason.count()) await reason.first().fill('경계를 미리 보기에서 확인함')
  await confirm.getByRole('button', { name: /^1판으로 확정/ }).click()
  await expect(page.locator('.stage-title .hint')).toContainText('1판 확정')
}

test('W74 T03a · Codex 무늬와 오른쪽 흐름, 4컷, 1200ms를 확정해 다시 열기', async () => {
  test.setTimeout(120_000)
  const fixture = await motionFixture()
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await configureFourCuts(page)
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await page.getByRole('button', { name: '강가 풀밭', exact: true }).click()
    await toStageScreen(page, '움직임')
    const card = page.locator('.tile-motion-card')
    await expect(card.getByRole('button', { name: '→', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(card.getByRole('button', { name: '4컷', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(card.getByRole('textbox', { name: '한 바퀴 시간' })).toHaveValue('1200')
    await expect(card).toContainText('출처: Codex 요청')
    expect((await fixture.store.readVersion(1)).document.finish).toMatchObject({
      kind: 'tileset', motion: { cuts: 4, loopMs: 1200, direction: 'right', patternFrom: 'codex' }
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W74 T03b · 확정한 물 타일의 네 미리 보기에서 멈춘 컷과 조작 자리 유지', async () => {
  test.setTimeout(120_000)
  const fixture = await motionFixture()
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await configureFourCuts(page)
    const card = page.locator('.tile-motion-card')
    const button = (name: string) => card.getByRole('button', { name, exact: true })
    await button('멈춤').click()
    await button('컷 ▶').click()
    const cut = card.getByText(/^컷 [1-4]\/4$/)
    const selected = await cut.innerText()
    const position = async () => {
      const [next, panel] = await Promise.all([button('컷 ▶').boundingBox(), card.boundingBox()])
      if (!next || !panel) throw new Error('재생 조작 위치를 읽지 못했습니다')
      return { x: next.x - panel.x, y: next.y - panel.y }
    }
    const origin = await position()
    for (const [mode, images] of [
      ['섬', ['섬 움직임']],
      ['꺾인 강', ['꺾인 강 움직임']],
      ['움직이는 곳 겹쳐 보기', ['첫 컷 조각 시트', '움직이는 곳']],
      ['판 비교', ['확정한 움직임 1판', '지금 작업본']]
    ] as const) {
      await button(mode).click()
      await expect(button(mode)).toHaveAttribute('aria-pressed', 'true')
      await expect(card.locator('.motion-preview-picked')).toHaveText(mode === '판 비교' ? '판 비교 · 밀어 보기' : mode)
      for (const name of images) await expect(card.getByRole('img', { name, exact: true })).toBeVisible()
      await expect(cut).toHaveText(selected)
      await expect.poll(position).toEqual(origin)
    }
    await button('겹쳐 보기').click()
    await expect(card.locator('.motion-preview-picked')).toHaveText('판 비교 · 겹쳐 보기')
    await card.getByRole('slider', { name: '투명도', exact: true }).fill('30')
    await expect(card.getByRole('img', { name: '지금 작업본', exact: true })).toHaveCSS('opacity', '0.3')
    await button('느리게 · 끔').click()
    await expect(button('느리게 · 켬')).toBeVisible()
    await expect.poll(position).toEqual(origin)
    await button('느리게 · 켬').click()
    await expect(card.getByText(/이음새 위아래 .+ · 좌우/)).toBeVisible()
    await button('재생').click()
    await expect(cut).not.toHaveText(selected)
    await button('멈춤').click()
    await expect(button('재생')).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 · 새 타일의 물 움직임을 확정하고 재열어 네 미리 보기에서 멈춘 컷 유지', async () => {
  const fixture = await motionFixture()
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const settings = page.getByRole('dialog', { name: '작업 값·실행' })
    const settingsOpen = async () => {
      await button('편집').click()
      await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
    }
    await button('강가 풀밭').click()
    await expect(currentStage(page)).toBeVisible()
    if ((await currentStage(page).innerText()) !== '마무리') await openWorkspaceStage(page, '마무리')
    await settingsOpen()
    await settings.locator('.tile-motion-setting').getByRole('button', { name: '흐르는 물', exact: true }).click()
    await settings.getByRole('button', { name: '움직임 열기', exact: true }).click()
    await expect(currentStage(page)).toHaveText('움직임')
    const next = page.locator('button.ws-next')
    await expect(next).toHaveText('실행')
    await next.click()
    await expect(next).toHaveText('받기', { timeout: 60_000 })
    await next.click()
    await settingsOpen()
    const card = settings.locator('.tile-motion-card')
    const motionButton = (name: string) => card.getByRole('button', { name, exact: true })
    await motionButton('Codex에 무늬 요청').click()
    await expect(motionButton('후보 1 쓰기')).toBeEnabled({ timeout: 30_000 })
    await motionButton('후보 1 쓰기').click()
    await expect(card).toContainText('출처: Codex 요청')
    await motionButton('→').click()
    await motionButton('4컷').click()
    const time = card.getByRole('textbox', { name: '한 바퀴 시간' })
    await time.fill('1200')
    await time.press('Enter')
    await expect(card).toContainText('컷당 300ms')
    await expect(card.locator('.chip')).toHaveText('굽기 맞음')
    const reason = settings.locator('#tile-confirm-reason')
    if (await reason.count()) await reason.fill('경계를 미리 보기에서 확인함')
    await settings.getByRole('button', { name: '닫기', exact: true }).click()
    await expect(next).toHaveText(/^1판으로 확정/)
    await next.click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    expect((await fixture.store.readVersion(1)).document.finish).toMatchObject({
      kind: 'tileset', motion: { cuts: 4, loopMs: 1200, direction: 'right', patternFrom: 'codex' }
    })

    await button('라이브러리').click()
    await button('강가 풀밭').click()
    await expect(currentStage(page)).toBeVisible()
    if ((await currentStage(page).innerText()) !== '움직임') await openWorkspaceStage(page, '움직임')
    await settingsOpen()
    await expect(motionButton('→')).toHaveAttribute('aria-pressed', 'true')
    await expect(motionButton('4컷')).toHaveAttribute('aria-pressed', 'true')
    await expect(time).toHaveValue('1200')
    await motionButton('멈춤').click()
    const cut = card.getByText(/^컷 [1-4]\/4$/)
    const before = await cut.innerText()
    await motionButton('컷 ▶').click()
    await expect(cut).not.toHaveText(before)
    if (await cut.innerText() === '컷 1/4') {
      await motionButton('컷 ▶').click()
      await expect(cut).toHaveText('컷 2/4')
    }
    const selected = await cut.innerText()
    const cutNumber = Number(/^컷 ([2-4])\/4$/.exec(selected)![1])
    for (const [mode, cuts, images] of [
      ['섬', 4, ['섬 움직임']],
      ['꺾인 강', 4, ['꺾인 강 움직임']],
      ['움직이는 곳 겹쳐 보기', 1, ['첫 컷 조각 시트', '움직이는 곳']],
      ['판 비교', 4, ['확정한 움직임 1판', '지금 작업본']]
    ] as const) {
      await motionButton(mode).click()
      await expect(motionButton(mode)).toHaveAttribute('aria-pressed', 'true')
      await expect(cut).toHaveText(selected)
      for (const name of images) {
        const image = card.getByRole('img', { name, exact: true })
        await expect(image).toBeVisible()
        await expect(image).toHaveCSS('background-size', `100% ${cuts * 100}%`)
        const position = await image.evaluate((element) => parseFloat(getComputedStyle(element).backgroundPositionY))
        expect(position).toBeCloseTo(cuts === 1 ? 0 : (cutNumber - 1) * 100 / (cuts - 1))
      }
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
