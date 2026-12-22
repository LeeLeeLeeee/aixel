/**
 * W126: where the hands and the weapon's end are in a motion drawn from the model. Its pictures have no parts: a hand is
 * where it was found in the drawing (W135), and the model says whose it is, how it turns and where an unseen one goes.
 */
import { join } from 'node:path'
import { Vector3 } from 'three'
import { ARM_ENDS } from '../../shared/initialPose'
import { cameraFor, posedModel, type PosedModel } from '../../shared/mannequinModel'
import { directionPartsStage, RIG_STAGES } from '../../shared/rig'
import type { HoldSide } from '../../shared/kinds'
import type { MannequinFit } from '../../shared/mannequin'
import type { HeldArm } from '../../shared/heldArm'
import type { AiMotionPlan } from '../../shared/motionPlan'
import type { AssetHandle } from '../asset'
import { weaponPose, weaponTipOf, type Grip, type RigFields } from '../exportRig'
import { exists, readJson } from '../fsx'
import type { PixelDocument, Point, RigPartLayer } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { rotate } from '../methods/pixel/rigSolve'
import { pixelAt, type Rgba } from '../png'
import { StageStore } from '../stage'
import type { MotionSettings } from './motions'
import { jointAt, LEVEL, poseFrames, posePlacer } from './poseSheet'

const SIDES = { hand_l: 'left', hand_r: 'right' } as const
type Hand = (typeof ARM_ENDS)[number]
type HandPoints = Record<Hand, Point>

/** Model hands nearer than this (키 단위) cannot tell whose the only hand in the picture is: it is the one in front. */
const TOGETHER = 1 / 8

/** The model's two hands and the drawn two lie the other way round for sure from this (cosine) on. */
const OPPOSITE = -0.5

/**
 * Each cut's hands on its drawing. The finder lists the same hand first in every cut, and the model's layout over the whole
 * motion says whose that is (W146): in one cut alone the drawn arms can lie across the model's. A cut clearly the other way
 * round goes by the model, as one drawn again can be listed the other way. A hand not found keeps the model's place, moved
 * as far as the drawing is off the model in the other cuts. `shoulders` are the model's rows of the two shoulders.
 */
export function drawnHands(cuts: readonly { model: HandPoints; shoulders: Record<Hand, number>; nearer: Hand; found?: readonly Point[] }[], height: number): HandPoints[] {
  const [left, right] = ARM_ENDS
  const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
  const far = (a: Point, b: Point): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2
  /** How far the two hands found lie as the model's do with the first one the left: 1 the same way, -1 the other way round. */
  const firstLeft = cuts.map(({ model, found }): number => {
    if (found?.length !== 2) return 0
    const [a, b] = [minus(model[left], model[right]), minus(found[0], found[1])]
    return (a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) || 1)
  })
  const order = firstLeft.reduce((sum, way) => sum + way, 0) < 0 ? -1 : 1
  const taken = cuts.map(({ model, found = [] }, i): Partial<HandPoints> => {
    if (found.length === 2) {
      const leftFirst = (firstLeft[i] * order < OPPOSITE ? -order : order) > 0
      return { [left]: found[leftFirst ? 0 : 1], [right]: found[leftFirst ? 1 : 0] }
    }
    const pairs = found.flatMap((a) => found.filter((b) => b !== a).map((b) => ({ [left]: a, [right]: b }) as HandPoints))
    const cost = (pair: HandPoints): number => far(pair[left], model[left]) + far(pair[right], model[right])
    return pairs.length ? pairs.reduce((best, pair) => cost(pair) < cost(best) ? pair : best) : {}
  })
  const middle = (values: number[]): number => {
    const sorted = values.sort((a, b) => a - b)
    return sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : 0
  }
  /**
   * How far the drawn hand is off the model's. One never found takes the other's height only: arms may both be drawn closer in.
   * Seen from above, the model's far shoulder is higher; the drawing has both at one height (W146).
   */
  const shift = (id: Hand): Point => {
    const other = id === left ? right : left
    const off = (hand: Hand): Point[] => taken.flatMap((hands, i) => hands[hand]
      ? [minus(hands[hand], { x: cuts[i].model[hand].x, y: cuts[i].model[hand].y - cuts[i].shoulders[hand] + cuts[i].shoulders[id] })] : [])
    const own = off(id)
    const heights = own.length ? own : off(other)
    return { x: middle(own.map(({ x }) => x)), y: middle(heights.map(({ y }) => y)) }
  }
  const moved = (id: Hand, i: number, by: Point): Point => ({ x: cuts[i].model[id].x + by.x, y: cuts[i].model[id].y + by.y })
  const pairShift = { [left]: shift(left), [right]: shift(right) } as HandPoints
  cuts.forEach(({ model, nearer, found }, i) => {
    if (found?.length !== 1) return
    const [l, r] = ARM_ENDS.map((id) => far(found[0], moved(id, i, pairShift[id])))
    const id = Math.sqrt(far(model[left], model[right])) < height * TOGETHER ? nearer : l < r ? left : right
    taken[i] = { [id]: found[0] }
  })
  const rest = { [left]: shift(left), [right]: shift(right) } as HandPoints
  // A cut taken before the hands were kept stays where it was.
  return cuts.map(({ model, found }, i) => found
    ? { [left]: taken[i][left] ?? moved(left, i, rest[left]), [right]: taken[i][right] ?? moved(right, i, rest[right]) } as HandPoints
    : model)
}

/** The painted cell nearest to `at`: a hand that is not seen is behind the drawing, never in the open. */
export function behindDrawing(image: Rgba, at: Point): Point {
  let best = at
  let least = Infinity
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const far = (x - at.x) ** 2 + (y - at.y) ** 2
    if (far < least && pixelAt(image, x, y)) [best, least] = [{ x, y }, far]
  }
  return best
}

/** An arm this straight (share of its length) is stretched out. */
const STRETCHED = 0.95

/** What an arm (its two parts, `chain`) does, in the body's own directions: 앞 is where the body faces. Null without a hand. */
export function armReach({ template, world }: PosedModel, chain: readonly string[]): { way: 'up' | 'ahead' | 'down' | 'back' | 'rest'; behind: boolean; straight: boolean } | null {
  const at = (id: string) => new Vector3().setFromMatrixPosition(world.get(id)!)
  const hand = template.parts.find(({ parent }) => parent === chain[1])?.id
  if (!hand) return null
  const [shoulder, elbow, end] = [at(chain[0]), at(chain[1]), at(hand)]
  const to = end.clone().sub(shoulder)
  const straight = to.length() / (shoulder.distanceTo(elbow) + elbow.distanceTo(end)) > STRETCHED
  to.normalize()
  const way = to.y > 0.4 ? 'up' : to.y < -0.6 ? (to.z > 0.15 ? 'down' : 'rest') : to.z < -0.4 ? 'back' : 'ahead'
  return { way, behind: elbow.z > end.z, straight }
}

/**
 * W134: how the game's item sits in a swinging hand. An arm held up tips it back over the shoulder, a straight arm points it ahead,
 * then down in front; a bent or hanging arm only holds it. The game has one picture for each of four angles on the screen, so the
 * item's direction in the body's side view (`WAYS`: 앞, 위) is turned to `view` and the nearest picture taken.
 */
const WAYS = { up: [-0.34, 0.94], ahead: [0.94, 0.34], down: [0.34, -0.94] } as const
export function itemPose(model: PosedModel, chain: readonly string[], view: MannequinFit['view'], mirror = false): Grip['pose'] {
  const reach = armReach(model, chain)
  if (!reach || reach.way === 'rest' || reach.way === 'back' || (reach.way !== 'up' && !reach.straight)) return 'held'
  const [z, y] = WAYS[reach.way]
  const { r, u } = cameraFor(view)
  const tip = new Vector3(0, y, z)
  const x = tip.dot(r) * (mirror ? -1 : 1)
  const picture = weaponPose([0, 0], [x, -tip.dot(u)])
  // From behind, 앞 is up on the screen like the arm held up: the blow still has to change the picture.
  return picture === 'raised' && reach.way === 'ahead' && x > -0.5 ? 'swing_a' : picture
}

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
  const { pose, hands: found } = await exists(path) ? await readJson(path) as AiMotionPlan : settings.aiPlan
  if (!pose) return {}
  const { doc, frames } = await poseFrames(asset, pose)
  if (!frames.length || !ARM_ENDS.every((id) => frames[0].model.world.has(id))) return {}

  const place = posePlacer(pose, frames, version.document)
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
  // W134: with no one arm holding things, the item is in the hand that strikes while it does.
  const striking = ARM_ENDS.find((id) => doc.swings && template.chains[doc.swings]?.[1] === parent(id))
  const main: Hand = held === 'left' ? 'hand_l' : held === 'right' ? 'hand_r' : striking ?? nearer
  const weapon = held === 'none' ? null : await weaponAt(asset, settings)
  const reach = weapon && (pose.mirror ? { x: -weapon.reach.x, y: weapon.reach.y } : weapon.reach)

  const shown = version.document.frames.flatMap(({ id: cutId }) => {
    const cut = doc.cuts.findIndex(({ id }) => id === cutId)
    const model = frames[cut]?.model
    if (!model) return []
    const at = Object.fromEntries(ARM_ENDS.map((id) => [id, turned(jointAt(place(cut, id), model, id))])) as HandPoints
    const shoulders = Object.fromEntries(ARM_ENDS.map((id) => {
      const shoulder = parent(parent(id))
      return [id, jointAt(place(cut, shoulder), model, shoulder).y]
    })) as Record<Hand, number>
    return [{ cutId, model: at, shoulders, nearer: depth(model, 'hand_l') > depth(model, 'hand_r') ? 'hand_l' as const : 'hand_r' as const, found: found?.[cutId] }]
  })
  const placed = new Map(drawnHands(shown, pose.fit.scale).map((points, i) => [shown[i].cutId, points]))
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
    const seen = found?.[cutId]
    const image = seen && seen.length < ARM_ENDS.length ? await renderFrame(version.document, { blobs: asset.blobs }, cutId, PREVIEW_KINDS) : null
    const shoulders = ARM_ENDS.reduce((sum, id) => sum + depth(model, parent(parent(id))), 0) / 2
    for (const id of ARM_ENDS) {
      const grip = placed.get(cutId)![id]
      const at = image && !seen!.includes(grip) ? behindDrawing(image, cell(grip)) : cell(grip)
      const behind = shoulders - depth(model, id)
      const track = hands[SIDES[id]]
      if (!inside(at)) { track.push(null); continue }
      const layer = behind > LEVEL ? 'back' : 'front'
      const hold = weapon && reach && id === main
      if (!hold) {
        const swings = doc.swings && template.chains[doc.swings]
        track.push({ at: [at.x, at.y], pose: swings && swings[1] === parent(id) ? itemPose(model, swings, pose.fit.view, pose.mirror) : 'held', layer })
        continue
      }
      const swing = rotate(reach, forearm(model, id) - forearm(rest, id) + (doc.cuts[cut].weaponAngle ?? 0))
      const tip = cell({ x: grip.x + (pose.mirror ? -swing.x : swing.x), y: grip.y + swing.y })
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
