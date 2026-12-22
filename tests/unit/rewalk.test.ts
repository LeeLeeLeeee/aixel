import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { addLibraryMotion, actLibraryDoc, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages/character'
import { confirmMotionGroup, motionGroup } from '../../src/core/stages/motionGroup'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { poseSession } from '../../src/core/stages/motionPose'
import { readPolish, recordPolish, savePolish } from '../../src/core/stages/motionPolishState'
import { prepareMotionRun } from '../../src/core/stages/motionRuns'
import { latestReference, listMotions, motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import type { PoseAction } from '../../src/shared/motionPose'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { DIRECTIONS_STAGE, directionPartsStage, withFlips, type Direction } from '../../src/shared/rig'
import { quarterBipedStages } from '../fixtures/quarterBiped'
import { colorsOf, confirmTestFit, seedTouch } from '../fixtures/rigCharacter'
import { requirePrereqs } from '../testPrereqs'
import { tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const runs = { assetRuns: async () => [] }

/** A top-down person with 모형, 05, 06 and the 08 of `dirs` confirmed. */
async function walker(camera: 'top-down' | 'quarter' = 'top-down', dirs: Direction[] = ['e']) {
  const lib = await tempLibrary()
  await writeJsonAtomic(join(lib.root, 'profiles', 'top.json'), {
    schemaVersion: 1, gameId: 'top', version: 1, view: 'top', camera, referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '돌쇠', request: '사람', gameId: 'top', partRig: 'biped', mannequin: true })
  const { assetId } = asset.meta
  const box = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit: MannequinFit = { ...initialFit('humanoid', { azimuth: 0, elevation: 50 }, box), rest: { 'leg_l_up.spread': 12, 'leg_r_up.spread': 12 } }
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  await seedTouch(asset, picture, colorsOf(picture))
  await confirmTestFit(asset, fit)
  const { run } = quarterBipedStages(lib, pythonPath!, assetId)
  await run('05-joints')
  await run('06-parts')
  const made = await openAsset(lib, assetId)
  made.meta.directionParts = dirs
  await saveAssetMeta(made)
  const parts = (await latestReference(made, 'rig'))!
  for (const dir of dirs) {
    const turned = new StageStore<PixelDocument>(made, directionPartsStage(dir))
    await turned.createDraft(parts.document, 'human', { inputs: parts.inputs, startedFrom: null })
    await turned.commitVersion('human')
  }
  if (dirs.includes('n')) {
    // The bundle takes a direction's motion only with its picture.
    const drawn = pixelDocument(64, 64, parts.document.palette)
    const blob = await made.blobs.put(encodePng(picture), 'png')
    drawn.frames = dirs.map(dir => ({ id: `dir-${dir}`, durationMs: 100 }))
    drawn.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: Object.fromEntries(dirs.map(dir => [`dir-${dir}`, { image: blob, x: 0, y: 0, z: 0 }])) }]
    drawn.directions = withFlips({ set: 'top-down', base: 's', drawn: Object.fromEntries(dirs.map(dir => [dir, `dir-${dir}`])), flip: {} })
    const directions = new StageStore<PixelDocument>(made, DIRECTIONS_STAGE)
    await directions.createDraft(drawn, 'human', { inputs: [versionRef(made, parts)], startedFrom: null })
    await directions.commitVersion('human')
  }
  const target = { root: lib.root, assetId }
  const reopen = () => openAsset(lib, assetId)
  const stageOf = async (name: string) => {
    const now = await reopen()
    return new StageStore<PixelDocument>(now, motionStageId(now.meta.motions[name]))
  }
  const pose = (action: PoseAction) => poseSession(target, action, options)
  const summary = async (name = '걷기') => (await listMotions(target)).motions.find(m => m.name === name)!
  const bundle = async () => {
    const { dir, exportJson } = await writeExportBundle(lib, assetId)
    const { motions } = await readJson(join(dir, 'asset.json')) as { motions: Record<string, unknown> }
    const back = dirs.includes('n') && { sheet: await readFile(join(dir, '걷기-n.png')), layout: motions['걷기-n'], motion: exportJson.motions['걷기-n'] }
    return { sheet: await readFile(join(dir, '걷기.png')), layout: motions['걷기'], motion: exportJson.motions['걷기'], back }
  }
  /** Every file of a motion: settings, draft, edits, polish and 판. `exported` only counts the bundles made here. */
  const files = async (name: string) => {
    const { dir } = await stageOf(name)
    const found = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(f => f.isFile() && !f.parentPath.endsWith('/exported')).map(f => join(f.parentPath, f.name)).sort()
    return Promise.all(found.map(async path => [path, await readFile(path, 'utf8')]))
  }
  return { dirs, files, lib, fit, target, reopen, stageOf, pose, summary, bundle }
}
type Walker = Awaited<ReturnType<typeof walker>>

const timed = (doc: MotionDoc): MotionDoc => ({ ...doc, cuts: doc.cuts.map((c, i) => ({ ...c, ms: 100 + i * 10 })) })

/** The path before the pose screen: a library motion built right away and its cuts drawn (「달이」, 「돌쇠」). */
async function drawnWalk({ dirs, lib, fit, target, stageOf }: Walker, id = 'humanoid-walk', change = (doc: MotionDoc) => doc) {
  const t = templateById(id)!
  const doc = change(templateMotion(t, { ...defaultValues(t), ...(id === 'humanoid-walk' && { cuts: 8 }) }, basisOf(fit)))
  const saved = await addLibraryMotion(lib, id, { ...doc, name: '걷기' }, true)
  await createModelMotion(target, { name: '걷기', motionId: saved.id, version: saved.version! }, options)
  for (const name of ['걷기', ...dirs.map(d => `걷기-${d}`)]) {
    const stage = await stageOf(name)
    const settings = await readMotion(stage)
    const parts = (await latestReference(stage.asset, 'rig', settings.dir))!
    const image = blankImage(64, 64)
    for (let y = 20; y < 60; y++) for (let x = 28; x < 36; x++) setPixel(image, x, y, parts.document.palette[0])
    const drawn = pixelDocument(64, 64, parts.document.palette)
    drawn.frames = doc.cuts.map(c => ({ id: c.id, durationMs: c.ms }))
    drawn.tags = [{ name, from: 'c1', to: doc.cuts.at(-1)!.id, direction: 'forward', repeat: 0 }]
    const blob = await stage.asset.blobs.put(encodePng(image), 'png')
    drawn.layers = [{ id: 'drawn', kind: 'pixel', name: '그림', visible: true, cels: Object.fromEntries(doc.cuts.map(c => [c.id, { image: blob, x: 0, y: 0, z: 0 }])) }]
    await stage.createDraft(drawn, 'human', { inputs: [settings.source, settings.model!.mannequin], startedFrom: settings.source })
    await stage.commitVersion('human')
  }
  return { doc, saved }
}

/** Takes every cut of a polish as it was sent, without an AI. */
async function polishAll({ target, stageOf }: Walker, name: string) {
  const stage = await stageOf(name)
  const cuts = (await readMotion(stage)).model!.cutIds
  const seen = await stage.hasDraft() ? (await openMotion({ ...target, stageId: stage.stageId })).draftHash : null
  const { polish } = await prepareMotionRun({ target: { ...target, stageId: stage.stageId }, task: { kind: 'stage', polish: { cuts } }, seenDraftHash: seen,
    worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } } }, options)
  await savePolish(stage, recordPolish(await readPolish(stage), polish!, cuts, polish!.raw, polish!.shaded, 'codex'))
}

async function confirmPictures(w: Walker, dirs: Direction[] = ['s', 'e']) {
  const target = { ...w.target, stageId: (await w.stageOf('걷기')).stageId }
  const group = await motionGroup(target, runs)
  expect(group.ready.map(d => d.dir)).toEqual(dirs)
  expect(group.waiting).toEqual([])
  const { failed } = await confirmMotionGroup(target, group.hash, group.ready.some(d => d.issues), '시험', runs)
  expect(failed).toEqual([])
}

describe.skipIf(!pythonPath)('이미 만든 걷기를 새 걷기로 다시 만들기 (W117)', () => {
  it('라이브러리에서 그린 걷기: 확정 전에는 그대로, 되돌리면 전 상태, 확정하면 같은 자리의 다음 판', async () => {
    const w = await walker('top-down', ['e', 'n'])
    const { doc } = await drawnWalk(w, 'humanoid-walk', timed)
    const back = await w.files('걷기-n')
    expect((await w.summary()).rewalk).toEqual({})
    expect((await w.summary('걷기-e')).rewalk).toBeUndefined()
    const before = await w.bundle()
    const stage = await w.stageOf('걷기')
    const old = { settings: await readMotion(stage), draft: (await stage.readDraft()).document, meta: (await w.reopen()).meta.motions }

    const made = await w.pose({ type: 'rewalk', name: '걷기' })
    const next = made.view!.document as MotionDoc
    expect(next.cuts.map(c => c.ms)).toEqual(doc.cuts.map(c => c.ms))
    expect(made.copies.at(-1)).toMatchObject({ name: '걷기', frontWalk: true, sideWalk: true })
    expect((await w.summary()).rewalk).toEqual({ poseId: made.view!.id })
    expect(await readMotion(stage)).toEqual(old.settings)
    expect(await w.bundle()).toEqual(before)

    // 버리면 처음과 같다.
    await w.pose({ type: 'discard', id: made.view!.id })
    expect((await w.summary()).rewalk).toEqual({})

    const again = await w.pose({ type: 'rewalk', name: '걷기' })
    const done = await w.pose({ type: 'confirm', id: again.view!.id, hash: again.view!.hash })
    expect(done.directions.filter(d => d.registered).map(d => d.dir)).toEqual(['s', 'e'])
    expect(done.directions.filter(d => d.kept).map(d => d.dir)).toEqual(['n'])
    expect(await w.files('걷기-n')).toEqual(back)
    expect((await w.reopen()).meta.motions).toEqual(old.meta)
    expect((await readMotion(stage)).model).toMatchObject({ motionId: again.view!.id, newWalk: true })
    expect((await w.summary()).rewalk).toBeUndefined()
    expect((await w.summary()).poseId).toBe(again.view!.id)
    // 새 그림을 확정하기 전에는 지금 걷기가 나간다.
    expect(await w.bundle()).toEqual(before)

    await stage.undo()
    expect(await readMotion(stage)).toEqual(old.settings)
    expect((await stage.readDraft()).document).toEqual(old.draft)
    expect((await w.summary()).rewalk).toEqual({ poseId: again.view!.id })
    // 한 방향만 되돌린 뒤 다시 확정해도 이어진다.
    const reopened = await w.pose({ type: 'open', id: again.view!.id })
    await w.pose({ type: 'confirm', id: reopened.view!.id, hash: reopened.view!.hash })

    for (const name of ['걷기', '걷기-e']) await polishAll(w, name)
    await confirmPictures(w)
    expect(await stage.listVersions()).toEqual([1, 2])
    expect((await stage.readVersion(1)).document).toEqual(old.draft)
    const after = await w.bundle()
    expect(after.motion).toEqual(before.motion)
    expect(after.sheet.equals(before.sheet)).toBe(false)
    // 뒷모습은 초안, 설정, 판, 묶음의 그림까지 그대로다.
    expect(await w.files('걷기-n')).toEqual(back)
    expect(after.back).toEqual(before.back)
  }, 600_000)

  it('자세에서 만든 옛 걷기: 다듬은 그림과 손질이 남고 다시 다듬을 수 있다', async () => {
    const w = await walker('top-down', ['e', 'n'])
    const first = await w.pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    const look = join((await w.reopen()).dir, 'motion-look.json')
    const saved = await readJson(look) as { copies: object[] }
    const { frontWalk: _f, sideWalk: _s, ...plain } = saved.copies[0] as Record<string, unknown>
    await writeJsonAtomic(look, { ...saved, copies: [plain] })
    const opened = await w.pose({ type: 'open', id: first.view!.id })
    await w.pose({ type: 'confirm', id: opened.view!.id, hash: opened.view!.hash })
    for (const name of ['걷기', '걷기-e', '걷기-n']) await polishAll(w, name)
    await confirmPictures(w, ['s', 'e', 'n'])
    const back = await w.files('걷기-n')
    const stage = await w.stageOf('걷기')
    const layers = (await stage.readDraft()).document.layers
    const index = layers.findIndex(l => l.kind === 'pixel' && l.cels.c1)
    const layer = layers[index]
    if (layer.kind !== 'pixel') throw new Error('그림 층이 없습니다.')
    await stage.saveEdit({ author: 'human', reason: '손질', baseHash: (await openMotion({ ...w.target, stageId: stage.stageId })).draftHash!,
      changes: [{ type: 'value', path: ['layers', index, 'cels', 'c1', 'x'], before: layer.cels.c1.x, after: layer.cels.c1.x + 1 }] })
    const old = { draft: (await stage.readDraft()).document, polish: await readPolish(stage), settings: await readMotion(stage) }
    const before = await w.bundle()

    const made = await w.pose({ type: 'rewalk', name: '걷기' })
    await w.pose({ type: 'confirm', id: made.view!.id, hash: made.view!.hash })
    const view = await openMotion({ ...w.target, stageId: stage.stageId })
    expect(view.polish!.frames.every(f => !f.received && !f.hand)).toBe(true)
    expect(await w.bundle()).toEqual(before)
    await stage.undo()
    expect({ draft: (await stage.readDraft()).document, polish: await readPolish(stage), settings: await readMotion(stage) }).toEqual(old)
    await stage.redo()

    for (const name of ['걷기', '걷기-e']) await polishAll(w, name)
    await confirmPictures(w)
    expect((await w.bundle()).motion).toEqual(before.motion)
    expect((await w.bundle()).back).toEqual(before.back)
    expect(await w.files('걷기-n')).toEqual(back)
    // 새 걷기를 다시 고쳐 확정해도 새 모습이 남는다.
    const now = await w.pose({ type: 'open', id: made.view!.id })
    const doc = now.view!.document as MotionDoc
    const pose = { ...doc.keys.c2.pose, 'arm_l_up.raise': 35 }
    const edited = await actLibraryDoc(w.lib, 'motion', now.view!.id, { type: 'edit', hash: now.view!.hash, reason: '팔', document: { ...doc, keys: { ...doc.keys, c2: { ...doc.keys.c2, pose } } } })
    await w.pose({ type: 'confirm', id: now.view!.id, hash: edited.hash })
    expect((await readMotion(stage)).model).toMatchObject({ version: 2, newWalk: true })
    expect(await w.files('걷기-n')).toEqual(back)
    // 남긴 뒷모습은 전 사본에서 따로 고칠 수 있고, 새 걷기는 그대로다.
    const front = await w.files('걷기')
    const kept = await w.pose({ type: 'open', id: first.view!.id })
    expect(kept.directions.filter(d => d.kept).map(d => d.dir)).toEqual(['s', 'e'])
    const was = kept.view!.document as MotionDoc
    const turned = await actLibraryDoc(w.lib, 'motion', first.view!.id, { type: 'edit', hash: kept.view!.hash, reason: '팔', document: { ...was, keys: { ...was.keys, c2: { ...was.keys.c2, pose } } } })
    await w.pose({ type: 'confirm', id: first.view!.id, hash: turned.hash })
    expect((await readMotion(await w.stageOf('걷기-n'))).model).toMatchObject({ motionId: first.view!.id, version: 2 })
    expect(await w.files('걷기')).toEqual(front)
  }, 600_000)

  it('손으로 고친 자세가 있으면 미리 알 수 있고, 시간만 고친 것은 이어 받는다', async () => {
    const w = await walker()
    const { saved } = await drawnWalk(w, 'humanoid-walk', doc => ({ ...doc, keys: { ...doc.keys, c2: { ...doc.keys.c2, pose: { ...doc.keys.c2.pose, 'arm_l_up.raise': 40 } } } }))
    expect((await w.summary()).rewalk).toEqual({ edited: true })
    const shared = await openLibraryDoc(w.lib, 'motion', saved.id)
    const made = await w.pose({ type: 'rewalk', name: '걷기' })
    expect((made.view!.document as MotionDoc).keys.c2.pose['arm_l_up.raise']).not.toBe(40)
    expect(await openLibraryDoc(w.lib, 'motion', saved.id)).toEqual(shared)
  }, 300_000)

  it('새 걷기, 다른 동작, 쿼터뷰에는 없다', async () => {
    const fresh = await walker()
    const { view } = await fresh.pose({ type: 'create', name: '걷기', request: '', template: 'humanoid-walk' })
    await fresh.pose({ type: 'confirm', id: view!.id, hash: view!.hash })
    expect((await fresh.summary()).rewalk).toBeUndefined()
    await expect(fresh.pose({ type: 'rewalk', name: '걷기' })).rejects.toThrow('새 걷기로 다시 만들 수 없는 동작입니다.')
    const run = await walker()
    await drawnWalk(run, 'humanoid-run')
    expect((await run.summary()).rewalk).toBeUndefined()
    const quarter = await walker('quarter')
    await drawnWalk(quarter)
    expect((await quarter.summary()).rewalk).toBeUndefined()
  }, 600_000)
})
