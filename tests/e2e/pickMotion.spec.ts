import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, openLibrary } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, libraryVersions, listMannequinLibrary, openLibraryDoc, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { modelPlan } from '../../src/core/methods/pixel/modelPose'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { documentHash, StageStore } from '../../src/core/stage'
import { findMotions, readMotion } from '../../src/core/stages/motions'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, clampValue, defaultValues, TEMPLATE_VERSION, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'

// M11d-2 「동작 고르기」 on a quarter-view biped drawn in two directions (se, ne): pick a 동작 틀, slide 보폭, try one
// cut, then 「이 캐릭터에 짓기」 builds both directions in one press. The preview and the main buttons stay where they
// are at 900 and 1440 wide while picking, playing, an error arriving and a cut being tried. W56a: the 기본 동작 is
// built by the app in both directions without waiting on Codex; the stand-in Codex's 「no」 after it is only a note.
// 리뷰 고침, with a motion a person keyed (its pose review comes first): the stand-in Codex passes the first pose
// review and then is logged out, so the press stops on the second direction with the run's account and where to log
// in; after logging in and opening the app again, 「이어서 짓기」 builds only that direction. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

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
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      // M42: with 06 부위 confirmed, 동작 is at hand on every stage, 04 손질 too.
      await page.locator('.strip-box[title="손질"]').click()
      await expect(page.locator('.strip-box[title="손질"]')).toHaveAttribute('aria-current', 'step')
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const build = picker.getByRole('button', { name: '이 캐릭터에 짓기' })
      const partial = picker.getByRole('option', { name: /앞발 들고 끄덕이기/ })
      await partial.click()
      await expect(partial).toContainText('맞음 2/3 부위')
      await expect(build).toBeEnabled()
      // W65b: motions that do not fit this body are folded under 「다른 몸의 동작」, the reason said once above them.
      await picker.locator('.pick-others > summary').click()
      const unmatched = picker.getByRole('option', { name: /앞발 들기/ })
      await unmatched.click()
      await expect.soft(unmatched).toContainText('이 몸에는 적용할 수 없음', { timeout: 1200 })
      await expect.soft(picker.locator('.pick-other-group').filter({ has: page.getByRole('option', { name: /앞발 들기/ }) })).toContainText('이 캐릭터에는 이 동작과 맞는 부위가 없습니다.', { timeout: 1200 })
      await expect.soft(build).toBeDisabled({ timeout: 1200 })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W70d 32, 33: 「키 편집으로 열기」의 위 길은 캐릭터 동작을 지나고, 「라이브러리」는 라이브러리로 간다', async () => {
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
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const crumbs = page.locator('header.top .ed-crumb-link')
      const openKeys = async (): Promise<void> => {
        await picker.getByRole('button', { name: '키 편집으로 열기', exact: true }).click()
        await expect(page.locator('h1')).toHaveText('내 동작 · 편집기')
      }
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await openKeys()
      await expect(crumbs).toHaveText(['라이브러리', '쿼터 두발', '동작'])
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'w70d-key-edit.png') })
      await expect(page.locator('.pm-from')).toHaveText('쿼터 두발의 동작 고르기에서 연 동작입니다. 고친 키는 「판 확정」 뒤 쿼터 두발에서 이 동작을 골라 다시 지어야 컷에 들어갑니다.')
      await page.getByRole('button', { name: '쿼터 두발 동작으로 돌아가기', exact: true }).click()
      await expect(picker).toBeVisible()
      await openKeys()
      await crumbs.filter({ hasText: /^동작$/ }).click()
      await expect(picker).toBeVisible()
      await openKeys()
      await crumbs.filter({ hasText: '라이브러리' }).click()
      await expect(picker).toHaveCount(0)
      await expect(page.getByRole('button', { name: '쿼터 두발', exact: true })).toBeVisible()

      // 리뷰 1: at the narrowest window (900) and at 1280, 「동작으로 돌아가기」 and 「값으로 다시 만들기」 are reached with
      // the mouse wheel alone and are the element under the pointer when pressed.
      const side = page.locator('.pm-guide-side')
      const reach = async (name: string): Promise<{ x: number; y: number }> => {
        const target = side.getByRole('button', { name, exact: true })
        for (let i = 0; i < 12; i++) {
          const b = await target.boundingBox()
          const s = await side.boundingBox()
          if (!b || !s) break
          if (b.y >= s.y && b.y + b.height <= s.y + s.height) break
          await side.hover()
          await page.mouse.wheel(0, b.y < s.y ? -60 : 60)
          await page.waitForTimeout(50)
        }
        const b = (await target.boundingBox())!
        const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
        if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `w70d-reach-${page.viewportSize()?.width}-${name}.png`) })
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent ?? '', at)).toBe(name)
        return at
      }
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      for (const [width, height] of [[900, 700], [1280, 800]]) {
        await page.setViewportSize({ width, height })
        await picker.getByRole('option', { name: /팔 든 걷기/ }).click()
        await openKeys()
        await expect(side.getByRole('button', { name: '값으로 다시 만들기', exact: true })).toHaveCount(1)
        const remake = await reach('값으로 다시 만들기')
        if (width === 1280) {
          await page.mouse.click(remake.x, remake.y)
          await expect(side.getByRole('button', { name: '값으로 다시 만들기', exact: true })).toHaveCount(0)
        }
        const back = await reach('쿼터 두발 동작으로 돌아가기')
        await page.mouse.click(back.x, back.y)
        await expect(picker).toBeVisible()
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('M11d-2 동작 고르기: 값 고르기, 한 컷 짓기, 두 방향을 한 번에 짓기, 화면 고정', async () => {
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
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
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

      const watched = [picker.locator('.pick-main'), picker.locator('.pick-play'), picker.locator('.pick-cut-word'), button('이 컷만 지어 보기'), button('이 캐릭터에 짓기'), button('키 편집으로 열기')]
      // Places inside the 「동작 고르기」 box (pressing a button may scroll the page at 900 wide; that is not a move).
      const where = async () => {
        const frame = (await picker.boundingBox())!
        return Promise.all(watched.map(async (item) => {
          const b = await item.boundingBox()
          return b && [Math.round(b.x - frame.x), Math.round(b.y - frame.y), Math.round(b.width), Math.round(b.height)]
        }))
      }
      const skipCleanup = picker.getByRole('checkbox', { name: '자동 정리 안 함' })
      for (const width of [900, 1440]) {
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
        await button('이 캐릭터에 짓기').click()
        await expect(picker.locator('#pick-build-why')).toContainText('같은 이름의 동작이 있습니다')
        expect(await where()).toEqual(before)
        await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')
        // 한 컷 짓기: the base direction's cut 2, built and shown as 「짓기 전 미리보기」.
        const skip = width === 1440
        await skipCleanup.setChecked(skip)
        while (await button('한 컷 뒤').isEnabled()) await button('한 컷 뒤').click()
        await button('한 컷 앞').click()
        await expect(picker.locator('.pick-cut-word')).toContainText('컷 2/')
        await button('이 컷만 지어 보기').click()
        // W70d 34: while the cut is built, the seconds gone by and about how long it takes.
        await expect(picker.locator('#pick-try-why')).toContainText('초 지남')
        const caption = skip ? '짓기 전 미리보기 · 기준 방향 컷 2' : /^짓기 전 미리보기 · 기준 방향 컷 2 · 자동 정리 \d+칸$/
        await expect(picker.locator('.pick-try figcaption')).toHaveText(caption, { timeout: 180_000 })
        await expect(picker.locator('.pick-try img')).toBeVisible()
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
      await button('이 캐릭터에 짓기').click()
      await expect(picker.locator('#pick-build-why')).toContainText('PNG 파일 이름으로 쓸 수 있는 동작 이름')
      await button('이 캐릭터에 짓기').click()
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
      await button('이 캐릭터에 짓기').click()
      let job = picker.locator('.pick-job').filter({ has: page.locator('strong', { hasText: /^걷기$/ }) })
      // W56a: a 기본 동작 is built by the app at once in both directions (no pose review before it). The stand-in
      // Codex says no afterwards: only a note beside 「지음」, the press does not stop.
      await expect(job).toContainText('모든 방향 지음', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 지음', '오른쪽 위 · 지음'])
      await expect(job.getByRole('button', { name: '이어서 짓기' })).toHaveCount(0)
      // W70d 26: once built, the line under the button says so, not as a warning.
      await expect(picker.locator('#pick-build-why')).toContainText('「걷기」를 다 지었습니다')
      await expect(picker.locator('#pick-build-why')).not.toHaveClass(/hint-warn/)
      for (const row of await job.locator('li').all()) await expect(row).toContainText('자세 검토 알림 있음', { timeout: 300_000 })
      const walkTodos = page.getByRole('region', { name: '할 일' }).getByRole('heading', { name: '걷기에서 고칠 것' })
      await expect(walkTodos).toBeVisible()
      await shot(page, '03-built-noted')
      await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 뛰기/ }).click()
      await expect.soft(walkTodos).toBeVisible({ timeout: 2000 })
      await page.getByRole('button', { name: '단계 화면으로', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await expect.soft(walkTodos).toBeVisible({ timeout: 2000 })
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
        expect((await stage.readDraft()).origin?.inputs[0]).toEqual(settings.source)
      }
      const base = await readMotion(motions.find(({ settings }) => !settings.dir)!.stage)
      const setup = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!.document
      const rig = findRigLayer(setup)!
      const project = (doc: MotionDoc) => modelPlan(fit, doc, { skeleton: rig.skeleton!, parts: rig.parts }).travel
      expect(base.plan.rig!.travel).toEqual(project(saved))
      expect(project(saved)).not.toEqual(project(templateMotion(template, defaultValues(template), basisOf(fit))))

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
      await button('이 캐릭터에 짓기').click()
      job = picker.locator('.pick-job', { hasText: '팔 든 걷기' })
      // 리뷰 5: the second direction's pose review is logged out: the press stops there, says which run and account
      // stopped and where to log in, and that direction says 「멈춤」, not 「짓기 전」.
      await expect(job.locator('.pick-stop')).toContainText('오른쪽 위', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 지음', '오른쪽 위 · 멈춤'])
      await expect(job.getByLabel('실행 계정과 로그인 안내')).toContainText('Codex · 계정')
      await expect(job.getByLabel('실행 계정과 로그인 안내')).toContainText('codex login을 실행하세요')
      await expect(job.getByRole('button', { name: '설정 열기' })).toBeVisible()
      await expect(job.getByRole('button', { name: '이어서 짓기' })).toBeVisible()
      await shot(page, '04-stopped')
      const keyedBase = async () => (await findMotions(await openAsset(lib, assetId))).find(({ settings }) => settings.request.name === '팔 든 걷기')!.stage
      const baseDraft = documentHash((await (await keyedBase()).readDraft()).document)

      // 리뷰 1: logged in, the app opened again; that press's own 「이어서 짓기」 builds only the direction that stopped.
      await writeFile(login, '')
      await app.close()
      ;({ app, page, picker } = await launch())
      job = picker.locator('.pick-job', { hasText: '팔 든 걷기' })
      await job.getByRole('button', { name: '이어서 짓기' }).click()
      await expect(job).toContainText('모든 방향 지음', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /·/ })).toHaveText(['기준 방향 · 지음', '오른쪽 위 · 지음'])
      await expect(job.getByRole('button', { name: '이어서 짓기' })).toHaveCount(0)
      await shot(page, '05-built')
      expect(documentHash((await (await keyedBase()).readDraft()).document)).toBe(baseDraft)

      // Pressing again for the same name keeps what is built and runs nothing.
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')
      await button('이 캐릭터에 짓기').click()
      // W70d 26: nothing was left to build, so the line says it is built.
      await expect(picker.locator('#pick-build-why')).toContainText('「걷기」를 다 지었습니다')
      job = picker.locator('.pick-job').filter({ has: page.locator('strong', { hasText: /^걷기$/ }) })
      await expect(job).toContainText('모든 방향 지음')
      const pick = motions.find(({ settings }) => !settings.dir)!.stage
      expect(JSON.parse(await readFile(join(pick.dir, 'pick.json'), 'utf8'))).toMatchObject({ name: '걷기', stop: null, later: [] })

      // W56a: the motion screen says the after-review as a note, with no 「그래도 짓기」.
      await job.getByRole('button', { name: '기준 방향 · 지음' }).click()
      const note = page.getByRole('region', { name: '자세 검토 알림' })
      await expect(note).toContainText('Codex 자세 검토는 요청한 동작으로 덜 읽힌다고 보았습니다. 기본 동작이라 짓기는 막지 않았습니다. 까닭: 다리가 덩어리로 보입니다.')
      await expect(page.getByRole('button', { name: '그래도 짓기' })).toHaveCount(0)
      await shot(page, '06-note')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
