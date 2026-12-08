import type { PictureSetDirection, PictureSetPick } from './assetInputs'
import type { RigMotionPlan } from './rig'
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
}

export interface MotionList {
  motions: MotionSummary[]
  sourceVersion: number | null
  designInput?: PictureSetPick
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
  cell?: RigMotionIssueCell
}

export interface MotionView extends MotionSummary {
  request: MotionRequest
  plan: MotionPlan
  sourceVersion: number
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
}

export const MOTIONS_IPC = {
  list: 'motions:list', open: 'motions:open', create: 'motions:create',
  plan: 'motions:plan', rebase: 'motions:rebase', keep: 'motions:keep', confirm: 'motions:confirm'
} as const

type AssetTarget = Omit<StageTarget, 'stageId'>

export interface AixelMotionsApi {
  list(target: AssetTarget): Promise<MotionList>
  open(target: StageTarget): Promise<MotionView>
  create(target: AssetTarget, request: MotionRequest): Promise<MotionView>
  plan(target: StageTarget, plan: MotionPlan): Promise<MotionView>
  rebase(target: StageTarget): Promise<MotionView>
  keep(target: StageTarget): Promise<MotionView>
  confirm(target: StageTarget, seenHash: string): Promise<MotionView>
}

/** What 「고른 컷 다시 요청」 does for a rig motion (no reason: nothing draws, the plan's poses are rebuilt). */
export const RIG_CUTS_TEXT = '리그 동작은 그림을 새로 그리지 않습니다. 다른 모델이 계획의 자세 그림을 먼저 보고, 통과하면 고른 컷을 06 부위 모양으로 다시 짓습니다. ' +
  '같은 각도의 부위는 그대로 둔 컷과 같은 모양을 씁니다. 자세를 바꾸려면 컷 계획의 리그 자세 값을 고쳐 주세요.'
