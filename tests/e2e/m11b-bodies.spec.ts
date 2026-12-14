import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, guidePng, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { findMotions } from '../../src/core/stages/motions'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import type { BodyPlanRef } from '../../src/shared/bodyPlan'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { fitWithin } from '../../src/shared/mannequinModel'
import { DIRECTIONS_STAGE, DIRECTION_WORDS, directionPartsLabel, withFlips } from '../../src/shared/rig'
import { openNewAsset } from './newAsset'
import { openTaskMotion, toStageScreen, toTaskScreen } from './stageScreen'

// 여섯 몸을 앱에서 모형, 05, 06까지 확정하고 기본 동작을 짓습니다. 차, 물고기, 용에는 07과 08도 시도합니다.
// 04와 07에는 그 몸 모형의 가이드 그림을 씁니다.
// 라이브러리는 임시 폴더에 새로 만듭니다. AIXEL_E2E_SHOTS: 화면과 몸마다 1배 가이드를 남깁니다.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const QUARTER = { azimuth: 315, elevation: 30 }
const BODIES = [
  { key: 'dragon', example: 'dragon', name: '용', size: 128, rest: { 'wing_l_1.flap': 70, 'wing_r_1.flap': 70, 'wing_l_1.sweep': -55, 'wing_r_1.sweep': -55 }, part: '날개 막' },
  { key: 'gorilla', example: 'gorilla', name: '고릴라', size: 96, rest: {}, part: '왼 위팔' },
  { key: 'fish', plan: 'fish', name: '물고기', size: 96, rest: {}, part: '꼬리 지느러미' },
  { key: 'whale', example: 'whale', name: '고래', size: 96, rest: {}, part: '꼬리 지느러미' },
  { key: 'seal', example: 'seal', name: '물개', size: 96, rest: {}, part: '뒤 지느러미' },
  { key: 'vehicle', plan: 'vehicle', name: '자동차', size: 96, rest: {}, part: '바퀴' }
] as const

function colorsOf(...pictures: Rgba[]): string[] {
  const colors = new Set<string>()
  for (const p of pictures) {
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  }
  return [...colors]
}

test('R08 · 여섯 몸의 모형과 리그, 기본 동작 확정', async () => {
  test.setTimeout(1_200_000)
  registerBuiltinMethods()
  const keep = process.env.AIXEL_E2E_M11C_ROOT
  const temp = keep ?? await mkdtemp(join(tmpdir(), 'aixel-e2e-m11b-'))
  const gameId = keep ? 'ink-archive' : 'q'
  const evidence: Record<string, string> = {}
  const bin = join(temp, 'bin')
  await mkdir(bin, { recursive: true })
  const fake = resolve('tests/fixtures/fake-cli.mjs')
  for (const [tool, result] of [
    ['codex', { ok: true, note: '시험 그림의 컷 순서를 확인했습니다.' }],
    ['claude', { requested: true, natural: true, summary: '시험 그림의 컷을 확인했습니다.', issues: [] }]
  ] as const) {
    const file = join(bin, tool)
    const reply = JSON.stringify({ message: JSON.stringify(result) })
    await writeFile(file, `#!/bin/sh
dir="$PWD"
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
fi
FAKE_PLAN='${reply}' exec node "${fake}" "$@"
`)
    await chmod(file, 0o755)
  }
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `m11c-${name}.png`) })
  }
  try {
    const root = join(temp, 'lib')
    await createLibrary(root, 'M11c 시험')
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', `${gameId}.json`), {
      schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    // Four plans from their examples, confirmed as v1; 물고기 and 자동차 are the app's own.
    const made: { key: string; name: string; assetId: string; part: string; fit: MannequinFit; size: number }[] = []
    for (const body of BODIES) {
      const lib = await openLibrary(root)
      let ref: BodyPlanRef
      if ('example' in body) {
        const id = await startBodyPlan(lib, { example: body.example }, '')
        await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
        ref = { template: id, templateVersion: 1 }
      } else ref = { template: body.plan, templateVersion: 1 }
      const { asset } = await createCharacter(root, {
        name: `${body.name} 시험`, request: body.name, gameId, partRig: 'custom', bodyPlan: { id: ref.template, version: 1 }, mannequin: true, directionSet: 'quarter'
      })
      const base = { ...initialFit(ref, QUARTER, blankImage(body.size, body.size)), rest: body.rest }
      const fit = { ...base, ...fitWithin(base, { left: 10, top: 14, right: body.size - 11, bottom: body.size - 9 }) }
      const picture = guideImage(fit, fit.rest, body.size, body.size, { joints: false })
      const ne = guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, body.size, body.size, { joints: false })
      if (shots) await writeFile(join(shots, `m11c-${body.key}-guide-1x.png`), guidePng(fit, fit.rest, body.size, body.size, { joints: true, zoom: 1 }))
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(pixelDocument(body.size, body.size, colorsOf(picture, ne), await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      // The 모형 draft gets the guide's fit (a person would turn and fit it in the editor); it is confirmed in the app.
      const target = { root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
      await openStage(target)
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      made.push({ key: body.key, name: `${body.name} 시험`, assetId: asset.meta.assetId, part: body.part, fit, size: body.size })
    }

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[0] !== 'CLAUDE_CONFIG_DIR' && entry[1] !== undefined)
    const env = { ...Object.fromEntries(inherited), AIXEL_LIBRARY: root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      page.setDefaultTimeout(12_000)
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const button = (name: string) => page.getByRole('button', { name, exact: true })

      // 몸 틀 카드: the app's plans and the four library plans, each in words.
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      const card = page.locator('.mannequin-card')
      await expect(card).toContainText('물고기')
      await expect(card).toContainText('탈것')
      await expect(card.locator('.mannequin-row', { hasText: '용' }).first()).toContainText('라이브러리 · 확정한 1판')
      await shot(page, '01-body-card')

      // 새 캐릭터: 「몸 구조」 lists the plans; a plan puts the 모형 stage in, 직접 구성 takes it out.
      await openNewAsset(page)
      const structure = page.getByRole('group', { name: '몸 틀 모양' })
      const choice = (name: string) => structure.getByRole('button', { name, exact: true })
      await expect(choice('물고기')).toBeVisible()
      await expect(choice('용 1판 (라이브러리)')).toBeVisible()
      const modelBox = page.getByRole('checkbox', { name: /모형 단계 넣기/ })
      // 리뷰 6: no 몸 구조 moves the fields below it, in a wide and a narrow window.
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 900 })
        const ys = new Set<number>()
        for (const button of await structure.getByRole('button').all()) {
          await button.click()
          await expect(button).toHaveAttribute('aria-pressed', 'true')
          ys.add((await page.locator('#new-request').boundingBox())!.y)
        }
        expect([...ys], `${width} 창`).toHaveLength(1)
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await choice('물고기').focus()
      await choice('물고기').press('Space')
      await expect(modelBox).toBeChecked()
      await modelBox.uncheck()
      await expect(modelBox).not.toBeChecked()
      await choice('직접 구성 (모형 없음)').press('Enter')
      await expect(modelBox).toBeDisabled()
      await choice('용 1판 (라이브러리)').click()
      await expect(modelBox).toBeChecked()
      await shot(page, '02-new-character')
      await button('그만두기').click()

      // 몸 틀 화면: 용's draft, its users, two previews; a 치수 change is kept in words, 확정 becomes v2-ready.
      await card.locator('.mannequin-row', { hasText: '용' }).first().getByRole('button').click()
      await expect(page.locator('h1')).toHaveText('몸 틀 · 편집기')
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await expect(page.locator('.bp-previews')).toContainText('이 틀을 쓰는 캐릭터 1개는 확정해도 지금 읽는 판 그대로입니다: 용 시험 1판')
      await expect(page.locator('.bp-preview canvas')).toHaveCount(2)
      // M11f: 치수 are the chosen part's.
      await page.locator('.bp-tree .mq-part', { hasText: '목 1' }).click()
      // M15c: 치수 is picked from named steps; one pick is one edit.
      const length = page.getByRole('group', { name: '목 1 길이' })
      await expect(length).toHaveCount(0)
      await expect(page.getByRole('slider', { name: '새 부위 붙는 자리' })).toHaveCount(0)
      await page.locator('.bp-structure > summary').click()
      const box = await page.locator('.bp-preview').first().boundingBox()
      await length.getByRole('button', { name: '아주 길게 ×1.5' }).click()
      await expect(length).toContainText('지금 1.5')
      await expect(page.locator('.ed-state')).toHaveText('확정한 1판 · 작업본을 2판으로 확정할 수 있습니다')
      // The previews keep their place while the plan changes.
      expect(await page.locator('.bp-preview').first().boundingBox()).toEqual(box)
      await shot(page, '03-body-plan')
      await page.locator('.ed-crumb-link').click()

      for (const body of made) {
        await button(body.name).click()
        await toTaskScreen(page, '자세 확인')
        await button('모형 다시 맞추기').click()
        await expect(page.getByRole('heading', { name: '모형 맞추기', level: 1, exact: true })).toBeVisible()
        await expect(page.locator('.mq-parts')).toContainText(body.part)
        await shot(page, `${body.key}-model`)
        await button('자세 확인으로 돌아가기').click()
        await button('관절과 부위 준비').click()
        const confirm = button('자세 확인 확정')
        await expect(confirm).toBeVisible({ timeout: 180_000 })
        const reason = page.locator('.pose-reason input')
        if (await reason.count()) await reason.fill('시험에서 몸별 가이드의 자세를 확인했습니다.')
        await expect(confirm).toBeEnabled()
        await confirm.click()
        await expect(page.locator('.task-card[aria-current="page"]')).toContainText('1판')
        const asset = await openAsset(await openLibrary(root), body.assetId)
        const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readVersion(1)
        const joints = await new StageStore<PixelDocument>(asset, '05-joints').readVersion(1)
        const parts = await new StageStore<PixelDocument>(asset, '06-parts').readVersion(1)
        expect(mannequinLayer(model.document)?.layer.mannequin.template).toBe(body.fit.template)
        expect(joints.inputs).toContainEqual(versionRef(asset, model))
        expect(parts.inputs).toContainEqual(versionRef(asset, joints))
        await openTaskMotion(page)
        await expect(page.locator('.task-card[aria-current="page"]')).toContainText('자세 확인 1판 기준')
        await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      }

      for (const body of made.filter(({ key }) => ['vehicle', 'fish', 'dragon'].includes(key))) {
        const neLabel = directionPartsLabel('ne')
        try {
          const asset = await openAsset(await openLibrary(root), body.assetId)
          const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
          const ne = guideImage(fitFacing(body.fit, 'se', 'ne'), body.fit.rest, body.size, body.size, { joints: false })
          const doc = pixelDocument(body.size, body.size, parts.document.palette)
          doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
          doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
          doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
          await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
          await button(body.name).click()
          await toStageScreen(page, '방향')
          await expect(button('1판으로 확정')).toBeEnabled({ timeout: 30_000 })
          await button('1판으로 확정').click()
          await page.locator(`.strip-box[title="${neLabel}"]`).click()
          await expect(page.locator('.stage-title h1')).toHaveText(neLabel)
          await button('실행').click()
          await expect(button('받아들이기')).toBeEnabled({ timeout: 30_000 })
          await button('받아들이기').click()
          await expect(button('1판으로 확정')).toBeEnabled({ timeout: 30_000 })
          await shot(page, `${body.key}-08-parts-ne`)
          await button('1판으로 확정').click()
          await expect(page.locator(`.strip-box[title="${neLabel}"]`)).toContainText('1판 확정')
          evidence[`${body.key}-08`] = 'v1 확정'
        } catch (error) {
          evidence[`${body.key}-08`] = await page.locator('body').innerText()
          await shot(page, `${body.key}-08-blocked`)
          if (!keep || body.key === 'vehicle') throw error
        } finally {
          await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
        }
      }

      const defaults: Record<string, string[]> = {
        dragon: ['걷기', '날갯짓'], gorilla: ['주먹 짚고 걷기'], fish: ['헤엄'],
        whale: ['헤엄'], seal: ['헤엄', '기어가기'], vehicle: ['굴러가기']
      }
      const modelMotions = page.getByLabel('기본 동작', { exact: true })
      const names = new Set<string>()
      for (const body of made) for (const clip of defaults[body.key]) {
        const prefix = body.key === 'vehicle' ? '탈것' : body.name.replace(' 시험', '')
        try {
          await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
          await modelMotions.selectOption({ label: `${prefix} ${clip}` }, { timeout: 6000 })
          await button('기본 동작에서 시작').click()
          await expect(button('판 확정')).toBeEnabled({ timeout: 12000 })
          await shot(page, `${body.key}-model-motion-${clip}`)
          await button('판 확정').click()
          await expect(page.locator('.ed-state')).toHaveText('확정한 1판')
          await page.locator('.ed-crumb-link').click()
          names.add(`${body.key}/${clip}`)
          evidence[`${body.key}/${clip}`] = '모형 동작 v1 확정'
        } catch (error) {
          evidence[`${body.key}/${clip}`] = await page.locator('body').innerText()
          await shot(page, `${body.key}-default-blocked-${clip}`)
          if (await page.locator('.ed-crumb-link').count()) await page.locator('.ed-crumb-link').click()
          if (!keep) throw error
        }
      }

      await button('자동차 시험').click()
      await toStageScreen(page, '부위')
      await button('동작').first().click()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      await picker.locator('.pick-others > summary', { hasText: '더 보기' }).click()
      await picker.getByRole('option', { name: /^날갯짓\s/ }).click()
      await expect(picker.locator('#pick-build-why')).toContainText('날개 사슬')
      await expect(button('이 캐릭터에 짓기')).toBeDisabled()
      await expect(button('이 컷만 지어 보기')).toBeDisabled()
      const roll = picker.getByRole('option', { name: /^굴러가기\s/ })
      await expect(roll).toHaveCount(1)
      await roll.click()
      await expect(picker.locator('#pick-build-why')).not.toContainText('사슬')
      await shot(page, 'vehicle-motion-picker')
      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      for (const body of made) {
        await button(body.name).click()
        await toStageScreen(page, '부위')
        await button('동작').first().click()
        const clips = keep ? defaults[body.key] : defaults[body.key].slice(0, 1)
        const asset = await openAsset(await openLibrary(root), body.assetId)
        const parts = await new StageStore<PixelDocument>(asset, '06-parts').readVersion(1)
        for (const clip of clips) {
          const key = `${body.key}/${clip}`
          if (!names.has(key)) continue
          for (const dir of [null, ...(keep && evidence[`${body.key}-08`] === 'v1 확정' ? ['ne'] : [])]) {
            const name = dir ? `${clip}-${dir}` : clip
            const title = `${body.key}/${name}/2D`
            try {
              if (!dir) {
                const pickTab = page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 짓기', exact: true })
                if ((await pickTab.getAttribute('aria-expanded')) === 'false') await pickTab.click()
                const cardName = new RegExp(`^${clip}\\s+(기본 동작 이 몸의 동작|내 동작)`)
                const card = picker.getByRole('option', { name: cardName }).first()
                if (!(await card.isVisible())) {
                  const more = picker.locator('.pick-others > summary')
                  if (await more.isVisible()) await more.click()
                }
                await card.click({ timeout: 6000 })
                await picker.getByLabel('만들 동작 이름').fill(name)
                await picker.getByRole('checkbox', { name: '자동 정리 안 함' }).check()
                await button('이 캐릭터에 짓기').click()
              }
              const pickTab = page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 짓기', exact: true })
              if ((await pickTab.getAttribute('aria-expanded')) === 'false') await pickTab.click()
              const job = picker.locator('.pick-job').filter({ has: page.locator('strong').getByText(clip, { exact: true }) })
              const dirLabel = dir ? DIRECTION_WORDS.ne : '기준 방향'
              await expect(job.locator(':scope > .hint').first()).toHaveText(/ · (모든 방향 지음|멈춤|남은 방향 있음)$/, { timeout: 90_000 })
              // Inspect each direction even if the picker stopped at an earlier one.
              await job.getByRole('button', { name: new RegExp(`^${dirLabel} · `) }).click()
              if (!dir) {
                const current = await openAsset(await openLibrary(root), body.assetId)
                const motion = (await findMotions(current)).find(({ settings }) => settings.request.name === name)!
                expect(motion.settings.source).toEqual(versionRef(asset, parts))
                expect(motion.settings.model?.version).toBe(1)
              }
              const plan = page.getByRole('heading', { name: '컷 계획' })
              const edit = button('편집기에서 손질')
              await expect(plan.or(edit).first()).toBeVisible({ timeout: 60_000 })
              await shot(page, `${body.key}-plan-${name}`)
              const blocks = await page.getByRole('list', { name: '계획 검사에서 막힌 곳' }).locator('li').allTextContents()
              if (blocks.length) {
                evidence[title] = `확정판 없음 · ${blocks.join(' | ')}`
                if (!keep) throw new Error(evidence[title])
                continue
              }
              if (!(await edit.isVisible())) {
                await button('계획 승인하고 컷 만들기').click()
                await expect(button('받아들이기')).toBeEnabled({ timeout: 20000 })
                await button('받아들이기').click()
              }
              await expect(edit).toBeVisible()
              const short = page.getByRole('region', { name: '꺾여서 다시 그릴 부위' })
              if (keep && await short.count()) {
                const more = short.getByRole('button', { name: '더 보기' })
                await more.click()
                const attach = short.getByRole('button', { name: '모양 붙여 다시 짓기', exact: true })
                if (await attach.isEnabled()) {
                  await attach.click()
                  const status = page.locator('.motion-status')
                  await expect(status).toContainText('새 모양을 붙여', { timeout: 20000 })
                  if ((await status.innerText()).includes('필요한 컷을 다시 그려 주세요.')) {
                    const redraw = page.getByRole('button', { name: /^남은 컷 모두 다시 그리기/ })
                    if (await redraw.isEnabled()) {
                      await redraw.click()
                      await page.getByRole('region', { name: '여러 컷 다시 그리기 확인' })
                        .getByRole('button', { name: /^보내기 · / }).click()
                      await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
                      await button('받아들이기').click()
                    }
                  }
                }
                await more.click()
              }
              const review = page.locator('.motion-card').filter({ has: page.getByRole('heading', { name: '그림 검토', exact: true }) })
              const issues = review.locator('.hint-warn + .motion-rig-issues li')
              await review.getByRole('button', { name: /에게 검토 요청$/ }).click()
              const confirm = button('동작 확정')
              await expect.poll(async () => await confirm.isEnabled() || await issues.count() > 0, { timeout: 20_000 }).toBe(true)
              await shot(page, `${body.key}-built-${name}`)
              const rigFailures = await issues.allTextContents()
              if (rigFailures.length) {
                evidence[title] = `확정판 없음 · ${rigFailures.length}건\n${rigFailures.join('\n')}`
                if (!keep) throw new Error(evidence[title])
                continue
              }
              await confirm.click()
              await expect(page.locator('.motion-status')).toContainText('1판을 확정했습니다.')
              const current = await openAsset(await openLibrary(root), body.assetId)
              const motion = (await findMotions(current)).find(({ settings }) => settings.request.name === name)!
              expect(motion.latest?.version).toBe(1)
              if (!dir) expect(motion.latest?.inputs).toContainEqual(versionRef(asset, parts))
              evidence[title] = '동작 v1 확정'
              if (keep) {
                await button('게임에 보내기').click()
                await expect(page.locator('.motion-status')).toContainText('내보내기 폴더에 썼습니다.')
                evidence[title] += ' · 묶음 보냄'
              }
            } catch (error) {
              evidence[title] = `확정·보내기 흐름 중단 · ${String(error)}
${await page.locator('body').innerText()}`
              await shot(page, `${body.key}-blocked-${name}`)
              if (!keep) throw error
            } finally {
              if (keep) await writeFile(join(temp, 'motion-evidence.json'), JSON.stringify(evidence, null, 2))
            }
          }
        }
        await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      }
    } finally {
      await app.close()
    }
  } finally {
    if (keep) await writeFile(join(temp, 'motion-evidence.json'), JSON.stringify(evidence, null, 2))
    else await rm(temp, { recursive: true, force: true })
  }
})
