import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { writeExportBundle } from '../../src/core/exportBundle'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, guidePng, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, listStages, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import type { BodyPlanRef } from '../../src/shared/bodyPlan'
import { bodyPlan } from '../../src/shared/bodyPlan'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { fitWithin } from '../../src/shared/mannequinModel'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'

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

function colorsOf(...pictures: Rgba[]): string[] {
  const colors = new Set<string>()
  for (const p of pictures) {
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  }
  return [...colors]
}

/** A plan's rest pose in a quarter view, fitted inside the canvas with room around it. */
function fitFor(ref: BodyPlanRef, size: number, rest: Record<string, number>): MannequinFit {
  const fit = { ...initialFit(ref, QUARTER, blankImage(size, size)), rest }
  return { ...fit, ...fitWithin(fit, { left: 10, top: 14, right: size - 11, bottom: size - 9 }) }
}

describe.skipIf(!pythonPath)('M11b 여섯 몸: 모형 → 05 → 06 → 07 → 08, 판 고정', () => {
  let root: string
  const made = new Map<string, { assetId: string; ref: BodyPlanRef; fit: MannequinFit }>()
  const target = (assetId: string, stageId: string) => ({ root, assetId, stageId })

  const run = async (assetId: string, stageId: string, seenDraftHash: string | null = null): Promise<void> => {
    const prepared = await prepareStageRun({ target: target(assetId, stageId), worker: { type: 'app', job: 'script', name: '스크립트' }, task: { kind: 'stage' }, seenDraftHash }, { pythonPath })
    const dir = await mkdtemp(join(tmpdir(), `aixel-m11b-${stageId}-`))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${stageId}`)
  }
  const confirm = async (assetId: string, stageId: string): Promise<void> => {
    const view = await openStage(target(assetId, stageId))
    await confirmStage(target(assetId, stageId), view.draft!.documentHash)
  }

  beforeAll(async () => {
    registerBuiltinMethods()
    root = await mkdtemp(join(tmpdir(), 'aixel-m11b-flow-'))
    await createLibrary(root)
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
  })

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  for (const body of BODIES) {
    const key = 'key' in body ? body.key : 'example' in body ? body.example : body.plan.id
    it(`${body.name}: 캐릭터를 만들고 08까지 확정한다`, async () => {
      let ref: BodyPlanRef
      if ('example' in body) {
        const lib = await openLibrary(root)
        const id = await startBodyPlan(lib, { example: body.example }, '')
        const view = await openBodyPlan(lib, id)
        await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
        ref = { template: id, templateVersion: 1 }
      } else ref = { template: body.plan.id, templateVersion: body.plan.version }
      const plan = bodyPlan(ref.template, ref.templateVersion)!
      const { asset } = await createCharacter(root, {
        name: `${body.name} 시험`, request: body.name, gameId: 'q', partRig: 'custom', bodyPlan: { id: ref.template, version: ref.templateVersion },
        mannequin: true, directionSet: 'quarter'
      })
      const assetId = asset.meta.assetId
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
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(pixelDocument(SIZE, SIZE, colorsOf(picture, ne), await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')

      // 모형: the draft reads the character's plan version; put the guide's fit in and confirm.
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      await openStage(target(assetId, MANNEQUIN_STAGE))
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      expect([found.layer.mannequin.template, found.layer.mannequin.templateVersion]).toEqual([ref.template, ref.templateVersion])
      await model.saveEdit({ author: 'human', reason: '04 자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      await confirm(assetId, MANNEQUIN_STAGE)
      // 형식 5: a 모형 document of a plan other than 사람형 and 네발.
      const saved = JSON.parse(await readFile(join(asset.dir, 'stages', MANNEQUIN_STAGE, 'versions', 'v1.json'), 'utf8')).document
      expect(saved.schemaVersion).toBe(5)

      // 05 and 06 from the model: every plan part a bone, every part cut from the picture.
      await run(assetId, '05-joints')
      const skeleton = findRigLayer((await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document)!.skeleton!
      expect(skeleton.body).toBe('custom')
      expect(skeleton.bones.map((b) => b.id).sort()).toEqual(plan.parts.map((p) => p.id).sort())
      await confirm(assetId, '05-joints')
      await run(assetId, '06-parts')
      await confirm(assetId, '06-parts')

      // 07 with ne drawn (the model turned to ne, as a drawing would be), then 08 부위(ne).
      const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
      const doc = pixelDocument(SIZE, SIZE, parts.document.palette)
      doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
      doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
      doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
      await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
      await confirm(assetId, DIRECTIONS_STAGE)
      expect((await listStages({ root, assetId })).graph.stages.at(-1)).toMatchObject({ id: '08-parts-ne', inputs: [DIRECTIONS_STAGE, MANNEQUIN_STAGE] })
      await run(assetId, '08-parts-ne')
      await confirm(assetId, '08-parts-ne')
      const turned = findRigLayer((await new StageStore<PixelDocument>(asset, '08-parts-ne').latestVersion())!.document)!
      expect(turned.skeleton!.body).toBe('custom')
      made.set(key, { assetId, ref, fit })
    }, 600_000)
  }

  it('사용자 틀 v2를 확정해도 v1 캐릭터는 다시 열기, 08, 내보내기에서 v1을 읽는다', async () => {
    const dragon = made.get('dragon')!
    const lib = await openLibrary(root)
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
    const modelView = await openStage(target(dragon.assetId, MANNEQUIN_STAGE))
    expect(modelView.sendWhy ?? null).toBeNull()
    const fit = mannequinLayer((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion())!.document)!.layer.mannequin
    expect(fit.templateVersion).toBe(1)

    // 08 다시 실행: the same joints as before (the v1 neck), not the longer v2 one.
    const before = findRigLayer((await new StageStore<PixelDocument>(asset, '08-parts-ne').latestVersion())!.document)!.skeleton!
    await run(dragon.assetId, '08-parts-ne', (await openStage(target(dragon.assetId, '08-parts-ne'))).draft!.documentHash)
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
