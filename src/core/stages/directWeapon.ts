import { Vector3 } from 'three'
import type { MannequinFit } from '../../shared/mannequin'
import { referenceCarryOnFloor } from '../../shared/drawMotion'
import { opaqueBox } from '../../shared/mannequinHandles'
import { cameraFor, posedModel, surfaceDepth, toScreen, type PosedModel } from '../../shared/mannequinModel'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { templateById } from '../../shared/motionTemplates'
import { NO_ROOM, type CanvasRoom, type PlanPose } from '../../shared/motionPlan'
import type { Direction } from '../../shared/rig'
import type { AssetHandle } from '../asset'
import { weaponBoneOf } from '../methods/pixel/modelPose'
import { setPixel, type Rgba } from '../png'
import type { InputRef } from '../stage'
import { referenceRig, type PartReference } from './directPartReferences'
import { posePlacer, type CutArea, type Edges, type PosedFrame } from './poseSheet'

interface Point { x: number; y: number }
type Size = Pick<Rgba, 'width' | 'height'>
export interface WeaponSource { image: Rgba; grip: Point; axis: Point; hand: string; wristToGrip: Point }
export interface WeaponGuide {
  occluded: Set<number>
  length: number
  thickness: number
  grip: Point
  tip: Point
  bounds: Edges
}

export async function referenceWeapon(asset: AssetHandle, source: InputRef, parts: PartReference[], dir?: Direction, room: CanvasRoom = NO_ROOM): Promise<WeaponSource | null> {
  if (!parts.some(({ equip }) => equip)) return null
  const reference = await referenceRig(asset, source, dir)
  if (!reference) return null
  const { layer, skeleton } = reference
  const id = weaponBoneOf(skeleton, layer.parts)
  const bone = skeleton.bones.find(bone => bone.id === id)
  const part = layer.parts.find(part => (part.joint ?? part.id) === id)
  const tip = id && skeleton.tips[id]
  const hand = bone?.parent && skeleton.bones.find(hand => hand.id === bone.parent)
  const image = parts.find(({ id }) => id === part?.id)?.image
  if (!image || !opaqueBox(image) || !bone || !hand || !tip) return null
  const grip = { x: bone.pivot.x + room.wide + 0.5, y: bone.pivot.y + room.tall + 0.5 }
  return { image, grip, hand: hand.id, axis: { x: tip.x - bone.pivot.x, y: tip.y - bone.pivot.y },
    wristToGrip: { x: bone.pivot.x - hand.pivot.x, y: bone.pivot.y - hand.pivot.y } }
}

function handPoints(fit: MannequinFit, model: PosedModel, hand: string) {
  const world = model.world.get(hand)!
  const part = model.parts.find(({ id }) => id === hand)!
  const camera = cameraFor(fit.view)
  return [toScreen(fit, camera, new Vector3().applyMatrix4(world)),
    toScreen(fit, camera, part.tip.clone().applyMatrix4(world))]
}

const heading = ({ x, y }: Point) => Math.atan2(y, x)

export function weaponGuides(pose: PlanPose, frames: PosedFrame[], canvas: Size, source: WeaponSource | null, doc: MotionDoc): (WeaponGuide | undefined)[] {
  const rest = posedModel(pose.fit)
  if (!source || !rest.world.has(source.hand)) return []
  const place = posePlacer(pose, frames, canvas)
  const { grip, axis, hand, wristToGrip, image } = source
  const template = doc.from && (templateById(doc.from.template, doc.from.version) ?? templateById(doc.from.template))
  const fixed = template?.holdArm
  const resting = handPoints(pose.fit, rest, hand)
  const restAngle = heading({ x: resting[1].x - resting[0].x, y: resting[1].y - resting[0].y })
  const screenX = (x: number) => pose.mirror ? 2 * pose.fit.ground.x - x : x
  const length = Math.hypot(axis.x, axis.y)
  if (length < 1) return []
  // Count the occupied width across the middle of the shaft in perpendicular slices.
  const slices = new Map<number, { min: number; max: number }>()
  for (let j = 0; j < image.width * image.height; j++) {
    const offset = j * 4
    if (!image.data[offset + 3]) continue
    const x = j % image.width - Math.floor(grip.x), y = Math.floor(j / image.width) - Math.floor(grip.y)
    const forward = (x * axis.x + y * axis.y) / length
    if (forward < length * 0.3 || forward > length * 0.6) continue
    const across = (y * axis.x - x * axis.y) / length
    const slice = Math.round(forward)
    const span = slices.get(slice) ?? { min: across, max: across }
    slices.set(slice, { min: Math.min(span.min, across), max: Math.max(span.max, across) })
  }
  const widths = [...slices.values()].map(({ min, max }) => max - min + 1).sort((a, b) => a - b)
  const thickness = Math.round(widths[Math.floor(widths.length / 2)] ?? 1)
  return frames.map(({ model }, i) => {
    const fit = place(i, hand)
    const [wrist, fingers] = handPoints(fit, model, hand)
    const along = Math.hypot(fingers.x - wrist.x, fingers.y - wrist.y)
    const handTurn = along < 0.25 ? 0 : heading({ x: fingers.x - wrist.x, y: fingers.y - wrist.y }) - restAngle
    const reach = Math.hypot(wristToGrip.x, wristToGrip.y)
    // The reference grip is at the palm. The model's measured hand can be a little shorter than the drawn glove.
    const fraction = Math.min(0.85, reach / Math.max(1, along))
    const x = Math.floor(screenX(wrist.x + fraction * (fingers.x - wrist.x)))
    const y = Math.floor(wrist.y + fraction * (fingers.y - wrist.y))
    const turn = heading(axis) + handTurn - (doc.cuts[i].weaponAngle ?? 0) * Math.PI / 180
    const desired = pose.mirror ? Math.PI - turn : turn
    const vector = fixed || referenceCarryOnFloor(doc, i) ? axis : { x: length * Math.cos(desired), y: length * Math.sin(desired) }
    const at = { x: x + 0.5, y: y + 0.5 }
    const tip = { x: at.x + vector.x, y: at.y + vector.y }
    const body = model.template.parts.filter(part => !part.side)
    const surface = body.map(({ id }) => ({ id, depth: surfaceDepth(place(i, id), model, canvas.width) }))
    const grabDepth = wrist.depth + (fingers.depth - wrist.depth) * fraction
    const occluded = new Set<number>()
    const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
    const visit = (col: number, row: number) => {
      bounds.left = Math.min(bounds.left, col)
      bounds.right = Math.max(bounds.right, col)
      bounds.top = Math.min(bounds.top, row)
      bounds.bottom = Math.max(bounds.bottom, row)
      if (col < 0 || col >= canvas.width || row < 0 || row >= canvas.height) return
      const cell = row * canvas.width + col
      const modelCell = row * canvas.width + Math.floor(screenX(col + 0.5))
      if (surface.some(({ id, depth }) => depth(id, modelCell) < 100 - grabDepth - 0.02)) occluded.add(cell)
    }
    const steps = Math.ceil(length * 2)
    for (let n = 0; n <= steps; n++) {
      const t = n / steps
      const col = Math.floor(at.x + vector.x * t), row = Math.floor(at.y + vector.y * t)
      const radius = (thickness - 1) / 2
      const dx = radius * vector.y / length, dy = radius * vector.x / length
      visit(Math.floor(at.x + vector.x * t + dx), Math.floor(at.y + vector.y * t - dy))
      visit(Math.floor(at.x + vector.x * t - dx), Math.floor(at.y + vector.y * t + dy))
      visit(col, row)
    }
    return { grip: at, tip, length: Math.round(length * 10) / 10, thickness, occluded, bounds }
  })
}

export function weaponLines(poses: Rgba[], weapons: (WeaponGuide | undefined)[], zoom: number): Rgba[] {
  poses.forEach((pose, i) => {
    const guide = weapons[i]
    if (!guide) return
    const { grip, tip, occluded } = guide
    const width = Math.round(pose.width / zoom)
    const steps = Math.ceil(Math.hypot(tip.x - grip.x, tip.y - grip.y) * zoom)
    for (let n = 0; n <= steps; n++) {
      const t = n / Math.max(1, steps)
      const x = Math.floor((grip.x + (tip.x - grip.x) * t) * zoom)
      const y = Math.floor((grip.y + (tip.y - grip.y) * t) * zoom)
      if (x < 0 || y < 0 || x >= pose.width || y >= pose.height) continue
      const cell = Math.floor(y / zoom) * width + Math.floor(x / zoom)
      if (n && occluded.has(cell)) continue
      for (let dy = 0; dy < Math.max(1, zoom / 4); dy++) for (let dx = 0; dx < Math.max(1, zoom / 4); dx++) {
        if (x + dx >= pose.width || y + dy >= pose.height) continue
        setPixel(pose, x + dx, y + dy, '#934d24')
      }
    }
  })
  return poses
}

export function weaponArea(area: CutArea, weapon: WeaponGuide | undefined, { width, height }: Size): CutArea {
  if (!weapon) return area
  const { left, top, right, bottom } = weapon.bounds
  const extend = (box: Edges): Edges => ({
    left: Math.max(0, Math.min(box.left, left)), top: Math.max(0, Math.min(box.top, top)),
    right: Math.min(width - 1, Math.max(box.right, right)), bottom: Math.min(height - 1, Math.max(box.bottom, bottom))
  })
  return { ...area, aim: extend(area.aim), limit: extend(area.limit) }
}
