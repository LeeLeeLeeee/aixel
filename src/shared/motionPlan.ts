/**
 * W99 k4 동작 ②안: the AI plans a motion's cuts first (`AiMotionPlan`), a person edits the plan in the cut row, and only
 * 「그림 만들기」 draws one sheet from a frozen copy of it. The plan's limits come from `resources/stages/motion-plan.json`.
 */
import type { JointLines } from './drawnJoints'
import type { MannequinFit } from './mannequin'

/** One planned cut. `cutId` is the app's and never changes while the cut lives (order, time and words may). */
export interface AiPlanCut {
  cutId: string
  durationMs: number
  poseText: string
  grounded: boolean
  supportFoot?: 'left' | 'right'
  /** W126: the confirmed model pose the cut is drawn from (`PlanPose`). A changed pose waits on 「다시 그리기」. */
  poseKey?: string
}

/** W126: the model poses a motion's sheet is drawn from, frozen when the pose was confirmed. */
export interface PlanPose {
  /** The confirmed 판 of the character's pose copy. */
  motionId: string
  version: number
  /** The 모형 as this direction sees it, in the reference picture's cells. */
  fit: MannequinFit
  amount: number
  /** The standing parts of each cut as confirmed: the library's 판 does not keep them. */
  support: Record<string, string[]>
  /** The row the standing sole is painted on. */
  floor: number
  /** A walk seen from behind is shown as its front view turned over: the standing leg must read lowest and longest. */
  mirror?: true
  /** The picture's own proportions; absent: a body the app cannot measure is drawn as the 모형 has it. */
  size?: PoseSize
}

/** Scales of the model's groups (each about its own root), and the picture's landmarks in cells from the hip or neck. */
export interface PoseSize {
  body: number
  arm: number
  leg: number
  /** Share of the model's hip-to-shoulder line at which the arms start. */
  shoulder: number
  /** Hip row above the floor at rest. */
  hip: number
  head: { width: number; height: number; x: number; bottom: number }
}

/** `wide` (W137): the `AiMotionPlan.wide` with which this sheet's cuts all fit. */
/** `joints` (W240): the limb that does not bend as the 모형, for the screen to draw over the cut. */
export interface PlanCheck { cutId: string; level: 'block' | 'note'; text: string; redrawReason?: string; wide?: number; joints?: JointLines }

/**
 * W143: a note that only says the app could not compare a feature with the 기준 그림 (no difference was found): the
 * feature's name, and how many places of it. Read from the words, so motions saved before are told apart too.
 */
export function unverifiedFeature({ level, text }: PlanCheck): { name: string; places?: number; limbs?: number } | null {
  if (level !== 'note') return null
  if (text === '손질한 컷의 특징 미확인') return { name: '손질한 컷의 특징' }
  const joints = /^관절 미확인 · (.+)$/.exec(text)?.[1]
  if (joints) return { name: `관절 · ${joints}`, limbs: /^(가까운|먼) /.test(joints) ? 1 : 4 }
  const name = /^특징 미확인 · (.+)$/.exec(text)?.[1]
  if (!name) return null
  const small = /^(기준 그림의 작은 특징) (\d+)곳$/.exec(name)
  return small ? { name: small[1], places: Number(small[2]) } : { name }
}

/** The folded line of what the app could not tell: the arms and legs it says nothing of are counted by themselves (W240). */
export function unverifiedWords(all: readonly { limbs?: number }[]): string {
  const limbs = all.reduce((sum, one) => sum + (one.limbs ?? 0), 0)
  const features = all.filter((one) => !one.limbs).length
  return [limbs && `관절 확인 필요 · 팔다리 ${limbs}개`, features && `앱이 확인하지 못한 특징 ${features}곳`].filter(Boolean).join(' / ')
}

export interface AiPlanLimits {
  /** Most cuts one sheet holds (rules file; not the 3×3 of the W99 trials). */
  maxCuts: number
  minMs: number
  maxMs: number
  maxPoseText: number
}

export interface SkippedCuts { changed: number[]; empty: number[] }

/** W166: cuts are drawn on the game's grid from their poses; a motion from before that has none to draw from. */
export const POSE_FIRST = '자세를 먼저 정해야 그릴 수 있습니다. 「자세 정하기」를 눌러 주세요.'

/** `motion.json`'s record of the plan path (absent: the motion was made another way). */
export interface AiMotionPlan {
  /** `planning`: the plan run has not answered yet; `ready`: cuts are there to edit and draw. */
  state: 'planning' | 'ready'
  cuts: AiPlanCut[]
  /** How the last cut runs into the first (a loop), as the AI wrote it. */
  loopText?: string
  /** The motion picked to start from: only shown to the AI as a reference (모형은 참고만). */
  reference: { name: string; motionId?: string; version?: number; body?: string }
  /** The 기준 그림 drawn from: the confirmed 부위 (default) or, with no confirmed 부위, the 손질 판 (`draw`). */
  basis?: 'rig' | 'draw'
  plannedBy?: { runId: string; at: string }
  /**
   * What the draft's pictures were drawn from: per cut id, `planCutKey` when it was drawn. A cut whose key differs now
   * (or is missing) waits on 「다시 그리기」; a time change alone never changes the key.
   */
  drawn?: Record<string, string>
  /**
   * W135: per cut id, the middle of each hand found in its picture, in canvas cells, the same hand first in every cut of
   * a run. An empty list: none was found. A cut without an entry was taken before this was kept.
   */
  hands?: Record<string, { x: number; y: number }[]>
  /**
   * Cuts painted by hand and kept across a change of 기준 그림.
   * 「다시 그리기」 still asks before it paints over them, as it does for a cut painted since a run.
   */
  handKept?: string[]
  /** A fitted redraw with a missing touch-up. Editing a few cuts keeps the draft's original producer. */
  fillRunId?: string
  /** W126: made from a confirmed model pose, whose sheet goes along with the drawing request. */
  pose?: PlanPose
  /** W137: cells added to the 기준 그림's canvas on each side, for a weapon that reaches past it. `pose` and `hands` are on the wide canvas. */
  wide?: number
  /** W240: cells added above it, for a body or a weapon that goes over the top. The floor row moves down with the picture. */
  tall?: number
}

/** W240: the cells a motion's canvas has beyond the 기준 그림's: `wide` on each side, `tall` above. */
export interface CanvasRoom { wide: number; tall: number }

export const NO_ROOM: CanvasRoom = { wide: 0, tall: 0 }

/** 「양쪽 3칸, 위 5칸」 */
export const roomWords = ({ wide, tall }: CanvasRoom): string => [wide && `양쪽 ${wide}칸`, tall && `위 ${tall}칸`].filter(Boolean).join(', ')

export type PlanProblem = { cutId: string | null; field: 'cuts' | 'durationMs' | 'poseText'; text: string }

export const PLAN_FOOT_WORDS: Record<'left' | 'right', string> = { left: '왼발', right: '오른발' }

/** Each problem that stops 「그림 만들기」, said at its own cut (or the whole plan). */
export function planProblems(cuts: readonly AiPlanCut[], limits: AiPlanLimits): PlanProblem[] {
  const out: PlanProblem[] = []
  if (!cuts.length) out.push({ cutId: null, field: 'cuts', text: '계획한 컷이 없습니다' })
  if (cuts.length > limits.maxCuts) out.push({ cutId: null, field: 'cuts', text: `시트에는 ${limits.maxCuts}컷까지 넣습니다` })
  for (const cut of cuts) {
    if (!Number.isInteger(cut.durationMs) || cut.durationMs < limits.minMs || cut.durationMs > limits.maxMs) {
      out.push({ cutId: cut.cutId, field: 'durationMs', text: `시간은 ${limits.minMs}–${limits.maxMs}ms 정수` })
    }
    const words = cut.poseText.trim()
    if (!words) out.push({ cutId: cut.cutId, field: 'poseText', text: '자세 글 없음' })
    else if (words.length > limits.maxPoseText) out.push({ cutId: cut.cutId, field: 'poseText', text: `자세 글은 ${limits.maxPoseText}자까지` })
  }
  return out
}

export const planLength = (cuts: readonly AiPlanCut[]): number => cuts.reduce((sum, { durationMs }) => sum + durationMs, 0)

/**
 * What a cut's picture is drawn from: its words, its footing and the cuts it runs between (a loop's last and first cut
 * are neighbours). Its time is left out, so changing only times draws nothing again.
 */
export function planCutKey(cuts: readonly AiPlanCut[], index: number, loop: boolean): string {
  const at = (i: number): AiPlanCut | undefined => loop ? cuts[(i + cuts.length) % cuts.length] : cuts[i]
  const look = (cut: AiPlanCut | undefined) => cut ? { id: cut.cutId, pose: cut.poseText.trim(), grounded: cut.grounded, foot: cut.supportFoot ?? null, ...(cut.poseKey && { key: cut.poseKey }) } : null
  const cut = cuts[index]
  const prev = cuts.length > 1 ? at(index - 1) : undefined
  const next = cuts.length > 1 ? at(index + 1) : undefined
  // Fixed key order: the same plan always gives the same text (the renderer has no hash function).
  return JSON.stringify([look(cut), prev?.cutId ?? null, next?.cutId ?? null])
}

export const planKeys = (cuts: readonly AiPlanCut[], loop: boolean): Record<string, string> =>
  Object.fromEntries(cuts.map((cut, i) => [cut.cutId, planCutKey(cuts, i, loop)]))

/** The cuts whose picture no longer matches the plan (new, changed words or footing, or new neighbours). */
export function planStaleCuts(plan: Pick<AiMotionPlan, 'cuts' | 'drawn'>, loop: boolean): string[] {
  if (!plan.drawn) return []
  return plan.cuts.flatMap((cut, i) => plan.drawn![cut.cutId] === planCutKey(plan.cuts, i, loop) ? [] : [cut.cutId])
}

/** A new cut id that is not one of `taken`. */
export function newPlanCutId(taken: Iterable<string>, random: () => number = Math.random): string {
  const used = new Set(taken)
  for (;;) {
    const id = `p${Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0')}`
    if (!used.has(id)) return id
  }
}
