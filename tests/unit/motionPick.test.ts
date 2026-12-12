import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, libraryVersions, listMannequinLibrary, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { resumePick, startPick } from '../../src/core/stages/motionPick'
import { createMotion, findMotions } from '../../src/core/stages/motions'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { copyQuarterBiped } from '../fixtures/sharedQuarterBiped'

// M11d-2 리뷰 2, 3, 4: 「이 캐릭터에 짓기」 checks the names before it saves a library motion, adds a direction whose
// 08 was confirmed after the press started (from the same motion 판), and builds a library motion from the 판 asked.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

describe.skipIf(!pythonPath)('M11d-2 짓기 기록: 이름 먼저, 나중 08, 판 고정', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let confirmNe: () => Promise<void>
  let walk: MotionDoc

  async function prepareCharacter(ne = false) {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-m11d2-pick-'))
    const made = await copyQuarterBiped(join(temp, 'lib'), pythonPath!, { ne })
    lib = made.lib
    assetId = made.assetId
    confirmNe = made.confirmNe
    const template = templateById('humanoid-walk')!
    walk = templateMotion(template, defaultValues(template), basisOf(made.fit))
  }
  afterEach(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

  const target = () => ({ root: lib.root, assetId })
  const templateMotions = async () => (await listMannequinLibrary(lib)).filter(({ kind, id }) => kind === 'motion' && id.startsWith('humanoid-walk-')).length

  it('이름이 안 되면 라이브러리에 아무것도 남기지 않는다(방향 동작 이름이 겹쳐도)', async () => {
    await prepareCharacter()
    await expect(startPick(target(), { name: '.', motion: { kind: 'template', doc: walk } }, options)).rejects.toThrow('PNG 파일 이름')
    await createMotion(target(), { name: '달리기-ne', description: '먼저 있던 동작', frameCount: 1, loop: true })
    await expect(startPick(target(), { name: '달리기', motion: { kind: 'template', doc: walk } }, options)).rejects.toThrow('같은 이름의 동작이 있습니다: 달리기-ne')
    expect(await templateMotions()).toBe(0)
  }, 600_000)

  it('08을 나중에 확정하면 「이어서 짓기」가 그 방향을 같은 동작 판으로 더한다', async () => {
    await prepareCharacter()
    const { job } = await startPick(target(), { name: '걷기', motion: { kind: 'template', doc: walk } }, options)
    expect(job.later).toEqual(['ne'])
    expect(job.stages.map(({ dir }) => dir)).toEqual([null])
    // Not confirmed yet: going on keeps it for later.
    expect((await resumePick(target(), '걷기', options)).job.later).toEqual(['ne'])
    await confirmNe()
    const { job: next, resumed } = await resumePick(target(), '걷기', options)
    expect(resumed).toBe(true)
    expect(next.later).toEqual([])
    expect(next.stages.map(({ dir }) => dir)).toEqual([null, 'ne'])
    const motions = await findMotions(await openAsset(lib, assetId))
    const ne = motions.find(({ settings }) => settings.request.name === '걷기-ne')!.settings
    const base = motions.find(({ settings }) => settings.request.name === '걷기')!.settings
    expect(ne).toMatchObject({ dir: 'ne', of: '걷기', model: { motionId: job.motion.id, version: job.motion.version } })
    expect(base.model!.notes.join(' ')).not.toContain('확정 뒤 이 방향 동작을 만들 수 있습니다')
    // Pressing 「이 캐릭터에 짓기」 with the name again goes on with the same press; nothing new in the library.
    expect((await startPick(target(), { name: '걷기', motion: { kind: 'template', doc: walk } }, options)).resumed).toBe(true)
    expect(await templateMotions()).toBe(1)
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
