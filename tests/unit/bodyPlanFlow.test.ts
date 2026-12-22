import { initialPoseBase } from '../../src/shared/initialPose'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openLibrary, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, guidePng, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, listStages, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import type { BodyPlanRef } from '../../src/shared/bodyPlan'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { bodyPlan, startBodyOf } from '../../src/shared/bodyPlan'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { fitWithin } from '../../src/shared/mannequinModel'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { colorsOf, confirmTestFit, confirmTestStage, runTestRigStage, seedTouch } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// M11b 끝난 상태: 여섯 몸마다 04 = 모형 가이드 그림인 캐릭터가 모형 → 05 → 06 → 07(ne) → 08 부위(ne)까지 확정되고,
// 사용자 틀 v2를 확정해도 v1 캐릭터는 다시 열기, 08, 내보내기에서 v1을 읽는다.
// AIXEL_M11B_SHOTS: 몸마다 시험 자세의 1배 가이드(관절 점 포함)와 그림을 남긴다.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const QUARTER = { azimuth: 315, elevation: 30 }

/** The six bodies: 물고기 and 자동차 from the app's plans, the other four from their examples as library plans. */
const BODIES = [
  // 용 has 33 parts: a bigger canvas. Once with its wings raised and swept back, once at rest, where the thin wing edges
  // lie across the chest and the model cut gives their single outline cells to the part that holds them (리뷰 4).
  { example: 'dragon', name: '용', size: 128, rest: { 'wing_l_1.flap': 70, 'wing_r_1.flap': 70, 'wing_l_1.sweep': -55, 'wing_r_1.sweep': -55 } },
  { example: 'dragon', key: 'dragon-rest', name: '용 기본 자세', size: 128, rest: {} },
  { example: 'gorilla', name: '고릴라', size: 96 }, { plan: { id: 'fish', version: 1 }, name: '물고기', size: 96 },
  { example: 'whale', name: '고래', size: 96 }, { example: 'seal', name: '물개', size: 96 }, { plan: { id: 'vehicle', version: 1 }, name: '자동차', size: 96 }
] as const

/** A plan's rest pose in a quarter view, fitted inside the canvas with room around it. */
function fitFor(ref: BodyPlanRef, size: number, rest: Record<string, number>): MannequinFit {
  const fit = { ...initialFit(ref, QUARTER, blankImage(size, size)), rest }
  return { ...fit, ...fitWithin(fit, { left: 10, top: 14, right: size - 11, bottom: size - 9 }) }
}

type BodyExample = (typeof BODIES)[number]

async function confirmExample(lib: Library, example: 'dragon' | 'gorilla' | 'whale' | 'seal') {
  const id = await startBodyPlan(lib, { example }, '')
  const view = await openBodyPlan(lib, id)
  await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
  return id
}

async function buildBody(lib: Library, body: BodyExample) {
  const { root } = lib
  await writeJsonAtomic(join(root, 'profiles', 'q.json'), {
    schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const ref: BodyPlanRef = 'example' in body
    ? { template: await confirmExample(lib, body.example), templateVersion: 1 }
    : { template: body.plan.id, templateVersion: body.plan.version }
  const key = 'key' in body ? body.key : 'example' in body ? body.example : body.plan.id
  await openLibrary(root)
  const plan = bodyPlan(ref.template, ref.templateVersion)!
  const { asset } = await createCharacter(root, {
    name: `${body.name} 시험`, request: body.name, gameId: 'q', partRig: 'custom', bodyPlan: { id: ref.template, version: ref.templateVersion },
    mannequin: true, directionSet: 'quarter'
  })
  const assetId = asset.meta.assetId
  const target = (stageId: string) => ({ root, assetId, stageId })
  expect(asset.meta.bodyPlan).toEqual({ id: ref.template, version: ref.templateVersion })
  expect(asset.meta.partRig).toBe('custom')

  // 04 = the model's own guide picture.
  const SIZE = body.size
  const fit = fitFor(ref, SIZE, 'rest' in body ? body.rest : {})
  const picture = guideImage(fit, fit.rest, SIZE, SIZE, { joints: false })
  const ne = guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, SIZE, SIZE, { joints: false })
  const shots = process.env.AIXEL_M11B_SHOTS
  if (shots) {
    await mkdir(shots, { recursive: true })
    await writeFile(join(shots, `${key}-guide-1x.png`), guidePng(fit, fit.rest, SIZE, SIZE, { joints: true, zoom: 1 }))
    await writeFile(join(shots, `${key}-04-1x.png`), encodePng(picture))
  }
  await seedTouch(asset, picture, colorsOf(picture, ne))

  // 모형: the draft reads the character's plan version; put the guide's fit in and confirm.
  const initial = await confirmTestFit(asset, fit)
  expect([initial.template, initial.templateVersion]).toEqual([ref.template, ref.templateVersion])
  // 형식 5: a 모형 document of a plan other than 사람형 and 네발.
  const saved = JSON.parse(await readFile(join(asset.dir, 'stages', MANNEQUIN_STAGE, 'versions', 'v1.json'), 'utf8')).document
  expect(saved.schemaVersion).toBe(5)

  // 05 and 06 from the model: every plan part a bone, every part cut from the picture.
  await runTestRigStage(target('05-joints'), pythonPath, '스크립트')
  const skeleton = findRigLayer((await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document)!.skeleton!
  expect(skeleton.body).toBe('custom')
  expect(skeleton.bones.map((b) => b.id).sort()).toEqual(plan.parts.map((p) => p.id).sort())
  await confirmTestStage(target('05-joints'))
  await runTestRigStage(target('06-parts'), pythonPath, '스크립트')
  await confirmTestStage(target('06-parts'))

  // 07 with ne drawn (the model turned to ne, as a drawing would be), then 08 부위(ne).
  const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
  const doc = pixelDocument(SIZE, SIZE, parts.document.palette)
  doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
  doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
  doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
  await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
  await confirmTestStage(target(DIRECTIONS_STAGE))
  expect((await listStages({ root, assetId })).graph.stages.at(-1)).toMatchObject({ id: '08-parts-ne', inputs: [DIRECTIONS_STAGE, MANNEQUIN_STAGE] })
  await runTestRigStage(target('08-parts-ne'), pythonPath, '스크립트')
  await confirmTestStage(target('08-parts-ne'))
  const turned = findRigLayer((await new StageStore<PixelDocument>(asset, '08-parts-ne').latestVersion())!.document)!
  expect(turned.skeleton!.body).toBe('custom')
  return { assetId, ref }
}

describe.skipIf(!pythonPath)('M11b 여섯 몸: 모형 → 05 → 06 → 07 → 08, 판 고정', () => {
  const copyDragon = libraryBaseline((lib) => buildBody(lib, BODIES[0]))

  for (const body of BODIES) {
    it(`${body.name}: 캐릭터를 만들고 08까지 확정한다`, async () => {
      if (body === BODIES[0]) await copyDragon()
      else await buildBody(await tempLibrary(), body)
    }, 600_000)
  }

  it('사용자 틀 v2를 확정해도 v1 캐릭터는 다시 열기, 08, 내보내기에서 v1을 읽는다', async () => {
    const { lib: { root }, ids: dragon } = await copyDragon()
    const lib = await openLibrary(root)
    const target = (stageId: string) => ({ root, assetId: dragon.assetId, stageId })
    const id = dragon.ref.template
    let view = await openBodyPlan(lib, id)
    expect(view.users).toEqual([{ assetId: dragon.assetId, name: '용 시험', version: 1 }])
    view = await actBodyPlan(lib, id, { type: 'edit', hash: view.hash, edit: { type: 'size', part: 'neck_1', length: 1.6, thick: 1 } })
    view = await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
    expect(view.version).toBe(2)
    expect(bodyPlan(id, 2)).not.toBeNull()

    // 다시 열기: a fresh read of the library still gives the character v1, and its 모형 reads v1.
    const asset = await openAsset(await openLibrary(root), dragon.assetId)
    expect(asset.meta.bodyPlan).toEqual({ id, version: 1 })
    const modelView = await openStage(target(MANNEQUIN_STAGE))
    expect(modelView.sendWhy ?? null).toBeNull()
    const fit = mannequinLayer((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion())!.document)!.layer.mannequin
    expect(fit.templateVersion).toBe(1)

    // 08 다시 실행: the same joints as before (the v1 neck), not the longer v2 one.
    const before = findRigLayer((await new StageStore<PixelDocument>(asset, '08-parts-ne').latestVersion())!.document)!.skeleton!
    await runTestRigStage(target('08-parts-ne'), pythonPath, '스크립트', (await openStage(target('08-parts-ne'))).draft!.documentHash)
    const again = findRigLayer((await new StageStore<PixelDocument>(asset, '08-parts-ne').readDraft()).document)!.skeleton!
    expect(again.bones).toEqual(before.bones)

    // 내보내기: the confirmed v1 rig goes out as it is.
    const written = await writeExportBundle(await openLibrary(root), dragon.assetId, options)
    const assetJson = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(assetJson.directions).toMatchObject({ set: 'quarter', base: 'se' })

    // A new character on the plan takes v2.
    const { asset: next } = await createCharacter(root, { name: '용 둘', request: '용', gameId: 'q', partRig: 'custom', bodyPlan: { id, version: 2 }, mannequin: true, directionSet: 'quarter' })
    expect(next.meta.bodyPlan).toEqual({ id, version: 2 })
  }, 600_000)
})

describe('B8 초기 자세와 몸 틀을 다시 열기', () => {
  it.each([
    ['biped', 'move', 't'],
    ['biped', 'stand', 't'],
    ['biped', 'move', 'down'],
    ['biped', 'move', 'stride'],
    ['quadruped', 'stand', { description: '꼬리를 올림' }]
  ] as const)('%s · %s · %j', async (partRig, goal, initialPose) => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '초기 자세', request: '여행자', gameId: null, partRig, goal, initialPose })
    const assetId = asset.meta.assetId
    const { meta } = await openAsset(lib, assetId)
    expect(startBodyOf(meta)).toEqual({ partRig, mannequin: goal === 'move' })
    expect(meta).toMatchObject({ goal, initialPose })
    expect(await readCharacterTasks({ root: lib.root, assetId })).toMatchObject({ goal, initialPose })
  })

  it('기존 캐릭터와 마네킹 참고에는 팔 벌리기를 자동 기록하지 않는다', async () => {
    const lib = await tempLibrary()
    for (const settings of [{}, { mannequinReference: true, initialPose: 't' as const, goal: 'move' as const }]) {
      const { asset } = await createCharacter(lib.root, { name: '기사', request: '갑옷', gameId: null, partRig: 'biped', ...settings })
      const view = await readCharacterTasks({ root: lib.root, assetId: asset.meta.assetId })
      expect(view.initialPose).toBeUndefined()
      expect((await openAsset(lib, asset.meta.assetId)).meta.initialPose).toBeUndefined()
    }
  })
})

it('앞뒤로 조금 벌리기 시안 위의 첫 모형은 팔다리를 앞뒤로 벌리고, 서 있기 한 컷을 따로 요구하지 않는다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, {
    name: '기사', request: '기사', gameId: null, partRig: 'biped', initialPose: 'stride', mannequin: true
  })
  const pic = blankImage(64, 64)
  for (let y = 8; y < 56; y++) setPixel(pic, 32, y, '#112233')
  await seedTouch(asset, pic)
  await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
  const { rest } = mannequinLayer((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()).document)!.layer.mannequin!
  expect(rest['arm_l_up.raise']! * rest['arm_r_up.raise']!).toBeLessThan(0)
  expect(rest['leg_l_up.raise']! * rest['leg_r_up.raise']!).toBeLessThan(0)
  expect(rest['arm_l_up.spread'] ?? 0).toBe(0)
  expect(initialPoseBase(asset.meta.initialPose)).toBe('down')
})

it('B8 팔 벌리기 시안 위의 첫 모형도 양팔을 어깨 높이에 편다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, {
    name: '기사', request: '기사', gameId: null, partRig: 'biped', initialPose: 't', mannequin: true
  })
  const pic = blankImage(64, 64)
  for (let y = 8; y < 56; y++) setPixel(pic, 32, y, '#112233')
  for (let x = 10; x < 54; x++) setPixel(pic, x, 19, '#112233')
  await seedTouch(asset, pic)
  await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
  const draft = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()
  expect(mannequinLayer(draft.document)!.layer.mannequin!.rest).toMatchObject({
    'arm_l_up.spread': 90, 'arm_r_up.spread': 90,
    'arm_l_up.raise': 0, 'arm_r_up.raise': 0, 'arm_l_lo.bend': 0, 'arm_r_lo.bend': 0
  })
})
