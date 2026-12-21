import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, libraryVersions, listMannequinLibrary, openLibraryDoc, readLibraryVersion, startMotion } from '../../src/core/mannequinLibrary'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { createCharacter, PARTS } from '../../src/core/stages/character'
import { templateMade } from '../../src/core/stages/modelMotion'
import { keyEditDraft, pickInfo, readPick, replanPick, resumePick, startPick, tryCut } from '../../src/core/stages/motionPick'
import { createMotion, discardMotionDraft, findMotions, readMotion, settingsPath } from '../../src/core/stages/motions'
import * as rigMotion from '../../src/core/stages/rigMotion'
import { versionRef } from '../../src/core/stages/state'
import { drawPoseFit, guideImage } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, pixelAt, setPixel } from '../../src/core/png'
import { wheelRadius } from '../../src/shared/bodyMotion'
import { bodyDefaultsFor } from '../../src/shared/bodyMotionDefaults'
import { defaultMotions, type MotionDoc } from '../../src/shared/mannequinMotion'
import { posedModel, projectJoints } from '../../src/shared/mannequinModel'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { DIRECTIONS_STAGE, directionPartsStage } from '../../src/shared/rig'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { quarterBiped, quarterBipedStages } from '../fixtures/quarterBiped'
import { confirmTestFit, confirmTestStage, runTestRigStage, seedTouch } from '../fixtures/rigCharacter'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// M11d-2 리뷰 2, 3, 4: 「이 캐릭터에 짓기」 checks the names before it saves a library motion, adds a direction whose
// 08 was confirmed after the press started (from the same motion 판), and builds a library motion from the 판 asked.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

const copyMotionNames = libraryBaseline(async () => null)

it('몸 틀마다 같은 이름의 확정 동작을 따로 센다', async () => {
  const { lib } = await copyMotionNames()
  const human = defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc
  const animal = defaultMotions('quadruped').find(({ id }) => id === 'quadruped-walk')!.doc
  const saved = await addLibraryMotion(lib, 'humanoid-walk', { ...human, name: '걷기' }, true)
  const other = await addLibraryMotion(lib, 'quadruped-walk', { ...animal, name: '걷기' }, true)
  const repeat = await addLibraryMotion(lib, 'quadruped-walk', { ...animal, name: '걷기' }, true)

  expect((await openLibraryDoc(lib, 'motion', saved.id)).document.name).toBe('걷기')
  expect((await openLibraryDoc(lib, 'motion', other.id)).document.name).toBe('걷기')
  expect((await openLibraryDoc(lib, 'motion', repeat.id)).document.name).toBe('걷기 2')
})

describe.skipIf(!pythonPath)('M11d-2 짓기 기록: 이름 먼저, 나중 08, 판 고정', () => {
  let lib: Library
  let assetId: string
  let confirmNe: () => Promise<void>
  let walk: MotionDoc

  const copyCharacter = libraryBaseline(async (lib) => {
    const { assetId } = await quarterBiped(lib, pythonPath!, { ne: false })
    return assetId
  })

  async function prepareCharacter(ne = false) {
    const copy = await copyCharacter()
    lib = copy.lib
    assetId = copy.ids
    const stages = quarterBipedStages(lib, pythonPath!, assetId, { ne: false })
    confirmNe = stages.confirmNe
    if (ne) await confirmNe()
    const template = templateById('humanoid-walk')!
    walk = templateMotion(template, defaultValues(template), basisOf(stages.fit))
  }

  const target = () => ({ root: lib.root, assetId })
  const templateMotions = async () => (await listMannequinLibrary(lib)).filter(({ kind, id }) => kind === 'motion' && id.startsWith('humanoid-walk-')).length

  it('이름이 안 되면 라이브러리에 아무것도 남기지 않는다(방향 동작 이름이 겹쳐도)', async () => {
    await prepareCharacter()
    await expect(startPick(target(), { name: '.', motion: { kind: 'template', doc: walk } }, options)).rejects.toThrow('PNG 파일 이름')
    await createMotion(target(), { name: '달리기-ne', description: '먼저 있던 동작', frameCount: 1, loop: true })
    await expect(startPick(target(), { name: '달리기', motion: { kind: 'template', doc: walk } }, options)).rejects.toThrow('같은 이름의 동작이 있습니다: 달리기-ne')
    expect(await templateMotions()).toBe(0)
  }, 600_000)

  function blockedWalk(name: string): MotionDoc {
    const first = walk.cuts[0]
    const middle = walk.cuts.find(({ id }) => id !== first.id && walk.keys[id])!
    const last = { ...first, id: 'repeat-first' }
    return {
      ...walk, name, from: undefined, travel: 0, loop: true,
      cuts: [first, middle, last], keys: { [first.id]: walk.keys[first.id], [middle.id]: walk.keys[middle.id], [last.id]: walk.keys[first.id] }
    }
  }

  it('저장된 계획에서 반복 경계 그림을 되살리고 지정 삭제를 확인한 뒤 고른 컷만 남긴다', async () => {
    await prepareCharacter()
    const name = '반복 시험'
    const original = blockedWalk(name)
    const [first, middle, last] = original.cuts
    const strike = { ...middle, id: 'strike' }
    const doc: MotionDoc = {
      ...original, cuts: [first, middle, strike, last], keys: { ...original.keys, [strike.id]: original.keys[middle.id] },
      hit: { cutId: strike.id, chain: 'arm_r' }
    }
    const { id } = await addLibraryMotion(lib, 'humanoid-walk', doc, true)
    const { job } = await startPick(target(), { name, motion: { kind: 'library', id, version: 1 } }, options)
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, job.stages[0].stageId)
    const parts = (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())!
    const [step] = (await readPick(target(), name))!.steps
    expect(step).toMatchObject({ state: 'stopped', planBlocked: true, replan: { cuts: [
      { id: first.id, pose: true, hit: false }, { id: middle.id, pose: true, hit: false },
      { id: strike.id, pose: true, hit: true }, { id: last.id, pose: true, hit: false }
    ] } })
    expect(step.loop).toHaveLength(2)
    const [firstImage, lastImage] = step.loop!.map((url) => decodePng(Buffer.from(url.split(',')[1], 'base64')))
    expect(firstImage).toMatchObject({ width: parts.document.width, height: parts.document.height })
    expect(lastImage).toEqual(firstImage)
    expect(await stage.hasDraft()).toBe(false)

    const settings = await readMotion(stage)
    await writeJsonAtomic(settingsPath(stage), { ...settings, model: { ...settings.model, loop: undefined } })
    const [recovered] = (await readPick(target(), name, options))!.steps
    expect(recovered.loop).toEqual(step.loop)
    expect(recovered.replan).toEqual(step.replan)

    const change = { stageId: stage.stageId, hash: recovered.replan!.hash, keep: [middle.id, last.id] }
    const confirmLoss = vi.fn(async () => false)
    expect(await replanPick(target(), name, change, options, confirmLoss)).toBe(false)
    expect(confirmLoss).toHaveBeenCalledWith([
      { id: first.id, number: 1, label: first.label, pose: true, hit: false },
      { id: strike.id, number: 3, label: strike.label, pose: true, hit: true }
    ])
    expect(await readMotion(stage)).toEqual({ ...settings, model: { ...settings.model, loop: undefined } })
    expect(await replanPick(target(), name, change, options, async () => true)).toBe(true)
    expect(await readPick(target(), name)).toMatchObject({ name, stages: job.stages })
    const shortened = (await readMotion(stage)).model!
    expect(shortened.cutIds).toEqual(change.keep)
    const saved = await readLibraryVersion(lib, 'motion', shortened.motionId, shortened.version) as MotionDoc
    expect(saved.hit).toBeNull()
    expect(saved.keys).toEqual({ [middle.id]: doc.keys[middle.id], [last.id]: doc.keys[last.id] })
    expect((await readPick(target(), name))!.steps[0].loop).toBeUndefined()
  }, 600_000)

  it('실제 그림이 같은 2컷도 반복 경계에서 막힌다', async () => {
    await prepareCharacter()
    const name = '같은 그림 두 컷'
    const doc = blockedWalk(name)
    const [first, , last] = doc.cuts
    const { id } = await addLibraryMotion(lib, 'humanoid-walk', {
      ...doc, cuts: [first, last], keys: { [first.id]: doc.keys[first.id], [last.id]: doc.keys[last.id] }
    }, true)
    await startPick(target(), { name, motion: { kind: 'library', id, version: 1 } }, options)
    const [step] = (await readPick(target(), name))!.steps
    expect(step).toMatchObject({ state: 'stopped', planBlocked: true })
    expect(step.text).toContain('2번이 1번과 같음')
    expect(step.loop).toHaveLength(2)
    expect(step.loop![0]).toEqual(step.loop![1])
  }, 600_000)

  it('기준 방향을 확정한 뒤 나중에 막힌 방향의 계획만 줄인다', async () => {
    await prepareCharacter()
    const name = '나중 방향의 반복 시험'
    const original = blockedWalk(name)
    const [first, middle, last] = original.cuts
    const rest = { pose: {}, ease: 'linear' } as const
    const doc: MotionDoc = { ...original, ground: 'none', keys: {
      [first.id]: rest, [middle.id]: { ...rest, pose: { 'root.z': 0.12 } }, [last.id]: rest
    } }
    const { id } = await addLibraryMotion(lib, 'humanoid-walk', doc, true)
    const { job } = await startPick(target(), { name, motion: { kind: 'library', id, version: 1 } }, options)
    expect(job.stages.map(({ dir }) => dir)).toEqual([null])
    const asset = await openAsset(lib, assetId)
    const base = new StageStore<PixelDocument>(asset, job.stages[0].stageId)
    const parts = (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())!
    const draft = await base.createDraft(parts.document, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
    const confirmed = await base.commitVersion('human')
    await confirmNe()
    await resumePick(target(), name, options)

    const basePlan = await readMotion(base)
    const turned = (await readPick(target(), name))!.steps.find(({ dir }) => dir === 'ne')!
    expect(turned.loop).toHaveLength(2)
    const turnedStage = new StageStore<PixelDocument>(asset, turned.stageId)
    const blocked = await readMotion(turnedStage)
    const keep = doc.cuts.slice(0, 2).map(({ id }) => id)
    expect(await replanPick(target(), name, { stageId: turned.stageId, hash: turned.replan!.hash, keep }, options, async () => true)).toBe(true)
    const revised = await readMotion(turnedStage)
    expect(revised.model?.cutIds).toEqual(keep)
    expect(revised.plan.rig?.poses).toEqual(blocked.plan.rig?.poses.slice(0, 2))
    expect((await readPick(target(), name))!.steps.find(({ dir }) => dir === 'ne')?.loop).toBeUndefined()
    expect(await readMotion(base)).toEqual(basePlan)
    expect(await base.readDraft()).toEqual(draft)
    expect(await base.latestVersion()).toEqual(confirmed)
  }, 600_000)

  it('확정한 동작은 초안 버리기에서 실행이나 이름을 지우지 않는다', async () => {
    await prepareCharacter()
    const asset = await openAsset(lib, assetId)
    const stage = (await findMotions(asset)).find(({ settings }) => settings.request.name === '서기')!.stage
    const parts = (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())!
    await stage.createDraft(parts.document, 'human', { inputs: [versionRef(asset, parts)], startedFrom: null })
    const confirmed = await stage.commitVersion('human')
    const checkRuns = vi.fn(async () => undefined)

    await expect(discardMotionDraft({ ...target(), stageId: stage.stageId }, checkRuns)).rejects.toThrow('확정했거나 보낸 동작')
    expect(checkRuns).not.toHaveBeenCalled()
    expect(await stage.latestVersion()).toEqual(confirmed)
    expect((await openAsset(lib, assetId)).meta.motions).toEqual(asset.meta.motions)
  }, 600_000)

  it('08 작업본은 나중에 짓고, 같은 이름으로 다시 누르면 처음 동작 판을 이어 간다', async () => {
    await prepareCharacter()
    const asset = await openAsset(lib, assetId)
    const parts = (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())!
    const directions = (await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion())!
    const ne = new StageStore<PixelDocument>(asset, directionPartsStage('ne'))
    // Reuse a rig document to exercise the 08 draft/version gate without generating direction art.
    await ne.createDraft(parts.document, 'human', { inputs: [...parts.inputs, versionRef(asset, directions)], startedFrom: null })
    const check = vi.spyOn(rigMotion, 'probeRigPlan').mockResolvedValue({ rows: [], failures: [] })
    try {
      const request = { name: '걷기', motion: { kind: 'template', doc: walk } } as const
      const { job } = await startPick(target(), request, options)
      expect(job.later).toEqual(['ne'])
      expect(job.stages.map(({ dir }) => dir)).toEqual([null])
      expect(await resumePick(target(), request.name, options)).toEqual({ job, resumed: true })

      const { id, version } = job.motion
      const opened = await openLibraryDoc(lib, 'motion', id)
      const v2 = { ...walk, name: request.name, cuts: walk.cuts.map((cut) => ({ ...cut, ms: cut.ms + 20 })) }
      const edited = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: opened.hash, reason: '느리게', document: v2 })
      await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: edited.hash })
      expect(await libraryVersions(lib, 'motion', id)).toEqual([version, version + 1])

      await ne.commitVersion('human')
      const { job: next, resumed } = await resumePick(target(), request.name, options)
      expect(resumed).toBe(true)
      expect(next.later).toEqual([])
      expect(next.stages.map(({ dir }) => dir)).toEqual([null, 'ne'])
      const motions = await findMotions(await openAsset(lib, assetId))
      expect(motions.find(({ settings }) => settings.request.name === '걷기-ne')?.settings)
        .toMatchObject({ dir: 'ne', of: request.name, model: { motionId: id, version } })
      expect(motions.find(({ settings }) => settings.request.name === request.name)?.settings.model?.notes.join(' '))
        .not.toContain('확정 뒤 이 방향 동작을 만들 수 있습니다')
      expect(await startPick(target(), request, options)).toEqual({ job: next, resumed: true })
      expect(await templateMotions()).toBe(1)
    } finally {
      check.mockRestore()
    }
  }, 600_000)

  it('라이브러리 동작은 화면이 보인 판으로 짓는다(그 뒤 새 판이 확정돼도)', async () => {
    await prepareCharacter(true)
    const { id } = await addLibraryMotion(lib, 'humanoid-walk', { ...walk, name: '내 걷기' }, true)
    const v2: MotionDoc = { ...walk, name: '내 걷기', cuts: walk.cuts.map((cut) => ({ ...cut, ms: cut.ms + 20 })) }
    const opened = await openLibraryDoc(lib, 'motion', id)
    const edited = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: opened.hash, reason: '느리게', document: v2 })
    await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: edited.hash })
    expect(await libraryVersions(lib, 'motion', id)).toEqual([1, 2])
    const { job } = await startPick(target(), { name: '천천히', motion: { kind: 'library', id, version: 1 } }, options)
    expect(job.motion).toMatchObject({ id, version: 1 })
    const motions = (await findMotions(await openAsset(lib, assetId))).filter(({ settings }) => settings.request.name.startsWith('천천히'))
    expect(motions.map(({ settings }) => settings.model!.version)).toEqual([1, 1])
    await expect(startPick(target(), { name: '없는 판', motion: { kind: 'library', id, version: 3 } }, options)).rejects.toThrow('3판이 없습니다')
  }, 600_000)
})

describe.skipIf(!pythonPath)('W75 몸에 맞는 기본 동작', () => {
  const wheel = 'wheel_l_f'
  const mark = '#fffffe'

  async function prepareVehicle(lib: Library, bodyPlan: { id: string; version: number }, patterned = false) {
    const { asset } = await createCharacter(lib.root, {
      name: '시험 자동차', request: '옆에서 보는 작은 자동차', gameId: null,
      bodyPlan, mannequin: true
    })
    const box = blankImage(64, 64)
    for (let y = 12; y < 52; y++) for (let x = 8; x < 56; x++) setPixel(box, x, y, '#c0602e')
    const fit = drawPoseFit({ template: bodyPlan.id, templateVersion: bodyPlan.version }, { azimuth: 270, elevation: 0 }, box)
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    if (patterned) {
      const { x, y } = projectJoints(fit, posedModel(fit, fit.rest)).find((cell) => cell.part === wheel && cell.kind === 'joint')!
      setPixel(picture, x + 2, y, mark)
    }
    await seedTouch(asset, picture)
    await confirmTestFit(asset, fit)
    const target = { root: lib.root, assetId: asset.meta.assetId }
    for (const stageId of ['05-joints', PARTS]) {
      await runTestRigStage({ ...target, stageId }, pythonPath, stageId)
      await confirmTestStage({ ...target, stageId })
    }
    return asset.meta.assetId
  }

  const copyVehicle = libraryBaseline((lib) => prepareVehicle(lib, { id: 'vehicle', version: 1 }))
  const copyPatternedVehicle = libraryBaseline(async (lib) => {
    const id = await startBodyPlan(lib, { plan: { id: 'vehicle', version: 1 } }, '바퀴 무늬 자동차')
    const { hash, document } = await openBodyPlan(lib, id)
    const chains = (document.chains as Record<string, unknown>[]).map((chain) =>
      chain.kind === 'wheel' ? { ...chain, phases: 4, spokes: 1 } : chain)
    const edited = await actBodyPlan(lib, id, { type: 'replace', hash, document: { ...document, chains }, reason: '회전 무늬 설정' })
    await actBodyPlan(lib, id, { type: 'confirm', hash: edited.hash })
    return prepareVehicle(lib, { id, version: 1 }, true)
  })

  it('라이브러리가 비어 있어도 굴러가기를 미리 보고, 키를 열고, 같은 판을 두 짓기에 쓴다', async () => {
    const { lib, ids: assetId } = await copyVehicle()
    const asset = await openAsset(lib, assetId)
    const target = { root: lib.root, assetId }
    const info = (await pickInfo(asset))!
    expect(info.options).toEqual([])
    expect(info.defaults?.map(({ doc }) => doc.name)).toEqual(['굴러가기'])
    const roll = info.defaults![0]
    const tried = await tryCut(target, { doc: roll.doc, cut: 2, dir: null }, options)
    expect(tried.image).toMatch(/^data:image\/png/)
    expect(tried.text).toContain('회전 무늬')
    expect((await listMannequinLibrary(lib)).filter(({ kind }) => kind === 'motion')).toEqual([])
    const draftId = await keyEditDraft(target, roll.doc, roll.id)
    expect(await libraryVersions(lib, 'motion', draftId)).toEqual([])
    const motion = { kind: 'default', id: roll.id } as const
    const [first, next] = await Promise.all([
      startPick(target, { name: '굴러가기', motion }, options),
      startPick(target, { name: '굴러가기 빠르게', motion }, options)
    ])
    expect(first.job.motion).toMatchObject({ version: 1, template: null, bodyDefault: true })
    expect(next.job.motion).toEqual(first.job.motion)
    expect(await templateMade(asset, { motionId: first.job.motion.id, version: first.job.motion.version })).toBe(true)
    expect((await findMotions(await openAsset(lib, assetId))).map(({ settings }) => settings.model?.motionId))
      .toEqual([first.job.motion.id, first.job.motion.id])
  }, 600_000)

  it('같은 굴러가기는 한 번만 보이고 같은 이름으로 손질한 판은 따로 고를 수 있다', async () => {
    const { lib, ids: assetId } = await copyVehicle()
    const asset = await openAsset(lib, assetId)
    const roll = (await pickInfo(asset))!.defaults![0]
    const id = await startMotion(lib, roll.id)
    const { hash, document } = await openLibraryDoc(lib, 'motion', id)
    if (document.kind !== 'motion') throw new Error('라이브러리 동작이 없습니다')
    await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash })
    const same = (await pickInfo(asset))!
    expect(same.defaults).toEqual([roll])
    expect(same.options).toEqual([])

    const slower = { ...document, cuts: document.cuts.map((cut) => ({ ...cut, ms: cut.ms + 20 })) }
    const edited = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash, reason: '느리게', document: slower })
    await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: edited.hash })
    const changed = (await pickInfo(asset))!
    expect(changed.defaults).toEqual([roll])
    expect(changed.options).toMatchObject([{ id, name: roll.doc.name, version: 2, totalMs: 720 }])
  }, 600_000)

  it('옛 기어가기가 확정되어 있어도 번호가 붙은 새 기본 기어가기 카드는 숨긴다', async () => {
    const { lib } = await copyMotionNames()
    const seal = await startBodyPlan(lib, { example: 'seal' }, '')
    const { hash } = await openBodyPlan(lib, seal)
    await actBodyPlan(lib, seal, { type: 'confirm', hash })
    const ref = { template: seal, templateVersion: 1 }
    const { asset } = await createCharacter(lib.root, {
      name: '시험 물개', request: '옆에서 보는 물개', gameId: null,
      bodyPlan: { id: ref.template, version: ref.templateVersion }, mannequin: true
    })
    const box = blankImage(64, 64)
    for (let y = 20; y < 52; y++) for (let x = 8; x < 56; x++) setPixel(box, x, y, '#c0602e')
    const fit = drawPoseFit(ref, { azimuth: 270, elevation: 0 }, box)
    await seedTouch(asset, guideImage(fit, fit.rest, 64, 64, { joints: false }))
    await confirmTestFit(asset, fit)
    const target = { root: lib.root, assetId: asset.meta.assetId }
    for (const stageId of ['05-joints', PARTS]) {
      await runTestRigStage({ ...target, stageId }, pythonPath, stageId)
      await confirmTestStage({ ...target, stageId })
    }
    const current = await openAsset(lib, asset.meta.assetId)
    const crawl = (await pickInfo(current))!.defaults!.find(({ doc }) => doc.name === '기어가기')!
    const old = bodyDefaultsFor(ref, { legacyCrawl: true }).find(({ id }) => id === crawl.id)!
    const legacy = await addLibraryMotion(lib, old.id, old.doc, true)
    const fresh = await addLibraryMotion(lib, crawl.id, crawl.doc, true)
    expect((await openLibraryDoc(lib, 'motion', fresh.id)).document.name).toBe('기어가기 2')
    const info = (await pickInfo(current))!
    expect(info.defaults).toContainEqual(crawl)
    expect(info.options.map(({ id }) => id)).toEqual([legacy.id])
  })

  it('라이브러리에서 2판을 확정한 뒤에도 원래 기본 동작과 같은 1판을 쓴다', async () => {
    const { lib, ids: assetId } = await copyVehicle()
    const target = { root: lib.root, assetId }
    const roll = (await pickInfo(await openAsset(lib, assetId)))!.defaults![0]
    const motion = { kind: 'default', id: roll.id } as const
    const first = await startPick(target, { name: '처음 굴러가기', motion }, options)
    const { id } = first.job.motion
    const { hash, document } = await openLibraryDoc(lib, 'motion', id)
    if (document.kind !== 'motion') throw new Error('라이브러리 동작이 없습니다')
    const slower = { ...document, cuts: document.cuts.map((cut) => ({ ...cut, ms: cut.ms + 20 })) }
    const edited = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash, reason: '느리게', document: slower })
    await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: edited.hash })
    expect(await libraryVersions(lib, 'motion', id)).toEqual([1, 2])

    const next = await startPick(target, { name: '다시 굴러가기', motion }, options)
    expect(next.job.motion).toMatchObject({ id, version: 1 })
    expect((await findMotions(await openAsset(lib, assetId))).find(({ settings }) => settings.request.name === next.job.name)?.settings.model)
      .toMatchObject({ motionId: id, version: 1 })
    expect((await listMannequinLibrary(lib)).filter(({ kind }) => kind === 'motion').map(({ id }) => id)).toEqual([id])
  }, 600_000)

  it('회전 무늬가 네 단계인 바퀴의 한 컷 미리보기에 단계별 그림을 붙인다', async () => {
    const { lib, ids: assetId } = await copyPatternedVehicle()
    const target = { root: lib.root, assetId }
    await openLibrary(lib.root)
    const { defaults, fit } = (await pickInfo(await openAsset(lib, assetId)))!
    const roll = defaults![0].doc
    const doc: MotionDoc = {
      ...roll, rootYCells: undefined, keys: {}, travel: wheelRadius(fit!).get(wheel)! * Math.PI / 2
    }
    const marks = []
    for (const cut of [0, 1, 2, 3]) {
      const tried = await tryCut(target, { doc, cut, dir: null }, options)
      expect(tried.image, tried.text ?? '').toMatch(/^data:image\/png/)
      const picture = decodePng(Buffer.from(tried.image!.split(',')[1], 'base64'))
      const cells = []
      for (let y = 0; y < picture.height; y++) for (let x = 0; x < picture.width; x++) {
        if (pixelAt(picture, x, y) === mark) cells.push({ x, y })
      }
      expect(cells, `컷 ${cut + 1}의 바퀴 표식`).toHaveLength(1)
      marks.push(cells[0])
    }
    const [{ x, y }] = marks
    expect(marks.slice(1)).toEqual([{ x: x - 2, y: y - 2 }, { x: x - 4, y }, { x: x - 2, y: y + 2 }])
  }, 600_000)
})
