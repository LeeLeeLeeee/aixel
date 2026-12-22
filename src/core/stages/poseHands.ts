/**
 * W126: where the hands and the weapon's end are in a motion drawn from the model. Its pictures have no parts, so the
 * points are the model's own, on the picture's lengths. The drawing may differ a little; the game's motion screen moves them.
 */
import { join } from 'node:path'
import { Vector3 } from 'three'
import { ARM_ENDS } from '../../shared/initialPose'
import { cameraFor, posedModel, type PosedModel } from '../../shared/mannequinModel'
import { directionPartsStage, RIG_STAGES } from '../../shared/rig'
import type { HoldSide } from '../../shared/kinds'
import type { HeldArm } from '../../shared/heldArm'
import type { AiMotionPlan } from '../../shared/motionPlan'
import type { AssetHandle } from '../asset'
import { weaponPose, weaponTipOf, type Grip, type RigFields } from '../exportRig'
import { exists, readJson } from '../fsx'
import type { PixelDocument, Point, RigPartLayer } from '../methods/pixel/document'
import { rotate } from '../methods/pixel/rigSolve'
import { StageStore } from '../stage'
import type { MotionSettings } from './motions'
import { jointAt, LEVEL, poseFrames, posePlacer } from './poseSheet'

const SIDES = { hand_l: 'left', hand_r: 'right' } as const
type Hand = (typeof ARM_ENDS)[number]

/** The weapon of the direction's confirmed parts: its end from its grip, as the reference picture shows it. */
async function weaponAt(asset: AssetHandle, settings: MotionSettings) {
  if (!asset.meta.partRig) return null
  const parts = await new StageStore<PixelDocument>(asset, settings.dir ? directionPartsStage(settings.dir) : RIG_STAGES[1]).latestVersion()
  const layer = parts?.document.layers.find((item): item is RigPartLayer => item.kind === 'rig-part')
  return layer ? weaponTipOf(layer) : null
}

/** `hand` and the weapon part of `version`, by the poses it was drawn from; empty for any other motion. */
export async function poseHandFields(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings,
  version: { version: number; document: PixelDocument }, held: HeldArm | null | undefined): Promise<RigFields> {
  if (!settings.aiPlan?.pose) return {}
  const path = join(stage.dir, 'plans', `${version.version}.json`)
  const pose = (await exists(path) ? await readJson(path) as AiMotionPlan : settings.aiPlan).pose
  if (!pose) return {}
  const { doc, frames } = await poseFrames(asset, pose)
  if (!frames.length || !ARM_ENDS.every((id) => frames[0].model.world.has(id))) return {}

  const place = posePlacer(pose, frames, version.document.width)
  // Along the floor: seen from above, a hand that only hangs low is not behind the body.
  const d = cameraFor(pose.fit.view).d.setY(0).normalize()
  const { template } = frames[0].model
  const parent = (id: string): string => template.parts.find((part) => part.id === id)!.parent!
  const depth = (model: PosedModel, id: string): number => new Vector3().setFromMatrixPosition(model.world.get(id)!).dot(d)
  const rest = posedModel(pose.fit)
  const forearm = (model: PosedModel, id: Hand): number => {
    const [from, to] = [parent(id), id].map((part) => jointAt(pose.fit, model, part))
    return Math.atan2(from.y - to.y, to.x - from.x) * 180 / Math.PI
  }
  // The back of a walk is its front turned over: worked out before it is, near and far as the model sheet shows them.
  const turned = (point: Point): Point => pose.mirror ? { x: 2 * pose.fit.ground.x - point.x, y: point.y } : point
  const inside = ({ x, y }: Point): boolean => x >= 0 && y >= 0 && x < version.document.width && y < version.document.height
  const cell = ({ x, y }: Point): Point => ({ x: Math.floor(x), y: Math.floor(y) })
  const nearer: Hand = depth(rest, 'hand_l') - depth(rest, 'hand_r') > LEVEL ? 'hand_l' : 'hand_r'
  const main: Hand = held === 'left' ? 'hand_l' : held === 'right' ? 'hand_r' : nearer
  const weapon = held === 'none' ? null : await weaponAt(asset, settings)
  const reach = weapon && (pose.mirror ? { x: -weapon.reach.x, y: weapon.reach.y } : weapon.reach)

  const hands: Record<HoldSide, (Grip | null)[]> = { left: [], right: [] }
  const parts: NonNullable<RigFields['partRig']>['frames'] = []
  for (const { id: cutId } of version.document.frames) {
    const cut = doc.cuts.findIndex(({ id }) => id === cutId)
    const model = frames[cut]?.model
    parts.push({ parts: [] })
    if (!model) {
      hands.left.push(null)
      hands.right.push(null)
      continue
    }
    const shoulders = ARM_ENDS.reduce((sum, id) => sum + depth(model, parent(parent(id))), 0) / 2
    for (const id of ARM_ENDS) {
      const grip = jointAt(place(cut, id), model, id)
      const at = cell(turned(grip))
      const behind = shoulders - depth(model, id)
      const track = hands[SIDES[id]]
      if (!inside(at)) { track.push(null); continue }
      const layer = behind > LEVEL ? 'back' : 'front'
      const hold = weapon && reach && id === main
      if (!hold) { track.push({ at: [at.x, at.y], pose: 'held', layer }); continue }
      const swing = rotate(reach, forearm(model, id) - forearm(rest, id) + (doc.cuts[cut].weaponAngle ?? 0))
      const tip = cell(turned({ x: grip.x + swing.x, y: grip.y + swing.y }))
      track.push({ at: [at.x, at.y], pose: weaponPose([at.x, at.y], [tip.x, tip.y]), layer })
      const end = { x: Math.max(0, Math.min(version.document.width - 1, tip.x)), y: Math.max(0, Math.min(version.document.height - 1, tip.y)) }
      parts.at(-1)!.parts.push({
        id: weapon.partId, name: weapon.name, pivot: [at.x, at.y], ...(inside(tip) && { tips: { [weapon.tipId]: [tip.x, tip.y] } }),
        box: { x: Math.min(at.x, end.x), y: Math.min(at.y, end.y), width: Math.abs(at.x - end.x) + 1, height: Math.abs(at.y - end.y) + 1 }
      })
    }
  }
  return {
    ...(parts.some((frame) => frame.parts.length) && { partRig: { version: 1, weapon: { partId: weapon!.partId, tipId: weapon!.tipId }, frames: parts } }),
    hand: { version: 1, source: 'rig', frames: hands[SIDES[main]], hands }
  }
}
