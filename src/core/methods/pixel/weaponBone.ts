/**
 * W56b: a held weapon as its own part. 05 finds the item a hand holds on the 04 picture (painted cells the 모형 does
 * not cover, touching one arm's hand or lower arm only) and gives it a bone `weapon` of radius 0 under that hand: its
 * joint is the hand's end cell (「무기 쥐는 곳」), its tip the item's farthest cell (「무기 끝」), and its slot is drawn
 * just behind the hand. 06 then cuts the item into the `weapon` part (an `equip` part) and every motion turns it with
 * the hand. Pure math, no Python.
 */
import type { MannequinFit } from '../../../shared/mannequin'
import { partMask, posedModel } from '../../../shared/mannequinModel'
import type { Rgba } from '../../png'
import type { Point, RigBone, RigSkeleton } from './document'

export const WEAPON_BONE = 'weapon'
/** Cells around the 모형 that are its outline or clothes, not an item (계획 4절: 모형 둘레 1칸). */
const OUTLINE = 1
/** An item is at least this many cells and reaches more than `MIN_REACH` cells from the hand's end. */
const MIN_CELLS = 8
const MIN_REACH = 6

export type WeaponArm = 'left' | 'right'

export interface HeldItem {
  arm: WeaponArm
  /** The hand bone the item hangs on. */
  hand: string
  cells: number
  grip: Point
  tip: Point
}

const ARM_CHAINS: readonly [string, WeaponArm][] = [['arm_r', 'right'], ['arm_l', 'left']]

/** Each arm's hand bone (the bone under the arm chain's lower bone) and that lower bone. */
export function armHands(skeleton: Pick<RigSkeleton, 'bones' | 'ik'>): { arm: WeaponArm; hand: string; lower: string }[] {
  return ARM_CHAINS.flatMap(([name, arm]) => {
    const lower = skeleton.ik[name]?.bones[1]
    const hand = lower && skeleton.bones.find((bone) => bone.parent === lower && bone.id !== WEAPON_BONE)
    return hand ? [{ arm, hand: hand.id, lower }] : []
  })
}

export function weaponBoneOf(skeleton: Pick<RigSkeleton, 'bones'>): RigBone | undefined {
  return skeleton.bones.find((bone) => bone.id === WEAPON_BONE)
}

/** Where a hand ends: its end cell, the weapon's joint once a weapon hangs on it, else the hand's own joint. */
function gripOf(skeleton: RigSkeleton, hand: string): Point {
  const weapon = weaponBoneOf(skeleton)
  if (weapon?.parent === hand) return weapon.pivot
  return skeleton.tips[hand] ?? skeleton.bones.find((bone) => bone.id === hand)!.pivot
}

/**
 * The items the picture's hands hold, biggest first, at most one per arm: 4-connected clumps of painted cells off the
 * 모형 and its outline, of `MIN_CELLS` or more, touching (within the outline and one cell) the 모형 cells of one
 * arm's hand and lower arm only, reaching more than `MIN_REACH` cells from the hand's end.
 */
export function findHeldItems(fit: MannequinFit, picture: Rgba, skeleton: RigSkeleton): HeldItem[] {
  const hands = armHands(skeleton)
  if (hands.length === 0) return []
  const { width, height } = picture
  const mask = partMask(fit, posedModel(fit), width, height)
  const partAt = (x: number, y: number): string | null => {
    if (x < 0 || y < 0 || x >= width || y >= height) return null
    const index = mask.cells[y * width + x] - 1
    return index >= 0 ? mask.parts[index] : null
  }
  const free = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!picture.data[(y * width + x) * 4 + 3]) continue
      let nearModel = false
      for (let dy = -OUTLINE; dy <= OUTLINE && !nearModel; dy++) for (let dx = -OUTLINE; dx <= OUTLINE; dx++) if (partAt(x + dx, y + dy) !== null) nearModel = true
      if (!nearModel) free[y * width + x] = 1
    }
  }
  const items: HeldItem[] = []
  const seen = new Uint8Array(width * height)
  for (let start = 0; start < free.length; start++) {
    if (!free[start] || seen[start]) continue
    const clump: Point[] = []
    const queue = [start]
    seen[start] = 1
    while (queue.length) {
      const at = queue.pop()!
      const x = at % width, y = Math.floor(at / width)
      clump.push({ x, y })
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const next = ny * width + nx
        if (nx >= 0 && ny >= 0 && nx < width && ny < height && free[next] && !seen[next]) {
          seen[next] = 1
          queue.push(next)
        }
      }
    }
    if (clump.length < MIN_CELLS) continue
    const touching = new Set<string>()
    const reach = OUTLINE + 1
    for (const { x, y } of clump) {
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const part = partAt(x + dx, y + dy)
          if (part !== null) touching.add(part)
        }
      }
    }
    const holder = hands.find(({ hand, lower }) => touching.size > 0 && [...touching].every((part) => part === hand || part === lower))
    if (!holder) continue
    const grip = gripOf(skeleton, holder.hand)
    const far = (p: Point): number => Math.hypot(p.x - grip.x, p.y - grip.y)
    const tip = clump.reduce((a, b) => (far(b) > far(a) ? b : a))
    if (far(tip) <= MIN_REACH) continue
    items.push({ arm: holder.arm, hand: holder.hand, cells: clump.length, grip: { ...grip }, tip })
  }
  items.sort((a, b) => b.cells - a.cells)
  return items.filter((item, i) => items.findIndex(({ arm }) => arm === item.arm) === i)
}

/**
 * A weapon bone under `hand` with no item found: from the hand's end straight down a sixth of the character's height
 * (at least 4 cells), inside the canvas. The person drags its two points onto the item.
 */
export function defaultWeapon(skeleton: RigSkeleton, arm: WeaponArm, canvasHeight: number): Pick<HeldItem, 'hand' | 'grip' | 'tip'> | null {
  const hand = armHands(skeleton).find((h) => h.arm === arm)?.hand
  if (!hand) return null
  const grip = gripOf(skeleton, hand)
  const length = Math.max(4, Math.round(skeleton.height / 6))
  const tip = { x: grip.x, y: Math.min(canvasHeight - 1, grip.y + length) }
  return tip.y === grip.y ? { hand, grip, tip: { x: grip.x, y: grip.y - length } } : { hand, grip, tip }
}

/**
 * The skeleton with a weapon bone under `hand`: joint at `grip`, radius 0, part `weapon`, the hand's side; `tips.weapon`
 * at `tip`; its slot just before the hand's (drawn behind it). The hand's end cell goes: a bone with a child has none.
 */
export function addWeaponBone(skeleton: RigSkeleton, { hand, grip, tip }: Pick<HeldItem, 'hand' | 'grip' | 'tip'>): RigSkeleton {
  if (weaponBoneOf(skeleton)) throw new Error('이미 무기 뼈가 있습니다')
  const handBone = skeleton.bones.find((bone) => bone.id === hand)
  if (!handBone) throw new Error(`손 뼈 ${hand}가 없습니다`)
  const bone: RigBone = { id: WEAPON_BONE, parent: hand, pivot: { ...grip }, radius: 0, partId: WEAPON_BONE, ...(handBone.side ? { side: handBone.side } : {}) }
  const { [hand]: _end, ...tips } = skeleton.tips
  const slots = skeleton.slots ? [...skeleton.slots] : undefined
  if (slots) {
    const at = slots.findIndex((slot) => slot.bones.includes(hand))
    slots.splice(at < 0 ? slots.length : at, 0, { id: WEAPON_BONE, bone: WEAPON_BONE, bones: [WEAPON_BONE], shown: true })
  }
  return {
    ...skeleton,
    bones: [...skeleton.bones, bone],
    tips: { ...tips, [WEAPON_BONE]: { ...tip } },
    ...(slots ? { slots } : {}),
    rest: skeleton.rest && { ...skeleton.rest, pivots: { ...skeleton.rest.pivots, [WEAPON_BONE]: { ...grip } } }
  }
}

/**
 * The skeleton without its weapon bone, slot and tip; the hand gets its end cell back at `handEnd` (the hand's end
 * from the 모형, so a moved 「무기 쥐는 곳」 does not stretch the hand), else at the weapon's joint.
 */
export function removeWeaponBone(skeleton: RigSkeleton, handEnd?: Point): RigSkeleton {
  const weapon = weaponBoneOf(skeleton)
  if (!weapon) throw new Error('무기 뼈가 없습니다')
  const { [WEAPON_BONE]: _tip, ...tips } = skeleton.tips
  const hand = weapon.parent
  const rest = skeleton.rest && { ...skeleton.rest, pivots: Object.fromEntries(Object.entries(skeleton.rest.pivots).filter(([id]) => id !== WEAPON_BONE)) }
  return {
    ...skeleton,
    bones: skeleton.bones.filter((bone) => bone.id !== WEAPON_BONE),
    tips: hand && !skeleton.bones.some((bone) => bone.parent === hand && bone.id !== WEAPON_BONE) ? { ...tips, [hand]: { ...(handEnd ?? weapon.pivot) } } : tips,
    ...(skeleton.slots ? { slots: skeleton.slots.filter((slot) => slot.id !== WEAPON_BONE) } : {}),
    rest
  }
}
