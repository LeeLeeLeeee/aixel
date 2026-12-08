import type { PictureSetDirection, PictureSetPick } from './assetInputs'
import type { MannequinTemplateId } from './mannequin'
import type { Direction, RigMotionPlan, RigPose } from './rig'
import type { StageTarget } from './stages'

export const isMotionStage = (id: string): boolean => /^motion-[0-9a-f-]{36}$/.test(id)

/** `rig` (M5): poses of the part rig, built into cuts (rig characters whose pose changes, RUNBOOK 판단 원칙). */
export type MotionKind = 'hold' | 'draw' | 'rig'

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

export interface ModelMotionConflict {
  cutId: string
  /** 1-based cut number in the draft. */
  number: number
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
  stageId: string
  name: string
  version: number | null
  upstreamChanged: boolean
  sourceVersion: number
  /** A direction’s motion refers to the base direction by name (of). */
  direction?: { dir: Direction; of: string }
}

export interface MotionList {
  motions: MotionSummary[]
  sourceVersion: number | null
  designInput?: PictureSetPick
  /** Rig characters: confirmed library motions of the character's 모형 template, or why there are none. */
  models?: { options: ModelMotionOption[]; why: string | null }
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
  /** The check's rule (`joint`, `cover`, …), saved since M11e: the 할 일 list puts one cut's items of a rule on one row. */
  rule?: string
  /** A model motion's 디딤·무게 rule: shown, but the pictures-only review judges it and it does not stop confirming. */
  notice?: boolean
}

/** A rig run's pose review that said no (the run stopped before building). */
export interface PoseReview {
  runId: string
  at: string
  tool: 'claude' | 'codex'
  note: string
}

/** 「그래도 짓기」: a person built past a rejected pose review. */
export interface PoseOverride extends PoseReview {
  by: 'human'
  /** When the person pressed it (`at` is the review's time). */
  builtAt: string
}

export interface MotionView extends MotionSummary {
  request: MotionRequest
  plan: MotionPlan
  reference: string
  latestSourceVersion: number
  selectedSourceVersion: number
  draftHash: string | null
  frames: { id: string; durationMs: number; preview: string }[]
  versions: number[]
  review: { tool: 'claude' | 'codex'; report: string; measurements: MotionMeasurement[] } | null
  producer: 'claude' | 'codex' | null
  needsSourceChoice: boolean
  canRetryDraw: boolean
  rigFailures?: RigMotionIssue[]
  canConfirm: boolean
  /** A rig pose review that said no to building this plan from this draft state: 「그래도 짓기」 can pass it. */
  poseRejected?: PoseReview | null
  /** Each time a person built past a rejected pose review (newest last). */
  poseOverrides?: PoseOverride[]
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
  }
}

export const MOTIONS_IPC = {
  list: 'motions:list', open: 'motions:open', create: 'motions:create',
  plan: 'motions:plan', rebase: 'motions:rebase', keep: 'motions:keep', confirm: 'motions:confirm',
  fromModel: 'motions:from-model', takeModel: 'motions:take-model', buildPastReview: 'motions:build-past-review',
  attachShort: 'motions:attach-short'
} as const

/** 「새 판 받기」: the conflicts left to choose (nothing changed then), or the changed view and what changed. */
export type TakeModelAnswer = { conflicts: ModelMotionConflict[]; changes: string[]; view: MotionView }

type AssetTarget = Omit<StageTarget, 'stageId'>

export interface AixelMotionsApi {
  list(target: AssetTarget): Promise<MotionList>
  open(target: StageTarget): Promise<MotionView>
  create(target: AssetTarget, request: MotionRequest): Promise<MotionView>
  plan(target: StageTarget, plan: MotionPlan): Promise<MotionView>
  rebase(target: StageTarget): Promise<MotionView>
  keep(target: StageTarget): Promise<MotionView>
  confirm(target: StageTarget, seenHash: string): Promise<MotionView>
  fromModel(target: AssetTarget, request: ModelMotionRequest): Promise<MotionView>
  takeModel(target: StageTarget, choices: ModelMotionChoice[]): Promise<TakeModelAnswer>
  /** 「그래도 짓기」 (app screen only): builds the rig cuts past the rejected pose review `runId`. */
  buildPastReview(target: StageTarget, runId: string, seenDraftHash: string | null): Promise<MotionView>
  /** M10e 「모양 붙여 다시 짓기」: makes the missing new shapes, attaches every group and builds their cuts again. */
  attachShort(target: StageTarget): Promise<MotionView>
}

/** What 「고른 컷 다시 요청」 does for a rig motion (no reason: nothing draws, the plan's poses are rebuilt). */
export const RIG_CUTS_TEXT = '리그 동작은 그림을 새로 그리지 않습니다. 다른 모델이 계획의 자세 그림을 먼저 보고, 통과하면 고른 컷을 06 부위 모양으로 다시 짓습니다. ' +
  '같은 각도의 부위는 그대로 둔 컷과 같은 모양을 씁니다. 자세를 바꾸려면 컷 계획의 리그 자세 값을 고쳐 주세요.'
