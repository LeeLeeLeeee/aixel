/**
 * M10d: a 모형 동작 turned into a rig motion's plan (design 5-4). Each cut's 3D pose is projected from the fit's camera
 * and given to the 2D rig as what changed since the rest pose: bone angles turn by how much their screen angle moved,
 * the whole body moves by how far its root moved, planted feet and the hit chain reach by IK for where the model's end
 * went, parts are ordered by camera depth, and a limb crossing the body is marked `turn`. Pure math, no Python: the
 * ground fit (one build, then the body moved onto the floor row) is done by the stage, which can run Python.
 */
import { Vector3 } from 'three'
import { bodySlides, motionBodyNames } from '../../../shared/bodyWords'
import type { PartNames } from '../../../shared/partNames'
import { bodyPlanFor } from '../../../shared/bodyPlan'
import { limbEnd, motionForBody, motionGround, motionMatch, motionPose, motionRestPose, wheelRadius, wheelSpin } from '../../../shared/bodyMotion'
import type { MannequinFit, MannequinPose, MannequinTemplate } from '../../../shared/mannequin'
import { cameraFor, partLowest, partMask, posedModel, straightPrim, toScreen, type Camera, type PosedModel } from '../../../shared/mannequinModel'
import { curledIn, flatCurlWarning } from '../../../shared/partCurl'
import { cutInAir, cutPose, type MotionDoc } from '../../../shared/mannequinMotion'
import type { ShortGroup } from '../../../shared/motions'
import type { RigMotionPlan, RigPlanCut, RigPose } from '../../../shared/rig'
import type { MotionCut } from '../../../shared/mannequinMotion'
import type { Point, RigPart, RigSkeleton } from './document'
import { separatedSideLegs } from './drawnSideLegs'
import { partLabel } from './rigNames'
import { rotate, solveSkeleton } from './rigSolve'

/** Depth differences below this (키 단위) keep the rig's own order (design 6-4). */
const SAME_DEPTH = 0.02
/** A bone under this many cells on screen points at the camera: its screen angle is not used (5-5). */
const END_ON_CELLS = 2
/** A part whose screen length changes by this many cells is a 「새로 그릴 모양」 (5-5, M10e's first value). */
const NEW_SHAPE_CELLS = 2
/** The steps a foreshortened part is rounded to (5-5): cuts with the same step and face share one shape. */
const STEPS = [100, 75, 50, 25]
/** A drawn shape is never stretched past these (a part drawn almost end-on in the rest pose). */
const SCALE_MIN = 0.15
const SCALE_MAX = 4
/** A part moved off its joint by more than this many cells is said (관절 벌어짐). */
const GAP_CELLS = 2
/** IK targets stay this far inside the two bones' reach, so the Python reach check (0.5 cell) passes. */
const REACH_MARGIN = 0.6
/** Under this share of +Z on screen across, the direction does not travel sideways (`s`, `n`). */
const TRAVEL_ACROSS = 0.3
/** A foot this close to the floor (cells) stands on it: the plan check reads the floor row, not 2 % of the height. */
const DOWN_CELLS = 1.2
/** How far a swinging foot found on the floor row is lifted off it (cells). */
const LIFT_CELLS = 1.5
/** A standing foot that moved this much more than `travel` since the cut before has stepped anew (not held). */
const STEP_CELLS = 2
/** The drawn limb's length over the model's is kept within these (a limb drawn almost end-on, a missing bone). */
const LIMB_RATIO = { min: 0.25, max: 4 }

export interface ModelCut {
  pose: RigPose
  cut: RigPlanCut
  /** Plain Korean, one line each (관절 벌어짐, 못 미침, 새로 그릴 모양, 몸 앞뒤가 바뀜). */
  notes: string[]
  /** The rig IK chains standing on the floor in this cut: only these may touch the floor row. */
  standing: string[]
  /**
   * The rig leg chains the ground fit may lift off the floor row in this cut: legs (chains ending in a 틀 contact)
   * whose lower part the pose does not move. Arms and moved joints stay as the pose puts them.
   */
  free: string[]
  /** M10e: rig bone → the 「새로 그릴 모양」 group key it uses in this cut. */
  short: Record<string, string>
}

export interface ModelPlan {
  cuts: ModelCut[]
  loop: boolean
  /** Cells per cut on screen. */
  travel: number
  hit: RigMotionPlan['hit']
  /** Notes for the whole motion (뼈 대응, 제자리 이동). */
  notes: string[]
  ground?: 'floor' | 'none'
  slide?: string[]
  support?: string[]
  /** M10e: the foreshortened parts, grouped by bone, step and face (design 5-5). */
  shapes: ShortGroup[]
}

/** The rig side of a model motion: its skeleton and its parts back to front (06's layer order). */
export interface ModelRig {
  skeleton: RigSkeleton
  canvas?: { width: number; height: number }
  parts: Pick<RigPart, 'id' | 'parent' | 'joint' | 'role'>[]
}

const round1 = (n: number): number => Math.round(n * 10) / 10
const nearestStep = (ratio: number): number => STEPS.reduce((best, step) => Math.abs(step / 100 - ratio) < Math.abs(best / 100 - ratio) ? step : best)
const FACE_WORD = { front: '앞', back: '뒤', side: '옆' } as const

/**
 * 5-5: a part needs a new shape in a cut when its screen length moved 2 cells from the rest pose, another side shows,
 * or it is end-on (under 2 cells) in only one of the two. Rounding to the same step does not cancel it.
 */
export function needsShape(rest: { cells: number; face: string }, now: { cells: number; face: string }): boolean {
  return Math.abs(now.cells - rest.cells) >= NEW_SHAPE_CELLS || rest.face !== now.face || (rest.cells < END_ON_CELLS) !== (now.cells < END_ON_CELLS)
}

/** 「왼 위팔 50% · 옆」: a group as the screen says it. */
export function shortLabel(group: Pick<ShortGroup, 'bone' | 'step' | 'face' | 'endOn' | 'wheel' | 'part' | 'reveal'>, names?: PartNames): string {
  if (group.reveal) return `${partLabel(group.part, names)} · 드러남`
  if (group.wheel) return `${partLabel(group.bone, names)} 무늬 ${group.wheel.phase + 1} · ${Math.round(group.wheel.degrees)}°`
  return `${partLabel(group.bone, names)} ${group.step}% · ${FACE_WORD[group.face]}${group.endOn ? ' · 카메라 쪽' : ''}`
}

/**
 * U1: the group as the motion screen says it to a person, 「왼 위팔 (옆)」: no length step. `shortLabel` stays the
 * shape's stored name and what the AI reads.
 */
export function shortScreenLabel(group: Pick<ShortGroup, 'bone' | 'step' | 'face' | 'endOn' | 'wheel' | 'part' | 'reveal'>, names?: PartNames): string {
  if (group.reveal || group.wheel) return shortLabel(group, names)
  return `${partLabel(group.bone, names)} (${FACE_WORD[group.face]}${group.endOn ? ', 카메라 쪽' : ''})`
}
const wrap = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180

function jointAt(model: PosedModel, id: string): Vector3 {
  const m = model.world.get(id)
  if (!m) throw new Error(`모형에 부위 ${id}가 없습니다`)
  return new Vector3().applyMatrix4(m)
}

function tipAt(model: PosedModel, id: string): Vector3 {
  const part = model.parts.find((p) => p.id === id)
  const m = model.world.get(id)
  if (!part || !m) throw new Error(`모형에 부위 ${id}가 없습니다`)
  return part.tip.clone().applyMatrix4(m)
}

/** Which twin of a `_l_`/`_r_` pair is nearer the camera in the rest pose, by joint depth (null when level). */
function nearSide(fit: MannequinFit, model: PosedModel, camera: Camera, left: string, right: string): 'l' | 'r' | null {
  const dl = toScreen(fit, camera, jointAt(model, left)).depth
  const dr = toScreen(fit, camera, jointAt(model, right)).depth
  if (Math.abs(dl - dr) < SAME_DEPTH) return null
  return dl > dr ? 'l' : 'r'
}

/**
 * Rig bone id → model part id (design 6-5). Model-filled rigs use the model's ids. An old rig's `*_near`/`*_far`
 * goes to the twin nearer or farther from the camera; its root goes to the model's top part when that name is not
 * a bone of its own. Bones the model has no part for (어깨, 엉덩이, 뒷발목 마디) are left out: they keep their rest
 * angle and follow their parent.
 */
export function modelBoneMap(skeleton: RigSkeleton, fit: MannequinFit): Map<string, string> {
  const template = bodyPlanFor(fit)
  const ids = new Set(template.parts.map((p) => p.id))
  const model = posedModel(fit)
  const camera = cameraFor(fit.view)
  const top = template.parts.find((p) => p.parent === null)!.id
  const boneIds = new Set(skeleton.bones.map((b) => b.id))
  const out = new Map<string, string>()
  for (const bone of skeleton.bones) {
    if (ids.has(bone.id)) {
      out.set(bone.id, bone.id)
      continue
    }
    if (bone.parent === null) {
      if (!boneIds.has(top)) out.set(bone.id, top)
      continue
    }
    const words = bone.id.split('_')
    const at = words.findIndex((w) => w === 'near' || w === 'far')
    if (at < 0) continue
    const twin = (side: 'l' | 'r'): string => words.map((w, i) => (i === at ? side : w)).join('_')
    const [left, right] = [twin('l'), twin('r')]
    if (!ids.has(left) || !ids.has(right)) continue
    const near = nearSide(fit, model, camera, left, right) ?? 'r'
    const wanted = words[at] === 'near' ? near : near === 'l' ? 'r' : 'l'
    out.set(bone.id, wanted === 'l' ? left : right)
  }
  return out
}

interface Seen {
  /** Screen angle of joint → tip, degrees, + counter-clockwise as `rig2d`. */
  angle: number
  /** Screen length ÷ (3D length × scale): 1 side-on, 0 end-on. */
  ratio: number
  /** Screen length in cells. */
  cells: number
  face: 'front' | 'back' | 'side'
  depth: number
  flat?: number
  joint: Point
}

function seen(fit: MannequinFit, camera: Camera, model: PosedModel, id: string): Seen {
  const joint = jointAt(model, id)
  const tip = tipAt(model, id)
  const a = toScreen(fit, camera, joint)
  const b = toScreen(fit, camera, tip)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const cells = Math.hypot(dx, dy)
  const full = joint.distanceTo(tip) * fit.scale
  const forward = new Vector3(0, 0, 1).transformDirection(model.world.get(id)!)
  const facing = forward.dot(camera.d)
  const flat = model.parts.find((part) => part.id === id)?.prims.map(straightPrim).find((prim) => prim.kind === 'flat')
  return {
    angle: (Math.atan2(-dy, dx) * 180) / Math.PI,
    ratio: full > 0 ? cells / full : 1,
    cells,
    ...(flat ? { flat: flat.normal.clone().transformDirection(model.world.get(id)!).dot(camera.d) } : {}),
    face: facing > 0.5 ? 'front' : facing < -0.5 ? 'back' : 'side',
    depth: toScreen(fit, camera, joint.clone().add(tip).multiplyScalar(0.5)).depth,
    joint: { x: a.x, y: a.y }
  }
}

function seenAll(fit: MannequinFit, camera: Camera, model: PosedModel): Map<string, Seen> {
  return new Map(model.template.parts.map((p) => [p.id, seen(fit, camera, model, p.id)]))
}

/** The model chain name → the rig's IK chain name with the same two bones (after mapping), if any. */
function rigChains(template: MannequinTemplate, skeleton: RigSkeleton, map: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>()
  for (const [name, [upper, lower]] of Object.entries(template.chains)) {
    const found = Object.entries(skeleton.ik).find(([, chain]) => map.get(chain.bones[0]) === upper && map.get(chain.bones[1]) === lower)
    if (found) out.set(name, found[0])
  }
  return out
}

/** Whether `pose` turns or moves any of `parts` away from the fit's rest pose. */
function movesFrom(rest: MannequinPose, pose: MannequinPose, parts: string[]): boolean {
  const keys = new Set([...Object.keys(rest), ...Object.keys(pose)].filter((key) => parts.some((part) => key.startsWith(`${part}.`))))
  return [...keys].some((key) => (pose[key] ?? 0) !== (rest[key] ?? 0))
}

const hasMove = (pose: MannequinPose, id: string): boolean => ['x', 'y', 'z'].some((axis) => (pose[`${id}.${axis}`] ?? 0) !== 0)

function withoutMove(pose: MannequinPose, id: string): MannequinPose {
  const out = { ...pose }
  for (const axis of ['x', 'y', 'z']) delete out[`${id}.${axis}`]
  return out
}

/** Where `id`'s parts sit back to front in one pose (rank per part id), see `modelPlan`. */
function depthOrder(rig: ModelRig, map: Map<string, string>, rest: Map<string, Seen>, now: Map<string, Seen>): Record<string, number> {
  const bones = new Map(rig.skeleton.bones.map((b) => [b.id, b]))
  const modelOf = (part: ModelRig['parts'][number]): string | null => {
    let bone = bones.get(part.joint ?? part.id)
    while (bone) {
      const m = map.get(bone.id)
      if (m) return m
      bone = bone.parent ? bones.get(bone.parent) : undefined
    }
    return null
  }
  const models = rig.parts.map(modelOf)
  const restDepth = models.map((m) => (m ? rest.get(m)!.depth : 0))
  // The rig's own order stands for the rest pose: the i-th part back to front takes the i-th smallest rest depth, and
  // moves by as much as its model part moved toward or away from the camera.
  const sorted = [...restDepth].sort((a, b) => a - b)
  const depth = models.map((m, i) => sorted[i] + (m ? now.get(m)!.depth - rest.get(m)!.depth : 0))
  const order = rig.parts.map((_, i) => i).sort((a, b) => (Math.abs(depth[a] - depth[b]) < SAME_DEPTH ? a - b : depth[a] - depth[b]))
  return Object.fromEntries(order.map((i, rank) => [rig.parts[i].id, rank]))
}

/**
 * W56b: the weapon part's bone (a part with the 장비 role, cut on a bone of no flesh under the hand), or null. The
 * model has no part for it: it follows the hand, turned by each cut's 무기 각도.
 */
export function weaponBoneOf(skeleton: Pick<RigSkeleton, 'bones'>, parts: Pick<RigPart, 'id' | 'joint' | 'role'>[]): string | null {
  const ids = new Set(skeleton.bones.map((b) => b.id))
  const equip = parts.find((p) => p.role === 'equip' && ids.has(p.joint ?? p.id))
  if (equip) return equip.joint ?? equip.id
  return skeleton.bones.find((b) => b.id === 'weapon' && b.radius === 0)?.id ?? null
}

/**
 * W56b: each cut's 무기 각도 put on the weapon bone, on top of what the pose gives it. Run after the held arm is fixed
 * (`holdArm` clears every turn under the hand), so the weapon turns from the hand either way.
 */
export function turnWeapon(poses: RigPose[], bone: string | null, cuts: Pick<MotionCut, 'weaponAngle'>[]): RigPose[] {
  if (!bone) return poses
  return poses.map((pose, i) => {
    const angle = cuts[i]?.weaponAngle ?? 0
    if (!angle) return pose
    return { ...pose, rot: { ...pose.rot, [bone]: (pose.rot[bone] ?? 0) + angle } }
  })
}

/** W56b: the cuts (from 1) whose weapon tip lands outside the picture, so the drawn weapon is cut off there. */
export function weaponTipsOff(skeleton: RigSkeleton, bone: string | null, poses: RigPose[], canvas: { width: number; height: number }): number[] {
  const tip = bone ? skeleton.tips[bone] : undefined
  const rest = bone ? skeleton.bones.find((b) => b.id === bone) : undefined
  if (!tip || !rest) return []
  return poses.flatMap((pose, i) => {
    const at = solveSkeleton(skeleton, pose).get(rest.id)
    if (!at) return []
    const turned = rotate({ x: tip.x - rest.pivot.x, y: tip.y - rest.pivot.y }, at.angle)
    const x = Math.round(at.pivot.x + turned.x)
    const y = Math.round(at.pivot.y + turned.y)
    return x < 0 || y < 0 || x >= canvas.width || y >= canvas.height ? [i + 1] : []
  })
}

export const weaponOffNote = (cuts: number[]): string => `무기 끝이 그림 밖으로 나갑니다: ${cuts.map((n) => `컷 ${n}`).join(', ')}`

export const UNMAPPED_BONES_GUIDE = '이 알림은 짓기를 막지 않습니다. 이 뼈를 움직이려면 컷을 지은 뒤 「편집기에서 손질」을 열어 해당 뼈의 자세를 바꾸세요.'

/**
 * The rig plan of `motion` on this character: one pose per cut (rot, root move, part moves, IK for planted feet and
 * the hit, depth order, turn), the motion's air, loop, travel and hit. `ground` is not fitted here (see the stage).
 */
export function modelPlan(fit: MannequinFit, source: MotionDoc, rig: ModelRig, cutOffset = 0, frames?: ReturnType<typeof import('../../../shared/motionPoseChecks').projectMotion>): ModelPlan {
  const match = motionMatch(source, fit)
  const motion = motionForBody(source, fit, match)
  const ground = motionGround(source)
  const template = bodyPlanFor(fit)
  const names = motionBodyNames(template)
  const { skeleton } = rig
  const camera = cameraFor(fit.view)
  const map = modelBoneMap(skeleton, fit)
  const chains = rigChains(template, skeleton, map)
  // A side walk compares lengths as the walk holds them: seen level, the 04 picture's raised arms have none.
  const restModel = posedModel(fit, fit.sideWalk ? motionRestPose(fit) : fit.rest, ground)
  const moves = (pose: MannequinPose, parts: string[]): boolean => movesFrom(fit.rest, pose, parts)
  const rest = seenAll(fit, camera, restModel)
  if (fit.sideWalk) {
    // The arms were drawn as the cut's own camera shows them.
    const cut = seenAll(fit, cameraFor({ ...fit.view, elevation: fit.sideWalk.elevation }), posedModel(fit, fit.rest, ground))
    for (const [id, now] of rest) if (/^(arm|hand)_/.test(id)) rest.set(id, { ...now, angle: cut.get(id)!.angle })
    for (const { far, near } of fit.sideWalk.borrowed ?? []) {
      const from = rest.get(near[0])!.joint
      const to = rest.get(far[0])!.joint
      far.forEach((id, i) => {
        const twin = rest.get(near[i])!
        rest.set(id, { ...twin, depth: rest.get(id)!.depth, joint: { x: twin.joint.x - from.x + to.x, y: twin.joint.y - from.y + to.y } })
      })
    }
  }
  const top = template.parts.find((p) => p.parent === null)!.id
  const rootBone = skeleton.bones.find((b) => b.parent === null)
  if (!rootBone) throw new Error('뼈대에 부모 없는 뼈가 없습니다')
  const notes: string[] = []
  if (match.omitted.length) notes.push(`이 몸의 같은 각도로 옮길 수 없는 값은 쓰지 않습니다 (${match.omitted.join(', ')})`)
  const curled = [...new Set(motion.cuts.flatMap((_, i) => curledIn(template, cutPose(motion, i))))]
  if (curled.length) notes.push(flatCurlWarning(curled))
  const wheels = new Map((template.chainKinds ?? []).flatMap((chain) => chain.kind === 'wheel' ? [[chain.part, chain] as const] : []))
  const radii = wheels.size ? wheelRadius(fit, restModel) : new Map<string, number>()
  const sideView = Math.abs(camera.d.x) > 0.999
  if (sideView) for (const wheel of wheels.values()) {
    if (!wheel.phases) continue
    const step = Math.abs(wheelSpin(wheel, radii, motion.travel)) / (360 / wheel.spokes / wheel.phases)
    const advance = Math.round(step) % wheel.phases
    if (step >= 1 && advance === 0) notes.push(`${partLabel(wheel.part)} 무늬가 멈춘 것처럼 보일 수 있습니다. 컷마다 같은 무늬를 고릅니다`)
    else if (advance > wheel.phases / 2) notes.push(`${partLabel(wheel.part)} 무늬 ${wheel.phases}장 중 컷마다 ${advance}장씩 넘어가 거꾸로 도는 것처럼 보일 수 있습니다`)
  }
  const weapon = weaponBoneOf(skeleton, rig.parts)
  const unmapped = skeleton.bones.filter((b) => !map.has(b.id) && b.id !== weapon).map((b) => partLabel(b.id))
  if (unmapped.length) notes.push(`모형에 없는 뼈 ${unmapped.length}개(${unmapped.join(', ')})는 기준 각도로 두고 부모를 따릅니다. ${UNMAPPED_BONES_GUIDE}`)
  const across = camera.r.z
  const sideways = Math.abs(across) >= TRAVEL_ACROSS
  if (motion.travel !== 0 && !sideways) notes.push('이 방향은 제자리 이동 검사를 하지 않습니다')
  const hitChain = motion.hit ? chains.get(motion.hit.chain) ?? null : null
  if (motion.hit && !hitChain) notes.push(`타격 사슬 ${motion.hit.chain}에 맞는 리그 사슬이 없어 타격을 비웁니다`)
  const rootParts = new Set(rig.parts.filter((p) => p.parent === null).map((p) => p.id))
  const lastAngle = new Map<string, number>()
  /** Rig bone → the drawn (non-effect) part on it: only a drawn part gets a new shape. */
  const drawnPart = new Map<string, string>()
  for (const p of rig.parts) if (p.role !== 'fx' && !drawnPart.has(p.joint ?? p.id)) drawnPart.set(p.joint ?? p.id, p.id)
  const partFor = (id: string): string | undefined => {
    const bone = [...map].find(([, part]) => part === id)?.[0]
    if (!bone) return undefined
    const slot = skeleton.slots?.find(({ bones }) => bones.includes(bone))
    return drawnPart.get(bone) ?? rig.parts.find((p) => p.id === slot?.id && p.role !== 'fx')?.id
  }
  const contacts = template.contactWays
  const support = contacts && [...new Set(Object.keys(contacts).flatMap((id) => partFor(id) ?? []))]
  const slide = contacts && [...new Set(Object.keys(contacts).flatMap((id) => contacts[id] === 'plant' ? [] : partFor(id) ?? []))]
  const groups = new Map<string, ShortGroup>()
  const guideAt = new Map<string, number>()
  const reveals = template.parts.flatMap((part) => {
    if (!rig.canvas || rest.get(part.id)?.flat === undefined || rig.parts.some((p) => p.id === part.id || map.get(p.joint ?? p.id) === part.id)) return []
    const bone = [...map].find(([id, model]) => model === part.parent && drawnPart.has(id))?.[0]
    return bone ? [{ modelPart: part.id, parent: drawnPart.get(bone)!, bone }] : []
  })
  const cuts: ModelCut[] = []
  const planted: Set<string>[] = []
  /** `cut:chain` → the standing foot's screen x in the model. */
  const feetAt = new Map<string, number>()
  // A rig bone the model lacks between the chain's end and the foot (a mouse's hock, 6-5) keeps its rest angle on the
  // shin: the chain's end goes where the model's ankle puts the foot, less that bone.
  const feetOf = new Map<string, { bone: string; off: Point }>()
  const pivots = new Map(skeleton.bones.map((b) => [b.id, b.pivot]))
  for (const [name, [, lower]] of Object.entries(template.chains)) {
    const rigName = chains.get(name)
    const end = limbEnd(template, lower)
    if (!rigName || !end || end === lower) continue
    const chain = skeleton.ik[rigName]
    const foot = [...map].find(([, part]) => part === end)?.[0]
    if (foot) feetOf.set(rigName, { bone: foot, off: { x: pivots.get(foot)!.x - chain.end.x, y: pivots.get(foot)!.y - chain.end.y } })
  }
  // M12b: the drawn limbs are seldom as long as the model's (a 모형 left at its default 체형): an end moves on the rig by
  // the model's move times the drawn chain's length over the model's, so a short drawn leg takes short steps it can
  // reach, and the body moves (travel, bob) by the standing legs' ratio.
  const limbRatio = new Map<string, number>()
  for (const [name, [upper, lower]] of Object.entries(template.chains)) {
    const rigName = chains.get(name)
    const end = limbEnd(template, lower)
    if (!rigName || !end) continue
    const chain = skeleton.ik[rigName]
    const [b0, b1] = chain.bones.map((id) => pivots.get(id)!)
    const drawn = Math.hypot(b1.x - b0.x, b1.y - b0.y) + Math.hypot(chain.end.x - b1.x, chain.end.y - b1.y)
    const tip = end === lower ? toScreen(fit, camera, tipAt(restModel, end)) : rest.get(end)!.joint
    const knee = rest.get(lower)!.joint
    const hip = rest.get(upper)!.joint
    const model = Math.hypot(knee.x - hip.x, knee.y - hip.y) + Math.hypot(tip.x - knee.x, tip.y - knee.y)
    if (drawn > 0 && model > 0) limbRatio.set(rigName, Math.min(LIMB_RATIO.max, Math.max(LIMB_RATIO.min, drawn / model)))
  }
  const plant = ground === 'none' ? [] : template.contacts.filter((id) => !contacts || contacts[id] === 'plant')
  const legs = Object.keys(template.chains).filter((name) => chains.has(name) && plant.includes(limbEnd(template, template.chains[name][1]) ?? ''))
  const legRatios = legs.flatMap((name) => limbRatio.get(chains.get(name)!) ?? [])
  const bodyRatio = legRatios.length ? legRatios.reduce((a, b) => a + b, 0) / legRatios.length : 1
  // W111: the front of a new walk has its height in picture cells already, so long drawn legs do not sink it further.
  const rootRatio = fit.newWalk && fit.view.elevation ? Math.min(1, bodyRatio) : bodyRatio
  const poses = frames?.map(f => f.pose) ?? motion.cuts.map((_, index) => motionPose(fit, motion, index, undefined, false))
  const models = frames?.map(f => f.model) ?? poses.map((pose) => posedModel(fit, pose, ground))
  const standing = frames?.map(f => new Set(f.support)) ?? models.map((model) => new Set(plant.filter((id) => {
    const lowest = partLowest(model, id) ?? Infinity
    return contacts ? lowest <= 0.02 : lowest * fit.scale <= DOWN_CELLS
  })))
  // In this side rig the drawing establishes the leg spread and body height. Transfer the cyclic stride and lift
  // around those drawn joints. A model-relative hip-to-foot offset would bring the separated feet back together.
  const drawnGait = ground === 'floor' && motion.loop && motion.travel !== 0 && !motion.hit &&
    legs.length > 4 && legs.every((name) => motion.requires?.includes(name) && plant.includes(template.chains[name][1])) &&
    standing.every((feet) => feet.size > 0) && separatedSideLegs(fit, restModel, skeleton).length === legs.length
  const strideMiddle = new Map<string, number>()
  const strideTop = drawnGait ? Math.min(...models.map((model) => toScreen(fit, camera, jointAt(model, top)).y)) : null
  if (drawnGait) for (const name of legs) {
    const lower = template.chains[name][1]
    const xs = models.map((model) => toScreen(fit, camera, tipAt(model, lower)).x)
    strideMiddle.set(name, (Math.min(...xs) + Math.max(...xs)) / 2)
  }
  // W107: the first cut of a new walk continues from its last one, as every other cut does from the one before.
  const joined = !!fit.newWalk && motion.loop
  if (joined) for (const model of models) {
    const now = seenAll(fit, camera, model)
    for (const [bone, part] of map) {
      const a = rest.get(part)!
      const b = now.get(part)!
      if (a.cells >= END_ON_CELLS && b.cells >= END_ON_CELLS) lastAngle.set(bone, wrap(b.angle - a.angle))
    }
  }
  const parentOf = new Map(skeleton.bones.map((bone) => [bone.id, bone.parent]))
  motion.cuts.forEach((cut, index) => {
    const pose = poses[index]
    const model = models[index]
    const now = seenAll(fit, camera, model)
    const cutNotes: string[] = []
    // Screen angle change per mapped bone; an end-on bone keeps the previous cut's.
    const turned = new Map<string, number>()
    const short: Record<string, string> = {}
    const wheelPatterns: Record<string, number> = {}
    for (const [bone, part] of map) {
      const a = rest.get(part)!
      const b = now.get(part)!
      const fore = a.cells < END_ON_CELLS || b.cells < END_ON_CELLS
      // A bone end-on in every cut has no cut to continue from, so it follows its parent.
      const unseen = joined && fore && !lastAngle.has(bone)
      const delta = unseen ? turned.get(parentOf.get(bone) ?? '') ?? 0 : fore ? lastAngle.get(bone) ?? 0 : wrap(b.angle - a.angle)
      if (!unseen) lastAngle.set(bone, delta)
      turned.set(bone, delta)
      // 5-5: the step and the side only group the cuts that need a new shape (`needsShape`).
      const drawn = drawnPart.get(bone)
      if (!drawn) continue
      const wheel = wheels.get(part)
      const flat = a.flat !== undefined && b.flat !== undefined ? { rest: a.flat, now: b.flat } : null
      const flatSide = flat && Math.abs(flat.now) < Math.max(0.08, Math.abs(flat.rest) / 2)
      const restEdge = flat && Math.abs(flat.rest) < 0.08
      const face = flat ? flatSide ? 'side' : flat.now < 0 ? 'back' : 'front' : b.face
      const endOn = flat ? Math.abs(flat.now) < 0.08 : b.cells < END_ON_CELLS
      const shortened = flat ? (!!flatSide !== !!restEdge || (!flatSide && Math.sign(flat.now) !== Math.sign(flat.rest))) : needsShape(a, b)
      const ratio = flat ? Math.abs(flat.now) : b.ratio
      const restRatio = flat ? Math.abs(flat.rest) : a.ratio
      const increment = wheel?.phases ? 360 / wheel.spokes / wheel.phases : 0
      const spin = wheel && increment && sideView && !shortened ? wheelSpin(wheel, radii, motion.travel * (index + cutOffset)) : 0
      const phase = wheel?.phases && increment ? ((Math.round(spin / increment) % wheel.phases) + wheel.phases) % wheel.phases : 0
      if (!shortened && !phase) continue
      if (phase) wheelPatterns[drawn] = phase
      const step = phase ? 100 : endOn ? STEPS.at(-1)! : nearestStep(ratio)
      const key = phase ? `${bone}:wheel:${phase}` : `${bone}:${step}:${face}`
      short[bone] = key
      const group = groups.get(key)
      if (group) {
        group.cutIds.push(cut.id)
        // 「카메라 쪽」 names the group when any of its cuts is end-on, whatever the cut order.
        group.endOn ||= endOn
      } else {
        const scale = phase ? 1 : Math.min(SCALE_MAX, Math.max(SCALE_MIN, restRatio > 0 ? step / 100 / restRatio : SCALE_MAX))
        groups.set(key, { key, bone, part: drawn, step, face, endOn, scale: round1(scale * 10) / 10, cutIds: [cut.id], guideCut: cut.id, turn: 0, ...(phase ? { wheel: { phase, degrees: phase * increment } } : {}) })
        guideAt.set(key, index)
      }
    }
    if (rig.canvas && reveals.length) {
      const mask = partMask(fit, model, rig.canvas.width, rig.canvas.height)
      for (const { bone, ...reveal } of reveals) {
        if (!mask.cells.includes(mask.parts.indexOf(reveal.modelPart) + 1)) continue
        const key = `reveal:${reveal.modelPart}`
        short[key] = key
        const group = groups.get(key)
        if (group) group.cutIds.push(cut.id)
        else {
          groups.set(key, { key, bone, part: reveal.modelPart, step: 100, face: 'front', endOn: false, scale: 1, cutIds: [cut.id], guideCut: cut.id, turn: 0, reveal })
          guideAt.set(key, index)
        }
      }
    }
    const world = new Map<string, number>()
    const rot: Record<string, number> = {}
    for (const bone of skeleton.bones) {
      const up = bone.parent === null ? 0 : world.get(bone.parent) ?? 0
      const mine = map.has(bone.id) && !wheels.has(map.get(bone.id)!) ? Math.round(turned.get(bone.id)!) : up
      world.set(bone.id, mine)
      if (mine - up !== 0) rot[bone.id] = mine - up
    }
    const move: Record<string, Point> = {}
    const rootNow = now.get(top)!.joint
    const rootRest = rest.get(top)!.joint
    const rootMove = { x: Math.round((rootNow.x - rootRest.x) * rootRatio), y: Math.round((rootNow.y - (strideTop ?? rootRest.y)) * rootRatio) }
    if (rootMove.x || rootMove.y) move[rootBone.id] = rootMove
    for (const [bone, part] of map) {
      if (bone === rootBone.id) continue
      const rolling = wheels.has(part) && ground === 'floor'
      if (!rolling && !hasMove(pose, part)) continue
      const still = rolling
        ? { x: rest.get(part)!.joint.x + rootMove.x, y: rest.get(part)!.joint.y + rootMove.y }
        : toScreen(fit, camera, jointAt(posedModel(fit, withoutMove(pose, part), ground), part))
      const d = { x: Math.round(now.get(part)!.joint.x - still.x), y: Math.round(now.get(part)!.joint.y - still.y) }
      if (!d.x && !d.y) continue
      move[bone] = d
      const gap = Math.round(Math.hypot(d.x, d.y))
      if (gap > GAP_CELLS) cutNotes.push(`관절 벌어짐: ${partLabel(bone)} ${gap}칸`)
    }
    // Where each limb's end goes on the rig (design 5-4). A limb the pose leaves as it rests keeps its drawn end, moved
    // by as many cells as the model's end moved. M12b: a limb the pose moves goes where the model puts its end from its
    // own joint (times the drawn length over the model's), so the drawn stance (one foot drawn ahead of the other) does
    // not make one step of a walk wide and the next one crossed. `reachIk` then pulls it inside the two bones' reach.
    let unpinned: ReturnType<typeof solveSkeleton> | null = null
    const reachTo = (name: string): Point | null => {
      const rigName = chains.get(name)
      const [upper, lower] = template.chains[name]
      const end = limbEnd(template, lower)
      if (!rigName || !end) return null
      const chain = skeleton.ik[rigName]
      const a = end === lower ? toScreen(fit, camera, tipAt(restModel, end)) : rest.get(end)!.joint
      const b = end === lower ? toScreen(fit, camera, tipAt(model, end)) : now.get(end)!.joint
      const restOff = feetOf.get(rigName)?.off ?? { x: 0, y: 0 }
      const off = rotate(restOff, world.get(chain.bones[1]) ?? 0)
      const contact = frames?.[index].feet[end]
      if (contact) {
        const center = toScreen(fit, camera, contact.world)
        if (fit.sideWalk) {
          // The drawn ankle sits higher over its sole than the model's: aim the shin at the drawn one (cells, not edges).
          const foot = [...map].find(([, part]) => part === end)?.[0]
          const drawn = foot ? skeleton.groundY + 0.5 - pivots.get(foot)!.y : 0
          const up = drawn - (fit.ground.y - rest.get(end)!.joint.y)
          return { x: b.x + contact.screen.x - center.x - off.x - 0.5, y: b.y + contact.screen.y - center.y - off.y - 0.5 - up }
        }
        return { x: b.x + contact.screen.x - center.x - off.x, y: b.y + contact.screen.y - center.y - off.y }
      }
      const k = limbRatio.get(rigName) ?? 1
      const middle = strideMiddle.get(name)
      if (middle !== undefined) {
        const lift = standing[index].has(end) ? 0 : Math.max(0, partLowest(model, end) ?? 0) * fit.scale * k
        return { x: chain.end.x + (b.x - middle) * k, y: chain.end.y - lift }
      }
      if (!sideways || !moves(pose, [upper, lower, end])) return { x: chain.end.x + restOff.x + (b.x - a.x) * k - off.x, y: chain.end.y + restOff.y + (b.y - a.y) * k - off.y }
      unpinned ??= solveSkeleton(skeleton, { rot, world: {}, move, ik: {}, attach: {}, order: {} })
      const from = unpinned.get(chain.bones[0])!.pivot
      const hip = now.get(upper)!.joint
      return { x: from.x + (b.x - hip.x) * k - off.x, y: from.y + (b.y - hip.y) * k - off.y }
    }
    const feet = standing[index]
    const down = new Set(Object.keys(template.chains).filter((name) => feet.has(limbEnd(template, template.chains[name][1]) ?? '') && chains.has(name)))
    planted.push(down)
    const ikChains = new Set(drawnGait || frames ? legs : down)
    if (motion.hit?.cutId === cut.id && hitChain) ikChains.add(motion.hit.chain)
    // A standing leg still in its rest pose (no turn, end where it was) keeps its drawn shape: IK would only pull the
    // straight leg in by the reach margin and bend it (design 5-4: rotation first, IK for planted feet and the hit).
    const atRest = (name: string, to: Point): boolean => {
      const chain = skeleton.ik[chains.get(name)!]
      return chain.bones.every((bone) => !world.get(bone)) && Math.round(to.x - chain.end.x) === 0 && Math.round(to.y - chain.end.y) === 0
    }
    const ik: Record<string, Point> = {}
    for (const name of ikChains) {
      const [, lower] = template.chains[name]
      const to = reachTo(name)
      if (!to || hasMove(pose, lower)) continue
      if (down.has(name)) feetAt.set(`${index}:${name}`, to.x)
      const hit = motion.hit?.cutId === cut.id && motion.hit.chain === name
      if (!hit && atRest(name, to)) continue
      ik[chains.get(name)!] = to
    }
    // A standing foot keeps the model's screen angle, not one inherited from the IK shin, so its sole stays down.
    const flat: Record<string, number> = {}
    for (const name of down) {
      const foot = feetOf.get(chains.get(name)!)?.bone
      if (foot && ik[chains.get(name)!]) flat[foot] = world.get(foot)!
    }
    const air = ground === 'floor' && cutInAir(cut, pose) && wheels.size === 0
    const order = depthOrder(rig, map, rest, now)
    const changedOrder = rig.parts.some((p, i) => order[p.id] !== i)
    const crossed = changedOrder ? rig.parts.filter((p, i) => {
      if (rootParts.has(p.id)) return false
      return [...rootParts].some((r) => {
        const ri = rig.parts.findIndex((q) => q.id === r)
        return (order[p.id] > order[r]) !== (i > ri)
      })
    }) : []
    if (crossed.length) cutNotes.push(`몸 앞뒤가 바뀜(모형 기준): ${crossed.map((p) => partLabel(p.id, names)).join(', ')}`)
    const shortKeys = Object.values(short)
    if (shortKeys.length) cutNotes.push(`꺾여서 다시 그릴 부위 ${shortKeys.length}개: ${shortKeys.map((key) => shortScreenLabel(groups.get(key)!, names)).join(', ')}`)
    for (const key of shortKeys) if (guideAt.get(key) === index) groups.get(key)!.turn = world.get(groups.get(key)!.bone) ?? 0
    cuts.push({
      pose: { rot, world: flat, move, ik, attach: {}, order: changedOrder ? order : {} },
      cut: { ...(air ? { air: true } : {}), ...(crossed.length ? { turn: true } : {}), ...(Object.keys(wheelPatterns).length ? { wheelPatterns } : {}) },
      notes: cutNotes,
      standing: [...down].map((name) => chains.get(name)!),
      free: legs.filter((name) => !hasMove(pose, template.chains[name][1])).map((name) => chains.get(name)!),
      short
    })
  })
  const n = motion.cuts.length
  const slides: number[] = []
  for (let i = 0; i < n; i++) {
    const next = i + 1 < n ? i + 1 : motion.loop ? 0 : -1
    if (next < 0) continue
    for (const name of planted[i]) {
      const a = feetAt.get(`${i}:${name}`)
      const b = feetAt.get(`${next}:${name}`)
      if (a !== undefined && b !== undefined) slides.push(b - a)
    }
  }
  // Travel is the motion's own number on screen (design 5-4): a standing foot goes back by it every cut, whatever the
  // model's keys do with it (the default walks are drawn in place).
  const travel = sideways ? round1(motion.travel * fit.scale * across * bodyRatio) : 0
  const measured = slides.length ? -slides.reduce((a, b) => a + b, 0) / slides.length : null
  if ((template.geometry === 'humanoid-v1' || travel !== 0) && !bodySlides(template) && sideways && measured !== null && Math.abs(measured - travel) > 1) {
    const subject = template.geometry === 'parts' ? '디딤 부위는' : '디딘 발은'
    const object = template.geometry === 'parts' ? '디딤 부위를' : '디딘 발을'
    notes.push(`모형의 ${subject} 컷마다 ${round1(measured)}칸 움직입니다. 동작의 이동 값(컷마다 ${travel}칸 뒤로)에 맞춰 ${object} 잡습니다`)
  }
  if (!frames) lockPlantedFeet(cuts, planted, feetAt, chains, new Map([...feetOf].map(([rigName, { bone }]) => [rigName, bone])), motion.loop, travel)
  if (!frames) cuts.forEach((c, i) => dropToFeet(skeleton, rootBone.id, c, [...planted[i]].map((name) => chains.get(name)!)))
  for (const c of cuts) reachIk(skeleton, c)
  return {
    cuts, loop: motion.loop, travel,
    hit: motion.hit && hitChain ? { cutId: motion.hit.cutId, chain: hitChain } : null,
    notes,
    ...(source.ground || ground === 'none' ? { ground } : {}),
    ...(ground === 'floor' && contacts ? { slide, support } : {}),
    shapes: [...groups.values()]
  }
}

/**
 * A foot planted in two cuts in a row stays where it stood, moved back by `travel` (the plan's contact rule): the
 * first cut of each planted run keeps the model's target, the next ones follow it.
 */
function lockPlantedFeet(cuts: ModelCut[], planted: Set<string>[], feetAt: Map<string, number>, chains: Map<string, string>, feet: Map<string, string>, loop: boolean, travel: number): void {
  const n = cuts.length
  for (const [name, rigName] of chains) {
    const on = planted.map((set) => set.has(name))
    if (!on.some(Boolean)) continue
    // A run starts where the foot lands: down after a cut it was up, or down again somewhere else (a new step).
    const starts = on.map((v, i) => {
      if (!v) return false
      const prev = i > 0 ? i - 1 : loop ? n - 1 : -1
      if (prev < 0 || !on[prev]) return true
      const moved = feetAt.get(`${i}:${name}`)! - feetAt.get(`${prev}:${name}`)!
      return Math.abs(moved + travel) > STEP_CELLS
    })
    const first = starts.indexOf(true)
    const begin = first < 0 ? 0 : first
    for (let step = 1; step < n; step++) {
      const i = (begin + step) % n
      const prev = (i - 1 + n) % n
      if (!loop && i === 0) continue
      if (!on[i] || !on[prev] || starts[i]) continue
      const before = cuts[prev].pose.ik[rigName]
      if (!before || !cuts[i].pose.ik[rigName]) continue
      cuts[i].pose.ik[rigName] = { x: before.x - travel, y: before.y }
      const foot = feet.get(rigName)
      if (foot && foot in cuts[prev].pose.world) cuts[i].pose.world = { ...cuts[i].pose.world, [foot]: cuts[prev].pose.world[foot] }
    }
  }
}

/**
 * A standing foot held in place can end up past the leg's reach as the body moves on (the rig's legs are not the
 * model's): the body drops until every standing foot is in reach, as a walker's hips dip over the step.
 */
export function dropToFeet(skeleton: RigSkeleton, rootBone: string, c: Pick<ModelCut, 'pose'>, standing: string[]): void {
  const solved = solveSkeleton(skeleton, { ...c.pose, ik: {} })
  const bones = new Map(skeleton.bones.map((b) => [b.id, b.pivot]))
  let drop = 0
  for (const rigName of standing) {
    const chain = skeleton.ik[rigName]
    const target = c.pose.ik[rigName]
    const from = solved.get(chain.bones[0])?.pivot
    if (!target || !from) continue
    const [a, m] = [bones.get(chain.bones[0])!, bones.get(chain.bones[1])!]
    const far = Math.hypot(m.x - a.x, m.y - a.y) + Math.hypot(chain.end.x - m.x, chain.end.y - m.y) - REACH_MARGIN
    const dx = target.x - from.x
    if (Math.abs(dx) >= far) continue
    drop = Math.max(drop, (target.y - from.y) - Math.sqrt(far * far - dx * dx))
  }
  if (drop <= 0) return
  const root = c.pose.move[rootBone] ?? { x: 0, y: 0 }
  c.pose.move = { ...c.pose.move, [rootBone]: { x: root.x, y: round1(root.y + drop) } }
}

/** Keeps every IK target inside its chain's reach (bones solved without IK), saying how far it fell short. */
export function reachIk(skeleton: RigSkeleton, c: Pick<ModelCut, 'pose' | 'notes'>): void {
  const solved = solveSkeleton(skeleton, { ...c.pose, ik: {} })
  const bones = new Map(skeleton.bones.map((b) => [b.id, b]))
  for (const [rigName, target] of Object.entries(c.pose.ik)) {
    const chain = skeleton.ik[rigName]
    const upper = bones.get(chain.bones[0])
    const mid = bones.get(chain.bones[1])
    const from = solved.get(chain.bones[0])?.pivot
    if (!upper || !mid || !from) continue
    const l1 = Math.hypot(mid.pivot.x - upper.pivot.x, mid.pivot.y - upper.pivot.y)
    const l2 = Math.hypot(chain.end.x - mid.pivot.x, chain.end.y - mid.pivot.y)
    const dx = target.x - from.x
    const dy = target.y - from.y
    const dist = Math.hypot(dx, dy)
    const far = l1 + l2 - REACH_MARGIN
    const near = Math.abs(l1 - l2) + REACH_MARGIN
    let to = dist
    if (dist > far) {
      to = far
      // A straight model leg only loses the margin kept off full stretch; that is not worth a note.
      if (dist > l1 + l2) c.notes.push(`${partLabel(chain.bones[1])} 끝이 목표까지 ${round1(dist - far)}칸 못 미침`)
    } else if (dist < near && dist > 0) to = near
    const k = dist > 0 ? to / dist : 1
    c.pose.ik[rigName] = { x: round1(from.x + dx * k), y: round1(from.y + dy * k) }
  }
}

/**
 * A swinging limb drawn on the floor row would read as a foot sliding along it: its end goes up off the floor, held
 * by IK where it was drawn.
 */
export function liftChain(skeleton: RigSkeleton, pose: RigPose, rigName: string): RigPose {
  return nudgeChain(skeleton, pose, rigName, -LIFT_CELLS)
}

/** A limb's end moved `dy` cells down (up when negative), held by IK where it was drawn otherwise. */
export function nudgeChain(skeleton: RigSkeleton, pose: RigPose, rigName: string, dy: number, keepFeet = false): RigPose {
  const chain = skeleton.ik[rigName]
  const target = pose.ik[rigName]
  const solvedAll = solveSkeleton(skeleton, pose)
  // A foot hanging off the limb keeps its angle on screen, so the end moves without the foot tipping.
  const world = { ...pose.world }
  if (keepFeet) for (const b of skeleton.bones) if (b.parent === chain.bones[1] && !(b.id in world)) world[b.id] = solvedAll.get(b.id)!.angle
  if (target) return { ...pose, world, ik: { ...pose.ik, [rigName]: { x: target.x, y: round1(target.y + dy) } } }
  const lower = skeleton.bones.find((b) => b.id === chain.bones[1])!
  const solved = solvedAll.get(lower.id)!
  const off = rotate({ x: chain.end.x - lower.pivot.x, y: chain.end.y - lower.pivot.y }, solved.angle)
  return { ...pose, world, ik: { ...pose.ik, [rigName]: { x: round1(solved.pivot.x + off.x), y: round1(solved.pivot.y + off.y + dy) } } }
}

/** A standing foot drawn above the floor row goes down onto it (its IK end lowered by the rows it floats). */
export function lowerChain(pose: RigPose, rigName: string, rows: number): RigPose {
  const target = pose.ik[rigName]
  if (!target || rows <= 0) return pose
  return { ...pose, ik: { ...pose.ik, [rigName]: { x: target.x, y: target.y + rows } } }
}

/** Snap the pose to whole cells for the floor fit. The build draws the same pose that it checks. */
export function roundPose(pose: RigPose): RigPose {
  const cells = (points: Record<string, Point>) => Object.fromEntries(Object.entries(points).map(([k, p]) => [k, { x: Math.round(p.x), y: Math.round(p.y) }]))
  return { ...pose, move: cells(pose.move), ik: cells(pose.ik) }
}

/** Moves the whole body of one cut down by `dy` cells (root move and every IK target), for the ground fit. */
export function shiftCut(pose: RigPose, rootBone: string, dy: number): RigPose {
  if (!dy) return pose
  const root = pose.move[rootBone] ?? { x: 0, y: 0 }
  const moved = { x: root.x, y: root.y + dy }
  const move = { ...pose.move }
  if (moved.x || moved.y) move[rootBone] = moved
  else delete move[rootBone]
  const ik = Object.fromEntries(Object.entries(pose.ik).map(([k, p]) => [k, { x: p.x, y: round1(p.y + dy) }]))
  return { ...pose, move, ik }
}
