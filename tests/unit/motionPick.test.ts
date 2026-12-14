import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, libraryVersions, listMannequinLibrary, openLibraryDoc } from '../../src/core/mannequinLibrary'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { createCharacter, PARTS } from '../../src/core/stages/character'
import { templateMade } from '../../src/core/stages/modelMotion'
import { keyEditDraft, pickInfo, resumePick, startPick, tryCut } from '../../src/core/stages/motionPick'
import { createMotion, findMotions } from '../../src/core/stages/motions'
import * as rigMotion from '../../src/core/stages/rigMotion'
import { versionRef } from '../../src/core/stages/state'
import { drawPoseFit, guideImage } from '../../src/core/methods/pixel/mannequin'
import { blankImage, setPixel } from '../../src/core/png'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { DIRECTIONS_STAGE, directionPartsStage } from '../../src/shared/rig'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { quarterBiped, quarterBipedStages } from '../fixtures/quarterBiped'
import { confirmTestFit, confirmTestStage, runTestRigStage, seedTouch } from '../fixtures/rigCharacter'

// M11d-2 리뷰 2, 3, 4: 「이 캐릭터에 짓기」 checks the names before it saves a library motion, adds a direction whose
// 08 was confirmed after the press started (from the same motion 판), and builds a library motion from the 판 asked.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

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
  const copyVehicle = libraryBaseline(async (lib) => {
    const { asset } = await createCharacter(lib.root, {
      name: '시험 자동차', request: '옆에서 보는 작은 자동차', gameId: null,
      bodyPlan: { id: 'vehicle', version: 1 }, mannequin: true
    })
    const box = blankImage(64, 64)
    for (let y = 12; y < 52; y++) for (let x = 8; x < 56; x++) setPixel(box, x, y, '#c0602e')
    const fit = drawPoseFit({ template: 'vehicle', templateVersion: 1 }, { azimuth: 270, elevation: 0 }, box)
    await seedTouch(asset, guideImage(fit, fit.rest, 64, 64, { joints: false }))
    await confirmTestFit(asset, fit)
    const target = { root: lib.root, assetId: asset.meta.assetId }
    for (const stageId of ['05-joints', PARTS]) {
      await runTestRigStage({ ...target, stageId }, pythonPath, stageId)
      await confirmTestStage({ ...target, stageId })
    }
    return asset.meta.assetId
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
})
