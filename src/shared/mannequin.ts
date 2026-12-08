import { wordJosa } from './korean'

/**
 * M10a 3D 모형(마네킹): the two templates (부위 나무, 각도 이름·축·순서·범위, 체형 값), the fit stored in the 모형
 * stage's rig layer, and the value rules every input (handles, number fields, later AI tools) shares.
 * Model coordinates: +X = the character's left, +Y = up, +Z = the character's front. Lengths in 키 단위 (rest height 1).
 */

export const MANNEQUIN_STAGE = 'mannequin'
export const MANNEQUIN_STAGE_LABEL = '모형'
export const MANNEQUIN_TEMPLATE_VERSION = 1

export type MannequinTemplateId = 'humanoid' | 'quadruped'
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
  /** ± range of the part's own move in a pose (키 단위). */
  move: number
}

export interface BodyValueDef {
  id: string
  label: string
  min: number
  max: number
  value: number
}

export interface MannequinTemplate {
  id: MannequinTemplateId
  label: string
  version: number
  body: BodyValueDef[]
  /** Parents first. */
  parts: PartDef[]
  /** Two-bone limb chains by name: [upper, lower], the end at the next part's joint. */
  chains: Record<string, [string, string]>
  /** Parts whose lowest point stands on the floor in the rest pose. */
  contacts: string[]
}

const ROOT_ANGLES: AngleDef[] = [
  { name: 'yaw', label: '돌기', axis: 'y', sign: 1, min: -180, max: 180 },
  { name: 'pitch', label: '숙이기', axis: 'x', sign: 1, min: -90, max: 90 },
  { name: 'roll', label: '옆으로 눕기', axis: 'z', sign: -1, min: -90, max: 90 }
]
/** Root position ranges: x and z ±2, y (height above the floor) 0–2. */
export const ROOT_MOVE = { x: [-2, 2], y: [0, 2], z: [-2, 2] } as const
/** ± range of 관절 위치 보정 (키 단위). */
export const JOINT_SHIFT = 0.15
const LIMB_MOVE = 0.03
const BODY_MOVE = 0.05

const a = (name: string, label: string, axis: Axis, sign: 1 | -1, min: number, max: number): AngleDef => ({ name, label, axis, sign, min, max })
const raise = (min: number, max: number) => a('raise', '앞으로 들기', 'x', -1, min, max)
const spread = (min: number, max: number) => a('spread', '옆으로 벌리기', 'z', 1, min, max)
const twist = a('twist', '바깥으로 돌리기', 'y', 1, -90, 90)
const headAngles = [a('nod', '숙이기', 'x', 1, -40, 60), a('tilt', '왼쪽으로 갸웃', 'z', -1, -40, 40), a('turn', '왼쪽 보기', 'y', 1, -80, 80)]

const SIDE_WORD = { l: '왼', r: '오른' } as const

/** Both sides of a limb part; `label` is the part word after 왼/오른. */
function pair(id: string, label: string, parent: (side: 'l' | 'r') => string, angles: AngleDef[], move = LIMB_MOVE): PartDef[] {
  return (['l', 'r'] as const).map((side) => ({ id: id.replace('*', side), label: `${SIDE_WORD[side]}${label.length === 1 ? '' : ' '}${label}`, parent: parent(side), side, angles, move }))
}

const HUMANOID: MannequinTemplate = {
  id: 'humanoid', label: '사람형', version: MANNEQUIN_TEMPLATE_VERSION,
  body: [
    { id: 'head', label: '머리 높이', min: 0.1, max: 0.4, value: 0.18 },
    { id: 'shoulder', label: '어깨 폭', min: 0.12, max: 0.45, value: 0.26 },
    { id: 'torso', label: '몸통 길이', min: 0.15, max: 0.45, value: 0.3 },
    { id: 'arm', label: '팔 길이', min: 0.2, max: 0.6, value: 0.42 },
    { id: 'leg', label: '다리 길이', min: 0.2, max: 0.65, value: 0.48 },
    { id: 'limb', label: '팔다리 굵기', min: 0.03, max: 0.14, value: 0.06 },
    { id: 'depth', label: '몸통 두께', min: 0.06, max: 0.3, value: 0.14 }
  ],
  parts: [
    { id: 'pelvis', label: '골반', parent: null, side: null, angles: [], move: BODY_MOVE },
    { id: 'torso', label: '몸통', parent: 'pelvis', side: null, move: BODY_MOVE,
      angles: [a('bend', '앞으로 숙이기', 'x', 1, -30, 90), a('side', '왼쪽으로 기울이기', 'z', -1, -40, 40), a('twist', '왼쪽으로 비틀기', 'y', 1, -60, 60)] },
    { id: 'neck', label: '목', parent: 'torso', side: null, angles: headAngles, move: BODY_MOVE },
    { id: 'head', label: '머리', parent: 'neck', side: null, angles: headAngles, move: BODY_MOVE },
    ...pair('arm_*_up', '위팔', () => 'torso', [raise(-60, 180), spread(-20, 170), twist]),
    ...pair('arm_*_lo', '아래팔', (s) => `arm_${s}_up`, [a('bend', '굽히기', 'x', -1, 0, 150)]),
    ...pair('hand_*', '손', (s) => `arm_${s}_lo`, [a('bend', '굽히기', 'x', -1, -80, 80), a('tilt', '바깥으로 꺾기', 'z', 1, -40, 40)]),
    ...pair('leg_*_up', '허벅지', () => 'pelvis', [raise(-45, 120), spread(-20, 80), twist]),
    ...pair('leg_*_lo', '정강이', (s) => `leg_${s}_up`, [a('bend', '굽히기', 'x', 1, 0, 150)]),
    ...pair('foot_*', '발', (s) => `leg_${s}_lo`, [a('bend', '발끝 들기', 'x', -1, -45, 45), a('tilt', '바깥으로 꺾기', 'z', 1, -30, 30)])
  ],
  chains: { arm_l: ['arm_l_up', 'arm_l_lo'], arm_r: ['arm_r_up', 'arm_r_lo'], leg_l: ['leg_l_up', 'leg_l_lo'], leg_r: ['leg_r_up', 'leg_r_lo'] },
  contacts: ['foot_l', 'foot_r']
}

const QUADRUPED: MannequinTemplate = {
  id: 'quadruped', label: '네발짐승', version: MANNEQUIN_TEMPLATE_VERSION,
  body: [
    { id: 'body', label: '몸길이', min: 0.6, max: 3, value: 1.6 },
    { id: 'leg', label: '다리 길이', min: 0.15, max: 1.2, value: 0.55 },
    { id: 'neck', label: '목 길이', min: 0.05, max: 0.8, value: 0.25 },
    { id: 'head', label: '머리 크기', min: 0.12, max: 0.7, value: 0.3 },
    { id: 'muzzle', label: '주둥이 길이', min: 0.02, max: 0.5, value: 0.15 },
    { id: 'tail', label: '꼬리 길이', min: 0.05, max: 1.6, value: 0.6 },
    { id: 'depth', label: '몸통 두께', min: 0.15, max: 0.8, value: 0.35 }
  ],
  parts: [
    { id: 'spine', label: '허리', parent: null, side: null, angles: [], move: BODY_MOVE },
    { id: 'chest', label: '가슴', parent: 'spine', side: null, move: BODY_MOVE,
      angles: [a('bend', '아래로 숙이기', 'x', 1, -30, 30), a('side', '앞쪽을 왼쪽으로', 'y', 1, -30, 30), a('twist', '왼쪽으로 비틀기', 'z', -1, -30, 30)] },
    { id: 'neck', label: '목', parent: 'chest', side: null, angles: headAngles, move: BODY_MOVE },
    { id: 'head', label: '머리', parent: 'neck', side: null, angles: headAngles, move: BODY_MOVE },
    { id: 'muzzle', label: '주둥이', parent: 'head', side: null, angles: [], move: BODY_MOVE },
    { id: 'tail_1', label: '꼬리 1', parent: 'spine', side: null, angles: [a('raise', '위로 들기', 'x', 1, -60, 90), a('swing', '끝을 왼쪽으로', 'y', -1, -80, 80)], move: BODY_MOVE },
    { id: 'tail_2', label: '꼬리 2', parent: 'tail_1', side: null, angles: [a('raise', '위로 들기', 'x', 1, -60, 90), a('swing', '끝을 왼쪽으로', 'y', -1, -80, 80)], move: BODY_MOVE },
    { id: 'tail_3', label: '꼬리 3', parent: 'tail_2', side: null, angles: [a('raise', '위로 들기', 'x', 1, -60, 90), a('swing', '끝을 왼쪽으로', 'y', -1, -80, 80)], move: BODY_MOVE },
    ...pair('fl_*_up', '앞다리 위', () => 'chest', [raise(-60, 90), spread(-20, 45), twist]),
    ...pair('fl_*_lo', '앞다리 아래', (s) => `fl_${s}_up`, [a('bend', '앞으로 접기', 'x', -1, 0, 150)]),
    ...pair('fl_*_foot', '앞발', (s) => `fl_${s}_lo`, [a('bend', '뒤로 접기', 'x', 1, 0, 150)]),
    ...pair('hl_*_thigh', '뒷허벅지', () => 'spine', [raise(-60, 90), spread(-20, 45), twist]),
    ...pair('hl_*_shin', '뒷정강이', (s) => `hl_${s}_thigh`, [a('bend', '뒤로 접기', 'x', 1, 0, 150)]),
    ...pair('hl_*_foot', '뒷발', (s) => `hl_${s}_shin`, [a('bend', '앞으로 접기', 'x', -1, 0, 150)])
  ],
  chains: { fl_l: ['fl_l_up', 'fl_l_lo'], fl_r: ['fl_r_up', 'fl_r_lo'], hl_l: ['hl_l_thigh', 'hl_l_shin'], hl_r: ['hl_r_thigh', 'hl_r_shin'] },
  contacts: ['fl_l_foot', 'fl_r_foot', 'hl_l_foot', 'hl_r_foot']
}

/** A value of the fit the editor may change, under `layers[i].mannequin`. */
export type MannequinPath = ['rest', string] | ['body', string] | ['joints', string] | ['view'] | ['scale'] | ['ground']

export interface MannequinEdit {
  path: MannequinPath
  /** What the person (or tool) saw; null for a pose value or shift not set yet. */
  before: unknown
  after: unknown
}

export const MANNEQUIN_TEMPLATES: Readonly<Record<MannequinTemplateId, MannequinTemplate>> = { humanoid: HUMANOID, quadruped: QUADRUPED }

/** The template a part-rig body uses (`biped` → 사람형). `custom` has none. */
export function templateForBody(body: string | undefined): MannequinTemplateId | null {
  return body === 'biped' ? 'humanoid' : body === 'quadruped' ? 'quadruped' : null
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
  unit: '°' | '키'
}

export function partDef(template: MannequinTemplate, id: string): PartDef | undefined {
  return template.parts.find((part) => part.id === id)
}

/** Every value a pose may hold for this template, parts in tree order (angles, then x y z), then the root. */
export function poseKeys(template: MannequinTemplate): PoseKeyInfo[] {
  const out: PoseKeyInfo[] = []
  for (const part of template.parts) {
    for (const angle of part.angles) out.push({ key: `${part.id}.${angle.name}`, part: part.id, partLabel: part.label, label: angle.label, min: angle.min, max: angle.max, unit: '°' })
    for (const axis of ['x', 'y', 'z'] as const) {
      // Paired parts: + x is outward on both sides, so a mirrored pose keeps its numbers.
      const label = axis === 'x' && part.side ? '바깥으로' : POSITION_LABEL[axis]
      out.push({ key: `${part.id}.${axis}`, part: part.id, partLabel: part.label, label: `${label} 옮기기`, min: -part.move, max: part.move, unit: '키' })
    }
  }
  for (const angle of ROOT_ANGLES) out.push({ key: `root.${angle.name}`, part: 'root', partLabel: ROOT_LABEL, label: angle.label, min: angle.min, max: angle.max, unit: '°' })
  for (const axis of ['x', 'y', 'z'] as const) {
    out.push({ key: `root.${axis}`, part: 'root', partLabel: ROOT_LABEL, label: axis === 'y' ? '바닥에서 띄우기' : `${POSITION_LABEL[axis]} 옮기기`, min: ROOT_MOVE[axis][0], max: ROOT_MOVE[axis][1], unit: '키' })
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
  return info.unit === '°' ? `${span}°` : `${span} 키`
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

export const ELEVATION_RANGE = [0, 90] as const
export const SCALE_RANGE = [4, 2000] as const

/** The base direction camera for a game view (M9 presets: side 0°, top-down 50°, quarter 30°; `e` faces right). */
export function defaultView(camera: 'side' | 'top-down' | 'quarter' | undefined, base: string | undefined): MannequinFit['view'] {
  const azimuth = DIRECTION_AZIMUTH[base ?? (camera === 'quarter' ? 'se' : 'e')] ?? DIRECTION_AZIMUTH.e
  return { azimuth, elevation: camera === 'top-down' ? 50 : camera === 'quarter' ? 30 : 0 }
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
