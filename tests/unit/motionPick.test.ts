import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, libraryVersions, listMannequinLibrary, openLibraryDoc } from '../../src/core/mannequinLibrary'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { PARTS } from '../../src/core/stages/character'
import { resumePick, startPick } from '../../src/core/stages/motionPick'
import { createMotion, findMotions } from '../../src/core/stages/motions'
import * as rigMotion from '../../src/core/stages/rigMotion'
import { versionRef } from '../../src/core/stages/state'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { DIRECTIONS_STAGE, directionPartsStage } from '../../src/shared/rig'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { quarterBiped, quarterBipedStages } from '../fixtures/quarterBiped'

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
