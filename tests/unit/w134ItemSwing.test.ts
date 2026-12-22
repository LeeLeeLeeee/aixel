import { describe, expect, it } from 'vitest'
import { itemPose } from '../../src/core/stages/poseHands'
import { parseLibraryDoc } from '../../src/core/mannequinLibrary'
import { fitFacing, type MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { basisOf, followsValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import heroFit from '../fixtures/heroSword/fit.json'

const hero = heroFit as unknown as MannequinFit
const seen = (dir: 's' | 'e' | 'n' | 'w', elevation: number): MannequinFit => {
  const fit = fitFacing(hero, 's', dir)
  return { ...fit, view: { ...fit.view, elevation } }
}
const attack = (fit: MannequinFit): MotionDoc => templateMotion(templateById('humanoid-attack', 3)!, {}, basisOf(fit), true)
const poses = (fit: MannequinFit, doc: MotionDoc, mirror = false) =>
  projectMotion(fit, doc, 0).map(({ model }) => itemPose(model, model.template.chains[doc.swings!], fit.view, mirror))

describe('W134 손에 든 아이템은 공격하는 팔의 자세를 따라 휘둘린다', () => {
  it('옆모습은 치켜들고, 앞으로 휘두르고, 내리친 뒤 다시 든다', () => {
    for (const elevation of [0, 30, 50]) {
      const fit = seen('e', elevation)
      expect(poses(fit, attack(fit))).toEqual(['held', 'raised', 'swing_a', 'swing_b', 'held'])
    }
  })

  it('정면은 보는 사람 쪽(화면 아래)으로 치고, 뒤는 치는 컷에서 그림이 바뀐다', () => {
    for (const elevation of [30, 50]) {
      const [front, back] = [seen('s', elevation), seen('n', elevation)]
      expect(poses(front, attack(front))).toEqual(['held', 'raised', 'swing_b', 'swing_b', 'held'])
      expect(poses(back, attack(back))).toEqual(['held', 'raised', 'swing_a', 'swing_b', 'held'])
    }
  })

  it('왼쪽을 보면 몸 뒤(화면 오른쪽)에서 위를 지나 아래로 치고, 뒤집은 그림도 같다', () => {
    const [left, right] = [seen('w', 50), seen('e', 50)]
    expect(poses(left, attack(left))).toEqual(['held', 'swing_a', 'raised', 'swing_b', 'held'])
    expect(poses(right, attack(right), true)).toEqual(poses(left, attack(left)))
  })

  it('컷을 더하거나 자세를 고치면 그 자세의 팔을 따른다', () => {
    const fit = seen('e', 50)
    const doc = attack(fit)
    const again = { ...doc.cuts[2], id: 'c6' }
    const edited: MotionDoc = {
      ...doc, cuts: [...doc.cuts.slice(0, 3), again, ...doc.cuts.slice(3)],
      keys: { ...doc.keys, c6: doc.keys.c3, c5: { ...doc.keys.c5, pose: { ...doc.keys.c5.pose, 'arm_r_up.raise': 170, 'arm_r_lo.bend': 20 } } }
    }
    expect(poses(fit, edited)).toEqual(['held', 'raised', 'swing_a', 'swing_a', 'swing_b', 'raised'])
  })

  it('이미 만든 공격에는 휘두르는 팔이 없고, 저장한 동작은 그 값을 지킨다', () => {
    const fit = seen('e', 50)
    const doc = attack(fit)
    expect(parseLibraryDoc(JSON.parse(JSON.stringify(doc)), '공격')).toEqual(doc)
    const { swings: _, ...made } = doc
    expect(parseLibraryDoc(JSON.parse(JSON.stringify(made)), '공격')).toEqual(made)
    const { swings: __, ...plain } = templateMotion(templateById('humanoid-attack', 3)!, {}, basisOf(fit))
    expect(followsValues(plain)).toBe(true)
    expect(templateMotion(templateById('humanoid-attack', 2)!, {}, basisOf(fit)).swings).toBeUndefined()
    expect(() => parseLibraryDoc({ ...doc, swings: 'arm_x' }, '공격')).toThrow('모르는 팔다리 사슬')
  })
})
