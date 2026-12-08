import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { libraryVersions, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { modelPlan } from '../../src/core/methods/pixel/modelPose'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createMotion, findMotions, readMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'

// M11d-2 「동작 고르기」 on a quarter-view biped drawn in two directions (se, ne): pick a 동작 틀, slide 보폭, try one
// cut, then 「이 캐릭터에 짓기」 builds both directions in one press (a stand-in Codex passes the pose reviews). The
// preview and the main buttons stay where they are at 900 and 1440 wide while picking, playing, an error arriving
// and a cut being tried. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const QUARTER = { azimuth: 315, elevation: 30 }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

/** A quarter-view biped whose 04 is its model's own picture at se, with 모형, 05, 06, 07 (se, ne) and 08 부위(ne) confirmed. */
async function character(lib: Library): Promise<{ assetId: string; fit: MannequinFit }> {
  await writeJsonAtomic(join(lib.root, 'profiles', 'q.json'), {
    schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '쿼터 두발', request: '오른쪽 아래를 보는 사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
  const assetId = asset.meta.assetId
  const target = (stageId: string) => ({ root: lib.root, assetId, stageId })
  const fit: MannequinFit = { ...initialFit('humanoid', QUARTER, box()), rest: {} }
  const pictures = [guideImage(fit, fit.rest, 64, 64, { joints: false }), guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })]
  const colors = new Set<string>()
  for (const p of pictures) for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(pictures[0]), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await openStage(target(MANNEQUIN_STAGE))
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)!
  await model.saveEdit({ author: 'human', reason: '04 자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
  await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
  const run = async (id: string): Promise<void> => {
    const prepared = await prepareStageRun({ target: target(id), worker: { type: 'app', job: 'script', name: id }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await mkdtemp(join(tmpdir(), `aixel-e2e-m11d2-${id}-`))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${id}`)
    await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
  }
  await run('05-joints')
  await run('06-parts')
  const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
  const doc = pixelDocument(64, 64, parts.document.palette)
  doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
  doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(pictures[1]), 'png'), x: 0, y: 0, z: 0 } } }]
  doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
  await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
  await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
  await run('08-parts-ne')
  // Another motion already named 「서기」: picking that name is refused by the main process (an error arriving).
  await createMotion({ root: lib.root, assetId }, { name: '서기', description: '가만히 서 있음', frameCount: 1, loop: true })
  return { assetId, fit }
}

test('M11d-2 동작 고르기: 값 밀기, 한 컷 짓기, 두 방향을 한 번에 짓기, 화면 고정', async () => {
  test.setTimeout(1_200_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m11d2-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `m11d2-${name}.png`) })
  }
  try {
    // Stand-in Codex: every pose review says yes.
    const bin = join(temp, 'bin')
    await mkdir(bin)
    const fake = resolve('tests/fixtures/fake-cli.mjs')
    const pose = JSON.stringify({ message: JSON.stringify({ ok: true, note: '걷기로 읽힙니다.' }) })
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN='${pose}' exec node "${fake}" "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)
    const created = await createLibrary(join(temp, 'lib'), 'M11d-2 시험')
    const { assetId, fit } = await character(created)
    const lib = await openLibrary(created.root)

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDesign: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const picker = page.getByRole('region', { name: '동작 고르기' })
      await expect(picker).toBeVisible()
      const button = (name: string): Locator => picker.getByRole('button', { name, exact: true })
      // 준비 상태: 모형, 05, 06, 08 부위(오른쪽 위), each in words.
      await expect(picker.getByRole('list', { name: '준비 상태' })).toContainText('08 부위(오른쪽 위) · v1 확정')
      await expect(picker.getByRole('group', { name: '그린 방향마다 가이드 1배' }).locator('canvas')).toHaveCount(2)
      await expect(picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option')).toHaveText([/사람형 걷기/, /사람형 뛰기/])
      await expect(picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option').first()).toContainText('맞음 10/10 부위 · 6컷 · 0.66초')
      await shot(page, '01-picker')

      const watched = [picker.locator('.pick-main'), picker.locator('.pick-play button'), button('이 컷만 지어 보기'), button('이 캐릭터에 짓기'), button('키 편집으로 열기')]
      // Places inside the 「동작 고르기」 box (pressing a button may scroll the page at 900 wide; that is not a move).
      const where = async () => {
        const frame = (await picker.boundingBox())!
        return Promise.all(watched.map(async (item) => {
          const b = await item.boundingBox()
          return b && [Math.round(b.x - frame.x), Math.round(b.y - frame.y), Math.round(b.width), Math.round(b.height)]
        }))
      }
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: width === 900 ? 700 : 900 })
        await picker.scrollIntoViewIfNeeded()
        const before = await where()
        expect(before.every(Boolean)).toBe(true)
        // 카드 고르기.
        await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 뛰기/ }).click()
        expect(await where()).toEqual(before)
        await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /사람형 걷기/ }).click()
        // 재생.
        await button('재생').click()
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
        await picker.locator('input[aria-label="컷"]').fill('2')
        await button('이 컷만 지어 보기').click()
        await expect(picker.locator('.pick-try figcaption')).toHaveText('짓기 전 미리보기 · 기준 방향 컷 2', { timeout: 180_000 })
        await expect(picker.locator('.pick-try img')).toBeVisible()
        expect(await where()).toEqual(before)
        await shot(page, `02-tried-${width}`)
      }

      // 보폭: the preview's travel and the built cuts' travel change together.
      const travel = picker.locator('.pick-travel')
      const was = await travel.textContent()
      await picker.locator('.pick-value', { hasText: '보폭' }).locator('input').fill('1')
      await expect(travel).not.toHaveText(was ?? '')
      await expect(picker.locator('.pick-value', { hasText: '보폭' })).toContainText('1 다리 길이')
      await button('이 캐릭터에 짓기').click()
      const job = picker.locator('.pick-job', { hasText: '걷기' })
      await expect(job).toContainText('모든 방향 지음', { timeout: 600_000 })
      await expect(job.getByRole('button')).toHaveText(['기준 방향 · 지음', '오른쪽 위 · 지음'])
      await shot(page, '03-built')

      // One library motion confirmed as v1 with the template, its version and the values it was made from.
      const asset = await openAsset(lib, assetId)
      const motions = (await findMotions(asset)).filter(({ settings }) => settings.model)
      expect(motions.map(({ settings }) => [settings.request.name, settings.dir ?? null]).sort()).toEqual([['걷기', null], ['걷기-ne', 'ne']])
      const motionId = motions[0].settings.model!.motionId
      expect(await libraryVersions(lib, 'motion', motionId)).toEqual([1])
      const saved = await readLibraryVersion(lib, 'motion', motionId, 1) as MotionDoc
      const template = templateById('humanoid-walk')!
      expect(saved.from).toMatchObject({ template: 'humanoid-walk', version: 1, values: { ...defaultValues(template), stride: 1 } })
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

      // Pressing again for the same name keeps what is built and runs nothing.
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')
      await button('이 캐릭터에 짓기').click()
      await expect(picker.locator('#pick-build-why')).toContainText('이어서 짓습니다')
      await expect(job).toContainText('모든 방향 지음')
      const pick = motions.find(({ settings }) => !settings.dir)!.stage
      expect(JSON.parse(await readFile(join(pick.dir, 'pick.json'), 'utf8'))).toMatchObject({ name: '걷기', stop: null, later: [] })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
