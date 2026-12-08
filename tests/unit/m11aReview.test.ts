import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import fishV1 from '../../src/shared/bodies/fish.v1.json'
import { createLibrary, openLibrary } from '../../src/core/library'
import { listMannequinLibrary, startMotion } from '../../src/core/mannequinLibrary'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { modelPlan, type ModelRig } from '../../src/core/methods/pixel/modelPose'
import { blankImage } from '../../src/core/png'
import { bodyPlanIds, bodyPlanName, otherPlanProblem, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { defaultMotions, defaultPoseSet, DEFAULT_POSE_PLANS, type MotionDoc } from '../../src/shared/mannequinMotion'

// M11a 리뷰(codex-b-2) 네 건: 기본 자세 없는 몸, 새 몸 기본 동작, 다른 판끼리 동작, 옛 문서의 판 이름.
describe('M11a 리뷰 고침', () => {
  const roots: string[] = []
  afterAll(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true })
  })

  it('1 기본 자세가 없는 몸(물고기, 탈것)이 있어도 라이브러리가 열리고 기본 자세 모음은 사람형과 네발만 만든다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aixel-m11a-review-'))
    roots.push(root)
    await createLibrary(root)
    expect(bodyPlanIds()).toEqual(expect.arrayContaining(['fish', 'vehicle']))
    const items = await listMannequinLibrary(await openLibrary(root))
    expect(items.filter((i) => i.kind === 'poses').map((i) => i.id).sort()).toEqual(['humanoid-poses', 'quadruped-poses'])
    expect(items.every((i) => i.problem === null)).toBe(true)
  })

  it('2 새 몸에는 기본 동작이 없고, 기본 동작은 제 몸 틀로 만들어진다', async () => {
    expect(defaultMotions('fish')).toEqual([])
    expect(() => defaultPoseSet('vehicle')).toThrow()
    const root = await mkdtemp(join(tmpdir(), 'aixel-m11a-review-'))
    roots.push(root)
    await createLibrary(root)
    for (const t of DEFAULT_POSE_PLANS) {
      for (const m of defaultMotions(t)) expect(m.doc.template, m.id).toBe(t)
    }
    await expect(startMotion(await openLibrary(root), 'fish-swim')).rejects.toThrow('기본 동작이 없습니다')
  })

  it('3 같은 몸이라도 판이 다르면 동작을 옮기지 않고 그렇다고 말한다', () => {
    const v1 = readBodyPlan({ ...structuredClone(fishRaw()), id: 'review-fish', version: 1, label: '시험 물고기' }, 'v1')
    const v2 = readBodyPlan({ ...structuredClone(fishRaw()), id: 'review-fish', version: 2, label: '시험 물고기' }, 'v2')
    registerBodyPlans([v1, v2])
    const a = { template: 'review-fish', templateVersion: 1 }
    const b = { template: 'review-fish', templateVersion: 2 }
    expect(otherPlanProblem(a, a)).toBeNull()
    expect(otherPlanProblem(a, b)).toBe('이 동작은 시험 물고기 v1 몸 틀이고 캐릭터 모형은 시험 물고기 v2입니다. 다른 몸 틀이나 판의 동작은 아직 옮기지 않습니다')
    // A motion of v1 on a v2 model is refused before any pose is read.
    const fit = { ...initialFit(b, { azimuth: 270, elevation: 0 }, blankImage(64, 64)), rest: {} }
    const motion: MotionDoc = { kind: 'motion', name: '헤엄', template: 'review-fish', templateVersion: 1, loop: true, travel: 0, hit: null, cuts: [{ id: 'c1', label: '', ms: 100 }], keys: { c1: { pose: {}, ease: 'step' } } }
    expect(() => modelPlan(fit, motion, {} as ModelRig)).toThrow('시험 물고기 v1')
  })

  it('4 옛 판 문서는 제 판의 이름을 보인다', () => {
    expect(bodyPlanName({ template: 'review-fish', templateVersion: 1 })).toBe('시험 물고기 v1')
    expect(bodyPlanName({ template: 'humanoid', templateVersion: 1 })).toBe('사람형 v1')
  })
})

/** The built-in 물고기 v1 as written, to register under another id. */
const fishRaw = (): Record<string, unknown> => fishV1 as Record<string, unknown>
