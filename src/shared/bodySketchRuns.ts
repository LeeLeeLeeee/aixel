/**
 * M28 S2 약속: 그림으로 새 몸 틀(설계 3절 「실행 자리」). A body sketch belongs to the library, not to an asset:
 *
 *   mannequin/sketches/<sketchId>/sketch.json           이름과 몸 설명
 *   mannequin/sketches/<sketchId>/runs/<runId>/          one Codex run (run.json, activity.log, output.log)
 *   mannequin/sketches/<sketchId>/runs/<runId>/work/out/candidate-N.png, candidate-N-volume.png (등고선 그림, M31)
 *     and candidate-N.json (구조 글)
 *
 * The runs go through the app's one run queue (`RunView.target` is a `BodySketchRunTarget`), so the queue menu,
 * cancel and the run log work as they do for asset runs. Pictures are drawn by Codex only (사용자 2026-12-10).
 */

import type { BodySketchStructure, BodySketchViewAngle } from './bodySketch'
import type { Cell } from './partsToBody'
import type { AnyRunView, BodySketchRunTarget, RunActResult, RunView } from './runs'

export type BodySketchRunView = RunView<BodySketchRunTarget>

/** 후보 수: 1–3, 기본 2. */
export const BODY_SKETCH_COUNT = { min: 1, max: 3, default: 2 } as const

/** Codex's account, model and effort for a sketch run; a missing effort uses the app default. The tool is always Codex. */
export interface BodySketchChoice {
  account: string | null
  model: string | null
  effort: string | null
}

/** 「Codex로 그리기」: a new sketch and its first run. */
export interface BodySketchStartRequest {
  root: string
  /** 몸 틀 이름(「거미 로봇」). */
  label: string
  /** 몸 설명(「다리 여섯 개 거미 로봇」). */
  request: string
  view?: BodySketchViewAngle
  count?: number
  choice?: BodySketchChoice
}

/** 「다시 요청」: a new run on the same sketch; the earlier candidates stay. */
export interface BodySketchRerunRequest {
  root: string
  sketchId: string
  /** 이유 글, added to the request. */
  reason: string
  count?: number
  choice?: BodySketchChoice
}

export type BodySketchStartResult = { ok: true; sketchId: string; run: BodySketchRunView; message: string | null } | { ok: false; error: string }

export interface BodySketchRead {
  width: number
  height: number
  /** Transparent PNG at the size used to read the parts. */
  mask: string
  bones: { a: Cell; b: Cell }[]
  legPairs: number
  fallback: string[]
  /** What reading the structure corrected (an odd 단면 or 두께). */
  notes: string[]
}

/** One picture a run left, with the parts read by the same rules used to build its draft. */
export interface BodySketchCandidate {
  /** `<runId>-<N>`: stable; `fromSketch.candidateId` and `bodySketchCandidateFiles` use it. */
  id: string
  sketchId: string
  runId: string
  /** The run's queue number (실행 N), for the screen. */
  runNumber: number
  /** N of candidate-N. */
  index: number
  /** The PNG as a data URL. */
  png: string
  /** The 등고선 그림 (M31) as a data URL; null when the run left none (older runs). */
  volume: string | null
  width: number
  height: number
  /** Null when the structure file is missing or not in the agreed shape; `problem` says why. */
  structure: BodySketchStructure | null
  read: BodySketchRead | null
  /** 「읽지 못함」의 까닭. */
  problem: string | null
  /** The 다시 요청 reason of the run that drew it; null for the first run. */
  reason: string | null
}

export interface BodySketchView {
  sketchId: string
  label: string
  request: string
  createdAt: string
  /** The sketch's runs, newest first (queued, running and ended). */
  runs: BodySketchRunView[]
  /** Candidates of done runs, newest run first, then by N. */
  candidates: BodySketchCandidate[]
}

/** One line of the 몸 틀 card's sketch list (진행 중이거나 최근 만든 스케치). */
export interface BodySketchSummary {
  sketchId: string
  label: string
  request: string
  createdAt: string
  candidateCount: number
  /** A run of it is queued or running. */
  going: boolean
  /** The newest run, if any. */
  latestRun: BodySketchRunView | null
}

export interface AixelBodySketchApi {
  start(request: BodySketchStartRequest): Promise<BodySketchStartResult>
  rerun(request: BodySketchRerunRequest): Promise<BodySketchStartResult>
  /** Cancels a queued or running sketch run (same as `aixelRuns.cancelRun`). */
  cancel(runId: string): Promise<RunActResult<AnyRunView>>
  /** The sketch with its runs and candidates; null when it does not exist. */
  candidates(root: string, sketchId: string): Promise<BodySketchView | null>
  /** The library's sketches, newest first. */
  list(root: string): Promise<BodySketchSummary[]>
  /**
   * 「이 그림으로 몸 틀 초안」: S1 `startBodyPlanFromSketch(lib, label, { sketchId, candidateId }, png, structure)`.
   * The same candidate again overwrites the same plan's draft (one undo step). The plan id opens the 몸 틀 편집기.
   */
  draft(root: string, sketchId: string, candidateId: string): Promise<{ ok: true; planId: string } | { ok: false; error: string }>
  /** Run changes of sketch runs only (a filtered `aixelRuns.onRunChanged`). */
  onRunChanged(listener: (run: BodySketchRunView) => void): () => void
}

export const BODY_SKETCH_IPC = {
  start: 'bodySketch:start',
  rerun: 'bodySketch:rerun',
  candidates: 'bodySketch:candidates',
  list: 'bodySketch:list',
  draft: 'bodySketch:draft'
} as const
