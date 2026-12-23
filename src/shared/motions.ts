import type { PictureSetDirection, PictureSetPick } from './assetInputs'
import type { MannequinFit, MannequinTemplateId } from './mannequin'
import type { DefaultMotion, MotionDoc } from './mannequinMotion'
import type { Direction, RigMotionPlan, RigPose, RigStageId } from './rig'
import type { RunWorker } from './runs'
import type { InputVersionRef, StageFinish, StageTarget } from './stages'
import type { CharacterGoal } from './characterTasks'
import type { HeldArm, HeldArmChoice } from './heldArm'
import type { AiMotionPlan, AiPlanCut, PlanCheck } from './motionPlan'

export const isMotionStage = (id: string): boolean => /^motion-[0-9a-f-]{36}$/.test(id)
/** W89 a1: a press stopped on a drawn cut's size or crop check (its run waits on 받기 or 버리기); found in `PickJob.stop.text`. */
export const DRAWN_FIT_STOP = '그림 맞춤을 확인해 주세요. 이 방향을 열어 결과를 비교한 뒤 받아들이거나 버려 주세요.'
export const RIG_PLAN_FAILURE = '동작 계획 검사에서 막혔습니다.'
/** A character motion's name becomes `<name>.png`; what that file name cannot be (W55b: an AI 초안 is asked before). */
export const motionFileNameBad = (raw: string): boolean => {
  const name = raw.trim().normalize('NFC')
  return !name || name === '기준그림'.normalize('NFC') || name.length > 80 || /[/\\\u0000-\u001f]|^\.|\.\./.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)
}

/** `rig` (M5): poses of the part rig, built into cuts (rig characters whose pose changes, RUNBOOK 판단 원칙). */
export type MotionKind = 'hold' | 'draw' | 'rig'

/**
 * W71: how a rig motion's cut pictures are made. `drawn`: the app builds a pose picture per cut (the rig layer, kept
 * hidden as a reference) and an AI draws each cut anew on the 「그린 컷」 layer. `parts`: the parts turned and pasted
 * are the cuts (motions made before W71). A motion without the field is `parts`; new motions are `drawn`.
 */
export type MotionPicture = 'drawn' | 'parts'

/** W71 4-2: a drawn motion's cut. `drawn`: an AI drew it; `base`: its pose picture is the 기준 그림 cell for cell, so
 * the 기준 pixels are the cut; `missing`: nothing drawn yet (blocks confirming and the picture review). */
export type DrawnCutState = 'drawn' | 'base' | 'missing'

export interface DrawnCutView {
  state: DrawnCutState
  /** 손질함: the cut's 「그린 컷」 picture differs from the one the run (or 기준) put there. */
  handEdited: boolean
  /** 자세가 바뀜: the cut's pose picture differs from the one it was drawn from. */
  poseChanged: boolean
  /** The drawing run that last supplied this cut's picture. */
  runId?: string
  /** Earlier runs no longer need to redraw this cut after the person restored it. */
  restoredAt?: string
  /** The cut's pose picture (data URL), for 「자세 그림 ↔ 그린 컷」. */
  pose: string
}

/** The words of a drawn cut's chip: 「그림 · 자세가 바뀜 · 손질함」. */
export function drawnCutWords(cut: Pick<DrawnCutView, 'state' | 'handEdited' | 'poseChanged'>): string {
  const base = cut.state === 'drawn' ? '그림' : cut.state === 'base' ? '기준 그대로' : '아직 안 그림'
  return [base, cut.poseChanged && '자세가 바뀜', cut.handEdited && '손질함'].filter(Boolean).join(' · ')
}

/**
 * W71 4-4: the cuts one press sends. `left` (「남은 컷 모두 다시 그리기」): not drawn yet or the pose changed; `all`
 * (「모든 컷 다시 그리기」): every cut but those drawn from the 기준 as they are. Hand-edited cuts are left out and named.
 */
export function drawnCutsToSend(cuts: { id: string; drawn?: DrawnCutView }[], mode: 'left' | 'all'): { cuts: string[]; skippedHand: number[] } {
  const send: string[] = []
  const skippedHand: number[] = []
  cuts.forEach(({ id, drawn }, i) => {
    if (!drawn) return
    const wanted = mode === 'all' ? drawn.state !== 'base' || drawn.poseChanged : drawn.state === 'missing' || drawn.poseChanged
    if (!wanted) return
    if (drawn.handEdited && drawn.state !== 'missing') skippedHand.push(i + 1)
    else send.push(id)
  })
  return { cuts: send, skippedHand }
}

export interface MotionRequest {
  name: string
  description: string
  frameCount: number
  loop: boolean
  pictureSetDirection?: PictureSetDirection
}

/** M10d 「모형 동작에서」: a library motion (its newest 판) made into a rig motion of this character. */
export interface ModelMotionRequest {
  motionId: string
  name: string
  /** The library motion 판 to build from (M11d-2 리뷰 4); the newest when left out. */
  version?: number
  /** W71: `drawn` when left out (사용자 결정 3: a new motion is never made by turning parts). */
  picture?: MotionPicture
}

/** A pinned stage version (`InputRef` in core), repeated here so the plain types need no core import. */
export interface PinnedInput {
  assetId: string
  stageId: string
  version: number
  hash: string
}

/** What a model motion was made from, kept in `motion.json` beside the plan. */
export interface ModelSource {
  /** Saved at creation. Older motions use the unmodified fit. */
  motionRest?: MannequinFit['motionRest']
  newWalk?: boolean
  motionId: string
  version: number
  /** `hashJson` of the motion document of that 판. */
  hash: string
  /** The character's 모형 판 the poses were projected with (the rig motion's second input). */
  mannequin: PinnedInput
  /** The motion's cut ids, in plan order: the draft's cut ids. */
  cutIds: string[]
  notes: string[]
  /** Cut id → its notes (관절 벌어짐, 못 미침, 새로 그릴 모양, 몸 앞뒤가 바뀜). */
  cutNotes: Record<string, string[]>
  /** What the plan check still stops on after fitting (reach, ground): the cuts cannot be built until it is fixed. */
  blocks?: string[]
  loop?: string[]
  /** M10e: the parts the model shows shortened or from another side, grouped (design 5-5). */
  shapes?: ShortGroup[]
  /** M10e: each cut's projected pose before its new shapes were attached, so attaching again starts from it. */
  shortBase?: Record<string, RigPose>
  /** M10e: per group key, the drawing (image, pivot, anchors) its cuts were last built with. */
  shortDrawn?: Record<string, string>
}

/** M10e: one 「새로 그릴 모양」 group on the motion screen. */
export interface ShortShapeView {
  key: string
  /** 「왼 위팔 50% · 옆」. */
  label: string
  shapeId: string
  /** 1-based plan cut numbers. */
  cuts: number[]
  /** The shape is in the draft (else the pictures show the first drawing it will start from). */
  made: boolean
  /** Painted after it was made (by a person or the drawing run). */
  touched: boolean
  /** Every cut of the group is built with it. */
  attached: boolean
  /** The guide 1× and 4×, and the shape over the guide 4×, in the shape's cells. */
  guide: string
  guide4x: string
  shape4x: string
}

/**
 * M10e 「새로 그릴 모양」: one part shortened to the same step and seen from the same side in some cuts. The cuts of a
 * group share one shape, drawn in the rest pose's direction and turned with the bone by the build.
 */
export interface ShortGroup {
  /** `<bone>:<step>:<face>`. */
  key: string
  /** Rig bone and the part drawn on it. */
  bone: string
  part: string
  /** The share of the full length shown, rounded to 25, 50, 75 or 100. */
  step: number
  face: 'front' | 'back' | 'side'
  /** Under 2 cells on screen: the bone points at the camera and keeps the cut before's angle. */
  endOn: boolean
  /** The drawn shape's length against the part's rest shape (step ÷ the rest pose's share). */
  scale: number
  /** Cut ids in plan order. */
  cutIds: string[]
  /** The cut the guide is taken from (the first one) and the bone's screen turn there, degrees as `rig2d`. */
  guideCut: string
  turn: number
  wheel?: { phase: number; degrees: number }
  reveal?: { modelPart: string; parent: string }
}

/** A hand-placed cut whose pose the new 판 changes: keep it as placed (`keep`) or build it from the model. */
export interface ModelMotionChoice {
  cutId: string
  keep: boolean
}

/** W60m: a part whose painted cells the new 기준 그림 also changed, asked 「손질 유지 / 새 기준」 after a rebuild. */
export interface HandConflictView {
  shapeId: string
  /** The part's name. */
  part: string
  /** Cut numbers (1-based) that show the shape. */
  cuts: number[]
  cells: number
}

export interface ModelMotionConflict {
  cutId: string
  /** 1-based cut number in the draft. */
  number: number
  /**
   * W71: a drawn cut a person painted that the new 판 removes. `keep` saves its picture as a hidden 「지운 컷 그림」
   * reference (and its record); not kept, the picture goes with the cut.
   */
  removed?: true
}

/** A confirmed library motion the request screen offers (same template as the character's 모형). */
export interface ModelMotionOption {
  id: string
  name: string
  template: MannequinTemplateId
  version: number
  cuts: number
  match?: string
  problem?: string
}

export interface MotionPose {
  pose: string
  durationMs: number
  x: number
  y: number
  topRow?: number
  bottomRow?: number
}

export interface MotionPlan {
  kind: MotionKind
  rows: MotionPose[]
  /** Only with `kind: 'rig'`: one pose per row. */
  rig?: RigMotionPlan
}

export interface MotionSummary {
  poseId?: string
  imported?: true
  /** W126: the pose copy this motion is drawn whole from. */
  drawnFrom?: string
  /** W148: drawn whole from a pose, so it never waits for 부위. */
  whole?: true
  stageId: string
  name: string
  version: number | null
  hasDraft: boolean
  draftChanged?: boolean
  canDiscard?: true
  /**
   * W117: a walk from the app's 걷기 틀 without the new look, which can be made again. `poseId`: the copy already
   * started for it. `edited`: a person changed its poses by hand; the new draft does not have them.
   */
  rewalk?: { poseId?: string; edited?: true }
  upstreamChanged: boolean
  /**
   * W81jointfix: the confirmed version was confirmed on an older 기준 그림 or 자세 판 than the newest (and the person did
   * not choose to keep it on that one). A draft made again on the newest does not change it.
   */
  confirmedOnOld?: boolean
  sourceVersion: number
  /** A direction’s motion refers to the base direction by name (of). */
  direction?: { dir: Direction; of: string }
  /** No confirmed picture, but the game plays this confirmed side of the same motion mirrored: nothing is left to make. */
  mirroredFrom?: Direction
}

/** How far a motion's picture is, said the same on every screen: a pose alone is never called 「확정」. */
export function motionPictureWords({ version, hasDraft, draftChanged, poseId, drawnFrom }: Pick<MotionSummary, 'version' | 'hasDraft' | 'draftChanged' | 'poseId' | 'drawnFrom'>): string {
  if (version !== null) return draftChanged ? `작업본 · 그림 확정 ${version}판` : `그림 확정 · ${version}판`
  if (hasDraft) return '그림 확정 전'
  return poseId || drawnFrom ? '자세 정함 · 그림 전' : '그림 전'
}

export interface MotionRebuildState {
  going: boolean
  at: string | null
  stop: string | null
  progress?: { startedAt: string; phase: string; stageId?: string; name?: string; stopping?: boolean }
}

export interface MotionList {
  motions: MotionSummary[]
  hasCharacterTasks: boolean
  sourceVersion: number | null
  designInput?: PictureSetPick
  /**
   * Rig characters: confirmed library motions and how they fit the character's 모형. `addModel`: no 모형 stage yet,
   * one can be added on 04. `addBody`: a 직접 구성 rig with no 몸 틀, which 06's 「부위로 몸 틀 초안 만들기」 makes first.
   */
  models?: { options: ModelMotionOption[]; why: string | null; addModel?: boolean; addBody?: boolean }
  /** M11d-2 「동작 고르기」: characters with a 모형. */
  pick?: PickInfo
  /**
   * M20 (6): a character without a part rig has no 기본 동작. `model`: 04's 「모형 단계 더하기」 first, then 「부위 리그
   * 더하기」; `rig`: the 모형 is there, 「부위 리그 더하기」 alone.
   */
  addRig?: 'model' | 'rig'
  /**
   * W60m (audit-w60k 상 4): confirmed motions built on an older 기준 그림, by name, and the press that builds them on
   * the new one (「새 기준으로 다시 짓기」): going, or where it stopped and why.
   */
  oldBase?: { names: string[]
    /** Not built on the new 기준 yet (the rest wait on their review and confirm). */
    toBuild: string[]; rebuild?: MotionRebuildState }
}

// ── M11d-2 동작 고르기 ─────────────────────────────────────

/** A confirmed library motion offered on the character screen, with what its card says. */
export interface PickOption extends ModelMotionOption {
  doc: MotionDoc
  totalMs: number
  /** Parts it moves that this body has (「맞음 18/20 부위」). */
  parts: { match: number; total: number }
  /** Made from a 동작 틀 and its keys still follow the values. */
  fromTemplate: boolean
  /** 2판 2-6: when this version was confirmed (ISO), and the character it was made on, for telling cards apart. */
  confirmedAt?: string
  madeFor?: string
  /** W55b: an AI 초안 this character asked for. */
  aiDraft?: true
}

/** W55b: an AI 초안 a character asked for, saved as library motion `libraryId` v`version`; `name` is the name asked. */
export interface MotionDraftRecord {
  runId: string
  libraryId: string
  version: number
  name: string
  at: string
}

/** What 「이 캐릭터에 짓기」 needs before it can start: the stage, its label and its confirmed 판 (null: not yet). */
export interface PickReadyStep {
  stageId: string
  label: string
  version: number | null
}

/** W99 k4: what the ways that need the 모형 (예전 방식, 방향별, 잡는 팔) say without a confirmed 모형. */
export const MODEL_FIRST = '모형을 먼저 맞춰 주세요'

export interface PickInfo {
  /** The character's 모형 (the one its 06 was jointed from), turned per drawn direction; null before a 모형 판. */
  fit: MannequinFit | null
  canvas: { width: number; height: number } | null
  rigRefresh?: RigStageId
  directions: { dir: Direction | null; label: string; fit: MannequinFit }[]
  /** 모형, 05, 06, then each drawn direction's 08. */
  ready: PickReadyStep[]
  options: PickOption[]
  defaults?: DefaultMotion[]
  why: string | null
  jobs: (PickJob & { steps?: PickStep[]; running?: boolean; progress?: { startedAt: string; phase: string } })[]
  /** M51 「들고 있는 팔」 on the latest 06: chosen or guessed; absent for a body without two arms. */
  held?: HeldArmChoice
  /** W56b: the latest 06 has a weapon part, so the 공격 틀 offers 「무기 휘두름」. */
  weapon?: boolean
  /** W55b: the AI 초안 this character asked for, oldest first. */
  drafts?: MotionDraftRecord[]
  /**
   * W99 k4: no confirmed 모형 but a confirmed 기준 그림: a new motion is planned by the AI from one of these names (its
   * body's 기본 동작, or every 기본 동작 name without a body kind), the name a reference only. `body`: the body kind's name.
   */
  planOnly?: { names: { id: string; name: string; label: string; loop: boolean }[]; body: string | null }
}

/** 「이 캐릭터에 짓기」: the name and either a 동작 틀's motion (its values in `from`) or a confirmed library motion. */
export interface PickRequest {
  name: string
  skipCutCleanup?: boolean
  motion: { kind: 'template'; doc: MotionDoc } | { kind: 'default'; id: string } | { kind: 'library'; id: string; version: number }
}

/** `pick.json` beside the base motion: one press, its inputs fixed when it started (리뷰 8). */
export interface PickJob {
  name: string
  skipCutCleanup?: boolean
  motion: { id: string; version: number; template: string | null; values: Record<string, number> | null; bodyDefault?: true }
  /** The character motions made at the start, base first; each pins its 06 or 08 and the 모형. */
  stages: { stageId: string; dir: Direction | null }[]
  /** Drawn directions without a confirmed 08 at the start. */
  later: Direction[]
  startedAt: string
  /** Why the press stopped, or null. `person`: W71 「짓기 멈추기」. */
  stop: { stageId: string | null; text: string; at: string; runId?: string; person?: true } | null
}

export interface PickStep {
  stageId: string
  dir: Direction | null
  label: string
  state: 'built' | 'waiting' | 'queued' | 'running' | 'stopped'
  text: string
  redo?: { state: 'queued' | 'running' | 'waiting'; frameId?: string }
  /** W71: a drawn motion's cuts drawn so far. A direction with its pose pictures built and cuts left to draw is
   * `stopped` with `retry` (「자세 그림만 지음」, 「일부 컷 비어 있음」): 「이어서 짓기」 draws the cuts left. */
  drawn?: { done: number; total: number }
  /** Stopped by the press itself (a failed run), not by its files: 「이어서 짓기」 runs it again. */
  retry?: boolean
  /** W70d 리뷰 3: stopped because a pose review refused it; its motion screen offers 「그래도 짓기」 or a new review. */
  refused?: boolean
  planBlocked?: boolean
  loop?: string[]
  replan?: { hash: string; cuts: PickReplanCut[] }
}

/**
 * Issue 50: a press goes on only once no direction of it has a cut redo queued, going or waiting to be taken. The
 * 「이어서 만들기」 button and the press itself read this one rule.
 */
export function pickRedoStep<S extends Pick<PickStep, 'label' | 'redo'>>(steps: readonly S[] | undefined): S | undefined {
  return steps?.find((step) => step.redo)
}

export const pickRedoWhy = (step: Pick<PickStep, 'label'>): string =>
  `「${step.label}」 컷 재요청을 마치고 결과를 받거나 버린 뒤 이어서 만들어 주세요.`

export interface PickReplanCut {
  id: string
  label: string
  pose: boolean
  hit: boolean
}

export interface PickReplan {
  stageId: string
  hash: string
  keep: string[]
}

/** 「이 컷만 지어 보기」: the cut built before the motion is (null when it could not be), and what to say. */
export interface PickTry {
  issues?: RigMotionIssue[]
  cleanedCells?: number
  image: string | null
  text: string | null
}

export interface MotionMeasurement {
  top: number | null
  bottom: number | null
  areaPercent: number
}

export interface RigMotionIssueCell {
  frameId: string
  x: number
  y: number
  partId: string | null
}

export interface RigMotionIssue {
  text: string
  frameId?: string
  cell?: RigMotionIssueCell
  /** Where the failure was found. Older saved results may not have this field. */
  check?: 'plan' | 'drawn'
  /** The check's rule (`joint`, `cover`, …), saved since M11e: the 할 일 list puts one cut's items of a rule on one row. */
  rule?: string
  /** A model motion's 디딤·무게 rule: shown, but the pictures-only review judges it and it does not stop confirming. */
  notice?: boolean
  /** The check was skipped and has since been turned back on. */
  recheck?: true
}

const LEGACY_PICTURE_RULES = new Set(['outline', 'placement', 'height', 'shape', 'joints', 'rigid', 'turned', 'keep', 'clean', 'palette', 'jitter', 'mass', 'same'])

/** Missing provenance in older results is classified conservatively, especially for the shared ground rule. */
/** 2판 2-2: what a picture review report said 「아니요」 to (either look), in its own words; null when both said 예. */
export function reviewNoWords(report: string): string | null {
  const said = new Set<string>()
  for (const [, requested, natural] of report.matchAll(/^\d+번째 보기 · 요청대로 보임 (예|아니요) · 자연스러움 (예|아니요)$/gm)) {
    if (requested === '아니요') said.add('요청대로 보임 아니요')
    if (natural === '아니요') said.add('자연스러움 아니요')
  }
  return said.size ? [...said].map((words) => `「${words}」`).join(', ') : null
}

/** The note a motion confirmed past a 「아니요」 review keeps (`ConfirmNote.checks`). */
export const MOTION_REVIEW_CHECK = 'motion-review'
export const MOTION_REVIEW_KINDS = ['rhythm', 'transition', 'weight', 'silhouette', 'features', 'direction', 'color', 'other'] as const
export type MotionReviewIssue = {
  kind: typeof MOTION_REVIEW_KINDS[number]
  part: string
  frame: number | null
  obvious: boolean
  note: string
}

export function isPictureRigIssue(issue: RigMotionIssue): boolean {
  if (issue.check !== undefined) return issue.check === 'drawn'
  // Old drawn ground results have no air guidance; the plan result always adds it or describes a touch.
  if (issue.rule === 'ground' && /^\d+번: 가장 낮은 칸이 (?:\d+|None)행 \(바닥 \d+행\)$/.test(issue.text)) return true
  return issue.rule ? LEGACY_PICTURE_RULES.has(issue.rule) : !!issue.cell
}

/** A rig run's pose review that said no (the run stopped before building). */
export interface PoseReview {
  runId: string
  at: string
  tool: 'claude' | 'codex'
  note: string
  /** W56a: a review run after a 기본 동작's cuts were built (`poseNote`): what it said (false: it did not read as asked). */
  ok?: boolean
  /** W56a: the run that built the cuts this after-review saw. */
  of?: string
}

/** 「그래도 짓기」: a person built past a rejected pose review. */
export interface PoseOverride extends PoseReview {
  by: 'human'
  /** When the person pressed it (`at` is the review's time). */
  builtAt: string
  cutCleanup?: { id: string; cells: number }[]
}

export interface PolishView {
  poseStamp: string
  width: number
  height: number
  frames: {
    id: string
    key: boolean
    checks: Record<string, number>
    footLine: { row: number; ground: number } | null
    keysPending: string[]
    foreign: number
    notices: string[]
    shadeSkipped?: number
    received: boolean
    hand: boolean
    stale: boolean
    before: string
    draft: string
    raw: string
    after: string
    changed: string
    hidden: string
  }[]
}

export interface MotionGroup {
  hash: string
  waiting: Direction[]
  ready: {
    dir: Direction
    stageId: string
    name: string
    draftHash: string
    nextVersion: number
    issues: number
    canConfirm: boolean
    reviewed: boolean
    reviewNo?: string | null
    producers: NonNullable<MotionView['producers']>
  }[]
}

export interface MotionGroupResult {
  completed: Direction[]
  failed: { dir: Direction; error: string }[]
}

export interface MotionView extends MotionSummary {
  versionReview?: '검토함' | '검토 안 함'
  polish?: PolishView
  outlineRequired?: boolean
  rigRefresh?: RigStageId | 'source'
  /** M14b: set while 「마무리」 is on; the cut previews stay as drawn and the screen finishes them for 「마무리 후」. */
  finish?: StageFinish | null
  request: MotionRequest
  plan: MotionPlan
  reference: string
  /**
   * M15c: the base picture the plan builds from (the chosen source). After 「새 기준 고르기」 it is the new one while
   * `reference` still shows the draft's; a 「한 장 움직이기」 cut is moved on this one.
   */
  planReference: string
  /** Bones of the chosen rig source, for editing an individually planned motion. */
  planBones?: { id: string; parent: string | null }[]
  latestSourceVersion: number
  /**
   * W65 리뷰 1: the newest confirmed 판 of the stage the game bundle is sent from (부위 or 손질), or null. 게임에 보내기
   * names this one; a direction motion's own source (that direction's 부위) can have another number.
   */
  sendVersion: number | null
  selectedSourceVersion: number
  /**
   * W99 k4 리뷰 7: the draft's 판 is the chosen one, and the chosen one the newest; versions alone cannot say it once an
   * AI-planned motion moves from 04 to 06 (each stage counts its own). `latestSourceLabel` names the newest one's stage.
   */
  sourceIsSelected: boolean
  selectedIsLatest: boolean
  latestSourceLabel: string
  draftHash: string | null
  /** W71: missing on a motion that is not a rig motion; `parts` on a rig motion made before W71. */
  picture?: MotionPicture
  /**
   * W99 k4 ②안: the AI's plan of this motion as edited in the cut row. `stale`: cuts whose picture no longer matches
   * the plan (they wait on 「다시 그리기」). Absent: the motion was made another way.
   */
  aiPlan?: Pick<AiMotionPlan, 'state' | 'loopText' | 'reference'> & { cuts: AiPlanCut[]; stale: string[]; plannedAt?: string
    /** W126: its cuts, their order and footing come from the pose screen. */
    posed?: true
    /** Cuts a person painted since a run drew them: 「다시 그리기」 sends them only with 「손질한 컷도」. */
    handCuts: string[]
    /** `resize`: the cuts are not empty but drawn at another size than the ones beside them (W145). */
    fill?: { runId: string; frameIds: string[]; kept: number; unverifiedRegions: boolean; resize?: true } | { reason: string }
    /** W137: the canvas is too narrow: 「캔버스 넓히기」 makes it `wide`, `by` cells more on each side. `blocked`: a cut is left empty by it. */
    widen?: { wide: number; by: number; blocked: boolean }
    /** The 기준 그림's feet were not found (no 부위 뼈대, no 모형): its lowest row is the floor, for a person to check. */
    groundGuess?: true }
  /** W99 k4: an AI-planned motion's cut checks: `block` (누락, 잘림, 크기, 등록 밖 색, 바뀐 계획) stops confirming. */
  planChecks?: PlanCheck[]
  /** W71: a drawn motion's reasons it cannot be confirmed yet (아직 안 그린 컷, 자세 그림 레이어가 켜짐); `canConfirm` is false. */
  drawnBlocks?: string[]
  /** The current drawn draft's start and the cuts each drawing result actually contained. */
  drawnHistory?: { since: string; received: Record<string, string[]> }
  /** W71: on a motion made by turning parts, why 「새로 그리기로 바꾸기」 cannot be used (absent: it can). */
  switchBlocked?: string
  /** `drawn` (W71): set on every cut of a drawn motion. */
  frames: { id: string; durationMs: number; preview: string; cleanedCells?: number; drawn?: DrawnCutView }[]
  versions: number[]
  review: { tool: 'claude' | 'codex'; report: string; measurements: MotionMeasurement[]; issues?: MotionReviewIssue[] } | null
  producer: 'claude' | 'codex' | null
  producers?: ('claude' | 'codex')[]
  needsSourceChoice: boolean
  canRetryDraw: boolean
  rigFailures?: RigMotionIssue[]
  canConfirm: boolean
  pictureIssueCount: number
  canConfirmWithIssues: boolean
  /** 2판 2-4: the draft is the confirmed version (same cuts on the same 기준): nothing to confirm until a cut changes. */
  confirmedSame?: boolean
  /**
   * 2판 2-2: the picture review said 「아니요」 (요청대로 보임 or 자연스러움) on the draft: confirming needs a reason.
   * The words name what it said.
   */
  reviewNo?: string | null
  /** A rig pose review that said no to building this plan from this draft state: 「그래도 짓기」 can pass it. */
  poseRejected?: (PoseReview & { sheet?: string }) | null
  /** Each time a person built past a rejected pose review (newest last). */
  poseOverrides?: PoseOverride[]
  /** W55b: the pose review that let the draft's cuts be built, with what it still noted (그림 흠). */
  poseNote?: PoseReview | null
  /** W60m: after a rebuild on a new 기준 그림, painted cells the new 기준 also changed, to choose before confirming. */
  handConflicts?: HandConflictView[]
  /** W60m: the reason the newest 판 was confirmed with (filled in again); `same`: its review said the same 「아니요」. */
  lastReason?: { version: number; reason: string; same: boolean }
  /** W60m: the painted cells put back on the cuts after the last rebuild, and those that could not go back. */
  handCarried?: { cells: number; lost: number }
  /** Made from a library motion (M10d). */
  model?: {
    motionId: string
    version: number
    /** The library's newer 판 (「앞이 바뀜」), or null. */
    latest: { name: string; version: number } | null
    notes: string[]
    /** Per plan cut, in plan order. */
    cutNotes: string[][]
    /** The plan check's failures that stop building (reach, ground). */
    blocks: string[]
    /** M10e 「새로 그릴 모양」. */
    shapes: ShortShapeView[]
    conflicts: ModelMotionConflict[]
    /** W56a: made from a 기본 동작 with its values only: the app builds it at once and the 자세 검토 only notes after. */
    template: boolean
  }
}

export interface RigPlanBone {
  id: string
  parent: string | null
  label: string
  part: { id: string; shapes: { id: string; name: string }[] } | null
}

export interface MotionAction {
  target: StageTarget
  label: string
  kind: 'plan' | 'pose' | 'waiting'
}

export const MOTIONS_IPC = {
  actions: 'motions:actions', actionsChanged: 'motions:actions-changed',
  rigPlanBones: 'motions:rig-plan-bones',
  removedModelCuts: 'motions:removed-model-cuts',
  importSources: 'motions:import-sources', importPreview: 'motions:import-preview', importFrames: 'motions:import-frames',
  list: 'motions:list', open: 'motions:open', create: 'motions:create',
  group: 'motions:group', reviewGroup: 'motions:reviewGroup', confirmGroup: 'motions:confirmGroup',
  fixPalette: 'motions:fixPalette', keepCut: 'motions:keepCut', plan: 'motions:plan', rebase: 'motions:rebase', keep: 'motions:keep', confirm: 'motions:confirm',
  pose: 'motions:pose', fromModel: 'motions:from-model', takeModel: 'motions:take-model', buildPastReview: 'motions:build-past-review',
  buildPastReviewProgress: 'motions:build-past-review-progress',
  attachShort: 'motions:attach-short',
  pick: 'motions:pick', resumePick: 'motions:resume-pick', discardDraft: 'motions:discard-draft', readRedoDrafts: 'motions:read-redo-drafts', saveRedoDraft: 'motions:save-redo-draft', tryCut: 'motions:try-cut', keyEdit: 'motions:key-edit',
  setGoal: 'motions:set-goal', heldArm: 'motions:held-arm', chooseHand: 'motions:choose-hand', rebuildOld: 'motions:rebuild-old', stopRebuild: 'motions:stop-rebuild',
  switchPicture: 'motions:switch-picture', stopPick: 'motions:stop-pick',
  planMotion: 'motions:plan-motion', requestPlan: 'motions:request-plan', editPlan: 'motions:edit-plan', widenPlan: 'motions:widen-plan', planDirection: 'motions:plan-direction'
} as const

/** 「새 판 받기」: the conflicts left to choose (nothing changed then), or the changed view and what changed. */
export type TakeModelAnswer = { conflicts: ModelMotionConflict[]; changes: string[]; view: MotionView }

type AssetTarget = Omit<StageTarget, 'stageId'>

export type MotionRedoRuleFile = { text: string } | { error: string }

/** W99 k4 「계획 요청」: the new motion's name, the motion picked to start from (shown to the AI as a reference only). */
export interface PlanMotionRequest {
  name: string
  description?: string
  loop: boolean
  reference: { name: string; motionId?: string; version?: number }
}

/** A person's redo request words and, by the cut numbers they name, the cuts those numbers meant when written. */
export interface StoredRedoDraft {
  text: string
  cuts: Record<string, string>
}

/**
 * review-runrace2 5: one request's words as kept (null once sent), with the file's revision they were written at.
 * Revisions only go up, under the file's lock, so windows (and processes) agree on which change came last.
 */
export interface StoredRedoEntry {
  draft: StoredRedoDraft | null
  rev: number
}

/** A save written (its revision), or refused because another window changed the words after `base` (what is kept). */
export type RedoSaveAnswer = { rev: number } | { conflict: StoredRedoEntry }

export interface AixelMotionsApi {
  redoRules: MotionRedoRuleFile
  /** W99 k4: `resources/rules/motionPlan.json` (cut count, time and word limits of a plan). */
  planRules: MotionRedoRuleFile
  /** W99 k4 「계획 요청」: makes the motion with an empty plan and asks the AI for its plan; the motion's stage id. */
  planMotion(target: AssetTarget, request: PlanMotionRequest, worker: RunWorker): Promise<{ stageId: string; error: string | null }>
  /** W99 k4: asks the plan again for a motion still waiting on one (the last request failed or was stopped). */
  requestPlan(target: StageTarget, worker: RunWorker): Promise<{ error: string | null }>
  /** W99 k4: the cut row's plan edits (times, words, footing, add, delete, order); a draft follows in the same step. */
  planDirection(target: StageTarget, dir: Direction, name?: string): Promise<string>
  editPlan(target: StageTarget, cuts: AiPlanCut[]): Promise<MotionView>
  /** W137: 「캔버스 넓히기」 of one planned motion, to `wide` cells more than the 기준 그림 on each side. */
  widenPlan(target: StageTarget, wide: number): Promise<MotionView>
  actions(root: string): Promise<MotionAction[]>
  onActionsChanged(listener: () => void): () => void
  importSources(target: AssetTarget): Promise<{ viewpoint: import('./motionImport').MotionImportViewpoint; sources: import('./motionImport').MotionImportSource[] }>
  importPreview(target: AssetTarget, input: InputVersionRef): Promise<import('./motionImport').MotionImportPreview | null>
  importFrames(target: AssetTarget, request: import('./motionImport').MotionImportRequest): Promise<string>
  list(target: AssetTarget): Promise<MotionList>
  open(target: StageTarget): Promise<MotionView>
  create(target: AssetTarget, request: MotionRequest): Promise<MotionView>
  rigPlanBones(target: StageTarget, sourceVersion: number): Promise<RigPlanBone[]>
  removedModelCuts(target: StageTarget, version: number, latest: number): Promise<number>
  plan(target: StageTarget, plan: MotionPlan): Promise<MotionView>
  rebase(target: StageTarget): Promise<MotionView>
  keep(target: StageTarget): Promise<MotionView>
  group(target: StageTarget): Promise<MotionGroup>
  reviewGroup(target: StageTarget, hash: string, worker: RunWorker): Promise<MotionGroupResult>
  confirmGroup(target: StageTarget, hash: string, leaveIssues: boolean, reason: string): Promise<MotionGroupResult>
  fixPalette(target: StageTarget, hash: string): Promise<MotionView>
  keepCut(target: StageTarget, id: string, hash: string, stamp: string): Promise<MotionView>
  /** `reason`: 2판 2-2, why a draft the review said 「아니요」 to is confirmed anyway (saved as the version's note). */
  confirm(target: StageTarget, seenHash: string, leavePictureIssues?: boolean, reason?: string): Promise<MotionView>
  pose(target: AssetTarget, action: import('./motionPose').PoseAction): Promise<import('./motionPose').PoseSession>
  fromModel(target: AssetTarget, request: ModelMotionRequest): Promise<MotionView>
  takeModel(target: StageTarget, choices: ModelMotionChoice[], skipCutCleanup?: boolean): Promise<TakeModelAnswer>
  /** 「그래도 짓기」 (app screen only): builds the rig cuts past the rejected pose review `runId`. */
  buildPastReview(target: StageTarget, runId: string, seenDraftHash: string | null, skipCutCleanup?: boolean, onProgress?: (phase: string) => void): Promise<MotionView>
  /** M10e 「모양 붙여 다시 짓기」: makes the missing new shapes, attaches every group and builds their cuts again. */
  attachShort(target: StageTarget, skipCutCleanup?: boolean): Promise<MotionView>
  /** M11d-2 「이 캐릭터에 짓기」: makes (or takes again) the press and runs its directions one after another. */
  pick(target: AssetTarget, request: PickRequest, worker: RunWorker): Promise<{ job: PickJob; resumed: boolean }>
  /** M11d-2 리뷰 1 「이어서 짓기」: goes on with the press `name` (its fixed inputs), adding directions whose 08 is new. */
  resumePick(target: AssetTarget, name: string, worker: RunWorker, replan?: PickReplan): Promise<{ job: PickJob; resumed: boolean } | null>
  discardDraft(target: StageTarget): Promise<boolean>
  /** issues-final 35: the redo request words a person wrote on this motion, by request key (kept in its stage folder). */
  readRedoDrafts(target: StageTarget): Promise<Record<string, StoredRedoEntry>>
  /**
   * Keeps one request's words, or marks them removed (null), over revision `base` (the one the window read or wrote
   * last); `by` names the window. A change another window made after `base` is not overwritten (`conflict`).
   */
  saveRedoDraft(target: StageTarget, key: string, draft: StoredRedoDraft | null, base: number, by: string): Promise<RedoSaveAnswer>
  /** M11d-2 「이 컷만 지어 보기」. */
  tryCut(target: AssetTarget, doc: MotionDoc, cut: number, dir: Direction | null, skipCutCleanup?: boolean): Promise<PickTry>
  /** M11d-2 「키 편집으로 열기」: a template's motion as a library draft; its id. */
  keyEdit(target: AssetTarget, doc: MotionDoc, defaultId?: string): Promise<string>
  setGoal(target: AssetTarget, goal: CharacterGoal): Promise<void>
  /** M51 「들고 있는 팔」: keeps the choice on the character. */
  heldArm(target: AssetTarget, arm: HeldArm): Promise<void>
  /** W60m 「고른 대로 정하기」: keeps the painted cells of the parts in `keep` over the new 기준 (shape ids). */
  chooseHand(target: StageTarget, keep: string[]): Promise<MotionView>
  /**
   * W60m 「새 기준으로 다시 짓기」: each motion built on an older 기준 그림 is moved to the newest one, built and taken,
   * one after another in the main process; review and confirm stay with the person. Returns at once.
   */
  rebuildOld(target: AssetTarget, worker: RunWorker): Promise<void>
  stopRebuild(target: AssetTarget): Promise<void>
  /** W71 「새로 그리기로 바꾸기」: a motion made by turning parts becomes a drawn one (one edit; undo takes it back).
   * Optional until 묶음 C wires the main and preload side. */
  switchPicture(target: StageTarget, seenDraftHash: string | null): Promise<MotionView>
  /** W71 「짓기 멈추기」: cancels the press's running run and starts no next direction. Optional until 묶음 C wires it. */
  stopPick(target: AssetTarget, name: string): Promise<void>
}

/** W56a: the app's own build of a 기본 동작 (no AI before it: its 자세 검토 runs after the cuts are taken, as a note). */
export const TEMPLATE_BUILD = { type: 'app', job: 'script', name: '기본 동작 짓기' } as const

/** What 「고른 컷 다시 요청」 does for a rig motion made by turning parts (no reason: the plan's poses are rebuilt). */
export const RIG_CUTS_TEXT = '부위 돌려 붙이기로 만든 동작은 그림을 새로 그리지 않습니다. 다른 모델이 계획의 자세 그림을 먼저 보고, 통과하면 고른 컷을 부위 모양으로 다시 짓습니다. ' +
  '같은 각도의 부위는 그대로 둔 컷과 같은 모양을 씁니다. 자세를 바꾸려면 컷 계획의 리그 자세 값을 고쳐 주세요.'

/** W71: what 「고른 컷 다시 요청」 does for a drawn motion. */
export const DRAWN_CUTS_TEXT = '고른 컷을 AI가 자세 그림을 보고 다시 그립니다. 다른 컷은 바뀌지 않습니다. 결과는 동작 화면에서 지금 그림과 견줘 보고 받아들입니다.'

/** W71 4-4: said when hand-edited cuts are among the chosen ones. */
export const handEditedWords = (numbers: number[]): string =>
  `손질한 컷 ${numbers.map((n) => `${n}번`).join(', ')}이 들어 있습니다. 다시 그리면 손질이 새 그림으로 바뀝니다.`
