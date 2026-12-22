import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { frontHeldArm, heldArmLine, heldArmNote, heldInRequest, holdArm, holdModelPose, holdsArmIn, heldSideInRequest, strikingHand, type ArmSkeleton } from '../../src/shared/heldArm'
import { defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import type { RigMotionPlan, RigPose } from '../../src/shared/rig'
import type { AssetHandle } from '../../src/core/asset'
import type { RigPartLayer } from '../../src/core/methods/pixel/document'
import { heldArmOf } from '../../src/core/stages/heldArm'
import { weaponFacts } from '../../src/core/stages/rigWeapon'
import { motionSourceLine } from '../../src/core/stages/modelMotion'
import { sendCardTitle } from '../../src/renderer/stage/stageModel'
import { freeName, pickedName } from '../../src/renderer/stage/pickCards'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { tempDir } from './helpers'

// M51 물건 든 캐릭터의 동작: the arm holding something stays as drawn and in front in the basic motions.

const BONES: [string, string | null, string][] = [
  ['pelvis', null, 'centre'], ['torso', 'pelvis', 'centre'], ['head', 'torso', 'centre'],
  ['arm_l_up', 'torso', 'far'], ['arm_l_lo', 'arm_l_up', 'far'], ['hand_l', 'arm_l_lo', 'far'],
  ['arm_r_up', 'torso', 'near'], ['arm_r_lo', 'arm_r_up', 'near'], ['hand_r', 'arm_r_lo', 'near'],
  ['leg_l_up', 'pelvis', 'far'], ['leg_l_lo', 'leg_l_up', 'far']
]
const skeleton: ArmSkeleton = {
  bones: BONES.map(([id, parent, side]) => ({ id, parent, side })),
  ik: { arm_l: { bones: ['arm_l_up', 'arm_l_lo'] }, arm_r: { bones: ['arm_r_up', 'arm_r_lo'] }, leg_l: { bones: ['leg_l_up', 'leg_l_lo'] } }
}
const parts = BONES.map(([id]) => ({ id }))

const swing = (deg: number): RigPose => ({
  rot: { torso: -3, arm_l_up: -deg, arm_r_up: deg, arm_r_lo: 5, hand_r: 2, leg_l_up: 20 },
  world: { hand_r: 4 }, move: { pelvis: { x: 0, y: 1 }, hand_r: { x: 1, y: 0 } },
  ik: { arm_r: { x: 30, y: 30 }, leg_l: { x: 20, y: 60 } }, attach: { arm_r_lo: 'arm_r_lo.short', arm_l_lo: 'arm_l_lo.short' }, order: { torso: 2 }
})
const plan = (): RigMotionPlan => ({ poses: [swing(20), swing(-34)], cuts: [{}, {}], loop: true, ground: 'floor', travel: 0, hit: null })

describe('M51 held arm in a motion plan', () => {
  it('leaves the held arm as drawn in every cut and draws it over the body; the other arm and legs still move', () => {
    const held = holdArm(plan(), skeleton, parts, 'right')
    for (const pose of held.poses) {
      expect(pose.rot).toEqual({ torso: -3, arm_l_up: expect.any(Number), leg_l_up: 20 })
      expect(pose.world).toEqual({})
      expect(pose.move).toEqual({ pelvis: { x: 0, y: 1 } })
      expect(pose.ik).toEqual({ leg_l: { x: 20, y: 60 } })
      expect(pose.attach).toEqual({ arm_l_lo: 'arm_l_lo.short' })
      expect(pose.order).toEqual({ torso: 2, arm_r_up: 3, arm_r_lo: 3, hand_r: 3 })
    }
    expect(held.poses.map((p) => p.rot.arm_l_up)).toEqual([-20, 34])
  })

  it('holds both arms, or none', () => {
    const both = holdArm(plan(), skeleton, parts, 'both')
    expect(Object.keys(both.poses[0].rot)).toEqual(['torso', 'leg_l_up'])
    expect(holdArm(plan(), skeleton, parts, 'none')).toEqual(plan())
  })
})

describe('M51 the held item from the design request', () => {
  it('reads 「…을 든」, 「… 든」 and 「…를 들고」, and nothing else', () => {
    expect(heldInRequest('횃불을 든 작은 고블린 광부')).toBe('횃불')
    expect(heldInRequest('칼 든 기사')).toBe('칼')
    expect(heldInRequest('등불를 들고 걷는 유령')).toBe('등불')
    expect(heldInRequest('든든한 기사')).toBeNull()
    expect(heldInRequest('작은 고블린 광부')).toBeNull()
  })

  it('reads a sentence that ends on the verb (W58: 「…든다」, 「…쥐었다」, 「…처럼 든다」)', () => {
    expect(heldInRequest('녹슨 종탑의 소년. 긴 쇠 열쇠를 오른손에 칼처럼 든다. 낡은 망토.')).toBe('열쇠')
    expect(heldInRequest('거대한 종지기. 오른손에 사슬 달린 쇠 추를 든다')).toBe('추')
    expect(heldInRequest('기사가 창을 쥔다.')).toBe('창')
    expect(heldInRequest('횃불을 들었다')).toBe('횃불')
    expect(heldInRequest('도끼를 쥐었다, 붉은 두건')).toBe('도끼')
    expect(heldInRequest('지팡이를 들고 있다')).toBe('지팡이')
    expect(heldInRequest('단검을 쥐고 있다')).toBe('단검')
    expect(heldInRequest('오른손에 든다')).toBe('든 물건')
    expect(heldInRequest('망토를 두르고 오른손에 든 칼')).toBe('든 물건')
    expect(heldInRequest('든든한 기사가 서 있다')).toBeNull()
    expect(heldInRequest('모든 것을 아는 현자')).toBeNull()
    expect(heldInRequest('들고양이 수인')).toBeNull()
  })

  it('reads which hand holds it only when the request is clear (W134)', () => {
    for (const request of ['왼손에 칼을 든 기사', '칼을 왼손에 든 기사', '왼손에 든 칼', '왼팔로 방패를 든 병사', '왼쪽 손에 긴 창을 쥔 병사', '왼손으로 횃불을 들고 오른쪽을 본다',
      '오른손은 비어 있고 왼손에 칼을 든 기사', '왼손에 칼을 들고 오른손은 비어 있다', '왼손은 칼을 들고 있다', '빨간 모자, 왼손에 칼을 쥐었다. 오른쪽을 본다.']) {
      expect([request, heldSideInRequest(request)]).toEqual([request, 'left'])
    }
    for (const request of ['왼손은 비어 있고 오른손에 칼을 든 기사', '긴 쇠 열쇠를 오른손에 칼처럼 든다', '왼손에는 아무것도 없고 오른손에 창을 든다']) {
      expect([request, heldSideInRequest(request)]).toEqual([request, 'right'])
    }
    for (const request of ['칼을 든 기사', '두 손으로 철퇴를 든다', '왼손에 방패를 들고 오른손에 칼을 든 기사', '오른손에 칼, 왼손에 방패를 든 기사', '왼손은 비어 있고 칼을 든 기사',
      '오른손으로 칼을 휘두르고 왼손에 방패를 든 기사', '왼손을 든 소년', '오른손에 비수, 왼손에 방패를 든 도적', '왼손에 반지를 끼고 칼을 든 기사', '왼손목에 끈을 감은 칼 든 기사', '한 손에 긴 창을 들고 왼쪽을 본다', '왼손에 붕대를 감았다', '']) {
      expect([request, heldSideInRequest(request)]).toEqual([request, null])
    }
  })

  async function goblin(request: string, heldArm?: 'left' | 'none'): Promise<AssetHandle> {
    const dir = await tempDir()
    await writeFile(join(dir, 'character-request.json'), JSON.stringify({ request, defaults: {}, profile: null, references: [] }))
    return { dir, meta: { kind: 'character', name: '고블린', ...(heldArm ? { heldArm } : {}) } } as unknown as AssetHandle
  }
  const layer = { parts: parts.map((p) => ({ ...p, name: p.id, parent: null, role: 'body' })), skeleton } as unknown as RigPartLayer

  it('guesses the near arm when the request holds something, and keeps the person\'s choice', async () => {
    expect(await heldArmOf(await goblin('횃불을 든 작은 고블린 광부'), layer)).toEqual({ arm: 'right', guessed: true, item: '횃불' })
    expect(await heldArmOf(await goblin('작은 고블린 광부'), layer)).toEqual({ arm: 'none', guessed: true, item: null })
    expect(await heldArmOf(await goblin('횃불을 든 작은 고블린 광부', 'left'), layer)).toEqual({ arm: 'left', guessed: false, item: '횃불' })
    const near = { ...layer, skeleton: { ...skeleton, bones: skeleton.bones.map((b) => b.id.startsWith('arm_') ? { ...b, side: b.id.startsWith('arm_l') ? 'near' : 'far' } : b) } } as unknown as RigPartLayer
    const guess = await heldArmOf(await goblin('횃불을 든 작은 고블린 광부'), near)
    // W134: sent to the game in that hand, so a new 공격 strikes with it.
    expect([guess, strikingHand(guess)]).toEqual([{ arm: 'left', guessed: true, item: '횃불' }, 'left'])
    // The hand the request says goes before the near arm, and the person's choice before both.
    expect(await heldArmOf(await goblin('왼손에 횃불을 든 고블린'), layer)).toEqual({ arm: 'left', guessed: true, item: '횃불' })
    expect(await heldArmOf(await goblin('오른손에 횃불을 든 고블린'), near)).toEqual({ arm: 'right', guessed: true, item: '횃불' })
    expect(await heldArmOf(await goblin('오른손에 횃불을 든 고블린', 'left'), layer)).toMatchObject({ arm: 'left', guessed: false })
    // 05's 「무기 더하기」 reads the same hand.
    const facts = async (request: string) => (await weaponFacts(await goblin(request), null, null, skeleton as never)).requestedArm
    expect(await Promise.all(['왼손에 칼을 든 기사', '왼손은 비어 있고 오른손에 칼을 든 기사', '기사'].map(facts))).toEqual(['left', 'right', 'right'])
    const legs = { ...layer, skeleton: { ...skeleton, ik: { leg_l: skeleton.ik.leg_l } } } as unknown as RigPartLayer
    expect(await heldArmOf(await goblin('횃불을 든 쥐'), legs)).toBeNull()
  })

  it('says what the motion does with it', () => {
    expect(heldArmNote({ arm: 'right', guessed: true, item: '횃불' })).toBe('횃불을 든 오른팔은 기본 걷기, 뛰기, 대기에서 그린 자세 그대로 두고 흔들지 않습니다. 몸보다 앞에 그려 횃불이 가려지지 않습니다.')
    expect(heldArmNote({ arm: 'both', guessed: false, item: null })).toBe('들고 있는 두 팔은 기본 걷기, 뛰기, 대기에서 그린 자세 그대로 두고 흔들지 않습니다. 몸보다 앞에 그려 든 물건이 가려지지 않습니다.')
    expect(heldArmNote({ arm: 'none', guessed: false, item: '횃불' })).toBe('들고 있는 팔이 없어 걷기와 뛰기에서 두 팔 모두 동작의 팔 흔들기대로 흔들립니다.')
    expect(heldArmLine({ arm: 'right', guessed: true, item: '횃불' })).toMatch(/^「횃불」을 보고 앱이 골라 두었습니다\. 횃불을 든 오른팔은 .* 새로 짓는 동작부터 따릅니다\.$/)
  })
})

const FROM = { template: 'humanoid-walk', version: 1, values: {} } as unknown as NonNullable<MotionDoc['from']>

describe('M51 흠: words on the motion and send screens', () => {
  it('a name is numbered past the names taken', () => {
    expect(freeName('걷기', ['걷기'])).toBe('걷기 2')
    expect(freeName('걷기', ['걷기', '걷기 2'])).toBe('걷기 3')
    expect(freeName('뛰기', ['걷기'])).toBe('뛰기')
  })

  it('W55b: 동작 고르기는 이 캐릭터의 동작만 피해 이름을 지어, 둘째 캐릭터의 걷기도 「걷기」다', () => {
    expect(pickedName('걷기', [])).toBe('걷기')
    expect(pickedName('걷기', [{ name: '걷기' }])).toBe('걷기 2')
  })

  it('a 기본 동작 saved as 「걷기 2」 says why it has a number', () => {
    expect(motionSourceLine({ name: '걷기 2', from: FROM }, 1, '걷기'))
      .toBe('라이브러리 동작 「걷기 2」 1판에서 짓습니다. 「걷기」를 지으며 기본 동작 값으로 저장한 동작인데, 라이브러리에 「걷기」가 이미 있어 번호를 붙였습니다.')
    expect(motionSourceLine({ name: '걷기', from: FROM }, 1, '걷기')).toBe('라이브러리 동작 「걷기」 1판에서 짓습니다.')
    expect(motionSourceLine({ name: '달리기 2' }, 3, '달리기')).toBe('라이브러리 동작 「달리기 2」 3판에서 짓습니다.')
  })

  it('the send card says the motion comes first when 「동작 만들기」 is the orange button', () => {
    expect(sendCardTitle(false, true)).toBe('동작을 만들 차례입니다')
    expect(sendCardTitle(false, false)).toBe('게임에 보낼 차례입니다')
    expect(sendCardTitle(true, true)).toBe('게임에 보냈습니다')
  })
})

describe('M51 the 동작 고르기 preview holds the arm too', () => {
  it('puts the held arm\'s 모형 angles back to rest and leaves the rest of the pose', () => {
    const pose = { 'arm_r_up.raise': 30, 'arm_r_lo.bend': 20, 'hand_r.bend': 5, 'arm_l_up.raise': -30, 'leg_l_up.raise': 10 }
    const rest = { 'arm_r_up.raise': -15, 'arm_r_lo.bend': 40, 'arm_l_up.raise': 0 }
    expect(holdModelPose(pose, rest, 'right')).toEqual({ 'arm_r_up.raise': -15, 'arm_r_lo.bend': 40, 'arm_l_up.raise': -30, 'leg_l_up.raise': 10 })
    expect(holdModelPose(pose, rest, 'none')).toBe(pose)
  })
})

describe('M51 리뷰 2: which motions keep the held arm still', () => {
  it('holds it only in a basic walk or run whose keys still follow the values', () => {
    const basis = { leg: 0.5, scale: 1 }
    const walk = templateMotion(templateById('humanoid-walk')!, defaultValues(templateById('humanoid-walk')!), basis)
    const run = templateMotion(templateById('humanoid-run')!, defaultValues(templateById('humanoid-run')!), basis)
    expect(holdsArmIn(walk)).toBe(true)
    expect(holdsArmIn(run)).toBe(true)
    const [first] = walk.cuts
    const keyed: MotionDoc = { ...walk, keys: { ...walk.keys, [first.id]: { ...walk.keys[first.id], pose: { ...walk.keys[first.id].pose, 'arm_r_up.raise': 40 } } } }
    expect(holdsArmIn(keyed)).toBe(false)
    expect(holdsArmIn({ ...walk, from: undefined, hit: { cutId: first.id, chain: 'arm_r' } })).toBe(false)
    expect(holdsArmIn({ ...walk, travel: 0 })).toBe(false)
  })
})

describe('W55a a designed motion with a held item', () => {
  it('keeps every turn of the held arm and draws it over the body; an order the person wrote stays', () => {
    const designed = plan()
    designed.poses[1].order = { torso: 2, hand_r: 0 }
    const front = frontHeldArm(designed, skeleton, parts, 'right')
    expect(front.poses.map((p) => p.rot)).toEqual(designed.poses.map((p) => p.rot))
    expect(front.poses.map((p) => p.ik)).toEqual(designed.poses.map((p) => p.ik))
    expect(front.poses[0].order).toEqual({ torso: 2, arm_r_up: 3, arm_r_lo: 3, hand_r: 3 })
    expect(front.poses[1].order).toEqual({ torso: 2, arm_r_up: 3, arm_r_lo: 3, hand_r: 0 })
    expect(frontHeldArm(designed, skeleton, parts, 'none')).toBe(designed)
  })
})
