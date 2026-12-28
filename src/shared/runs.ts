import type { SkippedCuts } from './motionPlan'
import type { ErrorCode } from './errors'
import type { LayerRedraw } from './characterLayers'
import type { CutLayersJob } from './cutLayers'
import type { FaceJob } from './face'
import type { TileMotionView } from './tileKinds'
import type { TileWorkspaceEdit, TileWorkspaceView } from './tileWorkspace'
/**
 * M2 약속: AI 실행 (plan 4-6). One run works on one copy of a stage draft (the AI draft); the person then takes it
 * in or throws it away. Plain data only: the window (IPC) and the CLI use the same shapes. `src/main/runner/`
 * (M2-run) makes these values; the screens (M2-screens) only read them and send the requests below.
 * Explained in docs/contracts/m2-runs-stages.md.
 */

import { EFFECT_FRAMES_STAGE, type FinishChange, type KindFinish, type KindPanelView } from './kinds'
import type { CellPoint, DesignRedo, FrameSheet, RedoRequest, StageCheck, StageId, StageView } from './stages'
import type { Direction, DirectionPicture } from './rig'
import type { MotionDraftAsk } from './motionDraft'
import type { MotionSketchAsk } from './motionSketch'

// ── 누가 도나 ──────────────────────────────────────────────

/** W166: why agy cannot draw a motion. */
const AGY_NOT_HERE = '게임 격자에 바로 그립니다. agy는 큰 그림만 만들 수 있어 쓰지 않습니다.'
export const AGY_NO_MOTION = `동작은 ${AGY_NOT_HERE}`
export const AGY_NO_STILL = `방향, 상태, 무기 자세, 이펙트 컷은 ${AGY_NOT_HERE} Codex나 Claude를 골라 주세요.`
export const AGY_NO_PIXELS = `픽셀화는 ${AGY_NOT_HERE} Codex나 Claude를 골라 주세요.`
export const RUN_TOOLS = ['claude', 'codex', 'agy'] as const
export type RunTool = (typeof RUN_TOOLS)[number]
export const RUN_TOOL_LABELS: Record<RunTool, string> = { claude: 'Claude', codex: 'Codex', agy: 'agy' }

/** A model name as one CLI argument: null is the program's default. */
export function modelProblem(model: string | null): string | null {
  if (model === null) return null
  if (model.trim() === '' || /\s/.test(model)) return '모델 이름에는 띄어쓰기를 넣을 수 없습니다'
  if (model.startsWith('-')) return '모델 이름은 -로 시작할 수 없습니다'
  if (/\p{Cc}/u.test(model)) return '모델 이름에 보이지 않는 제어 문자가 있습니다'
  return null
}

/** A CLI choice. A missing account or model uses the CLI default. */
export interface RunChoice {
  tool: RunTool
  account: string | null
  model: string | null
  effort: string | null
}

/** Codex and Claude get an app default. agy runs without an effort option. */
export function runEffort({ tool, effort }: Pick<RunChoice, 'tool' | 'effort'>): string | null {
  return tool === 'agy' ? null : effort ?? 'medium'
}

/**
 * Who does the work. CLI runs and in-app jobs (Python stage scripts now, 3D renders in M9) share one queue and the
 * same cancel rules (plan 4-2, 3D note).
 */
export type RunWorker = { type: 'cli'; choice: RunChoice } | { type: 'app'; job: 'script' | 'render'; name: string }

// ── 실행 시작 요청 ─────────────────────────────────────────

export interface RunTarget {
  root: string
  assetId: string
  stageId: StageId
  rigConfiguration?: number
}

/** M28: a library run with no asset, drawing a body sketch (`src/shared/bodySketchRuns.ts`). */
export interface BodySketchRunTarget {
  root: string
  bodySketch: { sketchId: string }
}

/** M33c: a library run with no stage, asking Codex for value candidates of a value effect (`src/shared/valueCandidates.ts`). */
export interface ValueRequestRunTarget {
  root: string
  valueRequest: { requestId: string; assetId: string }
}

/** Where a run belongs: an asset's stage, a library body sketch or a value request. `AnyRunView.target` is one of them. */
export type AnyRunTarget = RunTarget | BodySketchRunTarget | ValueRequestRunTarget

export function isBodySketchTarget(target: AnyRunTarget): target is BodySketchRunTarget {
  return 'bodySketch' in target
}

export function isValueRequestTarget(target: AnyRunTarget): target is ValueRequestRunTarget {
  return 'valueRequest' in target
}

/** A run that is not on an asset's stage (body sketch, value request): no AI draft, results stay in its folder. */
export function isLibraryTarget(target: AnyRunTarget): target is BodySketchRunTarget | ValueRequestRunTarget {
  return isBodySketchTarget(target) || isValueRequestTarget(target)
}

/**
 * What the run is asked to do.
 * - `stage`: the stage's first run, as its stage guide says (01: candidates from the request text; 02/03: from the
 *   confirmed input version).
 * - `redo`: one of the four redo kinds. On 01 `design` says how many new candidates and from which one.
 * - `check`: read only; the run looks and answers in words (e.g. a second model's look), no AI draft is made.
 * - `method`: the asset's drawing method validates the payload and prepares the run.
 */
export interface PixelLogicalSize { width: number; height: number }
export interface TilePaletteChoice { base: string[]; additions: string[] }
export type WallTone = 'auto' | 'preserve'

export interface PolishJob {
  cuts: string[]
  reason?: string
  overwriteHand?: boolean
  resume?: string
}

export type RunTask =
  | { kind: 'blocks'; job: string; transfer?: true }
  | { kind: 'stage'; design?: Pick<DesignRedo, 'count' | 'mannequinReference'> & { request?: string }; rig?: RigRunJob; directions?: Direction[]; omitDirectionPack?: boolean; material?: { variants: number }; /** 05 레이어: the names the person typed, back to front. Left out: the AI decides. */ layers?: { names: string[] }; /** 05 레이어: one layer of the draft drawn anew, the others as they are. */ layerRedraw?: LayerRedraw; /** A drawn motion: a cut taken apart, or one layer of its cuts drawn anew. */ cutLayers?: CutLayersJob; tilePack?: { part: string | string[] | null }; logicalSize?: PixelLogicalSize; tilePalette?: TilePaletteChoice; wallTone?: WallTone; skipCutCleanup?: boolean; drawCuts?: DrawCutsJob; polish?: PolishJob; effectWorkspaceFinish?: true; drawPoses?: true
    /** W99 k4: an AI-planned motion drawn again on a new 기준 그림 paints over the cuts a person painted too. */
    overwriteHand?: true }
  /** `fillFrom`: only in runs from before W166 (cuts filled from a saved sheet). */
  | { kind: 'redo'; redo: RedoRequest; fillFrom?: string; design?: DesignRedo; directions?: Direction[]; omitDirectionPack?: boolean; tileCut?: string; logicalSize?: PixelLogicalSize; tilePalette?: TilePaletteChoice; wallTone?: WallTone; skipCutCleanup?: boolean; cleanupAi?: Omit<RunChoice, 'tool'>; drawPoses?: true }
  | { kind: 'check'; question: string }
  /** M12d 「부위로 몸 틀 초안 만들기」 on 06 (design-m12d 3-3): the AI edits a library 몸 틀, never the 06 draft. */
  | { kind: 'body' }
  /** M28 그림으로 새 몸 틀: Codex draws `count` side-view sketches with their structure; `reason` is 다시 요청's. */
  | { kind: 'bodySketch'; count: number; request: string; reason?: string }
  /** M33c 값 후보: Codex writes `count` effect value files; `from` is the candidate a 다시 요청 starts from. */
  | { kind: 'valueCandidates'; count: number; request: string; reason?: string; from?: string }
  /** W55b 「AI 초안 받기」 on the character's 모형: the AI writes a 모형 동작 from words; it is saved in the library. */
  | ({ kind: 'motionDraft' } & MotionDraftAsk)
  /** W228 「8컷 시안 받기」: Codex draws one picture of the motion in eight cuts; it is kept beside the character's 모형. */
  | ({ kind: 'motionSketch' } & MotionSketchAsk)
  /** W245 표정: one AI step of an upper body's expressions, kept beside its 손질; the draft is not touched. */
  | { kind: 'face'; job: FaceJob }
  /** W56a: the 자세 검토 of a 기본 동작 motion after its cuts were built without it: it only notes, never stops or changes the draft. */
  | { kind: 'poseNote' }
  /** W99 k4 ②안 「계획 요청」: the AI plans an AI-planned motion's cuts (words, times, footing); nothing is drawn. */
  | { kind: 'motionPlan' }
  | MethodRunTask

export interface MethodRunTask {
  kind: 'method'
  payload: unknown
}

/**
 * M5: what a 05/06 run does beyond the stage's first run. `parts` limits the run key to those parts (06).
 * - `redraw-part`: redraws one setup part and compares its hidden cells with earlier hand paint.
 * - `draw-hidden`: a picture AI completes those parts and only hidden cells are taken (가려진 곳 그리기).
 * - `fix-look`: fix what the second model found on those parts.
 * - `draw-short` (M10e, a model motion): the AI draws those parts' 「새로 그릴 모양」 with `rig_shape_cells`.
 */
export type RigRunJob = { job: 'redraw-part' | 'draw-hidden' | 'fix-look' | 'draw-short'; parts: string[] }

/**
 * W71 「컷 그리기」 on a drawn motion: the AI draws `cuts` anew from their pose pictures. Kept apart from `rig` so the
 * runner's `task.rig.parts` paths never see it. `overwriteHand`: hand-edited cuts among `cuts` may be drawn over.
 */
export interface DrawCutsJob { cuts: string[]; overwriteHand?: boolean }

/** `RunStartRequest<BodySketchRunTarget>` is the runner's own record of a body sketch run (started by `startBodySketch`). */
export interface RunStartRequest<T extends AnyRunTarget = RunTarget> {
  target: T
  task: RunTask
  worker: RunWorker
  inputVersion?: number
  /** The stage draft hash the person was looking at; the AI draft is copied from it (a later edit is not lost:
   * it shows up as an overlap or a plain human change when the result comes back). */
  seenDraftHash: string | null
  /** Editor rectangle: the painted cells are in this single cut and layer. */
  editorSelection?: { frameId: string; layerId: string }
  /** 01 디자인 「Codex와 agy 둘 다」: the runner starts an agy run beside this one (`RunView.companionOf`). */
  withAgy?: boolean
}

// ── 실행 상태 ──────────────────────────────────────────────

/**
 * - `queued`: waits in the queue (`RunView.ahead` runs before it).
 * - `running`: the process or job is going.
 * - `done`: ended with a result; see `RunView.decision`.
 * - `failed`: ended without a usable result; the AI draft was thrown away, only the record stays.
 * - `canceled`: the person canceled or redid; the key was cut, late results are refused.
 */
export type RunState = 'queued' | 'running' | 'done' | 'failed' | 'canceled'

/** What happened to a done run's AI draft. `waiting`: the person has not chosen yet. */
export type RunDecision = 'waiting' | 'accepted' | 'discarded'

export interface RunProgress {
  generation?: {
    /** Confirmed pictures (null when not reported), or successful image calls for sheet rules. */
    count: number | null
    limit: number
    /** Fixed counts only. Unique start signals and the number of pictures charged against the request limit. */
    started?: number
    attempted?: number
    /** For Claude, the app sees only the wrapper command and cannot count its internal generations. */
    command?: 'gen.sh'
  }
  designNotice?: string
  generationNotice?: string
  /**
   * Issue 73: the picture count seen but not yet in run.json, said on the run screen while the app saves it again.
   * Kept in memory only, never written.
   */
  generationUnsaved?: string
  /** e.g. 3 of 8 frames, 2 of 3 candidates; null when the run cannot count. */
  done: number | null
  total: number | null
  /** The latest readable activity line (`명령 실행: …`, `시안 2장째 그리는 중`). */
  lastLine: string
  lastLineAt: string | null
  referenceNotice?: string
  reconnecting?: true
}

export type RunCodexIssue = 'modelCapacity' | 'rateLimited' | 'reconnectTimeout'

export interface RunFailure {
  codexIssue?: RunCodexIssue
  code?: ErrorCode
  imageModeration?: true
  /** One plain Korean sentence: why it stopped. */
  reason: string
  /** The CLI's own last error line, if any. */
  detail: string | null
  /** W55a: the pose review refused the plan; `detail` is its note, whatever its words. */
  kind?: 'pose-refused'
  /** The AI that stopped, when it is not the run's own: a motion's sheet is drawn by one AI and its pixels are made by another. */
  ai?: Pick<RunChoice, 'tool' | 'account'> & { accountOverride?: string }
}

/** A run as the screens see it. `RunView` is an asset run; the queue and change events carry `AnyRunView`. */
export interface RunView<T extends AnyRunTarget = RunTarget> {
  runId: string
  /** Only in runs from before W166: the run whose sheet this one made its pixels from. */
  sheetRunId?: string
  /** 실행 7: per library, counts up, never reused. */
  number: number
  /** `AnyRunView`: a body sketch run's target has no asset; check with `isBodySketchTarget` first. */
  target: T
  task: RunTask
  worker: RunWorker
  state: RunState
  /** Cancel was pressed and the process has not exited yet. */
  stopping: boolean
  /** Waiting runs of the same worker type ahead of this run, or null outside the queue. */
  ahead: number | null
  queuedAt: string
  startedAt: string | null
  endedAt: string | null
  progress: RunProgress
  /** The run's last report (남긴 말), or null. */
  message: string | null
  failure: RunFailure | null
  /** The CLI configuration folder explicitly set in the launch environment, if any. */
  accountOverride?: string
  /** Set for `canceled`: 사람이 취소함, 다시 요청으로 끊음. */
  cancelReason: string | null
  /** Set for `done`. */
  decision: RunDecision | null
  /** Draft hash the AI draft was copied from. */
  baseHash: string | null
  /** Tool calls refused by the key or the tool rules (`열쇠 밖 에셋`, `팔레트 밖 색`). */
  refused: string[]
  /** A result that came after cancel or after the key was cut; it was not taken (늦은 결과 거절). */
  lateResultRefused: boolean
  /** Input versions the run was pinned to at start (처음부터 다시에서 고른 앞 판). Records from before M2 fixes have none. */
  inputs?: { stageId: string; version: number }[]
  /** 01 디자인: the run this agy run was started with (one 시안 받기 asks the picked AI and agy together). */
  companionOf?: string
}

/** An asset run or a body sketch run (the run queue, run changes). */
export type AnyRunView = RunView<AnyRunTarget>

export function isAssetRun(run: AnyRunView): run is RunView {
  return !isLibraryTarget(run.target)
}

export function isEffectFrameRun(run: AnyRunView): boolean {
  return isAssetRun(run) && run.target.stageId === EFFECT_FRAMES_STAGE &&
    (run.task.kind === 'stage' || run.task.kind === 'redo')
}

// ── 결과 ───────────────────────────────────────────────────

/** One cell, per layer and frame, as the AI draft and the stage draft differ. */
export interface RunCell {
  layerId: string
  frameId: string
  x: number
  y: number
  /** Colour in the draft the AI draft was copied from (`#rrggbb` or null for clear). */
  base: string | null
  /** Colour in the AI draft. */
  ai: string | null
  /**
   * W74 fix11: the colour the place shows once this cell is in (every layer, in the stage draft's order), when the
   * person changed cells meanwhile. The preview paints it on the draft picture.
   */
  shown?: string | null
  /**
   * fix11 리뷰 1: the AI's side at this place has a colour the stage draft's palette lacks. Unless the AI's palette edit
   * goes in too, nothing of the AI's goes in at the place (every layer stays as the draft has it; fix11c).
   */
  outside?: true
}

/** One layer of a 겹친 칸 whose cell differs between the two sides. */
export interface OverlapLayer {
  layerId: string
  base: string | null
  ai: string | null
  mine: string | null
}

/**
 * A place both the AI and the person changed since the copy, to different results (겹친 칸).
 * W74 fix11: a run's 겹친 칸 is the whole place (frame, x, y): `layers` lists every layer that differs, and a pick
 * puts all of them on the picked side. `layerId` is the uppermost of them; `base`, `ai` and `mine` are the colours
 * the place shows on each side.
 */
export interface OverlapCell extends RunCell {
  /** Colour the person put in the stage draft meanwhile. */
  mine: string | null
  /** W74 fix11: every layer at the place that differs between the sides. Absent: `layerId` alone. */
  layers?: OverlapLayer[]
}

export interface RunRigSnapshot {
  width: number
  height: number
  /** Setup-pose joints in canvas cells, with their parent links. */
  bones: { id: string; parent: string | null; pivot: CellPoint }[]
  ikEnds: { id: string; boneId: string; point: CellPoint }[]
  /** Tip cells by bone id. */
  tips: Record<string, CellPoint>
  partCount: number
}

export interface RunTileRepairRequest {
  runId: string
  hash: string
  action: { kind: 'open' | 'check' } | { kind: 'fill-holes'; cut: string } | Extract<TileWorkspaceEdit, { kind: 'paint' }>
}

export type RunTileRepairResult = { ok: true; result: RunResult } | { ok: false; error: string }

export interface RunResult {
  polish?: import('./motions').PolishView
  tileRepair?: { work: TileWorkspaceView; checked: boolean; pythonNotice?: string }
  tileResultSize?: { width: number; height: number }
  tileMotion?: Pick<TileMotionView, 'view' | 'durations' | 'island' | 'river'>
  runId: string
  /** Target cut of an editor selection, including results without changed cells. */
  frameId?: string
  /** Whether this result can be accepted as a user underlay. */
  canTakeUnderlay: boolean
  /** Hash of the AI draft as the run left it. */
  aiHash: string
  /** Hash of the stage draft now; accepting checks it is still this. */
  draftHash: string
  /** Cells the AI changed that the person did not touch. Taken as they are. */
  aiCells: RunCell[]
  /** Cells the person changed meanwhile that the AI did not touch. Kept as they are. */
  mineCount: number
  /** Cells both changed to different colours. Each needs a choice before accepting. */
  overlaps: OverlapCell[]
  /** Why the AI and current draft cannot be compared and merged cell by cell. */
  pixelClashBlockedWhy?: string
  /** Tile AI result blocks with locations on the work copy. */
  tileProtection?: StageCheck[]
  /** Tile script checks, available on the run result before accepting. */
  tileChecks?: StageCheck[]
  /** `painted` redo: changed cells outside the painted area (표시 밖에서 바뀐 칸). */
  outsidePainted: CellPoint[]
  /** 01: candidates the run added. */
  candidateIds: string[]
  /** The run's edit bundles in the AI draft: reasons per change (이유: …). */
  edits: { id: string; reason: string; cells: number }[]
  /** data: URLs for the before/after slider: the base draft and the AI draft composite. */
  beforePreview: string | null
  afterPreview: string | null
  /** W126: a motion drawn whole: the model sheet it was asked with and the AI's picture on the same grid, and the frames `afterPreview` shows. */
  poseSheet?: { model: string; picture?: string; notes?: Record<string, string[]>; columns: number; rows: number; cutIds: string[]; frameIds: string[]; width: number; height: number }
  /** 06 자세: the four poses as the run left them, with their points. */
  poses?: Pick<KindPanelView, 'poseCuts' | 'iconLength'> & { finish: Extract<KindFinish, { kind: 'poses' }>; size: { width: number; height: number } }
  effectPreviews?: Record<string, string>
  effectDrawing?: { view?: import('./effectStage').EffectFramesView; blockedWhy?: string; initial?: boolean; timing?: import('./effectStage').EffectTiming | null; uniformMs?: number }
  drawnFitWarnings?: string[]
  /** What could not be measured in the cuts, for the person to look at. */
  warnings?: string[]
  /** 05 관절 / 부위: joints in the two documents that produced the comparison pictures. */
  jointComparison?: { before: RunRigSnapshot | null; after: RunRigSnapshot }
  /**
   * M29: a 06 part run (가려진 곳 그리기, 이 부위만 다시): its parts alone in the setup cut before and after, so cells the
   * whole picture hides show, with the cells that differ.
   */
  partPictures?: { parts: string[]; pictures: { part: string; before: string; after: string; cells: CellPoint[] }[] }
  /** M6a: the finishing values the run changed (`compareFinish`, m6a-kinds.md 2-5). Missing: it changed none. */
  finish?: FinishChange
  /** M5: the AI's rig edits (parts, shapes, places, poses, ramps). Taken whole; `blocked` says why not now. */
  rig?: { summary: string; blocked: string | null } | null
  /**
   * fix11 리뷰 2: the stage draft's picture of the cut the result picture shows, when the person changed it meanwhile
   * (the picture accepting would leave is this with the AI's cells and the picked 겹친 칸 painted on). Absent when the
   * result picture is not one cut at its size.
   */
  merge?: { picture: string; frameId: string }
  /** 07 방향: the AI draft's directions one by one, the base first (the slider shows only the first cut). */
  directionPictures?: DirectionPicture[] | null
  /** Comparison data owned by the drawing method. */
  detail?: unknown
  /** 흠 12: the AI draft's layout when the before and after previews are sheets of every cut. */
  frameSheet?: FrameSheet | null
  /** W66 U14: cells the 정리 script fixed, by fix (`python/clean.py`: dots, outline, stairs, specks, fragments, closed …). */
  cleaned?: CleanCounts
  /** Cells each cleanup rule changed, in picture coordinates. Older results may have counts only. */
  cleanedCells?: CleanCells
  cleanupReview?: CleanupReview
}

export interface CleanupOption {
  id: string
  rule: 'dots' | 'outline' | 'stairs' | 'specks' | 'fragments' | 'closedInside'
  cells: string
  color: string | null
  requiresOutline: boolean
}

export interface CleanupPlan {
  schemaVersion: 1
  width: number
  height: number
  palette: string[]
  protected: string
  manualGaps: string
  outline: { color: string; darkest: string } | null
  candidates: { id: string; cells: string; options: CleanupOption[] }[]
  source: {
    inputPngHash: string
    inputSpecHash: string
    documentHash: string
    inputs: { assetId: string; stageId: string; version: number; hash: string }[]
    reference?: { assetId: string; stageId: string; version: number; hash: string }
    from: 'draft' | 'pinned'
    marked: CellPoint[] | null
    dither: CellPoint[]
    settings: { outline: string | null; skip: string[] }
  }
}

export interface CleanupSelection {
  outline: boolean
  options: Record<string, string>
}

/** Full replacement of the person's choices. Missing entries follow AI, null keeps the original. */
export interface CleanupOverrides {
  outline?: boolean
  options: Record<string, string | null>
}

export interface CleanupReview {
  schemaVersion: 1
  plan: CleanupPlan
  planHash: string
  previewRevision: number
  ai: {
    requested: boolean
    model: string | null
    status: 'notRequested' | 'noCandidates' | 'completed' | 'unavailable'
    outline: { use: boolean; reason: string } | null
    recommendations: Record<string, { optionId: string | null; reason: string }>
    warnings?: string[]
  }
  overrides: CleanupOverrides
  selection: CleanupSelection
}

export interface RunCleanupPreviewRequest {
  runId: string
  previewRevision: number
  overrides: CleanupOverrides
}

export type RunCleanupPreviewResult = { ok: true; result: RunResult } | { ok: false; error: string }

export type CleanCounts = Record<string, number>
/** Comma-separated x, y, length triples in row order, or individual cells from older results. */
export type CleanCellPositions = string | CellPoint[]
export type CleanCells = Record<string, CleanCellPositions>
export type CleanCellSpan = CellPoint & { width: number }

export function cleanCellSpans(positions: CleanCellPositions): CleanCellSpan[] {
  if (Array.isArray(positions)) return positions.map(({ x, y }) => ({ x, y, width: 1 }))
  const values = positions.split(',')
  const spans: CleanCellSpan[] = []
  for (let i = 0; i + 2 < values.length; i += 3) {
    const x = Number.parseInt(values[i], 10)
    const y = Number.parseInt(values[i + 1], 10)
    const width = Number.parseInt(values[i + 2], 10)
    if (Number.isSafeInteger(x) && x >= 0 && Number.isSafeInteger(y) && y >= 0 && Number.isSafeInteger(width) && width > 0) {
      spans.push({ x, y, width })
    }
  }
  return spans
}

/** The 정리 counts of a script result as saved; anything else (another stage, an old result) is none. */
export function readCleanCounts(raw: unknown): CleanCounts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entries = Object.entries(raw).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
  return entries.length ? Object.fromEntries(entries) : null
}

export function readCleanFields(rawCounts: unknown, rawCells: unknown): Pick<RunResult, 'cleaned' | 'cleanedCells'> {
  const cleaned = readCleanCounts(rawCounts)
  if (!cleaned) return {}
  if (!rawCells || typeof rawCells !== 'object' || Array.isArray(rawCells)) return { cleaned }
  const cleanedCells = Object.fromEntries(Object.entries(rawCells).flatMap<[string, CleanCellPositions]>(([rule, value]) => {
    if (!Object.hasOwn(cleaned, rule)) return []
    if (typeof value === 'string') return [[rule, value]]
    if (!Array.isArray(value)) return []
    const cells = value.filter((cell: unknown): cell is CellPoint => {
      if (!cell || typeof cell !== 'object' || !('x' in cell) || !('y' in cell)) return false
      const { x, y } = cell
      return typeof x === 'number' && Number.isInteger(x) && x >= 0 && typeof y === 'number' && Number.isInteger(y) && y >= 0
    })
    return [[rule, cells]]
  }))
  return { cleaned, cleanedCells }
}

// ── 받아들이기와 버리기 ────────────────────────────────────

export interface OverlapPick {
  layerId: string
  frameId: string
  x: number
  y: number
  keep: 'mine' | 'ai'
}

export interface RunAcceptRequest {
  effectDurations?: number[]
  runId: string
  /** `RunResult.aiHash` and `draftHash` the person looked at; anything changed since is refused. */
  aiHash: string
  draftHash: string
  /** Required after a cleanup preview has been revised, even if its picture hash stayed the same. */
  previewRevision?: number
  /** The tile workspace only takes candidates that pass their tile checks. */
  requireTileChecks?: true
  /** Take a character cleanup script result into the pixel touch workspace. */
  cleanupToTouch?: true
  /** One pick per overlap cell; missing picks refuse the accept. */
  picks: OverlapPick[]
  /** Keep the AI picture as an editable-document reference instead of merging its cells. */
  destination?: 'cells' | 'underlay'
  /** M5. Take only the cells and drop the AI's rig edit (the person changed the rig while the run went). */
  cellsOnly?: boolean
  /** Acceptance data validated by the drawing method. */
  detail?: unknown
}

export type RunActResult<V extends AnyRunView = RunView> = { ok: true; run: V; message: string | null; skippedCuts?: SkippedCuts } | { ok: false; error: string; run: V | null }
export type RunAcceptResult = RunActResult & ({ ok: false } | { ok: true; stage: StageView | null })

// ── 대기열 ─────────────────────────────────────────────────

export interface RunQueueView {
  /** How many runs go at once. */
  limit: number
  running: AnyRunView[]
  /** Queue order. */
  waiting: AnyRunView[]
  /** Ended runs, newest first, capped. */
  recent: AnyRunView[]
  pending: RunView[]
  /** Latest design failures per asset, independent of the global recent history. */
  designFailures?: Record<string, string>
}

export interface RunLogLine {
  at: string
  text: string
}

export interface RunLog {
  runId: string
  lines: RunLogLine[]
  /** Raw CLI output file (capped), for 자세히. */
  outputFile: string | null
}

// ── 창이 부르는 것 ─────────────────────────────────────────

export function runNeedsLogin(run: AnyRunView | null | undefined): boolean {
  return run?.state === 'failed' && run.worker.type === 'cli' &&
    /not logged in|please run \/login|\/login to re-authenticate|failed to authenticate|run `?claude auth login|login required|not authenticated|authentication required|authentication failed|run `?codex login/i.test(
      [run.failure?.reason, run.failure?.detail].join(' ')
    )
}

export interface AixelRunsApi {
  startRun(request: RunStartRequest): Promise<RunActResult>
  /** A body sketch run can be retried and canceled here too. */
  retryRun(runId: string): Promise<RunActResult<AnyRunView>>
  cancelRun(runId: string): Promise<RunActResult<AnyRunView>>
  /** Null while the run is unfinished. Cleanup history can show an accepted character result after the draft changes. */
  runResult(runId: string, cleanupHistory?: boolean): Promise<{ ok: true; result: RunResult | null } | { ok: false; error: string }>
  /** The refreshed stage includes the accepted draft's hash for the next request. */
  acceptRun(request: RunAcceptRequest): Promise<RunAcceptResult>
  repairTile(request: RunTileRepairRequest): Promise<RunTileRepairResult>
  previewCleanup(request: RunCleanupPreviewRequest): Promise<RunCleanupPreviewResult>
  discardRun(runId: string): Promise<RunActResult>
  /** Every run of the library (queue view). */
  runQueue(root: string): Promise<RunQueueView>
  /** Runs of one asset, newest first. */
  assetRuns(root: string, assetId: string): Promise<RunView[]>
  /** issues-final 35: the newest drawn candidate's fit warnings (waiting or discarded) when it was drawn on `draftHash`. */
  redoFitWarnings(target: RunTarget, draftHash: string): Promise<string[]>
  batchRuns(root: string, runIds: string[]): Promise<RunView[]>
  runLog(runId: string): Promise<RunLog | null>
  onRunChanged(listener: (run: AnyRunView) => void): () => void
}

export const RUN_IPC = {
  start: 'runs:start',
  retry: 'runs:retry',
  cancel: 'runs:cancel',
  result: 'runs:result',
  cleanupPreview: 'runs:cleanup-preview',
  tileRepair: 'runs:tile-repair',
  accept: 'runs:accept',
  discard: 'runs:discard',
  queue: 'runs:queue',
  assetRuns: 'runs:asset',
  redoFitWarnings: 'runs:redo-fit-warnings',
  batchRuns: 'runs:batch',
  log: 'runs:log',
  changed: 'runs:changed'
} as const

export class MissingFinishValuesError extends Error {
  readonly reason = '값 없음'
}

/** W55a: the pose review refused the plan. The run ends with this reason, not 「실행 결과를 정리하지 못했습니다.」. */
export class PoseRefusedError extends Error {
  readonly reason = '자세 검토가 짓기를 거절했습니다.'
  constructor(readonly note: string) {
    super(`다른 모델이 자세에서 문제를 찾았습니다. ${note}`)
  }
}

export function calculatesItemPoses(task: RunTask): boolean {
  return (task.kind === 'stage' || task.kind === 'redo' && task.redo.kind === 'restart') && task.drawPoses !== true
}
