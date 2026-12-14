import { activePoseInputs, resolvePoseRigInputs } from './taskInputs'
/**
 * W56b 05 관절: the weapon bone the app makes from the 모형 and the picture, the 「무기」 check row, and 「무기 더하기」
 * and 「무기 빼기」. The bone is made by itself only when the design request names a held item or the character's
 * 「들고 있는 팔」 is one arm, so a character without a weapon gets the same joints as before.
 */
import { HELD_ARM_WORDS, hasArms, heldInRequest, type HeldArm } from '../../shared/heldArm'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../shared/mannequin'
import type { StageCheck, StageTarget, StageView } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { Point, RigSkeleton } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { skeletonFromModel } from '../methods/pixel/mannequinRig'
import { setWeaponBone } from '../methods/pixel/rigChanges'
import { armHands, defaultWeapon, findHeldItems, weaponBoneOf, type HeldItem, type WeaponArm } from '../methods/pixel/weaponBone'
import type { Rgba } from '../png'
import { documentHash, type InputRef, type PoseDraftInputs } from '../stage'
import { JOINTS, readCharacterSpec, stageContext, TOUCH, type StageContext } from './character'
import { body } from './pictures'
import { rigCheck, rigLayer } from './rigStages'
import { readDraft, readPinned, store, viewStage } from './state'

export const WEAPON_CHECK = 'weapon'

export interface WeaponFacts {
  /** The items the picture's hands hold, biggest first (none without a 모형). */
  items: HeldItem[]
  /** The item the design request names (「나무 검을 오른손에 든」 → 나무 검), or null. */
  requested: string | null
  /** The arm the request says (왼손 → left), else right. */
  requestedArm: WeaponArm
  heldArm: HeldArm | undefined
  model: boolean
}

const HAND_WORDS: Readonly<Record<WeaponArm, string>> = { right: '오른손', left: '왼손' }

export async function weaponFacts(asset: AssetHandle, fit: MannequinFit | null, picture: Rgba | null, skeleton: RigSkeleton): Promise<WeaponFacts> {
  const request = asset.meta.kind === 'character' ? (await readCharacterSpec(asset).catch(() => null))?.request ?? '' : ''
  return {
    items: fit && picture && hasArms(skeleton) ? findHeldItems(fit, picture, skeleton) : [],
    requested: heldInRequest(request),
    requestedArm: /왼손|왼팔/.test(request) ? 'left' : 'right',
    heldArm: asset.meta.heldArm,
    model: fit !== null && picture !== null
  }
}

/** The 모형 a 05 draft was filled from and the 04 picture it was fitted to, from its inputs; null without a 모형. */
export async function weaponInputs(ctx: StageContext, inputs: InputRef[], pose?: PoseDraftInputs): Promise<{ fit: MannequinFit | null; picture: Rgba | null }> {
  if (pose) {
    const { model, setup } = await resolvePoseRigInputs(ctx.asset, ctx.id, pose)
    return { fit: model, picture: model ? await body(ctx.asset, setup) : null }
  }
  const model = inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
  const touch = inputs.find(({ stageId }) => stageId === TOUCH)
  const fit = model ? mannequinLayer((await readPinned(ctx.asset, model)).document)?.layer.mannequin ?? null : null
  return { fit, picture: fit && touch ? await body(ctx.asset, (await readPinned(ctx.asset, touch)).document) : null }
}

/**
 * The item 05 makes a weapon bone for by itself (계획 2절, 검토 흠 4): on the 「들고 있는 팔」 when it is one arm; with
 * none chosen, the biggest item when the request names one. 「없음」 and 「둘 다」 make none (「무기 더하기」 stays).
 */
export function autoWeapon(facts: WeaponFacts): HeldItem | null {
  if (facts.heldArm === 'none' || facts.heldArm === 'both') return null
  if (facts.heldArm) return facts.items.find(({ arm }) => arm === facts.heldArm) ?? null
  return facts.requested ? facts.items[0] ?? null : null
}

/** What 「무기 더하기」 makes: the found item on the chosen arm, else a bone down from that hand's end. */
export function weaponToAdd(facts: WeaponFacts, skeleton: RigSkeleton, canvasHeight: number): Pick<HeldItem, 'hand' | 'grip' | 'tip'> | null {
  const arm = facts.heldArm === 'right' || facts.heldArm === 'left' ? facts.heldArm : facts.items[0]?.arm ?? facts.requestedArm
  return facts.items.find((item) => item.arm === arm) ?? defaultWeapon(skeleton, arm, canvasHeight)
}

/**
 * The 「무기」 row of 05 (알림, never blocks): `ok` with a weapon bone (「무기 빼기」 beside it), not `ok` when an item or
 * the request says there could be one (「무기 더하기」), and no row at all for a character with neither.
 */
export function weaponCheck(facts: WeaponFacts, skeleton: RigSkeleton): StageCheck | null {
  const weapon = weaponBoneOf(skeleton)
  const drag = '쥐는 곳이나 끝이 그림과 다르면 「무기 쥐는 곳」과 「무기 끝」 두 점을 끌어 옮기세요.'
  if (weapon) {
    const arm = armHands(skeleton).find(({ hand }) => hand === weapon.parent)?.arm
    const hand = arm ? HAND_WORDS[arm] : '손'
    const item = facts.items.find((found) => found.hand === weapon.parent)
    return {
      ...rigCheck(WEAPON_CHECK, true, item ? `${hand}에 든 물건 ${item.cells}칸을 찾아 무기 뼈를 만들었습니다. ${drag}` : `${hand}에 무기 뼈가 있습니다. ${drag}`),
      amount: item ? `${item.cells}칸` : ''
    }
  }
  if (!facts.model || !hasArms(skeleton)) return null
  const item = facts.items[0]
  if (item) {
    const why = facts.heldArm === 'both' ? ' 들고 있는 팔을 「둘 다」로 정해 두어 무기 뼈를 저절로 만들지 않았습니다.'
      : facts.heldArm === 'none' ? ' 들고 있는 팔을 「없음」으로 정해 두어 무기 뼈를 저절로 만들지 않았습니다.' : ''
    return { ...rigCheck(WEAPON_CHECK, false, `${HAND_WORDS[item.arm]}에 붙은 덩어리 ${item.cells}칸이 있습니다.${why} 무기로 따로 움직이려면 「무기 더하기」를 누르세요.`), amount: `${item.cells}칸` }
  }
  if (facts.requested) {
    return rigCheck(WEAPON_CHECK, false, `요청 글에는 든 물건(${facts.requested})이 있지만 그림에서 찾지 못했습니다. 「무기 더하기」로 무기 뼈를 만든 뒤 두 점을 끌어 맞추세요.`)
  }
  if (facts.heldArm === 'right' || facts.heldArm === 'left') {
    return rigCheck(WEAPON_CHECK, false, `들고 있는 팔을 「${HELD_ARM_WORDS[facts.heldArm]}」로 정해 두었지만 그림의 ${HAND_WORDS[facts.heldArm]}에서 든 물건을 찾지 못했습니다. 「무기 더하기」로 무기 뼈를 만든 뒤 두 점을 끌어 맞추세요.`)
  }
  return null
}

/**
 * Where the weapon's hand ended before the weapon bone: its end cell in the joints the 모형 fills (검토 막힘 1), so
 * 「무기 빼기」 after the person moved 「무기 쥐는 곳」 gives the hand back its own length. Undefined without a 모형.
 */
async function modelHandEnd(ctx: StageContext, inputs: InputRef[], skeleton: RigSkeleton, pose?: PoseDraftInputs): Promise<Point | undefined> {
  const hand = weaponBoneOf(skeleton)?.parent
  const kind = ctx.asset.meta.partRig
  if (!hand || !kind) return undefined
  const { fit, picture } = await weaponInputs(ctx, inputs, pose)
  return fit && picture ? skeletonFromModel(fit, kind, picture).tips[hand] : undefined
}

export interface RigWeaponRequest {
  documentHash: string
  add: boolean
}

/** 「무기 더하기」 / 「무기 빼기」 on the 05 draft the person saw, as one undoable edit. */
export async function setRigWeapon(target: StageTarget, request: RigWeaponRequest): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== JOINTS) throw new Error('무기 뼈는 관절 단계에서 더하고 뺍니다')
  const draft = await readDraft(ctx)
  const layer = draft && rigLayer(draft.document)
  if (!draft || draft.origin?.pending || documentHash(draft.document) !== request.documentHash || !layer?.skeleton) {
    throw new Error('관절 작업본이 바뀌었습니다. 다시 읽어 주세요')
  }
  let changes
  if (request.add) {
    const { fit, picture } = await weaponInputs(ctx, draft.origin?.inputs ?? [], activePoseInputs(ctx.id, draft.origin))
    const add = weaponToAdd(await weaponFacts(ctx.asset, fit, picture, layer.skeleton), layer.skeleton, draft.document.height)
    if (!add) throw new Error('두 팔이 있는 몸에만 무기 뼈를 더할 수 있습니다')
    changes = setWeaponBone(draft.document, layer.id, { add })
  } else changes = setWeaponBone(draft.document, layer.id, { remove: true, handEnd: await modelHandEnd(ctx, draft.origin?.inputs ?? [], layer.skeleton, activePoseInputs(ctx.id, draft.origin)) })
  await store(ctx).applyEdit({ author: 'human', reason: request.add ? '무기 더하기' : '무기 빼기', baseHash: request.documentHash, changes })
  return viewStage(ctx)
}
