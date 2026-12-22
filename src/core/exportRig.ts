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
export type Grip = { at: Cell; pose: WeaponPose; layer: 'front' | 'back' }
type Wrist = { id: string; joint: string; side?: HoldSide; camera?: string; arm?: string; end?: Point }
type PartPosition = { id: string; name: string; box: Box; pivot?: Cell; tips?: Record<string, Cell>; tipBox?: Box }

export interface RigFields {
  hand?: { version: 1; source: 'rig'; frames: (Grip | null)[]; hands: Partial<Record<HoldSide, (Grip | null)[]>>; sideUnknown?: boolean[] }
  partRig?: { version: 1; groundY?: number; weapon?: { partId: string; tipId: string }; frames: { parts: PartPosition[] }[] }
}

const WEAPON = /weapon|sword|blade|dagger|axe|spear|staff|bow|club|hammer|mace|gun|rifle|무기|칼|창/
const HAND = /(?:^|_)(hand|wrist)(?:_|$)/
const ARM = /(?:^|_)arm(?:_|$)/
const LEG = /(?:^|_)(?:fl|hl|(?:fore|hind)?leg\d*|foot|paw)(?:_|$)/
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

function namedSide(id: string): HoldSide | undefined {
  const side = /(?:^|_)(left|right|l|r)(?:_|$)/.exec(id)?.[1]
  return side === 'left' || side === 'l' ? 'left' : side ? 'right' : undefined
}

const isWeapon = (part: RigPart) => WEAPON.test(`${part.id} ${part.name}`.toLowerCase())
const isBody = (part: RigPart) => part.role !== 'equip' && part.role !== 'fx' && !isWeapon(part)

function wristCandidates({ parts, skeleton }: RigPartLayer, held?: HeldArm | null) {
  const bones = new Map(skeleton?.bones.map(bone => [bone.id, bone]))
  const partsById = new Map(parts.map(part => [part.id, part]))
  const camera = (id: string) => bones.get(id)?.side ?? /_(near|far)(?:_|$)/.exec(id)?.[1]
  const arms = Object.entries(skeleton?.ik ?? {}).flatMap(([name, chain]) => {
    const ids = [name, ...chain.bones]
    const namedArm = ids.some(id => ARM.test(id))
    if (ids.some(id => LEG.test(id)) || !namedArm && (skeleton?.body === 'quadruped' || !ids.some(id => HAND.test(id)))) return []
    return [{ name, chain, side: ids.map(namedSide).find(Boolean), camera: camera(chain.bones[1]) ?? camera(name) }]
  })
  function limb(part: RigPart) {
    const ids = new Set<string>()
    const parents = new Set<string>()
    for (let current: RigPart | undefined = part; current && !parents.has(current.id); current = partsById.get(current.parent ?? '')) {
      parents.add(current.id)
      for (let joint = current.joint ?? current.id; joint && !ids.has(joint); joint = bones.get(joint)?.parent ?? '') {
        ids.add(joint)
      }
      ids.add(current.id)
    }
    const chain = arms.find(({ chain }) => chain.bones.some(id => ids.has(id)))
    const names = [...ids].filter(id => ARM.test(id) || HAND.test(id))
    return { ids, arm: chain?.name ?? names.find(id => ARM.test(id)),
      side: chain?.side ?? names.map(namedSide).find(Boolean), leg: [...ids].some(id => LEG.test(id)) }
  }
  const hands = parts.flatMap((part): Wrist[] => {
    const joint = part.joint ?? part.id
    if (!isBody(part) || !(HAND.test(joint) || HAND.test(part.id) || /^손(?:목|$)/.test(part.name))) return []
    const { side, leg, arm } = limb(part)
    if (leg || (skeleton?.body === 'quadruped' && !arm)) return []
    return [{ id: part.id, joint, arm, side, camera: camera(joint) ?? camera(part.id) }]
  })
  const endpoints = arms.flatMap(({ name, chain, side, camera }): Wrist[] => {
    const part = partsById.get(bones.get(chain.bones[1])?.partId ?? '')
    if (!part || !isBody(part)) return []
    const link = limb(part)
    if (link.leg) return []
    const linked = hands.filter(hand => hand.arm === name)
    const known = side ?? link.side ?? linked.find(hand => hand.side)?.side
    for (const hand of linked) hand.side ??= known
    return [{ id: part.id, joint: chain.bones[1], arm: name, side: known, camera, end: chain.end }]
  })
  const candidates = [...hands, ...endpoints]
  const heldSide = held === 'left' || held === 'right' ? held : undefined
  const weaponSides = new Map<string, HoldSide | null | undefined>()
  for (const part of parts.filter(isWeapon)) {
    const { ids, side, leg, arm } = limb(part)
    if (part.role === 'fx') continue
    if (leg || (skeleton?.body === 'quadruped' && !arm)) {
      weaponSides.set(part.id, undefined)
      continue
    }
    const connected = candidates.filter(wrist => ids.has(wrist.id) || ids.has(wrist.joint) ||
      (arm !== undefined && arm === wrist.arm))
    const known = side ?? connected.find(wrist => wrist.side)?.side ?? namedSide(part.id) ??
      (connected.length || arm ? heldSide : undefined)
    weaponSides.set(part.id, known ?? null)
    if (known) for (const wrist of connected) wrist.side ??= known
  }
  if (heldSide && candidates.some(wrist => wrist.side === heldSide)) {
    for (const [id, side] of weaponSides) if (side === null) weaponSides.set(id, heldSide)
  }
  const rank = ({ side, camera }: Wrist) => (side && side === held ? 0 : 3) + (camera === 'near' ? 0 : camera === 'far' ? 2 : 1)
  const wrists = [...hands.sort((a, b) => rank(a) - rank(b)), ...endpoints.sort((a, b) => rank(a) - rank(b))]
  return { wrists, weaponSides }
}

function tipsOf(layer: RigPartLayer): Map<string, [string, Point][]> {
  const tipsByPart = new Map<string, [string, Point][]>()
  for (const { id, partId } of layer.skeleton?.bones ?? []) {
    const tip = layer.skeleton?.tips[id]
    if (!tip) continue
    const tips = tipsByPart.get(partId) ?? []
    tips.push([id, tip])
    tipsByPart.set(partId, tips)
  }
  return tipsByPart
}

/** The weapon's end in the setup pose, from its grip. */
export function weaponTipOf(layer: RigPartLayer): { partId: string; tipId: string; name: string; reach: Point } | null {
  const tips = tipsOf(layer)
  const weapon = weaponOf(layer.parts, tips)
  const part = weapon && layer.parts.find(({ id }) => id === weapon.partId)
  const tip = weapon && tips.get(weapon.partId)?.find(([id]) => id === weapon.tipId)?.[1]
  return part && tip ? { ...weapon, name: part.name, reach: { x: tip.x - part.pivot.x, y: tip.y - part.pivot.y } } : null
}

/**
 * W56b: the weapon part and the tip that is its end (`partRig.weapon`), so a game finds the weapon's end without
 * guessing from names: the first weapon-named part with a tip of its own.
 */
function weaponOf(parts: RigPartLayer['parts'], tipsByPart: ReadonlyMap<string, [string, Point][]>): { partId: string; tipId: string } | undefined {
  for (const part of parts) {
    if (part.role === 'fx' || !isWeapon(part)) continue
    const tips = tipsByPart.get(part.id) ?? []
    const tipId = tips.find(([id]) => WEAPON.test(id))?.[0] ?? tips.find(([id]) => id === (part.joint ?? part.id))?.[0]
    if (tipId) return { partId: part.id, tipId }
  }
  return undefined
}

export function weaponPose([x, y]: Cell, tip: Cell | undefined): WeaponPose {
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
  const tipsByPart = tipsOf(layer)
  const { wrists, weaponSides } = wristCandidates(layer, held)
  const defaultWrist = wrists[0]
  const defaultEnd = defaultWrist && !defaultWrist.end ? wrists.find(wrist => wrist.end &&
    (defaultWrist.arm && wrist.arm ? defaultWrist.arm === wrist.arm : defaultWrist.side && defaultWrist.side === wrist.side)) : undefined
  const sides = ['left', 'right'] as const
  const tracks: Record<HoldSide, (Grip | null)[]> = { left: [], right: [] }
  const weapon = weaponOf(layer.parts, tipsByPart)
  const pixels = new Map<string, Cell[]>()
  const frames: { parts: PartPosition[] }[] = []
  const hand: (Grip | null)[] = []
  const sideUnknown: boolean[] = []
  for (const frameId of frameIds) {
    const placements = rigDrawOrder(partIds, layer.frames[frameId] ?? [])
    const torso = placements.findIndex(({ partId }) => TORSO.test(partId))
    const parts: PartPosition[] = []
    let weaponGrip: Grip | undefined
    let unknownWeapon = false
    const weaponGrips: Partial<Record<HoldSide, Grip>> = {}
    const grips = new Map<Wrist, Grip>()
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
        if (inside(pivot) && weaponSides.has(part.id)) {
          const tip = (tipsByPart.get(part.id) ?? []).find(([id]) => WEAPON.test(id))?.[0] ?? part.joint ?? part.id
          weaponGrip = { at: pivot, pose: weaponPose(pivot, tips.get(tip)), layer: depth }
          const side = weaponSides.get(part.id)
          if (side === null) unknownWeapon = true
          if (side) weaponGrips[side] = weaponGrip
        }
        for (const wrist of wrists) {
          if (wrist.id !== part.id) continue
          const at = wrist.end ? partPoint(wrist.end, part, shape, pivot) : pivot
          if (at && inside(at)) grips.set(wrist, { at, pose: 'held', layer: depth })
        }
      }
      const tipBox = shape.pivot && FORELEG.test(part.id)
        ? boxOf(frontTip(cells, [shape.pivot.x, shape.pivot.y]).map(translated).filter(inside))
        : undefined
      parts.push({ id: part.id, name: names?.[part.id] ?? part.name, box, ...(pivot && { pivot }),
        ...(tips.size > 0 && { tips: Object.fromEntries(tips) }), ...(tipBox && { tipBox }) })
    }
    frames.push({ parts })
    const placedWrists = wrists.filter(wrist => grips.has(wrist))
    const defaultGrip = weaponGrip ?? (defaultWrist && grips.get(defaultWrist)) ?? (defaultEnd && grips.get(defaultEnd))
    hand.push(defaultGrip ?? null)
    sideUnknown.push(!!defaultGrip && (unknownWeapon || placedWrists.some(wrist => wrist.side === undefined)))
    for (const side of sides) {
      const handWrist = placedWrists.find(wrist => wrist.side === side && !wrist.end)
      const armWrist = placedWrists.find(wrist => wrist.side === side && wrist.end)
      const weapon = weaponGrips[side]
      const heldGrip = held === side ? weapon : undefined
      const grip = heldGrip ?? (handWrist && grips.get(handWrist)) ?? weapon ?? (armWrist && grips.get(armWrist))
      const pose = (weapon ?? (held === 'both' ? weaponGrip : undefined))?.pose
      tracks[side].push(grip ? { ...grip, pose: pose ?? grip.pose } : null)
    }
  }
  const hands: Partial<typeof tracks> = {}
  for (const side of sides) {
    if (tracks[side].some(Boolean)) hands[side] = tracks[side]
  }
  const groundY = layer.skeleton?.groundY
  return {
    ...(frames.some(({ parts }) => parts.length > 0) && { partRig: { version: 1, ...(groundY !== undefined && { groundY }),
      ...(weapon && frames.some(({ parts }) => parts.some(({ id }) => id === weapon.partId)) && { weapon }), frames } }),
    ...((hand.some(Boolean) || Object.keys(hands).length > 0) && { hand: {
      version: 1, source: 'rig', frames: hand, hands, ...(sideUnknown.includes(true) && { sideUnknown })
    } })
  }
}
