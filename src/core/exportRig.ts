import type { BlobStore } from './blobs'
import type { HoldSide } from '../shared/kinds'
import type { HeldArm } from '../shared/heldArm'
import type { PixelDocument, Point, RigPart, RigPartLayer, RigShape } from './methods/pixel/document'
import type { PartNames } from '../shared/partNames'
import { rigDrawOrder } from './methods/pixel/render'
import { rotate, roundHalfEven } from './methods/pixel/rigSolve'
import { decodePng, type Rgba } from './png'

type Cell = [number, number]
type Box = { x: number; y: number; width: number; height: number }
type WeaponPose = 'held' | 'raised' | 'swing_a' | 'swing_b'
type Grip = { at: Cell; pose: WeaponPose; layer: 'front' | 'back' }
type PartPosition = { id: string; name: string; box: Box; pivot?: Cell; tips?: Record<string, Cell>; tipBox?: Box }

interface RigFields {
  hand?: { version: 1; source: 'rig'; frames: (Grip | null)[]; hands?: Partial<Record<HoldSide, (Grip | null)[]>> }
  partRig?: { version: 1; groundY?: number; weapon?: { partId: string; tipId: string }; frames: { parts: PartPosition[] }[] }
}

const WEAPON = /weapon|sword|blade|dagger|axe|spear|staff|bow|club|hammer|mace|gun|rifle|무기|칼|창/
const HAND = /^(hand|wrist)(?:_|$)|(?:^|_)(hand|wrist)$/
const ARM = /^arm(?:_|$)/
const TORSO = /^(torso|chest|trunk|body)(?:_|$)/
const FORELEG = /^(?:fl|leg1)_.*_(?:lo|shin)$/

function boxOf(cells: Cell[]): Box | undefined {
  if (!cells.length) return undefined
  let [left, top] = cells[0]
  let right = left, bottom = top
  for (const [x, y] of cells) {
    left = Math.min(left, x); top = Math.min(top, y)
    right = Math.max(right, x); bottom = Math.max(bottom, y)
  }
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

function opaqueCells({ data, width, height }: Rgba): Cell[] {
  const cells: Cell[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]) cells.push([x, y])
  }
  return cells
}

function frontTip(cells: Cell[], pivot: Cell): Cell[] {
  const distance = ([x, y]: Cell) => (x - pivot[0]) ** 2 + (y - pivot[1]) ** 2
  const [endX, endY] = cells.reduce((a, b) => distance(a) >= distance(b) ? a : b)
  return cells.filter(([x, y]) => (x - endX) ** 2 + (y - endY) ** 2 <= 25)
}

function partPoint(rest: Point, part: RigPart, shape: RigShape, pivot: Cell): Cell | undefined {
  const angle = shape.angle ?? (shape.id === part.baseShape ? 0 : undefined)
  if (rest.x === part.pivot.x && rest.y === part.pivot.y) return pivot
  if (angle === undefined) return undefined
  const turned = rotate({ x: rest.x - part.pivot.x, y: rest.y - part.pivot.y }, angle)
  return [pivot[0] + roundHalfEven(turned.x), pivot[1] + roundHalfEven(turned.y)]
}

/**
 * The hand the grip falls back to without a weapon part: the 「들고 있는 팔」's hand first (W56b: a front view has both
 * hands `centre`, and the first listed was the left one, not the one holding the item), then the near one.
 */
function wristOf({ parts, skeleton }: RigPartLayer, held?: HeldArm | null) {
  const namedSide = (id: string) => id.endsWith('_near') ? 'near' : id.endsWith('_far') ? 'far' : undefined
  const sideRank = (side: string | undefined) => side === 'near' ? 0 : side === 'far' ? 2 : 1
  const bones = skeleton?.bones ?? []
  const heldChain = held === 'right' ? 'arm_r' : held === 'left' ? 'arm_l' : null
  const heldBones = new Set(heldChain ? skeleton?.ik[heldChain]?.bones ?? [] : [])
  const heldRank = (holds: boolean) => holds ? 0 : 1
  const hands = parts.filter((part) => part.role !== 'fx' && (HAND.test(part.id) || HAND.test(part.joint ?? '') || /^손(?:목|$)/.test(part.name)))
    .map(({ id, joint }) => {
      const bone = bones.find(({ id: boneId }) => boneId === (joint ?? id))
      return { id, side: bone?.side ?? namedSide(id), end: undefined, holds: !!bone?.parent && heldBones.has(bone.parent) }
    })
  const wrists = Object.entries(skeleton?.ik ?? {}).flatMap(([name, chain]) => {
    if (!ARM.test(name)) return []
    const bone = bones.find(({ id }) => id === chain.bones[1])
    const part = bone && parts.find(({ id, role }) => id === bone.partId && role !== 'fx')
    return part ? [{ id: part.id, side: bone.side ?? namedSide(name), end: chain.end, holds: name === heldChain }] : []
  })
  return (hands.length ? hands : wrists).sort((a, b) => heldRank(a.holds) - heldRank(b.holds) || sideRank(a.side) - sideRank(b.side))[0]
}

function sideWrist({ parts, skeleton }: RigPartLayer, side: HoldSide): { id: string; end?: Point } | undefined {
  const suffix = side === 'left' ? 'l' : 'r'
  const chain = skeleton?.ik[`arm_${suffix}`]
  const bones = skeleton?.bones ?? []
  const named = new RegExp(`^(?:hand|wrist)_(?:${suffix}|${side})(?:_|$)`)
  const hand = parts.find(part => {
    if (part.role === 'fx') return false
    const joint = part.joint ?? part.id
    if (named.test(joint) || named.test(part.id)) return true
    if (!chain || !(HAND.test(joint) || HAND.test(part.id) || /^손(?:목|$)/.test(part.name))) return false
    const parent = bones.find(bone => bone.id === joint)?.parent
    return !!parent && chain.bones.includes(parent)
  })
  if (hand) return { id: hand.id }
  const forearm = bones.find(bone => bone.id === chain?.bones[1])
  if (forearm && chain && parts.some(part => part.id === forearm.partId && part.role !== 'fx')) {
    return { id: forearm.partId, end: chain.end }
  }
  return undefined
}

/**
 * W56b: the weapon part and the tip that is its end (`partRig.weapon`), so a game finds the weapon's end without
 * guessing from names: the first weapon-named part with a tip of its own.
 */
function weaponOf(parts: RigPartLayer['parts'], tipsByPart: ReadonlyMap<string, [string, Point][]>): { partId: string; tipId: string } | undefined {
  for (const part of parts) {
    if (part.role === 'fx' || !WEAPON.test(`${part.id} ${part.name}`.toLowerCase())) continue
    const tips = tipsByPart.get(part.id) ?? []
    const tipId = tips.find(([id]) => WEAPON.test(id))?.[0] ?? tips.find(([id]) => id === (part.joint ?? part.id))?.[0]
    if (tipId) return { partId: part.id, tipId }
  }
  return undefined
}

function weaponPose([x, y]: Cell, tip: Cell | undefined): WeaponPose {
  if (!tip || (tip[0] === x && tip[1] === y)) return 'held'
  const angle = Math.atan2(y - tip[1], tip[0] - x) * 180 / Math.PI
  const choices = [['held', -30], ['raised', 110], ['swing_a', 20], ['swing_b', -70]] as const
  const distance = (degrees: number) => Math.abs(((angle - degrees + 540) % 360) - 180)
  return choices.reduce((a, b) => distance(a[1]) <= distance(b[1]) ? a : b)[0]
}

/** `hidden` (W71): a drawn motion's rig layer is hidden (the pose pictures) but still says where the hand and weapon are. */
export async function exportRigFields(doc: PixelDocument, frameIds: string[], blobs: BlobStore, held?: HeldArm | null, hidden = false, names?: PartNames): Promise<RigFields> {
  const layer = doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part' && (l.visible || hidden) &&
    frameIds.some((id) => l.frames[id]?.length > 0))
  if (!layer) return {}
  const inside = ([x, y]: Cell) => x >= 0 && x < doc.width && y >= 0 && y < doc.height
  const partsById = new Map(layer.parts.map((part) => [part.id, part]))
  const partIds = layer.parts.map(({ id }) => id)
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape]))
  const tipsByPart = new Map<string, [string, Point][]>()
  for (const { id, partId } of layer.skeleton?.bones ?? []) {
    const tip = layer.skeleton?.tips[id]
    if (!tip) continue
    const tips = tipsByPart.get(partId) ?? []
    tips.push([id, tip])
    tipsByPart.set(partId, tips)
  }
  const wrist = wristOf(layer, held)
  const sides = ['left', 'right'] as const
  const wrists = { left: sideWrist(layer, 'left'), right: sideWrist(layer, 'right') }
  const tracks: Record<HoldSide, (Grip | null)[]> = { left: [], right: [] }
  const weapon = weaponOf(layer.parts, tipsByPart)
  const pixels = new Map<string, Cell[]>()
  const frames: { parts: PartPosition[] }[] = []
  const hand: (Grip | null)[] = []
  for (const frameId of frameIds) {
    const placements = rigDrawOrder(partIds, layer.frames[frameId] ?? [])
    const torso = placements.findIndex(({ partId }) => TORSO.test(partId))
    const parts: PartPosition[] = []
    let weaponGrip: Grip | undefined
    let wristGrip: Grip | undefined
    const sideGrips: Partial<Record<HoldSide, Grip>> = {}
    for (const [index, placed] of placements.entries()) {
      const part = partsById.get(placed.partId)
      const shape = shapes.get(placed.shapeId)
      if (!part || !shape || part.role === 'fx') continue
      let cells = pixels.get(shape.image.hash)
      if (!cells) {
        cells = opaqueCells(decodePng(await blobs.get(shape.image)))
        pixels.set(shape.image.hash, cells)
      }
      const translated = ([x, y]: Cell): Cell => [x + placed.x, y + placed.y]
      const box = boxOf(cells.map(translated).filter(inside))
      if (!box) continue
      const pivot = shape.pivot && translated([shape.pivot.x, shape.pivot.y])
      const tips = new Map<string, Cell>()
      if (pivot) {
        for (const [id, rest] of tipsByPart.get(part.id) ?? []) {
          const at = partPoint(rest, part, shape, pivot)
          // W56b: a weapon end off the cut is left out of that cut only (계획 4절); other tips may lie off it.
          if (at && (part.id !== weapon?.partId || id !== weapon.tipId || inside(at))) tips.set(id, at)
        }
        const depth = torso > index ? 'back' : 'front'
        if (inside(pivot) && WEAPON.test(`${part.id} ${part.name}`.toLowerCase())) {
          const tip = (tipsByPart.get(part.id) ?? []).find(([id]) => WEAPON.test(id))?.[0] ?? part.joint ?? part.id
          weaponGrip = { at: pivot, pose: weaponPose(pivot, tips.get(tip)), layer: depth }
        }
        const gripAt = (end?: Point): Grip | undefined => {
          const at = end ? partPoint(end, part, shape, pivot) : pivot
          return at && inside(at) ? { at, pose: 'held', layer: depth } : undefined
        }
        if (part.id === wrist?.id) wristGrip = gripAt(wrist.end)
        for (const side of sides) {
          const candidate = wrists[side]
          if (part.id === candidate?.id) sideGrips[side] = gripAt(candidate.end)
        }
      }
      const tipBox = shape.pivot && FORELEG.test(part.id)
        ? boxOf(frontTip(cells, [shape.pivot.x, shape.pivot.y]).map(translated).filter(inside))
        : undefined
      parts.push({ id: part.id, name: names?.[part.id] ?? part.name, box, ...(pivot && { pivot }),
        ...(tips.size > 0 && { tips: Object.fromEntries(tips) }), ...(tipBox && { tipBox }) })
    }
    frames.push({ parts })
    hand.push(weaponGrip ?? wristGrip ?? null)
    for (const side of sides) {
      const grip = sideGrips[side]
      tracks[side].push(grip ? (held === side && weaponGrip ? weaponGrip : grip) : null)
    }
  }
  const hands: NonNullable<NonNullable<RigFields['hand']>['hands']> = {}
  for (const side of sides) {
    if (tracks[side].some(Boolean)) hands[side] = tracks[side]
  }
  const groundY = layer.skeleton?.groundY
  return {
    ...(frames.some(({ parts }) => parts.length > 0) && { partRig: { version: 1, ...(groundY !== undefined && { groundY }),
      ...(weapon && frames.some(({ parts }) => parts.some(({ id }) => id === weapon.partId)) && { weapon }), frames } }),
    ...((hand.some(Boolean) || Object.keys(hands).length > 0) && { hand: { version: 1, source: 'rig', frames: hand,
      ...(Object.keys(hands).length > 0 && { hands }) } })
  }
}
