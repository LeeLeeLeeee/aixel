import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { JsonValue } from '../../src/core/json'
import { createLibrary, openLibrary } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, libraryVersions, listMannequinLibrary, openLibraryDoc, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { modelPlan } from '../../src/core/methods/pixel/modelPose'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { decodePng, encodePng, pixelAt } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { drawnLayer } from '../../src/core/stages/drawnCuts'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { acceptMotion, motionPreview, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { findMotions, openMotion, readMotion } from '../../src/core/stages/motions'
import { MOTIONS_IPC, TEMPLATE_BUILD, type MotionList } from '../../src/shared/motions'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, clampValue, defaultValues, TEMPLATE_VERSION, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'
import { toStageScreen } from './stageScreen'
import { pauseIpc, writeClassicSettings } from './taskFixture'

// M11d-2 「동작 고르기」 on a quarter-view biped drawn in two directions (se, ne): pick a 동작 틀, slide 보폭, try one
// cut, then 「이 캐릭터에 만들기」 builds both directions in one press. The preview and the main buttons stay where they
// are at 900 and 1440 wide while picking, playing, an error arriving and a cut being tried. W71: the app builds the
// 기본 동작's pose pictures; the stand-in Codex draws the cuts from those pictures.
// 리뷰 고침, with a motion a person keyed (its pose review comes first): the stand-in Codex passes the first pose
// review and then is logged out, so the press stops on the second direction with the run's account and where to log
// in; after logging in and opening the app again, 「이어서 만들기」 builds only that direction. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

// Each stand-in handles a draw before looking for the pose-review command.
const drawPoseSheet = `dir="$PWD"
read_dir=""
for arg in "$@"; do
  if [ "$read_dir" = "yes" ]; then dir="$arg"; read_dir=""; fi
  if [ "$arg" = "-C" ]; then read_dir="yes"; fi
done
if [ -f "$dir/reference-02-pose.png" ]; then
  mkdir -p "$dir/out"
  cp "$dir/reference-02-pose.png" "$dir/out/candidate-1.png" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi`

test('맞는 부위가 없는 동작은 고르는 화면에서 짓기를 막고, 일부가 맞는 동작은 지을 수 있다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-motion-match-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '동작 적용 시험')
    await quarterBiped(lib, pythonPath!)
    const motion: MotionDoc = {
      kind: 'motion', name: '앞발 들기', template: 'quadruped', templateVersion: 1,
      cuts: [{ id: 'c1', label: '들기', ms: 100 }], loop: false, travel: 0, hit: null,
      keys: { c1: { ease: 'step', pose: { 'fl_l_up.raise': 45, 'fl_l_lo.bend': 90, 'fl_r_up.raise': 15 } } }
    }
    await addLibraryMotion(lib, 'front-paw', motion, true)
    await addLibraryMotion(lib, 'nod-with-paw', {
      ...motion, name: '앞발 들고 끄덕이기',
      keys: { c1: { ease: 'step', pose: { 'fl_l_up.raise': 45, 'neck.nod': 10, 'head.nod': 15 } } }
    }, true)
    await addLibraryMotion(lib, 'quadruped-nod', {
      ...motion, name: '네발 끄덕이기',
      keys: { c1: { ease: 'step', pose: { 'neck.nod': 10, 'head.nod': 15 } } }
    }, true)
    const bin = join(temp, 'bin')
    await mkdir(bin)
    const codex = join(bin, 'codex')
    const pose = JSON.stringify({ message: JSON.stringify({ ok: true, note: '끄덕이기로 읽힙니다.' }) })
    await writeFile(codex, `#!/bin/sh
${drawPoseSheet}
FAKE_PLAN='${pose}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"
`)
    await chmod(codex, 0o755)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    try {
      const page = await app.firstWindow()
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      // M42: with 06 부위 confirmed, 동작 is at hand on every stage, 04 손질 too.
      await toStageScreen(page, '손질')
      await expect(page.locator('.strip-box[title="손질"]')).toHaveAttribute('aria-current', 'step')
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const build = picker.getByRole('button', { name: '이 캐릭터에 만들기' })
      const partial = picker.getByRole('option', { name: /앞발 들고 끄덕이기/ })
      const more = picker.locator('.pick-others > summary', { hasText: '더 보기' })
      const unmatched = picker.getByRole('option', { name: /앞발 들기/ })
      const fullMatch = picker.getByRole('option', { name: /네발 끄덕이기/ })
      await expect(more).toContainText('다른 몸의 동작 3개')
      await expect(partial).toBeHidden()
      await expect(unmatched).toBeHidden()
      await expect(fullMatch).toBeHidden()
      const preview = picker.locator('.pick-main')
      const boxes = () => Promise.all([preview.boundingBox(), build.boundingBox(), more.boundingBox()])
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: 850 })
        await more.scrollIntoViewIfNeeded()
        const before = await boxes()
        await more.click()
        await expect(partial).toBeVisible()
        await expect(fullMatch).toContainText('맞음 2/2 부위')
        await expect(unmatched).toBeVisible()
        expect(await boxes()).toEqual(before)
        await more.click()
        await expect(partial).toBeHidden()
        await expect(fullMatch).toBeHidden()
        await expect(unmatched).toBeHidden()
        expect(await boxes()).toEqual(before)
      }
      await more.click()
      await unmatched.click()
      await expect.soft(unmatched).toContainText('이 몸에는 적용할 수 없음', { timeout: 1200 })
      await expect.soft(picker.locator('.pick-other-group').filter({ has: page.getByRole('option', { name: /앞발 들기/ }) })).toContainText('이 캐릭터에는 이 동작과 맞는 부위가 없습니다.', { timeout: 1200 })
      await expect.soft(build).toBeDisabled({ timeout: 1200 })
      await partial.click()
      await expect(partial).toHaveAttribute('aria-selected', 'true')
      await expect(partial).toContainText('맞음 2/3 부위')
      await expect(picker.getByLabel('만들 동작 이름')).toHaveValue('앞발 들고 끄덕이기')
      await expect(build).toBeEnabled()
      await more.click()
      await expect(more).toContainText('다른 몸의 동작 3개 · 고름')
      await expect(partial).toBeHidden()
      await expect(build).toBeEnabled()
      await build.click()
      const job = picker.locator('.pick-job').filter({ has: page.locator('strong', { hasText: /^앞발 들고 끄덕이기$/ }) })
      await expect(job).toContainText('모든 방향 완료', { timeout: 90_000 })
      await expect(job.getByRole('button', { name: /· 만들기 완료$/ })).toHaveText(['기준 방향 · 만들기 완료', '오른쪽 위 · 만들기 완료'])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W70d 32, 33: 「동작 편집기에서 열기」의 위 길은 캐릭터 동작을 지나고, 「라이브러리」는 라이브러리로 간다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w70d-keys-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '키 편집 길 시험')
    const { fit } = await quarterBiped(lib, pythonPath!)
    // 리뷰 1: a 기본 동작 whose key was changed by hand, so its key editor shows 「값으로 다시 만들기」 too.
    const template = templateById('humanoid-walk')!
    const walk = templateMotion(template, defaultValues(template), basisOf(fit))
    const [firstKey, key] = Object.entries(walk.keys)[0]
    await addLibraryMotion(lib, 'keyed-walk', { ...walk, name: '팔 든 걷기', keys: { ...walk.keys, [firstKey]: { ...key, pose: { ...key.pose, 'arm_r_up.raise': 60 } } } }, true)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const crumbs = page.locator('header.top .ed-crumb-link')
      const back = page.getByRole('button', { name: '쿼터 두발 동작으로 돌아가기', exact: true })
      const more = page.getByRole('button', { name: '더 보기', exact: true })
      const options = page.getByRole('complementary', { name: '편집 옵션' })
      const openKeys = async (): Promise<void> => {
        await picker.getByRole('button', { name: '동작 편집기에서 열기', exact: true }).click()
        await expect(page.locator('h1')).toHaveText('내 동작 · 편집기')
      }
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await openKeys()
      await expect(crumbs).toHaveText(['라이브러리', '쿼터 두발', '동작'])
      await expect(more).toHaveAttribute('aria-expanded', 'false')
      await expect(back).toBeInViewport({ ratio: 1 })
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'w70d-key-edit.png') })
      await more.click()
      const warning = options.getByText('고친 키는 판 확정 뒤 「쿼터 두발」에서 다시 만들어야 컷에 들어갑니다.', { exact: true })
      await expect(warning).toBeVisible()
      await more.click()
      await back.click()
      await expect(picker).toBeVisible()
      await openKeys()
      await crumbs.filter({ hasText: /^동작$/ }).click()
      await expect(picker).toBeVisible()
      await openKeys()
      await crumbs.filter({ hasText: '라이브러리' }).click()
      await expect(picker).toHaveCount(0)
      await expect(page.getByRole('button', { name: '쿼터 두발', exact: true })).toBeVisible()

      // At both widths, the way back is visible on entry and the remake action is reachable from 「더 보기」.
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      for (const [width, height] of [[900, 700], [1280, 800]]) {
        await page.setViewportSize({ width, height })
        await picker.getByRole('option', { name: /팔 든 걷기/ }).click()
        await openKeys()
        await expect(back).toBeInViewport({ ratio: 1 })
        await more.click()
        const remake = options.getByRole('button', { name: '값으로 다시 만들기', exact: true })
        await expect(remake).toBeInViewport({ ratio: 1 })
        if (width === 1280) {
          await remake.click()
          await expect(remake).toHaveCount(0)
        }
        await more.click()
        await back.click()
        await expect(picker).toBeVisible()
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

async function templateMotionCase(check: '전체' | '한 컷' | '두 방향' | '느린 목록') {
  test.setTimeout(1_200_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m11d2-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `m11d2-${name}.png`) })
  }
  try {
    // Stand-in Codex: a pose review says no while `refuse` exists, else yes; while `logout` exists it is logged out from
    // the second call (counted in `calls`) on, until `login` exists.
    const bin = join(temp, 'bin')
    await mkdir(bin)
    const fake = resolve('tests/fixtures/fake-cli.mjs')
    const pose = JSON.stringify({ message: JSON.stringify({ ok: true, note: '걷기로 읽힙니다.' }) })
    const no = JSON.stringify({ message: JSON.stringify({ ok: false, note: '다리가 덩어리로 보입니다.' }) })
    const calls = join(temp, 'calls')
    const login = join(temp, 'login')
    const logout = join(temp, 'logout')
    const refuse = join(temp, 'refuse')
    await writeFile(refuse, '')
    await writeFile(join(bin, 'codex'), `#!/bin/sh
${drawPoseSheet}
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then exec node "${fake}" "$@"; fi
n=$(cat "${calls}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${calls}"
if [ -f "${logout}" ] && [ $n -ge 2 ] && [ ! -f "${login}" ]; then FAKE_PLAN='${JSON.stringify({ loginRequired: true })}' exec node "${fake}" "$@"; fi
if [ -f "${refuse}" ]; then FAKE_PLAN='${no}' exec node "${fake}" "$@"; fi
FAKE_PLAN='${pose}' exec node "${fake}" "$@"
`)
    await chmod(join(bin, 'codex'), 0o755)
    const created = await createLibrary(join(temp, 'lib'), 'M11d-2 시험')
    const { assetId, fit } = await quarterBiped(created, pythonPath!)
    const lib = await openLibrary(created.root)

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const launch = async () => {
      const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      await expect(picker).toBeVisible()
      return { app, page, picker }
    }
    let { app, page, picker } = await launch()
    try {
      const button = (name: string): Locator => picker.getByRole('button', { name, exact: true })
      // 준비 상태: 모형, 05, 06, 08 부위(오른쪽 위), each in words.
      await expect(picker.getByRole('list', { name: '준비 상태' })).toContainText('부위(오른쪽 위) · 1판 확정')
      const guides = picker.getByRole('group', { name: '그린 방향마다 가이드 1배' }).locator('canvas')
      await expect(guides).toHaveCount(2)
      // 리뷰 6: the 1× guides are drawn one screen pixel per picture pixel (the canvas is 64×64).
      for (const guide of await guides.all()) expect(await guide.boundingBox()).toMatchObject({ width: 64, height: 64 })
      await expect(picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option')).toHaveText([/사람형 걷기/, /사람형 뛰기/, /사람형 대기/, /사람형 공격/])
      await expect(picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option').first()).toContainText('이 몸의 동작 · 6컷 · 0.66초')
      await shot(page, '01-picker')

      const watched = [picker.locator('.pick-main'), picker.locator('.pick-play'), picker.locator('.pick-cut-word'), button('이 컷만 만들기'), button('이 캐릭터에 만들기'), button('동작 편집기에서 열기')]
      // Places inside the 「동작 고르기」 box (pressing a button may scroll the page at 900 wide; that is not a move).
      const where = async () => {
        const frame = (await picker.boundingBox())!
        return Promise.all(watched.map(async (item) => {
          const b = await item.boundingBox()
          return b && [Math.round(b.x - frame.x), Math.round(b.y - frame.y), Math.round(b.width), Math.round(b.height)]
        }))
      }
      if (check === '한 컷') {
        const original = picker.getByRole('option', { name: /사람형 걷기/ })
        const asset = await openAsset(lib, assetId)
        const before = (await findMotions(asset)).map(({ settings }) => settings)
        await original.click()
        for (const width of [900, 1440]) {
          await page.setViewportSize({ width, height: 900 })
          const place = await where()
          for (const [group, name] of [['보폭', '넓게'], ['빠르기', '느리게'], ['컷 수', '8컷']]) {
            const chip = picker.getByRole('group', { name: group }).getByRole('button', { name, exact: true })
            await chip.click()
            await expect(chip).toHaveAttribute('aria-pressed', 'true')
            expect((await chip.boundingBox())?.height).toBe(36)
          }
          await expect(picker.locator('.pick-cut-word')).toHaveText(/컷 \d+\/8 · 115ms/)
          if (await button('재생').isVisible()) await button('재생').click()
          await expect(button('정지')).toBeVisible()
          expect(await where()).toEqual(place)
          await button('정지').click()
          while (await button('한 컷 뒤').isEnabled()) await button('한 컷 뒤').click()
          await button('한 컷 앞').click()
          if (width === 1440) await button('한 컷 앞').click()
          await button('이 컷만 만들기').click()
          const cut = width === 900 ? 2 : 3
          await expect(picker.locator('.pick-try figcaption')).toContainText(`기준 방향 컷 ${cut}`, { timeout: 180_000 })
          await expect(picker.locator('.pick-try img')).toBeVisible()
          expect(await where()).toEqual(place)
          await button('기본값으로').click()
          await expect(picker.locator('.pick-cut-word')).toHaveText(/컷 \d+\/6 · (90|120)ms/)
          await expect(original).toContainText('6컷 · 0.66초')
        }
        await page.setViewportSize({ width: 900, height: 900 })
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25))
        const zoomedPlace = await where()
        const stride = picker.getByRole('group', { name: '보폭' }).getByRole('button', { name: '넓게', exact: true })
        await stride.click()
        await expect(stride).toHaveAttribute('aria-pressed', 'true')
        expect((await stride.boundingBox())?.height).toBeGreaterThanOrEqual(36)
        expect(await where()).toEqual(zoomedPlace)
        expect((await findMotions(asset)).map(({ settings }) => settings)).toEqual(before)
        return
      }

      const skipCleanup = picker.getByRole('checkbox', { name: '자동 정리 안 함' })
      for (const width of check === '전체' ? [900, 1440] : []) {
        await page.setViewportSize({ width, height: width === 900 ? 700 : 900 })
        await picker.scrollIntoViewIfNeeded()
        const before = await where()
        expect(before.every(Boolean)).toBe(true)
        // 카드 고르기.
        await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 뛰기/ }).click()
        expect(await where()).toEqual(before)
        await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 걷기/ }).click()
        // 재생: M47, picking a card plays it at once.
        await expect(button('정지')).toBeVisible()
        await page.waitForTimeout(400)
        expect(await where()).toEqual(before)
        await button('정지').click()
        // 오류 도착: the main process refuses a name another motion has, in the status slot.
        await picker.getByLabel('만들 동작 이름', { exact: true }).fill('서기')
        await button('이 캐릭터에 만들기').click()
        await expect(picker.locator('#pick-build-why')).toContainText('같은 이름의 동작이 있습니다')
        expect(await where()).toEqual(before)
        await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')
        // 한 컷 짓기: the base direction's cut 2, built and shown as 「자세 그림 미리보기」.
        const skip = width === 1440
        await skipCleanup.setChecked(skip)
        while (await button('한 컷 뒤').isEnabled()) await button('한 컷 뒤').click()
        await button('한 컷 앞').click()
        await expect(picker.locator('.pick-cut-word')).toContainText('컷 2/')
        // W70d 34: hold the reply so a fast build still exposes its elapsed time and estimate.
        const buildingCut = await pauseIpc(app, MOTIONS_IPC.tryCut, { before: true })
        try {
          await button('이 컷만 만들기').click()
          await buildingCut.wait()
          await expect(button('이 컷만 만들기')).toBeDisabled()
          await expect(picker.locator('#pick-try-why')).toHaveText(/\d+초 · (?:30초쯤|지난번 \d+초)/)
        } finally {
          await buildingCut.resume()
        }
        const cutPreview = picker.getByRole('img', { name: '기준 방향 컷 2 자세 그림 미리보기' })
        await expect(cutPreview).toBeVisible({ timeout: 180_000 })
        await expect(cutPreview).toHaveAttribute('src', /^data:image/)
        const cleanupCount = picker.locator('.pick-try figcaption').getByText(/자동 정리 \d+칸/)
        if (skip) await expect(cleanupCount).toHaveCount(0)
        else await expect(cleanupCount).toBeVisible()
        // W70d 25, 리뷰 4: this body's walk gives checks on cut 2 (outline rows with their cells); every row says cut 2, not
        // 「1번」 of the one-cut build, and the counts beside the groups add up to the rows.
        const rows = await picker.locator('.pick-try-checks li').allTextContents()
        expect(rows.length).toBeGreaterThan(0)
        for (const line of rows) expect(line).toMatch(/^(2번:|컷 2 · )/)
        expect(rows.some((line) => /^컷 2 · .+ · 칸 \(\d+, \d+\) — /.test(line))).toBe(true)
        const counts = (await picker.locator('.pick-try-checks summary').allTextContents()).map((text) => Number(text.match(/(\d+)건$/)?.[1]))
        expect(counts.reduce((a, b) => a + b, 0)).toBe(rows.length)
        expect(await where()).toEqual(before)
        await shot(page, `02-tried-${width}`)
      }

      await skipCleanup.uncheck()

      // 리뷰 2: a name that cannot be a motion's is refused before anything is saved to the library.
      const templateMotions = async () => (await listMannequinLibrary(lib)).filter(({ kind, id }) => kind === 'motion' && id.startsWith('humanoid-walk-')).length
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('.')
      await button('이 캐릭터에 만들기').click()
      await expect(picker.locator('#pick-build-why')).toContainText('PNG 파일 이름으로 쓸 수 있는 동작 이름')
      await button('이 캐릭터에 만들기').click()
      await expect(picker.locator('#pick-build-why')).toContainText('PNG 파일 이름으로 쓸 수 있는 동작 이름')
      expect(await templateMotions()).toBe(0)
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')

      // 보폭: the preview's travel and the built cuts' travel change together.
      const travel = picker.locator('.pick-travel')
      const strideDef = templateById('humanoid-walk')!.values.find(({ id }) => id === 'stride')!
      const wide = clampValue(strideDef, strideDef.value * 1.3)
      const was = await travel.textContent()
      // M15a: 보폭 from its named steps (no slider); the chip pressed and the value in words beside it.
      const strideRow = picker.getByRole('group', { name: '보폭' })
      await strideRow.getByRole('button', { name: '넓게', exact: true }).click()
      await expect(travel).not.toHaveText(was ?? '')
      await expect(strideRow.getByRole('button', { name: '넓게', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(strideRow).toContainText(`다리 길이의 ${wide}배`)
      await button('이 캐릭터에 만들기').click()
      let job = picker.locator('.pick-job').filter({ has: page.locator('strong', { hasText: /^걷기$/ }) })
      // W71: the app builds the poses and the fake draws the cuts in both directions.
      await expect(job).toContainText('모든 방향 완료', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 만들기 완료', '오른쪽 위 · 만들기 완료'])
      await expect(job.getByRole('button', { name: '이어서 만들기' })).toHaveCount(0)
      // W70d 26: once built, the line under the button says so, not as a warning.
      await expect(picker.locator('#pick-build-why')).toContainText('「걷기」 · 만들기 완료')
      await expect(picker.locator('#pick-build-why')).not.toHaveClass(/hint-warn/)
      await expect(job).not.toContainText('자세 검토 알림 있음')
      if (check === '느린 목록') {
        const statsEvent = 'test:slow-motion-list'
        await app.evaluate(({ ipcMain }, { channel, statsEvent }) => {
          const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
          const original = handlers.get(channel)!
          let calls = 0
          let active = 0
          let peak = 0
          ipcMain.on(statsEvent, (_event, collect: (count: number) => void) => collect(peak))
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, async (...args) => {
            const first = ++calls === 1
            peak = Math.max(peak, ++active)
            try {
              if (!first) await new Promise((resolve) => setTimeout(resolve, 1800))
              const reply = await original(...args) as MotionList
              if (first) {
                const item = reply.pick!.jobs.find((entry) => entry.name === '걷기')!
                item.running = true
                item.progress = { startedAt: new Date().toISOString(), phase: '자세 그림 짓는 중(6컷)' }
              }
              return reply
            } finally {
              active--
            }
          })
        }, { channel: MOTIONS_IPC.list, statsEvent })
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        const timer = picker.locator('#pick-build-why').getByRole('timer')
        await expect(job.getByRole('button', { name: '만들기 멈추기' })).toBeEnabled()
        await expect(timer).toBeVisible()
        await expect(job).toContainText('모든 방향 완료', { timeout: 9000 })
        await expect(timer).toHaveCount(0)
        expect(await app.evaluate(({ ipcMain }, event) => {
          let peak = 0
          ipcMain.emit(event, null, (count: number) => { peak = count })
          return peak
        }, statsEvent)).toBe(1)
        return
      }
      const todos = page.getByRole('region', { name: '할 일' })
      const walkTodos = todos.getByRole('heading', { name: '걷기에서 고칠 것' })
      await expect(walkTodos).toBeVisible()
      await shot(page, '03-built')
      if (check === '전체') {
        await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 뛰기/ }).click()
        await expect(walkTodos).toBeVisible()
        await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '자세 확인으로 돌아가기', exact: true }).click()
        await toStageScreen(page, '부위')
        await page.getByRole('button', { name: '동작', exact: true }).first().click()
        await expect(todos.getByRole('heading', { name: '지어 둔 동작에서 고칠 것' })).toBeVisible()
        const walkTab = page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '걷기', exact: true })
        await expect(walkTab).toHaveAttribute('aria-pressed', 'false')
        const walkNotice = todos.getByRole('listitem').filter({
          has: page.locator('summary').filter({ hasText: /^걷기 · / }),
        }).first()
        const walkSummary = walkNotice.locator(':scope > details > summary')
        await expect(walkSummary).toBeVisible()
        await walkSummary.click()
        await walkNotice.getByRole('button', { name: '동작 열기', exact: true }).click()
        await expect(walkTab).toHaveAttribute('aria-pressed', 'true')
      }
      expect(await templateMotions()).toBe(1)
      const asset = await openAsset(lib, assetId)

      // One library motion confirmed as v1 with the template, its version and the values it was made from.
      const motions = (await findMotions(asset)).filter(({ settings }) => settings.model)
      expect(motions.map(({ settings }) => [settings.request.name, settings.dir ?? null]).sort()).toEqual([['걷기', null], ['걷기-ne', 'ne']])
      const motionId = motions[0].settings.model!.motionId
      expect(await libraryVersions(lib, 'motion', motionId)).toEqual([1])
      const saved = await readLibraryVersion(lib, 'motion', motionId, 1) as MotionDoc
      const template = templateById('humanoid-walk')!
      expect(saved.from).toMatchObject({ template: 'humanoid-walk', version: TEMPLATE_VERSION, values: { ...defaultValues(template), stride: wide } })
      // Both directions built from the plans they were started with; the base plan's travel is the longer stride's.
      for (const { stage } of motions) {
        const settings = await readMotion(stage)
        expect(await stage.hasDraft()).toBe(true)
        const draft = await stage.readDraft()
        expect(draft.origin?.inputs[0]).toEqual(settings.source)
        expect(draft.document.frames).toHaveLength(6)
      }
      const base = await readMotion(motions.find(({ settings }) => !settings.dir)!.stage)
      const setup = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!.document
      const rig = findRigLayer(setup)!
      const project = (doc: MotionDoc) => modelPlan(fit, doc, { skeleton: rig.skeleton!, parts: rig.parts }).travel
      expect(base.plan.rig!.travel).toEqual(project(saved))
      expect(project(saved)).not.toEqual(project(templateMotion(template, defaultValues(template), basisOf(fit))))

      if (check === '두 방향') return

      // A person keys the motion by hand (v2): it is no longer a 기본 동작, so its pose review comes first.
      const opened = await openLibraryDoc(lib, 'motion', motionId)
      const [firstKey, key] = Object.entries(saved.keys)[0]
      const keyed: MotionDoc = { ...saved, name: '팔 든 걷기', keys: { ...saved.keys, [firstKey]: { ...key, pose: { ...key.pose, 'arm_r_up.raise': 60 } } } }
      const edited = await actLibraryDoc(lib, 'motion', motionId, { type: 'edit', hash: opened.hash, reason: '팔 들기', document: keyed })
      await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: edited.hash })
      await rm(refuse)
      await writeFile(calls, '0')
      await writeFile(logout, '')
      await app.close()
      ;({ app, page, picker } = await launch())
      await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /팔 든 걷기/ }).click()
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('팔 든 걷기')
      await button('이 캐릭터에 만들기').click()
      job = picker.locator('.pick-job', { hasText: '팔 든 걷기' })
      // 리뷰 5: the second direction's pose review is logged out: the press stops there, says which run and account
      // stopped and where to log in, and that direction says 「멈춤」, not 「만들기 전」.
      await expect(job.locator('.pick-stop')).toContainText('오른쪽 위', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 만들기 완료', '오른쪽 위 · 멈춤'])
      await expect(job.getByLabel('실행 계정과 로그인 안내')).toHaveText('Codex · 기본 계정 · 다시 로그인 필요')
      const loginCommand = job.getByText('터미널에서 codex login을 실행하세요.', { exact: true })
      await expect(loginCommand).toBeHidden()
      await job.getByText('로그인 방법', { exact: true }).click()
      await expect(loginCommand).toBeVisible()
      await expect(job.getByRole('button', { name: '설정 열기' })).toBeVisible()
      await expect(job.getByRole('button', { name: '이어서 만들기' })).toBeVisible()
      await shot(page, '04-stopped')
      const keyedBase = async () => (await findMotions(await openAsset(lib, assetId))).find(({ settings }) => settings.request.name === '팔 든 걷기')!.stage
      const baseDraft = documentHash((await (await keyedBase()).readDraft()).document)

      // 리뷰 1: logged in, the app opened again; that press's own 「이어서 만들기」 builds only the direction that stopped.
      await writeFile(login, '')
      await app.close()
      ;({ app, page, picker } = await launch())
      job = picker.locator('.pick-job', { hasText: '팔 든 걷기' })
      await job.getByRole('button', { name: '이어서 만들기' }).click()
      await expect(job).toContainText('모든 방향 완료', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 만들기 완료', '오른쪽 위 · 만들기 완료'])
      await expect(job.getByRole('button', { name: '이어서 만들기' })).toHaveCount(0)
      await shot(page, '05-built')
      expect(documentHash((await (await keyedBase()).readDraft()).document)).toBe(baseDraft)

      // Pressing again for the same name keeps what is built and runs nothing.
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')
      await button('이 캐릭터에 만들기').click()
      // W70d 26: nothing was left to build, so the line says it is built.
      await expect(picker.locator('#pick-build-why')).toContainText('「걷기」 · 만들기 완료')
      job = picker.locator('.pick-job').filter({ has: page.locator('strong', { hasText: /^걷기$/ }) })
      await expect(job).toContainText('모든 방향 완료')
      const pick = motions.find(({ settings }) => !settings.dir)!.stage
      expect(JSON.parse(await readFile(join(pick.dir, 'pick.json'), 'utf8'))).toMatchObject({ name: '걷기', stop: null, later: [] })

      await job.getByRole('button', { name: '기준 방향 · 만들기 완료' }).click()
      await expect(page.getByRole('region', { name: '만드는 방법' })).toContainText('새로 그리기')
      await expect(page.getByRole('region', { name: '자세 검토 알림' })).toHaveCount(0)
      await shot(page, '06-drawn')

      const pickTab = page.getByRole('button', { name: '동작 더 만들기', exact: true })
      await pickTab.click()
      await picker.getByRole('option', { name: /팔 든 걷기/ }).click()
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('검토 넘긴 걷기')
      await writeFile(refuse, '')
      await button('이 캐릭터에 만들기').click()
      job = picker.locator('.pick-job', { hasText: '검토 넘긴 걷기' })
      await expect(job.locator('.pick-stop')).toContainText('자세 검토가 짓기를 거절했습니다.', { timeout: 120_000 })
      await job.getByRole('button', { name: '기준 방향 · 멈춤' }).click()
      await rm(refuse)
      const motionStatus = page.getByRole('region', { name: '동작 상태' })
      const building = await pauseIpc(app, MOTIONS_IPC.buildPastReview, { before: true })
      try {
        await motionStatus.getByRole('button', { name: '그래도 만들기', exact: true }).click()
        await building.wait()
        await expect(motionStatus.getByRole('timer')).toHaveText(/[1-9]\d*초/)
        await expect(page.getByText('실행 없음', { exact: true })).toHaveCount(0)
      } finally {
        await building.resume()
      }
      await expect(page.getByRole('list', { name: '자세 검토를 넘긴 기록' })).toBeVisible({ timeout: 60_000 })
      await pickTab.click()
      await expect(job).toContainText('모든 방향 완료', { timeout: 180_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 만들기 완료', '오른쪽 위 · 만들기 완료'])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

test('M11d-2 동작 고르기: 값 고르기, 한 컷 짓기, 두 방향을 한 번에 짓기, 화면 고정', () => templateMotionCase('전체'))
test('M01 보폭과 빠르기, 여덟 컷을 바꾸어 한 컷만 짓고 원본을 보존한다', () => templateMotionCase('한 컷'))
test('M01 두 방향을 한 번에 짓고 각 방향의 기준과 컷을 확인한다', () => templateMotionCase('두 방향'))
test('W75 동작 목록 조회가 1.5초를 넘어도 완료와 경과 시간을 갱신한다', () => templateMotionCase('느린 목록'))

test('W75 옛 기준 동작을 다시 지을 때 하는 일과 전체 시간이 이어지고 취소할 수 있다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-rebuild-progress-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '동작 진행 시험')
    const { assetId } = await quarterBiped(lib, pythonPath!)
    const userData = join(temp, 'user')
    await writeClassicSettings(userData)
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 900, height: 900 })
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      const phaseChanged = 'test:rebuild-phase'
      await app.evaluate(({ ipcMain }, { channel, stopChannel, assetId, phaseChanged }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(channel)!
        const startedAt = new Date(Date.now() - 7 * 60_000).toISOString()
        let phase = '자세 검토 중(Codex)'
        let canceled = false
        ipcMain.removeHandler(stopChannel)
        ipcMain.handle(stopChannel, (_event, target) => { if (target.assetId === assetId) canceled = true })
        ipcMain.once(phaseChanged, () => { phase = '컷 그리는 중(Codex)' })
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, async (event, target) => {
          const list = await original(event, target) as MotionList
          if (target.assetId !== assetId) return list
          return { ...list, oldBase: { names: ['기어가기', '돌기'], toBuild: ['기어가기', '돌기'], rebuild: canceled
            ? { going: false, at: new Date().toISOString(), stop: '사람이 멈춤' }
            : { going: true, at: null, stop: null, progress: { phase, startedAt, name: '기어가기' } }
          } }
        })
      }, { channel: MOTIONS_IPC.list, stopChannel: MOTIONS_IPC.stopRebuild, assetId, phaseChanged })
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const next = page.locator('.todo-next')
      const phase = next.locator('.todo-rebuild-progress > span').first()
      const timer = next.getByRole('timer')
      const stop = next.getByRole('button', { name: '만들기 취소' })
      await expect(stop).toBeEnabled()
      await expect(phase).toHaveText('자세 검토 중(Codex)')
      await expect(timer).toHaveText(/^전체 7분 \d+초$/)
      const first = await timer.innerText()
      const positions = async () => Promise.all([phase, timer, stop].map(async (item) => {
        const box = (await item.boundingBox())!
        return [box.y, box.x + box.width]
      }))
      const place = await positions()
      await app.evaluate(({ ipcMain }, event) => { ipcMain.emit(event) }, phaseChanged)
      await expect(phase).toHaveText('컷 그리는 중(Codex)')
      await expect(timer).toHaveText(/^전체 7분 \d+초$/)
      await expect(timer).not.toHaveText(first)
      const after = await positions()
      expect(after[0][0]).toBe(place[0][0])
      expect(after.slice(1)).toEqual(place.slice(1))
      await stop.click()
      await expect(stop).toHaveCount(0)
      await expect(page.getByRole('group', { name: '옛 기준 동작' })).toContainText('사람이 멈춤')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

type DrawnCheck = '받기 멈춤' | '그림 보존' | '방향' | '전환' | '일부 받기' | '일부 버리기' | '빼고 짓기' | '포함' | '취소' | '막는 검사' | '셋째 컷'

async function drawnMotionCase(check: DrawnCheck) {
  test.setTimeout(600_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w71-pick-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '컷 그리기 시험')
    const { assetId, fit } = await quarterBiped(lib, pythonPath!)
    const target = { root: lib.root, assetId }
    const options = { resourceRoot: process.cwd(), pythonPath }
    const template = templateById('humanoid-walk')!
    const { id: legacyMotionId } = await addLibraryMotion(lib, 'legacy-walk', templateMotion(template, defaultValues(template), basisOf(fit)), true)
    const legacy = await createModelMotion(target, { name: '옛 걷기', motionId: legacyMotionId, picture: 'parts' }, options)
    const prepared = await prepareMotionRun({
      target: { ...target, stageId: legacy.stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null
    }, options)
    const { document } = await runHoldMotion(prepared, join(temp, 'legacy'), {})
    await acceptMotion(prepared, document, 'legacy-run')
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, legacy.stageId)
    const previous = check === '전환' ? await stage.commitVersion('human') : undefined
    const motion = { ...target, stageId: legacy.stageId }

    const userData = join(temp, 'user')
    const bin = join(temp, 'bin')
    await mkdir(userData)
    await mkdir(bin)
    const failOnce = join(temp, 'fail-once')
    const partialOnce = join(temp, 'partial-once')
    const recolorOnce = join(temp, 'recolor-once')
    const edgeFlag = join(temp, 'edge-flag')
    if (check === '받기 멈춤') await writeFile(edgeFlag, '')
    const requests = join(temp, 'draw-requests')
    const readRequests = async () => (await readFile(requests, 'utf8').catch(() => '')).trim().split('\n')
      .filter(Boolean).map((line) => JSON.parse(line) as { cuts: { number: number; cutId: string }[] })
    if (check === '방향') await writeFile(failOnce, '')
    await writeFile(join(bin, 'codex'), `#!/bin/sh
${drawPoseSheet.replace('  mkdir -p "$dir/out"', `  tr -d '\\n' < "$dir/motion.json" >> "${requests}"
  printf '\\n' >> "${requests}"
  if [ -f "${failOnce}" ]; then
    rm "${failOnce}"
    sleep 3
    echo 'W71 첫 컷 그리기 실패' >&2
    exit 1
  fi
  mkdir -p "$dir/out"`).replace('  echo \'{"type":"turn.completed"}\'', `  if [ -f "${recolorOnce}" ]; then
    rm "${recolorOnce}"
    "${pythonPath}" - "$dir/out/candidate-1.png" <<'PY' || exit 1
import sys
from PIL import Image

image = Image.open(sys.argv[1]).convert("RGBA")
first, second = sorted({pixel for pixel in image.getdata() if pixel[3]})[:2]
image.putdata([second if pixel == first else first if pixel == second else pixel for pixel in image.getdata()])
image.save(sys.argv[1])
PY
  fi
  if [ -f "${edgeFlag}" ]; then
    "${pythonPath}" - "$dir" <<'PYEDGE' || exit 1
import json
import sys
from pathlib import Path
from PIL import Image

folder = Path(sys.argv[1])
candidate = folder / "out" / "candidate-1.png"
spec = json.loads((folder / "motion.json").read_text())
size = spec["size"]
sheet = Image.open(candidate).convert("RGBA")
side = sheet.width // size
padded = Image.new("RGBA", (2 * sheet.width, 2 * sheet.height))
for i in range(len(spec["cuts"])):
    x, y = i % size * side, i // size * side
    cell = sheet.crop((x, y, x + side, y + side))
    padded.paste(cell, (2 * x + side // 2, 2 * y + side // 2))
# A stroke across the first cell is wider than the canvas at the other cuts' scale.
middle = side - spec["zoom"]
padded.paste((40, 40, 40, 255), (0, middle, 2 * side, middle + 2 * spec["zoom"]))
padded.save(candidate)
PYEDGE
  fi
  if [ -f "${partialOnce}" ]; then
    rm "${partialOnce}"
    "${pythonPath}" - "$dir" <<'PY' || exit 1
import json
import sys
from pathlib import Path
from PIL import Image

folder = Path(sys.argv[1])
size = json.loads((folder / "motion.json").read_text())["size"]
candidate = folder / "out" / "candidate-1.png"
sheet = Image.open(candidate).convert("RGBA")
first = sheet.crop((0, 0, round(sheet.width / size), round(sheet.height / size)))
partial = Image.new("RGBA", sheet.size)
partial.paste(first, (0, 0))
partial.save(candidate)
PY
  fi
  echo '{"type":"turn.completed"}'`)}
echo '기본 동작에는 자세 검토 요청이 없습니다' >&2
exit 1
`)
    await chmod(join(bin, 'codex'), 0o755)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH}` }
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const tabs = page.getByRole('navigation', { name: '동작 목록' })
      if (check === '방향' || check === '받기 멈춤') {
        const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
        await picker.getByRole('option', { name: /사람형 걷기/ }).click()
        await picker.getByLabel('만들 동작 이름', { exact: true }).fill('새 걷기')
        await picker.getByRole('button', { name: '이 캐릭터에 만들기' }).click()
        const job = picker.locator('.pick-job').filter({ has: page.locator('strong', { hasText: /^새 걷기$/ }) })
        if (check === '받기 멈춤') {
          await expect(job.locator('.pick-stop')).toContainText('결과를 비교', { timeout: 120_000 })
          expect((await readRequests()).length).toBe(1)
          const { stage: built } = (await findMotions(await openAsset(lib, assetId))).find(({ settings }) => settings.request.name === '새 걷기')!
          const before = await built.readDraft()
          expect(Object.keys(drawnLayer(before.document)?.cels ?? {})).toEqual([])
          await tabs.getByRole('button', { name: /^새 걷기(?: |$)/ }).first().click()
          const result = page.locator('section.motion-result')
          await expect(result).toContainText('받은 시트에서 그림이 칸 가장자리에 닿았습니다')
          await expect(result.getByLabel('받기 전에 확인할 곳')).toContainText(/[1-9]\d*칸이 캔버스 밖으로 잘립니다/)
          await expect(result.getByRole('button', { name: '밀어 보기' })).toBeVisible()
          const poses = {
            ...before.document,
            layers: before.document.layers.filter((layer) => layer.kind === 'rig-part').map((layer) => ({ ...layer, visible: true }))
          }
          await expect(result.locator('.pic img').first()).toHaveAttribute('src', await motionPreview(poses, { blobs: built.asset.blobs }))
          await result.getByRole('button', { name: '겹쳐 보기' }).click()
          await expect(result.getByRole('slider', { name: '위 그림' })).toBeVisible()
          if (process.env.AIXEL_E2E_SHOTS) {
            await result.scrollIntoViewIfNeeded()
            await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'w75-receive-waiting.png') })
          }
          await result.getByRole('button', { name: '버리기' }).click()
          await expect(result).toHaveCount(0)
          expect(documentHash((await built.readDraft()).document)).toBe(documentHash(before.document))

          await tabs.getByRole('button', { name: '동작 더 만들기' }).click()
          await job.getByRole('button', { name: '이어서 만들기' }).click()
          await expect(job.locator('.pick-stop')).toContainText('결과를 비교', { timeout: 120_000 })
          await tabs.getByRole('button', { name: /^새 걷기(?: |$)/ }).first().click()
          await result.getByRole('button', { name: '받기', exact: true }).click()
          await expect(result).toHaveCount(0)
          const accepted = (await built.readDraft()).document
          const cels = Object.values(drawnLayer(accepted)?.cels ?? {})
          expect(cels).toHaveLength(6)
          for (const cel of cels) {
            expect(cel).toMatchObject({ x: 0, y: 0 })
            expect(decodePng(await built.asset.blobs.get(cel.image))).toMatchObject({ width: accepted.width, height: accepted.height })
          }
          return
        }
        await expect(job.getByRole('button', { name: /기준 방향 · 컷 그리는 중/ })).toBeVisible({ timeout: 120_000 })
        await expect(job.locator('.pick-stop')).toContainText('컷 그리기 멈춤', { timeout: 120_000 })
        await expect(job.getByRole('button', { name: '기준 방향 · 자세 그림만 만듦' })).toBeVisible()
        await expect(job).toContainText('오른쪽 위 · 만들기 전')
        await job.getByRole('button', { name: '이어서 만들기' }).click()
        await expect(job).toContainText('모든 방향 완료', { timeout: 180_000 })

        await tabs.getByRole('button', { name: /^새 걷기(?: |$)/ }).first().click()
        const directions = tabs.getByRole('group', { name: '방향' })
        await expect(directions.getByRole('button', { name: /^기준 방향/ })).toHaveAttribute('aria-current', 'page')
        const upperRight = directions.getByRole('button', { name: /^오른쪽 위/ })
        await upperRight.click()
        await expect(upperRight).toHaveAttribute('aria-current', 'page')
        const buildMore = tabs.getByRole('button', { name: '동작 더 만들기' })
        await buildMore.click()
        await expect(buildMore).toHaveAttribute('aria-expanded', 'true')
        await buildMore.click()
        await expect(upperRight).toHaveAttribute('aria-current', 'page')
        const scopes = (await readRequests()).map(({ cuts }) => cuts.map(({ number }) => number))
        expect(scopes).toEqual(Array.from({ length: 3 }, () => [1, 2, 3, 4, 5, 6]))
        await directions.getByRole('button', { name: /^기준 방향/ }).click()
        await expect(page.getByRole('region', { name: '동작 미리보기' }).getByRole('button', { name: /컷 [1-6] 보기/ })).toHaveCount(6)
        await upperRight.click()
        await expect(upperRight).toHaveAttribute('aria-current', 'page')
        return
      }
      await tabs.getByRole('button', { name: /^옛 걷기(?: |$)/ }).first().click()
      const method = page.getByRole('region', { name: '만드는 방법' })
      await expect(method).toContainText('부위 돌려 붙이기')
      await method.getByRole('button', { name: '새로 그리기로 바꾸기' }).click()
      await expect(method).toContainText('새로 그리기')
      await expect(page.getByRole('button', { name: '동작 확정' })).toBeDisabled()
      await expect(page.getByRole('button', { name: /에게 검토 요청/ })).toBeDisabled()
      await expect(page.locator('#motion-confirm-why')).toContainText(/안 그[린림렸]/)
      await method.getByRole('button', { name: /남은 컷 모두 다시 그리기/ }).click()
      await method.getByRole('button', { name: /^보내기 · [1-9]/ }).click()
      const result = page.locator('section.motion-card').filter({ has: page.getByRole('heading', { name: '동작 결과', exact: true }) })
      const accept = result.getByRole('button', { name: '받기', exact: true })
      await expect(accept).toBeEnabled({ timeout: 120_000 })
      // W74f: where the comparison and its buttons sit in the card, and the size of the picture compared.
      const compared = async () => {
        await expect(result.locator('.pic img').last()).toHaveJSProperty('complete', true)
        return result.evaluate((el) => {
          const card = el.getBoundingClientRect()
          const imgs = el.querySelectorAll<HTMLImageElement>('.pic img')
          const img = imgs[imgs.length - 1]
          return {
            places: [el.querySelector('.pic')!, ...Array.from(el.querySelectorAll('button'))].map((item) => {
              const r = item.getBoundingClientRect()
              return [r.x - card.x, r.y - card.y, r.width, r.height]
            }),
            size: [img.naturalWidth, img.naturalHeight]
          }
        })
      }
      const whole = await compared()
      await accept.click()
      await expect(result).toHaveCount(0, { timeout: 20_000 })
      await expect(method).toContainText('아직 안 그림 0컷')
      const reopen = async (): Promise<void> => {
        await tabs.getByRole('button', { name: '동작 더 만들기' }).click()
        await tabs.getByRole('button', { name: /^옛 걷기(?: |$)/ }).first().click()
      }
      const preview = page.getByRole('region', { name: '동작 미리보기' })
      const retry = method.getByRole('button', { name: '이어서 만들기', exact: true })
      const remaining = method.getByRole('button', { name: /남은 컷 모두 다시 그리기/ })
      const drawAll = async (count: number): Promise<void> => {
        await method.getByRole('button', { name: '모든 컷 다시 그리기', exact: true }).click()
        await method.getByRole('button', { name: `보내기 · ${count}컷` }).click()
        await expect(accept).toBeEnabled({ timeout: 120_000 })
        await accept.click()
        await expect(result).toHaveCount(0)
      }
      const confirmed = await stage.commitVersion('human')
      const framesAtConfirm = (await openMotion(motion)).frames
      const selectCut = async (id: string): Promise<void> => {
        const n = framesAtConfirm.findIndex((frame) => frame.id === id) + 1
        await preview.getByRole('button', { name: `컷 ${n} 보기`, exact: true }).click()
      }
      const restoreCut = async (id: string): Promise<void> => {
        await selectCut(id)
        const before = drawnLayer((await stage.readDraft()).document)?.cels[id]
        const expected = drawnLayer(confirmed.document)?.cels[id]
        expect(before).not.toEqual(expected)
        await preview.getByRole('button', { name: '이 컷 되돌리기' }).click()
        await expect(preview.getByRole('status')).toHaveText('이 컷을 되돌렸습니다.')
        expect(drawnLayer((await stage.readDraft()).document)?.cels[id]).toEqual(expected)
      }
      const paintCut = async (id: string): Promise<void> => {
        const { document: draft } = await stage.readDraft()
        const layer = draft.layers.find((item) => item.kind === 'pixel' && item.name === '그린 컷')
        if (layer?.kind !== 'pixel') throw new Error('그린 컷 레이어가 없습니다')
        const cel = layer.cels[id]
        const image = decodePng(await asset.blobs.get(cel.image))
        const first = image.data.findIndex((alpha, index) => index % 4 === 3 && alpha > 0)
        expect(first).toBeGreaterThanOrEqual(0)
        const x = Math.floor(first / 4) % image.width
        const y = Math.floor(first / 4 / image.width)
        const change: CellsChange = {
          type: 'cells', layerId: layer.id, frameId: id,
          cells: [{ x: x + cel.x, y: y + cel.y, before: pixelAt(image, x, y), after: null }]
        }
        await stage.saveEdit({ author: 'human', reason: '시험에서 칠한 칸', baseHash: documentHash(draft), changes: [change] })
      }
      const cels = async () => drawnLayer((await stage.readDraft()).document)!.cels
      if (check === '그림 보존') {
        const editedIndex = framesAtConfirm.findIndex(({ drawn }) => drawn?.state === 'drawn')
        expect(editedIndex).toBeGreaterThanOrEqual(0)
        const cut = framesAtConfirm[editedIndex]
        await paintCut(cut.id)
        const painted = (await cels())[cut.id]
        const opened = await openLibraryDoc(lib, 'motion', legacyMotionId)
        const saved = await readLibraryVersion(lib, 'motion', legacyMotionId, 1) as MotionDoc
        const next: MotionDoc = { ...saved, keys: { ...saved.keys, [cut.id]: {
          ...saved.keys[cut.id], ease: saved.keys[cut.id]?.ease ?? 'linear',
          pose: { ...saved.keys[cut.id]?.pose, 'arm_r_up.raise': 25 }
        } } }
        const edited = await actLibraryDoc(lib, 'motion', legacyMotionId, {
          type: 'edit', hash: opened.hash, reason: '손질한 컷의 자세 바꾸기', document: next
        })
        const changed = await actLibraryDoc(lib, 'motion', legacyMotionId, { type: 'confirm', hash: edited.hash })
        await reopen()
        const update = page.getByRole('group', { name: '내 동작의 새 판' })
        await update.getByRole('button', { name: '새 판 받기', exact: true }).click()
        await expect(update.getByRole('radio', { name: '지금 자세 유지' })).toBeChecked({ timeout: 120_000 })
        await update.getByRole('radio', { name: '새 판의 자세 받기' }).check()
        await update.getByRole('button', { name: '고른 대로 새 판 받기' }).click()
        await expect(update).toBeHidden({ timeout: 120_000 })
        const afterPose = await openMotion({ ...target, stageId: legacy.stageId })
        expect(afterPose.frames.find(({ id }) => id === cut.id)?.drawn).toMatchObject({ handEdited: true, poseChanged: true })

        expect((await cels())[cut.id]).toEqual(painted)

        const { [cut.id]: _removed, ...keys } = next.keys
        const removed = await actLibraryDoc(lib, 'motion', legacyMotionId, {
          type: 'edit', hash: changed.hash, reason: '손질한 컷 빼기',
          document: { ...next, cuts: next.cuts.filter(({ id }) => id !== cut.id), keys }
        })
        await actLibraryDoc(lib, 'motion', legacyMotionId, { type: 'confirm', hash: removed.hash })
        await reopen()
        await update.getByRole('button', { name: '새 판 받기', exact: true }).click()
        const keep = update.getByRole('radio', { name: '그림 남기기' })
        const remove = update.getByRole('radio', { name: '그림도 함께 지우기' })
        await expect(keep).toBeChecked({ timeout: 120_000 })
        await remove.check()
        await expect(remove).toBeChecked()
        await keep.check()
        await update.getByRole('button', { name: '고른 대로 새 판 받기' }).click()
        await expect(update).toBeHidden({ timeout: 120_000 })
        const { document: after } = await stage.readDraft()
        expect(after.frames.map(({ id }) => id)).not.toContain(cut.id)
        expect(after.layers.find(({ id }) => id === `removed-cut-${cut.id}`)).toMatchObject({ kind: 'reference', visible: false })
        return
      }
      const scope = async () => (await readRequests()).at(-1)?.cuts.map(({ number }) => number)
      if (check === '전환') {
        expect(await scope()).toEqual([1, 2, 3, 4, 5, 6])
        const pictures = Object.values(await cels())
        expect(pictures).toHaveLength(6)
        for (const cel of pictures) {
          const { data } = decodePng(await asset.blobs.get(cel.image))
          expect(data.some((value, i) => i % 4 === 3 && value > 0)).toBe(true)
        }
        expect(documentHash((await stage.readVersion(previous!.version)).document)).toBe(documentHash(previous!.document))
        return
      }
      if (check === '셋째 컷') {
        const before = await cels()
        await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
        await expect(page.getByRole('button', { name: '동작으로 돌아가기', exact: true })).toBeVisible()
        await page.getByRole('checkbox', { name: '컷 3 고르기', exact: true }).check()
        await page.getByRole('button', { name: '고른 컷만 다시 요청', exact: true }).click()
        const confirm = page.getByRole('region', { name: '다시 그리기 확인' })
        await expect(confirm).toContainText('고른 컷 3')
        await confirm.getByRole('button', { name: '보내기 · 1컷' }).click()
        await expect(accept).toBeEnabled({ timeout: 120_000 })
        await accept.click()
        await expect(result).toHaveCount(0, { timeout: 20_000 })
        expect(await scope()).toEqual([3])
        expect(await readRequests()).toHaveLength(2)
        const after = await cels()
        for (const [i, { id }] of framesAtConfirm.entries()) if (i !== 2) expect(after[id]).toEqual(before[id])
        return
      }
      if (check === '빼고 짓기' || check === '포함' || check === '취소') {
        const id = framesAtConfirm[0].id
        await paintCut(id)
        await reopen()
        const before = await cels()
        await expect(method).toContainText('손질함 1컷')
        if (check === '포함') {
          await selectCut(id)
          await preview.getByRole('button', { name: '이 컷 다시 그리기' }).click()
          const confirm = page.getByRole('region', { name: '다시 그리기 확인' })
          await expect(confirm.getByRole('button', { name: '보내기 · 0컷' })).toBeDisabled()
          await confirm.getByRole('button', { name: '다른 컷도 넣기' }).click()
          await confirm.getByRole('checkbox', { name: '손질한 컷도 다시 그리기' }).check()
          await confirm.getByRole('button', { name: '보내기 · 1컷' }).click()
        } else {
          await method.getByRole('button', { name: '모든 컷 다시 그리기', exact: true }).click()
          const confirm = method.getByRole('region', { name: '여러 컷 다시 그리기 확인' })
          await expect(confirm.getByRole('button', { name: '보내기 · 5컷' })).toBeEnabled()
          if (check === '취소') {
            await confirm.getByRole('button', { name: '그만두기' }).click()
            await expect(confirm).toHaveCount(0)
            expect(await readRequests()).toHaveLength(1)
            expect(await cels()).toEqual(before)
            return
          }
          await confirm.getByRole('button', { name: '보내기 · 5컷' }).click()
        }
        await expect(accept).toBeEnabled({ timeout: 120_000 })
        await accept.click()
        await expect(result).toHaveCount(0, { timeout: 20_000 })
        expect(await readRequests()).toHaveLength(2)
        expect(await scope()).toEqual(check === '포함' ? [1] : [2, 3, 4, 5, 6])
        if (check === '포함') expect((await cels())[id]).not.toEqual(before[id])
        else expect((await cels())[id]).toEqual(before[id])
        return
      }
      const inspectBlank = async (cutId: string) => {
        const checkCard = page.getByRole('region', { name: '동작 검사' })
        const { document: beforeBlank } = await stage.readDraft()
        const blank = structuredClone(beforeBlank)
        const blankIndex = blank.frames.findIndex(({ id }) => id === cutId)
        const { width, height } = blank
        drawnLayer(blank)!.cels[cutId].image = await asset.blobs.put(encodePng({ width, height, data: new Uint8Array(width * height * 4) }), 'png')
        await stage.saveEdit({ author: 'human', reason: '시험에서 몸 그림 지우기', baseHash: documentHash(beforeBlank), changes: [
          { type: 'value', path: ['layers'], before: beforeBlank.layers as unknown as JsonValue, after: blank.layers as unknown as JsonValue }
        ] })
        await reopen()
        const beforeCheck = await stage.readDraft()
        await expect(checkCard.getByText('고른 곳 확대', { exact: true })).toBeVisible()
        const blankIssue = checkCard.getByText(`${blankIndex + 1}번: 계획에는 몸이 있지만 지은 그림이 비어 있습니다`, { exact: true })
        await expect(blankIssue).toHaveCount(0)
        await checkCard.getByRole('button', { name: '다시 검사', exact: true }).click()
        await expect(blankIssue).toHaveCount(1, { timeout: 30_000 })
        await blankIssue.locator('xpath=ancestor::details[1]').locator('summary').click()
        await expect(blankIssue).toBeVisible()
        expect(await stage.readDraft()).toEqual(beforeCheck)
      }
      if (check === '막는 검사') {
        const cutId = framesAtConfirm[1].id
        await inspectBlank(cutId)
        const confirm = page.getByRole('button', { name: '동작 확정', exact: true })
        await expect(confirm).toBeDisabled()
        await selectCut(cutId)
        await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
        await expect(page.getByRole('button', { name: '동작으로 돌아가기', exact: true })).toBeVisible()
        return
      }
      const drawnAtConfirm = framesAtConfirm.filter(({ drawn }) => drawn?.state === 'drawn')
      await writeFile(recolorOnce, '')
      await drawAll(drawnAtConfirm.length)
      const restored = drawnAtConfirm[0].id
      await restoreCut(restored)
      await expect(retry).toHaveCount(0)

      // A partial redraw keeps the previous pictures of the empty cells, even after another cut is redrawn.
      await writeFile(partialOnce, '')
      const startPartial = await cels()
      if (check === '일부 받기' || check === '일부 버리기') {
        await writeFile(recolorOnce, '')
        await method.getByRole('button', { name: '모든 컷 다시 그리기', exact: true }).click()
        await method.getByRole('button', { name: '보내기 · 6컷' }).click()
        await expect(accept).toBeEnabled({ timeout: 120_000 })
        await expect(result).toContainText(/새로 받은 컷 1번.*비어 온 컷.*지금 상태 유지/)
        expect((await compared()).places).toEqual(whole.places)
        expect((await accept.boundingBox())?.height).toBe(36)
        if (check === '일부 버리기') {
          await result.getByRole('button', { name: '버리기' }).click()
          await expect(result).toHaveCount(0)
          expect(await cels()).toEqual(startPartial)
          return
        }
        await accept.click()
        await expect(result).toHaveCount(0)
        const after = await cels()
        for (const [i, { id }] of framesAtConfirm.entries()) {
          if (i === 0) expect(after[id]).not.toEqual(startPartial[id])
          else expect(after[id]).toEqual(startPartial[id])
        }
        await expect(remaining).toHaveText('남은 컷 모두 다시 그리기 · 5컷')
        await restoreCut(framesAtConfirm[1].id)
        await expect(remaining).toHaveText('남은 컷 모두 다시 그리기 · 4컷')
        return
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

test('M05 옛 동작 새 판은 손질 그림을 보존하고 빠진 컷을 참조로 남긴다', () => drawnMotionCase('그림 보존'))
test('M03 첫 방향 실패 뒤 그 방향부터 이어 짓고 방향을 왕복한다', () => drawnMotionCase('방향'))
for (const action of ['빼고 짓기', '포함', '취소'] as const) {
  test(`M04a 손질 컷 다시 그리기 확인에서 ${action}의 요청 범위를 검증한다`, () => drawnMotionCase(action))
}
test('M04b 미완성 확정을 막고 여섯 컷을 그려 받아도 옛 판을 보존한다', () => drawnMotionCase('전환'))
for (const action of ['일부 받기', '일부 버리기'] as const) {
  test(`M05 ${action} 후 새 그림과 유지한 그림을 저장 파일에서 대조한다`, () => drawnMotionCase(action))
}
test('M07 빈 컷을 다시 검사하면 확정이 막히고 편집기로 갈 수 있다', () => drawnMotionCase('막는 검사'))
test('M09 편집기에서 고른 셋째 컷만 다시 요청한다', () => drawnMotionCase('셋째 컷'))

test('W75 첫 그림이 잘리면 자세 그림과 비교하고 받기와 버리기를 고를 수 있다', () => drawnMotionCase('받기 멈춤'))
