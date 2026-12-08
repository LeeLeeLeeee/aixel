import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, guidePng, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import type { BodyPlanRef } from '../../src/shared/bodyPlan'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { fitWithin } from '../../src/shared/mannequinModel'
import { directionPartsLabel, DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'

// M11b 여섯 몸을 앱에서: 몸 틀 카드와 몸 틀 화면, 새 캐릭터의 「몸 구조」, 몸마다 모형(손질 화면에서 판 확정) → 05 → 06을
// 실행·받아들이기·확정하고, 자동차는 07(ne) → 08 부위(ne)까지. 04는 그 몸 모형의 가이드 그림입니다(품질은 보지 않음).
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

test('M11b 여섯 몸: 몸 틀, 몸 구조, 모형 → 05 → 06, 자동차 07 → 08', async () => {
  test.setTimeout(1_200_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m11b-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `m11b-${name}.png`) })
  }
  try {
    const root = join(temp, 'lib')
    await createLibrary(root, 'M11b 시험')
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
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
        name: `${body.name} 시험`, request: body.name, gameId: 'q', partRig: 'custom', bodyPlan: { id: ref.template, version: 1 }, mannequin: true, directionSet: 'quarter'
      })
      const base = { ...initialFit(ref, QUARTER, blankImage(body.size, body.size)), rest: body.rest }
      const fit = { ...base, ...fitWithin(base, { left: 10, top: 14, right: body.size - 11, bottom: body.size - 9 }) }
      const picture = guideImage(fit, fit.rest, body.size, body.size, { joints: false })
      const ne = guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, body.size, body.size, { joints: false })
      if (shots) await writeFile(join(shots, `m11b-${body.key}-guide-1x.png`), guidePng(fit, fit.rest, body.size, body.size, { joints: true, zoom: 1 }))
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(pixelDocument(body.size, body.size, colorsOf(picture, ne), await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      // The 모형 draft gets the guide's fit (a person would turn and fit it in the editor); it is confirmed in the app.
      const target = { root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
      await openStage(target)
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      await model.saveEdit({ author: 'human', reason: '04 자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      made.push({ key: body.key, name: `${body.name} 시험`, assetId: asset.meta.assetId, part: body.part, fit, size: body.size })
    }

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDesign: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })

      // 몸 틀 카드: the app's plans and the four library plans, each in words.
      const card = page.locator('.mannequin-card')
      await expect(card).toContainText('물고기')
      await expect(card).toContainText('탈것')
      await expect(card.locator('.mannequin-row', { hasText: '용' }).first()).toContainText('라이브러리 · 확정한 판 v1')
      await shot(page, '01-body-card')

      // 새 캐릭터: 「몸 구조」 lists the plans; a plan puts the 모형 stage in, 직접 구성 takes it out.
      const structure = page.locator('#new-part-rig')
      await expect(structure.locator('option', { hasText: '물고기' })).toHaveCount(1)
      await expect(structure.locator('option', { hasText: '용 v1 (라이브러리)' })).toHaveCount(1)
      const modelBox = page.getByRole('checkbox', { name: /모형 단계 넣기/ })
      // 리뷰 6: no 몸 구조 moves the fields below it, in a wide and a narrow window.
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 900 })
        const ys = new Set<number>()
        for (const label of await structure.locator('option').allTextContents()) {
          await structure.selectOption({ label })
          ys.add((await page.locator('#new-request').boundingBox())!.y)
        }
        expect([...ys], `${width} 창`).toHaveLength(1)
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await structure.selectOption({ label: '물고기' })
      await expect(modelBox).toBeChecked()
      await modelBox.uncheck()
      await expect(modelBox).not.toBeChecked()
      await structure.selectOption({ label: '직접 구성 (모형 없음)' })
      await expect(modelBox).toBeDisabled()
      await structure.selectOption({ label: '용 v1 (라이브러리)' })
      await expect(modelBox).toBeChecked()
      await shot(page, '02-new-character')

      // 몸 틀 화면: 용's draft, its users, two previews; a 치수 change is kept in words, 확정 becomes v2-ready.
      await card.locator('.mannequin-row', { hasText: '용' }).first().getByRole('button').click()
      await expect(page.locator('h1')).toHaveText('몸 틀 · 손질 화면')
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await expect(page.locator('.bp-previews')).toContainText('이 틀을 쓰는 캐릭터 1개는 확정해도 지금 읽는 판 그대로입니다: 용 시험 v1')
      await expect(page.locator('.bp-preview canvas')).toHaveCount(2)
      // M11f: 치수 are the chosen part's.
      await page.locator('.bp-tree .mq-part', { hasText: '목 1' }).click()
      const length = page.getByLabel('목 1 길이')
      const box = await page.locator('.bp-preview').first().boundingBox()
      await length.fill('1.4')
      await length.press('Enter')
      await expect(page.locator('.ed-state')).toHaveText('확정한 판 v1 · 작업본을 v2로 확정할 수 있습니다')
      // The previews keep their place while the plan changes.
      expect(await page.locator('.bp-preview').first().boundingBox()).toEqual(box)
      await shot(page, '03-body-plan')
      await page.locator('.ed-crumb-link').click()

      for (const body of made) {
        await button(body.name).click()
        await page.locator('.strip-box[title="모형"]').click()
        await expect(page.locator('.stage-title h1')).toHaveText('모형')
        await button('모형 맞추기').click()
        await expect(page.locator('h1')).toHaveText('모형 · 손질 화면')
        // The editor reads the character's own plan (registered from the library in this window).
        await expect(page.locator('.mq-parts')).toContainText(body.part)
        await expect(button('판 확정')).toBeEnabled({ timeout: 15_000 })
        await shot(page, `${body.key}-model`)
        await button('판 확정').click()
        await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
        await button('단계 보기').click()
        for (const [title, stageId] of [['05 관절', '05-joints'], ['06 부위', '06-parts']] as const) {
          await page.locator(`.strip-box[title="${title}"]`).click()
          await expect(page.locator('.stage-title h1')).toHaveText(title)
          await button('실행').click()
          await expect(button('받아들이기')).toBeEnabled({ timeout: 180_000 })
          await button('받아들이기').click()
          await expect(button('v1로 확정')).toBeEnabled({ timeout: 30_000 })
          await shot(page, `${body.key}-${stageId}`)
          await button('v1로 확정').click()
          await expect(page.locator(`.strip-box[title="${title}"]`)).toContainText('v1 확정')
        }
        await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      }

      // 자동차: a 07 with ne drawn (the model turned to ne), confirmed in the app, then 08 부위(ne).
      const car = made.find((b) => b.key === 'vehicle')!
      const asset = await openAsset(await openLibrary(root), car.assetId)
      const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
      const ne = guideImage(fitFacing(car.fit, 'se', 'ne'), car.fit.rest, car.size, car.size, { joints: false })
      const doc = pixelDocument(car.size, car.size, parts.document.palette)
      doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
      doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
      doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
      await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
      await button(car.name).click()
      await page.locator('.strip-box[title="07 방향"]').click()
      await expect(button('v1로 확정')).toBeEnabled({ timeout: 30_000 })
      await button('v1로 확정').click()
      // The stage's own label (리뷰 5: the words follow the direction names on screen).
      const ne08 = directionPartsLabel('ne')
      await page.locator(`.strip-box[title="${ne08}"]`).click()
      await expect(page.locator('.stage-title h1')).toHaveText(ne08)
      await button('실행').click()
      await expect(button('받아들이기')).toBeEnabled({ timeout: 180_000 })
      await button('받아들이기').click()
      await expect(button('v1로 확정')).toBeEnabled({ timeout: 30_000 })
      await shot(page, 'vehicle-08-parts-ne')
      await button('v1로 확정').click()
      await expect(page.locator(`.strip-box[title="${ne08}"]`)).toContainText('v1 확정')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
