/**
 * M51 「들고 있는 팔」: which arm of a 사람형 character holds something (a torch, a sword). The basic motions leave that
 * arm as it was drawn, not swinging, and draw it over the body so the item stays in sight.
 */
import { wordJosa } from './korean'
import type { RigMotionPlan, RigPose } from './rig'
import type { MotionDoc } from './mannequinMotion'
import { followsValues, templateById } from './motionTemplates'

/** The parts of a 05 skeleton this needs (the core's `RigSkeleton`). */
export interface ArmSkeleton {
  bones: { id: string; parent: string | null; side?: string }[]
  ik: Record<string, { bones: string[] }>
}

export const HELD_ARMS = ['right', 'left', 'both', 'none'] as const
export type HeldArm = (typeof HELD_ARMS)[number]
export const UNKNOWN_HAND_SIDE_NOTE = '이 캐릭터는 좌우를 알 수 없어 기본 손으로 그림'

export const HELD_ARM_WORDS: Readonly<Record<HeldArm, string>> = { right: '오른팔', left: '왼팔', both: '둘 다', none: '없음' }

/** The arm IK chains a choice holds still. */
export function heldChains(arm: HeldArm): string[] {
  return arm === 'both' ? ['arm_r', 'arm_l'] : arm === 'right' ? ['arm_r'] : arm === 'left' ? ['arm_l'] : []
}

/** A body has both arm chains (사람형); others get no choice. */
export const hasArms = (skeleton: { ik: Record<string, unknown> }): boolean => !!skeleton.ik.arm_r && !!skeleton.ik.arm_l

/** A word that is 「들다」 or 「쥐다」 (든, 든다, 들고, 들었다, 쥔, 쥔다, 쥐고, 쥐었다), optionally after its object (「칼을든」). */
const HOLD_WORD = /^(?:(\S+?)[을를])?(?:든다?|들고|들었\S*|쥔다?|쥐고|쥐었\S*)$/
/** A word that says where or how it is held (오른손에, 칼처럼, 두 손으로), not what. */
const HOW_WORD = /(?:에|에서|처럼|같이|으로|로)$/

/**
 * The item a design request says the character holds (「횃불을 든 …」 → 횃불, 「칼 든」 → 칼, W58 「열쇠를 오른손에 칼처럼
 * 든다」 → 열쇠), 「든 물건」 when it says only where (「오른손에 든」), or null. The verb is a word of its own, so
 * 「든든한」 and 「모든」 are not it; before it, the words saying where or how are skipped back to an object (…을/를).
 */
export function heldInRequest(request: string): string | null {
  let somewhere = false
  for (const clause of request.split(/[,.!?…\n]+/)) {
    const words = clause.split(/\s+/).filter(Boolean)
    for (let at = 0; at < words.length; at++) {
      const hold = words[at].match(HOLD_WORD)
      if (!hold) continue
      if (hold[1]) return hold[1]
      let back = at - 1
      while (back >= 0 && HOW_WORD.test(words[back])) back--
      if (back === at - 1 && back >= 0) return words[back].replace(/[을를]$/, '')
      const object = back >= 0 ? words[back].match(/^(\S+)[을를]$/) : null
      if (object) return object[1]
      if (back < at - 1) somewhere = true
    }
  }
  return somewhere ? '든 물건' : null
}

/** A word placing something in one hand or arm (왼손에, 오른팔로, 왼손은). */
const SIDE_WORD = /^(왼|오른)[손팔](?:에는?|엔|에만|으로는?|로는?|[이은])$/
/** A word that ends what was said before it (「비어 있고 칼을 든」), so a hand named there is not this item's. */
const TURN_WORD = /(?:고|며|면서|지만|는데|은데|서)$/
const EMPTY_WORD = /^(?:비[어었]|빈손|없|아무것도)/

/**
 * W134: the hand the request clearly says holds the item (「왼손에 칼을 든」 → left), or null: no hand named, both hands
 * holding things, or anything said of the other hand but that it is empty.
 */
export function heldSideInRequest(request: string): 'left' | 'right' | null {
  const sides = new Set<string | null>()
  const named: { side: string; empty: boolean }[] = []
  const text = request.replace(/(왼|오른)(?:쪽)?\s*([손팔])(?=[에엔으로이은\s])/g, '$1$2')
  for (const clause of text.split(/[,.!?…\n]+/)) {
    const words = clause.split(/\s+/).filter(Boolean)
    words.forEach((word, at) => {
      const side = word.match(SIDE_WORD)?.[1]
      if (side) named.push({ side, empty: words.slice(at + 1, at + 3).some((next) => EMPTY_WORD.test(next)) })
      if (!HOLD_WORD.test(word)) return
      let back = at - 1
      while (back >= 0 && !SIDE_WORD.test(words[back]) && !TURN_WORD.test(words[back])) back--
      sides.add(words[back]?.match(SIDE_WORD)?.[1] ?? null)
    })
  }
  const [side] = sides
  if (sides.size !== 1 || !side || named.some((hand) => hand.side !== side && !hand.empty)) return null
  return side === '왼' ? 'left' : 'right'
}

/**
 * The bones and parts an arm choice holds still: each chain's bones and every bone under its lower one (the hand),
 * and the parts on those bones.
 */
export function heldBones(skeleton: ArmSkeleton, parts: { id: string; joint?: string | null }[], arm: HeldArm): { bones: Set<string>; parts: string[] } {
  const bones = new Set<string>()
  for (const name of heldChains(arm)) {
    const chain = skeleton.ik[name]
    if (!chain) continue
    for (const bone of chain.bones) bones.add(bone)
  }
  for (let grew = true; grew;) {
    grew = false
    for (const bone of skeleton.bones) {
      if (bone.parent && bones.has(bone.parent) && !bones.has(bone.id) && !Object.values(skeleton.ik).some((c) => c.bones[0] === bone.id)) {
        bones.add(bone.id)
        grew = true
      }
    }
  }
  return { bones, parts: parts.filter((p) => bones.has(p.joint ?? p.id)).map((p) => p.id) }
}

/**
 * The plan with the held arm left as drawn in every cut: no turn, move or IK target of its own (it follows the torso),
 * its drawn shape, and drawn after every other part so the body never covers the item.
 */
export function holdArm(plan: RigMotionPlan, skeleton: ArmSkeleton, parts: { id: string; joint?: string | null }[], arm: HeldArm): RigMotionPlan {
  const chains = heldChains(arm).filter((name) => skeleton.ik[name])
  if (!chains.length) return plan
  const held = heldBones(skeleton, parts, arm)
  const keep = <T>(record: Record<string, T>, drop: (key: string) => boolean): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !drop(key)))
  const poses = plan.poses.map((pose): RigPose => {
    const top = Math.max(0, ...Object.values(pose.order))
    return {
      ...pose,
      rot: keep(pose.rot, (b) => held.bones.has(b)),
      world: keep(pose.world, (b) => held.bones.has(b)),
      move: keep(pose.move, (b) => held.bones.has(b)),
      ik: keep(pose.ik, (c) => chains.includes(c)),
      attach: keep(pose.attach, (p) => held.parts.includes(p)),
      order: { ...pose.order, ...Object.fromEntries(held.parts.map((p) => [p, top + 1])) }
    }
  })
  return { ...plan, poses }
}

/**
 * W55a: a motion the person designed moves the held arm on purpose (an attack), so it keeps its turns, but the arm is
 * drawn over the body like `holdArm` so the item does not hide behind the torso. A part the person ordered keeps it.
 */
export function frontHeldArm(plan: RigMotionPlan, skeleton: ArmSkeleton, parts: { id: string; joint?: string | null }[], arm: HeldArm): RigMotionPlan {
  const held = heldBones(skeleton, parts, arm).parts
  if (!held.length) return plan
  const poses = plan.poses.map((pose): RigPose => {
    const top = Math.max(0, ...Object.values(pose.order))
    return { ...pose, order: { ...Object.fromEntries(held.map((p) => [p, top + 1])), ...pose.order } }
  })
  return { ...plan, poses }
}

/**
 * Whether a motion keeps the held arm still: a basic motion made from a 동작 틀 that holds it (걷기, 뛰기, W55b 대기)
 * with its keys not edited by hand. An attack or one keyed by hand moves that arm on purpose (M51 리뷰 2). W56b: a
 * weapon angle alone does not move the arm, so it is left out here; the weapon still turns after the arm is held.
 */
export const holdsArmIn = (doc: MotionDoc): boolean =>
  !!doc.from && templateById(doc.from.template, doc.from.version)?.holdArm === true && followsValues(doc, false)

/** What the motion screen shows: the arm, whether the app guessed it, and the held item's name when known. */
export interface HeldArmChoice {
  arm: HeldArm
  guessed: boolean
  item: string | null
}

/** W134: the hand a new 공격 strikes with: the one the item is sent to the game in, chosen by the person or guessed by the app. */
export const strikingHand = (held: HeldArmChoice | Pick<HeldArmChoice, 'arm'> | null | undefined): 'left' | undefined =>
  held?.arm === 'left' ? 'left' : undefined

/** What the motion screen and a built motion say about the held arm (M51; it replaces 2판's 「든 팔도 흔들립니다」). */
export function heldArmNote(held: HeldArmChoice | null | undefined): string | null {
  if (!held) return null
  if (held.arm === 'none') return '들고 있는 팔이 없어 걷기와 뛰기에서 두 팔 모두 동작의 팔 흔들기대로 흔들립니다.'
  const arm = held.arm === 'both' ? '두 팔' : HELD_ARM_WORDS[held.arm]
  const item = held.item ?? '든 물건'
  const who = held.item ? `${held.item}${wordJosa(held.item, '을', '를')} 든 ${arm}` : `들고 있는 ${arm}`
  return `${who}${wordJosa(arm, '은', '는')} 기본 걷기, 뛰기, 대기에서 그린 자세 그대로 두고 흔들지 않습니다. 몸보다 앞에 그려 ${item}${wordJosa(item, '이', '가')} 가려지지 않습니다.`
}

/** The line under the 「들고 있는 팔」 chips: who chose it, then what the motion does with it. */
export function heldArmLine(held: HeldArmChoice): string {
  const why = held.guessed && held.arm !== 'none' && held.item ? `「${held.item}」${wordJosa(held.item, '을', '를')} 보고 앱이 골라 두었습니다. ` : ''
  return `${why}${heldArmNote(held)} 새로 짓는 동작부터 따릅니다.`
}

/**
 * The 동작 고르기 preview's 모형 pose with the held arm at rest, as the built motion leaves it (the 사람형 모형's
 * arm parts share the rig's ids: arm_r_up, arm_r_lo, hand_r).
 */
export function holdModelPose(pose: Record<string, number>, rest: Record<string, number>, arm: HeldArm): Record<string, number> {
  const sides = arm === 'both' ? ['r', 'l'] : arm === 'right' ? ['r'] : arm === 'left' ? ['l'] : []
  if (!sides.length) return pose
  const parts = sides.flatMap((s) => [`arm_${s}_up`, `arm_${s}_lo`, `hand_${s}`])
  const held = (key: string): boolean => parts.some((part) => key.startsWith(`${part}.`))
  const out = Object.fromEntries(Object.entries(pose).filter(([key]) => !held(key)))
  for (const [key, value] of Object.entries(rest)) if (held(key)) out[key] = value
  return out
}
