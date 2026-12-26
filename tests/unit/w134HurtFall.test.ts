import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { decodePng, pixelAt } from '../../src/core/png'
import { drawPoses, measurePose, type HiddenFar } from '../../src/core/stages/poseSheet'
import { poseCuts } from '../../src/core/stages/poseMotion'
import { fitFacing, type MannequinFit } from '../../src/shared/mannequin'
import { partLowest } from '../../src/shared/mannequinModel'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { libraryDocProblem, type MotionDoc } from '../../src/shared/mannequinMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { basisOf, followsValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import type { PlanPose } from '../../src/shared/motionPlan'
import heroFit from '../fixtures/heroSword/fit.json'

const hero = heroFit as unknown as MannequinFit
const made = (id: string, fit: MannequinFit, copy = true) => templateMotion(templateById(id)!, {}, basisOf(fit), copy)
const up = (frame: ReturnType<typeof projectMotion>[number]) => new Vector3(0, 1, 0).transformDirection(frame.model.world.get('torso')!)
const lines = (fit: MannequinFit, id: string) => {
  const doc = made(id, fit), frames = projectMotion(fit, doc, 0)
  return poseCuts({ motionId: 'm', version: 1, fit, amount: 0, support: {}, floor: 60 }, doc, frames)
}

describe('W134 기본 「맞기」와 「쓰러지기」', () => {
  it('맞기는 뒤로 젖혀졌다가 낮게 버티고, 뒷발은 제자리에 있으며 팔은 굽어 있다', () => {
    const doc = made('humanoid-hurt', hero), frames = projectMotion(hero, doc, 0)
    expect([doc.name, doc.loop, doc.hit, doc.cuts.map(({ label }) => label)]).toEqual(['맞기', false, null, ['맞음', '젖혀짐', '버팀', '돌아옴']])
    expect(up(frames[1]).z).toBeLessThan(-0.3)
    expect(up(frames[2]).z).toBeGreaterThan(0.2)
    const hips = frames.map(({ model }) => model.world.get('pelvis')!.elements[13])
    expect(Math.min(...hips)).toBe(hips[2])
    expect(doc.cuts.map(({ support }) => support)).toEqual([['foot_l', 'foot_r'], ['foot_l'], ['foot_l', 'foot_r'], ['foot_l', 'foot_r']])
    for (const frame of frames) expect(frame.warnings).toEqual([])
    for (const { pose } of Object.values(doc.keys)) for (const arm of ['arm_l_lo.bend', 'arm_r_lo.bend']) expect(pose[arm]).toBeGreaterThanOrEqual(40)
  })

  it('쓰러지기는 무릎이 꺾이고 넘어가 바닥에 누운 채 끝난다', () => {
    for (const copy of [true, false]) {
      const doc = made('humanoid-fall', hero, copy), frames = projectMotion(hero, doc, 0)
      expect(doc.loop).toBe(false)
      expect(frames.map((frame) => Math.round(up(frame).y * 10) / 10).slice(3)).toEqual([0, 0].map(() => expect.closeTo(0, 0)))
      expect(up(frames[1]).y).toBeGreaterThan(0.9)
      expect(up(frames[2]).y).toBeLessThan(0.8)
      expect(frames.slice(2).map(({ support }) => support)).toEqual([[], [], []])
      // The lowest part of a lying body is on the floor, whichever part it is.
      for (const { model } of frames.slice(2)) expect(Math.min(...model.template.parts.flatMap(({ id }) => partLowest(model, id) ?? []))).toBeCloseTo(0, 2)
    }
  })

  it('누운 컷은 떴다고 하지 않고 머리가 화면 어디에 있는지 말한다', () => {
    const facing = (dir: 's' | 'e' | 'n') => { const fit = fitFacing(hero, 's', dir); return { ...fit, view: { ...fit.view, elevation: 50 } } }
    const [front, side, back] = (['s', 'e', 'n'] as const).map((dir) => lines(facing(dir), 'humanoid-fall'))
    expect(front[4]).toMatchObject({ poseText: '눈 감고 누움, 등과 팔다리를 바닥에 붙이고 납작하게 누움, 몸은 화면에서 거의 가로, 머리는 화면 오른쪽, 발은 반대쪽', grounded: true })
    expect(side[4].poseText).toContain('머리는 화면 왼쪽')
    expect(back[4].poseText).toContain('머리는 화면 왼쪽')
    expect(front[2].poseText).toContain('몸이 넘어가며 머리가 화면 오른쪽')
    expect(lines(facing('e'), 'humanoid-hurt').map(({ poseText }) => poseText).slice(1, 3)).toEqual([expect.stringContaining('몸을 뒤로 젖힘'), expect.stringContaining('몸을 앞으로 숙임')])
  })

  it('몸을 만 구르기와 공중에서 기운 컷은 누웠다고 하지 않는다', () => {
    const { hunter28 } = JSON.parse(readFileSync(join(__dirname, '../fixtures/w133-pose/poses.json'), 'utf8'))
    const words = (fit: MannequinFit, doc: MotionDoc) =>
      poseCuts({ motionId: 'm', version: 1, fit, amount: 0, support: {}, floor: 30 }, doc, projectMotion(fit, doc, 0)).map(({ poseText }) => poseText).join('\n')
    expect(words(hunter28.views.e.fit, hunter28.roll)).not.toMatch(/납작하게|넘어가며/)
    const fall = made('humanoid-fall', hero)
    const leap: MotionDoc = { ...fall, keys: Object.fromEntries(Object.entries(fall.keys).map(([id, key]) => [id, { ...key, pose: { ...key.pose, 'root.y': 0.6 } }])) }
    expect(words(hero, leap)).not.toMatch(/납작하게|넘어가며/)
  })

  it('몸이 크게 돌고 두 다리가 겹친 컷만 먼 쪽 다리가 가려졌다고 하고, 다리가 겹친 점프는 아니다 (W231)', async () => {
    const side = fitFacing(hero, 's', 'e'), fit = { ...side, view: { ...side.view, elevation: 0 } }
    const hiddenIn = async (doc: MotionDoc): Promise<boolean[]> => {
      const hidden: HiddenFar[] = []
      await drawPoses({ motionId: 'm', version: 1, fit, amount: 0, support: {}, floor: 60 }, projectMotion(fit, doc, 0), { width: 64, height: 64 }, 4, undefined, hidden)
      return hidden.map(({ legs }) => legs)
    }
    const walk = made('humanoid-walk', hero)
    expect(await hiddenIn(walk)).toEqual(walk.cuts.map(() => false))
    const tucked = (pitch: number) => ({ pose: { 'root.pitch': pitch, 'root.y': 0.4, 'leg_l_up.raise': 90, 'leg_r_up.raise': 90, 'leg_l_lo.bend': 90, 'leg_r_lo.bend': 90 }, ease: 'linear' as const })
    const cuts = walk.cuts.map((cut, i) => i === 1 ? { ...cut, support: [], air: true as const } : cut)
    const leap = (pitch: number): MotionDoc => ({ ...walk, cuts, keys: { ...walk.keys, [walk.cuts[1].id]: tucked(pitch) } })
    for (const pitch of [90, 180, -90]) expect(await hiddenIn(leap(pitch))).toEqual(walk.cuts.map((_, i) => i === 1))
    for (const pitch of [0, 30, -20]) expect(await hiddenIn(leap(pitch))).toEqual(walk.cuts.map(() => false))
  })

  it('누운 몸은 모형 시트의 칸 안에 다 보이고 머리도 몸을 따라 눕는다', async () => {
    const characters = JSON.parse(readFileSync(join(__dirname, '../fixtures/w133-pose/poses.json'), 'utf8'))
    for (const dir of ['s', 'n']) {
      const image = decodePng(readFileSync(join(__dirname, `../fixtures/w133-pose/sprout48-${dir}.png`)))
      const { fit, size } = characters.sprout48.views[dir] as { fit: MannequinFit; size: ReturnType<typeof measurePose> }
      const pose: PlanPose = { motionId: 'm', version: 1, fit, amount: 0, support: {}, floor: opaqueBox(image)!.bottom, size }
      const cells = await drawPoses(pose, projectMotion(fit, made('humanoid-fall', fit), 0), image)
      for (const cell of cells.slice(3)) {
        const box = opaqueBox(cell)!
        expect(box.right - box.left, dir).toBeGreaterThan((box.bottom - box.top) * 0.9)
        for (let x = 0; x < cell.width; x++) expect(pixelAt(cell, x, 0) || pixelAt(cell, x, cell.height - 1), `${dir} ${x}`).toBeFalsy()
      }
    }
  })

  it('저장할 수 있고 값을 따른다', () => {
    for (const id of ['humanoid-hurt', 'humanoid-fall']) {
      const doc = made(id, hero, false)
      expect(libraryDocProblem(doc)).toBeNull()
      expect(followsValues(doc)).toBe(true)
    }
  })
})
