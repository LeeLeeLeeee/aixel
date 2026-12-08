import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { exportStageOf } from '../../src/core/stages/kinds'
import { writeExportBundle } from '../../src/core/exportBundle'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, listStages, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { directionTargets, nearSides } from '../../src/core/stages/directionParts'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { findMotions, readMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { buildRigMotion, MODEL_MOTION_NOTICES } from '../../src/core/stages/rigMotion'
import { readPinned, versionRef } from '../../src/core/stages/state'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { directionSetWhy, DIRECTIONS_STAGE, partsStageDirection, withFlips } from '../../src/shared/rig'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

const QUARTER = { azimuth: 315, elevation: 30 }
const quarterFit = (): MannequinFit => ({ ...initialFit('humanoid', QUARTER, box()), rest: {} })

describe('여러 방향의 바탕 (M10f)', () => {
  it('그리지 않은 거울 방향만 뒤집기로 채운다', () => {
    expect(withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} }).flip).toEqual({ sw: 'se', nw: 'ne' })
    expect(withFlips({ set: 'quarter', base: 'se', drawn: {}, flip: { nw: 'ne' } }).flip).toEqual({ sw: 'se' })
    expect(withFlips({ set: 'top-down', base: 'e', drawn: { s: 'a', n: 'b' }, flip: {} }).flip).toEqual({ w: 'e' })
    expect(withFlips({ set: 'top-down', base: 's', drawn: { e: 'a' }, flip: {} }).flip).toEqual({ w: 'e' })
  })

  it('쿼터뷰 부위 캐릭터는 모형이 있을 때만 방향 세트를 붙인다', () => {
    const quarterGame = { view: 'top' as const, camera: 'quarter' as const }
    expect(directionSetWhy(quarterGame, true, 'quarter')).toContain('모형 단계')
    expect(directionSetWhy(quarterGame, true, 'quarter', true)).toBeNull()
    expect(partsStageDirection('08-parts-ne')).toBe('ne')
    expect(partsStageDirection('08-parts-up')).toBeNull()
    expect(partsStageDirection('06-parts')).toBeNull()
  })

  it('모형을 방향으로 돌리면 방위각만 바뀐다', () => {
    const fit = quarterFit()
    expect(fitFacing(fit, 'se', 'ne').view).toEqual({ azimuth: 225, elevation: 30 })
    expect(fitFacing(fit, 'se', 'sw').view).toEqual({ azimuth: 45, elevation: 30 })
    expect(fitFacing({ ...fit, view: { azimuth: 300, elevation: 40 } }, 'se', 'ne').view).toEqual({ azimuth: 210, elevation: 40 })
    expect(fitFacing(fit, 'se', 'ne').scale).toBe(fit.scale)
  })

  it('방향 그림의 키와 발 줄은 투영이 바뀐 만큼 기준 그림에서 바뀐다', () => {
    const fit = { ...initialFit('quadruped', { azimuth: 270, elevation: 50 }, box()), rest: {} }
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const targets = directionTargets(fit, 'e', ['e', 's', 'n'], picture)
    // The base keeps its own box.
    let top = 64, bottom = -1
    for (let i = 0; i < 64 * 64; i++) if (picture.data[i * 4 + 3]) { top = Math.min(top, Math.floor(i / 64)); bottom = Math.max(bottom, Math.floor(i / 64)) }
    expect(targets.e).toMatchObject({ height: bottom - top + 1, bottom: bottom + 1 })
    // Seen end-on at 50°, the long body runs up the screen, so s and n differ from the side view.
    expect(targets.s!.height).not.toBe(targets.e!.height)
    expect(targets.n!.height).not.toBe(targets.e!.height)
  })

  it('가까운 쪽 팔다리를 투영 깊이로 말한다', () => {
    const fit = quarterFit()
    expect(nearSides(fitFacing(fit, 'se', 'se'))).toEqual(['오른팔(오른 위팔)', '오른다리(오른 허벅지)'])
    expect(nearSides(fitFacing(fit, 'se', 'sw'))).toEqual(['왼팔(왼 위팔)', '왼다리(왼 허벅지)'])
  })
})

const walk = (doc: MotionDoc): MotionDoc => ({
  ...doc, name: '걷기', loop: true, travel: 0, hit: null,
  cuts: [1, 2].map((n) => ({ id: `c${n}`, label: `컷 ${n}`, ms: 120 + n * 10 })),
  keys: { c1: { pose: { 'arm_r_up.raise': 20, 'arm_l_up.raise': -20 }, ease: 'step' }, c2: { pose: { 'arm_r_up.raise': -20, 'arm_l_up.raise': 20 }, ease: 'step' } }
})

const rigIn = (doc: PixelDocument): RigPartLayer => findRigLayer(doc)!

/**
 * A quarter-view biped whose 04 is its model's own picture at se: 모형, 05 and 06 from the model, a 07 whose ne picture is
 * the model turned to ne (as a drawing would be), then 08 부위(ne), a model motion in both directions and the export.
 */
describe.skipIf(!pythonPath)('쿼터뷰 두발: 07 → 08 → 방향 동작 → 내보내기 (M10f)', () => {
  let root: string
  let lib: Library
  let assetId: string
  const target = (stageId: string) => ({ root, assetId, stageId })

  beforeAll(async () => {
    registerBuiltinMethods()
    root = await mkdtemp(join(tmpdir(), 'aixel-m10f-'))
    lib = await createLibrary(root)
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    const { asset } = await createCharacter(root, { name: '쿼터 두발', request: '오른쪽 아래를 보는 사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
    assetId = asset.meta.assetId
    const fit = quarterFit()
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const colors = new Set<string>()
    for (const p of [picture, guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })]) {
      for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
    }
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await model.readDraft()
    const found = mannequinLayer(draft.document)!
    await model.saveEdit({ author: 'human', reason: '04 자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
    await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
    for (const id of ['05-joints', '06-parts']) {
      const prepared = await prepareStageRun({ target: target(id), worker: { type: 'app', job: 'script', name: '관절' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
      const dir = await mkdtemp(join(tmpdir(), `aixel-m10f-${id}-`))
      await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${id}`)
      await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
    }
  }, 600_000)

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('07을 확정하면 그린 방향마다 08 부위가 생기고, 08은 07 그림을 칸 그대로 나눈다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = await new StageStore<PixelDocument>(asset, '06-parts').latestVersion()
    const fit = quarterFit()
    const ne = guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })
    const doc = pixelDocument(64, 64, parts!.document.palette)
    doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
    doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
    const store = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await store.createDraft(doc, 'human', { inputs: [versionRef(asset, parts!)], startedFrom: null })
    await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
    expect((await openAsset(await openLibrary(root), assetId)).meta.directionParts).toEqual(['ne'])
    const listed = await listStages({ root, assetId })
    expect(listed.graph.stages.at(-1)).toMatchObject({ id: '08-parts-ne', label: '08 부위(ne)', inputs: [DIRECTIONS_STAGE, MANNEQUIN_STAGE] })

    const prepared = await prepareStageRun({ target: target('08-parts-ne'), worker: { type: 'app', job: 'script', name: '부위' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await mkdtemp(join(tmpdir(), 'aixel-m10f-08-'))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), 'r-08')
    const view = await openStage(target('08-parts-ne'))
    const recompose = view.checks!.checks.find(({ id }) => id === 'recompose')!
    expect(recompose).toMatchObject({ ok: true, amount: '0칸' })
    const layer = rigIn((await new StageStore<PixelDocument>(asset, '08-parts-ne').readDraft()).document)
    // Joints come from the model turned to ne. Facing ne, the right side points se, toward the camera.
    expect(layer.skeleton!.bones.find(({ id }) => id === 'arm_r_up')!.side).toBe('near')
    expect(layer.skeleton!.bones.find(({ id }) => id === 'arm_l_up')!.side).toBe('far')
    expect(layer.parts.length).toBeGreaterThan(8)
    await confirmStage(target('08-parts-ne'), view.draft!.documentHash)
  }, 600_000)

  it('모형 동작은 방향마다 리그 동작이 되고, 내보내기에 of와 dir이 붙는다', async () => {
    const motionId = await startMotion(await openLibrary(root), 'humanoid-stand')
    let doc = await openLibraryDoc(await openLibrary(root), 'motion', motionId)
    doc = await actLibraryDoc(await openLibrary(root), 'motion', motionId, { type: 'edit', hash: doc.hash, reason: '시험', document: walk(doc.document as MotionDoc) })
    await actLibraryDoc(await openLibrary(root), 'motion', motionId, { type: 'confirm', hash: doc.hash })
    await createModelMotion({ root, assetId }, { motionId, name: '걷기' }, options)
    const asset = await openAsset(await openLibrary(root), assetId)
    const motions = await findMotions(asset)
    expect(motions.map(({ settings }) => [settings.request.name, settings.dir ?? null, settings.of ?? null, settings.source.stageId]).sort()).toEqual([
      ['걷기', null, null, '06-parts'], ['걷기-ne', 'ne', '걷기', '08-parts-ne']
    ])
    // Each motion's model is the one turned to its direction.
    const turned = motions.find(({ settings }) => settings.dir === 'ne')!
    expect(turned.settings.model!.mannequin.stageId).toBe(MANNEQUIN_STAGE)
    for (const { stage } of motions) {
      const settings = await readMotion(stage)
      const setup = (await readPinned(asset, settings.source)).document
      const document = pixelDocument(setup.width, setup.height, setup.palette)
      document.frames = settings.plan.rows.map(({ durationMs }, i) => ({ id: settings.model!.cutIds[i], durationMs }))
      document.layers = [{ ...structuredClone(rigIn(setup)), frames: {}, poses: {} }]
      document.ramps = setup.ramps
      const dir = await mkdtemp(join(tmpdir(), 'aixel-m10f-build-'))
      const built = await buildRigMotion({ asset, setup, document, plan: settings.plan as never, cuts: document.frames.map((f) => f.id), notices: MODEL_MOTION_NOTICES }, dir, options, null)
      await stage.replaceDraft(built.document, 'human', { inputs: [settings.source, settings.model!.mannequin], startedFrom: settings.source }, null)
      await stage.commitVersion('human')
    }
    expect(await exportStageOf(asset)).toBe('06-parts')
    const written = await writeExportBundle(await openLibrary(root), assetId, options)
    const assetJson = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(assetJson.directions).toEqual({ set: 'quarter', base: 'se', drawn: ['se', 'ne'], flip: { sw: 'se', nw: 'ne' } })
    expect(assetJson.motions['걷기-ne']).toMatchObject({ of: '걷기', dir: 'ne', frameCount: 2, durations: [130, 140], loop: true })
    expect(assetJson.motions['걷기']).not.toHaveProperty('of')
    expect(written.exportJson.motions['걷기-ne'].cutIds).toEqual(['c1', 'c2'])
    expect(Object.keys(written.exportJson.files)).toEqual(expect.arrayContaining(['걷기.png', '걷기-ne.png', '기준그림-ne.png']))
    expect(written.olderSourceMotions).toEqual([])
  }, 600_000)
})
