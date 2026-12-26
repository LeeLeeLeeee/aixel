import type { BodyGameSize } from './bodySize'
import { wordJosa } from './korean'

/**
 * M10a 3D 모형(마네킹): the template shape (부위 나무, 각도 이름·축·순서·범위, 체형 값), the fit stored in the 모형
 * stage's rig layer, and the value rules every input (handles, number fields, later AI tools) shares. M11a: the
 * templates themselves are body-plan documents read by id and version (`bodyPlan.ts`).
 * Model coordinates: +X = the character's left, +Y = up, +Z = the character's front. Lengths in 키 단위 (rest height 1).
 */

export const MANNEQUIN_STAGE = 'mannequin'
export const MANNEQUIN_STAGE_LABEL = '모형'

/** A body plan's id (`humanoid`, `quadruped`; M11b adds others). */
export type MannequinTemplateId = string
export type Axis = 'x' | 'y' | 'z'

export interface Vec3 {
  x: number
  y: number
  z: number
}

/** `arm_l_up.raise` → degrees, `hand_r.x` → 키 단위 (the part's move from its joint), `root.y` → height above the floor. */
export type MannequinPose = Record<string, number>

/** A box on a joint (무기, 방패, 모자). Kept for later 판; M10a has no editor for it. */
export interface MannequinExtra {
  id: string
  joint: string
  size: Vec3
  offset: Vec3
  role: 'equip' | 'fx'
}

/** W107: a new walk's side view, seen level. Set per direction, never saved. */
export interface SideWalk {
  /** The height angle the direction's parts were cut at. */
  elevation: number
  /** Far parts drawn with the near ones, each group from the joint it hangs from down. */
  borrowed?: { far: string[]; near: string[] }[]
}

/** `RigPartLayer.mannequin`: one character's model as fitted to its 04 picture. */
export interface MannequinFit {
  template: MannequinTemplateId
  templateVersion: number
  /** 체형 값 by id (BodyValueDef). */
  body: Record<string, number>
  /** 관절 위치 보정 by part id, 키 단위, model coordinates. */
  joints: Record<string, Vec3>
  extras: MannequinExtra[]
  /** The 04 picture's pose. */
  rest: MannequinPose
  /** Drawing-only axes to reset for motion, supplied by the character's initial pose. */
  motionRest?: MannequinPose
  /** Last row included in the head of the reference picture. */
  chinRow?: number
  /** W107: this direction shows a new walk (legs in, sinking, shortened limbs). The library motion itself stays as made. */
  newWalk?: boolean
  sideWalk?: SideWalk
  /** The base direction's camera, degrees (M9: azimuth 0 looks at the front, `s`). */
  view: { azimuth: number; elevation: number }
  /** Cells per 키 1. */
  scale: number
  /** Where the floor point under the root lands on the canvas, in cell edges (x 10.5 = the middle of column 10). */
  ground: { x: number; y: number }
}

export interface AngleDef {
  /** `raise`, `bend`… */
  name: string
  label: string
  axis: Axis
  /** Turning by +value means `sign * value` degrees about `axis` (left side; the right side mirrors y and z). */
  sign: 1 | -1
  min: number
  max: number
}

export interface PartDef {
  id: string
  label: string
  parent: string | null
  side: 'l' | 'r' | null
  /** In the order they are applied (three.js Euler order of their axes). */
  angles: AngleDef[]
  /** W232 「벤드」: how far the part bends into an arc along its length, 앞뒤 then 옆 (degrees over the whole arc). */
  curl?: [AngleDef, AngleDef]
  /** ± range of the part's own move in a pose (키 단위). */
  move: number
  /** M11b: how the part turns (design 2-3); the angles were filled from it unless the plan wrote them out. */
  kind?: JointKind
  /** M11b (`geometry: 'parts'`): joint, tip and shapes as sums of body values, the left side's (the right mirrors x). */
  build?: PartBuild
  /** M11b 치수: the part's length and thickness times these (1 = as the plan sizes it), children's joints moved along. */
  size?: { length: number; thick: number }
}

/** M11b: a size as a sum of body values times numbers: `{ arm: 0.45 }` = 팔 길이 × 0.45, `{ '1': 0.06 }` = 0.06. */
export type Expr = number | Record<string, number>
export interface Vec3Expr {
  x: Expr
  y: Expr
  z: Expr
}

/** M11b part shapes: the M10a three plus 원통 (wheels) and 납작 모양 (a thin convex polygon: fins, wing webs, doors). */
export type ShapeSpec =
  | { kind: 'box'; center: Vec3Expr; size: Vec3Expr; mark?: boolean }
  | { kind: 'capsule'; a: Vec3Expr; b: Vec3Expr; r: Expr }
  | { kind: 'sphere'; center: Vec3Expr; r: Expr; mark?: boolean }
  | { kind: 'cylinder'; a: Vec3Expr; b: Vec3Expr; r: Expr; mark?: boolean }
  | { kind: 'flat'; points: Vec3Expr[]; thick: Expr; mark?: boolean }

export interface PartBuild {
  /** In the parent's frame (the root's for the top part). */
  joint: Vec3Expr
  /** In the part's own frame. */
  tip: Vec3Expr
  shapes: ShapeSpec[]
}

/** 관절 종류 (design 2-3): 굽힘, 공 관절, 머리, 척추, 고정, 바퀴, 날개 뿌리. */
export type JointKind = 'bend' | 'ball' | 'head' | 'spine' | 'fixed' | 'wheel' | 'wing'
export const JOINT_KINDS: readonly JointKind[] = ['bend', 'ball', 'head', 'spine', 'fixed', 'wheel', 'wing']

/** 사슬 (design 2-4): parts that move together. `limb` chains are also `MannequinTemplate.chains` (IK). */
export type ChainSpec =
  | { kind: 'limb'; name: string; parts: [string, string] }
  | { kind: 'segments'; name: string; parts: string[]; spread: 'even' | 'tip' }
  | { kind: 'wing'; name: string; parts: string[]; web: string[] }
  | { kind: 'fin'; name: string; parts: string[] }
  | { kind: 'wheel'; name: string; part: string; phases: 0 | 2 | 3 | 4; spokes: number }
  | { kind: 'rigid'; name: string; part: string }
export const CHAIN_KINDS: readonly ChainSpec['kind'][] = ['limb', 'segments', 'wing', 'fin', 'wheel', 'rigid']

/**
 * M11f 조절값 (design 2-6): one number that turns several angles together (날개 접기). A pose holds it at `@<id>`; at 1
 * each angle in `at` (`wing_l_2.bend`) turns by its degrees. `mirror` is the other side's control (뒤집기 swaps them).
 */
export interface ControlSpec {
  id: string
  label: string
  min: number
  max: number
  at: Record<string, number>
  mirror?: string
  /** M11f (design 2-6): the 여러 마디 사슬 this 휨 was made from when the plan was read; not written in the plan. */
  chain?: string
}

/** The pose key of a control: `@wing_l_fold`. */
export const controlKey = (id: string): string => `@${id}`


/** 닿는 곳 (design 2-5): 디딤, 미끄러짐, 구름; 없음 is a plan with no contacts (and `ground: 'none'`). */
export type ContactWay = 'plant' | 'slide' | 'roll'
export const CONTACT_WAYS: readonly ContactWay[] = ['plant', 'slide', 'roll']

export interface BodyValueDef {
  id: string
  label: string
  min: number
  max: number
  value: number
}

/** The `geometry` values this app can size (리뷰 3: a plan naming another is refused when read, not when drawn). */
export const BODY_GEOMETRIES = ['humanoid-v1', 'quadruped-v1', 'parts'] as const
/**
 * W232: ends the written `geometry` of a plan with a curling part, so an app from before 벤드 refuses the plan instead of
 * drawing it straight. The template keeps the name without it.
 */
const CURL_GEOMETRY = '+curl'
export const plainGeometry = (written: unknown): string => String(written).replace(CURL_GEOMETRY, '')
export const writtenGeometry = (plain: string, curls: boolean): string => curls ? plain + CURL_GEOMETRY : plain

/** The pose value names of 벤드: `torso.curl`, `torso.curl_side`. */
export const CURL_NAMES = ['curl', 'curl_side'] as const
/** Every turn a pose may hold for a part: its joint's angles, then its 벤드. */
export const partTurns = (part: PartDef): readonly AngleDef[] => part.curl ? [...part.angles, ...part.curl] : part.angles

export interface MannequinTemplate {
  id: MannequinTemplateId
  label: string
  version: number
  /** The code that sizes the parts from the body values (`humanoid-v1`): the built-in v1 plans keep their old math. */
  geometry: string
  body: BodyValueDef[]
  /** Parents first. */
  parts: PartDef[]
  /** Two-bone limb chains by name: [upper, lower], the end at the next part's joint. */
  chains: Record<string, [string, string]>
  /** Parts whose lowest point stands on the floor in the rest pose. */
  contacts: string[]
  /** 2D slot of a part drawn with another (주둥이 → 머리); a part not listed is its own slot. */
  slots: Record<string, string>
  /** Left–right pairs whose nearer side 07 names (「이 방향에서 카메라에 가까운 쪽: 오른팔」). */
  sidePairs: { left: string; right: string; word: string }[]
  /** M11b: every chain with its kind (the built-in v1 plans: their limb chains). */
  chainKinds?: ChainSpec[]
  /** M11b: how each part in `contacts` and the sliding or rolling ones meet the floor; `contacts` keeps the 디딤 ones. */
  contactWays?: Record<string, ContactWay>
  /** M11b: the plan's floor: 'none' for a body that swims or flies (design 2-5; used from M11c). */
  ground?: 'floor' | 'none'
  /** M11b: the plan a user plan started from (shown only). */
  from?: { id: string; version: number } | null
  /** M11f: 조절값, in the plan's order (a 좌우 짝 left first). */
  controls?: ControlSpec[]
  /** W75 size: the game size, which side measure is how many person heights (bodySize.ts); none: 키 ×1. */
  gameSize?: BodyGameSize
}

const ROOT_ANGLES: AngleDef[] = [
  { name: 'yaw', label: '돌기', axis: 'y', sign: 1, min: -180, max: 180 },
  { name: 'pitch', label: '숙이기', axis: 'x', sign: 1, min: -180, max: 180 },
  { name: 'roll', label: '옆으로 눕기', axis: 'z', sign: -1, min: -90, max: 90 }
]
/** Root position ranges: x and z ±2, y (height above the floor) 0–2. */
export const ROOT_MOVE = { x: [-2, 2], y: [0, 2], z: [-2, 2] } as const
/** ± range of 관절 위치 보정 (키 단위). */
export const JOINT_SHIFT = 0.15
/** A value of the fit the editor may change, under `layers[i].mannequin`. */
export type MannequinPath = ['rest', string] | ['body', string] | ['joints', string] | ['view'] | ['scale'] | ['ground'] | ['chinRow']

export interface MannequinEdit {
  path: MannequinPath
  /** What the person (or tool) saw; null for a pose value or shift not set yet. */
  before: unknown
  after: unknown
}

export const ROOT_LABEL = '몸 전체'
const POSITION_LABEL: Record<Axis, string> = { x: '왼쪽으로', y: '위로', z: '앞으로' }

/** One pose value's meaning: what the number field and the refusal say. */
export interface PoseKeyInfo {
  key: string
  part: string
  partLabel: string
  label: string
  min: number
  max: number
  /** `값`: a 조절값 (M11f). */
  unit: '°' | '키' | '값'
  /**
   * M11f (리뷰 5, 10): the key and sign this value takes in the pose mirrored left to right. A paired part's value goes
   * to the other side unchanged (both read 「몸 바깥이 +」); a middle part's or the root's turn about y or z and move
   * along x change sign (x → −x), as `angleMatrix` draws the right side; a control goes to its 짝.
   */
  mirror: { key: string; sign: 1 | -1 }
}

/** M11f: the pseudo part a 조절값 key belongs to. */
export const CONTROL_PART = '@'
export const CONTROL_LABEL = '조절값'

export function partDef(template: MannequinTemplate, id: string): PartDef | undefined {
  return template.parts.find((part) => part.id === id)
}

/** Every value a pose may hold for this template, parts in tree order (angles, then x y z), then the root. */
export function poseKeys(template: MannequinTemplate): PoseKeyInfo[] {
  const out: PoseKeyInfo[] = []
  for (const part of template.parts) {
    const other = otherSidePart(template.parts, part)
    const mirror = (name: string, across: boolean): PoseKeyInfo['mirror'] =>
      other ? { key: `${other}.${name}`, sign: 1 } : { key: `${part.id}.${name}`, sign: across ? -1 : 1 }
    for (const angle of partTurns(part)) {
      out.push({ key: `${part.id}.${angle.name}`, part: part.id, partLabel: part.label, label: angle.label, min: angle.min, max: angle.max, unit: '°', mirror: mirror(angle.name, angle.axis !== 'x') })
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      // Paired parts: + x is outward on both sides, so a mirrored pose keeps its numbers.
      const label = axis === 'x' && part.side ? '바깥으로' : POSITION_LABEL[axis]
      out.push({ key: `${part.id}.${axis}`, part: part.id, partLabel: part.label, label: `${label} 옮기기`, min: -part.move, max: part.move, unit: '키', mirror: mirror(axis, axis === 'x') })
    }
  }
  for (const angle of ROOT_ANGLES) {
    const key = `root.${angle.name}`
    out.push({ key, part: 'root', partLabel: ROOT_LABEL, label: angle.label, min: angle.min, max: angle.max, unit: '°', mirror: { key, sign: angle.axis === 'x' ? 1 : -1 } })
  }
  for (const axis of ['x', 'y', 'z'] as const) {
    const key = `root.${axis}`
    out.push({ key, part: 'root', partLabel: ROOT_LABEL, label: axis === 'y' ? '높이 옮기기' : `${POSITION_LABEL[axis]} 옮기기`, min: axis === 'y' ? -ROOT_MOVE.y[1] : ROOT_MOVE[axis][0], max: ROOT_MOVE[axis][1], unit: '키', mirror: { key, sign: axis === 'x' ? -1 : 1 } })
  }
  // 리뷰 3: the editors, the MCP tools, flipping and the save checks read a control's key, range and 짝 from here.
  for (const c of template.controls ?? []) {
    const key = controlKey(c.id)
    out.push({ key, part: CONTROL_PART, partLabel: CONTROL_LABEL, label: c.label, min: c.min, max: c.max, unit: '값', mirror: { key: c.mirror ? controlKey(c.mirror) : key, sign: 1 } })
  }
  return out
}

/** The same part on the other side (`arm_l` ↔ `arm_r`), or null for a middle part or one without its pair. */
export function otherSidePart(parts: readonly PartDef[], part: PartDef): string | null {
  if (!part.side) return null
  const other = part.id.replace(/_(l|r)(?=_|$)/, (m) => (m === '_l' ? '_r' : '_l'))
  return parts.some((p) => p.id === other) ? other : null
}

/**
 * M11f (design 2-6): the pose the model takes: each angle plus every control's value times its `at`, then held inside
 * the angle's range. Keys a pose leaves out are 0, so a control missing from a key blends from 0. The answer holds no
 * control keys.
 */
export function resolvePose(template: MannequinTemplate, pose: MannequinPose): MannequinPose {
  let out: MannequinPose | null = null
  for (const c of template.controls ?? []) {
    const value = pose[controlKey(c.id)]
    if (!value) continue
    out ??= { ...pose }
    for (const [key, deg] of Object.entries(c.at)) out[key] = (out[key] ?? 0) + value * deg
  }
  if (!out) return pose
  // The sums replace the controls, so resolving twice is the same pose.
  for (const key of Object.keys(out)) if (key.startsWith('@')) delete out[key]
  for (const part of template.parts) {
    for (const angle of partTurns(part)) {
      const key = `${part.id}.${angle.name}`
      if (out[key] !== undefined) out[key] = Math.min(angle.max, Math.max(angle.min, out[key]))
    }
  }
  return out
}

/** The angle keys a control's sum holds at a range end in this pose (속성 칸의 「범위 끝」), empty when none. */
export function controlStops(template: MannequinTemplate, pose: MannequinPose): string[] {
  const out: string[] = []
  const sums: Record<string, number> = { ...pose }
  let touched = false
  for (const c of template.controls ?? []) {
    const value = pose[controlKey(c.id)]
    if (!value) continue
    touched = true
    for (const [key, deg] of Object.entries(c.at)) sums[key] = (sums[key] ?? 0) + value * deg
  }
  if (!touched) return out
  for (const part of template.parts) {
    for (const angle of partTurns(part)) {
      const v = sums[`${part.id}.${angle.name}`]
      if (v !== undefined && (v > angle.max + 1e-9 || v < angle.min - 1e-9)) out.push(`${part.label} ${angle.label}`)
    }
  }
  return out
}

export function rootAngles(): readonly AngleDef[] {
  return ROOT_ANGLES
}

/** Plain number text: `30`, `-12.5`, `0.03`. */
export function numberText(value: number): string {
  return String(Math.round(value * 1000) / 1000)
}

export function rangeText(info: Pick<PoseKeyInfo, 'min' | 'max' | 'unit'>): string {
  const span = info.min === -info.max ? `±${numberText(info.max)}` : `${numberText(info.min)}–${numberText(info.max)}`
  return info.unit === '°' ? `${span}°` : info.unit === '값' ? span : `${span} 키`
}

/** Why `value` cannot go in for `key` (unknown name, not a number, out of range), or null. Every input uses this. */
export function poseValueProblem(template: MannequinTemplate, key: string, value: unknown): string | null {
  const info = poseKeys(template).find((k) => k.key === key)
  if (!info) return `${template.label} 모형에는 ${key} 값이 없습니다`
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${info.partLabel} ${info.label}에는 숫자를 넣습니다`
  if (value < info.min - 1e-9 || value > info.max + 1e-9) return `${info.partLabel} ${info.label}${wordJosa(info.label, '은', '는')} ${rangeText(info)}입니다`
  return null
}

export function bodyValueProblem(template: MannequinTemplate, id: string, value: unknown): string | null {
  const def = template.body.find((b) => b.id === id)
  if (!def) return `${template.label} 모형에는 체형 값 ${id}가 없습니다`
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${def.label}에는 숫자를 넣습니다`
  if (value < def.min - 1e-9 || value > def.max + 1e-9) return `${def.label}${wordJosa(def.label, '은', '는')} ${numberText(def.min)}–${numberText(def.max)}입니다`
  return null
}

export function jointShiftProblem(template: MannequinTemplate, id: string, value: unknown): string | null {
  const part = partDef(template, id)
  if (!part) return `${template.label} 모형에는 부위 ${id}가 없습니다`
  const v = value as Partial<Vec3> | null
  if (!v || typeof v !== 'object' || ![v.x, v.y, v.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return `${part.label} 관절 위치 보정에는 x, y, z 숫자를 넣습니다`
  if ([v.x, v.y, v.z].some((n) => Math.abs(n as number) > JOINT_SHIFT + 1e-9)) return `${part.label} 관절 위치 보정은 ±${JOINT_SHIFT} 키 안입니다`
  return null
}

/** Clamps a pose value into its range (handles stop at the range end). */
export function clampPoseValue(template: MannequinTemplate, key: string, value: number): number {
  const info = poseKeys(template).find((k) => k.key === key)
  return info ? Math.min(info.max, Math.max(info.min, value)) : value
}

/** M50: the 모형 stage checks a person may confirm past with a reason (까닭 적고 확정): a picture that truly cannot be fitted. */
export const MANNEQUIN_REASON_CHECKS = ['mannequin-legs-hidden', 'mannequin-legs-off'] as const

export const ELEVATION_RANGE = [0, 90] as const
export const SCALE_RANGE = [4, 2000] as const

/** The base direction camera for a game view (M9 presets: side 0°, top-down 50°, quarter 30°; `e` faces right). */
export function defaultView(camera: 'side' | 'top-down' | 'quarter' | undefined, base: string | undefined): MannequinFit['view'] {
  const azimuth = DIRECTION_AZIMUTH[base ?? (camera === 'quarter' ? 'se' : 'e')] ?? DIRECTION_AZIMUTH.e
  return { azimuth, elevation: camera === 'top-down' ? 50 : camera === 'quarter' ? 30 : 0 }
}

export const ASSET_VIEWPOINTS = ['side', 'top-down', 'quarter'] as const
export type AssetViewpoint = (typeof ASSET_VIEWPOINTS)[number]
export type CharacterCamera = AssetViewpoint

type GameViewpoint = { camera?: AssetViewpoint; view?: 'side' | 'top' }

export function isAssetViewpoint(value: unknown): value is AssetViewpoint {
  return ASSET_VIEWPOINTS.some(viewpoint => viewpoint === value)
}

/** An asset without a saved viewpoint still uses the game camera and the legacy direction-set fallback. */
export function assetViewpoint(
  game: GameViewpoint | null | undefined,
  asset?: { viewpoint?: AssetViewpoint; directionSet?: 'top-down' | 'quarter' }
): AssetViewpoint {
  return asset?.viewpoint ?? game?.camera ?? (game?.view === 'top' ? asset?.directionSet ?? 'top-down' : 'side')
}

/** M29/M10f: a top-down biped faces front. Keep s for legacy characters without a rig. */
export function characterViewpoint(
  game: GameViewpoint | null | undefined,
  meta: { viewpoint?: AssetViewpoint; partRig?: string; directionSet?: 'top-down' | 'quarter' }
) {
  const camera = assetViewpoint(game, meta)
  if (camera === 'side') return { camera, base: 'e', singleOnly: true } as const
  if (camera === 'quarter') return { camera, base: 'se', singleOnly: false } as const
  return { camera, base: !meta.partRig || meta.partRig === 'biped' ? 's' : 'e', singleOnly: false } as const
}

export function modelView(camera: CharacterCamera | undefined, partRig: string | undefined): MannequinFit['view'] {
  const point = characterViewpoint({ camera }, { partRig })
  return defaultView(point.camera, point.base)
}

/** M9 `SCENE_DIRECTION_AZIMUTH`: the camera azimuth that shows the model facing each direction. */
export const DIRECTION_AZIMUTH: Readonly<Record<string, number>> = { s: 0, sw: 45, w: 90, nw: 135, n: 180, ne: 225, e: 270, se: 315 }

/**
 * M10f: the model as seen from `direction` when `fit.view` shows the `base` direction (the 04 picture): the camera turns
 * about the feet by as much as the two directions differ, at the same height angle, scale and ground point.
 */
export function fitFacing(fit: MannequinFit, base: string, direction: string): MannequinFit {
  const azimuth = (((fit.view.azimuth + (DIRECTION_AZIMUTH[direction] ?? 0) - (DIRECTION_AZIMUTH[base] ?? 0)) % 360) + 360) % 360
  return { ...fit, view: { azimuth, elevation: fit.view.elevation } }
}
