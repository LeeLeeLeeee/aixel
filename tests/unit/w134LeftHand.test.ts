import { describe, expect, it } from 'vitest'
import { itemPose } from '../../src/core/stages/poseHands'
import { poseCuts } from '../../src/core/stages/poseMotion'
import { parseLibraryDoc } from '../../src/core/mannequinLibrary'
import { strikingHand } from '../../src/shared/heldArm'
import { fitFacing, type MannequinFit } from '../../src/shared/mannequin'
import { flipPose, type MotionDoc } from '../../src/shared/mannequinMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { basisOf, followsValues, remadeMotion, templateById, templateMotion, templatesFor } from '../../src/shared/motionTemplates'
import heroFit from '../fixtures/heroSword/fit.json'

const hero = heroFit as unknown as MannequinFit
const attack = (hand?: 'left', version = 3): MotionDoc => templateMotion(templateById('humanoid-attack', version)!, {}, basisOf(hero, hand), true)

describe('W134 왼손에 드는 캐릭터는 새 「공격」을 왼팔로 친다', () => {
  it('아이템을 드는 팔이 왼팔이면, 앱이 짐작한 것이어도 왼팔이다', () => {
    for (const guessed of [false, true]) expect(strikingHand({ arm: 'left', guessed, item: null })).toBe('left')
    for (const held of [null, { arm: 'none', guessed: true, item: null }, { arm: 'right', guessed: false, item: null }, { arm: 'both', guessed: false, item: null }] as const) {
      expect(strikingHand(held)).toBeUndefined()
    }
  })

  it('오른팔 공격의 좌우만 바꾸고 시간과 무기 각도는 같다', () => {
    const [right, left] = [attack(), attack('left')]
    expect(left.hit).toEqual({ cutId: 'c3', chain: 'arm_l' })
    expect(left.swings).toBe('arm_l')
    expect(left.cuts.map(({ support: _, ...cut }) => cut)).toEqual(right.cuts.map(({ support: _, ...cut }) => cut))
    expect(left.cuts.map(({ support }) => support!.map((id) => id.endsWith('_l') ? id.replace(/_l$/, '_r') : id.replace(/_r$/, '_l')))).toEqual(right.cuts.map(({ support }) => support))
    for (const { id } of right.cuts) expect(flipPose(left, left.keys[id].pose)).toEqual(right.keys[id].pose)
  })

  it('왼손의 아이템이 휘둘러지고 오른손은 들고만 있다', () => {
    const doc = attack('left')
    const seen = (dir: 's' | 'e' | 'n') => {
      const turned = fitFacing(hero, 's', dir)
      const fit = { ...turned, view: { ...turned.view, elevation: 50 } }
      return projectMotion(fit, doc, 0).map(({ model }) => itemPose(model, model.template.chains[doc.swings!], fit.view))
    }
    expect(seen('e')).toEqual(['held', 'raised', 'swing_a', 'swing_b', 'held'])
    expect(seen('s')).toEqual(['held', 'raised', 'swing_b', 'swing_b', 'held'])
    expect(seen('n')[0]).toBe('held')
    expect(new Set(seen('n')).size).toBeGreaterThan(2)
  })

  it('왼팔로 칠 때만 왼손잡이라는 말과 치지 않는 팔을 컷 설명에 적는다', () => {
    const fit = fitFacing(hero, 's', 's')
    const words = (doc: MotionDoc) => poseCuts({ motionId: 'm', version: 1, fit, amount: 0, support: {}, floor: 30 }, doc, projectMotion(fit, doc, 0)).map(({ poseText }) => poseText)
    expect(words(attack('left'))[2]).toContain('때리는 팔(왼손잡이라 화면 오른쪽 팔)은 앞(보는 사람 쪽)으로 쭉 뻗음, 화면 왼쪽 팔은 치지 않고 뒤로 뺌')
    expect(words(attack()).join()).not.toMatch(/왼손잡이|치지 않고/)
  })

  it('저장하고 값으로 다시 만들어도 왼팔이고, 다른 동작과 예전 공격에는 적지 않는다', () => {
    const { swings: _, ...doc } = templateMotion(templateById('humanoid-attack', 3)!, {}, basisOf(hero, 'left'))
    const read = parseLibraryDoc(JSON.parse(JSON.stringify({ ...doc, swings: 'arm_l' })), '공격') as MotionDoc
    expect(read.from!.basis.hand).toBe('left')
    expect(followsValues(read)).toBe(true)
    expect(remadeMotion(read)!.hit!.chain).toBe('arm_l')
    expect(attack('left', 2)).toEqual(attack(undefined, 2))
    for (const template of templatesFor(hero).filter(({ id }) => id !== 'humanoid-attack')) {
      expect(templateMotion(template, {}, basisOf(hero, 'left'), true)).toEqual(templateMotion(template, {}, basisOf(hero), true))
    }
  })
})
