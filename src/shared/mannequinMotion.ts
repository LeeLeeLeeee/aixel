/**
 * M10b 자세 모음과 모형 동작: the two library documents, the left–right flip, the in-between cut poses (by elapsed
 * time, not cut number) and the default poses and motions the app starts a library with. Pure: the main process,
 * tests and the editor compute the same poses.
 */
import { bodyPlanFor, bodyPlanProblem, type BodyPlanRef } from './bodyPlan'
import {
  otherSidePart, partDef, poseKeys, poseValueProblem,
  type MannequinFit, type MannequinPose, type MannequinTemplate, type MannequinTemplateId
} from './mannequin'
import { BODY_TURNS, turnBetween, wrapTurn, type BodyTurn } from './bodyTurn'
import { relaxedStance, walkPoses } from './gaits'
import { partLowest, posedModel } from './mannequinModel'
import type { TemplateSource } from './motionTemplates'

export interface PoseEntry {
  /** Never changes (a rename keeps it). */
  id: string
  name: string
  note: string
  pose: MannequinPose
}

/** 자세 모음: named poses for one template. */
export interface PoseSetDoc {
  kind: 'poses'
  name: string
  template: MannequinTemplateId
  templateVersion: number
  poses: PoseEntry[]
}

export type Ease = 'step' | 'linear' | 'smooth'
export const EASES: readonly Ease[] = ['step', 'linear', 'smooth']
export const EASE_WORDS: Record<Ease, string> = { step: '바로 바뀜', linear: '고르게', smooth: '부드럽게' }

export interface MotionCut {
  /** Character working copy only. Neither field belongs to a confirmed version. */
  held?: 'person'
  support?: string[]
  id: string
  label: string
  ms: number
  /** Unset: worked out from the pose (the lowest point more than 2% of the height above the floor). */
  air?: boolean
  /**
   * W56b 무기 각도: degrees the weapon part turns from the hand holding it in this cut, + counter-clockwise on screen;
   * unset is 0 (the weapon follows the hand). Kept on the cut, so moving a cut moves it; cuts between keys keep their own.
   */
  weaponAngle?: number
}

export interface MotionKey {
  pose: MannequinPose
  /** From this key to the next. */
  ease: Ease
  /** The pose it was loaded from (「자세: 겨누기」); a copy, not a link. */
  note?: string
}

/** 모형 동작: cuts first (count and ms), keys on cuts, the cuts between worked out by time. */
export interface MotionWave {
  chain: string
  axis: 'side' | 'bend'
  amplitude: number
  cycles: number
  grow: number
}

export interface MotionDoc {
  kind: 'motion'
  name: string
  template: MannequinTemplateId
  templateVersion: number
  cuts: MotionCut[]
  /** Cut id → key. The first cut is always a key. */
  keys: Record<string, MotionKey>
  loop: boolean
  /** W228: which way the whole body turns, picked by the person. Older motions have none. */
  turn?: BodyTurn
  ground?: 'floor' | 'none'
  /** Use projected cells for the keyed root height, independent of character scale. */
  rootYCells?: true
  waves?: MotionWave[]
  /** Named chains that the motion needs on another body. */
  requires?: string[]
  /** Forward (+Z) per cut for an in-place loop, 키 단위 (used when the motion becomes a rig motion). */
  travel: number
  hit: { cutId: string; chain: string } | null
  /** W134: the arm chain that swings what the hand holds in the game: the item turns with that arm's pose. Unset: it is only held. */
  swings?: string
  /** M11d-2: made from a 동작 틀 with these values (design v4 6-3); a hand edit stops following them. */
  from?: TemplateSource
}

export type MannequinLibraryDoc = PoseSetDoc | MotionDoc

export const CUT_LIMIT = { min: 1, max: 24 } as const
export const MS_LIMIT = { min: 20, max: 60000 } as const
export const WEAPON_ANGLE_LIMIT = { min: -180, max: 180 } as const
/** A part (or the whole body) counts as on the floor within this share of the height. */
export const FLOOR_TOLERANCE = 0.02

// ── 좌우 뒤집기 ─────────────────────────────────────────────

function otherSide(template: MannequinTemplate, id: string): string | null {
  const def = partDef(template, id)
  return def ? otherSidePart(template.parts, def) : null
}

const clean = (n: number): number => (Object.is(n, -0) ? 0 : n)

/**
 * The pose mirrored left to right, each value moved as `poseKeys` says (`PoseKeyInfo.mirror`): paired parts swap sides
 * and keep their numbers, middle parts and the root change the sign of turns about y and z and moves along x, controls
 * go to their 짝. Twice is the same pose.
 */
export function flipPose(ref: BodyPlanRef, pose: MannequinPose): MannequinPose {
  const mirror = new Map(poseKeys(bodyPlanFor(ref)).map((k) => [k.key, k.mirror]))
  const out: MannequinPose = {}
  for (const [key, value] of Object.entries(pose)) {
    const to = mirror.get(key)
    if (to) out[to.key] = clean(value * to.sign)
    else out[key] = value
  }
  return out
}

/** The chosen paired part's values put on the same part of the other side (왼팔 → 오른팔), or null for a middle part. */
export function copyToOtherSide(ref: BodyPlanRef, pose: MannequinPose, part: string): MannequinPose | null {
  const other = otherSide(bodyPlanFor(ref), part)
  if (!other) return null
  const out: MannequinPose = {}
  for (const [key, value] of Object.entries(pose)) if (!key.startsWith(`${other}.`)) out[key] = value
  for (const [key, value] of Object.entries(pose)) if (key.startsWith(`${part}.`)) out[`${other}${key.slice(part.length)}`] = value
  return out
}

export function otherSideLabel(ref: BodyPlanRef, part: string): string | null {
  const template = bodyPlanFor(ref)
  const other = otherSide(template, part)
  return other ? partDef(template, other)?.label ?? null : null
}

// ── 키가 아닌 컷 ────────────────────────────────────────────

/** Each cut's start time: the sum of the ms before it. */
export function cutStarts(cuts: readonly MotionCut[]): number[] {
  const out: number[] = []
  let t = 0
  for (const cut of cuts) {
    out.push(t)
    t += cut.ms
  }
  return out
}

export function motionLength(cuts: readonly MotionCut[]): number {
  return cuts.reduce((sum, cut) => sum + cut.ms, 0)
}

function blend(a: MannequinPose, b: MannequinPose, u: number, turns: Partial<Record<string, number>>): MannequinPose {
  const out: MannequinPose = {}
  for (const key of new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(turns)])) {
    const turn = turns[key]
    const value = (a[key] ?? 0) + (turn ?? (b[key] ?? 0) - (a[key] ?? 0)) * u
    const rounded = Math.round((turn === undefined ? value : wrapTurn(value)) * 1000) / 1000
    if (rounded !== 0) out[key] = rounded
  }
  return out
}

/**
 * The pose of cut `index`: a key's own pose, or the one between the key before and the key after, by elapsed time.
 * `step` holds the key before; `smooth` uses 3u² − 2u³ (never past either key). After the last key a loop heads back
 * to the first key at the motion's full length; a motion that does not loop holds the last key.
 */
export function cutPose(motion: Pick<MotionDoc, 'cuts' | 'keys' | 'loop' | 'turn'>, index: number): MannequinPose {
  const { cuts, keys } = motion
  const cut = cuts[index]
  if (!cut) return {}
  if (keys[cut.id]) return keys[cut.id].pose
  const starts = cutStarts(cuts)
  const keyed = cuts.map((c, i) => (keys[c.id] ? i : -1)).filter((i) => i >= 0)
  const before = [...keyed].reverse().find((i) => i < index)
  if (before === undefined) return keys[cuts[keyed[0]]?.id]?.pose ?? {}
  const after = keyed.find((i) => i > index)
  const from = keys[cuts[before].id]
  if (after === undefined && !motion.loop) return from.pose
  const to = after === undefined ? keys[cuts[keyed[0]].id] : keys[cuts[after].id]
  const end = after === undefined ? motionLength(cuts) : starts[after]
  const u = (starts[index] - starts[before]) / (end - starts[before])
  if (from.ease === 'step') return from.pose
  const turn = after === undefined ? null : turnBetween(motion, before, after)
  return blend(from.pose, to.pose, from.ease === 'smooth' ? u * u * (3 - 2 * u) : u,
    turn ? { 'root.pitch': turn['root.pitch'], 'root.yaw': turn['root.yaw'] } : {})
}

/** Whether a cut is in the air (its own `air`, else the pose's lowest point above 2% of the height). */
export function cutInAir(cut: MotionCut, pose: MannequinPose): boolean {
  return cut.air ?? (pose['root.y'] ?? 0) > FLOOR_TOLERANCE
}

/** Parts the template stands on (feet) that touch the floor in this pose on this body. */
export function plantedParts(fit: MannequinFit, pose: MannequinPose): string[] {
  const model = posedModel(fit, pose)
  return model.template.contacts.filter((id) => {
    const low = partLowest(model, id)
    return low !== null && low <= FLOOR_TOLERANCE + 1e-9
  })
}

// ── 문서 검사 ───────────────────────────────────────────────

export function poseProblem(ref: BodyPlanRef, pose: MannequinPose): string | null {
  const template = bodyPlanFor(ref)
  for (const [key, value] of Object.entries(pose)) {
    const problem = poseValueProblem(template, key, value)
    if (problem) return problem
  }
  return null
}

export function msProblem(ms: unknown): string | null {
  if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < MS_LIMIT.min || ms > MS_LIMIT.max) return `컷 시간은 ${MS_LIMIT.min}–${MS_LIMIT.max}ms 정수입니다`
  return null
}

/** Why the document cannot be saved, or null. Every edit (screen, later AI tools) goes through this. */
export function libraryDocProblem(doc: MannequinLibraryDoc): string | null {
  if (!doc.name.trim()) return '이름을 적어 주세요'
  const plan = bodyPlanProblem(doc.template, doc.templateVersion)
  if (plan) return plan
  if (doc.kind === 'poses') {
    const names = new Set<string>()
    const ids = new Set<string>()
    for (const entry of doc.poses) {
      if (!entry.name.trim()) return '자세 이름을 적어 주세요'
      if (names.has(entry.name)) return `같은 이름의 자세가 있습니다: ${entry.name}`
      if (ids.has(entry.id)) return `자세 id가 겹칩니다: ${entry.id}`
      names.add(entry.name)
      ids.add(entry.id)
      const problem = poseProblem(doc, entry.pose)
      if (problem) return `${entry.name}: ${problem}`
    }
    return null
  }
  if (doc.cuts.length < CUT_LIMIT.min || doc.cuts.length > CUT_LIMIT.max) return `컷은 ${CUT_LIMIT.min}–${CUT_LIMIT.max}개입니다`
  const ids = new Set<string>()
  for (const [i, cut] of doc.cuts.entries()) {
    if (!cut.id || ids.has(cut.id)) return `컷 ${i + 1}의 id가 비었거나 겹칩니다`
    ids.add(cut.id)
    const ms = msProblem(cut.ms)
    if (ms) return `컷 ${i + 1}: ${ms}`
    const weapon = cut.weaponAngle
    if (weapon !== undefined && (typeof weapon !== 'number' || !Number.isFinite(weapon) || weapon < WEAPON_ANGLE_LIMIT.min || weapon > WEAPON_ANGLE_LIMIT.max)) {
      return `컷 ${i + 1}: 무기 각도는 ${WEAPON_ANGLE_LIMIT.min}–${WEAPON_ANGLE_LIMIT.max}°입니다`
    }
  }
  if (!doc.keys[doc.cuts[0].id]) return '첫 컷은 키입니다'
  for (const [id, key] of Object.entries(doc.keys)) {
    const at = doc.cuts.findIndex((c) => c.id === id)
    if (at < 0) return `없는 컷의 키가 있습니다: ${id}`
    if (!EASES.includes(key.ease)) return `컷 ${at + 1}: 모르는 보간 ${String(key.ease)}`
    if (doc.rootYCells && (key.pose['root.y'] ?? 0) < 0) return `컷 ${at + 1}: 바닥에서 띄우기 · 0–2픽셀`
    const problem = poseProblem(doc, key.pose)
    if (problem) return `컷 ${at + 1}: ${problem}`
  }
  const template = bodyPlanFor(doc)
  for (const cut of doc.cuts) {
    if (cut.support?.some(id => !template.contacts.includes(id))) return '몸 틀에 없는 디딤발입니다'
  }
  if (doc.turn !== undefined && !BODY_TURNS.includes(doc.turn)) return '도는 방향을 다시 골라 주세요'
  if (doc.ground !== undefined && doc.ground !== 'floor' && doc.ground !== 'none') return '바닥 맞춤은 바닥 또는 없음입니다'
  for (const name of doc.requires ?? []) {
    if (!template.chains[name] && !template.chainKinds?.some((chain) => chain.name === name)) return `모르는 필수 사슬입니다: ${name}`
  }
  for (const wave of doc.waves ?? []) {
    const chain = template.chainKinds?.find((c) => c.name === wave.chain && c.kind === 'segments')
    if (!chain || chain.kind !== 'segments' || !chain.parts.every((id) => template.parts.find((p) => p.id === id)?.angles.some((a) => a.name === wave.axis))) return `물결을 넣을 ${wave.axis} 사슬이 없습니다: ${wave.chain}`
    if (!Number.isInteger(wave.cycles) || wave.cycles < 1) return '물결 횟수는 양의 정수입니다'
    if (!Number.isFinite(wave.amplitude) || !Number.isFinite(wave.grow) || wave.grow < 0) return '물결 크기와 증가율을 숫자로 적어 주세요. 증가율은 0 이상입니다'
  }
  if (!Number.isFinite(doc.travel)) return '이동 거리는 숫자입니다'
  if (doc.hit) {
    if (!ids.has(doc.hit.cutId)) return '타격 컷이 없습니다'
    if (!bodyPlanFor(doc).chains[doc.hit.chain]) return `모르는 팔다리 사슬입니다: ${doc.hit.chain}`
  }
  if (doc.swings !== undefined && !bodyPlanFor(doc).chains[doc.swings]) return `모르는 팔다리 사슬입니다: ${doc.swings}`
  return null
}

/** A cut id not used yet in this motion (`c1`, `c2`…). */
export function newCutId(cuts: readonly MotionCut[]): string {
  const used = new Set(cuts.map((c) => c.id))
  let n = cuts.length + 1
  while (used.has(`c${n}`)) n++
  return `c${n}`
}

// ── 기본 자세와 기본 동작 ─────────────────────────────────────

const HUMAN_POSES: Record<string, { pose: MannequinPose; note: string }> = {
  '서 있기': { pose: { 'arm_l_up.spread': 5, 'arm_r_up.spread': 5 }, note: '틀의 0 자세에서 팔만 조금 벌림' },
  '걷기 한 발': {
    pose: {
      'leg_l_up.raise': 25, 'leg_l_lo.bend': 5, 'leg_r_up.raise': -20, 'leg_r_lo.bend': 15, 'foot_r.bend': -10,
      'arm_l_up.raise': -20, 'arm_r_up.raise': 25, 'arm_l_lo.bend': 15, 'arm_r_lo.bend': 25
    },
    note: '왼발이 앞에서 땅에 닿는 순간'
  },
  웅크리기: {
    pose: {
      'torso.bend': 35, 'leg_l_up.raise': 85, 'leg_r_up.raise': 85, 'leg_l_lo.bend': 125, 'leg_r_lo.bend': 125,
      'foot_l.bend': 35, 'foot_r.bend': 35, 'arm_l_up.raise': 40, 'arm_r_up.raise': 40, 'arm_l_lo.bend': 60, 'arm_r_lo.bend': 60, 'head.nod': -20
    },
    note: '무릎을 깊게 굽히고 몸을 숙임'
  },
  앉기: {
    pose: { 'leg_l_up.raise': 90, 'leg_r_up.raise': 90, 'leg_l_lo.bend': 10, 'leg_r_lo.bend': 10, 'arm_l_up.raise': -25, 'arm_r_up.raise': -25, 'arm_l_up.spread': 15, 'arm_r_up.spread': 15 },
    note: '바닥에 다리를 펴고 앉음'
  },
  뛰어오르기: {
    pose: {
      'root.y': 0.25, 'leg_l_up.raise': 60, 'leg_l_lo.bend': 90, 'leg_r_up.raise': 10, 'leg_r_lo.bend': 60,
      'arm_l_up.raise': 150, 'arm_r_up.raise': 150, 'arm_l_up.spread': 20, 'arm_r_up.spread': 20, 'head.nod': -15
    },
    note: '바닥에서 0.25 키 뜸'
  },
  겨누기: {
    pose: {
      'torso.twist': 20, 'neck.turn': -10, 'head.turn': -15, 'arm_r_up.raise': 90, 'arm_r_lo.bend': 5,
      'arm_l_up.raise': 75, 'arm_l_up.spread': -15, 'arm_l_lo.bend': 45, 'leg_l_up.raise': 20, 'leg_r_up.raise': -15, 'leg_r_lo.bend': 10
    },
    note: '오른팔을 앞으로 뻗고 왼손으로 받침'
  }
}

const QUAD_POSES: Record<string, { pose: MannequinPose; note: string }> = {
  '서 있기': { pose: { 'tail_1.raise': 15 }, note: '틀의 0 자세에서 꼬리만 조금 듦' },
  걷기: {
    pose: {
      'hl_l_thigh.raise': 34, 'hl_l_shin.bend': 34, 'fl_l_up.raise': -47, 'fl_l_lo.bend': 106, 'fl_l_foot.bend': 79,
      'hl_r_thigh.raise': -4, 'hl_r_shin.bend': 34, 'hl_r_foot.bend': 38, 'fl_r_up.raise': -22, 'fl_r_lo.bend': 46, 'fl_r_foot.bend': 24,
      'tail_1.raise': 10, 'tail_1.swing': 8
    },
    note: '왼 뒷발이 앞에 닿고 왼 앞발을 듦'
  },
  달리기: {
    pose: {
      'fl_l_up.raise': 60, 'fl_r_up.raise': 45, 'hl_l_thigh.raise': -50, 'hl_r_thigh.raise': -40,
      'fl_l_foot.bend': 30, 'fl_r_foot.bend': 60, 'hl_l_foot.bend': 40, 'hl_r_foot.bend': 20, 'root.y': 0.08, 'tail_1.raise': 25, 'neck.nod': 10
    },
    note: '네 다리를 앞뒤로 뻗어 뜬 순간'
  },
  웅크리기: {
    pose: {
      'chest.bend': 15, 'fl_l_up.raise': 20, 'fl_r_up.raise': 20, 'fl_l_lo.bend': 30, 'fl_r_lo.bend': 30, 'fl_l_foot.bend': 50, 'fl_r_foot.bend': 50,
      'hl_l_thigh.raise': 45, 'hl_r_thigh.raise': 45, 'hl_l_shin.bend': 80, 'hl_r_shin.bend': 80, 'hl_l_foot.bend': 40, 'hl_r_foot.bend': 40, 'tail_1.raise': -10
    },
    note: '몸을 낮추고 뛸 준비'
  },
  엎드리기: {
    pose: {
      'fl_l_up.raise': 80, 'fl_r_up.raise': 80, 'fl_l_foot.bend': 10, 'fl_r_foot.bend': 10,
      'hl_l_thigh.raise': 80, 'hl_r_thigh.raise': 80, 'hl_l_shin.bend': 140, 'hl_r_shin.bend': 140, 'hl_l_foot.bend': 60, 'hl_r_foot.bend': 60,
      'neck.nod': 20, 'tail_1.raise': -20
    },
    note: '배를 바닥에 대고 엎드림'
  }
}

/** The default poses and motions are written for the built-in plans' v1 part and angle names. */
const DEFAULTS_VERSION = 1

/** 손 흔들어 인사: what every waving cut keeps, the right upper arm forward and a little out. */
const WAVE: MannequinPose = { 'arm_r_up.raise': 90, 'arm_r_up.spread': 20 }

/** The plans with default poses and motions (M11c adds the new bodies'). */
export const DEFAULT_POSE_PLANS: readonly MannequinTemplateId[] = ['humanoid', 'quadruped']

export function defaultPoseSet(template: MannequinTemplateId): PoseSetDoc {
  if (!DEFAULT_POSE_PLANS.includes(template)) throw new Error(`${template} 몸 틀에는 기본 자세가 없습니다`)
  const source = template === 'humanoid' ? HUMAN_POSES : QUAD_POSES
  return {
    kind: 'poses', name: `${bodyPlanFor({ template, templateVersion: DEFAULTS_VERSION }).label} 기본 자세`, template, templateVersion: DEFAULTS_VERSION,
    poses: Object.entries(source).map(([name, { pose, note }], i) => ({ id: `p${i + 1}`, name, note, pose }))
  }
}

const cut = (id: string, label: string, ms: number): MotionCut => ({ id, label, ms })
const key = (pose: MannequinPose, note?: string): MotionKey => ({ pose, ease: 'step', ...(note ? { note } : {}) })

/**
 * M12b: the default walks are the 동작 틀's walks at their default values on the plan's default body (`gaits.ts`):
 * each standing foot stays on the floor and goes back by the travel, so the 보폭 is the 이동 값.
 */
function defaultWalk(template: 'humanoid' | 'quadruped', old = false): MannequinPose[] {
  const leg = bodyPlanFor({ template, templateVersion: DEFAULTS_VERSION }).body.find((b) => b.id === 'leg')!.value
  return template === 'humanoid'
    ? walkPoses('humanoid', { leg, stride: 0.75, cuts: 6, bob: 1 / 48, swing: 30, timed: true }).poses
    : walkPoses('quadruped', { leg, stride: 0.73, cuts: 4, bob: 0, swing: 0, old }).poses
}

export interface DefaultMotion {
  id: string
  name: string
  doc: MotionDoc
}

/** The default motions of a plan, ids unique across plans; none for a plan without (M11a 리뷰 2). */
export function defaultMotions(template: MannequinTemplateId, oldQuadrupedWalk = false, previousTiming = oldQuadrupedWalk): DefaultMotion[] {
  if (!DEFAULT_POSE_PLANS.includes(template)) return []
  const base = { kind: 'motion' as const, template, templateVersion: DEFAULTS_VERSION, travel: 0, hit: null }
  const label = bodyPlanFor(base).label
  if (template === 'humanoid') {
    const walk = defaultWalk('humanoid')
    const rest = relaxedStance(bodyPlanFor(base).body.find((b) => b.id === 'leg')!.value)
    return [
      {
        id: 'humanoid-stand', name: `${label} 서 있기`, doc: {
          ...base, name: '서 있기', loop: true,
          cuts: [cut('c1', '숨 들이쉼', 420), cut('c2', '숨 내쉼', 580)],
          keys: { c1: key(rest), c2: key({ ...rest, 'torso.bend': 6, 'head.nod': 3, 'arm_r_lo.bend': 25 }) }
        }
      },
      {
        id: 'humanoid-walk', name: `${label} 걷기 6컷`, doc: {
          ...base, name: '걷기', loop: true, travel: 0.12,
          cuts: [cut('c1', '왼발 닿음', 100), cut('c2', '내려앉음', 150), cut('c3', '오른발 지나감', 80), cut('c4', '오른발 닿음', 100), cut('c5', '내려앉음', 150), cut('c6', '왼발 지나감', 80)],
          keys: Object.fromEntries(walk.map((pose, i) => [`c${i + 1}`, key(pose)]))
        }
      },
      {
        // M12b: the right hand (the near one seen from the side) comes up in front of the body, above the shoulder,
        // and waves from the elbow twice; the upper arm stays forward so the hand is clear of the head. Standing still.
        id: 'humanoid-wave', name: `${label} 손 흔들어 인사`, doc: {
          ...base, name: '손 흔들어 인사', loop: false,
          cuts: [cut('c1', '손 듦', 130), cut('c2', '바깥으로', 170), cut('c3', '안으로', 110), cut('c4', '바깥으로', 170), cut('c5', '안으로', 110), cut('c6', '손 내림', 210)],
          keys: {
            c1: key({ ...rest, 'arm_r_up.raise': 50, 'arm_r_up.spread': 10, 'arm_r_lo.bend': 70 }),
            c2: key({ ...rest, ...WAVE, 'arm_r_lo.bend': 55, 'hand_r.bend': -20 }),
            c3: key({ ...rest, ...WAVE, 'arm_r_lo.bend': 110, 'hand_r.bend': 20 }),
            c4: key({ ...rest, ...WAVE, 'arm_r_lo.bend': 55, 'hand_r.bend': -20 }),
            c5: key({ ...rest, ...WAVE, 'arm_r_lo.bend': 110, 'hand_r.bend': 20 }),
            c6: key({ ...rest, 'arm_r_up.raise': 25, 'arm_r_up.spread': 10, 'arm_r_lo.bend': 30 })
          }
        }
      }
    ]
  }
  const walk = defaultWalk('quadruped', oldQuadrupedWalk)
  return [
    {
      id: 'quadruped-stand', name: `${label} 서 있기`, doc: {
        ...base, name: '서 있기', loop: true,
        cuts: [cut('c1', '숨 들이쉼', 420), cut('c2', '숨 내쉼', 580)],
        keys: { c1: key(QUAD_POSES['서 있기'].pose, '자세: 서 있기'), c2: key({ 'tail_1.raise': 20, 'tail_2.raise': 10, 'neck.nod': 3 }) }
      }
    },
    {
      id: 'quadruped-walk', name: `${label} 걷기 4컷`, doc: {
        ...base, name: '걷기', loop: true, travel: 0.1,
        cuts: [cut('c1', '왼 뒷발 닿음', previousTiming ? 150 : 180), cut('c2', '왼 앞발 닿음', previousTiming ? 150 : 120), cut('c3', '오른 뒷발 닿음', previousTiming ? 150 : 180), cut('c4', '오른 앞발 닿음', previousTiming ? 150 : 120)],
        keys: Object.fromEntries(walk.map((pose, i) => [`c${i + 1}`, key(pose)]))
      }
    }
  ]
}

/** The body a library motion is shown on when no character is chosen: the template's own values, 48 cells a height. */
export function previewFit(ref: BodyPlanRef, view: MannequinFit['view'], body: Record<string, number> = {}): MannequinFit {
  return { template: ref.template, templateVersion: ref.templateVersion, body, joints: {}, extras: [], rest: {}, view, scale: 48, ground: { x: 0, y: 0 } }
}
