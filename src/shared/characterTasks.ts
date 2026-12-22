/** Character work covers existing stage drafts and confirmed version files. */
import type { BodySize } from './bodySize'
import type { ConfirmNote } from './assetInputs'
import type { BodyPlanRef } from './bodyPlan'
import type { InitialPose } from './initialPose'
import type { GuideProblem, PartGuides } from './partGuides'
import type { CleanupOverrides, CleanupReview, OverlapCell, OverlapPick, PixelLogicalSize, RunChoice } from './runs'
import type { CheckReport, InputVersionRef, StageGraph, StageId, StageTarget, StageVersionRow, StageView } from './stages'

export type CharacterGoal = 'stand' | 'move'
export type CharacterTaskId = 'design' | 'pixel' | 'pose'
export type CharacterTaskTarget = Omit<StageTarget, 'stageId'> & { taskId: CharacterTaskId }

export interface CharacterTaskVersion {
  representative: StageVersionRow
  /** The versions actually used by the representative, in graph order. */
  inputs: InputVersionRef[]
  problems: string[]
  stale: boolean
}

export interface CharacterTaskView {
  id: CharacterTaskId
  stageIds: StageId[]
  representativeStageId: StageId
  versions: CharacterTaskVersion[]
  hasDraft: boolean
  lockedWhy: string | null
  confirmWhy: string | null
  /** Current representative draft history to acknowledge before restoring a version. */
  draftHash: string | null
  /** State of the picture, inputs, and settings shown for confirmation. */
  confirmHash: string | null
  /** 픽셀 손질 only: the confirmed design version a missing pixel draft can be made from (fix5). */
  fromDesign?: number | null
}

export interface CharacterTasksView {
  goal?: CharacterGoal
  /** B9: old motions named on the 기준 그림 document (an imported character's); the bundle sends them, so they count as confirmed. */
  baseMotions?: string[]
  initialPose?: InitialPose
  staleConfirmedStages?: StageId[]
  basisChange?: { previous: number; cells: { x: number; y: number }[] }
  graph: StageGraph
  stages: StageView[]
  /** Empty for assets that use the original stage screens. */
  tasks: CharacterTaskView[]
  pixel: PixelTaskView | null
  pose: PoseTaskView | null
  blocks?: 'accepted' | 'draft' | null
  pixelUpstream: PixelUpstream | null
}

export interface PixelUpstream {
  sourceHash: string
  beforePreview: string | null
  afterPreview: string | null
  keepBlockedWhy: string | null
  modifiedCells: number | null
}

export interface PixelTaskView {
  sourceHash: string
  review: CleanupReview
  sourcePreview: string | null
  cleanupPreview: string | null
  finalPreview: string | null
  finalHash: string
  checks: CheckReport | null
  clash: {
    proposalHash: string
    draftHash: string
    beforePreview: string | null
    afterPreview: string | null
    overlaps: OverlapCell[]
    blockedWhy: string | null
  } | null
}

export type PoseRecutDecision = { kind: 'keep' | 'fresh' | 'cancel'; sourceHash: string }

export type PoseRecutAsk =
  | { kind: 'choice'; sourceHash: string; hidden: number | null }
  | { kind: 'conflict'; sourceHash: string; unkept: number | null; unkeptPoints: number; unkeptMoves: number;
      unkeptFx: number; previousPreview: string | null; cutPreview: string | null; discardHidden?: true }

export interface PoseHiddenPart {
  id: string
  /** Horizontal runs in the setup canvas. Painted cells contain ink in this part's image. */
  spans: { x: number; y: number; width: number; painted: boolean }[]
}

export interface PoseTaskView {
  status: 'fit' | 'calculate' | 'review' | 'confirmed'
  recut: PoseRecutAsk | null
  upstream: { sourceHash: string; used: InputVersionRef; latest: InputVersionRef; asking: boolean } | null
  confirmReason: { checks: string[]; text: string } | null
  /** W75 리뷰: the parts draft was cut by an older cut rule; 「새 규칙으로 다시 자르기」 is offered. `edited`: it holds hand edits. */
  cutRule?: { edited: boolean }
  partsPreview?: string | null
  hiddenParts?: PoseHiddenPart[]
  guides?: PartGuides
  guidesChanged?: boolean
  guideProblems?: GuideProblem[]
  /** The edited fence hash. Null also represents deleting the last fence. */
  guideHash?: string | null
  guideAction?: '울타리로 다시 자르기' | '울타리 고치기' | null
  guideStatus?: '울타리 바뀜' | '울타리 적용됨' | '멈춤' | '자르지 못함' | null
  guideError?: string | null
  guideCounts?: { id: string; order: number; losingPixels: number; hiddenArea: number }[]
  guideJoints?: { group: string; part: string; x: number; y: number }[]
  guideLoss?: string | null
}

export type PoseKeepPreview =
  | { picture: string }
  | { blockedWhy: string }

export type PosePrepareRequest =
  | { kind: 'model' }
  | { kind: 'calculate'; decision?: PoseRecutDecision; useInitialModel?: true; newCut?: true; guideHash?: string | null }
  | { kind: 'upstream'; choice: 'keep' | 'fresh' | 'previous'; sourceHash: string }

export type PixelTaskAction =
  | { kind: 'prepare' }
  /** fix5: the pixel draft from the confirmed design version, when the character has none yet. */
  | { kind: 'fromDesign' }
  | { kind: 'upstream'; choice: 'keep' | 'fresh' | 'previous'; sourceHash: string }
  | { kind: 'select'; sourceHash: string; previewRevision: number; overrides: CleanupOverrides }
  | { kind: 'applyAdvice'; sourceHash: string; previewRevision: number }
  | { kind: 'accept'; proposalHash: string; draftHash: string; picks: OverlapPick[] }
  | { kind: 'discard'; proposalHash: string }
  | { kind: 'edit'; finalHash: string }

export interface CleanupAdviceRequest {
  sourceHash: string
  planHash: string
  choice: Omit<RunChoice, 'tool'>
  /** When specified, request advice for only these candidates. */
  candidates?: string[]
}

/** W132: 방향 그림 waits for the 모형; its screen leads there. */
export const DIRECTIONS_MODEL_WHY = '모형 단계를 확정하면 방향 그림을 그릴 수 있습니다.'
/** W74 wfix 21: a 자세 확인 draft (모형, 관절, 부위) is confirmed by the pose task only; its stage screens say so first. */
export const POSE_TASK_CONFIRM_WHY = '자세 확인 일에서 모형, 관절, 부위를 함께 확정합니다.'
export const POSE_CUT_CANCELLED = '자르기를 그만뒀습니다.'

export interface DesignPreviewRequest {
  candidateId: string
  logicalSize?: PixelLogicalSize
}

export interface DesignPreview {
  candidateId: string
  previewKey: string
  preview: string
  sourceSize: PixelLogicalSize
  gameSize: PixelLogicalSize
  characterHeight: number
  /** W75 size: the body plan's game size the character took (a 몸길이 body is fitted by its length). */
  bodySize?: BodySize | null
  bodyPlan: (BodyPlanRef & { label: string }) | null
  paletteName: string | null
  usedColors: number
  paletteSize: number
  checks: CheckReport | null
  /**
   * 리뷰 9: the 시안's body box the converter kept (specks dropped) and where it put it in the game picture, in pixels
   * of each; null when the converter did not say. Feature boxes go from one to the other through these.
   */
  fit: { source: PixelBox; result: PixelBox } | null
}

export interface PixelBox { x: number; y: number; width: number; height: number }

export interface DesignPixelizationTake {
  targetSize: import('./styles').PixelizationSize
  draftMethod?: import('./styles').PixelizationDraftMethod
  source: 'design' | 'improved'
}

export interface ConfirmTaskRequest {
  confirmHash: string
  note?: ConfirmNote | null
  /** Required when confirming a design and carrying a conversion into pixel work. */
  previewKey?: string
  /** W79: confirm the design with the 다시 그린 안 taken by 받기 in this run instead of the 게임 크기 미리보기. */
  redrawRunId?: string
  pixelization?: DesignPixelizationTake
}

export interface RestoreTaskRequest {
  version: number
  /** A hash of the draft history the person agreed to archive, or null when absent. */
  draftHash: string | null
}

export type TaskResponse<T> = { ok: true; view: T; message?: string } | { ok: false; error: string }
export type CharacterTasksResult = TaskResponse<CharacterTasksView>
export type PixelConfirmNext = 'blocks' | 'pose'
export type ConfirmTaskResult = CharacterTasksResult & { handedOff?: boolean; pixelNext?: PixelConfirmNext }

export const CHARACTER_TASK_IPC = {
  read: 'character-tasks:read',
  unpickCandidate: 'character-tasks:unpick-candidate',
  restoreVersionAsDraft: 'character-tasks:restore-version-as-draft',
  designPreview: 'character-tasks:design-preview',
  pixelAction: 'character-tasks:pixel-action',
  requestCleanupAdvice: 'character-tasks:request-cleanup-advice',
  confirmTask: 'character-tasks:confirm',
  preparePose: 'character-tasks:prepare-pose',
  previewPoseKeep: 'character-tasks:preview-pose-keep',
  cancelPoseCut: 'character-tasks:cancel-pose-cut'
} as const

export interface AixelCharacterTaskCommands {
  readCharacterTasks(target: Omit<StageTarget, 'stageId'>): Promise<CharacterTasksResult>
  unpickCandidate(target: StageTarget, candidateId: string): Promise<import('./stages').StageResult>
  restoreVersionAsDraft(target: CharacterTaskTarget, request: RestoreTaskRequest): Promise<CharacterTasksResult>
  previewDesign(target: StageTarget, request: DesignPreviewRequest): Promise<TaskResponse<DesignPreview>>
  pixelTaskAction(target: CharacterTaskTarget, action: PixelTaskAction): Promise<CharacterTasksResult>
  requestCleanupAdvice(target: CharacterTaskTarget, request: CleanupAdviceRequest): Promise<CharacterTasksResult>
  previewPoseKeep(target: CharacterTaskTarget, sourceHash: string): Promise<TaskResponse<PoseKeepPreview>>
  preparePose(target: CharacterTaskTarget, request: PosePrepareRequest): Promise<CharacterTasksResult>
  cancelPoseCut(target: CharacterTaskTarget): Promise<boolean>
  confirmTask(target: CharacterTaskTarget, request: ConfirmTaskRequest): Promise<ConfirmTaskResult>
}
